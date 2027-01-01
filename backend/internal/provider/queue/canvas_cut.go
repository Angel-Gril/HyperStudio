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
	RenderQueuedCut(context.Context, model.StudioRenderResult, model.CanvasCutExportReq) (*model.CanvasCutExportStatus, error)
}

// 队列批量写入 JSONB 时大整数可能经浮点数中转。编号和含素材编号的轨道快照
// 都按字符串保存。ByArgs 使用全部字段，改动轨道后可独立排队。
type canvasCutArgs struct {
	UserID        uint64 `json:"user_id,string"`
	CanvasID      uint64 `json:"canvas_id,string"`
	NodeID        string `json:"node_id"`
	Ratio         string `json:"ratio"`
	Tracks        string `json:"tracks"`
	ReduceRepeats bool   `json:"reduce_repeats,omitempty"`
}

// UnmarshalJSON 兼容升级前已入队的数字编号和轨道数组，供 worker 和进度查询共用。
func (a *canvasCutArgs) UnmarshalJSON(raw []byte) error {
	type current canvasCutArgs
	var job current
	if err := json.Unmarshal(raw, &job); err == nil {
		*a = canvasCutArgs(job)
		return nil
	}
	var old struct {
		UserID   uint64          `json:"user_id"`
		CanvasID uint64          `json:"canvas_id"`
		NodeID   string          `json:"node_id"`
		Ratio    string          `json:"ratio"`
		Tracks   json.RawMessage `json:"tracks"`
	}
	if err := json.Unmarshal(raw, &old); err != nil {
		return err
	}
	*a = canvasCutArgs{UserID: old.UserID, CanvasID: old.CanvasID, NodeID: old.NodeID, Ratio: old.Ratio, Tracks: string(old.Tracks)}
	return nil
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
	req := model.CanvasCutExportReq{
		NodeID: j.Args.NodeID, Ratio: j.Args.Ratio,
		Tracks: json.RawMessage(j.Args.Tracks), ReduceRepeats: j.Args.ReduceRepeats,
	}
	result, err := w.rt.cfg.CanvasCut.RenderQueuedCut(ctx, ref, req)
	if err != nil {
		return err
	}
	if result.Cadence != nil {
		return river.RecordOutput(ctx, result)
	}
	return river.RecordOutput(ctx, result.AssetID)
}

// SubmitCutExport 只合并同一节点、同一轨道快照和同一导出设置的在途任务。
func (rt *Runtime) SubmitCutExport(ctx context.Context, userID, canvasID uint64, req model.CanvasCutExportReq) (string, error) {
	args := canvasCutArgs{
		UserID: userID, CanvasID: canvasID, NodeID: req.NodeID,
		Ratio: req.Ratio, Tracks: string(req.Tracks), ReduceRepeats: req.ReduceRepeats,
	}
	result, err := rt.client.Insert(ctx, args, withRequestMeta(ctx, nil))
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
		output := row.Output()
		// 兼容升级前的任务和工作室自动出片只返回字符串形式素材编号的约定。
		if json.Unmarshal(output, &status.AssetID) == nil && status.AssetID != "" {
			status.Status = "succeeded"
		} else if args.ReduceRepeats {
			var result model.CanvasCutExportStatus
			if json.Unmarshal(output, &result) == nil && result.Status == "succeeded" && result.AssetID != "" && result.Cadence != nil {
				return &result, nil
			}
		}
	}
	return status, nil
}
