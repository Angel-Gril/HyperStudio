package service_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	. "video-canvas/internal/service"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/storage"
)

// fakeFrames 实现 VariantFrameExtractor：按调用顺序返回预置结果，并记录取帧时间点、选项和收到的源文件内容。
type fakeFrames struct {
	unavailable bool
	results     []frameResult
	times       []float64
	opts        []videoframe.FrameOpts
	sources     [][]byte
}

type frameResult struct {
	data []byte
	err  error
}

func (f *fakeFrames) Available() bool { return !f.unavailable }

func (f *fakeFrames) Frame(_ context.Context, src string, at float64, o videoframe.FrameOpts) ([]byte, error) {
	body, _ := os.ReadFile(src)
	f.sources = append(f.sources, body)
	f.times = append(f.times, at)
	f.opts = append(f.opts, o)
	r := f.results[len(f.times)-1]
	return r.data, r.err
}

type variantHandleEnv struct {
	svc      *AssetVariantService
	variants *fakeAssetVariantRepo
	store    *fakeAssetStore
	frames   *fakeFrames
}

func newVariantHandleEnv(kind string, frames *fakeFrames) *variantHandleEnv {
	assets := newFakeAssetRepo()
	assets.rows[5] = &model.Asset{ID: 5, Kind: kind, StorageID: 2, StorageKey: "u1/202612/src.bin"}
	store := newFakeAssetStore()
	store.objects["u1/202612/src.bin"] = []byte("source-bytes")
	variants := &fakeAssetVariantRepo{row: &model.AssetVariant{ID: 9, AssetID: 5, Variant: variantOfKindForTest(kind), Status: model.AssetVariantPending, StorageID: 2}}
	svc := NewAssetVariantService(variants, assets, newFakeRegistry(2, objectHandle(2, store, time.Hour)), frames)
	return &variantHandleEnv{svc: svc, variants: variants, store: store, frames: frames}
}

func variantOfKindForTest(kind string) string {
	if kind == "video" {
		return model.AssetVariantPoster
	}
	return model.AssetVariantThumb
}

func TestAssetVariantService_Handle(t *testing.T) {
	ctx := context.Background()

	t.Run("图片：缩成 512 的 JPEG 写回同一存储，并按派生 key 标记完成", func(t *testing.T) {
		env := newVariantHandleEnv("image", &fakeFrames{results: []frameResult{{data: []byte("jpeg-bytes")}}})
		if err := env.svc.Handle(ctx, 9); err != nil {
			t.Fatal(err)
		}
		key := VariantKey(2, "u1/202612/src.bin", "thumb")
		if string(env.store.objects[key]) != "jpeg-bytes" || env.store.types[key] != "image/jpeg" {
			t.Fatalf("派生对象没有写入存储：%q %q", env.store.objects[key], env.store.types[key])
		}
		if !env.variants.ready || env.variants.readyKey != key {
			t.Fatalf("应以派生 key 标记完成：%+v", env.variants)
		}
		if string(env.frames.sources[0]) != "source-bytes" {
			t.Errorf("取帧器应拿到完整源文件，实际 %q", env.frames.sources[0])
		}
		if o := env.frames.opts[0]; o.Format != videoframe.JPEG || o.MaxEdge != 512 || env.frames.times[0] != 0 {
			t.Errorf("应输出 512 长边 JPEG、取 0 秒：%+v at=%v", o, env.frames.times[0])
		}
	})

	t.Run("视频首帧取不到：改取 0.1 秒再试一次", func(t *testing.T) {
		env := newVariantHandleEnv("video", &fakeFrames{results: []frameResult{{err: videoframe.ErrNoFrame}, {data: []byte("poster")}}})
		if err := env.svc.Handle(ctx, 9); err != nil {
			t.Fatal(err)
		}
		if len(env.frames.times) != 2 || env.frames.times[1] != 0.1 {
			t.Fatalf("应依次取 0 秒和 0.1 秒：%v", env.frames.times)
		}
		if !env.variants.ready {
			t.Fatal("第二次取到帧后应标记完成")
		}
	})

	t.Run("解码失败是永久失败：记录原因，不再让队列重试", func(t *testing.T) {
		env := newVariantHandleEnv("image", &fakeFrames{results: []frameResult{{err: videoframe.ErrDecode}}})
		if err := env.Handle(ctx); err != nil {
			t.Fatalf("永久失败不应返回错误让 River 重试：%v", err)
		}
		if env.variants.failCount != 1 || env.variants.lastErr != "decode" || env.variants.ready {
			t.Fatalf("应记录 decode 失败：%+v", env.variants)
		}
		if len(env.store.objects) != 1 {
			t.Errorf("失败时不应写入派生对象：%v", env.store.objects)
		}
	})

	t.Run("素材已被删除：标记失败后结束，不重试", func(t *testing.T) {
		env := newVariantHandleEnv("image", &fakeFrames{})
		env.variants.row.AssetID = 404
		if err := env.Handle(ctx); err != nil {
			t.Fatalf("素材不存在不应重试：%v", err)
		}
		if env.variants.lastErr != "asset_not_found" {
			t.Fatalf("应记录 asset_not_found：%q", env.variants.lastErr)
		}
	})

	t.Run("读源文件失败是临时失败：返回错误交给队列重试", func(t *testing.T) {
		env := newVariantHandleEnv("image", &fakeFrames{})
		env.store.openErr = errors.New("s3 timeout")
		if err := env.Handle(ctx); err == nil {
			t.Fatal("存储读取失败应返回错误以便重试")
		}
		if env.variants.lastErr != "storage" || env.variants.failCount != 1 {
			t.Fatalf("应记录 storage 失败：%+v", env.variants)
		}
	})

	t.Run("写派生对象失败：不能标记完成，并重试", func(t *testing.T) {
		env := newVariantHandleEnv("image", &fakeFrames{results: []frameResult{{data: []byte("jpeg")}}})
		env.store.putErr = errors.New("disk full")
		if err := env.Handle(ctx); err == nil || env.variants.ready {
			t.Fatalf("写入失败不能标记完成：err=%v ready=%v", err, env.variants.ready)
		}
	})

	t.Run("ffmpeg 不可用：记录 unavailable 并重试", func(t *testing.T) {
		env := newVariantHandleEnv("video", &fakeFrames{unavailable: true})
		if err := env.Handle(ctx); err == nil || env.variants.lastErr != "unavailable" {
			t.Fatalf("err=%v last=%q", err, env.variants.lastErr)
		}
	})

	t.Run("已完成的记录：幂等跳过，不重复读源文件", func(t *testing.T) {
		env := newVariantHandleEnv("image", &fakeFrames{})
		env.variants.row.Status = model.AssetVariantReady
		if err := env.Handle(ctx); err != nil || env.store.openCalls != 0 {
			t.Fatalf("err=%v open=%d", err, env.store.openCalls)
		}
	})
}

func (e *variantHandleEnv) Handle(ctx context.Context) error { return e.svc.Handle(ctx, 9) }

var _ storage.Storage = (*fakeAssetStore)(nil)
