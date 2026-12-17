package studioplan_test

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"video-canvas/internal/studioplan"
)

func TestPreviewTimes(t *testing.T) {
	for _, tc := range []struct {
		duration int64
		expected []int64
	}{
		{-1, nil}, {0, nil}, {499, nil}, {500, []int64{250}}, {1000, []int64{250, 750}}, {1500, []int64{250, 750, 1250}},
		{2000, []int64{250, 750, 1250, 1750}}, {120000, []int64{15000, 45000, 75000, 105000}},
	} {
		if got := studioplan.PreviewTimes(tc.duration); !slices.Equal(got, tc.expected) {
			t.Errorf("时长 %d，取帧时间为 %v", tc.duration, got)
		}
	}
	times := studioplan.PreviewTimes(math.MaxInt64)
	if len(times) != 4 || !slices.IsSorted(times) || times[0] < 0 || times[3] == math.MaxInt64 {
		t.Fatalf("溢出 %v", times)
	}
}

func thumbnail(t *testing.T) []byte {
	t.Helper()
	var jpg bytes.Buffer
	if err := jpeg.Encode(&jpg, image.NewGray(image.Rect(0, 0, 16, 16)), nil); err != nil {
		t.Fatal(err)
	}
	return jpg.Bytes()
}

func TestPreviewValidation(t *testing.T) {
	jpg := thumbnail(t)
	for name, frames := range map[string][]studioplan.Preview{
		"越界":     {{AtMS: 6000, JPEG: jpg}},
		"负时刻":    {{AtMS: -1, JPEG: jpg}},
		"重复":     {{AtMS: 1, JPEG: jpg}, {AtMS: 1, JPEG: jpg}},
		"逆序":     {{AtMS: 3, JPEG: jpg}, {AtMS: 1, JPEG: jpg}},
		"空图片":    {{AtMS: 0}},
		"截断":     {{AtMS: 0, JPEG: jpg[:len(jpg)-6]}},
		"错误格式":   {{AtMS: 0, JPEG: []byte("png")}},
		"超出单张上限": {{AtMS: 0, JPEG: make([]byte, (1<<20)+1)}},
		"超过四张":   {{AtMS: 0, JPEG: jpg}, {AtMS: 1, JPEG: jpg}, {AtMS: 2, JPEG: jpg}, {AtMS: 3, JPEG: jpg}, {AtMS: 4, JPEG: jpg}},
	} {
		t.Run(name, func(t *testing.T) {
			in, _ := fixture()
			in.Assets[0].Frames = frames
			if !errors.Is(in.Validate(), studioplan.ErrInvalidInput) {
				t.Fatal("未拒绝非法帧")
			}
		})
	}
	in, _ := fixture()
	valid := []studioplan.Preview{{AtMS: 45, JPEG: jpg}}
	in.Assets[1].Frames = valid
	if in.Validate() == nil {
		t.Fatal("图片不接受多帧")
	}
	in.Assets[1].Frames = nil
	in.Assets[0].Frames = valid
	in.Assets[0].FrameJPEG = jpg
	if in.Validate() == nil {
		t.Fatal("重复预览字段")
	}
}

func TestPreviewBudget(t *testing.T) {
	data := thumbnail(t)
	// 在 SOI 后填入标准 JPEG COM 段，构造恰好 1 MiB 的合法小图。
	large := append([]byte(nil), data[:2]...)
	for left := (1 << 20) - len(data); left > 0; {
		n := min(left, 65535)
		large = append(large, 0xff, 0xfe, byte((n-2)>>8), byte(n-2))
		large = append(large, make([]byte, n-4)...)
		left -= n
	}
	large = append(large, data[2:]...)
	in, _ := fixture()
	in.Assets = nil
	for i := 1; i <= 6; i++ {
		a := studioplan.Asset{ID: uint64(i), Kind: "video", DurationMS: 4000}
		for _, ms := range studioplan.PreviewTimes(a.DurationMS) {
			a.Frames = append(a.Frames, studioplan.Preview{AtMS: ms, JPEG: large})
		}
		in.Assets = append(in.Assets, a)
	}
	if err := in.Validate(); err != nil {
		t.Fatalf("24 MiB 边界 %v", err)
	}
	in.Assets = append(in.Assets, studioplan.Asset{ID: 7, Kind: "image", FrameJPEG: data})
	if in.Validate() == nil {
		t.Fatal("静态图和视频帧须合计预算")
	}
}

func TestAutoCutTimeline(t *testing.T) {
	in, p := fixture()
	in.AutoCut = true
	if !errors.Is(p.Validate(in), studioplan.ErrInvalidPlan) {
		t.Fatal("自动成片不接受待生成镜头")
	}
	p.Shots[2].Kind = "motion"
	if err := p.Validate(in); err != nil {
		t.Fatal(err)
	}
	jpg := thumbnail(t)
	in.Assets[0].Frames = []studioplan.Preview{{AtMS: 20, JPEG: jpg}, {AtMS: 2234, JPEG: jpg}}
	in.Assets[1].FrameJPEG = jpg
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body := string(raw)
		if !strings.Contains(body, `"enum":["asset","motion"]`) || strings.Contains(body, `"generate"`) {
			t.Error("自动模式需限制结构化输出")
		}
		p1 := strings.Index(body, "asset_id=17, at_ms=20")
		p2 := strings.Index(body, "asset_id=17, at_ms=2234")
		if p1 < 0 || p2 <= p1 || !strings.Contains(body, "asset_id=91") {
			t.Error("时间码不完整")
		}
		if strings.Count(body, base64.StdEncoding.EncodeToString(jpg)) != 3 {
			t.Error("帧缺失或重复编码在素材目录")
		}
		writeResponse(w, p, false)
	}))
	defer s.Close()
	if _, err := testClient(s).Plan(t.Context(), in); err != nil {
		t.Fatal(err)
	}
}
