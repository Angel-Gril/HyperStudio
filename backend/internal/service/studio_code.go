package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/outbound"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/studioplan"
)

const (
	maxCodeHTMLBytes  = 128 << 10
	maxCodeCSSBytes   = 64 << 10
	maxCodeScriptByte = 64 << 10
	maxCodeMediaSlots = 12
	maxCodeImageBytes = 10 << 20
	maxCodeClipBytes  = 16 << 20
)

var codeSlotPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,32}$`)

func (s *Studio) checkCodeMotion(r model.StudioRequest) (string, error) {
	if s.cfg.URL == "" || s.cfg.Token == "" {
		return "", errcode.ErrStudioUnavailable.WithMsg("未配置剪辑引擎")
	}
	if !slices.Contains([]string{"16:9", "9:16", "1:1"}, r.Ratio) {
		return "", errcode.ErrInvalidParams.WithMsg("画幅仅支持 16:9、9:16 或 1:1")
	}
	if r.DurationMS < 1000 || r.DurationMS > 60000 {
		return "", errcode.ErrInvalidParams.WithMsg("代码视频时长需在 1 至 60 秒之间")
	}
	if r.CodeFPS != 0 && r.CodeFPS != 24 && r.CodeFPS != 30 {
		return "", errcode.ErrInvalidParams.WithMsg("帧率仅支持 24 或 30")
	}
	if strings.TrimSpace(r.CodeHTML) == "" || len(r.CodeHTML) > maxCodeHTMLBytes || len(r.CodeCSS) > maxCodeCSSBytes || len(r.CodeScript) > maxCodeScriptByte {
		return "", errcode.ErrInvalidParams.WithMsg("代码内容为空或超过体积限制")
	}
	if len(r.CodeMedia) > maxCodeMediaSlots {
		return "", errcode.ErrInvalidParams.WithMsg("单次最多挂载 12 份素材")
	}
	seen := make(map[string]bool, len(r.CodeMedia))
	for _, m := range r.CodeMedia {
		if !codeSlotPattern.MatchString(m.Slot) || seen[m.Slot] || m.AssetID == 0 || m.InMS < 0 || (m.OutMS > 0 && m.OutMS <= m.InMS) {
			return "", errcode.ErrInvalidParams.WithMsg("素材槽位名、编号或时间区间不合法")
		}
		seen[m.Slot] = true
	}
	return "hyperframes/render-code", nil
}

type preparedCodeMedia struct {
	slot     string
	fileName string
	data     []byte
}

func (s *Studio) renderCodeMotion(ctx context.Context, uid uint64, r model.StudioRequest) (json.RawMessage, error) {
	media, err := s.prepareCodeMedia(ctx, uid, r.CodeMedia)
	if err != nil {
		return nil, err
	}
	fps := r.CodeFPS
	if fps == 0 {
		fps = 30
	}
	specBytes, err := json.Marshal(map[string]any{
		"ratio":       r.Ratio,
		"duration_ms": r.DurationMS,
		"fps":         fps,
		"title":       strings.TrimSpace(r.Title),
		"html":        r.CodeHTML,
		"css":         r.CodeCSS,
		"script":      r.CodeScript,
	})
	if err != nil {
		return nil, errcode.ErrInvalidParams
	}
	body, contentType, err := encodeCodeMultipart(specBytes, media)
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	return s.callCodeEngine(ctx, uid, body, contentType)
}

func (s *Studio) prepareCodeMedia(ctx context.Context, uid uint64, slots []model.CodeMediaSlot) ([]preparedCodeMedia, error) {
	if len(slots) == 0 {
		return nil, nil
	}
	out := make([]preparedCodeMedia, 0, len(slots))
	for _, slot := range slots {
		item, err := s.prepareOneCodeMedia(ctx, uid, slot)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, nil
}

func (s *Studio) prepareOneCodeMedia(ctx context.Context, uid uint64, slot model.CodeMediaSlot) (preparedCodeMedia, error) {
	f, err := s.assets.Open(ctx, uid, slot.AssetID)
	if err != nil {
		return preparedCodeMedia{}, errcode.ErrAssetNotFound
	}
	defer func() { _ = f.Body.Close() }()
	a := f.Asset
	if a == nil || a.UserID != uid || a.ID != slot.AssetID {
		return preparedCodeMedia{}, errcode.ErrAssetNotFound
	}
	if a.Kind == "image" {
		if a.ByteSize > maxCodeImageBytes {
			return preparedCodeMedia{}, assetTooLarge(maxCodeImageBytes)
		}
		b, readErr := io.ReadAll(io.LimitReader(f.Body, maxCodeImageBytes+1))
		if readErr != nil || len(b) == 0 || len(b) > maxCodeImageBytes {
			return preparedCodeMedia{}, errcode.ErrAssetInvalid
		}
		return preparedCodeMedia{slot: slot.Slot, fileName: slot.Slot + mimeExt(a.MimeType), data: b}, nil
	}
	if a.Kind != "video" {
		return preparedCodeMedia{}, errcode.ErrAssetInvalid.WithMsg("代码渲染仅支持挂载图片或视频素材")
	}
	return s.prepareVideoCodeMedia(ctx, f.Body, a, slot)
}

func (s *Studio) prepareVideoCodeMedia(ctx context.Context, body io.Reader, a *model.Asset, slot model.CodeMediaSlot) (preparedCodeMedia, error) {
	if s.frames == nil || !s.frames.Available() {
		return preparedCodeMedia{}, errcode.ErrStudioUnavailable.WithMsg("服务端缺少 FFmpeg，无法预处理嵌入视频素材")
	}
	if a.ByteSize > studioplan.MaxReferenceBytes {
		return preparedCodeMedia{}, assetTooLarge(studioplan.MaxReferenceBytes)
	}
	tmpDir, err := os.MkdirTemp("", "studio-code-*")
	if err != nil {
		return preparedCodeMedia{}, errcode.ErrStudioUnavailable
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	srcPath := filepath.Join(tmpDir, "src.mp4")
	if err := writeLimitedFile(srcPath, body, studioplan.MaxReferenceBytes); err != nil {
		return preparedCodeMedia{}, errcode.ErrAssetInvalid
	}
	if slot.AsFrame {
		jpg, frameErr := s.frames.Frame(ctx, srcPath, float64(max(slot.InMS, 0))/1000.0, videoframe.FrameOpts{MaxEdge: 1920, Format: videoframe.JPEG})
		if frameErr != nil || len(jpg) == 0 || len(jpg) > maxCodeImageBytes {
			return preparedCodeMedia{}, errcode.ErrStudioUnavailable.WithMsg("抽取视频关键帧失败")
		}
		return preparedCodeMedia{slot: slot.Slot, fileName: slot.Slot + ".jpg", data: jpg}, nil
	}
	durMS := int64(5000)
	if slot.OutMS > slot.InMS {
		durMS = slot.OutMS - slot.InMS
	}
	clipPath := filepath.Join(tmpDir, "clip.mp4")
	if err := s.frames.TrimClip(ctx, srcPath, clipPath, slot.InMS, durMS); err != nil {
		return preparedCodeMedia{}, errcode.ErrStudioUnavailable.WithMsg("预裁视频片段失败")
	}
	clipBytes, err := os.ReadFile(clipPath) // #nosec G304 -- clipPath 固定位于本次 MkdirTemp 临时目录内
	if err != nil || len(clipBytes) == 0 || len(clipBytes) > maxCodeClipBytes {
		return preparedCodeMedia{}, errcode.ErrStudioUnavailable.WithMsg("预裁后的视频片段超过 16 MiB 上限，请缩短区间或改用 as_frame=true")
	}
	return preparedCodeMedia{slot: slot.Slot, fileName: slot.Slot + ".mp4", data: clipBytes}, nil
}

func writeLimitedFile(dst string, r io.Reader, limit int64) error {
	out, err := os.Create(dst) // #nosec G304 -- 调用方传入独立临时目录路径
	if err != nil {
		return err
	}
	n, cpErr := io.Copy(out, io.LimitReader(r, limit+1))
	closeErr := out.Close()
	if cpErr != nil || closeErr != nil || n == 0 || n > limit {
		return errcode.ErrAssetInvalid
	}
	return nil
}

func encodeCodeMultipart(specBytes []byte, media []preparedCodeMedia) (*bytes.Buffer, string, error) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if err := mw.WriteField("spec", string(specBytes)); err != nil {
		return nil, "", err
	}
	for _, m := range media {
		fw, err := mw.CreateFormFile("media_"+m.slot, m.fileName)
		if err != nil {
			return nil, "", err
		}
		if _, err := fw.Write(m.data); err != nil {
			return nil, "", err
		}
	}
	if err := mw.Close(); err != nil {
		return nil, "", err
	}
	return &buf, mw.FormDataContentType(), nil
}

func (s *Studio) callCodeEngine(ctx context.Context, uid uint64, body *bytes.Buffer, contentType string) (json.RawMessage, error) {
	req, err := http.NewRequestWithContext(outbound.WithPrivateURL(ctx), http.MethodPost, s.cfg.URL+"/v1/hyperframes/render-code", body)
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	req.Header.Set("Authorization", "Bearer "+s.cfg.Token)
	req.Header.Set("Content-Type", contentType)
	res, err := s.http.Do(req)
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		return nil, errcode.ErrStudioUnavailable.WithMsg(fmt.Sprintf("代码渲染引擎返回 %d，请检查代码语法与素材", res.StatusCode))
	}
	v, err := s.assets.Upload(ctx, uid, UploadInput{FileName: "code-motion.mp4", Body: res.Body, Size: res.ContentLength})
	if err != nil {
		return nil, err
	}
	if v.Kind != "video" {
		return nil, errcode.ErrAssetInvalid
	}
	return json.Marshal(v)
}
