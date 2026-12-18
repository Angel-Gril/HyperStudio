package service

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/outbound"
	"video-canvas/internal/provider/netguard"
)

const (
	sourceMetaLimit = 2 << 20
	sourceBytes     = 100 << 20
	sourceCount     = 12
)

// SourceConfig 由管理员配置，图库和分享链接解析服务相互独立，测试可注入传输层。
type SourceConfig struct {
	PexelsKey, ResolverURL, ResolverToken string
	Transport                             http.RoundTripper
}

// SourceResult 提供可再次编辑的内容。附件为用户已入库的资产，部分失败时也保留成功项。
type SourceResult struct {
	URL     string             `json:"url"`
	Title   string             `json:"title"`
	Body    string             `json:"body"`
	Assets  []*model.AssetView `json:"assets"`
	Warning string             `json:"warning"`
}

// ConfigureSources 在应用初始化时设置采集通道，使用独立的受保护传输层。
func (s *Studio) ConfigureSources(c SourceConfig) {
	// 密钥只留在服务端，不写入工作室草稿。
	c.PexelsKey = strings.TrimSpace(c.PexelsKey)
	s.sources = c
}

// client 下载可跟随重定向，授权请求禁止跳转以免上游令牌落到其他域。
func (c SourceConfig) client(redirects int) *http.Client {
	var cl *http.Client
	if c.Transport == nil {
		guard := netguard.Config{}
		guard.ApplyDefaults()
		cl = outbound.Client("studio.source", netguard.NewClient(netguard.NewTransport(&guard), nil, redirects))
	} else {
		cl = outbound.Client("studio.source", netguard.NewClient(c.Transport, nil, redirects))
	}
	cl.Timeout = 25 * time.Second
	if redirects > 0 {
		check := cl.CheckRedirect
		cl.CheckRedirect = func(req *http.Request, via []*http.Request) error {
			req.Header.Del("Referer")
			return check(req, via)
		}
	}
	return cl
}

// sourceURL 提取分享文本中的第一个链接，去除复制时带上的标点和页面锚点。
func sourceURL(raw string) *url.URL {
	if len(raw) > 16384 {
		return nil
	}
	link := regexp.MustCompile(`(?i)https?://[^\s<>"'，。！？；、【】《》「」“”]+`).FindString(raw)
	link = strings.TrimRight(link, ".,!;)）")
	u, err := url.Parse(link)
	if err != nil || len(link) > 8192 || netguard.CheckURLScheme(u.Scheme, u.Hostname(), u.User != nil) != nil {
		return nil
	}
	u.Fragment = ""
	return u
}

// Collect 从用户分享文本中获取公开内容，媒体通过已有上传流程存入本人资产库。
func (s *Studio) Collect(ctx context.Context, uid uint64, raw string) (SourceResult, error) {
	// 1. 在解析或下载前检查授权，避免任意登录用户消耗外部服务和存储配额。
	if !s.allowed(uid) {
		return SourceResult{}, errcode.ErrForbidden
	}
	u := sourceURL(raw)
	if u == nil {
		return SourceResult{}, errcode.ErrInvalidParams.WithMsg("请粘贴包含公开 HTTP 或 HTTPS 链接的分享文本")
	}
	// 2. 仅向配置的解析服务发送平台链接，不转发分享者的其他文字。
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 45*time.Second)
	defer cancel()
	result := SourceResult{URL: u.String(), Assets: []*model.AssetView{}}
	c := s.sources
	info, ok := c.resolve(ctx, u)
	if !ok {
		// 3. 无解析器时读取公开页面或直接入库图片、视频文件。
		var err error
		info, err = s.openSource(ctx, uid, u, &result)
		if err != nil || len(result.Assets) > 0 {
			return result, err
		}
	}
	// 4. 附件下载独立验证。页面已解析但没有公开附件时，保留文字供手动补充。
	result.Title = sourceText(info.Title, 120)
	result.Body = sourceText(info.Body, 16000)
	if result.Title == "" {
		result.Title = u.Hostname()
	}
	s.collectAttachments(ctx, uid, info, &result)
	return result, nil
}

// openSource 依据内容区分媒体文件与页面，跳转后的地址用于解析站内相对链接。
func (s *Studio) openSource(ctx context.Context, uid uint64, u *url.URL, result *SourceResult) (sourcePage, error) {
	res, err := s.sources.download(ctx, u.String())
	if err != nil {
		return sourcePage{}, err
	}
	defer res.Body.Close()
	r := bufio.NewReader(res.Body)
	head, _ := r.Peek(512)
	if mime, ok := sourceMedia(head); ok {
		result.Title = sourceText(path.Base(res.Request.URL.Path), 120)
		if result.Title == "." || result.Title == "/" {
			result.Title = u.Hostname()
		}
		if ext := path.Ext(result.Title); ext != "" {
			result.Title = strings.TrimSuffix(result.Title, ext)
		}
		budget := int64(sourceBytes)
		return sourcePage{}, s.importSource(ctx, uid, res.ContentLength, r, mime, result, &budget)
	}
	if !strings.Contains(res.Header.Get("Content-Type"), "html") && !strings.Contains(http.DetectContentType(head), "html") && !bytes.HasPrefix(bytes.TrimSpace(head), []byte("<")) {
		return sourcePage{}, errcode.ErrAssetInvalid.WithMsg("请使用公开网页、图片或视频链接")
	}
	return parseSourcePage(io.LimitReader(r, sourceMetaLimit), res.Request.URL), nil
}

// download 只取公开的成功响应，禁止透传带签名链接或上游原始错误。
func (c SourceConfig) download(ctx context.Context, link string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, errcode.ErrInvalidParams
	}
	res, err := c.client(4).Do(req)
	if netguard.IsGuardError(err) {
		return nil, errcode.ErrInvalidParams.WithMsg("仅允许公开网页和媒体链接")
	}
	if err != nil {
		return nil, errcode.ErrStudioUnavailable.WithMsg("链接暂时无法访问，可手动填写或上传素材")
	}
	if res.StatusCode != http.StatusOK {
		_ = res.Body.Close()
		return nil, errcode.ErrAssetInvalid.WithMsg("页面未公开或链接已失效，可手动填写或上传素材")
	}
	return res, nil
}

// sourceMedia 复用资产白名单，不把页面脚本、音频或文档作为图文视频导入。
func sourceMedia(head []byte) (string, bool) {
	mime, ok := sniffAssetMime(head)
	return mime, ok && (assetKindOfMime(mime) == "image" || assetKindOfMime(mime) == "video")
}

// collectAttachments 对公开媒体去重，限制总数量、总大小和时间，优先保留视频。
func (s *Studio) collectAttachments(ctx context.Context, uid uint64, p sourcePage, out *SourceResult) {
	links := p.media()
	budget := int64(sourceBytes)
	for _, link := range links[:min(len(links), sourceCount)] {
		if budget <= 0 || ctx.Err() != nil {
			break
		}
		s.collectOne(ctx, uid, link, out, &budget)
	}
	switch {
	case len(out.Assets) == 0:
		out.Warning = "未能获取公开图片或视频，可手动添加素材"
	case len(out.Assets) < len(links):
		out.Warning = "部分附件未导入，请检查公开权限和格式。一次最多 12 个附件，合计 100 MiB"
	}
}

// collectOne 仅读取实际媒体文件，禁止递归采集链接中的其他页面。
func (s *Studio) collectOne(ctx context.Context, uid uint64, link string, out *SourceResult, budget *int64) {
	res, err := s.sources.download(ctx, link)
	if err != nil {
		return
	}
	defer res.Body.Close()
	r := bufio.NewReader(res.Body)
	head, _ := r.Peek(32)
	mime, ok := sourceMedia(head)
	if !ok {
		return
	}
	// 附件按成功数量汇总告警，避免单张封面失效导致丢弃已成功导入的视频。
	_ = s.importSource(ctx, uid, res.ContentLength, r, mime, out, budget)
}

type sourceReader struct {
	limited *io.LimitedReader
}

// Read 超过总预算时必须报错，避免把被截断的文件写入素材库。
func (r sourceReader) Read(p []byte) (int, error) {
	n, err := r.limited.Read(p)
	if r.limited.N <= 0 {
		return 0, errcode.ErrAssetTooLarge
	}
	return n, err
}

// importSource 流式写入现有资产服务，对未声明长度的响应仍执行总预算。
func (s *Studio) importSource(ctx context.Context, uid uint64, size int64, r io.Reader, mime string, out *SourceResult, budget *int64) error {
	if size > *budget {
		return errcode.ErrAssetTooLarge.WithMsg("一次最多采集 100 MiB")
	}
	lr := &io.LimitedReader{R: r, N: *budget + 1}
	name := fmt.Sprintf("%s-%02d%s", out.Title, len(out.Assets)+1, mimeExt(mime))
	asset, err := s.assets.Upload(ctx, uid, UploadInput{FileName: name, Size: size, Body: sourceReader{lr}})
	*budget = lr.N - 1
	if *budget < 0 {
		return errcode.ErrAssetTooLarge.WithMsg("一次最多采集 100 MiB")
	}
	if err != nil {
		var business *errcode.Error
		if errors.As(err, &business) {
			return business
		}
		return errcode.ErrStudioUnavailable.WithMsg("素材保存失败，请稍后重试")
	}
	out.Assets = append(out.Assets, asset)
	return nil
}

// resolve 仅向管理员指定的 HTTPS 接口提交抖音和小红书公开链接。
func (c SourceConfig) resolve(ctx context.Context, u *url.URL) (sourcePage, bool) {
	if !strings.HasPrefix(c.ResolverURL, "https://") || !socialSource(u.Hostname()) {
		return sourcePage{}, false
	}
	body, _ := json.Marshal(map[string]string{"url": u.String()})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.ResolverURL, bytes.NewReader(body))
	if err != nil {
		return sourcePage{}, false
	}
	req.Header.Set("Content-Type", "application/json")
	if c.ResolverToken != "" {
		req.Header.Set("Authorization", "Bearer "+c.ResolverToken)
	}
	var p sourcePage
	if req.URL.User != nil || req.URL.Hostname() == "" {
		return sourcePage{}, false
	}
	res, err := c.client(0).Do(req)
	if !readSourceJSON(res, err, &p) {
		return sourcePage{}, false
	}
	return p, p.Title != "" || p.Body != "" || len(p.Images)+len(p.Videos) > 0
}

// socialSource 只匹配完整域名或真正子域，避免向解析器泄漏普通网址。
func socialSource(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	for _, domain := range []string{"douyin.com", "iesdouyin.com", "xiaohongshu.com", "xhslink.com", "xhslink.cn"} {
		if host == domain || strings.HasSuffix(host, "."+domain) {
			return true
		}
	}
	return false
}

// readSourceJSON 解析器和图库都使用受保护的短响应，不跟随带认证头的重定向。
func readSourceJSON(res *http.Response, err error, v any) bool {
	if err != nil {
		return false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return false
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, sourceMetaLimit+1))
	return err == nil && len(b) <= sourceMetaLimit && json.Unmarshal(b, v) == nil
}
