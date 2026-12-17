package service_test

import (
	"context"
	"encoding/json"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/service"
	"video-canvas/internal/studioplan"
)

type autoFixture struct {
	studioAssets
	created, rendered bool
}

func (f *autoFixture) View(_ context.Context, uid, id uint64) (*model.AssetView, error) {
	return &model.AssetView{ID: id, Kind: "video", DurationMs: 3000, URL: "/files/demo.mp4", Width: 1080, Height: 1920}, nil
}
func (f *autoFixture) Plan(_ context.Context, in studioplan.Input) (studioplan.Plan, error) {
	if !in.AutoCut {
		return studioplan.Plan{}, studioplan.ErrInvalidInput
	}
	return studioplan.Plan{Analysis: "画面", Script: "剧本", Body: "正文", Shots: []studioplan.Shot{{Kind: "asset", AssetID: 3, InMS: 500, OutMS: 2500, Title: "测试", Style: "title", Accent: "#3366FF"}}}, nil
}
func (f *autoFixture) Create(_ context.Context, uid uint64, r *model.CreateCanvasProjectReq) (*model.CanvasProject, error) {
	f.created = uid == 1 && json.Valid(r.PayloadJSON)
	return &model.CanvasProject{BaseModel: model.BaseModel{ID: 23}}, nil
}
func (f *autoFixture) RenderCutExport(_ context.Context, ref model.StudioRenderResult, ratio string, tracks json.RawMessage) (string, error) {
	f.rendered = ref.CanvasID == 23 && ref.UserID == 1 && ref.JobID == 72 && ratio == "9:16" && json.Valid(tracks)
	return "91", nil
}
func TestStudioProduce(t *testing.T) {
	f := &autoFixture{studioAssets: studioAssets{owner: 1}}
	s := service.NewStudio(service.StudioConfig{Users: "1", URL: "http://127.0.0.1:1", Token: "test"}, f, f, nil).WithProduction(f, f, f)
	req := model.StudioRequest{Action: "produce", Mode: "topic", Topic: "脚本", DurationMS: 2000, Ratio: "9:16", AssetIDs: []uint64{3}}
	raw, err := s.Run(t.Context(), 1, 72, req)
	var data struct {
		Canvas string
		Asset  model.AssetView
		Plan   studioplan.Plan
	}
	if err != nil || json.Unmarshal(raw, &data) != nil || data.Canvas != idcodec.Encode(23) || data.Asset.ID != 91 || !f.created || !f.rendered || len(data.Plan.Shots) != 1 {
		t.Fatalf("自动出片失败: %v %s", err, raw)
	}
	req.Voice = "custom"
	if _, err = s.Run(t.Context(), 1, 73, req); err == nil {
		t.Fatal("未拒绝无效音色")
	}
	req.Voice = ""
	req.DurationMS = 180001
	if _, err = s.Check(1, req); err == nil {
		t.Fatal("未限制批处理时长")
	}
}
