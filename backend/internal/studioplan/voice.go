package studioplan

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"video-canvas/internal/pkg/outbound"
)

const (
	defaultVoiceModel = "gpt-4o-mini-tts"
	speechPath        = "/audio/speech"
	// 2000 字中文在常规语速下可达数分钟，独立于文本模型响应的大小限制。
	voiceBytes = 16 << 20
)

// Speech 合成用户确认的配音文本，返回 MP3。上传素材时由存储服务继续校验格式与时长。
func (c *Client) Speech(ctx context.Context, text, voice string) ([]byte, error) {
	text = strings.TrimSpace(text)
	if text == "" || utf8.RuneCountInString(text) > 2000 || !slices.Contains([]string{"alloy", "echo", "nova"}, voice) {
		return nil, ErrInvalidInput
	}
	if c == nil || !c.configured() {
		return nil, ErrUnavailable
	}
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 2*time.Minute)
	defer cancel()
	payload, err := json.Marshal(map[string]string{
		"model": c.config.VoiceModel, "input": text, "voice": voice, "response_format": "mp3",
	})
	if err != nil {
		return nil, ErrInvalidInput
	}
	audio, err := c.call(ctx, http.MethodPost, speechPath, "application/json", bytes.NewReader(payload), len(payload))
	if err != nil {
		return nil, err
	}
	// 兼容带 ID3 和直接以 MPEG Layer III 音频帧开头的 MP3，拒绝 HTTP 200 中的错误正文。
	if len(audio) < 4 || (!bytes.HasPrefix(audio, []byte("ID3")) && (audio[0] != 0xff || audio[1]&0xe6 != 0xe2)) {
		return nil, ErrUnavailable
	}
	return audio, nil
}
