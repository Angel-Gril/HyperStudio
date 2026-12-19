package studioplan

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"video-canvas/internal/pkg/outbound"
)

const (
	defaultASRModel = "whisper-1"
	asrPath         = "/audio/transcriptions"
	maxASRBytes     = 24 << 20
)

// ASREnabled 报告是否已配置独立的语音转写端点（如 OpenAI Whisper / 千问 ASR 兼容接口）。
func (c *Client) ASREnabled() bool {
	if c == nil {
		return false
	}
	return validEndpoint(c.asrEndpoint()) && c.config.ASRModel != ""
}

func (c *Client) asrEndpoint() (string, string) {
	base := c.config.ASRBaseURL
	if base == "" {
		base = c.config.BaseURL
	}
	key := c.config.ASRAPIKey
	if key == "" {
		key = c.config.APIKey
	}
	return base, key
}

// Transcribe 将提取好的本地单声道 MP3 音频转写为带毫秒时间轴的逐字稿分段。
// 上游不返回 segments 时，退回为整段文本单条分段，便于参考片结构拆解使用。
func (c *Client) Transcribe(ctx context.Context, audio []byte) ([]TranscriptSegment, error) {
	if len(audio) == 0 || len(audio) > maxASRBytes {
		return nil, ErrInvalidInput
	}
	if !c.ASREnabled() {
		return nil, ErrUnavailable
	}
	base, key := c.asrEndpoint()
	modelName := c.config.ASRModel
	if modelName == "" {
		modelName = defaultASRModel
	}
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 2*time.Minute)
	defer cancel()

	var envelope bytes.Buffer
	writer := multipart.NewWriter(&envelope)
	for _, kv := range [][2]string{
		{"model", modelName},
		{"response_format", "verbose_json"},
		{"timestamp_granularities[]", "segment"},
	} {
		if err := writer.WriteField(kv[0], kv[1]); err != nil {
			return nil, ErrUnavailable
		}
	}
	if _, err := writer.CreateFormFile("file", "audio.mp3"); err != nil {
		return nil, ErrUnavailable
	}
	split := envelope.Len()
	if err := writer.Close(); err != nil {
		return nil, ErrUnavailable
	}
	headerFooter := envelope.Bytes()
	body := io.MultiReader(
		bytes.NewReader(headerFooter[:split]),
		bytes.NewReader(audio),
		bytes.NewReader(headerFooter[split:]),
	)
	raw, err := c.callAt(ctx, base, key, http.MethodPost, asrPath, writer.FormDataContentType(), body, len(headerFooter)+len(audio), responseLimit)
	if err != nil {
		return nil, err
	}
	return parseTranscript(raw)
}

func parseTranscript(raw []byte) ([]TranscriptSegment, error) {
	var resp struct {
		Text     string  `json:"text"`
		Duration float64 `json:"duration"`
		Segments []struct {
			Start float64 `json:"start"`
			End   float64 `json:"end"`
			Text  string  `json:"text"`
		} `json:"segments"`
	}
	if json.Unmarshal(raw, &resp) != nil {
		return nil, ErrUnavailable
	}
	out := make([]TranscriptSegment, 0, len(resp.Segments))
	for _, seg := range resp.Segments {
		text := trimRunes(seg.Text, 500)
		if text == "" {
			continue
		}
		startMS := max(0, int64(seg.Start*1000+0.5))
		endMS := max(startMS, int64(seg.End*1000+0.5))
		out = append(out, TranscriptSegment{StartMS: startMS, EndMS: endMS, Text: text})
		if len(out) >= MaxTranscriptSegments {
			break
		}
	}
	if len(out) == 0 {
		if text := trimRunes(resp.Text, 4000); text != "" {
			endMS := max(0, int64(resp.Duration*1000+0.5))
			out = append(out, TranscriptSegment{StartMS: 0, EndMS: endMS, Text: text})
		}
	}
	return out, nil
}

func trimRunes(raw string, limit int) string {
	s := strings.TrimSpace(raw)
	if s == "" || utf8.RuneCountInString(s) <= limit {
		return s
	}
	return string([]rune(s)[:limit])
}
