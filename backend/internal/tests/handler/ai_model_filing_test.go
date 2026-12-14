package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	. "video-canvas/internal/handler"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/middleware"
	"video-canvas/internal/provider"
)

type listOnlyRegistry struct {
	provider.Registry
	models []provider.ModelInfo
}

func (r listOnlyRegistry) ListModels(context.Context, string) ([]provider.ModelInfo, error) {
	return r.models, nil
}

type fakeModelFilingSupport struct {
	supported map[string]bool
	asked     []string
	user      uint64
}

func (f *fakeModelFilingSupport) FilingSupportedModels(_ context.Context, userID uint64, keys []string) map[string]bool {
	f.user = userID
	f.asked = keys
	return f.supported
}

func listModelsWith(t *testing.T, h *AIModelHandler) []map[string]any {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(7)); c.Next() })
	r.GET("/api/v1/models", h.List)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/models", nil))
	var resp struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || w.Code != http.StatusOK {
		t.Fatalf("status=%d err=%v body=%s", w.Code, err, w.Body.String())
	}
	return resp.Data
}

func TestAIModelHandlerListMarksFilingSupport(t *testing.T) {
	reg := listOnlyRegistry{models: []provider.ModelInfo{
		{Key: "seedance", Kind: "video", Label: "Seedance", Tags: []string{}},
		{Key: "kling", Kind: "video", Label: "可灵", Tags: []string{}},
		{Key: "draw", Kind: "image", Label: "画图", Tags: []string{}},
	}}
	support := &fakeModelFilingSupport{supported: map[string]bool{"seedance": true}}
	list := listModelsWith(t, NewAIModelHandler(reg).WithFilingSupport(support))

	if len(list) != 3 {
		t.Fatalf("模型数 = %d", len(list))
	}
	if list[0]["supports_filing"] != true {
		t.Fatalf("支持备案的视频模型应带 supports_filing=true：%v", list[0])
	}
	for _, m := range list[1:] {
		if _, ok := m["supports_filing"]; ok {
			t.Fatalf("不支持的模型不应带 supports_filing：%v", m)
		}
	}
	if strings.Join(support.asked, ",") != "seedance,kling" || support.user != 7 {
		t.Fatalf("只应按当前用户询问视频模型：asked=%v user=%d", support.asked, support.user)
	}
}

func TestAIModelHandlerListWithoutFilingSupportKeepsPublicFields(t *testing.T) {
	reg := listOnlyRegistry{models: []provider.ModelInfo{{Key: "seedance", Kind: "video", Tags: []string{}}}}
	list := listModelsWith(t, NewAIModelHandler(reg))
	if _, ok := list[0]["supports_filing"]; ok || len(list[0]) != 8 {
		t.Fatalf("没接备案服务时不应多出字段：%v", list[0])
	}
}
