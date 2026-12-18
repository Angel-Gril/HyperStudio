package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"slices"
	"strings"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/outbound"
)

const maxRemixBytes = 180 << 20

type remixPage struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	Asset *int   `json:"asset,omitempty"`
}
type remixSpec struct {
	Kind   string      `json:"kind"`
	Title  string      `json:"title"`
	Ratio  string      `json:"ratio,omitempty"`
	Accent string      `json:"accent,omitempty"`
	Pages  []remixPage `json:"pages,omitempty"`
}
type remixFile struct {
	Name string `json:"name"`
	Mime string `json:"mime"`
	Data []byte `json:"data"`
}
type remixResult struct {
	Files  []remixFile     `json:"files"`
	Report json.RawMessage `json:"report"`
}

// validateRemix 原片与替换素材分开，图文仅接收每页编辑字段。
func validateRemix(r model.WorkRequest) error {
	if r.Action == "remix" {
		if r.ReferenceID == 0 || len(r.AssetIDs) < 1 || len(r.AssetIDs) > 12 || len(r.Pages) > 0 {
			return errcode.ErrInvalidParams.WithMsg("请提供参考片和 1 至 12 份素材")
		}
		return nil
	}
	if len(r.Pages) < 1 || len(r.Pages) > 9 || !slices.Contains([]string{"3:4", "9:16", "16:9", "1:1"}, r.Ratio) || r.Accent != "" && len(r.Accent) != 7 {
		return errcode.ErrInvalidParams
	}
	for _, p := range r.Pages {
		if strings.TrimSpace(p.Title) == "" {
			return errcode.ErrInvalidParams
		}
	}
	return nil
}

// remixInputs 重复引用同一张图时只上传一次，模板中仅存本次请求的顺序索引。
func remixInputs(r model.WorkRequest) (remixSpec, []uint64) {
	spec := remixSpec{Kind: "video", Title: r.Name}
	if r.Action == "remix" {
		return spec, r.AssetIDs
	}
	spec.Kind, spec.Accent, spec.Ratio = "carousel", r.Accent, r.Ratio
	var ids []uint64
	for _, p := range r.Pages {
		page := remixPage{Title: p.Title, Body: p.Body}
		if p.AssetID != 0 {
			i := slices.Index(ids, p.AssetID)
			if i < 0 {
				i = len(ids)
				ids = append(ids, p.AssetID)
			}
			page.Asset = &i
		}
		spec.Pages = append(spec.Pages, page)
	}
	return spec, ids
}

// remixBody 素材始终经本人资产库校验，内部引擎只接收媒体字节。
func (w *Workshops) remixBody(ctx context.Context, uid uint64, r model.WorkRequest) (*bytes.Buffer, string, error) {
	spec, ids := remixInputs(r)
	buf := new(bytes.Buffer)
	writer := multipart.NewWriter(buf)
	data, err := json.Marshal(spec)
	if err != nil {
		return nil, "", err
	}
	if err = writer.WriteField("spec", string(data)); err != nil {
		return nil, "", err
	}
	if r.Action == "remix" {
		ids = append([]uint64{r.ReferenceID}, ids...)
	}
	for i, id := range ids {
		input := i == 0 && r.Action == "remix"
		field := fmt.Sprintf("asset%d", i)
		if input {
			field = "input"
		} else if r.Action == "remix" {
			field = fmt.Sprintf("asset%d", i-1)
		}
		a, b, e := w.studio.read(ctx, uid, id, input)
		if e != nil {
			return nil, "", e
		}
		if r.Action == "carousel" && a.Kind != "image" {
			return nil, "", errcode.ErrAssetInvalid
		}
		part, e := writer.CreateFormFile(field, field)
		if e != nil {
			return nil, "", e
		}
		if buf.Len()+len(b) > maxRemixBytes {
			return nil, "", errcode.ErrAssetInvalid.WithMsg("复刻素材和表单合计不能超过 180 MiB")
		}
		if _, e = part.Write(b); e != nil {
			return nil, "", e
		}
	}
	if err = writer.Close(); err != nil {
		return nil, "", err
	}
	// 最后一个分隔符由 Close 写入，精确按实际请求体限制。
	if buf.Len() > maxRemixBytes {
		return nil, "", errcode.ErrAssetInvalid.WithMsg("复刻素材和表单合计不能超过 180 MiB")
	}
	return buf, writer.FormDataContentType(), nil
}

// renderRemix 只向管理员配置的引擎发请求，截断超大响应且不透出内部令牌。
func (w *Workshops) renderRemix(ctx context.Context, uid uint64, r model.WorkRequest) (*remixResult, error) {
	body, ct, err := w.remixBody(ctx, uid, r)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(outbound.WithPrivateURL(ctx), http.MethodPost, w.studio.cfg.URL+"/v1/popost/remix", body)
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	req.Header.Set("Authorization", "Bearer "+w.studio.cfg.Token)
	req.Header.Set("Content-Type", ct)
	resp, err := w.studio.http.Do(req)
	if err != nil {
		return nil, errcode.ErrStudioUnavailable
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == 400 || resp.StatusCode == 413 || resp.StatusCode == 415 {
		return nil, errcode.ErrAssetInvalid.WithMsg("请检查参考片、素材格式和页面内容")
	}
	if resp.StatusCode != 200 {
		return nil, errcode.ErrStudioUnavailable.WithMsg("复刻失败，请检查引擎、视频长度与素材大小")
	}
	var result remixResult
	if json.NewDecoder(io.LimitReader(resp.Body, 216<<20)).Decode(&result) != nil || !validResult(r, result) {
		return nil, errcode.ErrStudioUnavailable.WithMsg("工程或成品不完整")
	}
	return &result, nil
}

// validResult 在入库前校验整个响应，防止错误格式或部分文件进入个人素材库。
func validResult(r model.WorkRequest, o remixResult) bool {
	count := len(r.Pages)
	if r.Action == "remix" {
		count = 1
	}
	if len(o.Files) != count+1 || len(o.Report) == 0 || len(o.Report) > 256<<10 || o.Report[0] != '{' {
		return false
	}
	total := 0
	for i, f := range o.Files {
		total += len(f.Data)
		if total > 160<<20 || len(f.Data) == 0 {
			return false
		}
		switch {
		case i == count:
			if f.Name != "project.zip" || f.Mime != "application/zip" || !bytes.HasPrefix(f.Data, []byte("PK\x03\x04")) {
				return false
			}
		case r.Action == "remix":
			if f.Mime != "video/mp4" {
				return false
			}
		case f.Mime != "image/png":
			return false
		}
	}
	return true
}

// remix 将成片或多页 PNG 写入本人资产库，ZIP 存储路径使用不可预测的随机键。
func (w *Workshops) remix(ctx context.Context, row *model.WorkOrder, r model.WorkRequest) (json.RawMessage, error) {
	result, err := w.renderRemix(ctx, row.UserID, r)
	if err != nil {
		return nil, err
	}
	h, err := w.stores.Default(ctx)
	if err != nil {
		return nil, err
	}
	assets := make([]*model.AssetView, 0, len(result.Files)-1)
	for i, f := range result.Files[:len(result.Files)-1] {
		name := fmt.Sprintf("page-%d.png", i+1)
		if r.Action == "remix" {
			name = "video.mp4"
		}
		a, e := w.studio.assets.Upload(ctx, row.UserID, UploadInput{FileName: name, Body: bytes.NewReader(f.Data), Size: int64(len(f.Data))})
		if e != nil {
			return nil, e
		}
		assets = append(assets, a)
	}
	zip := result.Files[len(result.Files)-1]
	key := "workshops/" + rand.Text() + ".zip"
	size := int64(len(zip.Data))
	if err = h.Storage.Put(ctx, key, bytes.NewReader(zip.Data), size, zip.Mime); err != nil {
		return nil, err
	}
	row.ArchiveKey, row.ArchiveSize, row.StorageID = key, size, h.ID
	return json.Marshal(map[string]any{"assets": assets, "report": result.Report, "archive": true})
}
