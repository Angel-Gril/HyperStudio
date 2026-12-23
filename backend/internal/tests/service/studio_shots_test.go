package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/service"
	"video-canvas/internal/studioplan"
)

type fakeShotRepo struct {
	rows map[uint64][]model.StudioAssetShot
}

func (r *fakeShotRepo) ListByAssets(_ context.Context, uid uint64, assetIDs []uint64) ([]model.StudioAssetShot, error) {
	var out []model.StudioAssetShot
	for _, id := range assetIDs {
		for _, row := range r.rows[id] {
			if row.UserID == uid {
				out = append(out, row)
			}
		}
	}
	return out, nil
}

func (r *fakeShotRepo) ListAllByUser(_ context.Context, uid uint64, limit int) ([]model.StudioAssetShot, error) {
	var out []model.StudioAssetShot
	for _, list := range r.rows {
		for _, row := range list {
			if row.UserID == uid {
				out = append(out, row)
				if limit > 0 && len(out) >= limit {
					return out, nil
				}
			}
		}
	}
	return out, nil
}

func (r *fakeShotRepo) ReplaceForAsset(_ context.Context, uid, assetID uint64, shots []model.StudioAssetShot) error {
	if r.rows == nil {
		r.rows = map[uint64][]model.StudioAssetShot{}
	}
	copied := make([]model.StudioAssetShot, len(shots))
	for i, sh := range shots {
		sh.ID = uint64(i + 1)
		sh.UserID = uid
		sh.AssetID = assetID
		copied[i] = sh
	}
	r.rows[assetID] = copied
	return nil
}

type richDirector struct {
	lastInput  studioplan.Input
	speechHits int
}

func (d *richDirector) Plan(_ context.Context, in studioplan.Input) (studioplan.Plan, error) {
	d.lastInput = in
	return studioplan.Plan{
		Analysis: "拆解分析",
		Script:   "完整剧本",
		Body:     "发布正文",
		Shots: []studioplan.Shot{
			{Kind: "asset", AssetID: 3, InMS: 0, OutMS: 1200, Title: "第一镜", Voiceover: "第一句旁白", Style: "title", Accent: "#3366FF"},
			{Kind: "asset", AssetID: 3, InMS: 1200, OutMS: 2000, Title: "第二镜", Voiceover: "第二句旁白", Style: "quote", Accent: "#5BE3C3"},
		},
	}, nil
}

func (d *richDirector) DescribeShots(_ context.Context, frames []studioplan.ShotFrame) ([]studioplan.ShotMeta, error) {
	out := make([]studioplan.ShotMeta, len(frames))
	for i, f := range frames {
		out[i] = studioplan.ShotMeta{Index: f.Index, InMS: f.InMS, OutMS: f.OutMS, ShotType: "航拍", Subject: "雪山", Mood: "壮阔", Summary: "航拍雪山全景", Tags: []string{"航拍"}}
	}
	return out, nil
}

func (d *richDirector) SynthesizeStyle(_ context.Context, _ string, refs []studioplan.ReferenceSample) (studioplan.StylePlaybook, error) {
	if len(refs) < 2 {
		return studioplan.StylePlaybook{}, studioplan.ErrInvalidInput
	}
	return studioplan.StylePlaybook{
		Title:          "纪录片共通方法论",
		CommonPatterns: "宏观到微观",
		PacingRules:    "3秒开篇",
		NarrativeArc:   "建立-冲突-升华",
		VoiceoverStyle: "留白克制",
		EditingNotes:   "前3秒使用航拍奇观",
	}, nil
}

func (d *richDirector) Speech(_ context.Context, _, _ string) ([]byte, error) {
	d.speechHits++
	return []byte("ID3fake"), nil
}

func (d *richDirector) ASREnabled() bool { return false }
func (d *richDirector) TTSEnabled() bool { return true }

func TestBuildShotSegments(t *testing.T) {
	// 1. 过滤小于 800ms 的碎片切点
	segs := service.BuildShotSegments(10000, []int64{300, 1500, 1800, 5000, 9700}, 800, 48)
	if len(segs) != 3 || segs[0] != [2]int64{0, 1500} || segs[1] != [2]int64{1500, 5000} || segs[2] != [2]int64{5000, 10000} {
		t.Fatalf("unexpected merged segments: %v", segs)
	}
	// 2. 无切点长视频均匀拆段
	longSegs := service.BuildShotSegments(24000, nil, 800, 48)
	if len(longSegs) != 3 || longSegs[0][0] != 0 || longSegs[len(longSegs)-1][1] != 24000 {
		t.Fatalf("unexpected fallback segments: %v", longSegs)
	}
	// 3. 超过 maxShots 时均匀采样覆盖首尾
	var many []int64
	for ms := int64(1000); ms < 60000; ms += 1000 {
		many = append(many, ms)
	}
	capped := service.BuildShotSegments(60000, many, 800, 10)
	if len(capped) != 10 || capped[0][0] != 0 || capped[9][1] != 60000 {
		t.Fatalf("unexpected capped segments: len=%d first=%v last=%v", len(capped), capped[0], capped[len(capped)-1])
	}
}

func TestStudioIndexShotsSynthesizeAndPlanAttachment(t *testing.T) {
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/capabilities":
			_, _ = io.WriteString(w, `{"firered":true,"hyperframes":true}`)
		case "/v1/firered/analyze":
			_, _ = io.WriteString(w, `{"shots":[{"start_ms":0,"end_ms":1200},{"start_ms":1200,"end_ms":3000}]}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer engine.Close()

	repo := &fakeShotRepo{}
	dir := &richDirector{}
	svc := service.NewStudio(service.StudioConfig{URL: engine.URL, Token: "tok", Users: "1"}, studioAssets{owner: 1}, dir, nil).WithShots(repo)

	caps := svc.Capabilities(t.Context(), 1)
	if !caps.FireRed || !caps.TTS || caps.ASR {
		t.Fatalf("unexpected capabilities: %+v", caps)
	}

	// 1. 建立镜头索引
	raw, err := svc.Execute(t.Context(), 1, model.StudioRequest{Action: "index_shots", ReferenceID: 3})
	if err != nil {
		t.Fatalf("index_shots failed: %v", err)
	}
	var idxResp struct {
		Count int                         `json:"count"`
		Shots []model.StudioAssetShotView `json:"shots"`
	}
	if json.Unmarshal(raw, &idxResp) != nil || idxResp.Count != 2 || idxResp.Shots[0].OutMS != 1200 {
		t.Fatalf("unexpected index_shots payload: %s", raw)
	}

	// 2. 查询本人索引与拒绝非授权账号
	listed, err := svc.ListShots(t.Context(), 1, []uint64{3})
	if err != nil || len(listed["3"]) != 2 {
		t.Fatalf("ListShots mismatch: %+v err=%v", listed, err)
	}
	if _, err = svc.ListShots(t.Context(), 2, []uint64{3}); !errors.Is(err, errcode.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for uid 2, got %v", err)
	}

	// 3. plan 自动挂载镜头目录给导演
	_, err = svc.Execute(t.Context(), 1, model.StudioRequest{Action: "plan", Mode: "topic", Topic: "雪山纪录片", Ratio: "9:16", DurationMS: 2000, AssetIDs: []uint64{3}})
	if err != nil {
		t.Fatalf("plan failed: %v", err)
	}
	if len(dir.lastInput.Assets) != 1 || len(dir.lastInput.Assets[0].Shots) != 2 {
		t.Fatalf("expected indexed shots attached to plan input, got %+v", dir.lastInput.Assets)
	}

	// 4. 多片归纳共通点
	synRaw, err := svc.Execute(t.Context(), 1, model.StudioRequest{Action: "synthesize", Topic: "地球脉动", AssetIDs: []uint64{2, 3}})
	if err != nil {
		t.Fatalf("synthesize failed: %v", err)
	}
	var pb studioplan.StylePlaybook
	if json.Unmarshal(synRaw, &pb) != nil || pb.Title != "纪录片共通方法论" {
		t.Fatalf("unexpected playbook: %s", synRaw)
	}
	if _, err = svc.Check(1, model.StudioRequest{Action: "synthesize", AssetIDs: []uint64{2}}); err == nil {
		t.Fatal("expected error for single-reference synthesize")
	}
}

type perShotVoiceFixture struct {
	studioAssets
	dir        *richDirector
	nextID     uint64
	lastTracks []drama.Track
}

func (f *perShotVoiceFixture) Upload(_ context.Context, _ uint64, in service.UploadInput) (*model.AssetView, error) {
	_, _ = io.ReadAll(in.Body)
	f.nextID++
	// 模拟每段旁白 1800ms，测试第一镜（原 1200ms）自动向后延展对齐。
	return &model.AssetView{ID: f.nextID, Kind: "audio", DurationMs: 1800}, nil
}

func (f *perShotVoiceFixture) View(_ context.Context, _, id uint64) (*model.AssetView, error) {
	if id >= 100 {
		return &model.AssetView{ID: id, Kind: "audio", DurationMs: 1800, URL: "/files/v.mp3"}, nil
	}
	return &model.AssetView{ID: id, Kind: "video", DurationMs: 5000, URL: "/files/clip.mp4", Width: 1080, Height: 1920}, nil
}

func (f *perShotVoiceFixture) Create(_ context.Context, _ uint64, _ *model.CreateCanvasProjectReq) (*model.CanvasProject, error) {
	return &model.CanvasProject{BaseModel: model.BaseModel{ID: 88}}, nil
}

func (f *perShotVoiceFixture) RenderCutExport(_ context.Context, _ model.StudioRenderResult, _ string, tracks json.RawMessage) (string, error) {
	_ = json.Unmarshal(tracks, &f.lastTracks)
	return "99", nil
}

func TestStudioProducePerShotVoiceAlignment(t *testing.T) {
	dir := &richDirector{}
	f := &perShotVoiceFixture{studioAssets: studioAssets{owner: 1}, dir: dir, nextID: 100}
	svc := service.NewStudio(service.StudioConfig{Users: "1", URL: "http://127.0.0.1:1", Token: "t"}, f, dir, nil).WithProduction(f, f, f)

	raw, err := svc.Run(t.Context(), 1, 77, model.StudioRequest{
		Action: "produce", Mode: "topic", Name: "逐镜配音测试", Topic: "自然", Ratio: "9:16", DurationMS: 2000, AssetIDs: []uint64{3}, Voice: "alloy",
	})
	if err != nil {
		t.Fatalf("produce with per-shot voice failed: %v", err)
	}
	var out struct {
		Plan       studioplan.Plan `json:"plan"`
		ShotVoices map[int]uint64  `json:"shot_voices"`
		Warning    string          `json:"warning"`
	}
	if json.Unmarshal(raw, &out) != nil || out.Warning != "" || len(out.ShotVoices) != 2 || dir.speechHits != 2 {
		t.Fatalf("unexpected per-shot output: %s hits=%d", raw, dir.speechHits)
	}
	if out.Plan.Shots[0].OutMS <= 1200 {
		t.Fatalf("expected shot 0 OutMS extended for 1800ms voiceover, got %d", out.Plan.Shots[0].OutMS)
	}
	voiceClips := 0
	for _, tr := range f.lastTracks {
		if tr.Role == drama.RoleVoice {
			voiceClips = len(tr.Clips)
		}
	}
	if voiceClips != 2 {
		t.Fatalf("expected 2 aligned clips on voice track, got %d", voiceClips)
	}
}

func TestStudioSearchShotsAndUseLibrary(t *testing.T) {
	repo := &fakeShotRepo{
		rows: map[uint64][]model.StudioAssetShot{
			3: {
				{UserID: 1, AssetID: 3, ShotIndex: 0, InMS: 0, OutMS: 1500, ShotType: "远景", Subject: "雪山雪崩", Mood: "紧张", Summary: "雪山峡谷中大量积雪崩落", Tags: []byte(`["雪山","雪崩"]`)},
				{UserID: 1, AssetID: 3, ShotIndex: 1, InMS: 1500, OutMS: 3000, ShotType: "近景", Subject: "隐蔽猞猁", Mood: "警觉", Summary: "雪地中隐蔽观察猎物的猞猁", Tags: []byte(`["动物","猞猁"]`)},
			},
			9: {
				{UserID: 1, AssetID: 9, ShotIndex: 0, InMS: 0, OutMS: 3000, ShotType: "全景", Subject: "碧蓝春湖", Mood: "治愈", Summary: "阳光洒在绿树环抱的湖面上", Tags: []byte(`["春湖","森林"]`)},
			},
		},
	}
	dir := &richDirector{}
	svc := service.NewStudio(service.StudioConfig{Users: "1"}, studioAssets{owner: 1}, dir, nil).WithShots(repo)

	hits, err := svc.SearchShots(t.Context(), 1, "雪崩 猞猁", 10)
	if err != nil || len(hits) != 2 || hits[0].AssetID != 3 {
		t.Fatalf("SearchShots mismatch: %+v err=%v", hits, err)
	}
	if _, err = svc.SearchShots(t.Context(), 2, "雪崩", 10); !errors.Is(err, errcode.ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
	// 同时给定查询和素材范围时，先限定本片，再按匹配度截取前 N 条。
	scoped, err := svc.SearchShotSelection(t.Context(), 1, "雪山 雪崩 春湖", 1, []uint64{9})
	if err != nil || len(scoped) != 1 || scoped[0].AssetID != 9 {
		t.Errorf("选区内最匹配镜头丢失: %v %v", scoped, err)
	}
	for _, ids := range [][]uint64{{9}, {}, {77}} {
		shots, queryErr := svc.SearchShotSelection(t.Context(), 1, "雪山", 5, ids)
		if queryErr != nil || len(shots) != 0 {
			t.Errorf("空选区或无匹配时发生越界: %v %v", shots, queryErr)
		}
	}
	if _, err = svc.SearchShotSelection(t.Context(), 2, "春湖", 1, []uint64{9}); !errors.Is(err, errcode.ErrForbidden) {
		t.Fatalf("选区查询绕过授权: %v", err)
	}

	// 不手动传 AssetIDs，开启 UseLibrary 时自动按主题从全库召回匹配素材及镜头目录。
	_, err = svc.Execute(t.Context(), 1, model.StudioRequest{
		Action: "plan", Mode: "topic", Topic: "雪山雪崩与猞猁生存故事", Ratio: "16:9", DurationMS: 2000, UseLibrary: true,
	})
	if err != nil {
		t.Fatalf("plan with UseLibrary failed: %v", err)
	}
	if len(dir.lastInput.Assets) == 0 || dir.lastInput.Assets[0].ID != 3 || len(dir.lastInput.Assets[0].Shots) != 2 {
		t.Fatalf("expected auto-retrieved asset 3 with 2 shots, got %+v", dir.lastInput.Assets)
	}
}

func TestStudioLibraryRespectsTopicAndReference(t *testing.T) {
	repo := &fakeShotRepo{rows: map[uint64][]model.StudioAssetShot{
		3: {{UserID: 1, AssetID: 3, Subject: "飞鱼", OutMS: 2000}},
		4: {{UserID: 1, AssetID: 4, Subject: "森林雪山", OutMS: 2000}},
		6: {{UserID: 1, AssetID: 6, Subject: "飞鱼与巨藻", OutMS: 2000}},
	}}
	dir := &richDirector{}
	svc := service.NewStudio(service.StudioConfig{Users: "1"}, studioAssets{owner: 1}, dir, nil).WithShots(repo)
	r := model.StudioRequest{Action: "plan", Mode: "reference", ReferenceID: 6, Ratio: "16:9", DurationMS: 2000, UseLibrary: true, Topic: "飞鱼"}
	for _, notes := range []string{"森林中切换景别", "雪山在配音之后出现"} {
		r.Notes = notes
		if _, err := svc.Execute(t.Context(), 1, r); err != nil {
			t.Fatal(err)
		}
		if len(dir.lastInput.Assets) != 1 || dir.lastInput.Assets[0].ID != 3 || dir.lastInput.Notes != notes {
			t.Errorf("参考影响了选材: %+v", dir.lastInput.Assets)
		}
	}
	r.Topic = "灯塔"
	if _, err := svc.Execute(t.Context(), 1, r); err != nil {
		t.Fatal(err)
	}
	if len(dir.lastInput.Assets) != 0 {
		t.Error("没有命中的选题不能回退到最近素材")
	}
	r.AssetIDs = []uint64{6}
	if _, err := svc.Execute(t.Context(), 1, r); err != nil {
		t.Fatal(err)
	}
	if len(dir.lastInput.Assets) != 1 || dir.lastInput.Assets[0].ID != 6 {
		t.Error("同时指定为可用素材的参考片应当保留")
	}
}