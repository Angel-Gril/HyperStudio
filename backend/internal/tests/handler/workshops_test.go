package handler_test

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"context"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

type workshopMock struct{ *repository.WorkshopRepository }

func (workshopMock) Entries(context.Context, uint64) ([]model.LibraryEntry, error) {
	return []model.LibraryEntry{}, nil
}
func (workshopMock) Order(context.Context, uint64, uint64) (*model.WorkOrder, error) {
	return nil, repository.ErrNotFound
}
func (workshopMock) SaveEntry(_ context.Context, e *model.LibraryEntry) error { e.ID = 8; return nil }
func (workshopMock) RemoveEntry(context.Context, uint64, uint64) error        { return repository.ErrNotFound }
func (workshopMock) SubmitOrders(_ context.Context, rows []model.WorkOrder) error {
	rows[0].ID = 9
	return nil
}
func (workshopMock) Orders(context.Context, uint64) ([]model.WorkOrder, error) {
	return []model.WorkOrder{}, nil
}
func (workshopMock) ExpireOrders(context.Context, uint64, time.Time) error { return nil }

func TestWorkshopHTTP(t *testing.T) {
	s := service.NewStudio(service.StudioConfig{URL: "http://engine", Token: "test", Users: "1"}, nil, nil, nil)
	h := handler.NewWorkshopHandler(service.NewWorkshops(s, workshopMock{}, nil, service.FeishuConfig{}), s)
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(1)) })
	router.POST("/library", h.Save)
	router.GET("/library", h.Library)
	router.PUT("/library/:id", h.Save)
	router.DELETE("/library/:id", h.Delete)
	router.GET("/tasks", h.Orders)
	router.POST("/tasks", h.Submit)
	router.POST("/tasks/:id/:action", h.Control)
	router.GET("/tasks/:id/archive", h.Archive)
	router.POST("/collect", h.Collect)
	router.GET("/media", h.Search)
	for _, tc := range []struct {
		method, path, body string
		status             int
		want               string
	}{
		{"GET", "/library", "", 200, "items"},
		{"POST", "/library", `{"kind":"template","title":"标题","data":{}}`, 200, `"id":"8"`},
		{"PUT", "/library/8", `{"kind":"template","title":"标题","data":{}}`, 400, "10001"},
		{"DELETE", "/library/8", "", 404, "69002"},
		{"POST", "/collect", `{"url":"无地址"}`, 400, "10001"},
		{"GET", "/media?q=test", "", 503, "69001"},
		{"GET", "/tasks", "", 200, "feishu"},
		{"POST", "/tasks", `{"items":[]}`, 400, "10001"},
		{"POST", "/tasks", `{"items":[{"name":"春","action":"carousel","ratio":"3:4","pages":[{"title":"初春"}]}]}`, 200, `"id":"9"`},
		{"GET", "/tasks/9/archive", "", 404, "69002"},
		{"POST", "/tasks/9/cancel", "", 404, "69002"},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.want) {
			t.Errorf("%s %s: %d %s", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
}
