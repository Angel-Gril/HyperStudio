package service_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	"video-canvas/internal/service"
)

type codeMotionAssets struct {
	owner    uint64
	pngBytes []byte
	uploaded []byte
}

func (a *codeMotionAssets) Open(_ context.Context, uid, id uint64) (*provider.AssetFile, error) {
	if uid != a.owner || id != 55 {
		return nil, errcode.ErrAssetNotFound
	}
	return &provider.AssetFile{
		Asset: &model.Asset{
			ID:       id,
			UserID:   a.owner,
			Kind:     "image",
			MimeType: "image/png",
			ByteSize: int64(len(a.pngBytes)),
		},
		Body: io.NopCloser(bytes.NewReader(a.pngBytes)),
	}, nil
}

func (a *codeMotionAssets) Upload(_ context.Context, uid uint64, in service.UploadInput) (*model.AssetView, error) {
	b, _ := io.ReadAll(in.Body)
	if uid != a.owner || in.FileName != "code-motion.mp4" {
		return nil, errcode.ErrAssetInvalid
	}
	a.uploaded = b
	return &model.AssetView{ID: 77, Kind: "video", MimeType: "video/mp4", DurationMs: 5000}, nil
}

func TestStudioCodeMotion_CheckAndRenderWithMedia(t *testing.T) {
	pngSample := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4}
	mp4Sample := []byte{0, 0, 0, 24, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'}

	var gotSpec string
	var gotMedia []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/hyperframes/render-code" || r.Header.Get("Authorization") != "Bearer tok" {
			t.Errorf("请求路径或鉴权不符: %s", r.URL.Path)
		}
		if !strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data;") {
			t.Errorf("应以 multipart 提交: %s", r.Header.Get("Content-Type"))
		}
		if err := r.ParseMultipartForm(4 << 20); err != nil {
			t.Fatalf("解析 multipart 失败: %v", err)
		}
		gotSpec = r.FormValue("spec")
		f, _, err := r.FormFile("media_hero")
		if err != nil {
			t.Fatalf("缺少 media_hero 文件: %v", err)
		}
		defer func() { _ = f.Close() }()
		gotMedia, _ = io.ReadAll(f)
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(mp4Sample)
	}))
	defer srv.Close()

	store := &codeMotionAssets{owner: 1, pngBytes: pngSample}
	st := service.NewStudio(service.StudioConfig{URL: srv.URL, Token: "tok", Users: "1"}, store, nil, nil)

	// 非法参数拦截
	for _, bad := range []model.StudioRequest{
		{Action: "code_motion", Ratio: "16:9", DurationMS: 500, CodeHTML: "<div>x</div>"},
		{Action: "code_motion", Ratio: "16:9", DurationMS: 5000, CodeHTML: ""},
		{Action: "code_motion", Ratio: "16:9", DurationMS: 5000, CodeHTML: "<div>x</div>", CodeMedia: []model.CodeMediaSlot{{Slot: "../bad", AssetID: 55}}},
	} {
		if _, err := st.Check(1, bad); err == nil {
			t.Errorf("应拒绝非法 code_motion 请求: %+v", bad)
		}
	}

	raw, err := st.Execute(t.Context(), 1, model.StudioRequest{
		Action:     "code_motion",
		Title:      "海拔数据卡",
		Ratio:      "16:9",
		DurationMS: 5000,
		CodeHTML:   `<img src="assets/media/hero.png"><h1>8848m</h1>`,
		CodeCSS:    `h1{color:#fff}`,
		CodeScript: `timeline.from("h1",{opacity:0,duration:1},0);`,
		CodeMedia:  []model.CodeMediaSlot{{Slot: "hero", AssetID: 55}},
	})
	if err != nil {
		t.Fatalf("code_motion 执行失败: %v", err)
	}
	if !strings.Contains(gotSpec, `"duration_ms":5000`) || !bytes.Equal(gotMedia, pngSample) {
		t.Fatalf("引擎收到的 spec 或 media 不符: spec=%s len(media)=%d", gotSpec, len(gotMedia))
	}
	var view model.AssetView
	if json.Unmarshal(raw, &view) != nil || view.ID != 77 || !bytes.Equal(store.uploaded, mp4Sample) {
		t.Fatalf("返回资产不符: %s", raw)
	}
}
