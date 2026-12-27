package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

type cutCanvases struct{ missing bool }

func (c cutCanvases) GetByID(context.Context, uint64, uint64) (*model.CanvasProject, error) {
	if c.missing {
		return nil, repository.ErrNotFound
	}
	return &model.CanvasProject{}, nil
}

type cutQueue struct {
	submitted     bool
	ratio         string
	tracks        json.RawMessage
	reduceRepeats bool
}

func (q *cutQueue) SubmitCutExport(_ context.Context, user, canvas uint64, req model.CanvasCutExportReq) (string, error) {
	q.submitted = user == 1 && canvas == 3 && req.NodeID == "cut"
	q.ratio, q.tracks, q.reduceRepeats = req.Ratio, req.Tracks, req.ReduceRepeats
	return "21", nil
}

type cadenceProbe struct{ ratioProbe }

func (c *cadenceProbe) ComposeTimelineWithCadence(_ context.Context, plan videoframe.ComposePlan, ratio, _ string) (videoframe.CadenceReport, error) {
	c.got = ratio
	if len(plan.Main) != 1 || plan.Main[0].OutMS != 1000 {
		return videoframe.CadenceReport{}, errors.New("错误的主轨时长")
	}
	return videoframe.CadenceReport{AdjustedClips: 1, RemovedFrames: 5}, nil
}

type cadenceStore struct{ cutMediaStore }

func (s *cadenceStore) PrepareDramaVideo(context.Context, uint64, string) (*model.Asset, error) {
	return &model.Asset{ID: 99, UserID: 1, Kind: "video"}, nil
}

func TestCanvasCutCadenceOptIn(t *testing.T) {
	store := &cadenceStore{cutMediaStore: cutMediaStore{video: true, audio: filepath.Join(t.TempDir(), "clip.mp4")}}
	if err := os.WriteFile(store.audio, []byte("sample"), 0600); err != nil {
		t.Fatal(err)
	}
	probe := &cadenceProbe{}
	svc := service.NewCanvasCutService(cutCanvases{}, store, store, probe)
	q := &cutQueue{}
	tracks := json.RawMessage(`[{"id":"main","kind":"main","clips":[{"id":"v","kind":"asset","media":"video","asset_id":42,"out_ms":1000,"volume":100}]}]`)
	req := model.CanvasCutExportReq{NodeID: "cut", Tracks: tracks, ReduceRepeats: true}
	if _, err := svc.Submit(t.Context(), q, 1, 3, req); err != nil || !q.reduceRepeats || !q.submitted {
		t.Fatalf("未保存重帧选项 %v %v", q, err)
	}
	req.Tracks = q.tracks
	status, err := svc.RenderQueuedCut(t.Context(), model.StudioRenderResult{UserID: 1}, req)
	if err != nil || status.AssetID != "99" || status.Cadence == nil || status.Cadence.AdjustedClips != 1 || status.Cadence.RemovedFrames != 5 || probe.got != "16:9" {
		t.Fatalf("未返回校正统计 %v %v", status, err)
	}
	req.ReduceRepeats = false
	if _, err = svc.Submit(t.Context(), q, 1, 3, req); err != nil || q.reduceRepeats {
		t.Fatalf("普通导出误开启 %v", err)
	}
	if _, err = svc.RenderQueuedCut(t.Context(), model.StudioRenderResult{UserID: 1}, req); err == nil || err.Error() != "记录画幅后停止" {
		t.Fatalf("普通导出路径改变 %v", err)
	}
}
func (q *cutQueue) CutExportStatus(context.Context, uint64, uint64, string) (*model.CanvasCutExportStatus, error) {
	return nil, nil
}

type ratioProbe struct{ got string }

func (probe *ratioProbe) ComposeTimeline(_ context.Context, _ videoframe.ComposePlan, ratio, _ string) error {
	probe.got = ratio
	return errors.New("记录画幅后停止")
}

func TestCanvasCutExportRatio(t *testing.T) {
	tracks := json.RawMessage(`[{"id":"main","kind":"main","clips":[]},{"id":"caption","kind":"text","clips":[{"id":"c1","kind":"text","out_ms":1000,"text":"字幕","style":"subtitle","pos":"bottom","size":100}]}]`)
	for _, tc := range []struct{ input, want string }{{"", "16:9"}, {"9:16", "9:16"}, {"1:1", "1:1"}, {"16:9", "16:9"}, {"0:1", ""}} {
		t.Run("ratio="+strings.ReplaceAll(tc.input, ":", "x"), func(t *testing.T) {
			probe := &ratioProbe{}
			q := &cutQueue{}
			svc := service.NewCanvasCutService(cutCanvases{}, nil, nil, probe)
			req := model.CanvasCutExportReq{NodeID: "cut", Tracks: tracks, Ratio: tc.input}
			_, err := svc.Submit(t.Context(), q, 1, 3, req)
			if tc.want == "" {
				var invalid *errcode.Error
				if !errors.As(err, &invalid) || invalid.Code != errcode.ErrInvalidParams.Code || q.submitted {
					t.Fatalf("非法比例不应入队: %v", err)
				}
				return
			}
			if err != nil || !q.submitted || q.ratio != tc.want {
				t.Fatalf("导出画幅不符: %q %v", q.ratio, err)
			}
			// 模拟升级前已经排队的任务。
			if tc.input == "" {
				q.ratio = ""
			}
			_, err = svc.RenderCutExport(t.Context(), model.StudioRenderResult{UserID: 1}, q.ratio, q.tracks)
			if probe.got != tc.want {
				t.Fatalf("渲染画幅不符: %q %v", probe.got, err)
			}
		})
	}
}
func TestCanvasCutExportSubmit(t *testing.T) {
	req := model.CanvasCutExportReq{NodeID: "cut", Tracks: json.RawMessage(`[{"id":"main","kind":"main","clips":[]},{"id":"caption","kind":"text","clips":[{"id":"c1","kind":"text","out_ms":1000,"text":"你好","style":"subtitle","pos":"bottom","size":100}]}]`)}
	q := &cutQueue{}
	svc := service.NewCanvasCutService(cutCanvases{}, nil, nil, nil)
	id, err := svc.Submit(t.Context(), q, 1, 3, req)
	if err != nil || id != "21" || !q.submitted {
		t.Fatalf("id=%q, queued=%v, err=%v", id, q.submitted, err)
	}
	req.Tracks = json.RawMessage(`[{"id":"main","kind":"main","clips":[]}]`)
	if _, err := svc.Submit(t.Context(), q, 1, 3, req); err == nil {
		t.Fatal("空时间线应拒绝")
	}
	svc = service.NewCanvasCutService(cutCanvases{missing: true}, nil, nil, nil)
	if _, err := svc.Submit(t.Context(), q, 1, 3, req); !errors.Is(err, errcode.ErrCanvasNotFound) {
		t.Fatalf("err=%v", err)
	}
}

func TestCanvasCutExportIgnoresInactiveMissingMedia(t *testing.T) {
	fixture := `[
		{"id":"main","kind":"main","clips":[]},
		{"id":"caption","kind":"text","clips":[{"id":"title","kind":"text","out_ms":1000,"text":"保留字幕","style":"subtitle","pos":"bottom","size":100}]},
		{"id":"overlay","kind":"overlay","hidden":true,"clips":[{"id":"missing-video","kind":"asset","media":"video","out_ms":1000,"volume":100}]},
		{"id":"audio","kind":"audio","clips":[{"id":"muted-clip","kind":"asset","media":"audio","out_ms":1000,"muted":true,"volume":100},{"id":"zero-volume","kind":"asset","media":"audio","out_ms":1000,"start_ms":1000,"volume":0}]},
		{"id":"muted-audio","kind":"audio","muted":true,"clips":[{"id":"missing-audio","kind":"asset","media":"audio","out_ms":1000,"volume":100}]}
	]`
	svc := service.NewCanvasCutService(cutCanvases{}, &cutMediaStore{}, nil, nil)
	queue := &cutQueue{}
	req := model.CanvasCutExportReq{NodeID: "cut", Tracks: json.RawMessage(fixture)}
	if _, err := svc.Submit(t.Context(), queue, 1, 3, req); err != nil || !queue.submitted {
		t.Fatalf("可见字幕应正常入队: queued=%v, err=%v", queue.submitted, err)
	}
	req.Tracks = json.RawMessage(strings.Replace(fixture, `"hidden":true`, `"hidden":false`, 1))
	if _, err := svc.Submit(t.Context(), queue, 1, 3, req); !errors.Is(err, errcode.ErrAssetNotFound) {
		t.Fatalf("显示缺失素材的叠加轨应阻止导出: err=%v", err)
	}
}

type cutMediaStore struct {
	audio string
	video bool
	probe string
	row   *model.Asset
	ref   model.StudioRenderResult

	scheduled []*model.Asset // 登记成片后被安排预生成封面的素材
}

func (s *cutMediaStore) Get(_ context.Context, user, id uint64) (*model.Asset, error) {
	if user != 1 || id != 42 {
		return nil, provider.ErrAssetNotFound
	}
	if s.video {
		return &model.Asset{ID: id, UserID: user, Kind: "video", DurationMs: 1000}, nil
	}
	return &model.Asset{ID: id, UserID: user, Kind: "audio", DurationMs: 1000}, nil
}
func (s *cutMediaStore) Open(ctx context.Context, user, id uint64) (*provider.AssetFile, error) {
	asset, err := s.Get(ctx, user, id)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(s.audio)
	if err != nil {
		return nil, err
	}
	return &provider.AssetFile{Asset: asset, Body: f}, nil
}
func (s *cutMediaStore) PrepareDramaVideo(ctx context.Context, user uint64, path string) (*model.Asset, error) {
	output, err := exec.CommandContext(ctx, s.probe, "-v", "error", "-show_entries", "stream=codec_type,width,height", "-of", "csv=p=0", path).Output()
	if err != nil {
		return nil, err
	}
	if !strings.Contains(string(output), "video,720,1280") || !strings.Contains(string(output), "audio") {
		return nil, errors.New("缺少竖屏黑底视频流或混音流")
	}
	return &model.Asset{ID: 99, UserID: user, Kind: "video"}, nil
}
func (s *cutMediaStore) DiscardCopies(context.Context, []*model.Asset)    {}
func (s *cutMediaStore) Create(_ context.Context, row *model.Asset) error { s.row = row; return nil }
func (s *cutMediaStore) SaveRender(_ context.Context, ref model.StudioRenderResult, row *model.Asset) error {
	s.row, s.ref = row, ref
	return nil
}
func (s *cutMediaStore) ScheduleVariants(_ context.Context, asset *model.Asset) {
	s.scheduled = append(s.scheduled, asset)
}

func TestCanvasCutExportReadsOriginalSound(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("需要 ffmpeg")
	}
	ffprobe, err := exec.LookPath("ffprobe")
	if err != nil {
		t.Skip("需要 ffprobe")
	}
	path := filepath.Join(t.TempDir(), "source.mp4")
	cmd := exec.CommandContext(t.Context(), ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=red:size=160x90:duration=1", "-f", "lavfi", "-i", "sine=frequency=520:duration=1", "-c:a", "aac", "-c:v", "libx264", path)
	if output, runErr := cmd.CombinedOutput(); runErr != nil {
		t.Fatalf("生成原片: %v %s", runErr, output)
	}
	store := &cutMediaStore{audio: path, probe: ffprobe, video: true}
	svc := service.NewCanvasCutService(cutCanvases{}, store, store, videoframe.New(videoframe.Options{}))
	q := &cutQueue{}
	tracks := json.RawMessage(`[{"id":"main","kind":"main","clips":[]},{"id":"voice","kind":"audio","role":"voice","clips":[{"id":"v","kind":"asset","media":"video","asset_id":42,"in_ms":200,"out_ms":900,"volume":100}]}]`)
	req := model.CanvasCutExportReq{NodeID: "cut", Tracks: tracks, Ratio: "9:16"}
	if _, err = svc.Submit(t.Context(), q, 2, 3, req); !errors.Is(err, errcode.ErrAssetNotFound) {
		t.Errorf("原声素材归属错误: %v", err)
	}
	if _, err = svc.Submit(t.Context(), q, 1, 3, req); err != nil || !q.submitted {
		t.Fatalf("视频原声入队失败: %v", err)
	}
	if _, err = svc.RenderCutExport(t.Context(), model.StudioRenderResult{UserID: 1}, q.ratio, q.tracks); err != nil {
		t.Fatalf("视频原声合成失败: %v", err)
	}
	store.video = false
	if _, err = svc.Submit(t.Context(), q, 1, 3, req); err == nil {
		t.Error("素材类型不符应拒绝")
	}
}

func TestCanvasCutExportRendersAudioOnly(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("需要 ffmpeg")
	}
	ffprobe, err := exec.LookPath("ffprobe")
	if err != nil {
		t.Skip("需要 ffprobe")
	}
	audio := filepath.Join(t.TempDir(), "audio.wav")
	cmd := exec.CommandContext(t.Context(), ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", audio)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("生成音频: %v %s", err, output)
	}
	store := &cutMediaStore{audio: audio, probe: ffprobe}
	svc := service.NewCanvasCutService(cutCanvases{}, store, store, videoframe.New(videoframe.Options{}))
	tracks := json.RawMessage(`[{"id":"main","kind":"main","clips":[]},{"id":"aud","kind":"audio","clips":[{"id":"c1","kind":"asset","media":"audio","asset_id":42,"in_ms":100,"out_ms":900,"volume":80}]}]`)
	if _, err := svc.Submit(t.Context(), &cutQueue{}, 2, 3, model.CanvasCutExportReq{NodeID: "cut", Tracks: tracks}); !errors.Is(err, errcode.ErrAssetNotFound) {
		t.Fatalf("越权素材: %v", err)
	}
	id, err := svc.RenderCutExport(t.Context(), model.StudioRenderResult{UserID: 1}, "9:16", tracks)
	if err != nil || id != "99" || store.row == nil {
		t.Fatalf("合成失败: id=%s, err=%v", id, err)
	}
	if len(store.scheduled) != 1 || store.scheduled[0] != store.row {
		t.Fatalf("成片登记后应安排封面预生成：%v", store.scheduled)
	}
	ref := model.StudioRenderResult{UserID: 1, CanvasID: 3, JobID: 21}
	id, err = svc.WithStudioDrafts(store).RenderCutExport(t.Context(), ref, "9:16", tracks)
	if err != nil || id != "99" || store.ref != ref || len(store.scheduled) != 2 {
		t.Fatalf("工作室成片未随素材登记任务引用: %s %+v %v", id, store.ref, err)
	}
}
