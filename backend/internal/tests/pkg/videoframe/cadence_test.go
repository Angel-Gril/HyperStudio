package videoframe_test

import (
	"bytes"
	"encoding/json"
	"math"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"

	"video-canvas/internal/pkg/videoframe"
)

func cadenceSource(t *testing.T, dir, rate string) string {
	t.Helper()
	path := filepath.Join(dir, "motion-"+rate+".mp4")
	cmd := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate="+rate+":duration=2",
		"-vf", "fps=30", "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", path)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("生成源片: %v %s", err, out)
	}
	return path
}

func cadenceClock(t *testing.T, path string, wantDuration float64) []int {
	t.Helper()
	out, err := exec.CommandContext(t.Context(), "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=best_effort_timestamp_time:stream=duration", "-of", "json", path).Output()
	if err != nil {
		t.Fatal(err)
	}
	var data struct {
		Frames []struct {
			Time string `json:"best_effort_timestamp_time"`
		}
		Streams []struct{ Duration string }
	}
	if err = json.Unmarshal(out, &data); err != nil {
		t.Fatal(err)
	}
	duration, err := strconv.ParseFloat(data.Streams[0].Duration, 64)
	if err != nil || math.Abs(duration-wantDuration) > .001 {
		t.Fatalf("时长 %v, 期望 %v", duration, wantDuration)
	}
	var times []int
	for _, frame := range data.Frames {
		s, err := strconv.ParseFloat(frame.Time, 64)
		if err != nil {
			t.Fatal(err)
		}
		times = append(times, int(math.Round(s*90000)))
	}
	return times
}

func cadenceAudio(t *testing.T, path string) []byte {
	t.Helper()
	out, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-").Output()
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCadenceMixedTimeline(t *testing.T) {
	e := needFFmpeg(t)
	needASS(t)
	dir := t.TempDir()
	plan := videoframe.ComposePlan{
		Main: []videoframe.ComposeClip{
			{Path: cadenceSource(t, dir, "25"), OutMS: 2000},
			{Path: cadenceSource(t, dir, "30"), OutMS: 2000},
			{Path: cadenceSource(t, dir, "24"), OutMS: 2000},
			{Path: silentVideo(t, dir, "blue", "320x180", "2"), OutMS: 2000},
		},
		Audios: []videoframe.ComposeAudio{{Path: toneFile(t, dir, "clock", "8"), OutMS: 8000}},
		Texts:  []videoframe.ComposeText{{Text: "TEST", StartMS: 1200, LenMS: 2000}},
	}
	regular, corrected := filepath.Join(dir, "regular.mp4"), filepath.Join(dir, "corrected.mp4")
	if err := e.ComposeTimeline(t.Context(), plan, "16:9", regular); err != nil {
		t.Fatal(err)
	}
	if frames := cadenceClock(t, regular, 8); len(frames) != 240 {
		t.Fatalf("普通导出应保留 240 帧，得到 %d", len(frames))
	}
	report, err := e.ComposeTimelineWithCadence(t.Context(), plan, "16:9", corrected)
	if err != nil {
		t.Fatal(err)
	}
	if report.AdjustedClips != 2 || report.RemovedFrames < 18 || report.RemovedFrames > 22 {
		t.Fatalf("重帧统计 %v", report)
	}
	frames := cadenceClock(t, corrected, 8)
	if len(frames) != 240-report.RemovedFrames || frames[0] != 0 {
		t.Fatalf("帧数或起点异常 %v", frames)
	}
	if !bytes.Equal(cadenceAudio(t, regular), cadenceAudio(t, corrected)) {
		t.Fatal("修正改变了音轨")
	}
	verifyMixedClock(t, frames)
}

func verifyMixedClock(t *testing.T, frames []int) {
	t.Helper()
	for i, at := range frames {
		if i == 0 {
			continue
		}
		delta := at - frames[i-1]
		if delta < 3000 || delta > 3750 {
			t.Fatalf("时间戳跳变 %d，间隔 %d", at, delta)
		}
	}
	for _, tick := range []int{180000, 540000} {
		present := map[int]bool{}
		for _, at := range frames {
			present[at] = true
		}
		for i := 0; i < 60; i++ {
			if !present[tick+i*3000] {
				t.Fatalf("原生运动或静帧缺失 %d", tick+i*3000)
			}
		}
	}
}

func TestCadenceMainOnlyAndProtectedSpans(t *testing.T) {
	e := needFFmpeg(t)
	dir := t.TempDir()
	video := cadenceSource(t, dir, "25")
	plan := videoframe.ComposePlan{Main: []videoframe.ComposeClip{{Path: video, OutMS: 2000}}}
	path := filepath.Join(dir, "single.mp4")
	report, err := e.ComposeTimelineWithCadence(t.Context(), plan, "16:9", path)
	if err != nil || report.AdjustedClips != 1 || report.RemovedFrames != 10 {
		t.Fatalf("单轨未处理 %v %v", report, err)
	}
	if len(cadenceClock(t, path, 2)) != 60-report.RemovedFrames || !hasAudio(t, path) {
		t.Fatal("单轨时钟或声音不符")
	}
	plan.Main[0].FadeOutMS = 1000
	plan.Overlays = []videoframe.ComposeOverlay{{Path: video, OutMS: 1000, Scale: 50, X: 50, Y: 50}}
	report, err = e.ComposeTimelineWithCadence(t.Context(), plan, "16:9", path)
	if err != nil || report.RemovedFrames != 0 || len(cadenceClock(t, path, 2)) != 60 {
		t.Fatalf("叠加和淡变均应保留 %v %v", report, err)
	}
}

func TestCadenceAdaptsToMotion(t *testing.T) {
	e := needFFmpeg(t)
	dir := t.TempDir()
	// 每帧只挪动一个 8×6 的小块。另一段快速平移，左侧有少量编码亮度波动。
	const tiny = "geq=lum='16+200*between(X,80+N,87+N)*between(Y,80,85)':cb=128:cr=128"
	const pan = "geq=lum='32+176*mod(floor((X+N)/4)+floor(Y/4),2)':cb=128:cr=128"
	const residue = ",geq=lum='lum(X,Y)+8*mod(N,2)*lt(X,36)':cb=128:cr=128"
	for _, tc := range []struct {
		name, rate, motion, noise string
		removed                   int
	}{
		{"small-25", "25", tiny, "", 10},
		{"pan-25", "25", pan, residue, 10},
		{"small-30", "30", tiny, "", 0},
		{"pan-30", "30", pan, residue, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := filepath.Join(dir, tc.name+".mkv")
			filter := "nullsrc=s=320x180:r=" + tc.rate + ":d=2," + tc.motion + ",fps=30" + tc.noise
			cmd := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", filter, "-c:v", "ffv1", src)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("生成运动片段: %v %s", err, out)
			}
			plan := videoframe.ComposePlan{Main: []videoframe.ComposeClip{{Path: src, OutMS: 2000}}}
			path := filepath.Join(dir, tc.name+".mp4")
			report, err := e.ComposeTimelineWithCadence(t.Context(), plan, "16:9", path)
			if err != nil || report.RemovedFrames != tc.removed {
				t.Fatalf("预期减少 %d 帧，实际 %+v，错误 %v", tc.removed, report, err)
			}
			if got := len(cadenceClock(t, path, 2)); got != 60-tc.removed {
				t.Fatalf("输出帧数与检测报告不符，得到 %d", got)
			}
		})
	}
}

func TestCadenceUsesActualSourceEnd(t *testing.T) {
	e := needFFmpeg(t)
	dir := t.TempDir()
	video := cadenceSource(t, dir, "25")
	plan := videoframe.ComposePlan{Main: []videoframe.ComposeClip{
		{Path: video, InMS: 200},   // 省略出点，取到素材末尾。
		{Path: video, OutMS: 2080}, // 与普通导出一样，收回到素材末尾。
		{Path: cadenceSource(t, dir, "30"), OutMS: 2000},
	}}
	path := filepath.Join(dir, "source-end.mp4")
	report, err := e.ComposeTimelineWithCadence(t.Context(), plan, "16:9", path)
	if err != nil || report.AdjustedClips != 2 || report.RemovedFrames != 19 {
		t.Fatalf("未按实际片长分镜 %v %v", report, err)
	}
	if plan.Main[0].OutMS != 0 || plan.Main[1].OutMS != 2080 {
		t.Fatal("校正不应修改调用方的时间线")
	}
	frames := cadenceClock(t, path, 5.8)
	if len(frames) != 155 || frames[45] != 162000 || frames[95] != 342000 {
		t.Fatalf("切点或总帧数异常 %v", frames)
	}
}
