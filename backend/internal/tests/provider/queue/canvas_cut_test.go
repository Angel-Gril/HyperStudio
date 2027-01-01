package queue_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
)

const cutAssetID = 9007199254740993

type cutExportStub struct{}

func (cutExportStub) RenderQueuedCut(_ context.Context, _ model.StudioRenderResult, req model.CanvasCutExportReq) (*model.CanvasCutExportStatus, error) {
	var tracks []struct {
		AssetID uint64 `json:"asset_id"`
	}
	if err := json.Unmarshal(req.Tracks, &tracks); err != nil || len(tracks) != 1 || tracks[0].AssetID != cutAssetID {
		return nil, errors.New("轨道快照中的素材编号丢失精度")
	}
	result := &model.CanvasCutExportStatus{Status: "succeeded", AssetID: "10"}
	if req.ReduceRepeats {
		result.AssetID = "11"
		result.Cadence = &model.CanvasCutCadence{AdjustedClips: 1, RemovedFrames: 5}
	}
	return result, nil
}

func TestCanvasCutExportSnapshotAndRecovery(t *testing.T) {
	r := newRig(t, queueDB(t), rigOpts{noStart: true, canvasCut: cutExportStub{}})
	const uid, canvas = 9007199254740995, 9007199254740997
	ctx := t.Context()
	req := model.CanvasCutExportReq{NodeID: "cut", Ratio: "16:9", Tracks: json.RawMessage(`[{"id":"a","asset_id":9007199254740993}]`)}
	submit := func() string {
		id, err := r.rt.SubmitCutExport(ctx, uid, canvas, req)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	regular := submit()
	req.ReduceRepeats = true
	filtered := submit()
	if regular == filtered || submit() != filtered {
		t.Fatal("同一份快照只应在导出方式相同时去重")
	}
	req.Tracks = json.RawMessage(`[{"id":"b","asset_id":9007199254740993}]`)
	if submit() == filtered {
		t.Fatal("更改剪辑后不应取到前一份快照的成片")
	}
	if _, err := r.rt.CutExportStatus(ctx, uid+1, canvas, filtered); !errors.Is(err, errcode.ErrCanvasNotFound) {
		t.Fatalf("跨用户读取校正结果：%v", err)
	}
	if _, err := r.rt.CutExportStatus(ctx, uid, canvas-1, filtered); !errors.Is(err, errcode.ErrCanvasNotFound) {
		t.Fatalf("跨画布读取校正结果：%v", err)
	}
	r.start(t)
	result := func(id string) *model.CanvasCutExportStatus {
		var status *model.CanvasCutExportStatus
		waitFor(t, 30*time.Second, "按任务编号恢复导出结果 "+id, func() bool {
			var err error
			status, err = r.rt.CutExportStatus(ctx, uid, canvas, id)
			if err != nil || status.Status == "failed" {
				t.Fatalf("读取任务 %s 失败，状态 %+v，错误 %v", id, status, err)
			}
			return status.Status == "succeeded"
		})
		return status
	}
	if a := result(regular); a.AssetID != "10" || a.Cadence != nil {
		t.Fatalf("普通导出不应返回重帧数据：%+v", a)
	}
	if b := result(filtered); b.AssetID != "11" || b.Cadence == nil || b.Cadence.AdjustedClips != 1 || b.Cadence.RemovedFrames != 5 {
		t.Fatalf("校正后的统计丢失：%+v", b)
	}
}

func TestCanvasCutLegacyJob(t *testing.T) {
	r := newRig(t, queueDB(t), rigOpts{noStart: true, canvasCut: cutExportStub{}})
	var job string
	const insert = `INSERT INTO river_job (queue, kind, args, max_attempts, priority)
		VALUES ('canvas_cut', 'canvas_cut', '{"user_id":1,"canvas_id":3,"node_id":"cut","tracks":[{"asset_id":9007199254740993}]}', 1, 1) RETURNING id`
	if err := r.db.Raw(insert).Scan(&job).Error; err != nil {
		t.Fatal(err)
	}
	r.start(t)
	waitFor(t, 30*time.Second, "升级前的剪辑快照可以继续执行并返回原格式的结果", func() bool {
		result, err := r.rt.CutExportStatus(t.Context(), 1, 3, job)
		if err != nil || result.Status == "failed" {
			t.Fatalf("旧任务读取失败，状态 %+v，错误 %v", result, err)
		}
		return result.Status == "succeeded" && result.AssetID == "10" && result.Cadence == nil
	})
}
