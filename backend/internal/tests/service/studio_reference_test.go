package service_test

import (
	"bytes"
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/provider"
	"video-canvas/internal/service"
	"video-canvas/internal/studioplan"
)

type referenceSource struct {
	studioAssets
	video    []byte
	duration int64
}

func (a referenceSource) Open(_ context.Context, uid, id uint64) (*provider.AssetFile, error) {
	return &provider.AssetFile{Asset: &model.Asset{ID: id, UserID: uid, Kind: "video", DurationMs: a.duration, MimeType: "video/mp4"}, Body: io.NopCloser(bytes.NewReader(a.video))}, nil
}

type previewDirector struct{ input studioplan.Input }

func (d *previewDirector) Plan(_ context.Context, in studioplan.Input) (studioplan.Plan, error) {
	d.input = in
	return studioplan.Plan{Script: "试剪"}, in.Validate()
}

func TestStudioReferencePreviews(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("需要 ffmpeg")
	}
	path := filepath.Join(t.TempDir(), "ref.mp4")
	cmd := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:d=2:r=10", "-f", "lavfi", "-i", "color=white:s=160x90:d=2:r=10", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", path)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("合成测试片 %v %s", err, output)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	extractor := videoframe.New(videoframe.Options{Protocols: "file"})
	for _, duration := range []int64{4000, 0} {
		if duration == 0 && !extractor.Available() {
			continue
		}
		d := &previewDirector{}
		s := service.NewStudio(service.StudioConfig{Users: "1"}, referenceSource{video: raw, duration: duration}, d, extractor)
		_, err = s.Execute(t.Context(), 1, model.StudioRequest{Action: "plan", Mode: "reference", ReferenceID: 2, Ratio: "9:16", DurationMS: 3000})
		in := d.input
		if err != nil || !bytes.Equal(in.Reference, raw) || len(in.ReferenceFrames) != 6 || len(in.CutsMS) != 1 || in.CutsMS[0] != 2000 {
			t.Fatalf("时长 %d：参考帧 %d，切点 %v，错误 %v", duration, len(in.ReferenceFrames), in.CutsMS, err)
		}
		for i, ms := range studioplan.ReferencePreviewTimes(4000) {
			if in.ReferenceFrames[i].AtMS != ms {
				t.Fatalf("第 %d 帧时间码错误", i)
			}
		}
	}
}
