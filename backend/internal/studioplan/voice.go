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

// Speech 合成用户确认的配音文本，返回 MP3 或 WAV（兼容 MiMo 等独立 TTS 端点）。上传素材时由存储服务继续校验格式与时长。
func (c *Client) Speech(ctx context.Context, text, voice string) ([]byte, error) {
	text = strings.TrimSpace(text)
	if c == nil {
		return nil, ErrUnavailable
	}
	allowedVoice := slices.Contains([]string{"alloy", "echo", "nova"}, voice) || (c.config.TTSVoice != "" && voice == c.config.TTSVoice)
	if text == "" || utf8.RuneCountInString(text) > 2000 || !allowedVoice {
		return nil, ErrInvalidInput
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
	format := c.ttsFormat(modelName)
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 2*time.Minute)
	defer cancel()
	payload, err := json.Marshal(map[string]string{
		"model": modelName, "input": text, "voice": actualVoice, "response_format": format,
	})
	if err != nil {
		return nil, ErrInvalidInput
	}
	audio, err := c.callAt(ctx, base, key, http.MethodPost, speechPath, "application/json", bytes.NewReader(payload), len(payload), voiceBytes)
	if err != nil {
		return nil, err
	}
	// 兼容带 ID3、直接以 MPEG Layer III 音频帧开头的 MP3，以及 MiMo 等独立 TTS 网关返回的 WAV。
	isMP3 := len(audio) >= 4 && (bytes.HasPrefix(audio, []byte("ID3")) || (audio[0] == 0xff && audio[1]&0xe6 == 0xe2))
	isWAV := (format == "wav" || c.config.TTSBaseURL != "") && len(audio) >= 12 && bytes.HasPrefix(audio, []byte("RIFF")) && bytes.Equal(audio[8:12], []byte("WAVE"))
	if !isMP3 && !isWAV {
		return nil, ErrUnavailable
	}
	return audio, nil
}

func (c *Client) ttsFormat(modelName string) string {
	switch c.config.TTSFormat {
	case "wav", "mp3":
		return c.config.TTSFormat
	}
	if strings.Contains(strings.ToLower(modelName), "mimo") {
		return "wav"
	}
	return "mp3"
}
