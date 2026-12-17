package queue

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
)

const canvasCutQueue = "canvas_cut"

// CanvasCutHandler 渲染已经校验过的画布时间线。
type CanvasCutHandler interface {
	RenderCutExport(context.Context, model.StudioRenderResult, string, json.RawMessage) (string, error)
}

type canvasCutArgs struct {
	UserID   uint64          `json:"user_id" river:"unique"`
	CanvasID uint64          `json:"canvas_id" river:"unique"`
	NodeID   string          `json:"node_id" river:"unique"`
	Ratio    string          `json:"ratio" river:"unique"`
	Tracks   json.RawMessage `json:"tracks"`
}

func (canvasCutArgs) Kind() string { return canvasCutQueue }

func (a canvasCutArgs) RunRef() logger.RunRef {
	return logger.RunRef{Kind: canvasCutQueue, UserID: a.UserID}
}

func (canvasCutArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: canvasCutQueue, MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByArgs: true, ByState: liveStates}}
}

type canvasCutWorker struct {
	river.WorkerDefaults[canvasCutArgs]
	rt *Runtime
}

func (w *canvasCutWorker) Timeout(*river.Job[canvasCutArgs]) time.Duration { return 35 * time.Minute }

func (w *canvasCutWorker) Work(ctx context.Context, j *river.Job[canvasCutArgs]) error {
	if !w.rt.gate.tryAcquire() {
		return river.JobSnooze(time.Second)
	}
	defer w.rt.gate.release()
	ref := model.StudioRenderResult{UserID: j.Args.UserID}
	if j.Args.NodeID == "studio-cut" {
		ref.CanvasID, ref.JobID = j.Args.CanvasID, j.ID
	}
	id, err := w.rt.cfg.CanvasCut.RenderCutExport(ctx, ref, j.Args.Ratio, j.Args.Tracks)
	if err != nil {
		return err
	}
	return river.RecordOutput(ctx, id)
}

// SubmitCutExport 将剪辑快照加入队列，同一个节点的不同画幅分别导出。
func (rt *Runtime) SubmitCutExport(ctx context.Context, userID, canvasID uint64, nodeID, ratio string, tracks json.RawMessage) (string, error) {
	result, err := rt.client.Insert(ctx, canvasCutArgs{UserID: userID, CanvasID: canvasID, NodeID: nodeID, Ratio: ratio, Tracks: tracks}, withRequestMeta(ctx, nil))
	if err != nil {
		return "", err
	}
	return strconv.FormatInt(result.Job.ID, 10), nil
}

// CutExportStatus 只返回当前用户和画布上的导出状态。
func (rt *Runtime) CutExportStatus(ctx context.Context, userID, canvasID uint64, rawID string) (*model.CanvasCutExportStatus, error) {
	id, err := strconv.ParseInt(rawID, 10, 64)
	if err != nil || id <= 0 {
		return nil, errcode.ErrInvalidParams
	}
	row, err := rt.client.JobGet(ctx, id)
	if errors.Is(err, river.ErrNotFound) {
		return nil, errcode.ErrCanvasNotFound
	}
	if err != nil {
		return nil, err
	}
	var args canvasCutArgs
	if row.Kind != canvasCutQueue || json.Unmarshal(row.EncodedArgs, &args) != nil || args.UserID != userID || args.CanvasID != canvasID {
		return nil, errcode.ErrCanvasNotFound
	}
	status := &model.CanvasCutExportStatus{Status: "pending"}
	switch row.State {
	case rivertype.JobStateRunning:
		status.Status = "running"
	case rivertype.JobStateCancelled, rivertype.JobStateDiscarded:
		status.Status = "failed"
	case rivertype.JobStateCompleted:
		status.Status = "failed"
		if json.Unmarshal(row.Output(), &status.AssetID) == nil && status.AssetID != "" {
			status.Status = "succeeded"
		}
	}
	return status, nil
}
