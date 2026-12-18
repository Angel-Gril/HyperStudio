package service_test

import (
	"context"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/service"
)

func TestProductionBudget(t *testing.T) {
	req := model.WorkRequest{Action: "carousel", Name: "日出", Ratio: "3:4", Pages: []model.WorkPage{{Title: "风景"}}}
	w := service.NewWorkshops(service.NewStudio(service.StudioConfig{URL: "http://engine", Token: "test", Users: "7"}, nil, nil, nil), nil, nil, service.FeishuConfig{})
	for _, tc := range []struct {
		uid    uint64
		runs   int
		daily  bool
		budget int
		valid  bool
	}{
		{7, 1, false, 0, true}, {8, 1, false, 0, false}, {7, 2, false, 0, false}, {7, 2, true, 0, true}, {7, 32, true, 0, false}, {7, 1, false, 201, false},
	} {
		b := model.WorkBatch{Items: []model.WorkRequest{req}, Runs: tc.runs, Daily: tc.daily, At: time.Now().Add(time.Hour), Budget: tc.budget}
		rows, err := w.Schedule(tc.uid, b)
		if (err == nil) != tc.valid || err == nil && len(rows) != tc.runs {
			t.Errorf("%+v: %v", tc, err)
		}
	}
	if _, err := w.Save(context.Background(), 7, 0, model.LibraryInput{}); err == nil {
		t.Fatal("空条目")
	}
}
