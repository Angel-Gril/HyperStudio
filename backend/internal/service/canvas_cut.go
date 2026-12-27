package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
)

// CanvasCutQueue 提交和读取当前用户的画布剪辑任务。
type CanvasCutQueue interface {
	// SubmitCutExport 在入队时冻结用户、画布、剪辑节点、画幅和各轨道。
	SubmitCutExport(context.Context, uint64, uint64, model.CanvasCutExportReq) (string, error)
	// CutExportStatus 只读取当前用户在此画布提交的任务。
	CutExportStatus(context.Context, uint64, uint64, string) (*model.CanvasCutExportStatus, error)
}

type canvasCutProjects interface {
	GetByID(context.Context, uint64, uint64) (*model.CanvasProject, error)
}

type canvasCutAssets interface {
	composeAssetOpener
	Get(context.Context, uint64, uint64) (*model.Asset, error)
	PrepareDramaVideo(context.Context, uint64, string) (*model.Asset, error)
	DiscardCopies(context.Context, []*model.Asset)
	// ScheduleVariants 在素材行提交后安排封面 / 缩略图的异步预生成。
	ScheduleVariants(context.Context, *model.Asset)
}

type canvasCutAssetWriter interface {
	Create(context.Context, *model.Asset) error
}

type studioResultWriter interface {
	// SaveRender 在一个事务中登记成片与工作室任务的对应关系。
	SaveRender(context.Context, model.StudioRenderResult, *model.Asset) error
}

// CanvasCutService 将画布的多轨时间线合成为可引用的视频素材。
type CanvasCutService struct {
	canvases canvasCutProjects
	assets   canvasCutAssets
	writer   canvasCutAssetWriter
	results  studioResultWriter
	composer DramaVideoComposer
}

// WithStudioDrafts 为来自工作室的渲染绑定持久结果仓储。
func (s *CanvasCutService) WithStudioDrafts(repo studioResultWriter) *CanvasCutService {
	s.results = repo
	return s
}

// NewCanvasCutService 组装画布剪辑导出服务。
func NewCanvasCutService(canvases canvasCutProjects, assets canvasCutAssets, writer canvasCutAssetWriter, composer DramaVideoComposer) *CanvasCutService {
	return &CanvasCutService{canvases: canvases, assets: assets, writer: writer, composer: composer}
}

// cutRatio 为旧客户端和升级前的队列任务沿用原横屏规格。
func cutRatio(ratio string) (string, error) {
	if ratio == "" {
		return "16:9", nil
	}
	if !model.ValidCanvasCutRatio(ratio) {
		return "", errcode.ErrInvalidParams.WithMsg("剪辑画幅不支持")
	}
	return ratio, nil
}

// Submit 校验归属、画幅、素材和剪辑范围，合成从已校验的快照开始。
func (s *CanvasCutService) Submit(ctx context.Context, q CanvasCutQueue, userID, canvasID uint64, req model.CanvasCutExportReq) (string, error) {
	// 1. 画布只允许所有者导出。
	if _, err := s.canvases.GetByID(ctx, userID, canvasID); err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return "", errcode.ErrCanvasNotFound
		}
		return "", err
	}
	// 2. 校验并规范化画幅和时间线；队列中不保存未识别的数据。
	ratio, err := cutRatio(req.Ratio)
	if err != nil {
		return "", err
	}
	tracks, err := s.cutTracks(ctx, userID, req.Tracks)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(tracks)
	if err != nil {
		return "", err
	}
	// 3. 入队后立即返回，编码交给 worker。
	req.Ratio, req.Tracks = ratio, raw
	return q.SubmitCutExport(ctx, userID, canvasID, req)
}

// cutTracks 过滤空字幕，校验同轨不重叠、素材归属与时间范围。
func (s *CanvasCutService) cutTracks(ctx context.Context, userID uint64, raw json.RawMessage) ([]drama.Track, error) {
	var tracks []drama.Track
	if len(raw) > 256<<10 || json.Unmarshal(raw, &tracks) != nil || len(tracks) > 1+drama.MaxOverlayTracks+drama.MaxAudioTracks+drama.MaxTextTracks {
		return nil, errcode.ErrInvalidParams.WithMsg("时间线格式不合法")
	}
	assets, err := s.cutAssetMeta(ctx, userID, tracks)
	if err != nil {
		return nil, err
	}
	tracks = drama.NormalizeTracks(tracks)
	if err := drama.ValidateTimeline(tracks, nil, assets); err != nil {
		return nil, errcode.ErrInvalidParams.WithMsg(err.Error())
	}
	if len(tracks[drama.MainTrack(tracks)].Clips) == 0 && freezeTracks(tracks, nil).empty() {
		return nil, errcode.ErrInvalidParams.WithMsg("时间线没有可导出的内容")
	}
	return tracks, nil
}

// cutAssetMeta 只解析当前用户的素材，避免客户端指定读取地址。
func (s *CanvasCutService) cutAssetMeta(ctx context.Context, userID uint64, tracks []drama.Track) (map[uint64]drama.TimelineAsset, error) {
	ids, err := cutAssetIDs(tracks)
	if err != nil {
		return nil, err
	}
	assets := make(map[uint64]drama.TimelineAsset, len(ids))
	for _, id := range ids {
		if _, exists := assets[id]; exists {
			continue
		}
		asset, err := s.assets.Get(ctx, userID, id)
		if errors.Is(err, provider.ErrAssetNotFound) || (err == nil && asset.UserID != userID) {
			return nil, errcode.ErrAssetNotFound
		}
		if err != nil {
			return nil, err
		}
		assets[id] = drama.TimelineAsset{Media: asset.Kind, DurationMS: asset.DurationMs, AllowVideoAudio: asset.Kind == drama.MediaVideo}
	}
	return assets, nil
}

// cutAssetIDs 过滤空字幕并收集素材引用，限制输入规模后才访问存储。
func cutAssetIDs(tracks []drama.Track) ([]uint64, error) {
	var ids []uint64
	total := 0
	for i, tr := range tracks {
		total += len(tr.Clips)
		if len(tr.Clips) > drama.MaxClipsPerTrack || total > drama.MaxClipsTotal {
			return nil, errcode.ErrInvalidParams.WithMsg("时间线片段过多")
		}
		clips := tr.Clips[:0]
		for _, clip := range tr.Clips {
			if omitCutExportClip(tr, clip) {
				continue
			}
			clips = append(clips, clip)
			if clip.Kind == drama.ClipAsset {
				ids = append(ids, clip.AssetID)
			}
		}
		tracks[i].Clips = clips
	}
	return ids, nil
}

func omitCutExportClip(track drama.Track, clip drama.TimelineClip) bool {
	switch track.Kind {
	case drama.TrackOverlay:
		return track.Hidden
	case drama.TrackText:
		return track.Hidden || (clip.Kind == drama.ClipText && strings.TrimSpace(clip.Text) == "")
	case drama.TrackAudio:
		return track.Muted || clip.Muted || clip.Volume == 0
	default:
		return false
	}
}

// RenderCutExport 为自动出片沿用原有的固定帧率和素材编号返回值。
func (s *CanvasCutService) RenderCutExport(ctx context.Context, ref model.StudioRenderResult, ratio string, raw json.RawMessage) (string, error) {
	result, err := s.RenderQueuedCut(ctx, ref, model.CanvasCutExportReq{Ratio: ratio, Tracks: raw})
	if err != nil {
		return "", err
	}
	return result.AssetID, nil
}

// RenderQueuedCut 合成已校验的快照，登记成片后返回素材编号和本次可选的重帧处理结果。
func (s *CanvasCutService) RenderQueuedCut(ctx context.Context, ref model.StudioRenderResult, req model.CanvasCutExportReq) (*model.CanvasCutExportStatus, error) {
	// 1. 从队列读取预先校验的快照；临时文件只保留到本次运行结束。
	ratio, err := cutRatio(req.Ratio)
	if err != nil {
		return nil, err
	}
	var tracks []drama.Track
	if err := json.Unmarshal(req.Tracks, &tracks); err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp("", "vc-cut-export-*")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	// 2. 只下载使用的素材，沿用短剧合成器处理全部轨道。
	plan, err := s.cutPlan(ctx, ref.UserID, dir, tracks)
	if err != nil {
		return nil, err
	}
	dst := filepath.Join(dir, "cut.mp4")
	cadence, err := s.composeCut(ctx, plan, ratio, dst, req.ReduceRepeats)
	if err != nil {
		return nil, err
	}
	// 3. 工作室和重帧校正导出先检验流与时间码，避免保存截断或缺音轨的 MP4。
	if ref.JobID != 0 || req.ReduceRepeats {
		if probe, ok := s.composer.(interface {
			VerifyCut(context.Context, string, string, int64, int) error
		}); ok {
			if err = probe.VerifyCut(ctx, dst, ratio, cutDuration(tracks), len(plan.Main)); err != nil {
				return nil, err
			}
		}
	}
	// 4. 登记成片；数据库写失败时回收未登记的对象。
	asset, err := s.assets.PrepareDramaVideo(ctx, ref.UserID, dst)
	if err != nil {
		return nil, err
	}
	if ref.JobID != 0 && s.results != nil {
		err = s.results.SaveRender(ctx, ref, asset)
	} else {
		err = s.writer.Create(ctx, asset)
	}
	if err != nil {
		s.assets.DiscardCopies(ctx, []*model.Asset{asset})
		return nil, err
	}
	s.assets.ScheduleVariants(ctx, asset)
	return &model.CanvasCutExportStatus{Status: "succeeded", AssetID: strconv.FormatUint(asset.ID, 10), Cadence: cadence}, nil
}

// composeCut 普通导出保持原合成路径。显式选择校正时需要实际检测，不能静默降级后返回零帧。
func (s *CanvasCutService) composeCut(ctx context.Context, plan videoframe.ComposePlan, ratio, dst string, reduceRepeats bool) (*model.CanvasCutCadence, error) {
	if !reduceRepeats {
		return nil, s.composer.ComposeTimeline(ctx, plan, ratio, dst)
	}
	composer, ok := s.composer.(interface {
		ComposeTimelineWithCadence(context.Context, videoframe.ComposePlan, string, string) (videoframe.CadenceReport, error)
	})
	if !ok {
		return nil, videoframe.ErrUnavailable
	}
	report, err := composer.ComposeTimelineWithCadence(ctx, plan, ratio, dst)
	if err != nil {
		return nil, err
	}
	return &model.CanvasCutCadence{AdjustedClips: report.AdjustedClips, RemovedFrames: report.RemovedFrames}, nil
}

// cutDuration 以主轨总长和所有附属轨的最晚结束时间确定预期片长。
func cutDuration(tracks []drama.Track) int64 {
	var main, end int64
	for _, tr := range tracks {
		for _, clip := range tr.Clips {
			length := clip.OutMS - clip.InMS
			if tr.Kind == drama.TrackMain {
				main += length
			} else {
				end = max(end, clip.StartMS+length)
			}
		}
	}
	return max(main, end)
}

// cutPlan 冻结附属轨，主轨按片段顺序拼接，重复素材只下载一次。
func (s *CanvasCutService) cutPlan(ctx context.Context, userID uint64, dir string, tracks []drama.Track) (videoframe.ComposePlan, error) {
	tr := tracks[drama.MainTrack(tracks)]
	attached := freezeTracks(tracks, nil)
	sources := make(map[uint64]string)
	fetch := func(id uint64, media string) error {
		if _, ok := sources[id]; ok {
			return nil
		}
		path := filepath.Join(dir, fmt.Sprintf("asset-%d", id))
		if err := downloadComposeAsset(ctx, s.assets, userID, id, media, path); err != nil {
			return err
		}
		sources[id] = path
		return nil
	}
	main := make([]videoframe.ComposeClip, 0, len(tr.Clips))
	for _, clip := range tr.Clips {
		if err := fetch(clip.AssetID, clip.Media); err != nil {
			return videoframe.ComposePlan{}, err
		}
		main = append(main, videoframe.ComposeClip{Path: sources[clip.AssetID], Image: clip.Media == drama.MediaImage, InMS: clip.InMS, OutMS: clip.OutMS, Muted: tr.Muted || clip.Muted || clip.Volume == 0, Volume: clip.Volume, FadeInMS: clip.FadeInMS, FadeOutMS: clip.FadeOutMS})
	}
	if len(main) == 0 {
		background, err := cutBlackClip(dir)
		if err != nil {
			return videoframe.ComposePlan{}, err
		}
		main = append(main, background)
	}
	if err := fetchCutAttached(attached, fetch); err != nil {
		return videoframe.ComposePlan{}, err
	}
	return attached.planOf(main, sources), nil
}

func fetchCutAttached(tracks *composeTracks, fetch func(uint64, string) error) error {
	if tracks == nil {
		return nil
	}
	for _, clip := range tracks.Overlays {
		if err := fetch(clip.AssetID, clip.Media); err != nil {
			return err
		}
	}
	for _, clip := range tracks.Audios {
		media := drama.MediaAudio
		if clip.FromVideo {
			media = drama.MediaVideo
		}
		if err := fetch(clip.AssetID, media); err != nil {
			return err
		}
	}
	return nil
}

// cutBlackClip 给没有主轨片段的作品提供黑底，合成器按附属轨长度延长画面。
func cutBlackClip(dir string) (videoframe.ComposeClip, error) {
	path := filepath.Join(dir, "black.png")
	f, err := os.Create(path) //nolint:gosec // 服务端临时目录和固定文件名。
	if err != nil {
		return videoframe.ComposeClip{}, err
	}
	err = png.Encode(f, image.NewGray(image.Rect(0, 0, 16, 16)))
	closeErr := f.Close()
	return videoframe.ComposeClip{Path: path, Image: true, OutMS: drama.MinClipMS, Muted: true}, errors.Join(err, closeErr)
}
