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
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

type handlerDraftRepo struct{}

func (handlerDraftRepo) Results(context.Context, uint64, []int64) ([]model.StudioRenderResult, error) {
	return nil, nil
}

func (handlerDraftRepo) Create(_ context.Context, draft *model.StudioDraft) error {
	draft.ID = 42
	return nil
}

func (handlerDraftRepo) List(context.Context, uint64) ([]model.StudioDraft, error) {
	return nil, nil
}

func (handlerDraftRepo) Get(_ context.Context, userID, id uint64) (*model.StudioDraft, error) {
	if userID != 1 || id != 42 {
		return nil, repository.ErrNotFound
	}
	return &model.StudioDraft{BaseModel: model.BaseModel{ID: id}, Data: []byte(`{"a":1}`)}, nil
}

func (r handlerDraftRepo) Update(ctx context.Context, userID, id uint64, in model.StudioDraftInput) (*model.StudioDraft, error) {
	if in.Revision != 1 {
		return nil, repository.ErrRevisionConflict
	}
	return r.Get(ctx, userID, id)
}

func (handlerDraftRepo) Delete(_ context.Context, userID, id, rev uint64) error {
	if userID != 1 || id != 42 {
		return repository.ErrNotFound
	}
	if rev != 1 {
		return repository.ErrRevisionConflict
	}
	return nil
}

func TestStudioDraftHandler(t *testing.T) {
	h := handler.NewStudioDraftHandler(service.NewStudioDraftService(handlerDraftRepo{}))
	r := gin.New()
	r.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(1)) })
	r.GET("/drafts", h.List)
	r.GET("/drafts/:id", h.Get)
	r.POST("/drafts", h.Create)
	r.PUT("/drafts/:id", h.Update)
	r.DELETE("/drafts/:id", h.Delete)
	for _, tc := range []struct {
		method, path, body string
		status             int
		contains           string
	}{
		{"GET", "", "", 200, `"items":[]`},
		{"GET", "/42", "", 200, `"data":{"a":1}`},
		{"GET", "/43", "", 404, `"code":69003`},
		{"GET", "/a", "", 400, `"code":10001`},
		{"POST", "", `{"title":"短片","data":{}}`, 200, `"id":"42"`},
		{"POST", "", `{"title":"短片","data":[]}`, 400, `"code":10001`},
		{"POST", "", `{"title":"短片"}`, 400, `"code":10001`},
		{"PUT", "/42", `{"title":"改名","data":{},"revision":1}`, 200, `"id":"42"`},
		{"PUT", "/42", `{"title":"改名","data":{},"revision":2}`, 409, `"code":69004`},
		{"PUT", "/42", `{"title":"改名","data":{}}`, 400, `"code":10001`},
		{"DELETE", "/42", "", 400, `"code":10001`},
		{"DELETE", "/42?revision=2", "", 409, `"code":69004`},
		{"DELETE", "/42?revision=1", "", 200, `"code":0`},
	} {
		req := httptest.NewRequest(tc.method, "/drafts"+tc.path, strings.NewReader(tc.body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != tc.status || !strings.Contains(rec.Body.String(), tc.contains) {
			t.Errorf("%s %s: %d %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}
