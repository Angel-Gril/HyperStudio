package queue

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/riverqueue/river"

	"video-canvas/internal/pkg/logger"
)

type workRunner interface {
	RunWork(context.Context, uint64, uint64, int64) error
}
type workshopArgs struct {
	UID   uint64 `json:"uid,string"`
	Order uint64 `json:"order,string"`
}

func (workshopArgs) Kind() string            { return "studio_production" }
func (a workshopArgs) RunRef() logger.RunRef { return logger.RunRef{Kind: a.Kind(), UserID: a.UID} }

type workshopWorker struct {
	river.WorkerDefaults[workshopArgs]
	rt *Runtime
}

func (w *workshopWorker) Timeout(*river.Job[workshopArgs]) time.Duration { return 55 * time.Minute }
func (w *workshopWorker) Work(ctx context.Context, j *river.Job[workshopArgs]) error {
	if !w.rt.gate.tryAcquire() {
		return river.JobSnooze(time.Second)
	}
	defer w.rt.gate.release()
	handler, ok := w.rt.cfg.Studio.(workRunner)
	if !ok {
		return errors.New("生产中心未配置")
	}
	return handler.RunWork(ctx, j.Args.UID, j.Args.Order, j.ID)
}

// EnqueueWorkTx 仅写入任务编号，实际输入和工程保存在业务表。
func (rt *Runtime) EnqueueWorkTx(ctx context.Context, tx *sql.Tx, uid, id uint64, at time.Time) error {
	opts := &river.InsertOpts{Queue: studioQueue, MaxAttempts: 3}
	if at.After(rt.now()) {
		opts.ScheduledAt = at
	}
	_, err := rt.client.InsertTx(ctx, tx, workshopArgs{uid, id}, withRequestMeta(ctx, opts))
	return err
}
