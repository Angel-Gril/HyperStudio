package service_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

type syncRepo struct {
	*repository.WorkshopRepository
	row     model.WorkOrder
	claimed bool
}

func (r *syncRepo) ClaimOrder(_ context.Context, uid, id uint64) (*model.WorkOrder, error) {
	if r.claimed || r.row.UserID != uid || id != r.row.ID {
		return nil, repository.ErrNotFound
	}
	r.claimed = true
	snapshot := r.row
	return &snapshot, nil
}
func (r *syncRepo) CompleteOrder(_ context.Context, row *model.WorkOrder) error {
	r.row = *row
	return nil
}
func (r *syncRepo) SetSync(_ context.Context, _, _ uint64, state string) error {
	r.row.Sync = state
	return nil
}

func TestWorkshopSync(t *testing.T) {
	for _, enabled := range []bool{true, false} {
		repo := &syncRepo{}
		count := 0
		fs := service.FeishuConfig{AppID: "demo", AppSecret: "example", Base: "base", Table: "table", Transport: sourceTransport(func(req *http.Request) *http.Response {
			count++
			if req.URL.Host != "open.feishu.cn" || req.Method != "POST" {
				t.Fatal("回写请求错误")
			}
			if count == 1 {
				return sourceReply(`{"code":0,"tenant_access_token":"test-only"}`)
			}
			b, _ := io.ReadAll(req.Body)
			if req.Header.Get("Authorization") != "Bearer test-only" || !strings.Contains(string(b), "任务编号") || !strings.Contains(req.URL.Path, "/apps/base/tables/table/records") || repo.row.Status != "failed" {
				t.Fatal("应先落库再回写")
			}
			return sourceReply(`{"code":0}`)
		})}
		s := service.NewStudio(service.StudioConfig{Users: "1", URL: "http://engine", Token: "demo"}, studioAssets{owner: 2}, nil, nil)
		w := service.NewWorkshops(s, repo, nil, fs)
		rows, err := w.Schedule(1, model.WorkBatch{Items: []model.WorkRequest{{Name: "演示", Action: "remix", ReferenceID: 1, AssetIDs: []uint64{2}}}, Feishu: enabled})
		if err != nil {
			t.Fatal(err)
		}
		repo.row = rows[0]
		repo.row.ID = 10
		for range 2 {
			if err = s.RunWork(t.Context(), 1, 10, 12); err != nil {
				t.Fatal(err)
			}
		}
		if enabled && (repo.row.Sync != "已回写" || count != 2) || !enabled && count != 0 {
			t.Fatal(count, repo.row.Sync)
		}
	}
}

func TestWorkshopScheduleBounds(t *testing.T) {
	s := service.NewStudio(service.StudioConfig{Users: "1", URL: "http://engine", Token: "demo"}, nil, mockDirector{}, nil)
	w := service.NewWorkshops(s, nil, nil, service.FeishuConfig{})
	req := model.WorkRequest{Name: "测试", Action: "plan", Mode: "topic", Topic: "测试", Notes: "动作过渡 · v3\n等动作开始再切近景", DurationMS: 9000, Ratio: "9:16"}
	b := model.WorkBatch{Items: []model.WorkRequest{req}, Runs: 3, Daily: true, At: time.Now().Add(time.Hour), Budget: 2}
	if _, err := w.Schedule(1, b); err == nil {
		t.Fatal("不应允许预算不足的批次")
	}
	b.Budget = 3
	rows, err := w.Schedule(1, b)
	if err != nil || len(rows) != 3 || rows[2].At.Sub(rows[0].At) != 48*time.Hour || !json.Valid(rows[2].Request) {
		t.Fatal(err)
	}
	b.Items[0].Notes = "新版"
	for _, row := range rows {
		var snapshot model.WorkRequest
		if json.Unmarshal(row.Request, &snapshot) != nil || snapshot.Notes != req.Notes || snapshot.Topic != req.Topic {
			t.Fatal("排期后的剪法与本片主题必须独立固定")
		}
	}
	b.Feishu = true
	if _, err = w.Schedule(1, b); err == nil {
		t.Fatal("未配置飞书")
	}
}