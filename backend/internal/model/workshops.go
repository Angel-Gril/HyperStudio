package model

import (
	"encoding/json"
	"time"

	"gorm.io/datatypes"
)

// LibraryEntry 保存独立于画布的个人灵感、图文或视频模板。
type LibraryEntry struct {
	BaseModel
	UserID   uint64         `gorm:"not null;index"`
	Kind     string         `gorm:"size:24;not null"`
	Title    string         `gorm:"size:120;not null"`
	Revision uint64         `gorm:"not null;default:1"`
	Data     datatypes.JSON `gorm:"type:jsonb;not null"`
}

// TableName 定义工作室条目表。
func (LibraryEntry) TableName() string { return "studio_library" }

// LibraryInput 仅保存表单及站内引用。
type LibraryInput struct {
	Kind     string          `json:"kind" binding:"required,oneof=inspiration template playbook"`
	Title    string          `json:"title" binding:"required,max=120"`
	Revision uint64          `json:"revision"`
	Data     json.RawMessage `json:"data" binding:"required"`
}

// LibraryView 是带修订号的私人条目。
type LibraryView struct {
	ID        uint64    `json:"id,string"`
	UpdatedAt time.Time `json:"updated_at"`
	LibraryInput
}

// WorkPage 是一页可编辑的图文。
type WorkPage struct {
	Title   string `json:"title" binding:"required,max=120"`
	Body    string `json:"body" binding:"max=1000"`
	AssetID uint64 `json:"asset_id,omitempty"`
}

// WorkRequest 只允许工作室支持的四种任务。
type WorkRequest struct {
	Action      string     `json:"action" binding:"required,oneof=plan produce remix carousel"`
	Name        string     `json:"name" binding:"required,max=120"`
	Mode        string     `json:"mode,omitempty"`
	Topic       string     `json:"topic,omitempty" binding:"max=40000"`
	Notes       string     `json:"notes,omitempty" binding:"max=24000"`
	ReferenceID uint64     `json:"reference_id,omitempty"`
	AssetIDs    []uint64   `json:"asset_ids,omitempty" binding:"max=24,dive,gt=0"`
	DurationMS  int64      `json:"duration_ms,omitempty"`
	Voice       string     `json:"voice,omitempty"`
	Ratio       string     `json:"ratio,omitempty"`
	Accent      string     `json:"accent,omitempty" binding:"omitempty,hexcolor"`
	Pages       []WorkPage `json:"pages,omitempty" binding:"max=9,dive"`
}

// WorkBatch 明确记录用户确认的执行次数和模型调用预算。
type WorkBatch struct {
	Items  []WorkRequest `json:"items" binding:"required,min=1,max=32,dive"`
	At     time.Time     `json:"at"`
	Daily  bool          `json:"daily"`
	Runs   int           `json:"runs"`
	Budget int           `json:"budget"`
	Feishu bool          `json:"feishu"`
}

// WorkOrder 每个排期对应一份独立的任务快照和结果。
type WorkOrder struct {
	BaseModel
	UserID      uint64    `gorm:"not null;index"`
	Batch       string    `gorm:"size:48;not null;index"`
	At          time.Time `gorm:"not null"`
	Status      string    `gorm:"size:16;not null"`
	Message     string
	Feishu      bool
	Sync        string
	Request     datatypes.JSON `gorm:"type:jsonb;not null"`
	Result      datatypes.JSON `gorm:"type:jsonb"`
	StorageID   uint64
	ArchiveKey  string
	ArchiveSize int64
}

// TableName 定义生产任务表。
func (WorkOrder) TableName() string { return "studio_orders" }

// WorkView 仅返回用户可见字段，隐藏对象存储信息。
type WorkView struct {
	ID        uint64          `json:"id,string"`
	Batch     string          `json:"batch"`
	CreatedAt time.Time       `json:"created_at"`
	At        time.Time       `json:"at"`
	Status    string          `json:"status"`
	Request   json.RawMessage `json:"request"`
	Result    json.RawMessage `json:"result,omitempty"`
	Feishu    bool            `json:"feishu"`
	Sync      string          `json:"sync"`
	Message   string          `json:"message"`
}
