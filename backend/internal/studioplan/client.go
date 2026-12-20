package studioplan

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"video-canvas/internal/pkg/outbound"
)

const (
	defaultBaseURL = "https://api.openai.com/v1"
	defaultModel   = "gpt-6.3-astra"
	responseLimit  = 4 << 20
)

var errFilesUnsupported = errors.New("网关不支持文件上传")

var fileIDPattern = regexp.MustCompile(`^file[-_][A-Za-z0-9_-]{1,160}$`)

// Config 来自服务端的固定配置，BaseURL 包含 /v1，不接受用户请求传入的地址。
// Vision / ASR / TTS 为可选独立端点，留空时按需回退到主模型或停用对应增强能力。
type Config struct {
	APIKey        string
	BaseURL       string
	Model         string
	VoiceModel    string
	VisionAPIKey  string
	VisionBaseURL string
	VisionModel   string
	VisionAPI     string // responses（默认）或 chat_completions（兼容千问等网关）
	ASRAPIKey     string
	ASRBaseURL    string
	ASRModel      string
	TTSAPIKey     string
	TTSBaseURL    string
	TTSModel      string
	TTSVoice      string
	TTSFormat     string // mp3（默认）或 wav（MiMo TTS 等模型自动默认 wav）
}

// Client 通过 Responses API 规划视频，使用独立文件上传授权和视频读取工具。
type Client struct {
	http             *http.Client
	config           Config
	filesUnsupported atomic.Bool
}

// New 创建剪辑规划客户端，禁止跟随重定向以免上传内容和密钥被转发给其他站点。
func New(cfg Config) *Client {
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if cfg.BaseURL == "" {
		cfg.BaseURL = defaultBaseURL
	}
	cfg.APIKey = strings.TrimSpace(cfg.APIKey)
	cfg.Model = strings.TrimSpace(cfg.Model)
	if cfg.Model == "" {
		cfg.Model = defaultModel
	}
	cfg.VoiceModel = strings.TrimSpace(cfg.VoiceModel)
	if cfg.VoiceModel == "" {
		cfg.VoiceModel = defaultVoiceModel
	}
	cfg.VisionAPIKey = strings.TrimSpace(cfg.VisionAPIKey)
	cfg.VisionBaseURL = strings.TrimRight(strings.TrimSpace(cfg.VisionBaseURL), "/")
	cfg.VisionModel = strings.TrimSpace(cfg.VisionModel)
	cfg.VisionAPI = strings.ToLower(strings.TrimSpace(cfg.VisionAPI))
	cfg.ASRAPIKey = strings.TrimSpace(cfg.ASRAPIKey)
	cfg.ASRBaseURL = strings.TrimRight(strings.TrimSpace(cfg.ASRBaseURL), "/")
	cfg.ASRModel = strings.TrimSpace(cfg.ASRModel)
	cfg.TTSAPIKey = strings.TrimSpace(cfg.TTSAPIKey)
	cfg.TTSBaseURL = strings.TrimRight(strings.TrimSpace(cfg.TTSBaseURL), "/")
	cfg.TTSModel = strings.TrimSpace(cfg.TTSModel)
	cfg.TTSVoice = strings.TrimSpace(cfg.TTSVoice)
	cfg.TTSFormat = strings.ToLower(strings.TrimSpace(cfg.TTSFormat))
	client := outbound.Client("studio.plan", nil)
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{http: client, config: cfg}
}

// Plan 先校验输入，再发送单次规划请求。上传过原片的任务无论成败都负责在上游清理。
func (c *Client) Plan(ctx context.Context, input Input) (plan Plan, err error) {
	if err = input.Validate(); err != nil {
		return Plan{}, err
	}
	if c == nil || !c.configured() {
		return Plan{}, ErrUnavailable
	}
	// 上传和模型调用共用期限。调用方断开时也要清除已经产生的远端文件。
	ctx, cancel := context.WithTimeout(outbound.WithPrivateURL(ctx), 4*time.Minute)
	defer cancel()
	var id string
	if len(input.Reference) != 0 {
		id, err = c.referenceID(ctx, input)
		if err != nil {
			return Plan{}, err
		}
	}
	if id != "" {
		defer func() {
			if !c.remove(ctx, id) {
				err = errors.Join(ErrCleanup, err)
			}
		}()
	}
	payload, err := requestBody(input, c.config.Model, id)
	if err != nil {
		return Plan{}, ErrInvalidInput
	}
	data, err := c.call(ctx, http.MethodPost, "/responses", "application/json", bytes.NewReader(payload), len(payload))
	if err != nil {
		return Plan{}, err
	}
	return decodePlan(data, input, id != "")
}

// referenceID 只缓存网关明确不支持上传的响应。无参考帧时不能悄悄丢弃用户选择的原片。
func (c *Client) referenceID(ctx context.Context, input Input) (string, error) {
	if !c.filesUnsupported.Load() {
		id, err := c.upload(ctx, input.Reference)
		if !errors.Is(err, errFilesUnsupported) {
			return id, err
		}
		c.filesUnsupported.Store(true)
	}
	if len(input.ReferenceFrames) == 0 {
		return "", ErrUnavailable
	}
	return "", nil
}

func validEndpoint(baseURL, apiKey string) bool {
	u, err := url.Parse(baseURL)
	return err == nil && apiKey != "" && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" &&
		(u.Scheme == "https" || u.Scheme == "http")
}

func (c *Client) configured() bool {
	return validEndpoint(c.config.BaseURL, c.config.APIKey)
}

// call 只向主配置中的站点发请求。上游原始响应和 URL 不进入用户错误或负载日志。
func (c *Client) call(ctx context.Context, method, path, contentType string, body io.Reader, length int) ([]byte, error) {
	limit := responseLimit
	if path == speechPath {
		limit = voiceBytes
	}
	return c.callAt(ctx, c.config.BaseURL, c.config.APIKey, method, path, contentType, body, length, limit)
}

// callAt 向经过校验的固定服务端端点发请求，统一处理大小上限与脱敏错误。
func (c *Client) callAt(ctx context.Context, baseURL, apiKey, method, path, contentType string, body io.Reader, length, limit int) ([]byte, error) {
	if !validEndpoint(baseURL, apiKey) {
		return nil, ErrUnavailable
	}
	req, err := http.NewRequestWithContext(ctx, method, baseURL+path, body)
	if err != nil {
		return nil, ErrUnavailable
	}
	req.ContentLength = int64(length)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, ErrUnavailable
	}
	defer resp.Body.Close()
	if method == http.MethodDelete && resp.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if path == "/files" && method == http.MethodPost {
		switch resp.StatusCode {
		case http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusNotImplemented:
			return nil, errFilesUnsupported
		}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, ErrUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, int64(limit)+1))
	if err != nil || len(data) > limit {
		return nil, ErrUnavailable
	}
	return data, nil
}

// upload 用固定文件名避免暴露原文件名；过期时间兜底处理上游已接收但本端未拿到文件编号的情形。
func (c *Client) upload(ctx context.Context, video []byte) (string, error) {
	var envelope bytes.Buffer
	writer := multipart.NewWriter(&envelope)
	for key, value := range map[string]string{"purpose": "user_data", "expires_after[anchor]": "created_at", "expires_after[seconds]": "3600"} {
		if err := writer.WriteField(key, value); err != nil {
			return "", ErrUnavailable
		}
	}
	if _, err := writer.CreateFormFile("file", "reference.mp4"); err != nil {
		return "", ErrUnavailable
	}
	// 只构造 multipart 外壳，避免在内存里额外复制整个原片。
	split := envelope.Len()
	if err := writer.Close(); err != nil {
		return "", ErrUnavailable
	}
	data := envelope.Bytes()
	body := io.MultiReader(bytes.NewReader(data[:split]), bytes.NewReader(video), bytes.NewReader(data[split:]))
	resp, err := c.call(ctx, http.MethodPost, "/files", writer.FormDataContentType(), body, len(data)+len(video))
	if err != nil {
		return "", err
	}
	var file struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(resp, &file) != nil || !fileIDPattern.MatchString(file.ID) {
		return "", ErrUnavailable
	}
	return file.ID, nil
}

// remove 独立限定清理时间，文件已过期也视为清理成功。
func (c *Client) remove(ctx context.Context, id string) bool {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	data, err := c.call(ctx, http.MethodDelete, "/files/"+id, "", nil, 0)
	if err != nil {
		return false
	}
	if len(data) == 0 {
		return true
	}
	var result struct {
		Deleted bool `json:"deleted"`
	}
	return json.Unmarshal(data, &result) == nil && result.Deleted
}
