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

type cutQueue struct{ submitted bool }

func (q *cutQueue) SubmitCutExport(_ context.Context, user, canvas uint64, node string, _ json.RawMessage) (string, error) {
	q.submitted = user == 1 && canvas == 3 && node == "cut"
	return "21", nil
}
func (q *cutQueue) CutExportStatus(context.Context, uint64, uint64, string) (*model.CanvasCutExportStatus, error) {
	return nil, nil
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
	probe string
	row   *model.Asset

	scheduled []*model.Asset // 登记成片后被安排预生成封面的素材
}

func (s *cutMediaStore) Get(_ context.Context, user, id uint64) (*model.Asset, error) {
	if user != 1 || id != 42 {
		return nil, provider.ErrAssetNotFound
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
	output, err := exec.CommandContext(ctx, s.probe, "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path).Output()
	if err != nil {
		return nil, err
	}
	if !strings.Contains(string(output), "video") || !strings.Contains(string(output), "audio") {
		return nil, errors.New("缺少黑底视频流或混音流")
	}
	return &model.Asset{ID: 99, UserID: user, Kind: "video"}, nil
}
func (s *cutMediaStore) DiscardCopies(context.Context, []*model.Asset)    {}
func (s *cutMediaStore) Create(_ context.Context, row *model.Asset) error { s.row = row; return nil }
func (s *cutMediaStore) ScheduleVariants(_ context.Context, asset *model.Asset) {
	s.scheduled = append(s.scheduled, asset)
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
	id, err := svc.RenderCutExport(t.Context(), 1, tracks)
	if err != nil || id != "99" || store.row == nil {
		t.Fatalf("合成失败: id=%s, err=%v", id, err)
	}
	if len(store.scheduled) != 1 || store.scheduled[0] != store.row {
		t.Fatalf("成片登记后应安排封面预生成：%v", store.scheduled)
	}
}
