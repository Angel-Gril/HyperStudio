package repository

import (
	"context"

	"gorm.io/datatypes"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// StudioDraftRepository 按所有者和版本读写工作室草稿。
type StudioDraftRepository struct{ db *gorm.DB }

// NewStudioDraftRepository 构造草稿仓储。
func NewStudioDraftRepository(db *gorm.DB) *StudioDraftRepository {
	return &StudioDraftRepository{db: db}
}

// SaveRender 以全局唯一的队列编号记录成片，素材写入和结果登记必须一同成功。
func (r *StudioDraftRepository) SaveRender(ctx context.Context, ref model.StudioRenderResult, asset *model.Asset) error {
	if ref.UserID != asset.UserID || ref.JobID <= 0 || ref.CanvasID == 0 {
		return ErrNotFound
	}
	return NewAssetRepository(r.db).WithTx(ctx, func(tx *AssetRepository) error {
		if err := tx.Create(ctx, asset); err != nil {
			return err
		}
		ref.AssetID = asset.ID
		return tx.db.WithContext(ctx).Create(&ref).Error
	})
}

// Results 按本人账号和队列编号批量读取成片。草稿可能含大量引用，分批限制 SQL 参数个数。
func (r *StudioDraftRepository) Results(ctx context.Context, userID uint64, jobs []int64) ([]model.StudioRenderResult, error) {
	var result []model.StudioRenderResult
	for len(jobs) > 0 {
		n := min(1000, len(jobs))
		var rows []model.StudioRenderResult
		if err := r.db.WithContext(ctx).Where("user_id = ? AND job_id IN ?", userID, jobs[:n]).Find(&rows).Error; err != nil {
			return nil, err
		}
		result = append(result, rows...)
		jobs = jobs[n:]
	}
	return result, nil
}

// Create 插入服务端指定用户的草稿，回填编号和更新时间。
func (r *StudioDraftRepository) Create(ctx context.Context, row *model.StudioDraft) error {
	return r.db.WithContext(ctx).Create(row).Error
}

// List 仅读取当前用户的未删除摘要，更新时间相同时按编号倒序。
func (r *StudioDraftRepository) List(ctx context.Context, userID uint64) ([]model.StudioDraft, error) {
	var rows []model.StudioDraft
	err := r.db.WithContext(ctx).Select("id", "title", "updated_at", "revision").
		Where("user_id = ?", userID).Order("updated_at DESC, id DESC").Find(&rows).Error
	return rows, err
}

// Get 按用户和草稿编号读取工程，已删除或非本人记录返回 ErrNotFound。
func (r *StudioDraftRepository) Get(ctx context.Context, userID, id uint64) (*model.StudioDraft, error) {
	var row model.StudioDraft
	err := r.db.WithContext(ctx).Where("user_id = ? AND id = ?", userID, id).Take(&row).Error
	return &row, translate(err)
}

// Update 按用户、编号和版本原子覆盖草稿，返回写入快照、ErrRevisionConflict 或 ErrNotFound。
func (r *StudioDraftRepository) Update(ctx context.Context, userID, id uint64, in model.StudioDraftInput) (*model.StudioDraft, error) {
	var row model.StudioDraft
	result := r.db.WithContext(ctx).Model(&row).Clauses(clause.Returning{}).
		Where("user_id = ? AND id = ? AND revision = ?", userID, id, in.Revision).
		Updates(map[string]any{"title": in.Title, "data": datatypes.JSON(in.Data), "revision": gorm.Expr("revision + 1")})
	return &row, r.writeResult(ctx, userID, id, result)
}

// Delete 按用户、编号和版本软删除，未匹配时返回 ErrRevisionConflict 或 ErrNotFound。
func (r *StudioDraftRepository) Delete(ctx context.Context, userID, id, revision uint64) error {
	result := r.db.WithContext(ctx).Where("user_id = ? AND id = ? AND revision = ?", userID, id, revision).
		Delete(&model.StudioDraft{})
	return r.writeResult(ctx, userID, id, result)
}

// writeResult 只有本人仍可见的记录才允许返回版本冲突。
func (r *StudioDraftRepository) writeResult(ctx context.Context, userID, id uint64, result *gorm.DB) error {
	if result.Error != nil || result.RowsAffected != 0 {
		return result.Error
	}
	var row model.StudioDraft
	err := r.db.WithContext(ctx).Select("id").Where("user_id = ? AND id = ?", userID, id).Take(&row).Error
	if err != nil {
		return translate(err)
	}
	return ErrRevisionConflict
}
