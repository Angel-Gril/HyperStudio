package videoframe

import (
	"context"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// CadenceReport 记录本次导出中有充分周期证据、实际减少了重帧的镜头和帧数。
type CadenceReport struct {
	AdjustedClips int
	RemovedFrames int
}

// 在底片的同一条 30 fps 时间线上分析和渲染。画面中部逐像素做亮度差，
// 过滤掉重编码常见的 1–2 级波动，再限制单个像素的权重，保留缓慢运动的证据。
const cadenceClock = "fps=30:start_time=0"
const cadenceProbe = cadenceClock + ",scale=320:180:flags=area,format=yuv420p,crop=256:120:32:24," +
	"tblend=all_mode=difference,lut=y='clip((val-2)*32,0,255)',signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-"

// cadenceRun 为一个镜头内具有同一相位的一串周期，帧号从 0 开始。
// [start,end) 的两端是原片时刻。first 为要去掉的第一张重复画面。
type cadenceRun struct {
	start, end, first, period int
}

func (r cadenceRun) count() int { return 1 + (r.end-1-r.first)/r.period }

func (e *Extractor) cadenceDifferences(ctx context.Context, base string, ms int64) ([]float64, error) {
	out, err := e.run(ctx, e.ffmpeg, "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file", "-i", base,
		"-map", "0:v:0", "-an", "-vf", cadenceProbe, "-f", "null", "-")
	if err != nil {
		return nil, err
	}
	// tblend 的第一个结果是第 1 帧相对第 0 帧的差值。
	diffs := []float64{0}
	for line := range strings.Lines(string(out)) {
		value, ok := strings.CutPrefix(line, "lavfi.signalstats.YAVG=")
		if !ok {
			continue
		}
		d, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
		if err != nil || math.IsNaN(d) || d < 0 || d > 255 {
			return nil, fmt.Errorf("%w: 无法解析帧差", ErrDecode)
		}
		diffs = append(diffs, d)
	}
	if len(diffs) < 2 || math.Abs(float64(len(diffs)-cadenceFrame(ms))) > 1 {
		return nil, fmt.Errorf("%w: 底片帧数与时间线不符", ErrDecode)
	}
	return diffs, nil
}

// cadenceFrame 只对累计时码取整，避免各镜头单独舍入后误差逐渐累积。
func cadenceFrame(ms int64) int { return int((ms*defaultFPS + 500) / 1000) }

// cadencePlan 排除图片、淡变和有叠加的时段，切点两侧独立判断。
// 保护底片最后一帧，使 MP4 尾帧时长仍为 1/30 秒。
func cadencePlan(diffs []float64, clips []ComposeClip, endsMS []int64, overlays []graphOverlay, report *CadenceReport) []cadenceRun {
	for _, o := range overlays {
		from := max(0, cadenceFrame(o.c.StartMS)-1)
		to := min(len(diffs), cadenceFrame(o.c.StartMS+o.lenMS)+1)
		for i := from; i < to; i++ {
			diffs[i] = -1
		}
	}
	var runs []cadenceRun
	var at int64
	for index, clip := range clips {
		fadeIn, fadeOut := fadeSpans(clip.FadeInMS, clip.FadeOutMS, endsMS[index]-at)
		from := cadenceFrame(at + fadeIn)
		at = endsMS[index]
		to := min(len(diffs)-1, cadenceFrame(at-fadeOut))
		if clip.Image || from >= to {
			continue
		}
		before := len(runs)
		for i := from; i < to; i++ {
			if diffs[i] < 0 {
				runs = append(runs, motionRuns(diffs, from, i)...)
				from = i + 1
			}
		}
		runs = append(runs, motionRuns(diffs, from, to)...)
		if len(runs) > before {
			report.AdjustedClips++
		}
	}
	for _, r := range runs {
		report.RemovedFrames += r.count()
	}
	return runs
}

// motionRuns 只接受相隔五帧或六帧的重复画面，分别对应常见的 24/25 转 30。
// 静止镜头、孤立重复、连续停帧或一闪而过的过渡不提供足够证据。
func motionRuns(diffs []float64, from, to int) []cadenceRun {
	if to-from < 20 {
		return nil
	}
	var runs []cadenceRun
	var candidates []int
	for i := from + 1; i < to; i++ {
		local := diffs[max(from+1, i-3):min(to, i+4)]
		var buf [7]float64
		med := buf[:copy(buf[:], local)]
		slices.Sort(med)
		motion := med[len(med)/2]
		if diffs[i] > max(16., 5*motion) {
			runs = append(runs, periodicRuns(candidates, from, i)...)
			from = i
			candidates = nil
			continue
		}
		// 小主体可能只覆盖几十个像素。快速运动重编码后，重复帧的残差也会变大，
		// 此时允许随邻帧中位数提高上限，但残差须低于其 1/8，且始终受绝对上限约束。
		limit := min(4.0, max(1.0, motion/8))
		if motion >= 0.05 && diffs[i] < min(motion*0.30, limit) {
			candidates = append(candidates, i)
		}
	}
	return append(runs, periodicRuns(candidates, from, to)...)
}

func periodicRuns(repeats []int, from, to int) []cadenceRun {
	var runs []cadenceRun
	for len(repeats) >= 4 {
		period := repeats[1] - repeats[0]
		if period != 5 && period != 6 {
			repeats = repeats[1:]
			continue
		}
		n := 2
		for n < len(repeats) && repeats[n]-repeats[n-1] == period {
			n++
		}
		if n < 4 {
			repeats = repeats[1:]
			continue
		}
		// 只在证据覆盖的区域内均匀重排显示时刻，永远保留本段第一帧。
		first := repeats[0]
		start := max(from, min(first-period/2, to-period*n))
		// 镜头可能恰好在最后一个重复帧后切走。保留切点，容纳已证实的尾部重复帧。
		end := min(to, start+period*n)
		if start < first && first < start+period {
			runs = append(runs, cadenceRun{start, end, first, period})
			from = end
		}
		repeats = repeats[n:]
	}
	return runs
}

// cadenceFilter 在已有合成的最后一次编码中校正节奏。select 读原帧号 n，
// setpts 读保留下来的帧号 N。用 90 kHz 表示 30、25、24 fps 均为整数。
func cadenceFilter(runs []cadenceRun) string {
	if len(runs) == 0 {
		return ""
	}
	var selectTerms, ptsTerms []string
	var removed int
	for _, r := range runs {
		drop := fmt.Sprintf("between(n,%d,%d)*eq(mod(n-%d,%d),0)", r.first, r.end-1, r.first, r.period)
		selectTerms = append(selectTerms, drop)
		first := r.start - removed
		removed += r.count()
		// 按原始区间总时长计算每帧时刻，避免不足一个周期的片尾积累取整误差。
		length := r.end - r.start
		offset := fmt.Sprintf("if(between(N,%d,%d),%d+round((N-%d)*%d/%d)-PTS,0)",
			first, r.end-removed-1, r.start*3000, first, length*3000, length-r.count())
		ptsTerms = append(ptsTerms, offset)
	}
	return cadenceClock + ",select='not(" + sumExpressions(selectTerms) + ")',settb=1/90000,setpts='PTS+" + sumExpressions(ptsTerms) + "'"
}

// 使用平衡表达式，避免长时间线在 FFmpeg 解析时超过递归深度。
func sumExpressions(terms []string) string {
	if len(terms) == 1 {
		return terms[0]
	}
	mid := len(terms) / 2
	return "(" + sumExpressions(terms[:mid]) + "+" + sumExpressions(terms[mid:]) + ")"
}
