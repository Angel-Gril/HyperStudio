package videoframe_test

import (
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"video-canvas/internal/pkg/videoframe"
)

func TestParseAudioPauses(t *testing.T) {
	log := `
[silencedetect @ 0x1] silence_start: 3.120
[silencedetect @ 0x1] silence_end: 3.900 | silence_duration: 0.780
[silencedetect @ 0x1] silence_start: 3.250
[silencedetect @ 0x1] silence_start: 12.5
`
	got := videoframe.ParseAudioPauses(log)
	want := []int64{3120, 12500}
	if !slices.Equal(got, want) {
		t.Fatalf("ParseAudioPauses got %v want %v", got, want)
	}
}

func TestStudioOutputCheck(t *testing.T) {
	e := needFFmpeg(t)
	video := filepath.Join(t.TempDir(), "test.mp4")
	if b, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=180x320:d=1", "-f", "lavfi", "-i", "sine=d=1", "-c:a", "aac", "-c:v", "libx264", video).CombinedOutput(); err != nil {
		t.Fatalf("%s %v", b, err)
	}
	if err := e.VerifyCut(t.Context(), video, "9:16", 1000, 1); err != nil {
		t.Fatal(err)
	}
	if err := e.VerifyCut(t.Context(), video, "16:9", 1000, 1); err == nil {
		t.Fatal("未检查画幅")
	}
	if err := e.VerifyCut(t.Context(), video, "9:16", 2000, 1); err == nil {
		t.Fatal("未检查时长")
	}
	if err := e.VerifyCut(t.Context(), toneFile(t, t.TempDir(), "sound", "1"), "9:16", 1000, 1); err == nil {
		t.Fatal("未检查视频流")
	}
}
