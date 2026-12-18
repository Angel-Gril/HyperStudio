package service

import (
	"encoding/json"
	"io"
	"net/url"
	"strings"

	"golang.org/x/net/html"

	"video-canvas/internal/provider/netguard"
)

type sourcePage struct {
	Title  string   `json:"title"`
	Body   string   `json:"body"`
	Images []string `json:"images"`
	Videos []string `json:"videos"`
	base   *url.URL
}

// sourceText 剔除数据库不接受的空字节，按字符限制文本长度。
func sourceText(raw string, limit int) string {
	clean := strings.ReplaceAll(strings.TrimSpace(raw), "\x00", "")
	if len(clean) <= limit {
		return clean
	}
	chars := []rune(clean)
	return string(chars[:min(len(chars), limit)])
}

// media 页面中的链接可能为相对路径；独立解析器只接受绝对 URL。
func (p sourcePage) media() []string {
	links := []string{}
	seen := map[string]bool{}
	for _, group := range [][]string{p.Videos, p.Images} {
		for _, raw := range group {
			link := p.mediaURL(raw)
			if link == "" || seen[link] {
				continue
			}
			seen[link] = true
			links = append(links, link)
			if len(links) > sourceCount {
				return links
			}
		}
	}
	return links
}

// mediaURL 拒绝内嵌脚本、数据 URI 和含用户凭证的引用；实际连接时再校验目标 IP。
func (p sourcePage) mediaURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 8192 || strings.HasPrefix(raw, "#") {
		return ""
	}
	ref, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if p.base != nil {
		ref = p.base.ResolveReference(ref)
	}
	if netguard.CheckURLScheme(ref.Scheme, ref.Hostname(), ref.User != nil) != nil {
		return ""
	}
	ref.Fragment = ""
	return ref.String()
}

type sourceHTML struct {
	page                                     sourcePage
	fallbackTitle, description               string
	article, paragraphs                      strings.Builder
	articleDepth, paragraphDepth, videoDepth int
	pictures                                 []string
}

// parseSourcePage 流式提取页面中的公开元数据和正文，不执行页面脚本、不加载子页面。
func parseSourcePage(r io.Reader, base *url.URL) sourcePage {
	z := html.NewTokenizer(r)
	h := sourceHTML{page: sourcePage{base: base}}
	for {
		switch z.Next() {
		case html.ErrorToken:
			return h.result()
		case html.StartTagToken, html.SelfClosingTagToken:
			h.start(z, z.Token())
		case html.EndTagToken:
			h.end(z.Token().Data)
		case html.TextToken:
			h.write(string(z.Text()))
		}
	}
}

// result 优先使用正文区域的实际文字和分享卡片的封面，避免把站点徽标当成图文附件。
func (h *sourceHTML) result() sourcePage {
	if h.page.Title == "" {
		h.page.Title = h.fallbackTitle
	}
	text := strings.TrimSpace(h.article.String())
	if text == "" {
		text = strings.TrimSpace(h.paragraphs.String())
	}
	if text == "" {
		text = h.description
	}
	if text != "" {
		h.page.Body = text
	}
	if len(h.page.Images) == 0 {
		h.page.Images = h.pictures
	}
	return h.page
}

// start 仅识别声明式媒体元数据。结构化脚本只按 JSON-LD 解析。
func (h *sourceHTML) start(z *html.Tokenizer, t html.Token) {
	attrs := map[string]string{}
	for _, kv := range t.Attr {
		attrs[kv.Key] = strings.TrimSpace(kv.Val)
	}
	switch t.Data {
	case "article", "main":
		h.articleDepth++
	case "p":
		h.paragraphDepth++
	case "title":
		if z.Next() == html.TextToken {
			h.fallbackTitle = string(z.Text())
		}
	case "meta":
		h.meta(attrs)
	case "script", "style", "noscript", "iframe":
		if z.Next() == html.TextToken && t.Data == "script" && strings.EqualFold(attrs["type"], "application/ld+json") {
			h.jsonLD(z.Text())
		}
	case "video":
		h.videoDepth++
		h.page.Videos = append(h.page.Videos, attrs["src"])
	case "source":
		if h.videoDepth > 0 {
			h.page.Videos = append(h.page.Videos, attrs["src"])
		}
	case "img":
		link := attrs["data-src"]
		if link == "" {
			link = attrs["src"]
		}
		if h.articleDepth > 0 {
			h.page.Images = append(h.page.Images, link)
		} else {
			h.pictures = append(h.pictures, link)
		}
	}
}

// end 维护正文与视频上下文；即使 HTML 缺少开始标签也不会出现负深度。
func (h *sourceHTML) end(tag string) {
	switch tag {
	case "article", "main":
		h.articleDepth = max(0, h.articleDepth-1)
	case "p":
		h.paragraphDepth = max(0, h.paragraphDepth-1)
	case "video":
		h.videoDepth = max(0, h.videoDepth-1)
	}
}

// write 将标签内文本按段落保存，压缩缩进与多余空格。
func (h *sourceHTML) write(raw string) {
	text := strings.Join(strings.Fields(raw), " ")
	if text == "" {
		return
	}
	if h.articleDepth > 0 {
		h.article.WriteString(text + "\n")
	}
	if h.paragraphDepth > 0 {
		h.paragraphs.WriteString(text + "\n")
	}
}

// meta 识别分享卡片和常用 Open Graph 标签。
func (h *sourceHTML) meta(a map[string]string) {
	prop := a["property"]
	if prop == "" {
		prop = a["name"]
	}
	value := a["content"]
	if value == "" {
		return
	}
	switch strings.ToLower(prop) {
	case "og:title", "twitter:title":
		h.page.Title = value
	case "description", "og:description", "twitter:description":
		h.description = value
	case "og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src":
		h.page.Images = append(h.page.Images, value)
	case "og:video", "og:video:url", "og:video:secure_url", "twitter:player:stream":
		h.page.Videos = append(h.page.Videos, value)
	}
}

// jsonLD 处理文章与视频公开的 schema.org 描述，不解析脚本内的执行逻辑。
func (h *sourceHTML) jsonLD(raw []byte) {
	var data any
	if json.Unmarshal(raw, &data) == nil {
		h.structured(data, 0)
	}
}

// structured 只读取公开字段，限制嵌套深度，避免大型图谱带来递归开销。
func (h *sourceHTML) structured(value any, depth int) {
	if depth > 4 {
		return
	}
	switch obj := value.(type) {
	case []any:
		for _, v := range obj {
			h.structured(v, depth+1)
		}
	case map[string]any:
		h.structuredFields(obj)
		for _, field := range []string{"@graph", "video", "mainEntity"} {
			h.structured(obj[field], depth+1)
		}
	}
}

// structuredFields 提取单个结构化对象的公开文本和附件。
func (h *sourceHTML) structuredFields(obj map[string]any) {
	if title, ok := obj["headline"].(string); ok && h.page.Title == "" {
		h.page.Title = title
	}
	if title, ok := obj["name"].(string); ok && h.page.Title == "" {
		h.page.Title = title
	}
	if body, ok := obj["articleBody"].(string); ok {
		h.page.Body = body
	}
	if body, ok := obj["description"].(string); ok && h.description == "" {
		h.description = body
	}
	for _, field := range []string{"image", "thumbnailUrl"} {
		h.page.Images = append(h.page.Images, sourceLinks(obj[field])...)
	}
	if obj["@type"] == "VideoObject" {
		h.page.Videos = append(h.page.Videos, sourceLinks(obj["contentUrl"])...)
	}
}

// sourceLinks 媒体既可以是字符串链接，也可以是 ImageObject 或链接数组。
func sourceLinks(value any) []string {
	items, ok := value.([]any)
	if !ok {
		items = []any{value}
	}
	links := []string{}
	for _, item := range items {
		switch v := item.(type) {
		case string:
			links = append(links, v)
		case map[string]any:
			if link, ok := v["url"].(string); ok {
				links = append(links, link)
			}
		}
	}
	return links
}
