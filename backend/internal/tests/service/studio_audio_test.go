package service_test

import (
	"bytes"
	"os/exec"
	"testing"

	"video-canvas/internal/config"
	"video-canvas/internal/service"
)

func TestStudioVoiceDuration(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("需要 FFmpeg")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("需要 ffprobe")
	}
	b, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-f", "mp3", "pipe:1").Output()
	if err != nil {
		t.Fatal(err)
	}
	assets, _, _ := newAssetTestService(config.Storage{})
	a, err := assets.Upload(t.Context(), 1, service.UploadInput{FileName: "narration.mp3", Size: int64(len(b)), Body: bytes.NewReader(b)})
	if err != nil || a.DurationMs < 950 || a.DurationMs > 1150 {
		t.Fatalf("MP3 时长错误 %+v %v", a, err)
	}
}
