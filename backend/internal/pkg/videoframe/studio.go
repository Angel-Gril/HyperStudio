package videoframe

import (
	"context"
	"fmt"
	"math"
)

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
