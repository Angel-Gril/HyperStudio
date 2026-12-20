package studioplan_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"video-canvas/internal/studioplan"
)

func TestSpeech(t *testing.T) {
	for _, tc := range []struct{ model, expected, voice, output string }{
		{"", "gpt-4o-mini-tts", "alloy", "ID3mp3data"},
		{"my-tts", "my-tts", "echo", "\xff\xfb\x90\x00example"},
		{"", "gpt-4o-mini-tts", "nova", "ID3" + strings.Repeat("a", 5<<20)},
	} {
		t.Run(tc.voice, func(t *testing.T) {
			text := strings.Repeat("简", 2000)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.Path != "/v1/audio/speech" || r.Header.Get("Authorization") != "Bearer test-only" {
					t.Error("配音请求错误")
				}
				var payload map[string]string
				if json.NewDecoder(r.Body).Decode(&payload) != nil || payload["input"] != text || payload["response_format"] != "mp3" || payload["model"] != tc.expected || payload["voice"] != tc.voice {
					t.Error("配音参数错误")
				}
				w.Header().Set("Content-Type", "audio/mpeg")
				_, _ = io.WriteString(w, tc.output)
			}))
			defer srv.Close()
			client := studioplan.New(studioplan.Config{APIKey: "test-only", BaseURL: srv.URL + "/v1", VoiceModel: tc.model})
			got, err := client.Speech(t.Context(), text, tc.voice)
			if string(got) != tc.output || err != nil {
				t.Errorf("配音错误，返回 %d 字节，错误 %v", len(got), err)
			}
		})
	}
}

func TestSpeechInput(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer srv.Close()
	client := testClient(srv)
	for _, tc := range []struct{ text, voice string }{
		{"    ", "alloy"}, {strings.Repeat("限", 2001), "echo"}, {"短句", ""}, {"短句", "other"},
	} {
		if _, err := client.Speech(t.Context(), tc.text, tc.voice); !errors.Is(err, studioplan.ErrInvalidInput) {
			t.Errorf("没有拒绝不合法输入 %v", err)
		}
	}
	if _, err := studioplan.New(studioplan.Config{}).Speech(t.Context(), "配音", "nova"); !errors.Is(err, studioplan.ErrUnavailable) {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := client.Speech(ctx, "已取消", "nova"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if calls.Load() != 0 {
		t.Error("无效请求仍调用计费服务")
	}
}

func TestSpeechInvalidResponse(t *testing.T) {
	for _, code := range []int{403, 200} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(code)
			_, _ = io.WriteString(w, "private-upstream-error")
		}))
		got, err := testClient(srv).Speech(t.Context(), "配音", "nova")
		srv.Close()
		if !errors.Is(err, studioplan.ErrUnavailable) || len(got) != 0 || strings.Contains(err.Error(), "private-upstream-error") {
			t.Fatal("配音失败未拦截或泄漏数据")
		}
	}
}

func TestSpeechMiMoWAV(t *testing.T) {
	wavBytes := "RIFF\x24\x00\x00\x00WAVEfmt "
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]string
		if json.NewDecoder(r.Body).Decode(&payload) != nil {
			t.Error("无法解析请求体")
		}
		if payload["model"] != "mimo-v2.5-tts" || payload["voice"] != "mimo_default" || payload["response_format"] != "wav" {
			t.Errorf("MiMo TTS 参数不符: %+v", payload)
		}
		w.Header().Set("Content-Type", "audio/wav")
		_, _ = io.WriteString(w, wavBytes)
	}))
	defer srv.Close()

	client := studioplan.New(studioplan.Config{
		TTSAPIKey:  "test-key",
		TTSBaseURL: srv.URL + "/v1",
		TTSModel:   "mimo-v2.5-tts",
		TTSVoice:   "mimo_default",
	})
	for _, v := range []string{"alloy", "mimo_default"} {
		got, err := client.Speech(t.Context(), "欢迎来到地球脉动", v)
		if err != nil || string(got) != wavBytes {
			t.Fatalf("voice=%s 合成失败: err=%v len=%d", v, err, len(got))
		}
	}
}
