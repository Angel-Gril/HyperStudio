package service

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sort"
	"strconv"
	"strings"

	"gorm.io/datatypes"

	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/studioplan"
)

const (
	// minIndexedShotMS 合并短于 800 毫秒的过碎切点，避免纪录片画面抖动产生无效碎片。
	minIndexedShotMS = 800
	// maxIndexedShotsPerVideo 限制单条视频落库的最大镜头数，兼顾长片覆盖与视觉打标耗时。
	maxIndexedShotsPerVideo = 48
	// fallbackSegmentMS 当视频无明显硬切（如长航拍镜头）时，按 8 秒均匀分段建索引。
	fallbackSegmentMS = 8000
)

type studioShotRepo interface {
	// ListByAssets 按当前用户和素材编号批量查询镜头索引。
	ListByAssets(context.Context, uint64, []uint64) ([]model.StudioAssetShot, error)
	// ListAllByUser 查询当前用户全库已索引的镜头记录。
	ListAllByUser(context.Context, uint64, int) ([]model.StudioAssetShot, error)
	// ReplaceForAsset 原子替换单条素材的镜头索引。
	ReplaceForAsset(context.Context, uint64, uint64, []model.StudioAssetShot) error
}

type studioShotDescriber interface {
	// DescribeShots 对拆出的镜头中点图批量生成语义标签。
	DescribeShots(context.Context, []studioplan.ShotFrame) ([]studioplan.ShotMeta, error)
}

type studioStyleSynthesizer interface {
	// SynthesizeStyle 横向对比多条参考片提炼可复用剪辑方法论。
	SynthesizeStyle(context.Context, string, []studioplan.ReferenceSample) (studioplan.StylePlaybook, error)
}

type studioTranscriber interface {
	// ASREnabled 报告是否已配置语音转写端点。
	ASREnabled() bool
	// Transcribe 将单声道 MP3 转写为带时间轴的逐字稿。
	Transcribe(context.Context, []byte) ([]studioplan.TranscriptSegment, error)
}

type studioTTSChecker interface {
	// TTSEnabled 报告是否已配置配音端点。
	TTSEnabled() bool
}

// WithShots 绑定素材镜头语义索引仓储。
func (s *Studio) WithShots(repo studioShotRepo) *Studio {
	s.shots = repo
	return s
}

// ListShots 返回当前用户指定素材集合已建立的镜头索引，按素材编号分组。
func (s *Studio) ListShots(ctx context.Context, uid uint64, assetIDs []uint64) (map[string][]model.StudioAssetShotView, error) {
	// 1. 仅授权账号可读取剪辑镜头索引。
	if !s.allowed(uid) {
		return nil, errcode.ErrForbidden
	}
	if len(assetIDs) > studioplan.MaxAssets {
		return nil, errcode.ErrInvalidParams
	}
	result := make(map[string][]model.StudioAssetShotView, len(assetIDs))
	if s.shots == nil || len(assetIDs) == 0 {
		return result, nil
	}
	// 2. 仓储查询强制带 user_id 条件，不会泄漏他人素材的镜头索引。
	rows, err := s.shots.ListByAssets(ctx, uid, assetIDs)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		key := strconv.FormatUint(row.AssetID, 10)
		result[key] = append(result[key], row.ToView())
	}
	return result, nil
}

// inspectReference 只量参考片的视觉切点。空镜头列表表示连续画面，不能用索引的均分段补点。
func (s *Studio) inspectReference(ctx context.Context, uid, assetID uint64) (json.RawMessage, error) {
	// 1. 只读取本人的参考片，测量过程不调用模型，也不写入制作素材索引。
	asset, data, err := s.read(ctx, uid, assetID, true)
	if err != nil {
		return nil, err
	}
	if s.frames == nil {
		return nil, errcode.ErrStudioUnavailable.WithMsg("未配置本地视频处理")
	}
	path, cleanup, err := writeStudioTemp(data)
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	defer cleanup()
	duration := s.resolveVideoDuration(ctx, asset.DurationMs, path)
	if duration < drama.MinClipMS {
		return nil, errcode.ErrAssetInvalid.WithMsg("请检查参考视频能否播放且时长至少 0.5 秒")
	}

	// 2. 同一毫秒只保留一次，越界时间和首尾不计作切点。分析不完整时交给剪辑者手标。
	points, black, err := s.frames.ReferenceCuts(ctx, path, duration)
	if err != nil {
		if errors.Is(err, videoframe.ErrBusy) || errors.Is(err, videoframe.ErrTimeout) {
			return nil, errcode.ErrStudioUnavailable.WithMsg("切点检测繁忙或超时，请稍后重试或缩短参考片")
		}
		return nil, errcode.ErrStudioUnavailable.WithMsg("无法检测画面切点，请检查 FFmpeg 和视频编码")
	}
	if len(points) > 1000 {
		return nil, errcode.ErrAssetInvalid.WithMsg("参考片超过 1000 个候选切点，请按段分析")
	}
	return json.Marshal(map[string]any{
		"asset_id":    strconv.FormatUint(assetID, 10),
		"duration_ms": duration,
		"cuts_ms":     points,
		"black_ms":    black,
	})
}

// indexShots 对单条视频素材自动拆镜、抽中点帧并调用视觉模型打标，结果写入 studio_asset_shots。
func (s *Studio) indexShots(ctx context.Context, uid uint64, r model.StudioRequest) (json.RawMessage, error) {
	// 1. 定位目标视频素材并校验用户归属与 MP4 格式。
	assetID := r.ReferenceID
	if assetID == 0 && len(r.AssetIDs) > 0 {
		assetID = r.AssetIDs[0]
	}
	a, data, err := s.read(ctx, uid, assetID, true)
	if err != nil {
		return nil, err
	}
	// 2. 将视频写入临时文件，补齐时长并提取场景切点（优先 FireRed，失败退回本地 FFmpeg）。
	tmpPath, cleanup, err := writeStudioTemp(data)
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	defer cleanup()

	durationMS := s.resolveVideoDuration(ctx, a.DurationMs, tmpPath)
	if durationMS < drama.MinClipMS {
		return nil, errcode.ErrAssetInvalid.WithMsg("视频时长不足 0.5 秒，无法建立镜头索引")
	}

	// 3. 抽中点缩略图并调用视觉模型产出语义标签，再原子替换落库。
	segments := s.detectShotSegments(ctx, data, tmpPath, durationMS)
	metas := s.describeShotSegments(ctx, tmpPath, segments)
	views, err := s.saveShotIndex(ctx, uid, assetID, metas)
	if err != nil {
		return nil, err
	}
	return json.Marshal(map[string]any{
		"asset_id": strconv.FormatUint(assetID, 10),
		"count":    len(views),
		"shots":    views,
	})
}

func (s *Studio) resolveVideoDuration(ctx context.Context, known int64, tmpPath string) int64 {
	if known >= drama.MinClipMS || s.frames == nil {
		return known
	}
	if d, err := s.frames.Duration(ctx, tmpPath); err == nil {
		return int64(d*1000 + 0.5)
	}
	return known
}

func (s *Studio) describeShotSegments(ctx context.Context, tmpPath string, segments [][2]int64) []studioplan.ShotMeta {
	frames := make([]studioplan.ShotFrame, 0, len(segments))
	metas := make([]studioplan.ShotMeta, 0, len(segments))
	for i, seg := range segments {
		mid := (seg[0] + seg[1]) / 2
		var jpg []byte
		if s.frames != nil {
			if f, e := s.frames.Frame(ctx, tmpPath, float64(mid)/1000, videoframe.FrameOpts{Format: videoframe.JPEG, MaxEdge: 480}); e == nil && len(f) > 0 && len(f) <= 256<<10 {
				jpg = f
			}
		}
		frames = append(frames, studioplan.ShotFrame{Index: i, InMS: seg[0], OutMS: seg[1], JPEG: jpg})
		metas = append(metas, studioplan.ShotMeta{Index: i, InMS: seg[0], OutMS: seg[1], Tags: []string{}})
	}
	describer, ok := s.director.(studioShotDescriber)
	if !ok {
		return metas
	}
	var valid []studioplan.ShotFrame
	for _, f := range frames {
		if len(f.JPEG) > 0 {
			valid = append(valid, f)
		}
	}
	if len(valid) == 0 {
		return metas
	}
	described, err := describer.DescribeShots(ctx, valid)
	if err != nil {
		return metas
	}
	for _, m := range described {
		if m.Index >= 0 && m.Index < len(metas) {
			metas[m.Index] = m
		}
	}
	return metas
}

func (s *Studio) saveShotIndex(ctx context.Context, uid, assetID uint64, metas []studioplan.ShotMeta) ([]model.StudioAssetShotView, error) {
	rows := make([]model.StudioAssetShot, 0, len(metas))
	for i, m := range metas {
		tags := m.Tags
		if tags == nil {
			tags = []string{}
		}
		tagsRaw, _ := json.Marshal(tags)
		rows = append(rows, model.StudioAssetShot{
			UserID:    uid,
			AssetID:   assetID,
			ShotIndex: i,
			InMS:      m.InMS,
			OutMS:     m.OutMS,
			ShotType:  m.ShotType,
			Subject:   m.Subject,
			Mood:      m.Mood,
			Summary:   m.Summary,
			Tags:      datatypes.JSON(tagsRaw),
		})
	}
	if s.shots != nil {
		if err := s.shots.ReplaceForAsset(ctx, uid, assetID, rows); err != nil {
			return nil, err
		}
	}
	views := make([]model.StudioAssetShotView, 0, len(rows))
	for _, row := range rows {
		views = append(views, row.ToView())
	}
	return views, nil
}

// detectShotSegments 对大于 45 MiB 的 4K/长视频优先使用降采样 FFmpeg 场景切点避免小内存容器 OOM，
// 其余短片优先使用 FireRed TransNetV2，无结果时互相兜底。
func (s *Studio) detectShotSegments(ctx context.Context, videoBytes []byte, tmpPath string, durationMS int64) [][2]int64 {
	var points []int64
	if len(videoBytes) > 45<<20 {
		points = s.ffmpegCuts(ctx, tmpPath, durationMS)
		if len(points) == 0 {
			points = s.fireRedCuts(ctx, videoBytes, durationMS)
		}
	} else {
		points = s.fireRedCuts(ctx, videoBytes, durationMS)
		if len(points) == 0 {
			points = s.ffmpegCuts(ctx, tmpPath, durationMS)
		}
	}
	return BuildShotSegments(durationMS, points, minIndexedShotMS, maxIndexedShotsPerVideo)
}

func (s *Studio) fireRedCuts(ctx context.Context, videoBytes []byte, durationMS int64) []int64 {
	if s.cfg.URL == "" || s.cfg.Token == "" {
		return nil
	}
	raw, err := s.call(ctx, "firered/analyze", videoBytes, 0)
	if err != nil {
		return nil
	}
	var parsed struct {
		Shots []struct {
			EndMS int64 `json:"end_ms"`
		} `json:"shots"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return nil
	}
	points := make([]int64, 0, len(parsed.Shots))
	for _, sh := range parsed.Shots {
		if sh.EndMS > 0 && sh.EndMS < durationMS {
			points = append(points, sh.EndMS)
		}
	}
	return points
}

func (s *Studio) ffmpegCuts(ctx context.Context, tmpPath string, durationMS int64) []int64 {
	if s.frames == nil {
		return nil
	}
	cuts, err := s.frames.Cuts(ctx, tmpPath, 0)
	if err != nil {
		return nil
	}
	points := make([]int64, 0, len(cuts))
	for _, sec := range cuts {
		if ms := int64(sec*1000 + 0.5); ms > 0 && ms < durationMS {
			points = append(points, ms)
		}
	}
	return points
}

// BuildShotSegments 将切点毫秒序列规整为不重叠的 [in_ms, out_ms] 区间，合并过短碎片并控制总镜头上限。
func BuildShotSegments(durationMS int64, cutsMS []int64, minShotMS int64, maxShots int) [][2]int64 {
	if durationMS < drama.MinClipMS {
		return nil
	}
	minShotMS = max(minShotMS, drama.MinClipMS)
	if maxShots <= 0 {
		maxShots = maxIndexedShotsPerVideo
	}
	merged := mergeShotCuts(durationMS, cutsMS, minShotMS)
	// 如果整段视频没有检测到明显硬切（如长航拍镜头），按约 8 秒均匀拆段方便模型选取局部区间。
	if len(merged) == 1 && durationMS >= fallbackSegmentMS*2 {
		merged = uniformShotSegments(durationMS, maxShots)
	}
	return capShotSegments(merged, maxShots)
}

func mergeShotCuts(durationMS int64, cutsMS []int64, minShotMS int64) [][2]int64 {
	sorted := make([]int64, 0, len(cutsMS))
	for _, c := range cutsMS {
		if c > 0 && c < durationMS {
			sorted = append(sorted, c)
		}
	}
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	var merged [][2]int64
	start := int64(0)
	for _, cut := range sorted {
		if cut-start < minShotMS || durationMS-cut < drama.MinClipMS {
			continue
		}
		merged = append(merged, [2]int64{start, cut})
		start = cut
	}
	return append(merged, [2]int64{start, durationMS})
}

func uniformShotSegments(durationMS int64, maxShots int) [][2]int64 {
	count := min(int(durationMS/fallbackSegmentMS), maxShots)
	out := make([][2]int64, 0, count)
	for i := range count {
		s := durationMS * int64(i) / int64(count)
		e := durationMS * int64(i+1) / int64(count)
		if e-s >= drama.MinClipMS {
			out = append(out, [2]int64{s, e})
		}
	}
	return out
}

func capShotSegments(segments [][2]int64, maxShots int) [][2]int64 {
	if len(segments) <= maxShots {
		return segments
	}
	out := make([][2]int64, 0, maxShots)
	for i := range maxShots {
		idx := i * (len(segments) - 1) / (maxShots - 1)
		out = append(out, segments[idx])
	}
	return out
}

// attachIndexedShots 在规划前自动为素材池中的视频挂载已保存的镜头目录，减少长片盲选。
func (s *Studio) attachIndexedShots(ctx context.Context, uid uint64, assets []studioplan.Asset) {
	if s.shots == nil || len(assets) == 0 {
		return
	}
	ids := videoAssetIDs(assets)
	if len(ids) == 0 {
		return
	}
	rows, err := s.shots.ListByAssets(ctx, uid, ids)
	if err != nil || len(rows) == 0 {
		return
	}
	byAsset := groupIndexedShots(rows)
	for i := range assets {
		assets[i].Shots = filterValidAssetShots(byAsset[assets[i].ID], assets[i].DurationMS)
	}
}

func videoAssetIDs(assets []studioplan.Asset) []uint64 {
	ids := make([]uint64, 0, len(assets))
	for _, a := range assets {
		if a.Kind == drama.MediaVideo {
			ids = append(ids, a.ID)
		}
	}
	return ids
}

func groupIndexedShots(rows []model.StudioAssetShot) map[uint64][]studioplan.AssetShot {
	byAsset := make(map[uint64][]studioplan.AssetShot)
	for _, row := range rows {
		if len(byAsset[row.AssetID]) >= studioplan.MaxIndexedShots {
			continue
		}
		v := row.ToView()
		byAsset[row.AssetID] = append(byAsset[row.AssetID], studioplan.AssetShot{
			InMS: v.InMS, OutMS: v.OutMS, ShotType: v.ShotType,
			Subject: v.Subject, Mood: v.Mood, Summary: v.Summary, Tags: v.Tags,
		})
	}
	return byAsset
}

func filterValidAssetShots(shots []studioplan.AssetShot, durationMS int64) []studioplan.AssetShot {
	if len(shots) == 0 {
		return nil
	}
	valid := make([]studioplan.AssetShot, 0, len(shots))
	for _, sh := range shots {
		if sh.InMS >= 0 && sh.OutMS > sh.InMS && sh.OutMS <= durationMS {
			valid = append(valid, sh)
		}
	}
	return valid
}

// sampleReference 单片规划和多片归纳使用同一组画面边界。未完成的检测不推断为一镜到底。
func (s *Studio) sampleReference(ctx context.Context, asset *model.Asset, data []byte) studioplan.ReferenceSample {
	sample := studioplan.ReferenceSample{Name: asset.FileName, DurationMS: asset.DurationMs}
	if s.frames == nil {
		return sample
	}
	// 1. 复用同一份临时视频，补全缺失时长，并独立收集可用的画面与声音证据。
	path, cleanup, err := writeStudioTemp(data)
	if err != nil {
		return sample
	}
	defer cleanup()
	sample.DurationMS = s.resolveVideoDuration(ctx, sample.DurationMS, path)
	sample.Frames = s.previewFrames(ctx, path, studioplan.ReferencePreviewTimes(sample.DurationMS))
	sample.PausesMS, sample.Transcript = s.enrichReferenceAudio(ctx, path)
	if sample.DurationMS <= 0 {
		return sample
	}
	// 2. 与画布中手动回看的检测保持同一口径，黑场过渡只计算一次。
	cuts, black, err := s.frames.ReferenceCuts(ctx, path, sample.DurationMS)
	if err != nil || len(cuts) > 1000 {
		return sample
	}
	sample.CutsMS, sample.BlackMS = cuts, black
	sample.ShotCount = len(cuts) + 1
	sample.AvgShotMS = sample.DurationMS / int64(sample.ShotCount)
	sample.OpeningShotMS = sample.DurationMS
	if len(cuts) > 0 {
		sample.OpeningShotMS = cuts[0]
	}
	return sample
}

// enrichReferenceAudio 从参考片本地提取音频停顿点，并在配置了 ASR 时转写带时间轴的逐字稿。
func (s *Studio) enrichReferenceAudio(ctx context.Context, tmpPath string) (pausesMS []int64, transcript []studioplan.TranscriptSegment) {
	if pauses, e := s.frames.AudioPauses(ctx, tmpPath); e == nil && len(pauses) > 0 {
		pausesMS = pauses[:min(len(pauses), 1000)]
	}
	asr, ok := s.director.(studioTranscriber)
	if !ok || !asr.ASREnabled() {
		return pausesMS, nil
	}
	audioFile, err := os.CreateTemp("", "studio-asr-*.mp3")
	if err != nil {
		return pausesMS, nil
	}
	audioPath := audioFile.Name()
	_ = audioFile.Close()
	defer func() { _ = os.Remove(audioPath) }()

	if err = s.frames.ExtractAudio(ctx, tmpPath, audioPath); err != nil {
		return pausesMS, nil
	}
	audioBytes, err := os.ReadFile(audioPath) //nolint:gosec // audioPath 由 os.CreateTemp 在服务端临时目录生成，不含用户输入
	if err != nil || len(audioBytes) == 0 {
		return pausesMS, nil
	}
	if segs, e := asr.Transcribe(ctx, audioBytes); e == nil {
		transcript = segs
	}
	return pausesMS, transcript
}

// synthesizeStyle 横向分析 2 至 5 条参考视频的切点、停顿、可选逐字稿与关键帧，归纳共通剪辑方法论。
func (s *Studio) synthesizeStyle(ctx context.Context, uid uint64, r model.StudioRequest) (json.RawMessage, error) {
	synth, ok := s.director.(studioStyleSynthesizer)
	if !ok {
		return nil, errcode.ErrStudioUnavailable.WithMsg("未配置 Astra 模型")
	}
	if len(r.AssetIDs) < 2 || len(r.AssetIDs) > 5 {
		return nil, errcode.ErrInvalidParams.WithMsg("请选择 2 至 5 条 MP4 参考视频进行共通点归纳")
	}
	refs := make([]studioplan.ReferenceSample, 0, len(r.AssetIDs))
	for _, id := range r.AssetIDs {
		a, data, err := s.read(ctx, uid, id, true)
		if err != nil {
			return nil, err
		}
		refs = append(refs, s.sampleReference(ctx, a, data))
	}
	playbook, err := synth.SynthesizeStyle(ctx, strings.TrimSpace(r.Topic), refs)
	switch {
	case errors.Is(err, studioplan.ErrInvalidInput):
		return nil, errcode.ErrInvalidParams
	case errors.Is(err, studioplan.ErrInvalidPlan):
		return nil, errcode.ErrStudioUnavailable.WithMsg("风格归纳输出不完整，请稍后重试")
	case err != nil:
		return nil, errcode.ErrStudioUnavailable.WithMsg("风格归纳失败，请检查模型配置与额度")
	}
	return json.Marshal(playbook)
}

func writeStudioTemp(data []byte) (string, func(), error) {
	f, err := os.CreateTemp("", "studio-vid-*")
	if err != nil {
		return "", nil, err
	}
	name := f.Name()
	cleanup := func() { _ = os.Remove(name) }
	if _, err = f.Write(data); err != nil {
		_ = f.Close()
		cleanup()
		return "", nil, err
	}
	if err = f.Close(); err != nil {
		cleanup()
		return "", nil, err
	}
	return name, cleanup, nil
}