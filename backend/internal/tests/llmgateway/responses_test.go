package llmgateway_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"video-canvas/internal/llmgateway"
)

func TestToResponses_TranslatesMessagesToolsAndImages(t *testing.T) {
	openAIBody := []byte(`{
		"model":"gpt-6.3-astra",
		"stream":true,
		"max_tokens":2048,
		"messages":[
			{"role":"system","content":"你是小镜"},
			{"role":"user","content":[{"type":"text","text":"看看图"},{"type":"image_url","image_url":{"url":"https://example.com/a.png"}}]},
			{"role":"assistant","content":"","tool_calls":[{"id":"call_1","type":"function","function":{"name":"studio_search_shots","arguments":"{\"q\":\"雪山\"}"}}]},
			{"role":"tool","tool_call_id":"call_1","content":"{\"count\":1}"}
		],
		"tools":[{"type":"function","function":{"name":"studio_search_shots","description":"搜镜头","parameters":{"type":"object"}}}],
		"tool_choice":"auto"
	}`)
	out, err := llmgateway.ToResponses(openAIBody)
	if err != nil {
		t.Fatalf("ToResponses 失败: %v", err)
	}
	var got struct {
		Model           string           `json:"model"`
		Instructions    string           `json:"instructions"`
		MaxOutputTokens int              `json:"max_output_tokens"`
		Store           bool             `json:"store"`
		Stream          bool             `json:"stream"`
		Input           []map[string]any `json:"input"`
		Tools           []map[string]any `json:"tools"`
	}
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatalf("解析失败: %v", err)
	}
	if got.Model != "gpt-6.3-astra" || got.Instructions != "你是小镜" || got.MaxOutputTokens != 2048 || got.Store || !got.Stream {
		t.Fatalf("顶层字段不符: %+v", got)
	}
	if len(got.Input) != 3 || got.Input[0]["type"] != "message" || got.Input[1]["type"] != "function_call" || got.Input[2]["type"] != "function_call_output" {
		t.Fatalf("input 序列不符: %+v", got.Input)
	}
	if len(got.Tools) != 1 || got.Tools[0]["name"] != "studio_search_shots" {
		t.Fatalf("tools 扁平化失败: %+v", got.Tools)
	}
}

func TestStreamRaw_OpenAIResponsesExplicitAndAutoFallback(t *testing.T) {
	var seenPaths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPaths = append(seenPaths, r.URL.Path)
		if r.URL.Path == "/v1/chat/completions" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"message":"本站已停用 /v1/chat/completions 接口，请改用 /v1/responses（Responses API）"}}`))
			return
		}
		if r.URL.Path != "/v1/responses" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		events := []string{
			`{"type":"response.output_text.delta","delta":"你好，"}`,
			`{"type":"response.output_text.delta","delta":"雪山镜头已找到。"}`,
			`{"type":"response.output_item.added","output_index":1,"item":{"id":"fc_1","type":"function_call","call_id":"call_42","name":"studio_search_shots"}}`,
			`{"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":1,"delta":"{\"q\":\"雪山\"}"}`,
			`{"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":120,"output_tokens":35,"input_tokens_details":{"cached_tokens":10}}}}`,
		}
		for _, ev := range events {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", ev)
			if flusher != nil {
				flusher.Flush()
			}
		}
	}))
	defer srv.Close()

	gw := llmgateway.New(llmgateway.Options{
		IPAllowed: func(net.IP) bool { return true },
	})
	rawReq := []byte(`{"messages":[{"role":"user","content":"找雪山镜头"}]}`)

	// 1. FormatOpenAI 遇到 Responses-only 400 自动回退 /v1/responses
	var sseBuf bytes.Buffer
	res, err := gw.StreamRaw(t.Context(), llmgateway.Target{
		ChannelKey:    "ch3",
		BaseURL:       srv.URL,
		APIKey:        "sk-test",
		UpstreamModel: "gpt-6.3-astra",
		Format:        llmgateway.FormatOpenAI,
	}, rawReq, llmgateway.RawLimits{}, func(llmgateway.Event) {}, func(line []byte) {
		sseBuf.Write(line)
	})
	if err != nil {
		t.Fatalf("自动回退 Responses 失败: %v", err)
	}
	if len(seenPaths) != 2 || seenPaths[0] != "/v1/chat/completions" || seenPaths[1] != "/v1/responses" {
		t.Fatalf("期望先试 chat/completions 再回退 responses，实际: %v", seenPaths)
	}
	if res.Text != "你好，雪山镜头已找到。" || len(res.ToolCalls) != 1 || res.ToolCalls[0].Name != "studio_search_shots" || res.ToolCalls[0].ID != "call_42" {
		t.Fatalf("解析结果不符: %+v", res)
	}
	if res.Usage.InputTokens != 120 || res.Usage.OutputTokens != 35 || res.Usage.CachedTokens != 10 || res.FinishReason != "tool_calls" {
		t.Fatalf("用量或结束原因不符: %+v", res)
	}
	sseStr := sseBuf.String()
	if !strings.Contains(sseStr, `"studio_search_shots"`) || !strings.Contains(sseStr, "data: [DONE]") {
		t.Fatalf("透传给 pi 的 OpenAI SSE 块不完整: %s", sseStr)
	}

	// 2. 显式 FormatOpenAIResponses 直接请求 /v1/responses
	seenPaths = nil
	res2, err := gw.StreamRaw(t.Context(), llmgateway.Target{
		ChannelKey:    "ch3",
		BaseURL:       srv.URL,
		APIKey:        "sk-test",
		UpstreamModel: "gpt-6.3-astra",
		Format:        llmgateway.FormatOpenAIResponses,
	}, rawReq, llmgateway.RawLimits{}, func(llmgateway.Event) {}, nil)
	if err != nil || len(seenPaths) != 1 || seenPaths[0] != "/v1/responses" || res2.Text != "你好，雪山镜头已找到。" {
		t.Fatalf("显式 FormatOpenAIResponses 失败: err=%v paths=%v res=%+v", err, seenPaths, res2)
	}
}
