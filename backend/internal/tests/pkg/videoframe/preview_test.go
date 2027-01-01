package videoframe_test

import (
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestEditPreviewKeepsSourceClock(t *testing.T) {
	e := needFFmpeg(t)
	dir := t.TempDir()
	// 故意缺两帧，转成恒定帧率会改变播放器看到的时码。
	src := filepath.Join(dir, "clock.mp4")
	cmd := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=960x540:rate=25:duration=1",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-vf", "select='not(between(n,7,8))'", "-fps_mode", "vfr", "-c:v", "libx264", "-c:a", "aac", src)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("生成源片：%v %s", err, out)
	}
	for _, tt := range []struct {
		name, path, size string
		sound            bool
	}{
		{"变帧率原声", src, "640,360", true},
		{"静音竖屏", silentVideo(t, dir, "red", "540x960", "1"), "360,640", false},
		{"小图不放大", silentVideo(t, dir, "blue", "160x90", "1"), "160,90", false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dst := filepath.Join(t.TempDir(), "preview.mp4")
			if err := e.EditPreview(t.Context(), tt.path, dst); err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(cadenceClock(t, tt.path, 1), cadenceClock(t, dst, 1)) {
				t.Fatal("预览帧时间和原片不一致")
			}
			out, err := exec.CommandContext(t.Context(), "ffprobe", "-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0", dst).Output()
			if err != nil || !strings.Contains(string(out), "h264,"+tt.size) || strings.Contains(string(out), "aac") != tt.sound {
				t.Fatalf("预览编码、尺寸或声音错误：%v %s", err, out)
			}
		})
	}
}
