package service_test

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/service"
)

type testPreviewEncoder struct {
	source, output string
	err            error
}

func (e *testPreviewEncoder) EditPreview(_ context.Context, src, dst string) error {
	e.source, e.output = src, dst
	if e.err != nil {
		return e.err
	}
	body, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, append(body, []byte("-preview")...), 0600)
}

func TestEditPreviewAsset(t *testing.T) {
	ctx := t.Context()
	assets, store := newFakeAssetRepo(), newFakeAssetStore()
	reg := newFakeRegistry(2, objectHandle(2, store, time.Hour))
	svc := service.NewAssetService(assets, reg, config.Storage{})
	const key = "u1/movie.mp4"
	assets.rows[5] = &model.Asset{ID: 5, UserID: 1, Kind: "video", StorageID: 2, StorageKey: key, DurationMs: 3000}
	assets.rows[6] = &model.Asset{ID: 6, UserID: 1, Kind: "audio"}
	assets.rows[7] = &model.Asset{ID: 7, UserID: 1, Kind: "video", ByteSize: 513 << 20}
	store.objects[key] = []byte("source")
	variants, jobs := &fakeAssetVariantRepo{}, &fakeVariantEnqueuer{}
	worker := service.NewAssetVariantService(variants, assets, reg, &fakeFrames{})
	worker.SetAssetScheduler(svc)
	for _, tc := range []struct {
		user, id uint64
		code     int
	}{
		{1, 8, 40007}, {2, 5, 40007}, {1, 6, 40008}, {1, 7, 40009}, {1, 5, 69001},
	} {
		if _, err := svc.EditPreview(ctx, tc.user, tc.id, true); assetErrCode(t, err) != tc.code {
			t.Fatalf("%+v: %v", tc, err)
		}
	}
	encoder := &testPreviewEncoder{}
	worker.SetPreviewEncoder(encoder)
	worker.SetEnqueuer(jobs)
	remote := &fakeVariantResolver{}
	svc.SetVariantResolver(remote)
	check := func(prepare bool, status, url string) {
		t.Helper()
		view, err := svc.EditPreview(ctx, 1, 5, prepare)
		if err != nil || view.Status != status || view.URL != url {
			t.Fatalf("预期 %s，实际 %+v %v", status, view, err)
		}
	}
	check(false, "missing", "")
	if _, err := svc.ResolveVariant(ctx, key, "preview"); assetErrCode(t, err) != errcode.ErrAssetNotFound.Code || variants.row != nil {
		t.Fatal("公开读取不能排队或返回源文件")
	}
	check(true, "pending", "")
	check(false, "pending", "")
	if len(jobs.ids) != 1 || variants.row.Variant != "preview" {
		t.Fatalf("意外的任务 %+v", jobs)
	}
	if err := worker.Handle(ctx, jobs.ids[0]); err != nil {
		t.Fatal(err)
	}
	check(false, "ready", "/files/"+key+"?v=preview")
	check(true, "ready", "/files/"+key+"?v=preview")
	target, err := svc.ResolveVariant(ctx, key, "preview")
	derived := service.VariantKey(2, key, "preview")
	if err != nil || !strings.Contains(target.RedirectURL, derived) || !strings.HasSuffix(derived, ".mp4") || remote.calls != 0 || len(jobs.ids) != 1 {
		t.Fatalf("应复用本地预览文件 %+v %v", target, err)
	}
	if string(store.objects[derived]) != "source-preview" || store.types[derived] != "video/mp4" || string(store.objects[key]) != "source" {
		t.Fatal("预览文件必须单独保存")
	}
	for _, path := range []string{encoder.source, encoder.output} {
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("预览临时文件未清理")
		}
	}
}

func TestEditPreviewFailure(t *testing.T) {
	env := newVariantHandleEnv("video", &fakeFrames{})
	env.variants.row.Variant = "preview"
	encoder := &testPreviewEncoder{err: videoframe.ErrDecode}
	env.svc.SetPreviewEncoder(encoder)
	if err := env.svc.Handle(t.Context(), 9); err != nil || env.variants.lastErr != "decode" || len(env.store.objects) != 1 {
		t.Fatalf("解码失败不能产生残片 %s %v", env.variants.lastErr, err)
	}
	if _, err := os.Stat(encoder.source); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("源临时文件未清理")
	}
	encoder.err = nil
	env.store.putErr = errors.New("offline")
	if err := env.svc.Handle(t.Context(), 9); err == nil || env.variants.lastErr != "storage" {
		t.Fatalf("写入失败应允许重试 %v", err)
	}
}
