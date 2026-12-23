package service_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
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

func referenceVideo(t *testing.T, second string) []byte {
	t.Helper()
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("需要 ffmpeg")
	}
	path := filepath.Join(t.TempDir(), "ref.mp4")
	cmd := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:d=2:r=10", "-f", "lavfi", "-i", "color="+second+":s=160x90:d=2:r=10", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", path)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("合成测试片 %v %s", err, output)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestStudioReferencePreviews(t *testing.T) {
	raw := referenceVideo(t, "white")
	extractor := videoframe.New(videoframe.Options{Protocols: "file"})
	for _, duration := range []int64{4000, 0} {
		if duration == 0 && !extractor.Available() {
			continue
		}
		d := &previewDirector{}
		s := service.NewStudio(service.StudioConfig{Users: "1"}, referenceSource{video: raw, duration: duration}, d, extractor)
		_, err := s.Execute(t.Context(), 1, model.StudioRequest{Action: "plan", Mode: "reference", ReferenceID: 2, Ratio: "9:16", DurationMS: 3000})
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

func TestStudioInspectReference(t *testing.T) {
	extractor := videoframe.New(videoframe.Options{Protocols: "file"})
	if !extractor.Available() {
		t.Skip("需要 FFmpeg 和 ffprobe")
	}
	for _, second := range []string{"white", "black"} {
		repo := &fakeShotRepo{}
		assets := referenceSource{video: referenceVideo(t, second)}
		svc := service.NewStudio(service.StudioConfig{Users: "1"}, assets, nil, extractor).WithShots(repo)
		raw, err := svc.Run(t.Context(), 1, 7, model.StudioRequest{Action: "inspect_reference", ReferenceID: 3})
		if err != nil {
			t.Fatal(err)
		}
		var result struct {
			AssetID  string  `json:"asset_id"`
			Duration int64   `json:"duration_ms"`
			Cuts     []int64 `json:"cuts_ms"`
		}
		if json.Unmarshal(raw, &result) != nil || result.AssetID != "3" || result.Duration != 4000 || result.Cuts == nil {
			t.Fatalf("切点任务结果有误 %s", raw)
		}
		if second == "white" && (len(result.Cuts) != 1 || result.Cuts[0] != 2000) {
			t.Fatalf("漏掉实测切点 %v", result.Cuts)
		}
		if second == "black" && len(result.Cuts) != 0 {
			t.Fatalf("连续画面出现伪切点 %v", result.Cuts)
		}
		if len(repo.rows) != 0 {
			t.Fatal("参考片进入了制作素材索引")
		}
	}
}

type referenceDirector struct {
	richDirector
	samples []studioplan.ReferenceSample
}

func (d *referenceDirector) SynthesizeStyle(ctx context.Context, topic string, refs []studioplan.ReferenceSample) (studioplan.StylePlaybook, error) {
	d.samples = refs
	return d.richDirector.SynthesizeStyle(ctx, topic, refs)
}

func TestStudioInspectReferenceBlackTransition(t *testing.T) {
	extractor := videoframe.New(videoframe.Options{Protocols: "file"})
	if !extractor.Available() {
		t.Skip("需要 FFmpeg 和 ffprobe")
	}
	path := filepath.Join(t.TempDir(), "black.mp4")
	cmd := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error",
		"-f", "lavfi", "-i", "color=white:s=160x90:d=1:r=10",
		"-f", "lavfi", "-i", "color=black:s=160x90:d=0.2:r=10",
		"-f", "lavfi", "-i", "color=white:s=160x90:d=2:r=10",
		"-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0", "-c:v", "libx264", path)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("合成黑场过渡失败 %v %s", err, out)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	svc := service.NewStudio(service.StudioConfig{Users: "1"}, referenceSource{video: data}, nil, extractor)
	raw, err := svc.Run(t.Context(), 1, 9, model.StudioRequest{Action: "inspect_reference", ReferenceID: 4})
	if err != nil {
		t.Fatal(err)
	}
	var res struct {
		Cuts  []int64 `json:"cuts_ms"`
		Black []int64 `json:"black_ms"`
	}
	if json.Unmarshal(raw, &res) != nil || len(res.Cuts) != 1 || res.Cuts[0] != 1100 || len(res.Black) != 1 || res.Black[0] != 1100 {
		t.Fatalf("黑场应取区间中点，不重复计算两侧的画面变化 %s", raw)
	}
	director := &referenceDirector{}
	svc = service.NewStudio(service.StudioConfig{Users: "1"}, referenceSource{video: data}, director, extractor)
	if _, err = svc.Execute(t.Context(), 1, model.StudioRequest{Action: "synthesize", AssetIDs: []uint64{4, 5}}); err != nil || len(director.samples) != 2 {
		t.Fatalf("参考归纳失败 %v", err)
	}
	for _, sample := range director.samples {
		if sample.DurationMS != 3200 || sample.ShotCount != 2 || sample.OpeningShotMS != 1100 || sample.AvgShotMS != 1600 || len(sample.CutsMS) != 1 || sample.CutsMS[0] != 1100 {
			t.Fatalf("多片归纳与回看证据不一致，时长 %d，镜数 %d，切点 %v", sample.DurationMS, sample.ShotCount, sample.CutsMS)
		}
	}
}

func TestStudioInspectReferenceErrors(t *testing.T) {
	svc := service.NewStudio(service.StudioConfig{Users: "1"}, studioAssets{owner: 2}, nil, videoframe.New(videoframe.Options{}))
	request := model.StudioRequest{Action: "inspect_reference", ReferenceID: 3}
	if _, err := svc.Execute(t.Context(), 2, request); !errors.Is(err, errcode.ErrForbidden) {
		t.Fatalf("未授权账号应拒绝 %v", err)
	}
	if _, err := svc.Execute(t.Context(), 1, request); !errors.Is(err, errcode.ErrAssetNotFound) {
		t.Fatalf("其他用户的素材应不可见 %v", err)
	}
	svc = service.NewStudio(service.StudioConfig{Users: "1"}, studioAssets{owner: 1}, nil, videoframe.New(videoframe.Options{}))
	if _, err := svc.Execute(t.Context(), 1, request); err == nil {
		t.Fatal("无法解码时不能报告未检测到切点")
	}
}