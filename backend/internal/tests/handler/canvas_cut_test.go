package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/service"
)

type cutHandlerService struct{}

func (cutHandlerService) Submit(_ context.Context, _ service.CanvasCutQueue, user, id uint64, req model.CanvasCutExportReq) (string, error) {
	if user != 1 || id != 3 || req.NodeID != "cut" {
		return "", errcode.ErrCanvasNotFound
	}
	return "21", nil
}
func (cutHandlerService) SubmitCutExport(context.Context, uint64, uint64, string, string, json.RawMessage) (string, error) {
	return "", nil
}
func (cutHandlerService) CutExportStatus(_ context.Context, user, id uint64, job string) (*model.CanvasCutExportStatus, error) {
	if user != 1 || id != 3 || job != "21" {
		return nil, errcode.ErrCanvasNotFound
	}
	return &model.CanvasCutExportStatus{Status: "succeeded", AssetID: "99"}, nil
}

func TestCanvasCutHandler(t *testing.T) {
	h := handler.NewCanvasCutHandler(cutHandlerService{}, cutHandlerService{})
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(1)) })
	r.POST("/canvas/:id/cut/exports", h.Export)
	r.GET("/canvas/:id/cut/exports/:jobId", h.Status)
	path := "/canvas/" + idcodec.Encode(3) + "/cut/exports"
	cases := []struct {
		method, path, body string
		status             int
		result             string
	}{
		{http.MethodPost, path, `{"node_id":"cut","tracks":[]}`, http.StatusAccepted, `"job_id":"21"`},
		{http.MethodPost, path, `{"node_id":"cut","tracks":[],"ratio":"9:16"}`, http.StatusAccepted, `"job_id":"21"`},
		{http.MethodPost, path, `{"node_id":"cut","tracks":[],"ratio":"1:1"}`, http.StatusAccepted, `"job_id":"21"`},
		{http.MethodPost, path, `{"node_id":"cut","tracks":[],"ratio":"1:99999"}`, http.StatusBadRequest, `"code":10001`},
		{http.MethodPost, path, `{}`, http.StatusBadRequest, `"code":10001`},
		{http.MethodPost, path, `{"node_id":"other","tracks":[]}`, http.StatusNotFound, ""},
		{http.MethodGet, path + "/21", "", http.StatusOK, `"asset_id":"99"`},
		{http.MethodGet, path + "/22", "", http.StatusNotFound, ""},
	}
	for _, c := range cases {
		req := httptest.NewRequest(c.method, c.path, strings.NewReader(c.body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != c.status || !strings.Contains(w.Body.String(), c.result) {
			t.Errorf("%s %s: %d %s", c.method, c.path, w.Code, w.Body)
		}
	}
}
