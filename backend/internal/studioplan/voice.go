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

// TTSEnabled 返回当前配置是否具备独立语音合成端点或主端点配音能力。
func (c *Client) TTSEnabled() bool {
	if c == nil {
		return false
	}
	if c.config.TTSBaseURL != "" || c.config.TTSAPIKey != "" {
		return validEndpoint(c.ttsEndpoint())
	}
	return c.configured()
}

func (c *Client) ttsEndpoint() (string, string) {
	base := c.config.TTSBaseURL
	if base == "" {
		base = c.config.BaseURL
	}
	key := c.config.TTSAPIKey
	if key == "" {
		key = c.config.APIKey
	}
	return base, key
}

// Speech 合成用户确认的配音文本，返回 MP3（独立 TTS 端点亦兼容 WAV）。上传素材时由存储服务继续校验格式与时长。
func (c *Client) Speech(ctx context.Context, text, voice string) ([]byte, error) {
	text = strings.TrimSpace(text)
	if text == "" || utf8.RuneCountInString(text) > 2000 || !slices.Contains([]string{"alloy", "echo", "nova"}, voice) {
		return nil, ErrInvalidInput
	}
	if c == nil {
		return nil, ErrUnavailable
	}
	base, key := c.ttsEndpoint()
	if !validEndpoint(base, key) {
		return nil, ErrUnavailable
	}
	modelName := c.config.TTSModel
	if modelName == "" {
		modelName = c.config.VoiceModel
	}
	actualVoice := voice
	if c.config.TTSVoice != "" {
		actualVoice = c.config.TTSVoice
	}
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 2*time.Minute)
	defer cancel()
	payload, err := json.Marshal(map[string]string{
		"model": modelName, "input": text, "voice": actualVoice, "response_format": "mp3",
	})
	if err != nil {
		return nil, ErrInvalidInput
	}
	audio, err := c.callAt(ctx, base, key, http.MethodPost, speechPath, "application/json", bytes.NewReader(payload), len(payload), voiceBytes)
	if err != nil {
		return nil, err
	}
	// 兼容带 ID3、直接以 MPEG Layer III 音频帧开头的 MP3，以及部分独立 TTS 网关返回的 WAV。
	isMP3 := len(audio) >= 4 && (bytes.HasPrefix(audio, []byte("ID3")) || (audio[0] == 0xff && audio[1]&0xe6 == 0xe2))
	isWAV := c.config.TTSBaseURL != "" && len(audio) >= 12 && bytes.HasPrefix(audio, []byte("RIFF")) && bytes.Equal(audio[8:12], []byte("WAVE"))
	if !isMP3 && !isWAV {
		return nil, ErrUnavailable
	}
	return audio, nil
}
