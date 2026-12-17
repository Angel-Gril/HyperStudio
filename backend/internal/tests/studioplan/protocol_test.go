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

func TestPlanningErrorsBeforeUpload(t *testing.T) {
	in, _ := fixture()
	for _, cfg := range []studioplan.Config{
		{}, {BaseURL: "?", APIKey: "test-only"}, {BaseURL: "https://example.invalid/v1?param=test", APIKey: "test-only"},
	} {
		if _, err := studioplan.New(cfg).Plan(t.Context(), in); !errors.Is(err, studioplan.ErrUnavailable) {
			t.Fatal(err)
		}
	}
	var count atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { count.Add(1) }))
	defer s.Close()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := testClient(s).Plan(ctx, in); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	in.Ratio = "unknown"
	if _, err := testClient(s).Plan(t.Context(), in); !errors.Is(err, studioplan.ErrInvalidInput) {
		t.Fatal(err)
	}
	if count.Load() != 0 {
		t.Fatal("取消或无效请求仍外发了素材")
	}
}

func TestNoRedirectOrUnexpectedFileOperation(t *testing.T) {
	in, _ := fixture()
	in.Mode = "reference"
	in.Reference = []byte("clip")
	var count atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { count.Add(1) }))
	defer other.Close()
	for _, response := range []string{"redirect", `{"id":"../users"}`, `{"id":"file-1?credentials"}`, `{}`} {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/files" || r.Method != http.MethodPost {
				t.Errorf("意外调用 %s", r.URL.Path)
			}
			if response == "redirect" {
				http.Redirect(w, r, other.URL, http.StatusFound)
				return
			}
			_, _ = io.WriteString(w, response)
		}))
		_, err := testClient(s).Plan(t.Context(), in)
		s.Close()
		if !errors.Is(err, studioplan.ErrUnavailable) {
			t.Fatal(err)
		}
	}
	if count.Load() != 0 {
		t.Fatal("把请求发给了重定向目标")
	}
}

func TestRejectBrokenResponses(t *testing.T) {
	in, plan := fixture()
	for label, response := range map[string]string{
		"中断":     `{"status":"incomplete"}`,
		"拒答":     `{"status":"completed","output":[{"type":"message","content":[{"type":"refusal"}]}]}`,
		"无结构":    `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}`,
		"不是时间线":  `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"{}"}]}]}`,
		"额外的文本":  "trailing",
		"超过响应上限": "large",
	} {
		t.Run(label, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				switch response {
				case "trailing":
					text, _ := json.Marshal(plan)
					_ = json.NewEncoder(w).Encode(map[string]any{"status": "completed", "output": []any{map[string]any{"type": "message", "content": []any{map[string]any{"type": "output_text", "text": string(text) + " trailing"}}}}})
				case "large":
					_, _ = io.WriteString(w, strings.Repeat("a", 4<<20+1))
				default:
					_, _ = io.WriteString(w, response)
				}
			}))
			defer s.Close()
			want := studioplan.ErrInvalidPlan
			if response == "large" {
				want = studioplan.ErrUnavailable
			}
			if _, err := testClient(s).Plan(t.Context(), in); !errors.Is(err, want) {
				t.Fatalf("期望 %v，得到 %v", want, err)
			}
		})
	}
}
