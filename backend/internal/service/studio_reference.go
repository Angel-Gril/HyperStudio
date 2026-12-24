package service

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"strings"

	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/studioplan"
)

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
