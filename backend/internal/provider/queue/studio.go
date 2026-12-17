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

const studioQueue = "editing_studio"

// StudioHandler 处理剪辑任务，不将媒体字节或服务凭据写入任务参数。
type StudioHandler interface {
	Run(context.Context, uint64, int64, model.StudioRequest) (json.RawMessage, error)
}
type studioArgs struct {
	UID     uint64              `json:"uid,string"`
	Request model.StudioRequest `json:"request"`
}

func (studioArgs) Kind() string            { return studioQueue }
func (a studioArgs) RunRef() logger.RunRef { return logger.RunRef{Kind: studioQueue, UserID: a.UID} }
func (studioArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: studioQueue, MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByArgs: true, ByState: liveStates}}
}

type studioWorker struct {
	river.WorkerDefaults[studioArgs]
	rt *Runtime
}

func (w *studioWorker) Timeout(*river.Job[studioArgs]) time.Duration { return 55 * time.Minute }
func (w *studioWorker) Work(ctx context.Context, j *river.Job[studioArgs]) error {
	if !w.rt.gate.tryAcquire() {
		return river.JobSnooze(time.Second)
	}
	defer w.rt.gate.release()
	result, err := w.rt.cfg.Studio.Run(ctx, j.Args.UID, j.ID, j.Args.Request)
	status := model.StudioStatus{Status: "succeeded", Result: result}
	if err != nil {
		// 只公开本站业务错误，第三方凭据和响应不进入用户可见消息。
		status = model.StudioStatus{Status: "failed", Message: "剪辑任务失败，请检查服务配置"}
		var biz *errcode.Error
		if errors.As(err, &biz) {
			status.Message = biz.Msg
		}
	}
	return river.RecordOutput(ctx, status)
}

// SubmitStudio 相同用户的同一组参数只复用执行中的任务。
func (rt *Runtime) SubmitStudio(ctx context.Context, uid uint64, r model.StudioRequest) (string, error) {
	job, err := rt.client.Insert(ctx, studioArgs{UID: uid, Request: r}, withRequestMeta(ctx, nil))
	if err != nil {
		return "", err
	}
	return strconv.FormatInt(job.Job.ID, 10), nil
}

// StudioStatus 不允许跨用户、跨队列读取任务结果。
func (rt *Runtime) StudioStatus(ctx context.Context, uid uint64, raw string) (*model.StudioStatus, error) {
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return nil, errcode.ErrInvalidParams
	}
	row, err := rt.client.JobGet(ctx, id)
	if errors.Is(err, river.ErrNotFound) {
		return nil, errcode.ErrStudioNotFound
	}
	if err != nil {
		return nil, err
	}
	var args studioArgs
	if row.Kind != studioQueue || json.Unmarshal(row.EncodedArgs, &args) != nil || args.UID != uid {
		return nil, errcode.ErrStudioNotFound
	}
	s := model.StudioStatus{Status: "pending"}
	switch row.State {
	case rivertype.JobStateRunning:
		s.Status = "running"
	case rivertype.JobStateCompleted:
		if json.Unmarshal(row.Output(), &s) != nil || s.Status == "" {
			s = model.StudioStatus{Status: "failed"}
		}
	case rivertype.JobStateCancelled, rivertype.JobStateDiscarded:
		s.Status = "failed"
	}
	return &s, nil
}
