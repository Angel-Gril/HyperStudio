package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"

	"gorm.io/datatypes"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
)

// StudioDraftMaxBytes 限制单个草稿的工程正文，视频和图片只保存引用。
const StudioDraftMaxBytes = 2 << 20

type studioDraftRepo interface {
	// Results 返回本人已完成的渲染编号及其素材编号。
	Results(context.Context, uint64, []int64) ([]model.StudioRenderResult, error)
	// List 仅读取本人的摘要。
	List(context.Context, uint64) ([]model.StudioDraft, error)
	// Get 按用户和编号获取草稿详情。
	Get(context.Context, uint64, uint64) (*model.StudioDraft, error)
	// Create 插入带所有者的记录并回填编号和时间。
	Create(context.Context, *model.StudioDraft) error
	// Update 校验所有者和版本，返回本次更新的快照。
	Update(context.Context, uint64, uint64, model.StudioDraftInput) (*model.StudioDraft, error)
	// Delete 只删除本人指定版本的草稿。
	Delete(context.Context, uint64, uint64, uint64) error
}

// StudioDraftService 管理按用户隔离的工作室草稿。
type StudioDraftService struct{ repo studioDraftRepo }

// NewStudioDraftService 绑定草稿存储。
func NewStudioDraftService(repo studioDraftRepo) *StudioDraftService {
	return &StudioDraftService{repo: repo}
}

// draftError 隐藏其它用户的草稿，只对当前用户的并发写入提示冲突。
func draftError(err error) error {
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return errcode.ErrStudioDraftNotFound
	case errors.Is(err, repository.ErrRevisionConflict):
		return errcode.ErrStudioDraftConflict
	default:
		return err
	}
}

// draftView 转换成字符串编号，避免浏览器丢失精度。
func draftView(row *model.StudioDraft, detail bool) model.StudioDraftView {
	v := model.StudioDraftView{ID: strconv.FormatUint(row.ID, 10), Title: row.Title, Revision: row.Revision, UpdatedAt: row.UpdatedAt}
	if detail {
		v.Data = json.RawMessage(row.Data)
	}
	return v
}

// checkDraftInput 保留编辑器的扩展字段，限制标题、对象类型与正文大小。
func checkDraftInput(in *model.StudioDraftInput) error {
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || utf8.RuneCountInString(in.Title) > 120 || strings.ContainsRune(in.Title, 0) {
		return errcode.ErrInvalidParams.WithMsg("草稿标题应为 1 至 120 个字符")
	}
	if len(in.Data) > StudioDraftMaxBytes {
		return errcode.ErrInvalidParams.WithMsg("草稿内容不能超过 2 MiB")
	}
	raw := bytes.TrimSpace(in.Data)
	if len(raw) == 0 || raw[0] != '{' || !json.Valid(raw) || !utf8.Valid(raw) {
		return errcode.ErrInvalidParams.WithMsg("草稿内容必须是 JSON 对象")
	}
	return nil
}

// List 返回当前用户的草稿摘要，空列表也返回数组。
func (s *StudioDraftService) List(ctx context.Context, userID uint64) ([]model.StudioDraftView, error) {
	// 1. 仅读取列表需要的字段，避免对所有工程加载大对象。
	rows, err := s.repo.List(ctx, userID)
	if err != nil {
		return nil, draftError(err)
	}
	// 2. 返回摘要时始终排除正文。
	items := make([]model.StudioDraftView, len(rows))
	for i := range rows {
		items[i] = draftView(&rows[i], false)
	}
	return items, nil
}

// Get 返回本人的草稿和编辑器数据。
func (s *StudioDraftService) Get(ctx context.Context, userID, id uint64) (*model.StudioDraftView, error) {
	// 1. PostgreSQL bigint 是有符号整数，超范围编号不可存在。
	if id > math.MaxInt64 {
		return nil, errcode.ErrStudioDraftNotFound
	}
	row, err := s.repo.Get(ctx, userID, id)
	if err != nil {
		return nil, draftError(err)
	}
	// 2. 返回可用于后续保存的版本快照。
	return s.detail(ctx, row)
}

// Create 固定使用当前用户和初始版本 1，不采用请求中的所有者或版本。
func (s *StudioDraftService) Create(ctx context.Context, userID uint64, in model.StudioDraftInput) (*model.StudioDraftView, error) {
	// 1. 先验证工程，避免非法数据入库。
	if err := checkDraftInput(&in); err != nil {
		return nil, err
	}
	// 2. 绑定当前用户，返回插入后的完整工程。
	row := model.StudioDraft{UserID: userID, Revision: 1, Title: in.Title, Data: datatypes.JSON(in.Data)}
	if err := s.repo.Create(ctx, &row); err != nil {
		return nil, draftError(err)
	}
	return s.savedView(ctx, &row), nil
}

// Update 只覆盖本人上次读到的版本，避免跨标签页覆盖。
func (s *StudioDraftService) Update(ctx context.Context, userID, id uint64, in model.StudioDraftInput) (*model.StudioDraftView, error) {
	// 1. 请求必须带有效版本和完整工程。
	if id > math.MaxInt64 || in.Revision == 0 || in.Revision > math.MaxInt64 {
		return nil, errcode.ErrInvalidParams
	}
	if err := checkDraftInput(&in); err != nil {
		return nil, err
	}
	// 2. 由仓储进行原子版本检查，避免先查再写带来的竞态。
	row, err := s.repo.Update(ctx, userID, id, in)
	if err != nil {
		return nil, draftError(err)
	}
	return s.savedView(ctx, row), nil
}

// Delete 删除时同样要求版本一致，保护别处刚刚保存的更改。
func (s *StudioDraftService) Delete(ctx context.Context, userID, id, revision uint64) error {
	// 1. 缺少版本时禁止无条件删除。
	if id > math.MaxInt64 || revision == 0 || revision > math.MaxInt64 {
		return errcode.ErrInvalidParams
	}
	// 2. 按当前用户和版本删除。
	return draftError(s.repo.Delete(ctx, userID, id, revision))
}

// savedView 写入已提交，成片查询临时失败时仍需把新版本号返回给客户端，重新打开即可恢复。
func (s *StudioDraftService) savedView(ctx context.Context, row *model.StudioDraft) *model.StudioDraftView {
	v, err := s.detail(ctx, row)
	if err == nil {
		return v
	}
	snapshot := draftView(row, true)
	return &snapshot
}

// detail 按任务和画布恢复后台渲染结果，避免关闭网页、队列清理或旧标签页保存导致成片丢失。
// 只投影到响应，不回写 JSON 和 revision；未识别的编辑器扩展数据仍原样保留。
func (s *StudioDraftService) detail(ctx context.Context, row *model.StudioDraft) (*model.StudioDraftView, error) {
	v := draftView(row, true)
	var project map[string]json.RawMessage
	var renders []map[string]json.RawMessage
	if json.Unmarshal(v.Data, &project) != nil || json.Unmarshal(project["renders"], &renders) != nil {
		return &v, nil
	}
	ids, index := draftRenderJobs(renders)
	autoID := draftAutoJob(project["job"])
	if autoID != 0 {
		ids = append(ids, autoID)
	}
	if len(ids) == 0 {
		return &v, nil
	}
	results, err := s.repo.Results(ctx, row.UserID, ids)
	if err != nil {
		return nil, draftError(err)
	}
	if len(results) == 0 {
		return &v, nil
	}
	for _, result := range results {
		if result.JobID == autoID && autoID > 0 {
			project["completedProduction"], _ = json.Marshal(map[string]string{"canvas": idcodec.Encode(result.CanvasID), "job": strconv.FormatInt(result.JobID, 10), "resultId": strconv.FormatUint(result.AssetID, 10)})
		}
		for _, render := range index[result.JobID] {
			var canvas string
			if json.Unmarshal(render["canvas"], &canvas) != nil || canvas != idcodec.Encode(result.CanvasID) {
				continue
			}
			render["resultId"] = json.RawMessage(strconv.Quote(strconv.FormatUint(result.AssetID, 10)))
			delete(render, "error")
		}
	}
	project["renders"], err = json.Marshal(renders)
	if err != nil {
		return nil, err
	}
	v.Data, err = json.Marshal(project)
	return &v, err
}

// draftAutoJob 在 River 清理任务前后都能定位自动制作的成片。
func draftAutoJob(raw json.RawMessage) int64 {
	var job struct {
		Action string `json:"action"`
		ID     string `json:"id"`
	}
	if json.Unmarshal(raw, &job) != nil || job.Action != "produce" {
		return 0
	}
	id, err := strconv.ParseInt(job.ID, 10, 64)
	if err != nil || id < 1 {
		return 0
	}
	return id
}

// draftRenderJobs 仅对合法的十进制任务编号查库，同任务的多处引用一并恢复。
func draftRenderJobs(renders []map[string]json.RawMessage) ([]int64, map[int64][]map[string]json.RawMessage) {
	ids := make([]int64, 0, len(renders))
	index := make(map[int64][]map[string]json.RawMessage)
	for _, render := range renders {
		var job string
		if json.Unmarshal(render["job"], &job) != nil {
			continue
		}
		id, err := strconv.ParseInt(job, 10, 64)
		if err != nil || id <= 0 || strconv.FormatInt(id, 10) != job {
			continue
		}
		if len(index[id]) == 0 {
			ids = append(ids, id)
		}
		index[id] = append(index[id], render)
	}
	return ids, index
}
