package handler

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

type studioQueue interface {
	SubmitStudio(context.Context, uint64, model.StudioRequest) (string, error)
	StudioStatus(context.Context, uint64, string) (*model.StudioStatus, error)
}

// StudioHandler 提交和查询剪辑工作室任务。
type StudioHandler struct {
	service *service.Studio
	queue   studioQueue
}

// NewStudioHandler 绑定剪辑服务与后台队列。
func NewStudioHandler(s *service.Studio, q studioQueue) *StudioHandler { return &StudioHandler{s, q} }

// Capabilities 只返回当前用户可用的引擎。
func (h *StudioHandler) Capabilities(c *gin.Context) {
	response.OK(c, h.service.Capabilities(c.Request.Context(), currentUserID(c)))
}

// Submit 输入只包含素材编号和编辑意图。
func (h *StudioHandler) Submit(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 300<<10)
	var r model.StudioRequest
	if !BindJSON(c, &r) {
		return
	}
	uid := currentUserID(c)
	if _, err := h.service.Check(uid, r); err != nil {
		response.Fail(c, err)
		return
	}
	id, err := h.queue.SubmitStudio(c.Request.Context(), uid, r)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.Accepted(c, gin.H{"job_id": id})
}

// Status 查询本人的任务进度和输出。
func (h *StudioHandler) Status(c *gin.Context) {
	status, err := h.queue.StudioStatus(c.Request.Context(), currentUserID(c), c.Param("id"))
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, status)
}

// studioAssetIDs 区分未指定范围与显式空选区。
func studioAssetIDs(c *gin.Context) ([]uint64, error) {
	raw, present := c.GetQuery("asset_ids")
	if !present {
		return nil, nil
	}
	var ids []uint64
	if raw != "" {
		seen := map[uint64]bool{}
		for _, part := range strings.Split(raw, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			id, err := strconv.ParseUint(part, 10, 64)
			if err != nil || id == 0 {
				return nil, errcode.ErrInvalidParams.WithMsg("素材编号格式有误")
			}
			if !seen[id] {
				seen[id] = true
				ids = append(ids, id)
			}
		}
	}
	if len(ids) == 0 {
		return []uint64{}, nil
	}
	return ids, nil
}

// Shots 查询本人指定素材集合已生成的镜头语义索引。
func (h *StudioHandler) Shots(c *gin.Context) {
	ids, err := studioAssetIDs(c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	items, err := h.service.ListShots(c.Request.Context(), currentUserID(c), ids)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}

// SearchShots 按关键词在本人指定素材或全库已索引的镜头中检索匹配片段。
func (h *StudioHandler) SearchShots(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	limit := 0
	if raw := strings.TrimSpace(c.Query("limit")); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 60 {
			response.Fail(c, errcode.ErrInvalidParams.WithMsg("limit 需为 1 至 60 的整数"))
			return
		}
		limit = n
	}
	ids, err := studioAssetIDs(c)
	if err != nil || ids != nil && len(ids) == 0 {
		response.Fail(c, errcode.ErrInvalidParams.WithMsg("请指定有效的素材编号"))
		return
	}
	items, err := h.service.SearchShotSelection(c.Request.Context(), currentUserID(c), q, limit, ids)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}