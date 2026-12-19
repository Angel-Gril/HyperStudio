package model

import (
	"encoding/json"

	"gorm.io/datatypes"
)

// StudioAssetShot 保存长视频素材的镜头切点与视觉语义索引，供 AI 导演按叙事逻辑精准挑镜。
type StudioAssetShot struct {
	BaseModel
	UserID    uint64         `gorm:"not null;index"`
	AssetID   uint64         `gorm:"not null;index"`
	ShotIndex int            `gorm:"not null"`
	InMS      int64          `gorm:"not null"`
	OutMS     int64          `gorm:"not null"`
	ShotType  string         `gorm:"size:32;not null;default:''"`
	Subject   string         `gorm:"size:120;not null;default:''"`
	Mood      string         `gorm:"size:64;not null;default:''"`
	Summary   string         `gorm:"size:500;not null;default:''"`
	Tags      datatypes.JSON `gorm:"type:jsonb;not null"`
}

// TableName 返回素材镜头索引表名。
func (StudioAssetShot) TableName() string { return "studio_asset_shots" }

// StudioAssetShotView 是前端素材池展示与 Astra 规划引用的镜头摘要。
type StudioAssetShotView struct {
	ID        uint64   `json:"id,string"`
	AssetID   uint64   `json:"asset_id,string"`
	ShotIndex int      `json:"shot_index"`
	InMS      int64    `json:"in_ms"`
	OutMS     int64    `json:"out_ms"`
	ShotType  string   `json:"shot_type"`
	Subject   string   `json:"subject"`
	Mood      string   `json:"mood"`
	Summary   string   `json:"summary"`
	Tags      []string `json:"tags"`
}

// ToView 将数据库镜头记录转换为带字符串标签数组的前端视图。
func (s StudioAssetShot) ToView() StudioAssetShotView {
	var tags []string
	if len(s.Tags) > 0 {
		_ = json.Unmarshal(s.Tags, &tags)
	}
	if tags == nil {
		tags = []string{}
	}
	return StudioAssetShotView{
		ID:        s.ID,
		AssetID:   s.AssetID,
		ShotIndex: s.ShotIndex,
		InMS:      s.InMS,
		OutMS:     s.OutMS,
		ShotType:  s.ShotType,
		Subject:   s.Subject,
		Mood:      s.Mood,
		Summary:   s.Summary,
		Tags:      tags,
	}
}
