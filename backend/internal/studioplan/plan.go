// Package studioplan 用授权素材和可选的参考视频生成可编辑的剪辑决定。
package studioplan

import (
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"video-canvas/internal/drama"
)

const (
	// MaxAssets 限制单次模型可见素材的数量，避免误把整个素材库发给上游。
	MaxAssets = 24
	// MaxReferenceBytes 是单条参考视频允许上传的最大字节数。
	MaxReferenceBytes = 100 << 20
	// MaxShots 限制单份计划的镜头数。
	MaxShots = 80
	// MaxIndexedShots 限制单个素材向导演展示的预拆镜头目录上限。
	MaxIndexedShots = 64
	// MaxTranscriptSegments 限制参考片转写分段数。
	MaxTranscriptSegments = 500
)

var (
	// ErrInvalidInput 表示输入无法用于规划，未产生出站调用。
	ErrInvalidInput = errors.New("剪辑输入不符合要求")
	// ErrInvalidPlan 表示模型未给出可应用到时间线的完整方案。
	ErrInvalidPlan = errors.New("剪辑方案缺少必要内容，或素材、时间范围不合法")
	// ErrUnavailable 表示规划服务未配置或调用失败。
	ErrUnavailable = errors.New("剪辑规划服务暂不可用")
	// ErrCleanup 表示已上传的参考片未能确认删除。
	ErrCleanup    = errors.New("上游参考文件清理未确认")
	accentPattern = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)
)

// AssetShot 表示素材库中已预先拆镜并打标的可用镜头片段。
type AssetShot struct {
	InMS     int64    `json:"in_ms"`
	OutMS    int64    `json:"out_ms"`
	ShotType string   `json:"shot_type,omitempty"`
	Subject  string   `json:"subject,omitempty"`
	Mood     string   `json:"mood,omitempty"`
	Summary  string   `json:"summary,omitempty"`
	Tags     []string `json:"tags,omitempty"`
}

// TranscriptSegment 是参考片音频转写出的带时间轴逐字稿分段。
type TranscriptSegment struct {
	StartMS int64  `json:"start_ms"`
	EndMS   int64  `json:"end_ms"`
	Text    string `json:"text"`
}

// Asset 由服务端完成归属校验后构造，素材目录不会把图片本体重复序列化到请求文本。
type Asset struct {
	ID         uint64      `json:"id"`
	Name       string      `json:"name"`
	Kind       string      `json:"kind"`
	DurationMS int64       `json:"duration_ms"`
	Shots      []AssetShot `json:"shots,omitempty"`
	FrameJPEG  []byte      `json:"-"`
	Frames     []Preview   `json:"-"`
}

// Input 是规划任务的完整输入。原片只在用户选择参考视频模式且授权发送时由调用方提供。
type Input struct {
	Topic           string              `json:"topic"`
	Mode            string              `json:"mode"`
	Ratio           string              `json:"ratio"`
	DurationMS      int64               `json:"duration_ms"`
	Assets          []Asset             `json:"assets"`
	Reference       []byte              `json:"-"`
	ReferenceFrames []Preview           `json:"-"`
	CutsMS          []int64             `json:"cuts_ms,omitempty"`
	PausesMS        []int64             `json:"pauses_ms,omitempty"`
	Transcript      []TranscriptSegment `json:"transcript,omitempty"`
	Notes           string              `json:"notes,omitempty"`
	AutoCut         bool                `json:"auto_cut,omitempty"`
}

// Plan 分别保留素材分析、脚本、发布文案和可独立重做的镜头。
type Plan struct {
	Analysis string `json:"analysis"`
	Script   string `json:"script"`
	Body     string `json:"body"`
	Shots    []Shot `json:"shots"`
}

// CodeMediaSlot 描述代码渲染镜头要嵌入的授权素材槽位。
type CodeMediaSlot struct {
	Slot    string `json:"slot"`
	AssetID uint64 `json:"asset_id"`
	InMS    int64  `json:"in_ms,omitempty"`
	OutMS   int64  `json:"out_ms,omitempty"`
	AsFrame bool   `json:"as_frame,omitempty"`
}

// CodeMotion 描述单段自定义 HyperFrames HTML/CSS/GSAP 代码动效。
type CodeMotion struct {
	HTML   string          `json:"html"`
	CSS    string          `json:"css,omitempty"`
	Script string          `json:"script,omitempty"`
	FPS    int             `json:"fps,omitempty"`
	Media  []CodeMediaSlot `json:"media,omitempty"`
}

// Shot 的入点和出点均是素材内的毫秒位置，主轨顺序由数组决定。
type Shot struct {
	Kind      string      `json:"kind"`
	AssetID   uint64      `json:"asset_id"`
	InMS      int64       `json:"in_ms"`
	OutMS     int64       `json:"out_ms"`
	Title     string      `json:"title"`
	Subtitle  string      `json:"subtitle"`
	Voiceover string      `json:"voiceover"`
	Prompt    string      `json:"prompt"`
	Style     string      `json:"style"`
	Accent    string      `json:"accent"`
	Code      *CodeMotion `json:"code,omitempty"`
}

// Validate 验证输入上限、素材清单和切点顺序，避免无效输入触发上传或计费。
func (i Input) Validate() error {
	switch {
	case !slices.Contains([]string{"topic", "reference", "novel"}, i.Mode):
		return ErrInvalidInput
	case !slices.Contains([]string{"9:16", "16:9", "1:1"}, i.Ratio):
		return ErrInvalidInput
	case i.DurationMS < 1000 || i.DurationMS > drama.MaxTimelineMS:
		return ErrInvalidInput
	case len(i.Reference) > MaxReferenceBytes || i.Mode != "reference" && len(i.Reference) > 0:
		return ErrInvalidInput
	case i.Mode == "reference" && len(i.Reference) == 0 && strings.TrimSpace(i.Notes) == "" && len(i.CutsMS) == 0:
		return ErrInvalidInput
	case i.Mode != "reference" && strings.TrimSpace(i.Topic) == "":
		return ErrInvalidInput
	case utf8.RuneCountInString(i.Topic) > 40000 || utf8.RuneCountInString(i.Notes) > 24000:
		return ErrInvalidInput
	case len(i.CutsMS) > 1000 || !slices.IsSorted(i.CutsMS) || len(i.CutsMS) > 0 && i.CutsMS[0] < 0:
		return ErrInvalidInput
	case len(i.PausesMS) > 1000 || !slices.IsSorted(i.PausesMS) || len(i.PausesMS) > 0 && i.PausesMS[0] < 0:
		return ErrInvalidInput
	case len(i.Transcript) > MaxTranscriptSegments:
		return ErrInvalidInput
	case len(i.Assets) > MaxAssets:
		return ErrInvalidInput
	}
	seen := make(map[uint64]bool, len(i.Assets))
	remaining := maxPreviewBytes
	if len(i.ReferenceFrames) > 0 && (len(i.Reference) == 0 || len(i.ReferenceFrames) > maxReferenceFrames || !validFrames(i.ReferenceFrames, &remaining)) {
		return ErrInvalidInput
	}
	for _, asset := range i.Assets {
		if seen[asset.ID] || !asset.valid() || !asset.validPreviews(&remaining) {
			return ErrInvalidInput
		}
		seen[asset.ID] = true
	}
	return nil
}

func (a Asset) valid() bool {
	if a.ID == 0 || utf8.RuneCountInString(a.Name) > 512 || a.DurationMS < 0 {
		return false
	}
	if a.Kind != drama.MediaImage && (a.Kind != drama.MediaVideo || a.DurationMS < drama.MinClipMS) {
		return false
	}
	if len(a.Shots) > MaxIndexedShots {
		return false
	}
	for _, sh := range a.Shots {
		if a.Kind != drama.MediaVideo || sh.InMS < 0 || sh.OutMS <= sh.InMS || sh.OutMS > a.DurationMS {
			return false
		}
	}
	return true
}

// Validate 在输出边界重新校验模型返回的素材编号、裁剪区间与总时长。
func (p Plan) Validate(input Input) error {
	if len(p.Shots) == 0 || len(p.Shots) > MaxShots {
		return ErrInvalidPlan
	}
	for _, s := range []string{p.Analysis, p.Script, p.Body} {
		if strings.TrimSpace(s) == "" || utf8.RuneCountInString(s) > 40000 {
			return ErrInvalidPlan
		}
	}
	assets := make(map[uint64]Asset, len(input.Assets))
	for _, asset := range input.Assets {
		assets[asset.ID] = asset
	}
	var total int64
	for _, shot := range p.Shots {
		if input.AutoCut && shot.Kind == "generate" || !shot.validFields() || !shot.validRange(assets) {
			return ErrInvalidPlan
		}
		total += shot.OutMS - shot.InMS
	}
	if total != input.DurationMS {
		return ErrInvalidPlan
	}
	return nil
}

func (s Shot) validFields() bool {
	return slices.Contains([]string{"title", "quote", "stats"}, s.Style) && accentPattern.MatchString(s.Accent) &&
		utf8.RuneCountInString(s.Title) <= 60 && utf8.RuneCountInString(s.Subtitle) <= 120 &&
		utf8.RuneCountInString(s.Voiceover) <= 2000 && utf8.RuneCountInString(s.Prompt) <= 4000
}

func (s Shot) validRange(assets map[uint64]Asset) bool {
	if s.InMS < 0 || s.OutMS <= s.InMS || s.OutMS-s.InMS < drama.MinClipMS || s.OutMS-s.InMS > drama.MaxTimelineMS {
		return false
	}
	if s.Kind == "asset" {
		a, ok := assets[s.AssetID]
		if !ok || s.AssetID == 0 {
			return false
		}
		if a.Kind == drama.MediaImage {
			return s.InMS == 0 && s.OutMS <= drama.MaxImageMS
		}
		return a.Kind == drama.MediaVideo && s.OutMS <= a.DurationMS
	}
	if s.AssetID != 0 || s.InMS != 0 || s.OutMS > 60000 {
		return false
	}
	switch s.Kind {
	case "motion":
		return strings.TrimSpace(s.Title) != ""
	case "generate":
		return strings.TrimSpace(s.Prompt) != ""
	default:
		return false
	}
}
