package queue_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

// stubVariants 是素材变体预生成的桩：记录收到的变体记录 id。
type stubVariants struct {
	mu  sync.Mutex
	ids []uint64
}

func (s *stubVariants) Handle(_ context.Context, id uint64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ids = append(s.ids, id)
	return nil
}

func (s *stubVariants) seen() []uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]uint64(nil), s.ids...)
}

func TestAssetVariantJobRunsOnceForOneRecord(t *testing.T) {
	db := queueDB(t)
	stub := &stubVariants{}
	r := newRig(t, db, rigOpts{variants: stub, noStart: true})
	repo := repository.NewAssetVariantRepository(db)
	ctx := context.Background()

	var id uint64
	for i := 0; i < 3; i++ { // 同一素材同一变体重复调度：只有一条记录、一个存活 job
		row := &model.AssetVariant{AssetID: 11, Variant: model.AssetVariantPoster, Status: model.AssetVariantPending, StorageID: 2}
		if err := repo.CreatePending(ctx, row, r.rt); err != nil {
			t.Fatal(err)
		}
		if id != 0 && row.ID != id {
			t.Fatalf("重复调度应复用同一条记录：%d != %d", row.ID, id)
		}
		id = row.ID
	}
	r.start(t)

	waitFor(t, 10*time.Second, "素材变体 worker 收到任务", func() bool { return len(stub.seen()) >= 1 })
	time.Sleep(500 * time.Millisecond) // 给多余的重复任务留出出现的时间
	if got := stub.seen(); len(got) != 1 || got[0] != id {
		t.Fatalf("应只执行一次且 id 为 %d，实际 %v", id, got)
	}
}
