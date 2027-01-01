package model

import "encoding/json"

// CanvasCutExportReq 固定本次导出的节点和多轨时间线。
type CanvasCutExportReq struct {
	NodeID string          `json:"node_id" binding:"required,max=100"`
	Ratio  string          `json:"ratio" binding:"omitempty,oneof=16:9 9:16 1:1"`
	Tracks json.RawMessage `json:"tracks" binding:"required"`
	// ReduceRepeats 只在本次导出按镜头检测周期重帧，旧请求默认关闭。
	ReduceRepeats bool `json:"reduce_repeats,omitempty"`
}

// ValidCanvasCutRatio 仅允许剪辑工作台支持的输出画幅。
func ValidCanvasCutRatio(ratio string) bool {
	return ratio == "16:9" || ratio == "9:16" || ratio == "1:1"
}

// CanvasCutExportStatus 返回队列状态及成功后入库的素材编号。
type CanvasCutExportStatus struct {
	Status  string            `json:"status"`
	AssetID string            `json:"asset_id,omitempty"`
	Cadence *CanvasCutCadence `json:"cadence,omitempty"`
}

// CanvasCutCadence 只有执行过检测的成片才有统计，零值表示没有满足条件的镜头。
type CanvasCutCadence struct {
	AdjustedClips int `json:"adjusted_clips"`
	RemovedFrames int `json:"removed_frames"`
}
