package model

import "encoding/json"

// CodeMediaSlot 定义自定义代码视频渲染中挂载的一份授权素材槽位。
// 视频素材可设 as_frame=true 仅抽静图（低内存高速度），或设为 false 由服务端预裁为不超过 15 秒的 1080p 轻量片段。
type CodeMediaSlot struct {
	Slot    string `json:"slot" binding:"required,max=32"`
	AssetID uint64 `json:"asset_id" binding:"required,gt=0"`
	InMS    int64  `json:"in_ms,omitempty"`
	OutMS   int64  `json:"out_ms,omitempty"`
	AsFrame bool   `json:"as_frame,omitempty"`
}

// StudioRequest 只允许引用当前用户的素材编号，不接受客户端提供的执行命令或下载地址。
type StudioRequest struct {
	Action      string          `json:"action" binding:"required,oneof=plan produce speech popost firered hyperframes code_motion archive openmotion index_shots synthesize inspect_reference"`
	VoiceID     uint64          `json:"voice_id,omitempty"`
	MusicID     uint64          `json:"music_id,omitempty"`
	Mute        bool            `json:"mute,omitempty"`
	Name        string          `json:"name,omitempty" binding:"max=120"`
	Voice       string          `json:"voice,omitempty"`
	Mode        string          `json:"mode,omitempty"`
	Topic       string          `json:"topic,omitempty" binding:"max=40000"`
	Notes       string          `json:"notes,omitempty" binding:"max=24000"`
	AssetIDs    []uint64        `json:"asset_ids,omitempty" binding:"max=24,unique,dive,gt=0"`
	UseLibrary  bool            `json:"use_library,omitempty"`
	ReferenceID uint64          `json:"reference_id,omitempty"`
	Ratio       string          `json:"ratio,omitempty"`
	DurationMS  int64           `json:"duration_ms,omitempty"`
	Title       string          `json:"title,omitempty" binding:"max=60"`
	Subtitle    string          `json:"subtitle,omitempty" binding:"max=120"`
	Style       string          `json:"style,omitempty"`
	Accent      string          `json:"accent,omitempty" binding:"omitempty,hexcolor"`
	CodeHTML    string          `json:"code_html,omitempty"`
	CodeCSS     string          `json:"code_css,omitempty"`
	CodeScript  string          `json:"code_script,omitempty"`
	CodeFPS     int             `json:"code_fps,omitempty"`
	CodeMedia   []CodeMediaSlot `json:"code_media,omitempty" binding:"max=12"`
}

// StudioCapabilities 是当前用户可使用的剪辑能力。
type StudioCapabilities struct {
	Astra       bool `json:"astra"`
	Hyperframes bool `json:"hyperframes"`
	OpenMotion  bool `json:"openmotion"`
	Popost      bool `json:"popost"`
	FireRed     bool `json:"firered"`
	ZIP         bool `json:"zip"`
	ASR         bool `json:"asr"`
	TTS         bool `json:"tts"`
}

// StudioStatus 由队列持久化任务输出，视频只返回已入库的素材信息。
type StudioStatus struct {
	Status  string          `json:"status"`
	Result  json.RawMessage `json:"result,omitempty"`
	Message string          `json:"message,omitempty"`
}