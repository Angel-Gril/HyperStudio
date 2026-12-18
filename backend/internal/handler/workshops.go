package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// WorkshopHandler 提供灵感、复刻与后台生产接口。
type WorkshopHandler struct {
	w *service.Workshops
	s *service.Studio
}

// NewWorkshopHandler 绑定已配置的工作室和生产服务。
func NewWorkshopHandler(w *service.Workshops, s *service.Studio) *WorkshopHandler {
	return &WorkshopHandler{w, s}
}
func workshopResponse(c *gin.Context, v any, err error) {
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}

// Library 读取个人条目。
func (h *WorkshopHandler) Library(c *gin.Context) {
	items, e := h.w.Library(c.Request.Context(), currentUserID(c))
	workshopResponse(c, gin.H{"items": items}, e)
}

// Save 按 URL 区分新增和版本更新。
func (h *WorkshopHandler) Save(c *gin.Context) {
	var id uint64
	if c.Request.Method == http.MethodPut {
		var ok bool
		if id, ok = pathID(c); !ok {
			return
		}
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 264<<10)
	var in model.LibraryInput
	if !BindJSON(c, &in) {
		return
	}
	v, e := h.w.Save(c.Request.Context(), currentUserID(c), id, in)
	workshopResponse(c, v, e)
}

// Delete 只删除私有条目。
func (h *WorkshopHandler) Delete(c *gin.Context) {
	if id, ok := pathID(c); ok {
		workshopResponse(c, nil, h.w.Delete(c.Request.Context(), currentUserID(c), id))
	}
}

// Collect 解析用户提交的分享文本并收集附件。
func (h *WorkshopHandler) Collect(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
	var in struct {
		URL string `json:"url" binding:"required,max=5000"`
	}
	if !BindJSON(c, &in) {
		return
	}
	v, e := h.s.Collect(c.Request.Context(), currentUserID(c), in.URL)
	workshopResponse(c, v, e)
}

// Search 返回外部图库匹配结果。
func (h *WorkshopHandler) Search(c *gin.Context) {
	var in struct {
		Query string `form:"q" binding:"required,max=100"`
	}
	if !BindQuery(c, &in) {
		return
	}
	items, e := h.s.SearchMedia(c.Request.Context(), currentUserID(c), in.Query)
	workshopResponse(c, gin.H{"items": items}, e)
}

// Submit 为每个排期建立独立工作单。
func (h *WorkshopHandler) Submit(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var in model.WorkBatch
	if !BindJSON(c, &in) {
		return
	}
	items, e := h.w.Submit(c.Request.Context(), currentUserID(c), in)
	workshopResponse(c, gin.H{"items": items}, e)
}

// Orders 包含当前可选的集成能力。
func (h *WorkshopHandler) Orders(c *gin.Context) {
	uid := currentUserID(c)
	items, e := h.w.List(c.Request.Context(), uid)
	workshopResponse(c, gin.H{"items": items, "feishu": h.w.FeishuEnabled(uid), "pexels": h.s.PexelsEnabled(uid)}, e)
}

// Control 取消或重新提交生产任务。
func (h *WorkshopHandler) Control(c *gin.Context) {
	if id, ok := pathID(c); ok {
		v, e := h.w.Control(c.Request.Context(), currentUserID(c), id, c.Param("action"))
		workshopResponse(c, v, e)
	}
}

// Archive 通过用户登录态校验后流式下载 ZIP。
func (h *WorkshopHandler) Archive(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	reader, size, err := h.w.Archive(c.Request.Context(), currentUserID(c), id)
	if err != nil {
		response.Fail(c, err)
		return
	}
	defer func() { _ = reader.Close() }()
	// 网页以登录凭据取回二进制，由浏览器端命名下载，避免附件下载器截走异步响应。
	c.DataFromReader(http.StatusOK, size, "application/octet-stream", reader, map[string]string{"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})
}
