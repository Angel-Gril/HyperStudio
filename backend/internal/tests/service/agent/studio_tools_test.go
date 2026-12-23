package agent_test

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"video-canvas/internal/model"
	. "video-canvas/internal/service/agent"
)

type fakeAgentStudio struct {
	allow     bool
	playbooks []model.LibraryView
	shots     []model.StudioAssetShotView
	submitted []model.StudioRequest
	status    *model.StudioStatus
	saved     []struct{ title, body string }
}

func (f *fakeAgentStudio) Allowed(uint64) bool { return f.allow }

func (f *fakeAgentStudio) ListPlaybooks(context.Context, uint64) ([]model.LibraryView, error) {
	return f.playbooks, nil
}

func (f *fakeAgentStudio) SavePlaybook(_ context.Context, _ uint64, title, body, _ string, _ int) (model.LibraryView, error) {
	f.saved = append(f.saved, struct{ title, body string }{title, body})
	return model.LibraryView{ID: 99, LibraryInput: model.LibraryInput{Kind: "playbook", Title: title}}, nil
}

func (f *fakeAgentStudio) SearchShotSelection(_ context.Context, _ uint64, query string, limit int, ids []uint64) ([]model.StudioAssetShotView, error) {
	var out []model.StudioAssetShotView
	for _, s := range f.shots {
		if (ids == nil || slices.Contains(ids, s.AssetID)) && strings.Contains(s.Subject, query) {
			out = append(out, s)
		}
	}
	return out[:min(len(out), limit)], nil
}

func (f *fakeAgentStudio) SubmitJob(_ context.Context, _ uint64, r model.StudioRequest) (string, error) {
	f.submitted = append(f.submitted, r)
	return "studio-job-42", nil
}

func (f *fakeAgentStudio) JobStatus(context.Context, uint64, string) (*model.StudioStatus, error) {
	if f.status != nil {
		return f.status, nil
	}
	return &model.StudioStatus{Status: "running"}, nil
}

func TestStudioTools_FilterUnauthorizedAndExecuteClosedLoop(t *testing.T) {
	b := newBridgeEnv(t)

	// 未挂载或未授权时，PrepareRun 不应下发 studio_* 工具
	setup0, err := b.br.PrepareRun(context.Background(), platformCtx(900401, "all"), PrepareRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if hasTool(declNames(setup0.Tools), "studio_produce") {
		t.Fatal("未挂载 Studio 时不应下发 studio_produce")
	}

	fake := &fakeAgentStudio{
		allow: true,
		playbooks: []model.LibraryView{
			{
				ID: 1,
				LibraryInput: model.LibraryInput{
					Kind:     "playbook",
					Title:    "地球脉动剪辑法",
					Revision: 3,
					Data:     json.RawMessage(`{"body":"宏观航拍开场→生态细节→情绪回归","ratio":"16:9","seconds":45,"tags":["方法论"],"cutMethod":{"version":1,"examples":[{"kind":"picture","label":"仅供学习","startMs":2000,"cutMs":3820,"endMs":5000,"assetId":"1256"}]}}`),
				},
			},
		},
		shots: []model.StudioAssetShotView{
			{ID: 10, AssetID: 189, ShotIndex: 1, InMS: 0, OutMS: 4200, ShotType: "航拍大远景", Subject: "连绵雪山", Mood: "壮阔"},
		},
		status: &model.StudioStatus{
			Status: "succeeded",
			Result: json.RawMessage(`{"title":"纪录片法则","common_patterns":"大远景开篇","pacing_rules":"2-5秒快切"}`),
		},
	}
	b.br.SetStudio(fake)

	// 授权后 PrepareRun 应下发全部 studio_* 工具
	setup1, err := b.br.PrepareRun(context.Background(), platformCtx(900402, "all"), PrepareRequest{})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"studio_list_playbooks", "studio_search_shots", "studio_index_shots", "studio_synthesize_playbook", "studio_produce", "studio_job_status"} {
		if !hasTool(declNames(setup1.Tools), want) {
			t.Fatalf("授权后缺少工具 %s", want)
		}
	}

	tok, _ := b.token(t, "all")

	// 1. 读取方法论
	resPB := b.tool(t, tok, "studio_list_playbooks", map[string]any{})
	if resPB.IsError || !strings.Contains(resPB.Content, "地球脉动剪辑法") || !strings.Contains(resPB.Content, `"revision":3`) || !strings.Contains(resPB.Content, `"example_count":1`) || strings.Contains(resPB.Content, "1256") {
		t.Fatalf("studio_list_playbooks 返回异常: %+v", resPB)
	}

	// 2. 搜全库镜头
	resSearch := b.tool(t, tok, "studio_search_shots", map[string]any{"q": "雪山", "limit": 5})
	if resSearch.IsError || !strings.Contains(resSearch.Content, "连绵雪山") {
		t.Fatalf("studio_search_shots 返回异常: %+v", resSearch)
	}
	fake.shots = append(fake.shots, model.StudioAssetShotView{ID: 11, AssetID: 190, Subject: "山脚雪山", OutMS: 850})
	limited := b.tool(t, tok, "studio_search_shots", map[string]any{"q": "雪山", "asset_ids": []string{"190"}, "limit": 1})
	if limited.IsError || !strings.Contains(limited.Content, "山脚雪山") || strings.Contains(limited.Content, "连绵雪山") {
		t.Fatalf("指定素材查询错误: %+v", limited)
	}

	// 3. 自动出片（传 playbook_id 自动挂载规则、未传 asset_ids 自动开 use_library）
	stale := b.tool(t, tok, "studio_produce", map[string]any{"topic": "另一条新片", "playbook_id": "1", "playbook_revision": 2})
	if !stale.IsError || len(fake.submitted) > 0 {
		t.Fatal("要求旧版剪法时不能静默改用最新版")
	}
	resProd := b.tool(t, tok, "studio_produce", map[string]any{
		"topic":             "从雪山到海岛",
		"playbook_id":       "1",
		"playbook_revision": 3,
		"notes":             "节奏明快",
		"duration_seconds":  45,
	})
	if resProd.IsError || len(fake.submitted) != 1 {
		t.Fatalf("studio_produce 失败: %+v submitted=%d", resProd, len(fake.submitted))
	}
	got := fake.submitted[0]
	if got.Action != "produce" || !got.UseLibrary || got.DurationMS != 45000 || got.Voice != "alloy" {
		t.Fatalf("studio_produce 提交参数不符: %+v", got)
	}
	if !strings.Contains(got.Notes, "宏观航拍开场") || !strings.Contains(got.Notes, "节奏明快") || strings.Contains(got.Notes, "仅供学习") || strings.Contains(got.Notes, "3820") {
		t.Fatalf("playbook_id 未正确合并到 notes: %q", got.Notes)
	}

	// 4. 拆镜 & 归纳 & 查询状态自动保存方法论
	ref := b.tool(t, tok, "studio_index_shots", map[string]any{"asset_id": "188", "reference_only": true})
	refReq := fake.submitted[len(fake.submitted)-1]
	if ref.IsError || refReq.Action != "inspect_reference" || refReq.ReferenceID != 188 || len(refReq.AssetIDs) > 0 {
		t.Fatalf("参考片不应进入制作索引 %+v", refReq)
	}
	resIdx := b.tool(t, tok, "studio_index_shots", map[string]any{"asset_id": "189"})
	if resIdx.IsError || fake.submitted[len(fake.submitted)-1].Action != "index_shots" {
		t.Fatalf("studio_index_shots 失败: %+v", resIdx)
	}
	resSyn := b.tool(t, tok, "studio_synthesize_playbook", map[string]any{
		"asset_ids":              []string{"189", "191"},
		"save_as_playbook_title": "新归纳法则",
	})
	if resSyn.IsError || len(fake.saved) != 1 || fake.saved[0].title != "新归纳法则" {
		t.Fatalf("studio_synthesize_playbook 未自动保存方法论: res=%+v saved=%+v", resSyn, fake.saved)
	}

	// 5. 自定义代码视频渲染（带 media_slots）
	resCode := b.tool(t, tok, "studio_render_code", map[string]any{
		"title":            "雪山海拔动效卡",
		"duration_seconds": 6,
		"html":             `<img src="assets/media/bg.jpg"><h1>8848m</h1>`,
		"css":              "h1{color:#fff}",
		"script":           `timeline.from("h1",{opacity:0,duration:1},0);`,
		"media_slots": []map[string]any{
			{"slot": "bg", "asset_id": "189", "in_ms": 4000, "as_frame": true},
		},
	})
	if resCode.IsError {
		t.Fatalf("studio_render_code 失败: %+v", resCode)
	}
	lastReq := fake.submitted[len(fake.submitted)-1]
	if lastReq.Action != "code_motion" || lastReq.DurationMS != 6000 || len(lastReq.CodeMedia) != 1 || lastReq.CodeMedia[0].AssetID != 189 || !lastReq.CodeMedia[0].AsFrame {
		t.Fatalf("studio_render_code 提交参数不符: %+v", lastReq)
	}
}