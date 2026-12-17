package service_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	"video-canvas/internal/service"
	"video-canvas/internal/studioplan"
)

type studioAssets struct{ owner uint64 }

func (a studioAssets) Open(_ context.Context, _, id uint64) (*provider.AssetFile, error) {
	return &provider.AssetFile{Asset: &model.Asset{ID: id, UserID: a.owner, Kind: "video", DurationMs: 3000, MimeType: "video/mp4"}, Body: io.NopCloser(bytes.NewBufferString("clip"))}, nil
}
func (a studioAssets) Upload(_ context.Context, u uint64, in service.UploadInput) (*model.AssetView, error) {
	b, _ := io.ReadAll(in.Body)
	if u != a.owner || string(b) != "rendered" {
		return nil, errcode.ErrAssetInvalid
	}
	return &model.AssetView{ID: 4, Kind: "video"}, nil
}

type mockDirector struct{}

func (mockDirector) Plan(_ context.Context, in studioplan.Input) (studioplan.Plan, error) {
	if len(in.Assets) != 1 || in.Assets[0].ID != 3 || string(in.Reference) != "clip" {
		return studioplan.Plan{}, studioplan.ErrInvalidInput
	}
	return studioplan.Plan{Script: "新稿"}, nil
}
func TestStudioActions(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer demo" {
			t.Error("缺少内部鉴权")
		}
		switch r.URL.Path {
		case "/v1/capabilities":
			_, _ = io.WriteString(w, `{"hyperframes":true}`)
		case "/v1/popost/analyze", "/v1/firered/analyze":
			b, _ := io.ReadAll(r.Body)
			if string(b) != "clip" {
				t.Errorf("错误文件 %q", b)
			}
			_, _ = io.WriteString(w, `{"shots":[{"start_ms":0,"end_ms":3000}]}`)
		case "/v1/hyperframes/render":
			_, _ = io.WriteString(w, "rendered")
		case "/v1/openmotion/import":
			_, _ = io.WriteString(w, `{"project_id":"sample"}`)
		case "/v1/openmotion/archive":
			_, _ = io.WriteString(w, "zip")
		default:
			w.WriteHeader(500)
		}
	}))
	defer srv.Close()
	svc := service.NewStudio(service.StudioConfig{URL: srv.URL, Token: "demo", Users: "1"}, studioAssets{1}, mockDirector{}, nil)
	ctx := context.Background()
	if _, err := svc.Check(2, model.StudioRequest{Action: "plan"}); !errors.Is(err, errcode.ErrForbidden) {
		t.Fatalf("越权 %v", err)
	}
	caps := svc.Capabilities(ctx, 1)
	if !caps.Hyperframes || !caps.Astra || svc.Capabilities(ctx, 2).Astra {
		t.Fatal("能力错误")
	}
	base := model.StudioRequest{Mode: "reference", Topic: "演示", Ratio: "9:16", DurationMS: 3000, AssetIDs: []uint64{3}, ReferenceID: 2, Title: "标题", Style: "title"}
	for _, action := range []string{"popost", "firered", "hyperframes", "openmotion", "archive", "plan"} {
		base.Action = action
		result, err := svc.Execute(ctx, 1, base)
		if err != nil || !json.Valid(result) {
			t.Errorf("%s: %s %v", action, result, err)
		}
	}
	base.Action = "popost"
	other := service.NewStudio(service.StudioConfig{URL: srv.URL, Token: "demo", Users: "1"}, studioAssets{2}, nil, nil)
	if _, err := other.Execute(ctx, 1, base); !errors.Is(err, errcode.ErrAssetNotFound) {
		t.Fatal("读到其他用户素材", err)
	}
	disabled := service.NewStudio(service.StudioConfig{Users: "1"}, studioAssets{1}, nil, nil)
	if _, err := disabled.Check(1, base); err == nil {
		t.Error("未配置引擎")
	}
	for _, bad := range []model.StudioRequest{{Action: "noop"}, {Action: "plan"}, {Action: "popost"}, {Action: "hyperframes", Title: "t", Ratio: "4:5", DurationMS: 500}} {
		if _, err := svc.Check(1, bad); err == nil {
			t.Errorf("未拒绝 %#v", bad)
		}
	}
}
