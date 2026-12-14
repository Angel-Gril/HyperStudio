package service

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"time"

	"video-canvas/internal/imageproc"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/outbound"
	"video-canvas/internal/provider"
	"video-canvas/internal/storage"
)

const canvasPosterMaxBytes = 8 << 20

var canvasPosterClient = outbound.Client("asset.canvas_poster", &http.Client{
	Timeout: 10 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	},
})

// OpenCanvasPoster 按视频素材归属读取封面：已发布的图片处理服务优先，没有时读后端预生成的首帧。
func (s *AssetService) OpenCanvasPoster(ctx context.Context, userID, assetID uint64) (*provider.AssetFile, error) {
	asset, err := s.Get(ctx, userID, assetID)
	if err != nil {
		return nil, err
	}
	if asset.Kind != "video" || asset.StorageKey == "" {
		return nil, provider.ErrAssetNotFound
	}
	handle, err := s.stores.Get(ctx, asset.StorageID)
	if err != nil {
		return nil, provider.ErrAssetNotFound
	}
	if s.variants != nil {
		if target, ok, resolveErr := s.variants.Resolve(ctx, asset.StorageID, handle, asset.StorageKey, imageproc.VariantPoster); resolveErr == nil && ok {
			return readCanvasPoster(ctx, asset, target.URL)
		}
	}
	return s.openLocalPoster(ctx, handle, asset)
}

// openLocalPoster 读取已预生成的首帧对象；没有 ready 记录、对象丢失或内容不是图片都按没有封面处理。
func (s *AssetService) openLocalPoster(ctx context.Context, handle *storage.Handle, asset *model.Asset) (*provider.AssetFile, error) {
	if s.variantScheduler == nil {
		return nil, provider.ErrAssetNotFound
	}
	key, ok := s.variantScheduler.ReadyKey(ctx, asset.ID, imageproc.VariantPoster)
	if !ok {
		return nil, provider.ErrAssetNotFound
	}
	body, err := handle.Storage.Open(ctx, key)
	if err != nil {
		return nil, provider.ErrAssetNotFound
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, canvasPosterMaxBytes+1))
	if err != nil || len(data) > canvasPosterMaxBytes {
		return nil, provider.ErrAssetNotFound
	}
	return canvasPosterFile(asset, data)
}

func readCanvasPoster(ctx context.Context, asset *model.Asset, url string) (*provider.AssetFile, error) {
	request, err := http.NewRequestWithContext(outbound.WithPrivateURL(ctx), http.MethodGet, url, nil)
	if err != nil {
		return nil, provider.ErrAssetNotFound
	}
	response, err := canvasPosterClient.Do(request)
	if err != nil {
		return nil, provider.ErrAssetNotFound
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.ContentLength > canvasPosterMaxBytes {
		return nil, provider.ErrAssetNotFound
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, canvasPosterMaxBytes+1))
	if err != nil || len(data) > canvasPosterMaxBytes {
		return nil, provider.ErrAssetNotFound
	}
	return canvasPosterFile(asset, data)
}

// canvasPosterFile 校验封面确实是图片，并以封面的类型和大小包装成文件。
func canvasPosterFile(asset *model.Asset, data []byte) (*provider.AssetFile, error) {
	mime := http.DetectContentType(data)
	switch mime {
	case "image/jpeg", "image/png", "image/webp", "image/gif":
		cover := *asset
		cover.MimeType, cover.ByteSize = mime, int64(len(data))
		return &provider.AssetFile{Asset: &cover, Body: io.NopCloser(bytes.NewReader(data))}, nil
	default:
		return nil, provider.ErrAssetNotFound
	}
}
