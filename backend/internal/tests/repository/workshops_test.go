package repository_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

type orderQueue struct{ fail bool }

func (q orderQueue) EnqueueWorkTx(_ context.Context, tx *sql.Tx, uid, id uint64, _ time.Time) error {
	if q.fail || tx == nil || uid != 1 || id == 0 {
		return errors.New("queue failed")
	}
	return nil
}

func TestWorkshopStore(t *testing.T) {
	ctx := t.Context()
	db := isolatedDB(t, &model.WorkOrder{}, &model.LibraryEntry{})
	r := repository.NewWorkshopRepository(db, orderQueue{})
	e := &model.LibraryEntry{UserID: 1, Kind: "template", Title: "测试", Data: []byte("{}")}
	if err := r.SaveEntry(ctx, e); err != nil {
		t.Fatal(err)
	}
	old := *e
	if err := r.SaveEntry(ctx, e); err != nil || e.Revision != 2 {
		t.Fatal(err, e.Revision)
	}
	if err := r.SaveEntry(ctx, &old); !errors.Is(err, repository.ErrRevisionConflict) {
		t.Fatal(err)
	}
	if err := r.RemoveEntry(ctx, 2, e.ID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatal(err)
	}
	if rows, err := r.Entries(ctx, 2); len(rows) != 0 || err != nil {
		t.Fatal(err)
	}
	if err := r.RemoveEntry(ctx, 1, e.ID); err != nil {
		t.Fatal(err)
	}
	o := model.WorkOrder{UserID: 1, At: time.Now(), Request: []byte("{}"), Status: "pending", Batch: "first"}
	broken := repository.NewWorkshopRepository(db, orderQueue{fail: true})
	if err := broken.SubmitOrders(ctx, []model.WorkOrder{o}); err == nil {
		t.Fatal("未回滚")
	}
	if rows, err := r.Orders(ctx, 1); len(rows) != 0 || err != nil {
		t.Fatal(err)
	}
	rows := []model.WorkOrder{o, o}
	if err := r.SubmitOrders(ctx, rows); err != nil {
		t.Fatal(err)
	}
	id := rows[0].ID
	if _, err := r.ClaimOrder(ctx, 2, id); !errors.Is(err, repository.ErrNotFound) {
		t.Fatal(err)
	}
	task, err := r.ClaimOrder(ctx, 1, id)
	if err != nil || task.Status != "running" {
		t.Fatal(err)
	}
	if _, err = r.ClaimOrder(ctx, 1, id); !errors.Is(err, repository.ErrNotFound) {
		t.Fatal(err)
	}
	if err = r.CancelOrders(ctx, 1, id, "first"); err != nil {
		t.Fatal(err)
	}
	task.Status = "succeeded"
	task.Result = []byte(`{"archive":true}`)
	if err = r.CompleteOrder(ctx, task); err != nil {
		t.Fatal(err)
	}
	done, err := r.Orders(ctx, 1)
	if err != nil || len(done) != 2 || done[0].Status != "cancelled" || done[1].Status != "succeeded" {
		t.Fatal(done, err)
	}
}
