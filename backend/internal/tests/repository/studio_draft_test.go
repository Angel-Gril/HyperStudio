package repository_test

import (
	"encoding/json"
	"errors"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestStudioDraftIsolationAndConflict(t *testing.T) {
	ctx := t.Context()
	r := repository.NewStudioDraftRepository(isolatedDB(t, &model.StudioDraft{}))
	draft := &model.StudioDraft{UserID: 1, Title: "原稿", Data: []byte(`{"old":true}`), Revision: 1}
	if err := r.Create(ctx, draft); err != nil {
		t.Fatal(err)
	}
	uid, id := draft.UserID, draft.ID
	if _, err := r.Get(ctx, 2, id); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("越权读取 %v", err)
	}
	if rows, err := r.List(ctx, 2); err != nil || len(rows) != 0 {
		t.Fatalf("越权列表 %v", err)
	}
	in := model.StudioDraftInput{Revision: 1, Title: "新稿", Data: json.RawMessage(`{"frame":42}`)}
	if _, err := r.Update(ctx, 2, id, in); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("越权更新 %v", err)
	}
	if err := r.Delete(ctx, 2, id, 1); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("越权删除 %v", err)
	}
	results := make(chan error, 2)
	for range 2 {
		go func() { _, err := r.Update(ctx, uid, id, in); results <- err }()
	}
	a, b := <-results, <-results
	if a == nil {
		a, b = b, a
	}
	if b != nil || !errors.Is(a, repository.ErrRevisionConflict) {
		t.Fatalf("同一版本只应成功一次 %v %v", a, b)
	}
	got, err := r.Get(ctx, uid, id)
	if err != nil || got.Title != "新稿" || got.Revision != 2 || !jsonEqual(got.Data, string(in.Data)) {
		t.Fatalf("快照不符 %+v %v", got, err)
	}
	if rows, err := r.List(ctx, uid); err != nil || len(rows) != 1 || len(rows[0].Data) != 0 {
		t.Fatalf("列表过度读取 %+v %v", rows, err)
	}
	if err := r.Delete(ctx, uid, id, 1); !errors.Is(err, repository.ErrRevisionConflict) {
		t.Fatalf("旧版删除 %v", err)
	}
	if err := r.Delete(ctx, uid, id, 2); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Get(ctx, uid, id); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("已删除草稿仍可见 %v", err)
	}
}

func TestStudioExportAtomicRegistration(t *testing.T) {
	ctx := t.Context()
	db := isolatedDB(t, &model.StudioRenderResult{}, &model.Asset{})
	r := repository.NewStudioDraftRepository(db)
	ref := model.StudioRenderResult{UserID: 7, CanvasID: 42, JobID: 76}
	asset := &model.Asset{UserID: 7, Kind: "video", StorageKey: "export-01"}
	if err := r.SaveRender(ctx, ref, asset); err != nil {
		t.Fatal(err)
	}
	if err := r.SaveRender(ctx, ref, &model.Asset{UserID: 7, Kind: "video", StorageKey: "export-02"}); err == nil {
		t.Fatal("同一任务只能登记一次")
	}
	var count int64
	if err := db.Model(&model.Asset{}).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("重复结果未回滚: %d %v", count, err)
	}
	if rows, err := r.Results(ctx, 8, []int64{76}); err != nil || len(rows) != 0 {
		t.Fatalf("跨账号结果: %+v %v", rows, err)
	}
	rows, err := r.Results(ctx, 7, []int64{76})
	if err != nil || len(rows) != 1 || rows[0].AssetID != asset.ID || rows[0].CanvasID != 42 {
		t.Fatalf("成片未恢复: %+v %v", rows, err)
	}
}
