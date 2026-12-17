package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// StudioDraftHandler 提供当前用户的工作室草稿接口。
type StudioDraftHandler struct{ svc *service.StudioDraftService }

// NewStudioDraftHandler 创建草稿接口。
func NewStudioDraftHandler(svc *service.StudioDraftService) *StudioDraftHandler {
	return &StudioDraftHandler{svc: svc}
}

// List 返回草稿摘要。
func (h *StudioDraftHandler) List(c *gin.Context) {
	items, err := h.svc.List(c.Request.Context(), currentUserID(c))
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}

// Get 返回指定草稿的完整编辑数据。
func (h *StudioDraftHandler) Get(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	v, err := h.svc.Get(c.Request.Context(), currentUserID(c), id)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}

// bindStudioDraft 在读取正文前限制请求大小，额外预留标题、版本和外层 JSON 的空间。
func bindStudioDraft(c *gin.Context, req *model.StudioDraftInput) bool {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, service.StudioDraftMaxBytes+(8<<10))
	return BindJSON(c, req)
}

// Create 新建草稿并返回首版快照。
func (h *StudioDraftHandler) Create(c *gin.Context) {
	var req model.StudioDraftInput
	if !bindStudioDraft(c, &req) {
		return
	}
	v, err := h.svc.Create(c.Request.Context(), currentUserID(c), req)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}

// Update 按指定版本保存草稿。
func (h *StudioDraftHandler) Update(c *gin.Context) {
	id, ok := pathID(c)
	var req model.StudioDraftInput
	if !ok || !bindStudioDraft(c, &req) {
		return
	}
	v, err := h.svc.Update(c.Request.Context(), currentUserID(c), id, req)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}

// Delete 只删除匹配的草稿版本。
func (h *StudioDraftHandler) Delete(c *gin.Context) {
	id, ok := pathID(c)
	var query struct {
		Revision uint64 `form:"revision" binding:"required" label:"版本号"`
	}
	if !ok || !BindQuery(c, &query) {
		return
	}
	if err := h.svc.Delete(c.Request.Context(), currentUserID(c), id, query.Revision); err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, nil)
}
