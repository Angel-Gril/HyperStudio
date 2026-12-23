package handler_test

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/service"
)

type studioQueue struct{}

func (studioQueue) SubmitStudio(context.Context, uint64, model.StudioRequest) (string, error) {
	return "7", nil
}
func (studioQueue) StudioStatus(_ context.Context, uid uint64, id string) (*model.StudioStatus, error) {
	if uid != 1 || id != "7" {
		return nil, errcode.ErrAssetNotFound
	}
	return &model.StudioStatus{Status: "pending"}, nil
}
func TestStudioHTTP(t *testing.T) {
	svc := service.NewStudio(service.StudioConfig{URL: "http://127.0.0.1:1", Token: "demo", Users: "1"}, nil, nil, nil)
	h := handler.NewStudioHandler(svc, studioQueue{})
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(1)) })
	r.GET("/caps", h.Capabilities)
	r.GET("/shots", h.Shots)
	r.GET("/shots/search", h.SearchShots)
	r.POST("/jobs", h.Submit)
	r.GET("/jobs/:id", h.Status)
	for _, tc := range []struct {
		path, body string
		code       int
		want       string
	}{
		{"/caps", "", 200, "astra"},
		{"/shots?asset_ids=3,4", "", 200, `"items":{}`},
		{"/shots?asset_ids=abc", "", 400, "10001"},
		{"/shots/search?q=雪山&limit=10", "", 200, `"items":[]`},
		{"/shots/search?limit=999", "", 400, "10001"},
		{"/shots/search?q=飞鱼&asset_ids=1,2,2", "", 200, `"items":[]`},
		{"/shots/search?q=飞鱼&asset_ids=a", "", 400, "10001"},
		{"/shots/search?q=飞鱼&asset_ids=", "", 400, "10001"},
		{"/shots/search?q=飞鱼&asset_ids=,,,", "", 400, "10001"},
		{"/jobs", `{}`, 400, "10001"},
		{"/jobs", `{"action":"popost","reference_id":2}`, 202, `"job_id":"7"`},
		{"/jobs", `{"action":"index_shots","reference_id":2}`, 202, `"job_id":"7"`},
		{"/jobs", `{"action":"inspect_reference","reference_id":2}`, 202, `"job_id":"7"`},
		{"/jobs", `{"action":"inspect_reference","asset_ids":[2]}`, 400, "10001"},
		{"/jobs", `{"action":"synthesize","asset_ids":[2]}`, 400, "10001"},
		{"/jobs", `{"action":"plan","mode":"topic","topic":"test","ratio":"9:16","duration_ms":3000}`, 503, "未配置"},
		{"/jobs/7", "", 200, "pending"},
		{"/jobs/9", "", 404, "40007"},
	} {
		method := "GET"
		if tc.body != "" {
			method = "POST"
		}
		req := httptest.NewRequest(method, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != tc.code || !strings.Contains(w.Body.String(), tc.want) {
			t.Errorf("%s: %d %s", tc.path, w.Code, w.Body)
		}
	}
}