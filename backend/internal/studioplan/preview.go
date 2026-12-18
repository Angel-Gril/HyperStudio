package studioplan

import (
	"bytes"
	"image/jpeg"

	"video-canvas/internal/drama"
)

const (
	maxPreviewFrames   = 4
	maxReferenceFrames = 6
	maxPreviewBytes    = 24 << 20
)

// Preview 是从素材截取的缩略图，AtMS 是当前素材内的毫秒位置。
type Preview struct {
	AtMS int64
	JPEG []byte
}

// PreviewTimes 把素材均分为最多四段，在各段中点抽取预览，避开首尾黑帧。
// 不足两秒时每满半秒选一帧，比最短可剪辑时长还短则无需提取。
func PreviewTimes(ms int64) []int64 {
	return previewTimes(ms, maxPreviewFrames)
}

// ReferencePreviewTimes 为不支持视频上传的网关选取最多六个参考片采样时刻。
func ReferencePreviewTimes(totalMS int64) []int64 {
	return previewTimes(totalMS, maxReferenceFrames)
}

func previewTimes(ms, limit int64) []int64 {
	if ms < drama.MinClipMS {
		return nil
	}
	count := min(ms/drama.MinClipMS, limit)
	times := make([]int64, count)
	parts := 2 * count
	for i := range times {
		mid := 2*int64(i) + 1
		times[i] = ms/parts*mid + ms%parts*mid/parts
	}
	return times
}

// validPreviews 确保视频帧在素材范围内、顺序唯一，单帧旧协议与多帧协议共享同一预算。
func (a Asset) validPreviews(remaining *int) bool {
	if len(a.FrameJPEG) > 0 {
		return len(a.Frames) == 0 && takeJPEG(a.FrameJPEG, remaining)
	}
	if len(a.Frames) > maxPreviewFrames || len(a.Frames) > 0 && (a.Kind != drama.MediaVideo || a.Frames[len(a.Frames)-1].AtMS >= a.DurationMS) {
		return false
	}
	return validFrames(a.Frames, remaining)
}

func validFrames(frames []Preview, remaining *int) bool {
	last := int64(-1)
	for _, frame := range frames {
		if frame.AtMS <= last || !takeJPEG(frame.JPEG, remaining) {
			return false
		}
		last = frame.AtMS
	}
	return true
}

// takeJPEG 先检查像素和字节上限，再验证缩略图能完整解码，避免把截断帧提交给计费服务。
func takeJPEG(data []byte, remaining *int) bool {
	if len(data) > 1<<20 || len(data) > *remaining || !bytes.HasSuffix(data, []byte{0xff, 0xd9}) {
		return false
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > 2048 || cfg.Height > 2048 {
		return false
	}
	if _, err = jpeg.Decode(bytes.NewReader(data)); err != nil {
		return false
	}
	*remaining -= len(data)
	return true
}
