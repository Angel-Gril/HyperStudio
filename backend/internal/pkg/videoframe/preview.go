package videoframe

import (
	"context"
	"fmt"
	"math"
)

// EditPreview 生成长边至多 640 像素、便于定位的本地 MP4，保留不等距的帧时钟与可选原声。
// 提交导出时始终读取源素材，预览副本只供浏览器解码。
func (e *Extractor) EditPreview(ctx context.Context, src, dst string) error {
	input, err := e.composeProbe(ctx, src, false)
	if err != nil {
		return err
	}
	// 短 GOP、无 B 帧，降低双缓冲定位开销。只缩小，保留竖屏和非标准画幅的比例。
	const scale = "scale='min(iw,640)':'min(ih,640)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bilinear"
	_, err = e.run(ctx, e.ffmpeg, "-nostdin", "-v", "error", "-xerror", "-y", "-protocol_whitelist", "file",
		"-threads", "2", "-i", src, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
		"-vf", scale, "-fps_mode", "passthrough", "-enc_time_base:v", "1:90000", "-c:v", "libx264", "-pix_fmt", "yuv420p",
		"-threads:v", "2", "-preset", "veryfast", "-tune", "fastdecode", "-crf", "23", "-g", "30", "-bf", "0",
		"-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-f", "mp4", dst)
	if err != nil {
		return err
	}
	output, err := e.composeProbe(ctx, dst, false)
	if err != nil {
		return err
	}
	if input.audio != output.audio || math.Abs(input.duration-output.duration) > 0.05 {
		return fmt.Errorf("%w: 预览时长或音轨与源视频不符", ErrDecode)
	}
	return nil
}
