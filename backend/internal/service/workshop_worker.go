package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"gorm.io/datatypes"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/outbound"
	"video-canvas/internal/repository"
)

// FeishuConfig 仅在用户勾选回写时访问飞书官方 API。
type FeishuConfig struct {
	AppID, AppSecret, Base, Table string
	Transport                     http.RoundTripper
}

func (f FeishuConfig) enabled() bool {
	return f.AppID != "" && f.AppSecret != "" && f.Base != "" && f.Table != ""
}

// RunWork 用生产收据取得唯一执行权，跳过取消项和已领走的任务。
func (s *Studio) RunWork(ctx context.Context, uid, id uint64, job int64) error {
	// 1. 先领取再执行，重投时不能重复发起付费请求。
	w := s.workshops
	if w == nil {
		return errcode.ErrStudioUnavailable
	}
	row, err := w.repo.ClaimOrder(ctx, uid, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	// 2. 耗时工作在数据库事务外执行，结果写入不依赖浏览器在线。
	var r model.WorkRequest
	result, err := w.execute(ctx, row, job, &r)
	row.Status = "succeeded"
	if err != nil {
		row.Status = "failed"
		row.Message = "处理失败，请检查引擎和素材后再重试"
		var biz *errcode.Error
		if errors.As(err, &biz) {
			row.Message = biz.Msg
		}
	}
	if len(result) > 0 {
		row.Result = datatypes.JSON(result)
	}
	if row.Feishu {
		row.Sync = "等待回写"
	}
	save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
	defer cancel()
	if err = w.repo.CompleteOrder(save, row); err != nil {
		return err
	}
	// 3. 先保存产物再外发摘要，回写失败不触发二次生产。
	if !row.Feishu {
		return nil
	}
	state := "回写失败"
	if s.allowed(uid) && w.fs.enabled() && w.fs.send(save, row, r) {
		state = "已回写"
	}
	return w.repo.SetSync(save, uid, id, state)
}

// execute 再查权限，部署者可以在定时任务执行前撤销授权。
func (w *Workshops) execute(ctx context.Context, row *model.WorkOrder, job int64, r *model.WorkRequest) (json.RawMessage, error) {
	if !w.studio.allowed(row.UserID) {
		return nil, errcode.ErrForbidden
	}
	if json.Unmarshal(row.Request, r) != nil {
		return nil, errcode.ErrInvalidParams
	}
	if _, err := w.cost(row.UserID, *r); err != nil {
		return nil, err
	}
	if r.Action == "remix" || r.Action == "carousel" {
		return w.remix(ctx, row, *r)
	}
	result, err := w.studio.Run(ctx, row.UserID, job, studioInput(*r))
	if err == nil && r.Action == "produce" {
		var out productionOutput
		if json.Unmarshal(result, &out) != nil || out.Asset == nil {
			return result, errcode.ErrStudioUnavailable.WithMsg("自动出片未完成，已保留可用的中间结果")
		}
	}
	return result, err
}

// send 使用固定域名和预设文本列，仅发送本次结果摘要与站内路径。
func (f FeishuConfig) send(ctx context.Context, row *model.WorkOrder, r model.WorkRequest) bool {
	var token struct {
		Token string `json:"tenant_access_token"`
	}
	if !f.post(ctx, "auth/v3/tenant_access_token/internal", "", map[string]string{"app_id": f.AppID, "app_secret": f.AppSecret}, &token) || token.Token == "" {
		return false
	}
	path := "bitable/v1/apps/" + url.PathEscape(f.Base) + "/tables/" + url.PathEscape(f.Table) + "/records"
	fields := map[string]string{"任务编号": strconv.FormatUint(row.ID, 10), "标题": r.Name, "类型": r.Action, "状态": row.Status, "结果": syncText(row)}
	return f.post(ctx, path, token.Token, map[string]any{"fields": fields}, nil)
}

// syncText 不把存储签名地址或原始参考文件写入外部表格。
func syncText(row *model.WorkOrder) string {
	var data struct {
		Analysis string `json:"analysis"`
		Body     string `json:"body"`
		Plan     struct {
			Body string `json:"body"`
		} `json:"plan"`
		Asset  *model.AssetView  `json:"asset"`
		Assets []model.AssetView `json:"assets"`
		Report struct {
			Summary string `json:"summary"`
		} `json:"report"`
	}
	if json.Unmarshal(row.Result, &data) != nil {
		return row.Message
	}
	text := []string{row.Message, data.Analysis, data.Body, data.Plan.Body, data.Report.Summary}
	if data.Asset != nil {
		data.Assets = []model.AssetView{*data.Asset}
	}
	for _, a := range data.Assets {
		text = append(text, "站内素材 "+strconv.FormatUint(a.ID, 10))
	}
	out := []rune(strings.TrimSpace(strings.Join(text, "\n")))
	return string(out[:min(len(out), 8000)])
}

// post 禁止重定向并限制响应体，客户端只得到成功标记。
func (f FeishuConfig) post(ctx context.Context, path, token string, body, output any) bool {
	b, err := json.Marshal(body)
	if err != nil {
		return false
	}
	req, err := http.NewRequestWithContext(outbound.WithPrivateURL(ctx), http.MethodPost, "https://open.feishu.cn/open-apis/"+path, bytes.NewReader(b))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	c := outbound.Client("studio.feishu", &http.Client{Transport: f.Transport, Timeout: 7 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }})
	resp, err := c.Do(req)
	if err != nil {
		return false
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	var status struct {
		Code *int `json:"code"`
	}
	if err != nil || resp.StatusCode != http.StatusOK || json.Unmarshal(raw, &status) != nil || status.Code == nil || *status.Code != 0 {
		return false
	}
	return output == nil || json.Unmarshal(raw, output) == nil
}
