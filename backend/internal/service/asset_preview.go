package service

import (
	"context"
	"errors"
	"os"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

// PreviewEncoder 对本地视频生成同一时钟的轻量副本。
type PreviewEncoder interface {
	// EditPreview 转码到调用方管理的临时文件。
	EditPreview(ctx context.Context, src, dst string) error
}

// SetPreviewEncoder 单独限制视频转码的并发和超时，避免占用封面取帧名额。
func (s *AssetVariantService) SetPreviewEncoder(encoder PreviewEncoder) { s.preview = encoder }

// EditPreview 校验素材归属，按需准备剪辑台预览。预览没有独立素材 ID，导出始终使用源片。
func (s *AssetService) EditPreview(ctx context.Context, userID, id uint64, prepare bool) (*model.EditPreviewView, error) {
	// 1. 只有所有者允许创建派生视频，不使用共享画布的引用权限。
	a, err := s.repo.GetByID(ctx, userID, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrAssetNotFound
	}
	if err != nil {
		return nil, err
	}
	if a.Kind != "video" {
		return nil, errcode.ErrAssetInvalid.WithMsg("只有视频可生成剪辑预览")
	}
	if a.ByteSize > assetVariantMaxRead {
		return nil, errcode.ErrAssetTooLarge.WithMsg("流畅预览支持 512 MB 以内的视频")
	}
	if s.variantScheduler == nil {
		return nil, errcode.ErrStudioUnavailable
	}
	// 2. 就绪后才返回可直接播放的稳定地址，签名与 Range 由文件服务处理。
	status, err := s.variantScheduler.PreviewStatus(ctx, a, prepare)
	if err != nil {
		return nil, err
	}
	view := &model.EditPreviewView{Status: status}
	if status == model.AssetVariantReady {
		view.URL = s.fileURL(a.StorageKey) + "?v=" + model.AssetVariantPreview
	}
	return view, nil
}

// PreviewStatus 显式请求通过现有变体队列去重，普通轮询只查已有记录。
func (s *AssetVariantService) PreviewStatus(ctx context.Context, asset *model.Asset, prepare bool) (string, error) {
	v := model.AssetVariant{AssetID: asset.ID, StorageID: asset.StorageID, Variant: model.AssetVariantPreview, Status: model.AssetVariantPending}
	if prepare {
		if s.enqueuer == nil || s.preview == nil {
			return "", errcode.ErrStudioUnavailable
		}
		if err := s.variants.CreatePending(ctx, &v, s.enqueuer); err != nil {
			return "", err
		}
	} else {
		err := s.variants.Get(ctx, asset.ID, model.AssetVariantPreview, &v)
		if errors.Is(err, repository.ErrNotFound) {
			return "missing", nil
		}
		if err != nil {
			return "", err
		}
	}
	return v.Status, nil
}

// resolveEditPreview 公开文件请求只读就绪对象，避免通过读取地址触发转码。
func (s *AssetService) resolveEditPreview(ctx context.Context, a *model.Asset, h *storage.Handle) (*FileTarget, error) {
	if a.Kind != "video" || s.variantScheduler == nil {
		return nil, errcode.ErrAssetNotFound
	}
	key, ok := s.variantScheduler.ReadyKey(ctx, a.ID, model.AssetVariantPreview)
	if !ok {
		return nil, errcode.ErrAssetNotFound
	}
	return s.targetOf(ctx, h, key, a)
}

// generateEditPreview 用临时文件流式传输预览，避免将整段视频读入内存。
func (s *AssetVariantService) generateEditPreview(ctx context.Context, v *model.AssetVariant, h *storage.Handle, a *model.Asset) error {
	if s.preview == nil {
		return s.fail(ctx, v, failUnavailable, videoframe.ErrUnavailable)
	}
	if a.Kind != "video" {
		return s.fail(ctx, v, failDecode, videoframe.ErrDecode)
	}
	// 1. 源片沿用变体读取上限，临时文件由本次任务清理。
	src, err := s.stageSource(ctx, h, a.StorageKey)
	if err != nil {
		return s.fail(ctx, v, variantError(err), err)
	}
	defer os.Remove(src)
	dst := src + ".mp4"
	defer os.Remove(dst)
	if err := s.preview.EditPreview(ctx, src, dst); err != nil {
		return s.fail(ctx, v, variantError(err), err)
	}
	// 2. 只有完整写入所属存储后才能供剪辑台使用。重试始终覆盖同一派生对象。
	f, err := os.Open(dst) //nolint:gosec // dst 由服务端临时目录 src 派生，不接收用户路径。
	if err != nil {
		return s.fail(ctx, v, failProcessing, err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return s.fail(ctx, v, failProcessing, err)
	}
	key := variantKey(a.StorageID, a.StorageKey, v.Variant)
	if err = h.Storage.Put(ctx, key, f, info.Size(), "video/mp4"); err != nil {
		return s.fail(ctx, v, failStorage, err)
	}
	return s.variants.MarkReady(ctx, v.ID, h.ID, key)
}
