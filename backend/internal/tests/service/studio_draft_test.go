package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

type draftRepo struct{ row *model.StudioDraft }

func (*draftRepo) Results(_ context.Context, uid uint64, jobs []int64) ([]model.StudioRenderResult, error) {
	return []model.StudioRenderResult{{UserID: uid, CanvasID: 3, JobID: 91, AssetID: 77}}, nil
}

func TestStudioDraftRecoversAutomaticOutput(t *testing.T) {
	s := service.NewStudioDraftService(&draftRepo{})
	d, err := s.Create(t.Context(), 7, model.StudioDraftInput{Title: "测试", Data: json.RawMessage(`{"job":{"action":"produce","id":"91"},"renders":[]}`)})
	if err != nil || !strings.Contains(string(d.Data), idcodec.Encode(3)) || !strings.Contains(string(d.Data), `"resultId":"77"`) {
		t.Fatalf("任务过期后的成片无法找回：%+v %v", d, err)
	}
}

func TestStudioDraftRestoresRender(t *testing.T) {
	repo := &draftRepo{}
	s := service.NewStudioDraftService(repo)
	data := json.RawMessage(`{"other":9007199254740993,"renders":[{"canvas":"` + idcodec.Encode(3) + `","job":"91","resultId":"12"},{"canvas":"` + idcodec.Encode(4) + `","job":"91"},{"canvas":"` + idcodec.Encode(3) + `","job":"92"}]}`)
	input := model.StudioDraftInput{Title: "竖片", Data: data}
	first, err := s.Create(t.Context(), 7, input)
	if err != nil {
		t.Fatal(err)
	}
	input.Revision = 1
	next, err := s.Update(t.Context(), 7, 42, input)
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.Get(t.Context(), 7, 42)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range []*model.StudioDraftView{first, next, got} {
		body := string(row.Data)
		if strings.Count(body, `"resultId"`) != 1 || !strings.Contains(body, `"resultId":"77"`) || !strings.Contains(body, "9007199254740993") {
			t.Fatalf("成片映射错误 %s", body)
		}
	}
	if got.Revision != 2 || string(repo.row.Data) != string(data) {
		t.Fatalf("恢复结果不应改写草稿版本和内容: %+v", got)
	}
}

func (d *draftRepo) Create(_ context.Context, row *model.StudioDraft) error {
	row.ID = 42
	d.row = row
	return nil
}

func (d *draftRepo) Get(_ context.Context, uid, id uint64) (*model.StudioDraft, error) {
	if d.row == nil || d.row.UserID != uid || id != d.row.ID {
		return nil, repository.ErrNotFound
	}
	return d.row, nil
}

func (d *draftRepo) List(_ context.Context, uid uint64) ([]model.StudioDraft, error) {
	if d.row == nil || d.row.UserID != uid {
		return nil, nil
	}
	return []model.StudioDraft{*d.row}, nil
}

func (d *draftRepo) Update(ctx context.Context, uid, id uint64, req model.StudioDraftInput) (*model.StudioDraft, error) {
	row, err := d.Get(ctx, uid, id)
	if err != nil {
		return nil, err
	}
	if req.Revision != row.Revision {
		return nil, repository.ErrRevisionConflict
	}
	row.Revision++
	row.Title = req.Title
	return row, nil
}

func (d *draftRepo) Delete(ctx context.Context, uid, id, rev uint64) error {
	row, err := d.Get(ctx, uid, id)
	if err != nil {
		return err
	}
	if rev != row.Revision {
		return repository.ErrRevisionConflict
	}
	d.row = nil
	return nil
}

func draftCode(t *testing.T, got error, code int) {
	t.Helper()
	var e *errcode.Error
	if !errors.As(got, &e) || e.Code != code {
		t.Fatalf("错误码应为 %d，实际 %v", code, got)
	}
}

func TestStudioDraftCRUD(t *testing.T) {
	s := service.NewStudioDraftService(&draftRepo{})
	ctx := t.Context()
	in := model.StudioDraftInput{Title: "  竖屏剪辑 ", Data: json.RawMessage(`{"ratio":"9:16"}`)}
	first, err := s.Create(ctx, 1, in)
	if err != nil || first.ID != "42" || first.Revision != 1 || first.Title != "竖屏剪辑" || string(first.Data) != string(in.Data) {
		t.Fatalf("%+v %v", first, err)
	}
	items, err := s.List(ctx, 1)
	if err != nil || len(items) != 1 || items[0].Data != nil {
		t.Fatalf("列表不应返回完整工程 %+v %v", items, err)
	}
	items, err = s.List(ctx, 2)
	if err != nil || len(items) != 0 || items == nil {
		t.Fatalf("其他用户应获得空数组 %+v %v", items, err)
	}
	_, err = s.Get(ctx, 2, 42)
	draftCode(t, err, 69003)
	_, err = s.Update(ctx, 1, 42, in)
	draftCode(t, err, 10001)
	in.Revision = 1
	_, err = s.Update(ctx, 2, 42, in)
	draftCode(t, err, 69003)
	row, err := s.Update(ctx, 1, 42, in)
	if err != nil || row.Revision != 2 {
		t.Fatalf("%+v %v", row, err)
	}
	_, err = s.Update(ctx, 1, 42, in)
	draftCode(t, err, 69004)
	draftCode(t, s.Delete(ctx, 1, 42, 0), 10001)
	draftCode(t, s.Delete(ctx, 1, 42, 1), 69004)
	draftCode(t, s.Delete(ctx, 2, 42, 2), 69003)
	if err = s.Delete(ctx, 1, 42, 2); err != nil {
		t.Fatal(err)
	}
	_, err = s.Get(ctx, 1, 42)
	draftCode(t, err, 69003)
}

func TestStudioDraftValidation(t *testing.T) {
	s := service.NewStudioDraftService(&draftRepo{})
	boundary := `{"a":"` + strings.Repeat("x", (2<<20)-8) + `"}`
	for _, tc := range []struct{ title, body string }{
		{"   ", "{}"}, {strings.Repeat("片", 121), "{}"}, {"片", "null"}, {"片", "[]"}, {"片", "{bad"}, {"片", boundary + " "},
	} {
		_, err := s.Create(t.Context(), 1, model.StudioDraftInput{Title: tc.title, Data: json.RawMessage(tc.body)})
		draftCode(t, err, 10001)
	}
	_, err := s.Create(t.Context(), 1, model.StudioDraftInput{Title: strings.Repeat("片", 120), Data: json.RawMessage(boundary)})
	if err != nil {
		t.Fatal(err)
	}
}
