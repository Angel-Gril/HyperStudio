package service

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/outbound"
)

// SourceHit 包含授权图库的预览图、原作者和作品页。只有用户选择后才下载原文件。
type SourceHit struct {
	URL     string `json:"url"`
	Preview string `json:"preview"`
	Kind    string `json:"kind"`
	Author  string `json:"author"`
	Source  string `json:"source"`
}

type pexelsFile struct {
	FileType      string `json:"file_type"`
	Width, Height int
	Link          string
}
type pexelsResult struct {
	Photos []struct {
		URL, Photographer string
		Src               struct{ Large2X, Large, Medium, Original string }
	}
	Videos []struct {
		URL, Image string
		User       struct{ Name string }
		Files      []pexelsFile `json:"video_files"`
	}
}

// SearchMedia 搜索 Pexels 图片和视频，仅返回候选素材，不消耗本地库存空间。
func (s *Studio) SearchMedia(ctx context.Context, uid uint64, query string) ([]SourceHit, error) {
	// 1. 在发送搜索词前校验账号、输入及图库配置。
	if !s.allowed(uid) {
		return nil, errcode.ErrForbidden
	}
	query = strings.TrimSpace(query)
	if query == "" || utf8.RuneCountInString(query) > 120 {
		return nil, errcode.ErrInvalidParams.WithMsg("搜索关键词需为 1 至 120 个字符")
	}
	if !s.PexelsEnabled(uid) {
		return nil, errcode.ErrStudioUnavailable.WithMsg("管理员尚未配置 Pexels 图库")
	}
	// 2. 两类结果共享查询预算。任一类别临时不可用时仍可选择另一类。
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 15*time.Second)
	defer cancel()
	hits := []SourceHit{}
	available := false
	for _, endpoint := range []string{"videos/search", "v1/search"} {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.pexels.com/"+endpoint, nil)
		if err != nil {
			return nil, errcode.ErrInvalidParams
		}
		req.URL.RawQuery = url.Values{"per_page": {"8"}, "query": {query}}.Encode()
		req.Header.Set("Authorization", s.sources.PexelsKey)
		var data pexelsResult
		res, err := s.sources.client(0).Do(req)
		if readSourceJSON(res, err, &data) {
			available = true
			hits = append(hits, data.hits()...)
		}
	}
	if !available {
		return nil, errcode.ErrStudioUnavailable.WithMsg("图库请求失败，请检查 Pexels 配置和额度")
	}
	return hits, nil
}

// PexelsEnabled 对前端仅暴露当前账号可否使用图库，不返回配置值。
func (s *Studio) PexelsEnabled(uid uint64) bool {
	return s.allowed(uid) && s.sources.PexelsKey != ""
}

// hits 为每个作品返回一份适合剪辑的文件以及预览信息，限制返回的候选数量。
func (d pexelsResult) hits() []SourceHit {
	hits := []SourceHit{}
	for _, v := range d.Videos[:min(len(d.Videos), 8)] {
		file := pexelsVideo(v.Files)
		preview := pexelsURL(v.Image)
		source := pexelsURL(v.URL)
		if file != "" && preview != "" && source != "" {
			hits = append(hits, SourceHit{URL: file, Preview: preview, Kind: "video", Author: sourceText(v.User.Name, 120), Source: source})
		}
	}
	for _, p := range d.Photos[:min(len(d.Photos), 8)] {
		file := pexelsURL(p.Src.Large2X, p.Src.Large, p.Src.Original)
		preview := pexelsURL(p.Src.Medium, p.Src.Large)
		source := pexelsURL(p.URL)
		if file != "" && preview != "" && source != "" {
			hits = append(hits, SourceHit{URL: file, Preview: preview, Kind: "image", Author: sourceText(p.Photographer, 120), Source: source})
		}
	}
	return hits
}

// pexelsURL 预览图将直接进入浏览器，限定为 Pexels 的 HTTPS 链接。
func pexelsURL(options ...string) string {
	for _, link := range options {
		u, err := url.Parse(link)
		if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || len(link) > 8192 {
			continue
		}
		host := strings.ToLower(u.Hostname())
		if host == "pexels.com" || strings.HasSuffix(host, ".pexels.com") {
			return link
		}
	}
	return ""
}

// pexelsVideo 从 MP4 中优先选 1080p 或以下最高分辨率，避免自动导入过大的 4K 文件。
func pexelsVideo(files []pexelsFile) string {
	best := ""
	pixels := 0
	for _, f := range files {
		if f.FileType != "video/mp4" || f.Width <= 0 || f.Height <= 0 || max(f.Width, f.Height) > 1920 || min(f.Width, f.Height) > 1080 {
			continue
		}
		if link := pexelsURL(f.Link); link != "" && f.Width*f.Height > pixels {
			best = link
			pixels = f.Width * f.Height
		}
	}
	return best
}
