package studioplan

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"video-canvas/internal/pkg/outbound"
)

const (
	shotDescribeBatchSize = 6
	maxStyleReferences    = 5
)

// ShotFrame 是单个待打标镜头的区间与中点缩略图。
type ShotFrame struct {
	Index int
	InMS  int64
	OutMS int64
	JPEG  []byte
}

// ShotMeta 是视觉模型对单个镜头产出的结构化语义描述。
type ShotMeta struct {
	Index    int      `json:"index"`
	InMS     int64    `json:"in_ms"`
	OutMS    int64    `json:"out_ms"`
	ShotType string   `json:"shot_type"`
	Subject  string   `json:"subject"`
	Mood     string   `json:"mood"`
	Summary  string   `json:"summary"`
	Tags     []string `json:"tags"`
}

// ReferenceSample 封装单条参考视频的结构化节奏特征、可选逐字稿与关键帧，用于多片横向归纳。
type ReferenceSample struct {
	Name          string              `json:"name"`
	DurationMS    int64               `json:"duration_ms"`
	ShotCount     int                 `json:"shot_count"`
	AvgShotMS     int64               `json:"avg_shot_ms"`
	OpeningShotMS int64               `json:"opening_shot_ms"`
	CutsMS        []int64             `json:"cuts_ms,omitempty"`
	PausesMS      []int64             `json:"pauses_ms,omitempty"`
	Transcript    []TranscriptSegment `json:"transcript,omitempty"`
	Frames        []Preview           `json:"-"`
}

// StylePlaybook 是多条参考片横向归纳出的可复用剪辑方法论模板。
type StylePlaybook struct {
	Title          string `json:"title"`
	CommonPatterns string `json:"common_patterns"`
	PacingRules    string `json:"pacing_rules"`
	NarrativeArc   string `json:"narrative_arc"`
	VoiceoverStyle string `json:"voiceover_style"`
	EditingNotes   string `json:"editing_notes"`
}

func (c *Client) visionEndpoint() (baseURL, apiKey, modelName, apiMode string) {
	baseURL = c.config.VisionBaseURL
	if baseURL == "" {
		baseURL = c.config.BaseURL
	}
	apiKey = c.config.VisionAPIKey
	if apiKey == "" {
		apiKey = c.config.APIKey
	}
	modelName = c.config.VisionModel
	if modelName == "" {
		modelName = c.config.Model
	}
	apiMode = c.config.VisionAPI
	if apiMode == "" {
		apiMode = "responses"
	}
	return baseURL, apiKey, modelName, apiMode
}

const shotDescribeInstructions = `你是一名纪录片素材整理师。根据提供的每个镜头中点截帧与起止时间，为每个镜头输出简洁准确的中文语义标签，供后续 AI 剪辑师按叙事逻辑挑镜。
- shot_type 填写景别或运动（如：航拍全景、大远景、全景、中景、近景、特写、延时、跟拍），不超过 16 字。
- subject 填写核心画面主体（如：雪地金丝猴群、晨雾森林、极光夜空、冰川裂缝），不超过 40 字。
- mood 填写光线与氛围情绪（如：温暖治愈、苍凉孤寂、紧张肃穆、壮阔震撼），不超过 24 字。
- summary 用一句话描述画面内容与动态趋势，不超过 120 字；不得编造截帧中看不到的剧情。
- tags 给出 1 到 4 个短关键词。
- 输出数组顺序与长度必须严格与输入 index 一一对应。`

// DescribeShots 按每批最多 6 帧调用视觉模型为长视频切出的镜头打标，兼容 Responses 与 Chat Completions 网关。
func (c *Client) DescribeShots(ctx context.Context, frames []ShotFrame) ([]ShotMeta, error) {
	if len(frames) == 0 {
		return []ShotMeta{}, nil
	}
	if c == nil {
		return nil, ErrUnavailable
	}
	baseURL, apiKey, modelName, apiMode := c.visionEndpoint()
	if !validEndpoint(baseURL, apiKey) {
		return nil, ErrUnavailable
	}
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 4*time.Minute)
	defer cancel()

	out := make([]ShotMeta, 0, len(frames))
	for start := 0; start < len(frames); start += shotDescribeBatchSize {
		end := min(start+shotDescribeBatchSize, len(frames))
		batch := frames[start:end]
		described, err := c.describeShotBatch(ctx, baseURL, apiKey, modelName, apiMode, batch)
		if err != nil {
			// 单批失败时保留本批时间码兜底，避免整条长视频拆镜结果全部丢失。
			for _, f := range batch {
				out = append(out, ShotMeta{Index: f.Index, InMS: f.InMS, OutMS: f.OutMS, Tags: []string{}})
			}
			continue
		}
		out = append(out, described...)
	}
	return out, nil
}

func shotBatchSchema() object {
	text := object{"type": "string"}
	item := strictObject(object{
		"index":     object{"type": "integer"},
		"shot_type": text,
		"subject":   text,
		"mood":      text,
		"summary":   text,
		"tags":      object{"type": "array", "items": text, "maxItems": 6},
	})
	return strictObject(object{
		"shots": object{"type": "array", "items": item, "minItems": 1, "maxItems": shotDescribeBatchSize},
	})
}

func (c *Client) describeShotBatch(ctx context.Context, baseURL, apiKey, modelName, apiMode string, batch []ShotFrame) ([]ShotMeta, error) {
	var text string
	var err error
	if apiMode == "chat_completions" {
		text, err = c.callChatVision(ctx, baseURL, apiKey, modelName, shotDescribeInstructions, batch)
	} else {
		text, err = c.callResponsesVision(ctx, baseURL, apiKey, modelName, batch)
	}
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Shots []ShotMeta `json:"shots"`
	}
	if err = json.Unmarshal([]byte(stripJSONFence(text)), &parsed); err != nil {
		return nil, ErrInvalidPlan
	}
	byIdx := make(map[int]ShotMeta, len(parsed.Shots))
	for _, s := range parsed.Shots {
		byIdx[s.Index] = s
	}
	out := make([]ShotMeta, 0, len(batch))
	for _, f := range batch {
		m := byIdx[f.Index]
		tags := make([]string, 0, len(m.Tags))
		for _, t := range m.Tags {
			if clean := trimRunes(t, 24); clean != "" && len(tags) < 6 {
				tags = append(tags, clean)
			}
		}
		out = append(out, ShotMeta{
			Index:    f.Index,
			InMS:     f.InMS,
			OutMS:    f.OutMS,
			ShotType: trimRunes(m.ShotType, 32),
			Subject:  trimRunes(m.Subject, 120),
			Mood:     trimRunes(m.Mood, 64),
			Summary:  trimRunes(m.Summary, 500),
			Tags:     tags,
		})
	}
	return out, nil
}

func (c *Client) callResponsesVision(ctx context.Context, baseURL, apiKey, modelName string, batch []ShotFrame) (string, error) {
	content := []object{{"type": "input_text", "text": "请依次标注以下镜头的景别、主体、氛围、一句话描述与标签："}}
	for _, f := range batch {
		label := "index=" + strconv.Itoa(f.Index) + ", in_ms=" + strconv.FormatInt(f.InMS, 10) + ", out_ms=" + strconv.FormatInt(f.OutMS, 10)
		content = appendPreview(content, label, f.JPEG)
	}
	payload, err := json.Marshal(object{
		"model":        modelName,
		"store":        false,
		"stream":       true,
		"instructions": shotDescribeInstructions,
		"text":         object{"format": object{"name": "shot_catalog", "type": "json_schema", "strict": true, "schema": shotBatchSchema()}},
		"input":        []object{{"role": "user", "content": content}},
	})
	if err != nil {
		return "", ErrInvalidInput
	}
	raw, err := c.callAt(ctx, baseURL, apiKey, http.MethodPost, "/responses", "application/json", bytes.NewReader(payload), len(payload), responseLimit)
	if err != nil {
		return "", err
	}
	return extractResponsesText(raw)
}

func (c *Client) callChatVision(ctx context.Context, baseURL, apiKey, modelName, sysPrompt string, batch []ShotFrame) (string, error) {
	parts := []object{{"type": "text", "text": "请以严格 JSON {\"shots\":[{\"index\":0,\"shot_type\":\"\",\"subject\":\"\",\"mood\":\"\",\"summary\":\"\",\"tags\":[]}]} 返回以下镜头标签："}}
	for _, f := range batch {
		label := "index=" + strconv.Itoa(f.Index) + ", in_ms=" + strconv.FormatInt(f.InMS, 10) + ", out_ms=" + strconv.FormatInt(f.OutMS, 10)
		parts = append(parts,
			object{"type": "text", "text": label},
			object{"type": "image_url", "image_url": object{"url": "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(f.JPEG)}},
		)
	}
	payload, err := json.Marshal(object{
		"model":           modelName,
		"stream":          false,
		"response_format": object{"type": "json_object"},
		"messages": []object{
			{"role": "system", "content": sysPrompt},
			{"role": "user", "content": parts},
		},
	})
	if err != nil {
		return "", ErrInvalidInput
	}
	raw, err := c.callAt(ctx, baseURL, apiKey, http.MethodPost, "/chat/completions", "application/json", bytes.NewReader(payload), len(payload), responseLimit)
	if err != nil {
		return "", err
	}
	var resp struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(raw, &resp) != nil || len(resp.Choices) == 0 {
		return "", ErrInvalidPlan
	}
	return resp.Choices[0].Message.Content, nil
}

const synthesizeInstructions = `你是一名资深纪录片与短视频总剪辑师。用户提供了多条同类型爆款参考视频的切点节奏、音频停顿、可选旁白逐字稿和代表性截帧。
请横向对比它们的共通剪辑规律，提炼出一套可直接复用的剪辑方法论（Style Playbook）：
- title：方法论模板标题（不超过 60 字），例如「自然纪录片 30 秒奇观叙事公式」。
- common_patterns：多条参考片在开篇钩子、景别组合（航拍→中景→特写）、视觉反差与主题推进上的共通规律。
- pacing_rules：基于真实 cuts_ms / avg_shot_ms / pauses_ms 总结的镜头时长分布、开篇首镜长度、转折停顿与高潮提速节奏。
- narrative_arc：分阶段叙事弧线（如 0–3s 悬念建立 → 3–12s 生存困境 → 12–22s 细节转折 → 22–30s 宏观升华）。
- voiceover_style：旁白与字幕写法（若未提供逐字稿，请注明基于画面节奏与音频停顿推断，禁止编造未听到的原片台词）。
- editing_notes：一段结构紧凑、可直接粘贴到「AI 剪辑工作室 → 结构模板与剪辑要求」中指导后续自动分镜的可执行指令。`

// SynthesizeStyle 横向分析 2 至 5 条参考视频的节奏、音频停顿、转写与关键帧，产出可复用的剪辑方法论模板。
func (c *Client) SynthesizeStyle(ctx context.Context, topic string, refs []ReferenceSample) (StylePlaybook, error) {
	if len(refs) < 2 || len(refs) > maxStyleReferences {
		return StylePlaybook{}, ErrInvalidInput
	}
	if c == nil || !c.configured() {
		return StylePlaybook{}, ErrUnavailable
	}
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 4*time.Minute)
	defer cancel()

	metaJSON, err := json.Marshal(map[string]any{
		"topic":      trimRunes(topic, 2000),
		"references": refs,
	})
	if err != nil {
		return StylePlaybook{}, ErrInvalidInput
	}
	content := []object{{"type": "input_text", "text": string(metaJSON)}}
	for idx, ref := range refs {
		// 控制单次总图片数不超过 12 张，兼顾多片覆盖与响应稳定性。
		limit := max(2, 12/len(refs))
		for _, frame := range ref.Frames[:min(len(ref.Frames), limit)] {
			label := "参考片#" + strconv.Itoa(idx+1) + "（" + trimRunes(ref.Name, 60) + "），at_ms=" + strconv.FormatInt(frame.AtMS, 10)
			content = appendPreview(content, label, frame.JPEG)
		}
	}

	textProp := object{"type": "string"}
	schema := strictObject(object{
		"title":           textProp,
		"common_patterns": textProp,
		"pacing_rules":    textProp,
		"narrative_arc":   textProp,
		"voiceover_style": textProp,
		"editing_notes":   textProp,
	})
	payload, err := json.Marshal(object{
		"model":        c.config.Model,
		"store":        false,
		"stream":       true,
		"instructions": synthesizeInstructions,
		"text":         object{"format": object{"name": "style_playbook", "type": "json_schema", "strict": true, "schema": schema}},
		"input":        []object{{"role": "user", "content": content}},
	})
	if err != nil {
		return StylePlaybook{}, ErrInvalidInput
	}
	raw, err := c.call(ctx, http.MethodPost, "/responses", "application/json", bytes.NewReader(payload), len(payload))
	if err != nil {
		return StylePlaybook{}, err
	}
	text, err := extractResponsesText(raw)
	if err != nil {
		return StylePlaybook{}, err
	}
	var out StylePlaybook
	dec := json.NewDecoder(strings.NewReader(text))
	dec.DisallowUnknownFields()
	if dec.Decode(&out) != nil || dec.Decode(new(any)) != io.EOF {
		return StylePlaybook{}, ErrInvalidPlan
	}
	out.Title = trimRunes(out.Title, 120)
	if out.Title == "" || strings.TrimSpace(out.EditingNotes) == "" {
		return StylePlaybook{}, ErrInvalidPlan
	}
	return out, nil
}

// extractResponsesText 统一从 JSON 或 SSE 完成事件中取出完整模型输出文本。
func extractResponsesText(data []byte) (string, error) {
	data = bytes.TrimSpace(data)
	if !bytes.HasPrefix(data, []byte("{")) {
		data = completedResponse(data)
	}
	var response struct {
		Status string       `json:"status"`
		Output []outputItem `json:"output"`
	}
	if json.Unmarshal(data, &response) != nil || response.Status != "completed" {
		return "", ErrInvalidPlan
	}
	var text strings.Builder
	for _, item := range response.Output {
		if item.Type != "message" {
			continue
		}
		for _, content := range item.Content {
			if content.Type == "refusal" {
				return "", ErrInvalidPlan
			}
			if content.Type == "output_text" {
				text.WriteString(content.Text)
			}
		}
	}
	if strings.TrimSpace(text.String()) == "" {
		return "", ErrInvalidPlan
	}
	return text.String(), nil
}

func stripJSONFence(s string) string {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "```") {
		if idx := strings.Index(s, "\n"); idx >= 0 {
			s = s[idx+1:]
		}
		s = strings.TrimSuffix(strings.TrimSpace(s), "```")
	}
	return strings.TrimSpace(s)
}
