package repository

import (
	"context"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// StudioShotRepository 按用户和素材读写镜头语义索引。
type StudioShotRepository struct{ db *gorm.DB }

// NewStudioShotRepository 构造镜头索引仓储。
func NewStudioShotRepository(db *gorm.DB) *StudioShotRepository {
	return &StudioShotRepository{db: db}
}

// ListByAssets 查询当前用户指定素材集合的镜头索引，按素材编号与镜头顺序升序返回。
func (r *StudioShotRepository) ListByAssets(ctx context.Context, userID uint64, assetIDs []uint64) ([]model.StudioAssetShot, error) {
	if len(assetIDs) == 0 {
		return []model.StudioAssetShot{}, nil
	}
	var rows []model.StudioAssetShot
	err := r.db.WithContext(ctx).
		Where("user_id = ? AND asset_id IN ?", userID, assetIDs).
		Order("asset_id ASC, shot_index ASC, id ASC").
		Find(&rows).Error
	return rows, err
}

// ListAllByUser 查询当前用户全库已索引的镜头记录，供全库语义检索与自动选片使用。
func (r *StudioShotRepository) ListAllByUser(ctx context.Context, userID uint64, limit int) ([]model.StudioAssetShot, error) {
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	var rows []model.StudioAssetShot
	err := r.db.WithContext(ctx).
		Where("user_id = ?", userID).
		Order("updated_at DESC, asset_id DESC, shot_index ASC").
		Limit(limit).
		Find(&rows).Error
	return rows, err
}

// ReplaceForAsset 在同一事务内替换本人单条素材的全部镜头索引，重新拆镜时不留旧切片。
func (r *StudioShotRepository) ReplaceForAsset(ctx context.Context, userID, assetID uint64, shots []model.StudioAssetShot) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Unscoped().Where("user_id = ? AND asset_id = ?", userID, assetID).Delete(&model.StudioAssetShot{}).Error; err != nil {
			return err
		}
		if len(shots) == 0 {
			return nil
		}
		for i := range shots {
			shots[i].ID = 0
			shots[i].UserID = userID
			shots[i].AssetID = assetID
			shots[i].ShotIndex = i
		}
		return tx.CreateInBatches(&shots, 64).Error
	})
}
