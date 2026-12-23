package studioplan_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"

	"video-canvas/internal/studioplan"
)

func sampleJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	img.Set(0, 0, color.RGBA{R: 120, G: 180, B: 220, A: 255})
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestDescribeShotsResponsesAndChat(t *testing.T) {
	jpg := sampleJPEG(t)
	frames := []studioplan.ShotFrame{
		{Index: 0, InMS: 0, OutMS: 4000, JPEG: jpg},
		{Index: 1, InMS: 4000, OutMS: 9000, JPEG: jpg},
	}

	t.Run("responses", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/responses" || r.Header.Get("Authorization") != "Bearer key-r" {
				t.Errorf("unexpected req %s", r.URL.Path)
			}
			body := `{"shots":[{"index":0,"shot_type":"航拍全景","subject":"晨雾森林","mood":"静谧壮阔","summary":"低角度航拍晨雾笼罩的森林","tags":["航拍","森林"]},{"index":1,"shot_type":"特写","subject":"雪地金丝猴","mood":"温暖治愈","summary":"两只金丝猴在雪中抱团取暖","tags":["动物","特写"]}]}`
			resp := map[string]any{
				"status": "completed",
				"output": []map[string]any{{"type": "message", "content": []map[string]any{{"type": "output_text", "text": body}}}},
			}
			_ = json.NewEncoder(w).Encode(resp)
		}))
		defer srv.Close()

		c := studioplan.New(studioplan.Config{APIKey: "key-r", BaseURL: srv.URL + "/v1", Model: "gpt-6.3-astra"})
		got, err := c.DescribeShots(t.Context(), frames)
		if err != nil || len(got) != 2 || got[0].ShotType != "航拍全景" || got[1].Subject != "雪地金丝猴" || len(got[1].Tags) != 2 {
			t.Fatalf("DescribeShots responses mismatch: %+v err=%v", got, err)
		}
	})

	t.Run("chat_completions_qwen", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/compatible-mode/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer key-q" {
				t.Errorf("unexpected req %s", r.URL.Path)
			}
			content := "```json\n{\"shots\":[{\"index\":0,\"shot_type\":\"大远景\",\"subject\":\"冰川\",\"mood\":\"震撼\",\"summary\":\"航拍冰川裂缝\",\"tags\":[\"自然\"]},{\"index\":1,\"shot_type\":\"中景\",\"subject\":\"企鹅\",\"mood\":\"温暖\",\"summary\":\"企鹅并肩前行\",\"tags\":[\"企鹅\"]}]}\n```"
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{"message": map[string]any{"content": content}}},
			})
		}))
		defer srv.Close()

		c := studioplan.New(studioplan.Config{
			APIKey:        "main",
			BaseURL:       srv.URL + "/v1",
			VisionAPIKey:  "key-q",
			VisionBaseURL: srv.URL + "/compatible-mode/v1",
			VisionModel:   "qwen4-max",
			VisionAPI:     "chat_completions",
		})
		got, err := c.DescribeShots(t.Context(), frames)
		if err != nil || len(got) != 2 || got[0].ShotType != "大远景" || got[1].Subject != "企鹅" {
			t.Fatalf("DescribeShots chat mismatch: %+v err=%v", got, err)
		}
	})
}

func TestSynthesizeStyle(t *testing.T) {
	jpg := sampleJPEG(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/responses" {
			w.WriteHeader(404)
			return
		}
		pb := `{"title":"自然纪录片 30 秒叙事公式","common_patterns":"宏大开篇后切入动物特写","pacing_rules":"首镜 3 秒，后续 2-5 秒交替","narrative_arc":"悬念-冲突-反转-升华","voiceover_style":"克制低沉、留白停顿","editing_notes":"前3秒用航拍奇观，随后切特写展开冲突"}`
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "event: response.completed\ndata: "+`{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":`+strconvQuote(pb)+`}]}]}}`+"\n\n")
	}))
	defer srv.Close()

	c := studioplan.New(studioplan.Config{APIKey: "k", BaseURL: srv.URL + "/v1"})
	refs := []studioplan.ReferenceSample{
		{Name: "doc1.mp4", DurationMS: 30000, ShotCount: 8, AvgShotMS: 3750, OpeningShotMS: 3000, CutsMS: []int64{3000, 7000}, PausesMS: []int64{3200}, Frames: []studioplan.Preview{{AtMS: 1500, JPEG: jpg}}},
		{Name: "doc2.mp4", DurationMS: 35000, ShotCount: 10, AvgShotMS: 3500, OpeningShotMS: 2800, CutsMS: []int64{2800, 6200}, Frames: []studioplan.Preview{{AtMS: 1400, JPEG: jpg}}},
	}
	got, err := c.SynthesizeStyle(t.Context(), "自然纪录片", refs)
	if err != nil || got.Title != "自然纪录片 30 秒叙事公式" || !strings.Contains(got.EditingNotes, "航拍奇观") {
		t.Fatalf("SynthesizeStyle failed: %+v err=%v", got, err)
	}
	if _, err = c.SynthesizeStyle(t.Context(), "仅一条", refs[:1]); !errors.Is(err, studioplan.ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for 1 ref, got %v", err)
	}
}

func TestSynthesizeStylePreviewCoverage(t *testing.T) {
	jpg := sampleJPEG(t)
	var labels []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Input []struct{ Content []struct{ Type, Text string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Input) != 1 {
			t.Errorf("参考片请求缺失: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		content := body.Input[0].Content
		if len(content) == 0 || !strings.Contains(content[0].Text, "原句与画面") || !strings.Contains(content[0].Text, `"cuts_ms":[5000]`) {
			t.Error("参考片的转写或切点丢失")
		}
		labels = nil
		for i := 1; i < len(content); i += 2 {
			if i+1 >= len(content) || content[i].Type != "input_text" || content[i+1].Type != "input_image" {
				t.Error("时码与图片顺序不匹配")
				break
			}
			labels = append(labels, content[i].Text)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "event: response.completed\ndata: "+`{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"{\"title\":\"观察\",\"editing_notes\":\"试剪\"}"}]}]}}`+"\n\n")
	}))
	defer srv.Close()
	c := studioplan.New(studioplan.Config{APIKey: "k", BaseURL: srv.URL + "/v1"})
	for _, tc := range []struct {
		count     int
		positions []int
	}{
		{2, []int{1, 2, 3, 4, 5, 6}}, {3, []int{1, 3, 4, 6}}, {4, []int{1, 4, 6}}, {5, []int{1, 6}},
	} {
		refs := make([]studioplan.ReferenceSample, tc.count)
		var want []string
		for i := range refs {
			ref := &refs[i]
			ref.Name = "样片"
			ref.DurationMS = 7000
			ref.CutsMS = []int64{5000}
			ref.Transcript = []studioplan.TranscriptSegment{{StartMS: 200, EndMS: 600, Text: "原句与画面"}}
			for n := 1; n <= 6; n++ {
				ref.Frames = append(ref.Frames, studioplan.Preview{AtMS: int64(n * 1000), JPEG: jpg})
			}
			positions := tc.positions
			if tc.count == 5 && i == 1 {
				ref.Frames = nil
				positions = nil
			}
			if tc.count == 5 && i == 2 {
				ref.Frames = ref.Frames[2:3]
				positions = []int{3}
			}
			if tc.count == 5 && i == 3 {
				ref.Frames[0].JPEG = nil
				positions = []int{2, 6}
			}
			for _, position := range positions {
				want = append(want, "参考片#"+strconv.Itoa(i+1)+"（样片），at_ms="+strconv.Itoa(position*1000))
			}
		}
		if _, err := c.SynthesizeStyle(t.Context(), "", refs); err != nil {
			t.Fatal(err)
		}
		if len(labels) > 12 || !slices.Equal(labels, want) {
			t.Errorf("%d 条参考的首尾覆盖错误：%v", tc.count, labels)
		}
	}
}

func TestTranscribeASRAndDedicatedTTS(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/asr/audio/transcriptions":
			if r.Header.Get("Authorization") != "Bearer asr-k" {
				w.WriteHeader(401)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"text":     "冰原之上，生命仍在延续",
				"duration": 6.5,
				"segments": []map[string]any{
					{"start": 0.2, "end": 3.1, "text": "冰原之上，"},
					{"start": 3.4, "end": 6.2, "text": "生命仍在延续"},
				},
			})
		case "/tts/audio/speech":
			if r.Header.Get("Authorization") != "Bearer tts-k" {
				w.WriteHeader(401)
				return
			}
			var req map[string]string
			_ = json.NewDecoder(r.Body).Decode(&req)
			if req["model"] != "qwen-audio-3.0-tts-plus" || req["voice"] != "Cherry" {
				w.WriteHeader(400)
				return
			}
			_, _ = io.WriteString(w, "RIFF\x24\x00\x00\x00WAVEfmt ")
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	c := studioplan.New(studioplan.Config{
		APIKey:     "main",
		BaseURL:    srv.URL + "/v1",
		ASRAPIKey:  "asr-k",
		ASRBaseURL: srv.URL + "/asr",
		ASRModel:   "qwen-audio-3.0-asr-flash",
		TTSAPIKey:  "tts-k",
		TTSBaseURL: srv.URL + "/tts",
		TTSModel:   "qwen-audio-3.0-tts-plus",
		TTSVoice:   "Cherry",
	})
	if !c.ASREnabled() || !c.TTSEnabled() {
		t.Fatal("expected ASR and TTS enabled")
	}
	segs, err := c.Transcribe(t.Context(), []byte("ID3fake-mp3"))
	if err != nil || len(segs) != 2 || segs[0].StartMS != 200 || segs[1].Text != "生命仍在延续" {
		t.Fatalf("Transcribe mismatch: %+v err=%v", segs, err)
	}
	wav, err := c.Speech(t.Context(), "冰原之上", "alloy")
	if err != nil || !bytes.HasPrefix(wav, []byte("RIFF")) {
		t.Fatalf("dedicated TTS failed: len=%d err=%v", len(wav), err)
	}
}

func strconvQuote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}