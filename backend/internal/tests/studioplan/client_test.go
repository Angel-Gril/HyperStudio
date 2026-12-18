package studioplan_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"video-canvas/internal/studioplan"
)

func fixture() (studioplan.Input, studioplan.Plan) {
	return studioplan.Input{
		Topic: "清晨骑行", Mode: "topic", Ratio: "9:16", DurationMS: 5000,
		Assets: []studioplan.Asset{{ID: 17, Kind: "video", Name: "自行车", DurationMS: 6000}, {ID: 91, Kind: "image", Name: "街道"}},
	}, studioplan.Plan{
		Analysis: "先给出结果，再解释过程。", Script: "骑车穿过巷道", Body: "去看清晨第一缕阳光",
		Shots: []studioplan.Shot{
			{Kind: "asset", AssetID: 17, InMS: 1200, OutMS: 3200, Title: "骑车", Subtitle: "骑车上路", Voiceover: "今天出门早", Style: "title", Accent: "#1199ff"},
			{Kind: "motion", OutMS: 1500, Title: "清晨", Style: "quote", Accent: "#FF5599"},
			{Kind: "generate", OutMS: 1500, Title: "日出", Prompt: "朝阳升起，暖色光线照亮单车", Style: "stats", Accent: "#556677"},
		},
	}
}

func testClient(s *httptest.Server) *studioplan.Client {
	return studioplan.New(studioplan.Config{APIKey: "test-only", BaseURL: s.URL + "/v1/"})
}

func writeResponse(w http.ResponseWriter, plan studioplan.Plan, read bool) {
	text, _ := json.Marshal(plan)
	output := []any{}
	if read {
		output = append(output, map[string]any{"type": "video_read_call", "call_id": "call_1", "status": "completed"},
			map[string]any{"type": "video_read_call_output", "call_id": "call_1", "status": "completed", "output": map[string]any{"frames": []any{map[string]any{"timestamp_seconds": 0}}}})
	}
	output = append(output, map[string]any{"type": "message", "content": []any{map[string]any{"type": "output_text", "text": string(text)}}})
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "completed", "output": output})
}

func TestPlanWithReference(t *testing.T) {
	in, want := fixture()
	in.Mode = "reference"
	in.Reference = []byte("reference-mp4")
	in.CutsMS = []int64{1120, 2100}
	in.Notes = "按切点"
	var jpg bytes.Buffer
	if err := jpeg.Encode(&jpg, image.NewGray(image.Rect(0, 0, 16, 16)), nil); err != nil {
		t.Fatal(err)
	}
	in.Assets[1].FrameJPEG = jpg.Bytes()
	in.ReferenceFrames = []studioplan.Preview{{AtMS: 50, JPEG: jpg.Bytes()}}
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer test-only" {
			t.Error("缺少鉴权")
		}
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/files":
			f, h, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
				return
			}
			defer f.Close()
			data, _ := io.ReadAll(f)
			if !bytes.Equal(data, in.Reference) || !strings.HasSuffix(h.Filename, ".mp4") || r.FormValue("purpose") != "user_data" {
				t.Error("上传格式错误")
			}
			_, _ = io.WriteString(w, `{"id":"file-test1"}`)
		case "POST /v1/responses":
			b, _ := io.ReadAll(r.Body)
			for _, key := range []string{`"model":"gpt-6.3-astra"`, `"store":false`, `"type":"video_read"`, `"execution":"server"`, `"type":"input_video_reference"`, `"file_id":"file-test1"`, `"type":"json_schema"`, `"strict":true`, "data:image/jpeg;base64,", "1120", "清晨骑行", "按切点", "自行车"} {
				if !bytes.Contains(b, []byte(key)) {
					t.Errorf("缺少 %s", key)
				}
			}
			if bytes.Count(b, []byte("data:image/jpeg;base64,")) != 1 {
				t.Error("已上传原片时不应重复携带参考帧")
			}
			writeResponse(w, want, true)
		case "DELETE /v1/files/file-test1":
			_, _ = io.WriteString(w, `{"deleted":true}`)
		default:
			t.Errorf("意外请求 %s %s", r.Method, r.URL.Path)
		}
	}))
	defer srv.Close()
	got, err := testClient(srv).Plan(t.Context(), in)
	if err != nil || got.Script != want.Script || len(got.Shots) != 3 || got.Shots[0] != want.Shots[0] || calls.Load() != 3 {
		t.Fatalf("规划失败 %v %v 请求次数 %d", got, err, calls.Load())
	}
}

func TestNoVideoUploadForTextAndAnalysis(t *testing.T) {
	for _, mode := range []string{"topic", "novel", "reference"} {
		t.Run(mode, func(t *testing.T) {
			in, plan := fixture()
			in.Mode = mode
			in.Notes = "快节奏"
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, _ := io.ReadAll(r.Body)
				if r.URL.Path != "/v1/responses" || bytes.Contains(b, []byte("input_video_reference")) || bytes.Contains(b, []byte(`"type":"video_read"`)) {
					t.Error("无参考片时触发上传")
				}
				writeResponse(w, plan, false)
			}))
			defer srv.Close()
			if _, err := testClient(srv).Plan(t.Context(), in); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestUpstreamFailureCleanup(t *testing.T) {
	for _, tc := range []struct {
		name     string
		response int
		cleanup  int
		want     error
	}{
		{"网关拒绝", 403, 200, studioplan.ErrUnavailable},
		{"清理失败", 403, 503, studioplan.ErrCleanup},
		{"没有视频调用", 200, 200, studioplan.ErrInvalidPlan},
		{"视频已删除", 403, 404, studioplan.ErrUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in, plan := fixture()
			in.Mode = "reference"
			in.Reference = []byte("mp4")
			in.ReferenceFrames = []studioplan.Preview{{AtMS: 10, JPEG: thumbnail(t)}}
			var cleaned atomic.Bool
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/v1/files":
					_, _ = io.WriteString(w, `{"id":"file-private"}`)
				case "/v1/responses":
					w.WriteHeader(tc.response)
					if tc.response == 200 {
						writeResponse(w, plan, false)
					} else {
						_, _ = io.WriteString(w, "sensitive-debug-info")
					}
				case "/v1/files/file-private":
					cleaned.Store(true)
					w.WriteHeader(tc.cleanup)
					_, _ = io.WriteString(w, `{"deleted":true}`)
				}
			}))
			defer s.Close()
			_, err := testClient(s).Plan(t.Context(), in)
			if !errors.Is(err, tc.want) || !cleaned.Load() {
				t.Fatalf("应当清理并返回 %v 得到 %v", tc.want, err)
			}
			for _, text := range []string{"sensitive-debug-info", "test-only", "file-private", s.URL} {
				if strings.Contains(err.Error(), text) {
					t.Error("错误暴露出站数据")
				}
			}
		})
	}
}

func TestCancelledRequestStillDeletes(t *testing.T) {
	in, _ := fixture()
	in.Reference = []byte("mp4")
	in.Mode = "reference"
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var cleaned atomic.Bool
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/files":
			_, _ = io.WriteString(w, `{"id":"file-cancel"}`)
		case "/v1/responses":
			cancel()
		case "/v1/files/file-cancel":
			cleaned.Store(true)
			_, _ = io.WriteString(w, `{"deleted":true}`)
		}
	}))
	defer s.Close()
	if _, err := testClient(s).Plan(ctx, in); err == nil || !cleaned.Load() {
		t.Fatalf("取消时也应当清理 %v", err)
	}
}
