package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/outbound"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/studioplan"
)

// StudioConfig 只由服务器环境配置，默认不向站点用户开放付费能力。
type StudioConfig struct{ URL, Token, Users string }
type studioAssets interface {
	composeAssetOpener
	// Upload 通过站点已有嗅探、配额、存储和归属检查。
	Upload(context.Context, uint64, UploadInput) (*model.AssetView, error)
}
type studioDirector interface {
	// Plan 分析用户本次选择的素材。
	Plan(context.Context, studioplan.Input) (studioplan.Plan, error)
}

// Studio 连接剪辑规划、参考分析和动效渲染。
type Studio struct {
	cfg        StudioConfig
	assets     studioAssets
	director   studioDirector
	frames     *videoframe.Extractor
	http       *http.Client
	production *production
	shots      studioShotRepo
	sources    SourceConfig
	workshops  *Workshops
}

// NewStudio 禁止服务端跨站跳转，防止内部授权头泄露。
func NewStudio(cfg StudioConfig, assets studioAssets, director studioDirector, frames *videoframe.Extractor) *Studio {
	cfg.URL = strings.TrimRight(cfg.URL, "/")
	return &Studio{cfg: cfg, assets: assets, director: director, frames: frames, http: engineClient()}
}

func engineClient() *http.Client {
	c := outbound.Client("studio.engine", nil)
	c.Timeout = 15 * time.Minute
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return c
}

type studioVoice interface {
	Speech(context.Context, string, string) ([]byte, error)
}

func (s *Studio) allowed(uid uint64) bool {
	if s == nil {
		return false
	}
	ids := strings.Split(s.cfg.Users, ",")
	return uid != 0 && slices.ContainsFunc(ids, func(id string) bool { v := strings.TrimSpace(id); return v == "*" || v == strconv.FormatUint(uid, 10) })
}

// Allowed 返回指定用户是否已获得 AI 剪辑工作室授权。
func (s *Studio) Allowed(uid uint64) bool { return s.allowed(uid) }

// Capabilities 仅暴露布尔值。引擎离线时保留独立可用的 Astra 能力。
func (s *Studio) Capabilities(ctx context.Context, uid uint64) model.StudioCapabilities {
	var c model.StudioCapabilities
	if !s.allowed(uid) {
		return c
	}
	if s.cfg.URL != "" && s.cfg.Token != "" {
		sub, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		if b, err := s.call(sub, "capabilities", nil, 0); err == nil {
			if json.Unmarshal(b, &c) != nil {
				c = model.StudioCapabilities{}
			}
		}
	}
	c.Astra = s.director != nil
	if asr, ok := s.director.(studioTranscriber); ok {
		c.ASR = asr.ASREnabled()
	}
	if tts, ok := s.director.(studioTTSChecker); ok {
		c.TTS = tts.TTSEnabled()
	} else if _, ok := s.director.(studioVoice); ok {
		c.TTS = true
	}
	return c
}

// Check 入队前和运行时都复核用户授权及动作参数，避免配置改变后旧任务继续计费。
func (s *Studio) Check(uid uint64, r model.StudioRequest) (string, error) {
	if !s.allowed(uid) {
		return "", errcode.ErrForbidden
	}
	// 1. 路径由动作表固定，杜绝代理任意地址。
	switch r.Action {
	case "speech":
		return s.checkSpeech(r)
	case "produce":
		return s.checkProduction(r)
	case "plan":
		return s.checkPlan(r)
	case "index_shots":
		return checkIndexShots(r)
	case "inspect_reference":
		if r.ReferenceID == 0 {
			return "", errcode.ErrInvalidParams.WithMsg("请选择一条参考视频")
		}
		return r.Action, nil
	case "synthesize":
		return s.checkSynthesize(r)
	case "code_motion":
		return s.checkCodeMotion(r)
	}
	path, err := checkEngineAction(r)
	if err != nil {
		return "", err
	}
	// 2. 未配置的外部能力直接返回可诊断的错误。
	if s.cfg.URL == "" || s.cfg.Token == "" {
		return "", errcode.ErrStudioUnavailable.WithMsg("未配置剪辑引擎")
	}
	return path, nil
}

func (s *Studio) checkSpeech(r model.StudioRequest) (string, error) {
	if !slices.Contains([]string{"alloy", "echo", "nova"}, r.Voice) || strings.TrimSpace(r.Topic) == "" || len([]rune(r.Topic)) > 2000 {
		return "", errcode.ErrInvalidParams
	}
	if _, ok := s.director.(studioVoice); !ok {
		return "", errcode.ErrStudioUnavailable.WithMsg("未配置语音服务")
	}
	return "speech", nil
}

func checkIndexShots(r model.StudioRequest) (string, error) {
	if r.ReferenceID == 0 && len(r.AssetIDs) == 0 {
		return "", errcode.ErrInvalidParams
	}
	return "index_shots", nil
}

func (s *Studio) checkSynthesize(r model.StudioRequest) (string, error) {
	if len(r.AssetIDs) < 2 || len(r.AssetIDs) > 5 {
		return "", errcode.ErrInvalidParams.WithMsg("请选择 2 至 5 条 MP4 参考视频进行共通点归纳")
	}
	if _, ok := s.director.(studioStyleSynthesizer); !ok {
		return "", errcode.ErrStudioUnavailable.WithMsg("未配置 Astra")
	}
	return "synthesize", nil
}

func checkEngineAction(r model.StudioRequest) (string, error) {
	switch r.Action {
	case "popost", "firered":
		if r.ReferenceID == 0 {
			return "", errcode.ErrInvalidParams
		}
		return r.Action + "/analyze", nil
	case "hyperframes", "archive", "openmotion":
		if !slices.Contains([]string{"9:16", "16:9", "1:1"}, r.Ratio) || r.DurationMS < 500 || r.DurationMS > 60000 || strings.TrimSpace(r.Title) == "" || !slices.Contains([]string{"title", "quote", "stats"}, r.Style) {
			return "", errcode.ErrInvalidParams
		}
		return map[string]string{"hyperframes": "hyperframes/render", "archive": "openmotion/archive", "openmotion": "openmotion/import"}[r.Action], nil
	default:
		return "", errcode.ErrInvalidParams
	}
}

// checkPlan 使用占位标志校验参考模式，原片只在 worker 中加载。
func (s *Studio) checkPlan(r model.StudioRequest) (string, error) {
	i := studioplan.Input{Topic: r.Topic, Notes: r.Notes, Mode: r.Mode, Ratio: r.Ratio, DurationMS: r.DurationMS}
	if r.ReferenceID != 0 {
		if r.Mode != "reference" {
			return "", errcode.ErrInvalidParams
		}
		i.Reference = []byte{1}
	}
	if i.Validate() != nil || len(r.AssetIDs) > studioplan.MaxAssets {
		return "", errcode.ErrInvalidParams
	}
	if s.director == nil {
		return "", errcode.ErrStudioUnavailable.WithMsg("未配置 Astra")
	}
	return "plan", nil
}

// Execute 在后台处理一次明确选择的操作，不在失败时自动切换付费渠道。
func (s *Studio) Execute(ctx context.Context, uid uint64, r model.StudioRequest) (json.RawMessage, error) {
	path, err := s.Check(uid, r)
	if err != nil {
		return nil, err
	}
	// 1. 参考片和素材只通过后端用户范围读取。
	if r.Action == "speech" {
		voice, ok := s.director.(studioVoice)
		if !ok {
			return nil, errcode.ErrStudioUnavailable
		}
		b, e := voice.Speech(ctx, r.Topic, r.Voice)
		if e != nil {
			return nil, errcode.ErrStudioUnavailable.WithMsg("配音失败，请检查语音模型与额度")
		}
		fileName := "narration.mp3"
		if len(b) >= 12 && bytes.HasPrefix(b, []byte("RIFF")) && bytes.Equal(b[8:12], []byte("WAVE")) {
			fileName = "narration.wav"
		}
		v, e := s.assets.Upload(ctx, uid, UploadInput{FileName: fileName, Size: int64(len(b)), Body: bytes.NewReader(b)})
		if e != nil {
			return nil, e
		}
		return json.Marshal(v)
	}
	if r.Action == "plan" {
		r.AssetIDs = s.resolveLibraryAssets(ctx, uid, r)
		return s.plan(ctx, uid, r)
	}
	if r.Action == "index_shots" {
		return s.indexShots(ctx, uid, r)
	}
	if r.Action == "inspect_reference" {
		return s.inspectReference(ctx, uid, r.ReferenceID)
	}
	if r.Action == "synthesize" {
		return s.synthesizeStyle(ctx, uid, r)
	}
	if r.Action == "code_motion" {
		return s.renderCodeMotion(ctx, uid, r)
	}
	var data []byte
	if r.Action == "popost" || r.Action == "firered" {
		_, data, err = s.read(ctx, uid, r.ReferenceID, true)
	} else {
		// 动效引擎只接收展示参数，避免把原文和其他素材一并发送。
		data, err = json.Marshal(map[string]any{"title": r.Title, "subtitle": r.Subtitle, "duration_ms": r.DurationMS, "style": r.Style, "ratio": r.Ratio, "accent": r.Accent})
	}
	if err != nil {
		return nil, err
	}
	// 2. 渲染结果走标准上传；源工程以小型 ZIP 提供给 OpenMotion。
	return s.call(ctx, path, data, uid)
}

// read 控制单文件读取上限，明确校验素材所属用户和媒体类型。
func (s *Studio) read(ctx context.Context, uid, id uint64, reference bool) (*model.Asset, []byte, error) {
	f, err := s.assets.Open(ctx, uid, id)
	if err != nil {
		return nil, nil, errcode.ErrAssetNotFound
	}
	defer func() { _ = f.Body.Close() }()
	a := f.Asset
	if a == nil || a.UserID != uid || a.ID != id || a.Kind != "video" && (reference || a.Kind != "image") {
		return nil, nil, errcode.ErrAssetNotFound
	}
	if reference && a.MimeType != "video/mp4" {
		return nil, nil, errcode.ErrAssetInvalid.WithMsg("参考片请上传 MP4")
	}
	const maxBytes = studioplan.MaxReferenceBytes
	if a.ByteSize > maxBytes {
		return nil, nil, assetTooLarge(maxBytes)
	}
	b, err := io.ReadAll(io.LimitReader(f.Body, maxBytes+1))
	if err != nil || len(b) == 0 || len(b) > maxBytes {
		return nil, nil, errcode.ErrAssetInvalid
	}
	return a, b, nil
}

// assetPreviews 从本片可用素材中提取缩略图，文件路径不交给模型。
func (s *Studio) assetPreviews(ctx context.Context, b []byte, times []int64) []studioplan.Preview {
	if s.frames == nil {
		return nil
	}
	path, cleanup, err := writeStudioTemp(b)
	if err != nil {
		return nil
	}
	defer cleanup()
	return s.previewFrames(ctx, path, times)
}

func (s *Studio) previewFrames(ctx context.Context, path string, times []int64) []studioplan.Preview {
	var frames []studioplan.Preview
	for _, ms := range times {
		frame, e := s.frames.Frame(ctx, path, float64(ms)/1000, videoframe.FrameOpts{Format: videoframe.JPEG, MaxEdge: 480})
		if e == nil && len(frame) > 0 && len(frame) <= 256<<10 {
			frames = append(frames, studioplan.Preview{AtMS: ms, JPEG: frame})
		}
	}
	return frames
}

// plan 只把用于选片的帧和用户授权的参考片交给导演。
func (s *Studio) plan(ctx context.Context, uid uint64, r model.StudioRequest) (json.RawMessage, error) {
	in := studioplan.Input{AutoCut: r.Action == "produce", Mode: r.Mode, Topic: r.Topic, DurationMS: r.DurationMS, Ratio: r.Ratio, Notes: r.Notes}
	for _, id := range r.AssetIDs {
		a, b, err := s.read(ctx, uid, id, false)
		if err != nil {
			return nil, err
		}
		item := studioplan.Asset{ID: id, Name: a.FileName, DurationMS: a.DurationMs, Kind: a.Kind}
		if a.Kind == "image" {
			frames := s.assetPreviews(ctx, b, []int64{0})
			if len(frames) > 0 {
				item.FrameJPEG = frames[0].JPEG
			}
		} else {
			item.Frames = s.assetPreviews(ctx, b, studioplan.PreviewTimes(a.DurationMs))
		}
		in.Assets = append(in.Assets, item)
	}
	// 自动挂载素材池里已建立的镜头语义目录，让导演按真实切点挑镜。
	s.attachIndexedShots(ctx, uid, in.Assets)
	if r.ReferenceID != 0 {
		a, b, err := s.read(ctx, uid, r.ReferenceID, true)
		if err != nil {
			return nil, err
		}
		in.Reference = b
		sample := s.sampleReference(ctx, a, b)
		in.ReferenceFrames, in.CutsMS = sample.Frames, sample.CutsMS
		in.PausesMS, in.Transcript = sample.PausesMS, sample.Transcript
	}
	plan, err := s.director.Plan(ctx, in)
	switch {
	case errors.Is(err, studioplan.ErrCleanup):
		return nil, errcode.ErrStudioUnavailable.WithMsg("上游参考片清理未确认，请管理员检查")
	case errors.Is(err, studioplan.ErrInvalidInput):
		return nil, errcode.ErrInvalidParams.WithMsg("请检查素材类型、时长和输入限制")
	case errors.Is(err, studioplan.ErrInvalidPlan):
		return nil, errcode.ErrInvalidParams.WithMsg("模型返回的镜头与素材或时长不匹配，请调整要求")
	case err != nil:
		return nil, errcode.ErrStudioUnavailable.WithMsg("Astra 规划失败，请检查模型配置、额度和视频理解支持")
	}
	return json.Marshal(plan)
}

// call 仅访问管理员配置的内部服务，限制响应大小且不透传上游错误正文。
func (s *Studio) call(ctx context.Context, path string, data []byte, uid uint64) (json.RawMessage, error) {
	method := http.MethodPost
	if data == nil {
		method = http.MethodGet
	}
	req, err := http.NewRequestWithContext(outbound.WithPrivateURL(ctx), method, s.cfg.URL+"/v1/"+path, bytes.NewReader(data))
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	req.Header.Set("Authorization", "Bearer "+s.cfg.Token)
	req.Header.Set("Content-Type", "application/json")
	if strings.HasSuffix(path, "/analyze") {
		req.Header.Set("Content-Type", "video/mp4")
	}
	res, err := s.http.Do(req)
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		return nil, errcode.ErrStudioUnavailable.WithMsg(fmt.Sprintf("剪辑引擎 %s 返回 %d，请检查配置及素材", path, res.StatusCode))
	}
	if path == "hyperframes/render" {
		v, e := s.assets.Upload(ctx, uid, UploadInput{FileName: "motion.mp4", Body: res.Body, Size: res.ContentLength})
		if e != nil {
			return nil, e
		}
		if v.Kind != "video" {
			return nil, errcode.ErrAssetInvalid
		}
		return json.Marshal(v)
	}
	const limit = 4 << 20
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(b) == 0 || len(b) > limit {
		return nil, errcode.ErrStudioUnavailable
	}
	if path == "openmotion/archive" {
		return json.Marshal(map[string][]byte{"zip": b})
	}
	if !json.Valid(b) {
		return nil, errcode.ErrStudioUnavailable
	}
	return b, nil
}