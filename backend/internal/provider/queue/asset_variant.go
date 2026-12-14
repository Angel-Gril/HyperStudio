package queue

import (
	"context"
	"database/sql"
	"strconv"
	"time"

	"github.com/riverqueue/river"

	"video-canvas/internal/pkg/logger"
)

const assetVariantQueue = "asset_variant"

// AssetVariantHandler 执行一条素材变体预生成任务。
type AssetVariantHandler interface {
	Handle(context.Context, uint64) error
}

type assetVariantArgs struct {
	VariantID uint64 `json:"variant_id"`
}

func (assetVariantArgs) Kind() string { return assetVariantQueue }

func (a assetVariantArgs) RunRef() logger.RunRef {
	return logger.RunRef{Kind: assetVariantQueue, ID: strconv.FormatUint(a.VariantID, 10)}
}

func (assetVariantArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: assetVariantQueue, MaxAttempts: jobMaxAttempts, UniqueOpts: river.UniqueOpts{ByArgs: true, ByState: liveStates}}
}

type assetVariantWorker struct {
	river.WorkerDefaults[assetVariantArgs]
	rt *Runtime
}

func (w *assetVariantWorker) Timeout(*river.Job[assetVariantArgs]) time.Duration {
	return 10 * time.Minute
}

func (w *assetVariantWorker) Work(ctx context.Context, job *river.Job[assetVariantArgs]) error {
	if !w.rt.gate.tryAcquire() {
		return river.JobSnooze(time.Second)
	}
	defer w.rt.gate.release()
	if w.rt.cfg.AssetVariants == nil {
		return nil
	}
	return w.rt.cfg.AssetVariants.Handle(ctx, job.Args.VariantID)
}

// EnqueueAssetVariantTx 在变体记录所在事务里入队。记录已存在时 River 的唯一约束避免重复任务。
func (rt *Runtime) EnqueueAssetVariantTx(ctx context.Context, tx *sql.Tx, id uint64) error {
	if rt.cfg.AssetVariants == nil {
		return nil
	}
	_, err := rt.client.InsertTx(ctx, tx, assetVariantArgs{VariantID: id}, withRequestMeta(ctx, nil))
	return err
}
