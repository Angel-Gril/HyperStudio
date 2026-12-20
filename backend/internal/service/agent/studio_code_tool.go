package agent

import (
	"context"
	"encoding/json"
	"strings"

	"video-canvas/internal/model"
)

func (b *AgentBridge) toolStudioRenderCode(ctx context.Context, tc *toolCall) (*toolOut, error) {
	st, err := b.requireStudio(tc.run.UserID)
	if err != nil {
		return nil, err
	}
	var args struct {
		Title           string `json:"title"`
		Ratio           string `json:"ratio"`
		DurationSeconds int    `json:"duration_seconds"`
		FPS             int    `json:"fps"`
		HTML            string `json:"html"`
		CSS             string `json:"css"`
		Script          string `json:"script"`
		MediaSlots      []struct {
			Slot    string          `json:"slot"`
			AssetID json.RawMessage `json:"asset_id"`
			InMS    int64           `json:"in_ms"`
			OutMS   int64           `json:"out_ms"`
			AsFrame bool            `json:"as_frame"`
		} `json:"media_slots"`
		WaitSeconds int `json:"wait_seconds"`
	}
	if err := json.Unmarshal(tc.args, &args); err != nil {
		return nil, fail("参数格式错误")
	}
	if strings.TrimSpace(args.HTML) == "" {
		return nil, fail("html 不能为空")
	}
	ratio := args.Ratio
	if ratio == "" {
		ratio = "16:9"
	}
	durSec := args.DurationSeconds
	if durSec <= 0 {
		durSec = 5
	}
	if durSec > 60 {
		durSec = 60
	}
	fps := args.FPS
	if fps == 0 {
		fps = 30
	}
	slots := make([]model.CodeMediaSlot, 0, len(args.MediaSlots))
	for _, m := range args.MediaSlots {
		aid, aidErr := parseStudioUintID(m.AssetID)
		if aidErr != nil || aid == 0 {
			return nil, fail("media_slots.asset_id 必须是正整数素材编号")
		}
		slots = append(slots, model.CodeMediaSlot{
			Slot:    strings.TrimSpace(m.Slot),
			AssetID: aid,
			InMS:    m.InMS,
			OutMS:   m.OutMS,
			AsFrame: m.AsFrame,
		})
	}
	jobID, err := st.SubmitJob(ctx, tc.run.UserID, model.StudioRequest{
		Action:     "code_motion",
		Title:      strings.TrimSpace(args.Title),
		Ratio:      ratio,
		DurationMS: int64(durSec) * 1000,
		CodeHTML:   args.HTML,
		CodeCSS:    args.CSS,
		CodeScript: args.Script,
		CodeFPS:    fps,
		CodeMedia:  slots,
	})
	if err != nil {
		return nil, fail("提交代码渲染视频任务失败：%v", err)
	}
	return b.studioJobOut(ctx, st, tc.run.UserID, jobID, clampStudioWait(args.WaitSeconds), "", "已提交代码渲染视频任务")
}
