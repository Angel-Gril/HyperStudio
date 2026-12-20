package llmgateway

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
)

type responsesWireEvent struct {
	Type        string `json:"type"`
	Delta       string `json:"delta"`
	ItemID      string `json:"item_id"`
	OutputIndex int    `json:"output_index"`
	Item        *struct {
		ID        string `json:"id"`
		Type      string `json:"type"`
		CallID    string `json:"call_id"`
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"item"`
	Response *responsesBody `json:"response"`
	Error    *struct {
		Message string `json:"message"`
	} `json:"error"`
	Message string `json:"message"`
}

type responsesBody struct {
	Status string `json:"status"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
	Output []responsesOutputItem `json:"output"`
	Usage  *responsesUsage       `json:"usage"`
}

type responsesOutputItem struct {
	ID        string `json:"id"`
	Type      string `json:"type"`
	CallID    string `json:"call_id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
	Content   []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
}

type responsesUsage struct {
	InputTokens        int `json:"input_tokens"`
	OutputTokens       int `json:"output_tokens"`
	InputTokensDetails struct {
		CachedTokens int `json:"cached_tokens"`
	} `json:"input_tokens_details"`
}

type responsesToolTrack struct {
	index    int
	callID   string
	name     string
	argsSent bool
}

type responsesStreamState struct {
	acc        *accumulator
	raw        func([]byte)
	finish     *finishNotifier
	toolsByKey map[string]*responsesToolTrack
	nextTool   int
	sentRole   bool
	done       bool
}

// readResponsesResponse 读取 OpenAI Responses API 的 SSE 或整段 JSON 响应，并翻译为标准 OpenAI Chat Completions SSE 块。
func readResponsesResponse(resp *http.Response, emit func(Event), touch func(), raw func([]byte), onFinish func()) (*Result, error) {
	if strings.Contains(resp.Header.Get("Content-Type"), "application/json") {
		return readResponsesWhole(resp.Body, emit, raw)
	}
	st := &responsesStreamState{
		acc:        newAccumulator(emit),
		raw:        raw,
		finish:     &finishNotifier{fn: onFinish},
		toolsByKey: map[string]*responsesToolTrack{},
	}
	br := bufio.NewReaderSize(io.LimitReader(resp.Body, maxStreamBytes), 64<<10)
	for {
		line, err := br.ReadBytes('\n')
		if len(line) > 0 {
			touch()
			if perr := st.handleLine(bytes.TrimSpace(line)); perr != nil {
				return st.acc.result(), perr
			}
			if st.done {
				return st.acc.result(), nil
			}
		}
		if err == nil {
			continue
		}
		if errors.Is(err, io.EOF) && st.acc.finish != "" {
			st.emitDone()
			return st.acc.result(), nil
		}
		if errors.Is(err, io.EOF) {
			return st.acc.result(), ErrStreamTruncated
		}
		return st.acc.result(), err
	}
}

func readResponsesWhole(r io.Reader, emit func(Event), raw func([]byte)) (*Result, error) {
	var body responsesBody
	if err := json.NewDecoder(io.LimitReader(r, maxStreamBytes)).Decode(&body); err != nil {
		return nil, ErrStreamTruncated
	}
	st := &responsesStreamState{
		acc:        newAccumulator(emit),
		raw:        raw,
		finish:     &finishNotifier{},
		toolsByKey: map[string]*responsesToolTrack{},
	}
	if err := st.finishFromResponse(&body); err != nil {
		return st.acc.result(), err
	}
	return st.acc.result(), nil
}

func (s *responsesStreamState) handleLine(line []byte) error {
	payload, ok := bytes.CutPrefix(line, []byte("data:"))
	if !ok {
		return nil
	}
	payload = bytes.TrimSpace(payload)
	if len(payload) == 0 || string(payload) == "[DONE]" {
		if string(payload) == "[DONE]" && s.acc.finish != "" {
			s.emitDone()
		}
		return nil
	}
	var ev responsesWireEvent
	if json.Unmarshal(payload, &ev) != nil {
		return nil
	}
	return s.applyEvent(&ev)
}

func (s *responsesStreamState) applyEvent(ev *responsesWireEvent) error {
	switch ev.Type {
	case "response.output_text.delta":
		s.emitTextDelta(ev.Delta)
	case "response.reasoning_summary_text.delta", "response.reasoning_text.delta":
		s.emitThinkingDelta(ev.Delta)
	case "response.output_item.added":
		if ev.Item != nil && ev.Item.Type == "function_call" {
			s.startToolCall(ev.Item.ID, ev.OutputIndex, ev.Item.CallID, ev.Item.Name)
		}
	case "response.function_call_arguments.delta":
		s.emitToolArgsDelta(ev.ItemID, ev.OutputIndex, ev.Delta)
	case "response.output_item.done":
		if ev.Item != nil && ev.Item.Type == "function_call" {
			tr := s.startToolCall(ev.Item.ID, ev.OutputIndex, ev.Item.CallID, ev.Item.Name)
			if !tr.argsSent && ev.Item.Arguments != "" {
				s.emitToolArgsDelta(ev.Item.ID, ev.OutputIndex, ev.Item.Arguments)
			}
		}
	case "response.completed", "response.incomplete":
		if ev.Response != nil {
			return s.finishFromResponse(ev.Response)
		}
		s.finalizeStream("stop", nil)
	case "response.failed", "error":
		msg := "上游 Responses 流返回错误"
		if ev.Error != nil && ev.Error.Message != "" {
			msg = ev.Error.Message
		} else if ev.Response != nil && ev.Response.Error != nil && ev.Response.Error.Message != "" {
			msg = ev.Response.Error.Message
		} else if ev.Message != "" {
			msg = ev.Message
		}
		return &UpstreamError{Status: 502, Message: truncate(msg, maxErrRunes)}
	}
	return nil
}

func (s *responsesStreamState) emitTextDelta(delta string) {
	if delta == "" {
		return
	}
	s.acc.text.WriteString(delta)
	s.acc.emit(Event{Type: EventText, Text: delta})
	s.writeDeltaChunk(map[string]any{"content": delta}, "")
}

func (s *responsesStreamState) emitThinkingDelta(delta string) {
	if delta == "" {
		return
	}
	s.acc.thinking.WriteString(delta)
	s.acc.emit(Event{Type: EventThinking, Text: delta})
	s.writeDeltaChunk(map[string]any{"reasoning_content": delta}, "")
}

func (s *responsesStreamState) toolKey(itemID string, outputIndex int) string {
	if itemID != "" {
		return itemID
	}
	return fmt.Sprintf("idx_%d", outputIndex)
}

func (s *responsesStreamState) startToolCall(itemID string, outputIndex int, callID, name string) *responsesToolTrack {
	k := s.toolKey(itemID, outputIndex)
	if tr, ok := s.toolsByKey[k]; ok {
		return tr
	}
	if callID == "" {
		callID = k
	}
	tr := &responsesToolTrack{index: s.nextTool, callID: callID, name: name}
	s.nextTool++
	s.toolsByKey[k] = tr
	s.acc.addToolDelta(wireToolCall{
		Index: tr.index,
		ID:    tr.callID,
		Function: struct {
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		}{Name: tr.name},
	})
	s.writeDeltaChunk(map[string]any{
		"tool_calls": []any{map[string]any{
			"index":    tr.index,
			"id":       tr.callID,
			"type":     "function",
			"function": map[string]any{"name": tr.name, "arguments": ""},
		}},
	}, "")
	return tr
}

func (s *responsesStreamState) emitToolArgsDelta(itemID string, outputIndex int, delta string) {
	if delta == "" {
		return
	}
	tr := s.startToolCall(itemID, outputIndex, "", "")
	tr.argsSent = true
	s.acc.addToolDelta(wireToolCall{
		Index: tr.index,
		Function: struct {
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		}{Arguments: delta},
	})
	s.writeDeltaChunk(map[string]any{
		"tool_calls": []any{map[string]any{
			"index":    tr.index,
			"function": map[string]any{"arguments": delta},
		}},
	}, "")
}

func (s *responsesStreamState) finishFromResponse(resp *responsesBody) error {
	if resp.Error != nil && resp.Error.Message != "" {
		return &UpstreamError{Status: 502, Message: truncate(resp.Error.Message, maxErrRunes)}
	}
	// 部分上游网关不逐字推 delta，只在 response.completed.output 里给完整结果。
	if s.acc.text.Len() == 0 && len(s.acc.calls) == 0 {
		s.emitFallbackOutputs(resp.Output)
	}
	reason := responsesFinishReason(len(s.acc.calls) > 0, resp.Status)
	s.finalizeStream(reason, toResponsesUsage(resp.Usage))
	return nil
}

func (s *responsesStreamState) emitFallbackOutputs(items []responsesOutputItem) {
	for idx, item := range items {
		switch item.Type {
		case "message":
			for _, part := range item.Content {
				s.emitTextDelta(part.Text)
			}
		case "function_call":
			tr := s.startToolCall(item.ID, idx, item.CallID, item.Name)
			if !tr.argsSent {
				s.emitToolArgsDelta(item.ID, idx, item.Arguments)
			}
		}
	}
}

func responsesFinishReason(hasCalls bool, status string) string {
	if hasCalls {
		return "tool_calls"
	}
	if status == "incomplete" {
		return "length"
	}
	return "stop"
}

func toResponsesUsage(u *responsesUsage) *Usage {
	if u == nil {
		return nil
	}
	return &Usage{
		InputTokens:  u.InputTokens,
		OutputTokens: u.OutputTokens,
		CachedTokens: u.InputTokensDetails.CachedTokens,
	}
}

func (s *responsesStreamState) finalizeStream(reason string, u *Usage) {
	if u != nil {
		s.acc.usage = u
		s.acc.emit(Event{Type: EventUsage, Usage: u})
	}
	s.acc.finish = reason
	s.finish.afterFinish(reason)
	s.writeDeltaChunk(map[string]any{}, reason)
	if u != nil && s.raw != nil {
		b, _ := json.Marshal(map[string]any{
			"choices": []any{},
			"usage": map[string]any{
				"prompt_tokens":         u.InputTokens,
				"completion_tokens":     u.OutputTokens,
				"prompt_tokens_details": map[string]any{"cached_tokens": u.CachedTokens},
			},
		})
		s.raw(append(append([]byte("data: "), b...), '\n', '\n'))
	}
	s.emitDone()
}

func (s *responsesStreamState) emitDone() {
	if s.done {
		return
	}
	s.done = true
	if s.raw != nil {
		s.raw([]byte("data: [DONE]\n\n"))
	}
}

func (s *responsesStreamState) writeDeltaChunk(delta map[string]any, finishReason string) {
	if s.raw == nil {
		return
	}
	if !s.sentRole {
		delta["role"] = "assistant"
		s.sentRole = true
	}
	var fr any
	if finishReason != "" {
		fr = finishReason
	}
	b, _ := json.Marshal(map[string]any{
		"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": fr}},
	})
	s.raw(append(append([]byte("data: "), b...), '\n', '\n'))
}
