package service_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/service"
)

type sourceTransport func(*http.Request) *http.Response

func (fn sourceTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	res := fn(r)
	res.Request = r
	return res, nil
}

func sourceReply(data string) *http.Response {
	return &http.Response{Header: make(http.Header), Body: io.NopCloser(strings.NewReader(data)), ContentLength: int64(len(data)), StatusCode: 200}
}

const sourcePNG = "\x89PNG\r\n\x1a\nbody"
const sourceMP4 = "\x00\x00\x00\x18ftypisomvideo"

type sourceLibrary struct {
	studioAssets
	names []string
}

func (a *sourceLibrary) Upload(_ context.Context, uid uint64, in service.UploadInput) (*model.AssetView, error) {
	data, err := io.ReadAll(in.Body)
	if uid != a.owner || err != nil || (!bytes.Equal(data, []byte(sourceMP4)) && !bytes.Equal(data, []byte(sourcePNG))) {
		return nil, errcode.ErrAssetInvalid
	}
	a.names = append(a.names, in.FileName)
	return &model.AssetView{ID: uint64(len(a.names)), FileName: in.FileName}, nil
}

func newSourceStudio(c service.SourceConfig) *service.Studio {
	lib := &sourceLibrary{studioAssets: studioAssets{owner: 2}}
	s := service.NewStudio(service.StudioConfig{Users: "2"}, lib, nil, nil)
	s.ConfigureSources(c)
	return s
}
func sourceError(t *testing.T, err error, want *errcode.Error) {
	t.Helper()
	var actual *errcode.Error
	if !errors.As(err, &actual) || actual.Code != want.Code {
		t.Fatalf("want %v got %v", want, err)
	}
}

func TestStudioSourceAccess(t *testing.T) {
	s := newSourceStudio(service.SourceConfig{})
	ctx := t.Context()
	_, err := s.Collect(ctx, 3, "https://example.com")
	sourceError(t, err, errcode.ErrForbidden)
	_, err = s.SearchMedia(ctx, 3, "星星")
	sourceError(t, err, errcode.ErrForbidden)
	_, err = s.SearchMedia(ctx, 2, " ")
	sourceError(t, err, errcode.ErrInvalidParams)
	_, err = s.SearchMedia(ctx, 2, "星星")
	sourceError(t, err, errcode.ErrStudioUnavailable)
	for _, raw := range []string{"", "不是链接", "ftp://example.com", "https://user:pass@a.example.org/", "http://127.0.0.1/", "http://[::1]/", "http://169.254.169.254/", "http://127.1/", "http://192.168.2.1/"} {
		_, err = s.Collect(ctx, 2, raw)
		sourceError(t, err, errcode.ErrInvalidParams)
	}
}

func TestStudioSourceCapture(t *testing.T) {
	var calls []string
	s := newSourceStudio(service.SourceConfig{Transport: sourceTransport(func(r *http.Request) *http.Response {
		calls = append(calls, r.URL.String())
		if r.Header.Get("Authorization") != "" {
			t.Fatal("意外携带凭据")
		}
		switch r.URL.Path {
		case "/a":
			res := sourceReply("")
			res.StatusCode = 302
			res.Header.Set("Location", "https://example.org/news/item")
			return res
		case "/news/item":
			return sourceReply(`<title>原始</title><meta property="og:title" content="星空 &amp; 月亮">
 <meta name="description" content="夜空"><meta property="og:image" content="pic.png">
 <meta property="og:image" content="pic.png"><meta property="og:video" content="/movie.mp4">
 <script>不要提取</script><article><p>这是正文</p><p>第二行</p></article>`)
		case "/news/pic.png":
			return sourceReply(sourcePNG)
		case "/movie.mp4":
			return sourceReply(sourceMP4)
		default:
			t.Fatalf("请求错误地址 %v", r.URL)
		}
		return nil
	})})
	result, err := s.Collect(t.Context(), 2, "发现一个笔记 https://xhslink.com/a，复制打开")
	if err != nil || result.Title != "星空 & 月亮" || !strings.Contains(result.Body, "这是正文") || strings.Contains(result.Body, "不要提取") || result.URL != "https://xhslink.com/a" || result.Warning != "" {
		t.Fatalf("采集失败 %+v, %v", result, err)
	}
	if len(calls) != 4 || len(result.Assets) != 2 || !strings.HasSuffix(result.Assets[0].FileName, ".mp4") || !strings.HasSuffix(result.Assets[1].FileName, ".png") {
		t.Fatalf("媒体顺序或去重错误 %+v %v", result, calls)
	}
}

func TestStudioSourceResolver(t *testing.T) {
	s := newSourceStudio(service.SourceConfig{ResolverURL: "https://parser.example.org/parse", ResolverToken: "test-only", Transport: sourceTransport(func(r *http.Request) *http.Response {
		if r.URL.Host == "parser.example.org" {
			data, err := io.ReadAll(r.Body)
			if err != nil || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer test-only" || string(data) != `{"url":"https://v.douyin.com/test/"}` {
				t.Fatal("解析器参数错误")
			}
			return sourceReply(`{"title":"测试","body":"文字","videos":["https://cdn.example.org/test.mp4"],"images":["https://cdn.example.org/wrong.png"]}`)
		}
		if r.Header.Get("Authorization") != "" {
			t.Fatal("解析令牌泄漏给附件请求")
		}
		if r.URL.Path == "/test.mp4" {
			return sourceReply(sourceMP4)
		}
		return sourceReply("no media")
	})})
	result, err := s.Collect(t.Context(), 2, "复制打开抖音 https://v.douyin.com/test/  END")
	if err != nil || result.Title != "测试" || result.Body != "文字" || len(result.Assets) != 1 || result.Warning == "" {
		t.Fatalf("解析器结果错误 %+v %v", result, err)
	}
}

func TestStudioSourceMedia(t *testing.T) {
	s := newSourceStudio(service.SourceConfig{PexelsKey: "demo", Transport: sourceTransport(func(r *http.Request) *http.Response {
		if r.URL.Host != "api.pexels.com" || r.Header.Get("Authorization") != "demo" || r.URL.Query().Get("query") != "coffee & tea" {
			t.Fatal("图库请求错误")
		}
		if r.URL.Path == "/v1/search" {
			return sourceReply(`{"photos":[{"photographer":"A","url":"https://www.pexels.com/photo/1/","src":{"medium":"https://images.pexels.com/s.jpg","large2x":"https://images.pexels.com/l.jpg"}}]}`)
		}
		return sourceReply(`{"videos":[{"user":{"name":"B"},"url":"https://www.pexels.com/video/2/","image":"https://images.pexels.com/v.jpg","video_files":[{"file_type":"video/mp4","width":1280,"height":720,"link":"https://videos.pexels.com/v.mp4"},{"file_type":"video/mp4","width":3840,"height":2160,"link":"https://videos.pexels.com/v4k.mp4"}]}]}`)
	})})
	hits, err := s.SearchMedia(t.Context(), 2, " coffee & tea ")
	if err != nil || len(hits) != 2 {
		t.Fatalf("图库返回错误 %v %+v", err, hits)
	}
	for _, hit := range hits {
		if hit.Preview == "" || hit.Author == "" || hit.Source == "" || (hit.Kind == "video" && hit.URL != "https://videos.pexels.com/v.mp4") || (hit.Kind == "image" && hit.URL != "https://images.pexels.com/l.jpg") {
			t.Fatal(hit)
		}
	}
}

func TestStudioSourceDirect(t *testing.T) {
	for _, tc := range []struct {
		path, data string
		status     int
		size       int64
		want       *errcode.Error
	}{
		{"/clip.mp4", sourceMP4, 200, -1, nil},
		{"/no-login", "", 403, 0, errcode.ErrAssetInvalid},
		{"/wrong-type", "ID3sample", 200, -1, errcode.ErrAssetInvalid},
		{"/large.mp4", sourceMP4, 200, (100 << 20) + 1, errcode.ErrAssetTooLarge},
	} {
		t.Run(tc.path, func(t *testing.T) {
			s := newSourceStudio(service.SourceConfig{Transport: sourceTransport(func(_ *http.Request) *http.Response {
				res := sourceReply(tc.data)
				res.StatusCode = tc.status
				res.ContentLength = tc.size
				return res
			})})
			out, err := s.Collect(t.Context(), 2, "https://storage.example.com"+tc.path)
			if tc.want != nil {
				sourceError(t, err, tc.want)
				return
			}
			if err != nil || len(out.Assets) != 1 || out.Title != "clip" || out.Assets[0].FileName != "clip-01.mp4" {
				t.Fatal(out, err)
			}
		})
	}
}

func TestStudioSourceParserFallback(t *testing.T) {
	s := newSourceStudio(service.SourceConfig{ResolverToken: "parser", ResolverURL: "https://parser.example.org/parse", Transport: sourceTransport(func(r *http.Request) *http.Response {
		switch r.URL.Hostname() {
		case "parser.example.org":
			res := sourceReply("")
			res.StatusCode = 302
			res.Header.Set("Location", "https://parser.example.org/ignore")
			if r.URL.Path != "/parse" {
				t.Fatal("不应转送密钥")
			}
			return res
		case "www.xiaohongshu.com":
			return sourceReply(`<script type="application/ld+json">{"@graph":[{"@type":"VideoObject","name":"测试","articleBody":"正文","contentUrl":"//cdn.example.org/movie.mp4","image":["data:image/png;base64,AAAA",{"url":"https://cdn.example.org/still.png"}]}]}</script>`)
		case "cdn.example.org":
			if r.Header.Get("Authorization") != "" {
				t.Fatal("解析令牌泄漏")
			}
			if r.URL.Path == "/movie.mp4" {
				return sourceReply(sourceMP4)
			}
			return sourceReply(sourcePNG)
		default:
			t.Fatalf("错误的地址 %s", r.URL)
		}
		return nil
	})})
	out, err := s.Collect(t.Context(), 2, "https://www.xiaohongshu.com/explore/1")
	if err != nil || out.Title != "测试" || out.Body != "正文" || len(out.Assets) != 2 || out.Warning != "" {
		t.Fatal(out, err)
	}
}

func TestStudioSourceAttachmentLimit(t *testing.T) {
	s := newSourceStudio(service.SourceConfig{Transport: sourceTransport(func(r *http.Request) *http.Response {
		if r.URL.Path == "/" {
			b := strings.Builder{}
			for _, id := range "ABCDEFGHIJKLMN" {
				b.WriteString(`<img src="/` + string(id) + `.png">`)
			}
			return sourceReply(b.String())
		}
		return sourceReply(sourcePNG)
	})})
	out, err := s.Collect(t.Context(), 2, "https://example.org/")
	if err != nil || len(out.Assets) != 12 || out.Warning == "" {
		t.Fatal(out, err)
	}
}

func TestStudioSourceSearchRedirect(t *testing.T) {
	s := newSourceStudio(service.SourceConfig{PexelsKey: "test", Transport: sourceTransport(func(r *http.Request) *http.Response {
		if r.URL.Hostname() != "api.pexels.com" {
			t.Fatal("不应转送图库令牌")
		}
		res := sourceReply("")
		res.StatusCode = 307
		res.Header.Set("Location", "https://other.example.org/")
		return res
	})})
	_, err := s.SearchMedia(t.Context(), 2, "测试")
	sourceError(t, err, errcode.ErrStudioUnavailable)
	if s.PexelsEnabled(3) || !s.PexelsEnabled(2) {
		t.Fatal("权限错误")
	}
}
