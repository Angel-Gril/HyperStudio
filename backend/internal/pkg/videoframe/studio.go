package videoframe

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
)

var silenceStartPattern = regexp.MustCompile(`silence_start:\s*([0-9]+(?:\.[0-9]+)?)`)

// VerifyCut 在上传前用 ffprobe 验证画幅、视频时长和音轨。编码时每个切点可舍入一帧。
func (e *Extractor) VerifyCut(ctx context.Context, path, ratio string, expectedMS int64, clips int) error {
	info, err := e.composeProbe(ctx, path, false)
	if err != nil {
		return err
	}
	w, h, ok := parseRatio(ratio)
	if !ok || !info.audio || math.Abs(float64(info.width*h-info.height*w)) > 2*float64(max(w, h)) {
		return fmt.Errorf("%w: 剪辑成片画幅或音轨错误", ErrDecode)
	}
	if math.Abs(info.duration*1000-float64(expectedMS)) > 150+float64(clips)*34 {
		return fmt.Errorf("%w: 剪辑成片时长与时间线不符", ErrDecode)
	}
	return nil
}

// ExtractAudio 从本地视频提取 16kHz 单声道 MP3 音轨供语音转写使用，最长截取 10 分钟以控制体积。
func (e *Extractor) ExtractAudio(ctx context.Context, src, dst string) error {
	_, _, err := e.runBoth(ctx, e.ffmpeg, "-hide_banner", "-y",
		"-protocol_whitelist", e.protocols,
		"-i", src,
		"-vn", "-t", "600",
		"-ac", "1", "-ar", "16000", "-b:a", "48k",
		"-f", "mp3", dst)
	return err
}

// AudioPauses 用 silencedetect 检测音轨中的停顿时间点（毫秒，升序），辅助分析旁白留白与节奏转折。
func (e *Extractor) AudioPauses(ctx context.Context, src string) ([]int64, error) {
	_, stderr, err := e.runBoth(ctx, e.ffmpeg, "-hide_banner",
		"-protocol_whitelist", e.protocols,
		"-i", src,
		"-vn", "-af", "silencedetect=noise=-32dB:d=0.45",
		"-f", "null", "-")
	if err != nil {
		return nil, err
	}
	return ParseAudioPauses(string(stderr)), nil
}

// ParseAudioPauses 解析 ffmpeg silencedetect 输出中的停顿起点，返回去重升序的毫秒数组。
func ParseAudioPauses(log string) []int64 {
	var raw []int64
	for _, m := range silenceStartPattern.FindAllStringSubmatch(log, -1) {
		sec, err := strconv.ParseFloat(m[1], 64)
		if err != nil || sec <= 0 {
			continue
		}
		raw = append(raw, int64(sec*1000+0.5))
	}
	sort.Slice(raw, func(i, j int) bool { return raw[i] < raw[j] })
	out := make([]int64, 0, len(raw))
	for _, ms := range raw {
		if len(out) == 0 || ms-out[len(out)-1] >= 300 {
			out = append(out, ms)
		}
	}
	return out
}
