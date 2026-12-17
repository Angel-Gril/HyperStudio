package model

import (
	"encoding/json"
	"time"

	"gorm.io/datatypes"
)

// StudioDraft 是当前用户可恢复的工作室草稿，演进中的工程结构由编辑器负责解释。
type StudioDraft struct {
	BaseModel
	UserID   uint64         `gorm:"not null;index"`
	Title    string         `gorm:"size:120;not null"`
	Revision uint64         `gorm:"not null;default:1"`
	Data     datatypes.JSON `gorm:"type:jsonb;not null"`
}

// TableName 返回画布和短剧之外的独立草稿表。
func (StudioDraft) TableName() string { return "studio_drafts" }

// StudioRenderResult 独立保存已完成的渲染，队列历史过期或旧客户端保存草稿也不会丢失成片。
type StudioRenderResult struct {
	JobID    int64  `gorm:"primaryKey;autoIncrement:false"`
	UserID   uint64 `gorm:"not null;index"`
	CanvasID uint64 `gorm:"not null"`
	AssetID  uint64 `gorm:"not null"`
}

// TableName 返回工作室渲染结果表。
func (StudioRenderResult) TableName() string { return "studio_render_results" }

// StudioDraftInput 提交整份工程，只有更新时需要上一版的版本号。
type StudioDraftInput struct {
	Title    string          `json:"title" binding:"required" label:"草稿标题"`
	Revision uint64          `json:"revision"`
	Data     json.RawMessage `json:"data" binding:"required" label:"草稿内容"`
}

// StudioDraftView 的列表项省略工程正文，详情以原始 JSON 对象返回。
type StudioDraftView struct {
	ID        string          `json:"id"`
	Title     string          `json:"title"`
	Revision  uint64          `json:"revision"`
	UpdatedAt time.Time       `json:"updated_at"`
	Data      json.RawMessage `json:"data,omitempty"`
}
