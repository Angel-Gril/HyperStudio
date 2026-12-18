package repository

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

type workEnqueuer interface {
	EnqueueWorkTx(context.Context, *sql.Tx, uint64, uint64, time.Time) error
}

// WorkshopRepository 将任务收据与 River 排期放入同一事务。
type WorkshopRepository struct {
	db *gorm.DB
	q  workEnqueuer
}

// NewWorkshopRepository 连接生产队列与个人条目库。
func NewWorkshopRepository(db *gorm.DB, q workEnqueuer) *WorkshopRepository {
	return &WorkshopRepository{db, q}
}

// Entries 只列出本人的收藏和模板。
func (r *WorkshopRepository) Entries(ctx context.Context, uid uint64) ([]model.LibraryEntry, error) {
	var rows []model.LibraryEntry
	err := r.db.WithContext(ctx).Where("user_id = ?", uid).Order("updated_at DESC,id DESC").Find(&rows).Error
	return rows, err
}

// SaveEntry 插入或按本人版本覆盖条目，其他用户的条目均返回 ErrNotFound。
func (r *WorkshopRepository) SaveEntry(ctx context.Context, e *model.LibraryEntry) error {
	db := r.db.WithContext(ctx)
	if e.ID == 0 {
		return db.Create(e).Error
	}
	var out model.LibraryEntry
	q := db.Model(&out).Clauses(clause.Returning{}).Where("user_id=? AND id=? AND revision=?", e.UserID, e.ID, e.Revision).
		Updates(map[string]any{"title": e.Title, "kind": e.Kind, "data": e.Data, "revision": gorm.Expr("revision+1")})
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 {
		if err := db.Select("id").Where("user_id=? AND id=?", e.UserID, e.ID).Take(&out).Error; err != nil {
			return translate(err)
		}
		return ErrRevisionConflict
	}
	*e = out
	return nil
}

// RemoveEntry 按本人账号删除条目，未命中返回 ErrNotFound。
func (r *WorkshopRepository) RemoveEntry(ctx context.Context, uid, id uint64) error {
	return workChanged(r.db.WithContext(ctx).Where("user_id=? AND id=?", uid, id).Delete(&model.LibraryEntry{}))
}
func workChanged(q *gorm.DB) error {
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// SubmitOrders 事务中写入整批任务与对应的定时队列，防止部分成功。
func (r *WorkshopRepository) SubmitOrders(ctx context.Context, rows []model.WorkOrder) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		conn, ok := tx.Statement.ConnPool.(*sql.Tx)
		if !ok || r.q == nil {
			return errors.New("生产队列不可用")
		}
		if err := tx.CreateInBatches(&rows, 64).Error; err != nil {
			return err
		}
		for _, row := range rows {
			if err := r.q.EnqueueWorkTx(ctx, conn, row.UserID, row.ID, row.At); err != nil {
				return err
			}
		}
		return nil
	})
}

// Orders 保留所有未完成任务和最近的历史，防止排期被历史记录挤出列表。
func (r *WorkshopRepository) Orders(ctx context.Context, uid uint64) ([]model.WorkOrder, error) {
	var rows []model.WorkOrder
	db := r.db.WithContext(ctx)
	recent := db.Model(&model.WorkOrder{}).Select("id").Where("user_id=?", uid).Order("id DESC").Limit(500)
	err := db.Where("user_id=? AND (status IN ? OR id IN (?))", uid, []string{"pending", "running"}, recent).Order("id DESC").Find(&rows).Error
	return rows, err
}

// Order 获取单项生产记录，非本人返回 ErrNotFound。
func (r *WorkshopRepository) Order(ctx context.Context, uid, id uint64) (*model.WorkOrder, error) {
	var row model.WorkOrder
	err := r.db.WithContext(ctx).Where("user_id=? AND id=?", uid, id).Take(&row).Error
	return &row, translate(err)
}

// CancelOrders 原子取消尚未领取的单项或整批。已运行的任务不受影响。
func (r *WorkshopRepository) CancelOrders(ctx context.Context, uid, id uint64, batch string) error {
	db := r.db.WithContext(ctx).Model(&model.WorkOrder{}).Where("user_id=? AND status='pending'", uid)
	if batch != "" {
		db = db.Where("batch=?", batch)
	} else {
		db = db.Where("id=?", id)
	}
	return workChanged(db.Update("status", "cancelled"))
}

// ClaimOrder 通过状态条件竞争执行权。重复投递和已取消的任务均不执行。
func (r *WorkshopRepository) ClaimOrder(ctx context.Context, uid, id uint64) (*model.WorkOrder, error) {
	var row model.WorkOrder
	q := r.db.WithContext(ctx).Model(&row).Clauses(clause.Returning{}).Where("user_id=? AND id=? AND status='pending'", uid, id).Update("status", "running")
	return &row, workChanged(q)
}

// CompleteOrder 只写入仍在运行的本人任务，保留部分成功的脚本。
func (r *WorkshopRepository) CompleteOrder(ctx context.Context, row *model.WorkOrder) error {
	return workChanged(r.db.WithContext(ctx).Model(&model.WorkOrder{}).Where("user_id=? AND id=? AND status='running'", row.UserID, row.ID).
		Select("status", "result", "message", "storage_id", "archive_key", "archive_size", "sync").Updates(row))
}

// SetSync 单独写入回写状态，不干扰渲染结果。
func (r *WorkshopRepository) SetSync(ctx context.Context, uid, id uint64, state string) error {
	return workChanged(r.db.WithContext(ctx).Model(&model.WorkOrder{}).Where("user_id=? AND id=? AND feishu=true", uid, id).Update("sync", state))
}

// ExpireOrders 仅清理本人已超过 worker 超时的任务，不重复消费模型额度。
func (r *WorkshopRepository) ExpireOrders(ctx context.Context, uid uint64, before time.Time) error {
	return r.db.WithContext(ctx).Model(&model.WorkOrder{}).Where("user_id=? AND status='running' AND updated_at < ?", uid, before).Updates(map[string]any{"status": "failed", "message": "任务中断或超时，请核对素材后再重试"}).Error
}
