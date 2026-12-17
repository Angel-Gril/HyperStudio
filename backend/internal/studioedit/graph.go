package studioedit

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/drama"
	"video-canvas/internal/model"
)

const cutNodeID = "studio-cut"

// graph 给重复使用的素材只建一个节点，顺序按镜头、配音、配乐首次使用顺序排列。
func (b *builder) graph(ratio string) (json.RawMessage, error) {
	nodes := make([]canvasgraph.Node, 0, len(b.order)+1)
	edges := make([]canvasgraph.Edge, 0, len(b.order))
	labels := map[string]bool{"工作室剪辑": true}
	var x, y, rowHeight, right float64
	for i, aid := range b.order {
		if i > 0 && i%4 == 0 {
			x, y, rowHeight = 0, y+rowHeight+40, 0
		}
		id := "studio-media-" + strconv.Itoa(i+1)
		a := b.assets[aid]
		node, w, h := mediaNode(id, nodeLabel(a, labels), a, x, y)
		nodes = append(nodes, node)
		edges = append(edges, canvasgraph.Edge{"id": "studio-" + id, "source": id, "target": cutNodeID, "sourceHandle": nil, "targetHandle": nil})
		rowHeight = max(rowHeight, h)
		x += w + 40
		right = max(right, x)
	}
	timeline := map[string]any{"ratio": ratio, "tracks": b.editorTracks()}
	nodes = append(nodes, canvasgraph.Node{
		"id": cutNodeID, "type": "canvas", "position": canvasgraph.Point{X: right + 80, Y: 0},
		"data": map[string]any{"kind": canvasgraph.KindCut, "label": "工作室剪辑", "status": "idle", "timeline": timeline},
	})
	return json.Marshal(map[string]any{
		"nodes": nodes, "edges": edges, "viewport": map[string]any{"x": 80, "y": 110, "zoom": 0.55},
	})
}

// nodeLabel 和前端素材入画布一样，去掉扩展名、规整空白并为重名节点编号。
func nodeLabel(a model.AssetView, used map[string]bool) string {
	base := strings.TrimSpace(a.FileName)
	if dot := strings.LastIndexByte(base, '.'); dot > 0 {
		base = base[:dot]
	}
	base = strings.Join(strings.Fields(base), " ")
	if base == "" {
		base = map[string]string{drama.MediaImage: "图片", drama.MediaAudio: "音频", drama.MediaVideo: "视频"}[a.Kind]
	}
	runes := []rune(base)
	base = string(runes[:min(40, len(runes))])
	name := base
	for n := 2; used[name]; n++ {
		name = base + " " + strconv.Itoa(n)
	}
	used[name] = true
	return name
}

func label(a model.AssetView) string {
	if name := strings.TrimSpace(a.FileName); name != "" {
		return name
	}
	return "素材 " + strconv.FormatUint(a.ID, 10)
}

// mediaNode 使用画布上传型节点约定及 324 像素短边，给长画面按比例留足空间。
func mediaNode(id, name string, a model.AssetView, x, y float64) (canvasgraph.Node, float64, float64) {
	d := map[string]any{
		"kind": a.Kind, "label": name, "status": "done", "src": a.URL, "uploaded": true,
		"mediaType": a.Kind, "assetId": strconv.FormatUint(a.ID, 10),
	}
	if a.Source != "" {
		d["assetSource"] = a.Source
	}
	if a.FileName != "" {
		d["fileName"] = a.FileName
	}
	aspect := 16.0 / 9
	if a.Kind == drama.MediaAudio {
		aspect = 1
	} else if a.Width > 0 && a.Height > 0 {
		aspect = float64(a.Width) / float64(a.Height)
		d["mediaAspect"] = aspect
	}
	n := canvasgraph.Node{"id": id, "type": "canvas", "position": canvasgraph.Point{X: x, Y: y}, "data": d}
	return n, math.Round(324 * max(1, aspect)), math.Round(324 * max(1, 1/aspect))
}

// editorTracks 合成器的主轨按数组拼接，编辑器还需要每段在成片中的绝对起点。
func (b *builder) editorTracks() []map[string]any {
	out := make([]map[string]any, 0, len(b.tracks))
	for _, tr := range b.tracks {
		var role any
		if tr.Kind == drama.TrackAudio {
			role = tr.Role
		}
		clips := make([]map[string]any, 0, len(tr.Clips))
		var at int64
		for _, clip := range tr.Clips {
			if tr.Kind == drama.TrackMain {
				clip.StartMS = at
				at += clip.OutMS - clip.InMS
			}
			clips = append(clips, b.editorClip(clip))
		}
		out = append(out, map[string]any{
			"id": tr.ID, "kind": tr.Kind, "name": tr.Name, "role": role, "muted": tr.Muted,
			"hidden": tr.Hidden, "locked": tr.Locked, "clips": clips,
		})
	}
	return out
}

func (b *builder) editorClip(c drama.TimelineClip) map[string]any {
	clip := map[string]any{
		"id": c.ID, "type": c.Media, "ref": nil, "startMs": c.StartMS, "inMs": c.InMS, "outMs": c.OutMS,
		"muted": c.Muted, "volume": c.Volume, "fadeInMs": c.FadeInMS, "fadeOutMs": c.FadeOutMS,
		"overlay": nil, "text": nil, "host": nil,
	}
	if c.Kind == drama.ClipText {
		clip["type"] = "text"
		clip["text"] = map[string]any{"text": c.Text, "style": c.Style, "pos": c.Pos, "size": c.Size}
	} else {
		a := b.assets[c.AssetID]
		clip["host"] = map[string]any{"assetId": strconv.FormatUint(a.ID, 10), "src": a.URL, "label": label(a), "durationMs": mediaLimit(a)}
	}
	return clip
}
