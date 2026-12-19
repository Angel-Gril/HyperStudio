package service

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/datatypes"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

type workshopRepo interface {
	// Entries 查询私人内容库。
	Entries(context.Context, uint64) ([]model.LibraryEntry, error)
	// SaveEntry 按修订号保存。
	SaveEntry(context.Context, *model.LibraryEntry) error
	// RemoveEntry 删除当前用户条目。
	RemoveEntry(context.Context, uint64, uint64) error
	// SubmitOrders 将快照与队列一起提交。
	SubmitOrders(context.Context, []model.WorkOrder) error
	// Orders 返回用户任务。
	Orders(context.Context, uint64) ([]model.WorkOrder, error)
	// Order 仅按所有者读取。
	Order(context.Context, uint64, uint64) (*model.WorkOrder, error)
	// CancelOrders 只取消尚未开工的任务。
	CancelOrders(context.Context, uint64, uint64, string) error
	// ClaimOrder 竞争单任务执行权。
	ClaimOrder(context.Context, uint64, uint64) (*model.WorkOrder, error)
	// CompleteOrder 持久化输出与错误。
	CompleteOrder(context.Context, *model.WorkOrder) error
	// SetSync 独立标记同步结果。
	SetSync(context.Context, uint64, uint64, string) error
	// ExpireOrders 对账意外中断的任务。
	ExpireOrders(context.Context, uint64, time.Time) error
}
type workStores interface {
	// Default 返回写入工程的存储。
	Default(context.Context) (*storage.Handle, error)
	// Get 读取当时的存储。
	Get(context.Context, uint64) (*storage.Handle, error)
}

// Workshops 共享素材、剪辑引擎、生产队列和存储。
type Workshops struct {
	studio *Studio
	repo   workshopRepo
	stores workStores
	fs     FeishuConfig
}

// NewWorkshops 在启动队列之前完成服务组装。
func NewWorkshops(s *Studio, r workshopRepo, stores workStores, fs FeishuConfig) *Workshops {
	w := &Workshops{s, r, stores, fs}
	s.workshops = w
	return w
}

// workError 将仓储错误映射为不泄露归属信息的站内消息。
func workError(err error) error {
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return errcode.ErrStudioNotFound
	case errors.Is(err, repository.ErrRevisionConflict):
		return errcode.ErrStudioDraftConflict.WithMsg("条目已变更，请刷新后重试")
	default:
		return err
	}
}

// entryView 隐藏用户编号和内部审计字段。
func entryView(e model.LibraryEntry) model.LibraryView {
	return model.LibraryView{ID: e.ID, UpdatedAt: e.UpdatedAt, LibraryInput: model.LibraryInput{Kind: e.Kind, Title: e.Title, Revision: e.Revision, Data: json.RawMessage(e.Data)}}
}

// Library 返回当前用户的灵感及复刻模板。
func (w *Workshops) Library(ctx context.Context, uid uint64) ([]model.LibraryView, error) {
	rows, err := w.repo.Entries(ctx, uid)
	views := make([]model.LibraryView, 0, len(rows))
	for _, row := range rows {
		views = append(views, entryView(row))
	}
	return views, workError(err)
}

// Save 仅存储可编辑对象，后续执行时重新校验每个素材的归属。
func (w *Workshops) Save(ctx context.Context, uid, id uint64, in model.LibraryInput) (model.LibraryView, error) {
	// 1. 限制内容体积并拒绝错误的并发版本。
	title := strings.TrimSpace(in.Title)
	validKind := in.Kind == "inspiration" || in.Kind == "template" || in.Kind == "playbook"
	if title == "" || utf8.RuneCountInString(title) > 120 || !validKind || len(in.Data) > 256<<10 || len(in.Data) == 0 || in.Data[0] != '{' || !json.Valid(in.Data) || (id == 0) != (in.Revision == 0) {
		return model.LibraryView{}, errcode.ErrInvalidParams
	}
	// 2. 用户编号来自登录态，客户端无法指定他人空间。
	e := model.LibraryEntry{BaseModel: model.BaseModel{ID: id}, UserID: uid, Title: title, Kind: in.Kind, Revision: max(1, in.Revision), Data: datatypes.JSON(in.Data)}
	err := w.repo.SaveEntry(ctx, &e)
	return entryView(e), workError(err)
}

// Delete 删除条目，保留可能还被其他工程引用的素材。
func (w *Workshops) Delete(ctx context.Context, uid, id uint64) error {
	return workError(w.repo.RemoveEntry(ctx, uid, id))
}

// studioInput 只向已存在的剪辑工作室传递白名单字段。
func studioInput(r model.WorkRequest) model.StudioRequest {
	return model.StudioRequest{Action: r.Action, Mode: r.Mode, Name: r.Name, Topic: r.Topic, Notes: r.Notes, Voice: r.Voice, Ratio: r.Ratio, DurationMS: r.DurationMS, ReferenceID: r.ReferenceID, AssetIDs: r.AssetIDs}
}

// cost 在排队前逐项核对用途和权限，估算分镜规划和配音次数。
func (w *Workshops) cost(uid uint64, r model.WorkRequest) (int, error) {
	if strings.TrimSpace(r.Name) == "" || utf8.RuneCountInString(r.Name) > 120 {
		return 0, errcode.ErrInvalidParams
	}
	switch r.Action {
	case "remix", "carousel":
		if w.studio.cfg.URL == "" || w.studio.cfg.Token == "" {
			return 0, errcode.ErrStudioUnavailable
		}
		return 0, validateRemix(r)
	case "plan", "produce":
		_, err := w.studio.Check(uid, studioInput(r))
		if r.Action == "produce" && r.Voice != "" {
			return 2, err
		}
		return 1, err
	default:
		return 0, errcode.ErrInvalidParams
	}
}

// Schedule 将每次执行固定为独立快照，避免修改模板影响已确认的预算。
func (w *Workshops) Schedule(uid uint64, b model.WorkBatch) ([]model.WorkOrder, error) {
	// 1. 校验用户授权、排期、回写配置和整批上限。
	if !w.studio.allowed(uid) {
		return nil, errcode.ErrForbidden
	}
	if b.Feishu && !w.fs.enabled() {
		return nil, errcode.ErrStudioUnavailable.WithMsg("请先配置飞书多维表格")
	}
	now := time.Now().UTC()
	if b.Runs == 0 && !b.Daily {
		b.Runs = 1
	}
	if b.Runs < 1 || b.Runs > 31 || b.Daily != (b.Runs > 1) || len(b.Items) < 1 || len(b.Items) > 32 || b.Runs*len(b.Items) > 500 || b.Budget < 0 || b.Budget > 200 {
		return nil, errcode.ErrInvalidParams
	}
	if b.At.IsZero() && !b.Daily {
		b.At = now
	}
	if b.At.Before(now.Add(-time.Minute)) || b.At.After(now.AddDate(1, 0, 0)) {
		return nil, errcode.ErrInvalidParams.WithMsg("请选择未来一年内的执行时间")
	}
	// 2. 全部任务核算通过才允许写入队列。
	batch := rand.Text()
	rows := make([]model.WorkOrder, 0, len(b.Items)*b.Runs)
	for _, r := range b.Items {
		cost, err := w.cost(uid, r)
		if err != nil {
			return nil, err
		}
		b.Budget -= cost * b.Runs
		if b.Budget < 0 {
			return nil, errcode.ErrInvalidParams.WithMsg("整批模型调用次数超过预算")
		}
		data, err := json.Marshal(r)
		if err != nil {
			return nil, err
		}
		for i := range b.Runs {
			rows = append(rows, model.WorkOrder{UserID: uid, Batch: batch, At: b.At.Add(time.Duration(i) * 24 * time.Hour), Status: "pending", Request: data, Feishu: b.Feishu})
		}
	}
	return rows, nil
}

// taskViews 仅返回本人可见的工程入口，归档密钥不进入客户端。
func taskViews(rows []model.WorkOrder) []model.WorkView {
	out := make([]model.WorkView, 0, len(rows))
	for _, r := range rows {
		out = append(out, model.WorkView{ID: r.ID, Batch: r.Batch, CreatedAt: r.CreatedAt, At: r.At, Status: r.Status, Request: json.RawMessage(r.Request), Result: json.RawMessage(r.Result), Message: r.Message, Feishu: r.Feishu, Sync: r.Sync})
	}
	return out
}

// Submit 整批写入，任一任务排队失败则整批回滚。
func (w *Workshops) Submit(ctx context.Context, uid uint64, b model.WorkBatch) ([]model.WorkView, error) {
	rows, err := w.Schedule(uid, b)
	if err != nil {
		return nil, err
	}
	if err = w.repo.SubmitOrders(ctx, rows); err != nil {
		return nil, workError(err)
	}
	return taskViews(rows), nil
}

// List 对账超时任务并返回最近结果，已关闭标签页也能恢复。
func (w *Workshops) List(ctx context.Context, uid uint64) ([]model.WorkView, error) {
	if err := w.repo.ExpireOrders(ctx, uid, time.Now().Add(-time.Hour)); err != nil {
		return nil, err
	}
	rows, err := w.repo.Orders(ctx, uid)
	return taskViews(rows), workError(err)
}

// FeishuEnabled 仅在账号与部署配置均允许时提供飞书选项。
func (w *Workshops) FeishuEnabled(uid uint64) bool { return w.studio.allowed(uid) && w.fs.enabled() }

// Control 取消待执行任务，失败重试创建独立收据，保留原始错误记录。
func (w *Workshops) Control(ctx context.Context, uid, id uint64, action string) (*model.WorkView, error) {
	row, err := w.repo.Order(ctx, uid, id)
	if err != nil {
		return nil, workError(err)
	}
	switch action {
	case "cancel", "stop":
		batch := ""
		if action == "stop" {
			batch = row.Batch
		}
		if err = w.repo.CancelOrders(ctx, uid, id, batch); err != nil {
			return nil, workError(err)
		}
		return nil, nil
	case "retry":
		var r model.WorkRequest
		if row.Status != "failed" || json.Unmarshal(row.Request, &r) != nil {
			return nil, errcode.ErrInvalidParams
		}
		items, e := w.Submit(ctx, uid, model.WorkBatch{Items: []model.WorkRequest{r}, Budget: 2, Feishu: row.Feishu})
		if e != nil {
			return nil, e
		}
		return &items[0], nil
	default:
		return nil, errcode.ErrInvalidParams
	}
}

// Archive 按任务所有者校验后打开原工程，不把对象地址直接暴露给浏览器。
func (w *Workshops) Archive(ctx context.Context, uid, id uint64) (io.ReadCloser, int64, error) {
	row, err := w.repo.Order(ctx, uid, id)
	if err != nil {
		return nil, 0, workError(err)
	}
	if row.ArchiveKey == "" || row.Status != "succeeded" {
		return nil, 0, errcode.ErrStudioNotFound
	}
	h, err := w.stores.Get(ctx, row.StorageID)
	if err != nil {
		return nil, 0, errcode.ErrStudioNotFound
	}
	f, err := h.Storage.Open(ctx, row.ArchiveKey)
	if err != nil {
		return nil, 0, errcode.ErrStudioNotFound
	}
	return f, row.ArchiveSize, nil
}
