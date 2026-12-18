package studioplan_test

import (
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"video-canvas/internal/studioplan"
)

func TestPlanResponsesStream(t *testing.T) {
	in, plan := fixture()
	rec := httptest.NewRecorder()
	writeResponse(rec, plan, false)
	completed := "event: response.completed\r\ndata: {\"type\":\"response.completed\",\r\ndata: \"response\":" + strings.TrimSpace(rec.Body.String()) + "}\r\n\r\n"
	for _, tc := range []struct {
		name, stream string
		valid        bool
	}{
		{"完成", ": ping\n\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"" + strings.Repeat("x", 65536) + "\"}\n\n" + completed + "data: [DONE]\n\n", true},
		{"仅完成事件", completed, true},
		{"失败", "data: {\"type\":\"response.failed\"}\n\n" + completed, false},
		{"错误", "data: {\"type\":\"error\"}\n\n" + completed, false},
		{"中断", "data: {\"type\":\"response.incomplete\"}\n\n" + completed, false},
		{"截断", strings.TrimSpace(completed[:len(completed)-7]), false},
		{"缺少完成事件", "data: {\"type\":\"response.output_text.done\"}\n\ndata: [DONE]\n\n", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				body, _ := io.ReadAll(r.Body)
				if !strings.Contains(string(body), `"stream":true`) {
					t.Error("网关要求流式请求")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, tc.stream)
			}))
			defer s.Close()
			got, err := testClient(s).Plan(t.Context(), in)
			if calls.Load() != 1 || tc.valid && (err != nil || got.Body != plan.Body) || !tc.valid && err == nil {
				t.Fatalf("请求次数 %d，结果 %v，错误 %v", calls.Load(), got, err)
			}
		})
	}
}

func TestReferencePreviewTimes(t *testing.T) {
	for ms, want := range map[int64][]int64{
		0: nil, 500: {250}, 1000: {250, 750}, 300000: {25000, 75000, 125000, 175000, 225000, 275000},
	} {
		if got := studioplan.ReferencePreviewTimes(ms); !slices.Equal(got, want) {
			t.Errorf("时长 %d 返回 %v", ms, got)
		}
	}
}

func TestReferenceFramesFallback(t *testing.T) {
	for _, status := range []int{404, 405, 501, 403, 429, 500} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			in, plan := fixture()
			in.Mode = "reference"
			in.Reference = []byte("reference")
			in.CutsMS = []int64{2200, 3200}
			jpg := thumbnail(t)
			in.ReferenceFrames = []studioplan.Preview{{AtMS: 300, JPEG: jpg}, {AtMS: 9200, JPEG: jpg}}
			var uploads, calls atomic.Int32
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/v1/files":
					uploads.Add(1)
					w.WriteHeader(status)
				case "/v1/responses":
					calls.Add(1)
					raw, _ := io.ReadAll(r.Body)
					body := string(raw)
					if strings.Contains(body, "input_video_reference") || strings.Contains(body, `"type":"video_read"`) || strings.Count(body, base64.StdEncoding.EncodeToString(jpg)) != 2 {
						t.Error("降级应只发送两个参考帧")
					}
					for _, item := range []string{"at_ms=300", "at_ms=9200", "[2200,3200]", `"type":"input_image"`} {
						if !strings.Contains(body, item) {
							t.Errorf("缺少 %s", item)
						}
					}
					writeResponse(w, plan, false)
				default:
					t.Errorf("意外调用 %s", r.URL.Path)
				}
			}))
			defer s.Close()
			c := testClient(s)
			fallback := status == 404 || status == 405 || status == 501
			for range 2 {
				got, err := c.Plan(t.Context(), in)
				if fallback && (err != nil || got.Script != plan.Script) || !fallback && !errors.Is(err, studioplan.ErrUnavailable) {
					t.Fatalf("意外结果 %v，错误 %v", got, err)
				}
			}
			if fallback && (uploads.Load() != 1 || calls.Load() != 2) || !fallback && (uploads.Load() != 2 || calls.Load() != 0) {
				t.Fatalf("上传次数 %d，规划次数 %d", uploads.Load(), calls.Load())
			}
			in.ReferenceFrames = nil
			if _, err := c.Plan(t.Context(), in); !errors.Is(err, studioplan.ErrUnavailable) {
				t.Fatal("缺少参考帧时不能静默降级")
			}
		})
	}
}

func TestRejectInvalidReferenceFrames(t *testing.T) {
	jpg := thumbnail(t)
	for _, frames := range [][]studioplan.Preview{
		{{AtMS: -1, JPEG: jpg}}, {{AtMS: 0, JPEG: jpg}, {AtMS: 0, JPEG: jpg}}, {{AtMS: 2, JPEG: []byte("invalid")}},
		{{AtMS: 0, JPEG: jpg}, {AtMS: 1, JPEG: jpg}, {AtMS: 2, JPEG: jpg}, {AtMS: 3, JPEG: jpg}, {AtMS: 4, JPEG: jpg}, {AtMS: 5, JPEG: jpg}, {AtMS: 6, JPEG: jpg}},
	} {
		in, _ := fixture()
		in.Mode = "reference"
		in.Reference = []byte("reference")
		in.ReferenceFrames = frames
		if !errors.Is(in.Validate(), studioplan.ErrInvalidInput) {
			t.Fatal("未拒绝非法参考帧")
		}
	}
	in, _ := fixture()
	in.ReferenceFrames = []studioplan.Preview{{AtMS: 0, JPEG: jpg}}
	if !errors.Is(in.Validate(), studioplan.ErrInvalidInput) {
		t.Fatal("无授权参考片时不能携带参考帧")
	}
}
