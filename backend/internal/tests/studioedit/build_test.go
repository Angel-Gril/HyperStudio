package studioedit_test

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/canvasdoc"
	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/studioedit"
	"video-canvas/internal/studioplan"
)

func example() (studioplan.Plan, map[uint64]model.AssetView) {
	return studioplan.Plan{Shots: []studioplan.Shot{
		{Kind: "asset", AssetID: 3, InMS: 1000, OutMS: 2500, Subtitle: " 开头 "},
		{Kind: "motion", AssetID: 5, OutMS: 2000},
		{Kind: "generate", AssetID: 3, InMS: 3000, OutMS: 4000, Subtitle: "收尾"},
	}}, map[uint64]model.AssetView{
		3: {ID: 3, Kind: "video", DurationMs: 5000, FileName: "试片.mp4", Source: "upload", Width: 720, Height: 1280, URL: "/files/a.mp4", MimeType: "video/mp4"},
		5: {ID: 5, Kind: "image", FileName: "说明.png", URL: "/files/b.png", MimeType: "image/png"},
		7: {ID: 7, Kind: "audio", DurationMs: 3400, URL: "/files/c.mp3", MimeType: "audio/mpeg"},
		8: {ID: 8, Kind: "audio", DurationMs: 16000, URL: "/files/d.mp3", MimeType: "audio/mpeg"},
		9: {ID: 9, Kind: "video", DurationMs: 3000, URL: "/files/unused.mp4"},
	}
}

func TestBuildStudioEdit(t *testing.T) {
	p, a := example()
	g, snapshot, err := studioedit.Build(p, "9:16", a, 7, 8, true)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(snapshot), "/files/") || strings.Contains(string(g), "unused.mp4") {
		t.Fatal("导出不应包含 URL，画布不应带入未用素材")
	}
	var tracks []drama.Track
	if err = json.Unmarshal(snapshot, &tracks); err != nil || len(tracks) != 5 {
		t.Fatalf("多轨快照 %s %v", snapshot, err)
	}
	main := tracks[2].Clips
	if len(main) != 3 || main[0].InMS != 1000 || main[2].AssetID != 3 || !main[0].Muted || main[2].StartMS != 0 {
		t.Fatalf("主轨区间与顺序不符 %+v", main)
	}
	text := tracks[0].Clips
	if len(text) != 2 || text[0].Text != "开头" || text[1].StartMS != 3500 || text[1].OutMS != 1000 {
		t.Fatalf("字幕未对齐 %+v", text)
	}
	if tracks[3].Clips[0].OutMS != 3400 || tracks[4].Clips[0].OutMS != 4500 || tracks[4].Clips[0].Volume != 18 {
		t.Fatal("音频时长或音量有误")
	}
	graph, err := canvasgraph.Parse(g)
	if err != nil || len(graph.Nodes) != 5 || len(graph.Edges) != 4 {
		t.Fatalf("图谱反序列化 %v %s", err, g)
	}
	for _, edge := range graph.Edges {
		if edge.Target() != "studio-cut" || graph.Node(edge.Source()) == nil {
			t.Fatalf("素材连线 %v", edge)
		}
	}
	cut := graph.Node("studio-cut")
	if cut == nil || cut.Kind() != "cut" {
		t.Fatal("找不到剪辑节点")
	}
	var timeline struct {
		Ratio  string
		Tracks []struct {
			Clips []struct {
				StartMS int64
				Host    struct {
					AssetID, Src string
					DurationMS   int64
				}
			}
		}
	}
	raw, err := json.Marshal(cut.Data()["timeline"])
	if err != nil || json.Unmarshal(raw, &timeline) != nil || timeline.Ratio != "9:16" {
		t.Fatal("剪辑节点缺少时间线或比例")
	}
	last := timeline.Tracks[2].Clips[2]
	if last.StartMS != 3500 || last.Host.AssetID != "3" || last.Host.DurationMS != 5000 || last.Host.Src != "/files/a.mp4" {
		t.Fatalf("剪辑位置或宿主不符 %+v", last)
	}
	if timeline.Tracks[2].Clips[1].Host.DurationMS != 30000 {
		t.Fatal("静帧应该允许延长到 30 秒")
	}
}

func TestCanvasArchiveRoundTrip(t *testing.T) {
	p, assets := example()
	graph, _, err := studioedit.Build(p, "1:1", assets, 7, 8, false)
	if err != nil {
		t.Fatal(err)
	}
	entries := map[string]canvasdoc.AssetEntry{}
	restore := map[string]canvasdoc.RestoredAsset{}
	for _, a := range assets {
		hash := fmt.Sprintf("%064x", a.ID)
		entries[strconv.FormatUint(a.ID, 10)] = canvasdoc.AssetEntry{Hash: hash, Info: canvasdoc.AssetInfo{Kind: a.Kind, MimeType: a.MimeType, ByteSize: 123, DurationMs: a.DurationMs}}
		restore[hash] = canvasdoc.RestoredAsset{ID: strconv.FormatUint(a.ID+100, 10), URL: "/files/copied"}
	}
	doc, report, err := canvasdoc.Build(canvasdoc.ExportInput{Title: "编辑工程", Payload: graph, Assets: entries, AppVersion: "test"})
	if err != nil || report.SkippedAssets != 0 {
		t.Fatalf("导出失败 %+v %v", report, err)
	}
	if err = doc.Validate(canvasdoc.DefaultLimits()); err != nil {
		t.Fatal(err)
	}
	out, restored, err := canvasdoc.Restore(canvasdoc.RestoreInput{Doc: doc, Assets: restore})
	if err != nil || len(restored.MissingAssets) != 0 || restored.EdgesDropped != 0 {
		t.Fatalf("导入失败 %+v %v", restored, err)
	}
	if !strings.Contains(string(out), `"ratio":"1:1"`) || strings.Count(string(out), `"assetId":"103"`) != 3 {
		t.Fatalf("节点或剪辑引用没有重映射 %s", out)
	}
}

func TestStudioEditLargeCanvas(t *testing.T) {
	assets := map[uint64]model.AssetView{}
	plan := studioplan.Plan{}
	for id := uint64(1); id <= studioplan.MaxShots; id++ {
		assets[id] = model.AssetView{ID: id, Kind: "video", DurationMs: 500, FileName: "日出.mp4", URL: "/files/clip.mp4"}
		plan.Shots = append(plan.Shots, studioplan.Shot{AssetID: id, OutMS: 500, Subtitle: strings.Repeat("字", 120)})
	}
	raw, tracks, err := studioedit.Build(plan, "16:9", assets, 0, 0, false)
	if err != nil || len(tracks) > 256<<10 {
		t.Fatalf("满载时应能导出: %v %d", err, len(tracks))
	}
	graph, err := canvasgraph.Parse(raw)
	if err != nil || len(graph.Nodes) != 81 {
		t.Fatalf("节点数量异常: %v", err)
	}
	if graph.Nodes[0].Label() != "日出" || graph.Nodes[79].Label() != "日出 80" {
		t.Fatalf("同名素材未规整: %q %q", graph.Nodes[0].Label(), graph.Nodes[79].Label())
	}
}

func TestInvalidStudioEdits(t *testing.T) {
	assets := map[uint64]model.AssetView{
		1: {ID: 1, Kind: "video", DurationMs: 2000},
		2: {ID: 2, Kind: "image"},
		3: {ID: 3, Kind: "audio", DurationMs: 300},
		4: {ID: 4, Kind: "video", DurationMs: 1900000},
		5: {ID: 6, Kind: "video", DurationMs: 5000},
	}
	valid := studioplan.Shot{AssetID: 1, OutMS: 500}
	for _, s := range []studioplan.Shot{
		{AssetID: 1, OutMS: 499},
		{AssetID: 1, InMS: -1, OutMS: 500},
		{AssetID: 1, OutMS: 2001},
		{AssetID: 2, InMS: 1, OutMS: 1000},
		{AssetID: 2, OutMS: 30001},
		{AssetID: 3, OutMS: 500},
		{AssetID: 4, OutMS: 1800001},
		{AssetID: 5, OutMS: 700},
		{AssetID: 1, OutMS: 1000, Subtitle: strings.Repeat("字", 201)},
		{AssetID: 44, OutMS: 800},
	} {
		if _, _, err := studioedit.Build(studioplan.Plan{Shots: []studioplan.Shot{s}}, "9:16", assets, 0, 0, false); err == nil {
			t.Fatalf("应拒绝 %+v", s)
		}
	}
	for _, tc := range []struct {
		ratio        string
		count        int
		voice, music uint64
	}{{"9:16", 0, 0, 0}, {"9:16", 81, 0, 0}, {"0:1", 1, 0, 0}, {"1:1", 1, 3, 0}, {"1:1", 1, 0, 1}} {
		shots := make([]studioplan.Shot, tc.count)
		for i := range shots {
			shots[i] = valid
		}
		if _, _, err := studioedit.Build(studioplan.Plan{Shots: shots}, tc.ratio, assets, tc.voice, tc.music, false); err == nil {
			t.Fatalf("应拒绝 %+v", tc)
		}
	}
}
