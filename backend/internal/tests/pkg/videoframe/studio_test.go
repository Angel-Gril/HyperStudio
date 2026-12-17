package videoframe_test

import (
	"os/exec"
	"path/filepath"
	"testing"
)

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
