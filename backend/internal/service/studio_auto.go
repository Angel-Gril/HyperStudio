package service

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/studioedit"
	"video-canvas/internal/studioplan"
)

type studioLibrary interface {
	// View 按所有者取得素材信息与站内稳定地址。
	View(context.Context, uint64, uint64) (*model.AssetView, error)
}
type studioCanvas interface {
	// Create 保存一份独立的可编辑工程。
	Create(context.Context, uint64, *model.CreateCanvasProjectReq) (*model.CanvasProject, error)
}
type studioRenderer interface {
	// RenderCutExport 合成并持久登记成片素材。
	RenderCutExport(context.Context, model.StudioRenderResult, string, json.RawMessage) (string, error)
}
type production struct {
	library  studioLibrary
	canvas   studioCanvas
	renderer studioRenderer
}

type productionOutput struct {
	Plan       studioplan.Plan   `json:"plan"`
	Assets     []model.AssetView `json:"assets"`
	VoiceID    uint64            `json:"voice_id"`
	ShotVoices map[int]uint64    `json:"shot_voices,omitempty"`
	Canvas     string            `json:"canvas"`
	Asset      *model.AssetView  `json:"asset,omitempty"`
	Warning    string            `json:"warning,omitempty"`
}

// WithProduction 连接已有的用户素材库、画布与合成服务。
func (s *Studio) WithProduction(lib studioLibrary, c studioCanvas, renderer studioRenderer) *Studio {
	s.production = &production{lib, c, renderer}
	return s
}

// checkProduction 对串行创建的动效镜头设置时长边界。未选择 AI 配音时不产生语音费用。
func (s *Studio) checkProduction(r model.StudioRequest) (string, error) {
	if r.DurationMS > 180000 || !slices.Contains([]string{"", "alloy", "nova", "echo"}, r.Voice) || r.Voice != "" && r.VoiceID != 0 {
		return "", errcode.ErrInvalidParams
	}
	if s.production == nil || s.cfg.URL == "" || s.cfg.Token == "" {
		return "", errcode.ErrStudioUnavailable
	}
	if _, err := s.checkPlan(r); err != nil {
		return "", err
	}
	return "produce", nil
}

// Run 接收 River 分配的唯一编号，用同一任务完成从规划到导出的全部操作。
func (s *Studio) Run(ctx context.Context, uid uint64, job int64, r model.StudioRequest) (json.RawMessage, error) {
	if r.Action != "produce" {
		return s.Execute(ctx, uid, r)
	}
	if _, err := s.Check(uid, r); err != nil {
		return nil, err
	}
	// 1. 模型计费前检查音轨归属。普通画面素材在规划时逐一校验。
	media := map[uint64]model.AssetView{}
	for _, id := range []uint64{r.VoiceID, r.MusicID} {
		if id == 0 {
			continue
		}
		a, e := s.production.library.View(ctx, uid, id)
		if e != nil || a.Kind != "audio" || a.DurationMs < 500 {
			return nil, errcode.ErrAssetInvalid
		}
		media[id] = *a
	}
	// 2. 开启全库镜头检索时先召回匹配素材并入本次可用素材集合，确保后续 prepare 放行并带回前端。
	r.AssetIDs = s.resolveLibraryAssets(ctx, uid, r)
	raw, err := s.plan(ctx, uid, r)
	if err != nil {
		return nil, err
	}
	var out productionOutput
	if json.Unmarshal(raw, &out.Plan) != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	// 2. 任一后续阶段失败时保留成功的规划和素材，避免用户为重试重新消耗模型额度。
	out.VoiceID = r.VoiceID
	if err = s.prepare(ctx, uid, r, &out, media); err != nil {
		out.Warning = "自动制作未完成，已保存脚本与可用镜头。"
		var biz *errcode.Error
		if errors.As(err, &biz) {
			out.Warning += biz.Msg
		}
		return json.Marshal(out)
	}
	if err = s.finish(ctx, uid, job, r, &out, media); err != nil {
		out.Warning = "合成未完成，请检查素材区间并从草稿重新导出。"
	}
	return json.Marshal(out)
}

// prepare 只允许使用本次授权的素材，逐镜生成本地动效，不自动下单写实视频。
func (s *Studio) prepare(ctx context.Context, uid uint64, r model.StudioRequest, out *productionOutput, media map[uint64]model.AssetView) error {
	for i, shot := range out.Plan.Shots {
		if shot.Kind == "asset" && slices.Contains(r.AssetIDs, shot.AssetID) {
			if _, ok := media[shot.AssetID]; ok {
				continue
			}
			a, err := s.production.library.View(ctx, uid, shot.AssetID)
			if err != nil {
				return errcode.ErrAssetNotFound
			}
			media[a.ID] = *a
			if r.UseLibrary {
				out.Assets = append(out.Assets, *a)
			}
			continue
		}
		if shot.Kind != "motion" {
			return errcode.ErrInvalidParams
		}
		// 字幕由多轨合成统一烧录，避免在动效画面中二次叠字。
		input := model.StudioRequest{Action: "hyperframes", Title: shot.Title, Style: shot.Style, Ratio: r.Ratio, DurationMS: shot.OutMS, Accent: shot.Accent}
		if shot.Code != nil && strings.TrimSpace(shot.Code.HTML) != "" {
			mediaSlots := make([]model.CodeMediaSlot, 0, len(shot.Code.Media))
			for _, m := range shot.Code.Media {
				mediaSlots = append(mediaSlots, model.CodeMediaSlot{Slot: m.Slot, AssetID: m.AssetID, InMS: m.InMS, OutMS: m.OutMS, AsFrame: m.AsFrame})
			}
			input = model.StudioRequest{
				Action:     "code_motion",
				Title:      shot.Title,
				Ratio:      r.Ratio,
				DurationMS: shot.OutMS,
				CodeHTML:   shot.Code.HTML,
				CodeCSS:    shot.Code.CSS,
				CodeScript: shot.Code.Script,
				CodeFPS:    shot.Code.FPS,
				CodeMedia:  mediaSlots,
			}
		}
		a, err := s.material(ctx, uid, input)
		if err != nil {
			return errcode.ErrStudioUnavailable.WithMsg("请检查 HyperFrames 服务。")
		}
		media[a.ID] = a
		out.Assets = append(out.Assets, a)
		out.Plan.Shots[i].AssetID = a.ID
		if a.DurationMs < shot.OutMS {
			out.Plan.Shots[i].OutMS = a.DurationMs
		}
	}
	if r.Voice == "" {
		return nil
	}
	return s.narrate(ctx, uid, r, out, media)
}

// narrate 只在明确指定音色时调用语音模型。
// 当镜头包含逐镜旁白时按镜合成并自动微调对应镜头区间以贴合实际语速；否则回退为整稿单轨配音。
func (s *Studio) narrate(ctx context.Context, uid uint64, r model.StudioRequest, out *productionOutput, media map[uint64]model.AssetView) error {
	hasPerShot, totalRunes := countShotVoiceover(out.Plan.Shots)
	if hasPerShot && totalRunes <= 2000 {
		return s.narratePerShot(ctx, uid, r.Voice, out, media)
	}
	text := strings.TrimSpace(out.Plan.Script)
	if text == "" {
		return nil
	}
	a, err := s.material(ctx, uid, model.StudioRequest{Action: "speech", Topic: text, Voice: r.Voice})
	if err != nil {
		return errcode.ErrStudioUnavailable.WithMsg("请检查配音服务或缩短旁白。")
	}
	media[a.ID] = a
	out.Assets = append(out.Assets, a)
	out.VoiceID = a.ID
	if a.DurationMs > r.DurationMS+100 {
		return errcode.ErrInvalidParams.WithMsg("配音长于画面，请调整后导出。")
	}
	return nil
}

func countShotVoiceover(shots []studioplan.Shot) (bool, int) {
	has := false
	total := 0
	for _, sh := range shots {
		if line := strings.TrimSpace(sh.Voiceover); line != "" {
			has = true
			total += len([]rune(line))
		}
	}
	return has, total
}

func (s *Studio) narratePerShot(ctx context.Context, uid uint64, voice string, out *productionOutput, media map[uint64]model.AssetView) error {
	out.ShotVoices = make(map[int]uint64)
	for i, shot := range out.Plan.Shots {
		line := strings.TrimSpace(shot.Voiceover)
		if line == "" {
			continue
		}
		a, err := s.material(ctx, uid, model.StudioRequest{Action: "speech", Topic: line, Voice: voice})
		if err != nil {
			return errcode.ErrStudioUnavailable.WithMsg("请检查配音服务或缩短旁白。")
		}
		media[a.ID] = a
		out.Assets = append(out.Assets, a)
		out.ShotVoices[i] = a.ID
		if out.VoiceID == 0 {
			out.VoiceID = a.ID
		}
		alignShotToVoice(&out.Plan.Shots[i], media[shot.AssetID], a.DurationMs)
	}
	return nil
}

func alignShotToVoice(shot *studioplan.Shot, vis model.AssetView, voiceMS int64) {
	if vis.ID == 0 || voiceMS <= shot.OutMS-shot.InMS {
		return
	}
	limit := vis.DurationMs
	if vis.Kind == "image" {
		limit = 30000
	}
	if target := min(shot.InMS+voiceMS+150, limit); target > shot.OutMS {
		shot.OutMS = target
	}
}

// material 复用单步引擎和入库校验。
func (s *Studio) material(ctx context.Context, uid uint64, r model.StudioRequest) (model.AssetView, error) {
	var v model.AssetView
	b, err := s.Execute(ctx, uid, r)
	if err != nil {
		return v, err
	}
	if json.Unmarshal(b, &v) != nil || v.ID == 0 || v.DurationMs < 500 {
		return v, errcode.ErrAssetInvalid
	}
	return v, nil
}

// finish 在编码前保存画布，保留对中间工程的独立访问。
func (s *Studio) finish(ctx context.Context, uid uint64, job int64, r model.StudioRequest, out *productionOutput, media map[uint64]model.AssetView) error {
	graph, tracks, err := studioedit.BuildWithVoices(out.Plan, r.Ratio, media, out.VoiceID, out.ShotVoices, r.MusicID, r.Mute || r.Voice != "")
	if err != nil {
		return errcode.ErrInvalidParams
	}
	canvas, err := s.production.canvas.Create(ctx, uid, &model.CreateCanvasProjectReq{Title: strings.TrimSpace(r.Name) + " · 自动剪辑", PayloadJSON: graph})
	if err != nil {
		return err
	}
	out.Canvas = idcodec.Encode(canvas.ID)
	ref := model.StudioRenderResult{UserID: uid, JobID: job, CanvasID: canvas.ID}
	id, err := s.production.renderer.RenderCutExport(ctx, ref, r.Ratio, tracks)
	if err != nil {
		return err
	}
	assetID, err := strconv.ParseUint(id, 10, 64)
	if err != nil {
		return err
	}
	out.Asset, err = s.production.library.View(ctx, uid, assetID)
	return err
}
