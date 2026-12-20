package llmgateway

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

const responsesEndpoint = "/responses"

// ToResponses 把收紧后的 OpenAI Chat Completions 请求体翻译成 OpenAI Responses API 请求体。
// 支持 system/developer -> instructions、多模态图片输入、工具定义与工具调用往返，保持调用方侧协议完全透明。
func ToResponses(openAIBody []byte) ([]byte, error) {
	var in struct {
		Model       string            `json:"model"`
		Messages    []json.RawMessage `json:"messages"`
		Tools       []json.RawMessage `json:"tools"`
		ToolChoice  json.RawMessage   `json:"tool_choice"`
		MaxTokens   int               `json:"max_tokens"`
		Temperature *float64          `json:"temperature"`
		TopP        *float64          `json:"top_p"`
	}
	if err := json.Unmarshal(openAIBody, &in); err != nil {
		return nil, fmt.Errorf("%w: 请求体不是合法 JSON", ErrInvalidRequest)
	}
	if len(in.Messages) == 0 {
		return nil, fmt.Errorf("%w: messages 必须是非空数组", ErrInvalidRequest)
	}
	instructions, inputItems, err := convertChatMessagesToResponses(in.Messages)
	if err != nil {
		return nil, err
	}
	out := map[string]any{
		"model":  in.Model,
		"input":  inputItems,
		"stream": true,
		"store":  false,
	}
	if instructions != "" {
		out["instructions"] = instructions
	}
	if tools := convertChatToolsToResponses(in.Tools); len(tools) > 0 {
		out["tools"] = tools
	}
	if tc := convertChatToolChoiceToResponses(in.ToolChoice); tc != nil {
		out["tool_choice"] = tc
	}
	if in.MaxTokens > 0 {
		out["max_output_tokens"] = in.MaxTokens
	}
	if in.Temperature != nil {
		out["temperature"] = *in.Temperature
	}
	if in.TopP != nil {
		out["top_p"] = *in.TopP
	}
	return json.Marshal(out)
}

type rawChatMsg struct {
	Role       string          `json:"role"`
	Content    json.RawMessage `json:"content"`
	ToolCallID string          `json:"tool_call_id"`
	ToolCalls  []struct {
		ID       string `json:"id"`
		Function struct {
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		} `json:"function"`
	} `json:"tool_calls"`
}

func convertChatMessagesToResponses(raws []json.RawMessage) (string, []any, error) {
	var sys []string
	items := make([]any, 0, len(raws))
	for i, raw := range raws {
		var m rawChatMsg
		if err := json.Unmarshal(raw, &m); err != nil {
			return "", nil, fmt.Errorf("%w: messages[%d] 格式错误", ErrInvalidRequest, i)
		}
		switch m.Role {
		case "system", "developer":
			if txt := extractPlainText(m.Content); txt != "" {
				sys = append(sys, txt)
			}
		case "user":
			if parts := convertUserContent(m.Content); len(parts) > 0 {
				items = append(items, map[string]any{"type": "message", "role": "user", "content": parts})
			}
		case "assistant":
			items = append(items, convertAssistantToResponses(m)...)
		case "tool":
			items = append(items, convertToolResultToResponses(m)...)
		}
	}
	if len(items) == 0 {
		items = append(items, map[string]any{"type": "message", "role": "user", "content": []any{map[string]any{"type": "input_text", "text": " "}}})
	}
	return strings.Join(sys, "\n\n"), items, nil
}

func convertAssistantToResponses(m rawChatMsg) []any {
	var out []any
	if txt := extractPlainText(m.Content); txt != "" {
		out = append(out, map[string]any{
			"type": "message", "role": "assistant",
			"content": []any{map[string]any{"type": "output_text", "text": txt}},
		})
	}
	for idx, tc := range m.ToolCalls {
		callID := tc.ID
		if callID == "" {
			callID = fmt.Sprintf("call_%d", idx)
		}
		args := tc.Function.Arguments
		if args == "" {
			args = "{}"
		}
		out = append(out, map[string]any{
			"type":      "function_call",
			"call_id":   callID,
			"name":      tc.Function.Name,
			"arguments": args,
		})
	}
	return out
}

func convertToolResultToResponses(m rawChatMsg) []any {
	text, images := splitTextAndImages(m.Content)
	out := []any{map[string]any{
		"type":    "function_call_output",
		"call_id": m.ToolCallID,
		"output":  text,
	}}
	if len(images) > 0 {
		parts := make([]any, 0, len(images))
		for _, img := range images {
			parts = append(parts, map[string]any{"type": "input_image", "image_url": img})
		}
		out = append(out, map[string]any{"type": "message", "role": "user", "content": parts})
	}
	return out
}

func convertUserContent(raw json.RawMessage) []any {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		if s == "" {
			return nil
		}
		return []any{map[string]any{"type": "input_text", "text": s}}
	}
	var arr []struct {
		Type     string `json:"type"`
		Text     string `json:"text"`
		ImageURL *struct {
			URL string `json:"url"`
		} `json:"image_url"`
	}
	if json.Unmarshal(raw, &arr) != nil {
		return nil
	}
	parts := make([]any, 0, len(arr))
	for _, p := range arr {
		switch p.Type {
		case "text", "input_text":
			if p.Text != "" {
				parts = append(parts, map[string]any{"type": "input_text", "text": p.Text})
			}
		case "image_url":
			if p.ImageURL != nil && p.ImageURL.URL != "" {
				parts = append(parts, map[string]any{"type": "input_image", "image_url": p.ImageURL.URL})
			}
		}
	}
	return parts
}

func extractPlainText(raw json.RawMessage) string {
	text, _ := splitTextAndImages(raw)
	return text
}

func splitTextAndImages(raw json.RawMessage) (string, []string) {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s, nil
	}
	var arr []struct {
		Type     string `json:"type"`
		Text     string `json:"text"`
		ImageURL *struct {
			URL string `json:"url"`
		} `json:"image_url"`
	}
	if json.Unmarshal(raw, &arr) != nil {
		return "", nil
	}
	var texts, imgs []string
	for _, p := range arr {
		if p.Text != "" {
			texts = append(texts, p.Text)
		}
		if p.Type == "image_url" && p.ImageURL != nil && p.ImageURL.URL != "" {
			imgs = append(imgs, p.ImageURL.URL)
		}
	}
	return strings.Join(texts, "\n"), imgs
}

func convertChatToolsToResponses(raws []json.RawMessage) []any {
	out := make([]any, 0, len(raws))
	for _, raw := range raws {
		var t struct {
			Type     string `json:"type"`
			Function *struct {
				Name        string          `json:"name"`
				Description string          `json:"description"`
				Parameters  json.RawMessage `json:"parameters"`
			} `json:"function"`
		}
		if json.Unmarshal(raw, &t) != nil || t.Type != "function" || t.Function == nil || t.Function.Name == "" {
			continue
		}
		item := map[string]any{
			"type": "function",
			"name": t.Function.Name,
		}
		if t.Function.Description != "" {
			item["description"] = t.Function.Description
		}
		if len(t.Function.Parameters) > 0 {
			item["parameters"] = t.Function.Parameters
		}
		out = append(out, item)
	}
	return out
}

func convertChatToolChoiceToResponses(raw json.RawMessage) any {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var s string
	if json.Unmarshal(raw, &s) == nil && s != "" {
		return s
	}
	var obj struct {
		Type     string `json:"type"`
		Function *struct {
			Name string `json:"name"`
		} `json:"function"`
	}
	if json.Unmarshal(raw, &obj) == nil && obj.Type == "function" && obj.Function != nil && obj.Function.Name != "" {
		return map[string]any{"type": "function", "name": obj.Function.Name}
	}
	return nil
}

// isResponsesOnlyError 判断上游错误是否明确要求使用 OpenAI Responses API（/v1/responses）。
func isResponsesOnlyError(err error) bool {
	var ue *UpstreamError
	if !errors.As(err, &ue) {
		return false
	}
	if ue.Status != 400 && ue.Status != 404 {
		return false
	}
	low := strings.ToLower(ue.Body + " " + ue.Message)
	return strings.Contains(low, "/responses") || strings.Contains(low, "responses api")
}
