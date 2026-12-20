package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"video-canvas/internal/model"
)

const (
	maxStudioWaitSeconds = 25
	studioPollInterval   = 2 * time.Second
)

// AgentStudioService 是画布 Agent 访问 AI 剪辑工作室能力的桥接接口。
// 由 initialize 层组合 Studio、Workshops 和任务队列实现；为 nil 时所有 studio_* 工具不下发。
type AgentStudioService interface {
	Allowed(uid uint64) bool
	ListPlaybooks(ctx context.Context, uid uint64) ([]model.LibraryView, error)
	SavePlaybook(ctx context.Context, uid uint64, title, body, ratio string, seconds int) (model.LibraryView, error)
	SearchShots(ctx context.Context, uid uint64, query string, limit int) ([]model.StudioAssetShotView, error)
	ListShots(ctx context.Context, uid uint64, assetIDs []uint64) (map[string][]model.StudioAssetShotView, error)
	SubmitJob(ctx context.Context, uid uint64, r model.StudioRequest) (string, error)
	JobStatus(ctx context.Context, uid uint64, jobID string) (*model.StudioStatus, error)
}

// studioPlaybookData 对应 studio_library.data 中方法论条目的结构。
type studioPlaybookData struct {
	Body    string   `json:"body"`
	Tags    []string `json:"tags"`
	Ratio   string   `json:"ratio"`
	Seconds int      `json:"seconds"`
}

type studioPlaybookBrief struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	Body    string   `json:"body"`
	Ratio   string   `json:"ratio,omitempty"`
	Seconds int      `json:"seconds,omitempty"`
	Tags    []string `json:"tags,omitempty"`
}

func (b *AgentBridge) requireStudio(uid uint64) (AgentStudioService, error) {
	if b.d.Studio == nil || !b.d.Studio.Allowed(uid) {
		return nil, fail("当前账号未开通 AI 剪辑工作室权限")
	}
	return b.d.Studio, nil
}

func parseStudioUintID(raw json.RawMessage) (uint64, error) {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return 0, nil
	}
	if strings.HasPrefix(s, `"`) {
		var str string
		if err := json.Unmarshal(raw, &str); err != nil {
			return 0, err
		}
		str = strings.TrimSpace(str)
		if str == "" {
			return 0, nil
		}
		return strconv.ParseUint(str, 10, 64)
	}
	return strconv.ParseUint(s, 10, 64)
}

func parseStudioUintIDs(list []json.RawMessage) ([]uint64, error) {
	var out []uint64
	seen := make(map[uint64]bool, len(list))
	for _, raw := range list {
		id, err := parseStudioUintID(raw)
		if err != nil || id == 0 {
			return nil, fail("素材编号必须是正整数或数字字符串")
		}
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out, nil
}

func clampStudioWait(sec int) int {
	if sec < 0 {
		return 0
	}
	if sec > maxStudioWaitSeconds {
		return maxStudioWaitSeconds
	}
	return sec
}

func parsePlaybookBrief(e model.LibraryView) (studioPlaybookBrief, bool) {
	var d studioPlaybookData
	_ = json.Unmarshal(e.Data, &d)
	if e.Kind != "playbook" && !slices.Contains(d.Tags, "方法论") {
		return studioPlaybookBrief{}, false
	}
	return studioPlaybookBrief{
		ID:      strconv.FormatUint(e.ID, 10),
		Title:   e.Title,
		Body:    d.Body,
		Ratio:   d.Ratio,
		Seconds: d.Seconds,
		Tags:    d.Tags,
	}, true
}

func (b *AgentBridge) toolStudioListPlaybooks(ctx context.Context, tc *toolCall) (*toolOut, error) {
	st, err := b.requireStudio(tc.run.UserID)
	if err != nil {
		return nil, err
	}
	entries, err := st.ListPlaybooks(ctx, tc.run.UserID)
	if err != nil {
		return nil, fail("读取剪辑方法论失败：%v", err)
	}
	items := make([]studioPlaybookBrief, 0, len(entries))
	for _, e := range entries {
		if brief, ok := parsePlaybookBrief(e); ok {
			items = append(items, brief)
		}
	}
	payload := map[string]any{"count": len(items), "playbooks": items}
	raw, _ := json.Marshal(payload)
	summary := fmt.Sprintf("读取到 %d 份剪辑方法论", len(items))
	return &toolOut{data: payload, content: string(raw), summary: summary}, nil
}

func (b *AgentBridge) toolStudioSearchShots(ctx context.Context, tc *toolCall) (*toolOut, error) {
	st, err := b.requireStudio(tc.run.UserID)
	if err != nil {
		return nil, err
	}
	var args struct {
		Q        string            `json:"q"`
		AssetIDs []json.RawMessage `json:"asset_ids"`
		Limit    int               `json:"limit"`
	}
	if len(tc.args) > 0 && json.Unmarshal(tc.args, &args) != nil {
		return nil, fail("参数格式错误")
	}
	limit := args.Limit
	if limit <= 0 {
		limit = 20
	}
	if limit > 60 {
		limit = 60
	}
	ids, err := parseStudioUintIDs(args.AssetIDs)
	if err != nil {
		return nil, err
	}
	q := strings.TrimSpace(args.Q)
	var shots []model.StudioAssetShotView
	if len(ids) > 0 && q == "" {
		grouped, listErr := st.ListShots(ctx, tc.run.UserID, ids)
		if listErr != nil {
			return nil, fail("读取素材镜头索引失败：%v", listErr)
		}
		for _, id := range ids {
			shots = append(shots, grouped[strconv.FormatUint(id, 10)]...)
		}
		if len(shots) > limit {
			shots = shots[:limit]
		}
	} else {
		found, searchErr := st.SearchShots(ctx, tc.run.UserID, q, limit)
		if searchErr != nil {
			return nil, fail("检索全库镜头失败：%v", searchErr)
		}
		shots = filterShotsByAssets(found, ids)
	}
	payload := map[string]any{"count": len(shots), "shots": shots}
	raw, _ := json.Marshal(payload)
	summary := fmt.Sprintf("检索到 %d 条已拆镜镜头", len(shots))
	return &toolOut{data: payload, content: string(raw), summary: summary}, nil
}

func filterShotsByAssets(shots []model.StudioAssetShotView, ids []uint64) []model.StudioAssetShotView {
	if len(ids) == 0 {
		return shots
	}
	allow := make(map[uint64]bool, len(ids))
	for _, id := range ids {
		allow[id] = true
	}
	out := make([]model.StudioAssetShotView, 0, len(shots))
	for _, s := range shots {
		if allow[s.AssetID] {
			out = append(out, s)
		}
	}
	return out
}

func (b *AgentBridge) toolStudioIndexShots(ctx context.Context, tc *toolCall) (*toolOut, error) {
	st, err := b.requireStudio(tc.run.UserID)
	if err != nil {
		return nil, err
	}
	var args struct {
		AssetID     json.RawMessage `json:"asset_id"`
		WaitSeconds int             `json:"wait_seconds"`
	}
	if err := json.Unmarshal(tc.args, &args); err != nil {
		return nil, fail("参数格式错误")
	}
	assetID, err := parseStudioUintID(args.AssetID)
	if err != nil || assetID == 0 {
		return nil, fail("asset_id 必须是正整数视频素材编号")
	}
	jobID, err := st.SubmitJob(ctx, tc.run.UserID, model.StudioRequest{
		Action:      "index_shots",
		ReferenceID: assetID,
	})
	if err != nil {
		return nil, fail("提交拆镜打标任务失败：%v", err)
	}
	return b.studioJobOut(ctx, st, tc.run.UserID, jobID, clampStudioWait(args.WaitSeconds), "", "已提交拆镜打标任务")
}

func (b *AgentBridge) toolStudioSynthesizePlaybook(ctx context.Context, tc *toolCall) (*toolOut, error) {
	st, err := b.requireStudio(tc.run.UserID)
	if err != nil {
		return nil, err
	}
	var args struct {
		AssetIDs    []json.RawMessage `json:"asset_ids"`
		Topic       string            `json:"topic"`
		WaitSeconds int               `json:"wait_seconds"`
		SaveTitle   string            `json:"save_as_playbook_title"`
	}
	if err := json.Unmarshal(tc.args, &args); err != nil {
		return nil, fail("参数格式错误")
	}
	ids, err := parseStudioUintIDs(args.AssetIDs)
	if err != nil || len(ids) < 2 || len(ids) > 5 {
		return nil, fail("asset_ids 需提供 2 至 5 条 MP4 参考视频编号")
	}
	jobID, err := st.SubmitJob(ctx, tc.run.UserID, model.StudioRequest{
		Action:   "synthesize",
		AssetIDs: ids,
		Topic:    strings.TrimSpace(args.Topic),
	})
	if err != nil {
		return nil, fail("提交方法论归纳任务失败：%v", err)
	}
	return b.studioJobOut(ctx, st, tc.run.UserID, jobID, clampStudioWait(args.WaitSeconds), strings.TrimSpace(args.SaveTitle), "已提交多片方法论归纳任务")
}

func (b *AgentBridge) toolStudioProduce(ctx context.Context, tc *toolCall) (*toolOut, error) {
	st, err := b.requireStudio(tc.run.UserID)
	if err != nil {
		return nil, err
	}
	var args struct {
		Name            string            `json:"name"`
		Topic           string            `json:"topic"`
		Notes           string            `json:"notes"`
		PlaybookID      json.RawMessage   `json:"playbook_id"`
		Mode            string            `json:"mode"`
		Ratio           string            `json:"ratio"`
		DurationSeconds int               `json:"duration_seconds"`
		AssetIDs        []json.RawMessage `json:"asset_ids"`
		UseLibrary      *bool             `json:"use_library"`
		ReferenceID     json.RawMessage   `json:"reference_id"`
		Voice           *string           `json:"voice"`
		Mute            bool              `json:"mute"`
		WaitSeconds     int               `json:"wait_seconds"`
	}
	if err := json.Unmarshal(tc.args, &args); err != nil {
		return nil, fail("参数格式错误")
	}
	topic := strings.TrimSpace(args.Topic)
	if topic == "" {
		return nil, fail("topic 不能为空，请写清本片主题或故事主线")
	}
	ids, err := parseStudioUintIDs(args.AssetIDs)
	if err != nil {
		return nil, err
	}
	refID, err := parseStudioUintID(args.ReferenceID)
	if err != nil {
		return nil, fail("reference_id 格式错误")
	}
	notes, err := resolvePlaybookNotes(ctx, st, tc.run.UserID, args.PlaybookID, args.Notes)
	if err != nil {
		return nil, err
	}
	req := buildProduceRequest(args.Name, topic, notes, args.Mode, args.Ratio, args.DurationSeconds, ids, args.UseLibrary, refID, args.Voice, args.Mute)
	jobID, err := st.SubmitJob(ctx, tc.run.UserID, req)
	if err != nil {
		return nil, fail("提交自动剪辑出片任务失败：%v", err)
	}
	return b.studioJobOut(ctx, st, tc.run.UserID, jobID, clampStudioWait(args.WaitSeconds), "", "已提交工作室自动剪辑任务")
}

func resolvePlaybookNotes(ctx context.Context, st AgentStudioService, uid uint64, rawID json.RawMessage, notes string) (string, error) {
	pid, err := parseStudioUintID(rawID)
	if err != nil {
		return "", fail("playbook_id 格式错误")
	}
	notes = strings.TrimSpace(notes)
	if pid == 0 {
		return notes, nil
	}
	entries, err := st.ListPlaybooks(ctx, uid)
	if err != nil {
		return "", fail("读取方法论失败：%v", err)
	}
	for _, e := range entries {
		if e.ID != pid {
			continue
		}
		brief, _ := parsePlaybookBrief(e)
		body := strings.TrimSpace(brief.Body)
		if body == "" {
			return notes, nil
		}
		if notes == "" {
			return body, nil
		}
		return body + "\n\n补充要求：" + notes, nil
	}
	return "", fail("未找到编号为 %d 的剪辑方法论", pid)
}

func buildProduceRequest(name, topic, notes, mode, ratio string, durSec int, ids []uint64, useLib *bool, refID uint64, voice *string, mute bool) model.StudioRequest {
	if mode == "" {
		mode = "topic"
	}
	if ratio == "" {
		ratio = "16:9"
	}
	if durSec <= 0 {
		durSec = 45
	}
	if durSec > 180 {
		durSec = 180
	}
	useLibrary := len(ids) == 0
	if useLib != nil {
		useLibrary = *useLib
	}
	v := "alloy"
	if voice != nil {
		v = strings.TrimSpace(*voice)
	}
	return model.StudioRequest{
		Action:      "produce",
		Name:        strings.TrimSpace(name),
		Mode:        mode,
		Topic:       topic,
		Notes:       notes,
		Ratio:       ratio,
		DurationMS:  int64(durSec) * 1000,
		AssetIDs:    ids,
		UseLibrary:  useLibrary,
		ReferenceID: refID,
		Voice:       v,
		Mute:        mute,
	}
}

func (b *AgentBridge) toolStudioJobStatus(ctx context.Context, tc *toolCall) (*toolOut, error) {
	st, err := b.requireStudio(tc.run.UserID)
	if err != nil {
		return nil, err
	}
	var args struct {
		JobID       string `json:"job_id"`
		WaitSeconds *int   `json:"wait_seconds"`
		SaveTitle   string `json:"save_as_playbook_title"`
	}
	if err := json.Unmarshal(tc.args, &args); err != nil {
		return nil, fail("参数格式错误")
	}
	jobID := strings.TrimSpace(args.JobID)
	if jobID == "" {
		return nil, fail("job_id 不能为空")
	}
	wait := 10
	if args.WaitSeconds != nil {
		wait = clampStudioWait(*args.WaitSeconds)
	}
	return b.studioJobOut(ctx, st, tc.run.UserID, jobID, wait, strings.TrimSpace(args.SaveTitle), "查询剪辑任务进度")
}

func (b *AgentBridge) studioJobOut(ctx context.Context, st AgentStudioService, uid uint64, jobID string, waitSeconds int, saveTitle, defaultSummary string) (*toolOut, error) {
	status, err := pollStudioJob(ctx, st, uid, jobID, waitSeconds)
	if err != nil {
		return nil, fail("查询剪辑任务失败：%v", err)
	}
	out := map[string]any{
		"job_id": jobID,
		"status": status.Status,
	}
	if status.Message != "" {
		out["message"] = status.Message
	}
	if len(status.Result) > 0 {
		var parsed any
		if json.Unmarshal(status.Result, &parsed) == nil {
			out["result"] = parsed
		}
	}
	if status.Status == "succeeded" && saveTitle != "" && len(status.Result) > 0 {
		if saved, saveErr := saveSynthesizedPlaybook(ctx, st, uid, saveTitle, status.Result); saveErr == nil {
			out["saved_playbook_id"] = strconv.FormatUint(saved.ID, 10)
		}
	}
	if status.Status != "succeeded" && status.Status != "failed" {
		out["hint"] = "任务仍在后台执行，可稍后调用 studio_job_status 查询结果"
	}
	raw, _ := json.Marshal(out)
	summary := fmt.Sprintf("%s（%s）", defaultSummary, status.Status)
	return &toolOut{data: out, content: string(raw), summary: summary, isError: status.Status == "failed"}, nil
}

func pollStudioJob(ctx context.Context, st AgentStudioService, uid uint64, jobID string, waitSeconds int) (*model.StudioStatus, error) {
	deadline := time.Now().Add(time.Duration(waitSeconds) * time.Second)
	for {
		status, err := st.JobStatus(ctx, uid, jobID)
		if err != nil {
			return nil, err
		}
		if status.Status == "succeeded" || status.Status == "failed" || waitSeconds <= 0 || !time.Now().Before(deadline) {
			return status, nil
		}
		sleep := studioPollInterval
		if rem := time.Until(deadline); rem < sleep {
			sleep = rem
		}
		timer := time.NewTimer(sleep)
		select {
		case <-ctx.Done():
			timer.Stop()
			return status, nil
		case <-timer.C:
		}
	}
}

func saveSynthesizedPlaybook(ctx context.Context, st AgentStudioService, uid uint64, title string, raw json.RawMessage) (model.LibraryView, error) {
	var p struct {
		Title          string `json:"title"`
		CommonPatterns string `json:"common_patterns"`
		PacingRules    string `json:"pacing_rules"`
		NarrativeArc   string `json:"narrative_arc"`
		VoiceoverStyle string `json:"voiceover_style"`
		EditingNotes   string `json:"editing_notes"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return model.LibraryView{}, err
	}
	parts := []string{}
	if p.Title != "" {
		parts = append(parts, "【方法论】"+p.Title)
	}
	for _, kv := range [][2]string{
		{"共通规律：", p.CommonPatterns},
		{"节奏规则：", p.PacingRules},
		{"叙事弧线：", p.NarrativeArc},
		{"旁白风格：", p.VoiceoverStyle},
		{"剪辑要点：", p.EditingNotes},
	} {
		if strings.TrimSpace(kv[1]) != "" {
			parts = append(parts, kv[0]+strings.TrimSpace(kv[1]))
		}
	}
	body := strings.Join(parts, "\n")
	if body == "" {
		body = string(raw)
	}
	return st.SavePlaybook(ctx, uid, title, body, "16:9", 45)
}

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
