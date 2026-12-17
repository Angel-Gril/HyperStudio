package studioplan_test

import (
	"errors"
	"strings"
	"testing"

	"video-canvas/internal/studioplan"
)

func TestRejectInvalidInput(t *testing.T) {
	for label, edit := range map[string]func(*studioplan.Input){
		"空主题":        func(i *studioplan.Input) { i.Topic = " " },
		"非法模式":       func(i *studioplan.Input) { i.Mode = "news" },
		"无参考":        func(i *studioplan.Input) { i.Mode = "reference" },
		"非授予参考模式不上传": func(i *studioplan.Input) { i.Reference = []byte("video") },
		"不支持画幅":      func(i *studioplan.Input) { i.Ratio = "20:9" },
		"重复编号":       func(i *studioplan.Input) { i.Assets[0].ID = 91 },
		"零编号":        func(i *studioplan.Input) { i.Assets[0].ID = 0 },
		"无视频时长":      func(i *studioplan.Input) { i.Assets[0].DurationMS = 0 },
		"非法媒体":       func(i *studioplan.Input) { i.Assets[0].Kind = "audio" },
		"非法关键帧":      func(i *studioplan.Input) { i.Assets[0].FrameJPEG = []byte("png") },
		"素材超量":       func(i *studioplan.Input) { i.Assets = make([]studioplan.Asset, 25) },
		"时长过短":       func(i *studioplan.Input) { i.DurationMS = 100 },
		"时长过长":       func(i *studioplan.Input) { i.DurationMS = 1800001 },
		"切点乱序":       func(i *studioplan.Input) { i.CutsMS = []int64{30, 21} },
		"切点负值":       func(i *studioplan.Input) { i.CutsMS = []int64{-2} },
		"长文超出限制":     func(i *studioplan.Input) { i.Topic = strings.Repeat("超", 40001) },
	} {
		t.Run(label, func(t *testing.T) {
			in, _ := fixture()
			edit(&in)
			if err := in.Validate(); !errors.Is(err, studioplan.ErrInvalidInput) {
				t.Errorf("无效输入应被拒绝，实际 %v", err)
			}
		})
	}
}

func TestRejectInvalidPlan(t *testing.T) {
	for label, edit := range map[string]func(*studioplan.Plan){
		"空方案":       func(p *studioplan.Plan) { p.Shots = nil },
		"缺正文":       func(p *studioplan.Plan) { p.Body = " " },
		"超出素材范围":    func(p *studioplan.Plan) { p.Shots[0].InMS = 4600; p.Shots[0].OutMS = 6600 },
		"无权素材":      func(p *studioplan.Plan) { p.Shots[0].AssetID = 8 },
		"负时间":       func(p *studioplan.Plan) { p.Shots[0].InMS = -1000; p.Shots[0].OutMS = 1000 },
		"图片偏移":      func(p *studioplan.Plan) { p.Shots[0].AssetID = 91 },
		"新增镜头不应有编号": func(p *studioplan.Plan) { p.Shots[1].AssetID = 17 },
		"未知镜头类型":    func(p *studioplan.Plan) { p.Shots[1].Kind = "html" },
		"非法颜色":      func(p *studioplan.Plan) { p.Shots[1].Accent = "url(x)" },
		"非法样式":      func(p *studioplan.Plan) { p.Shots[1].Style = "script" },
		"无标题":       func(p *studioplan.Plan) { p.Shots[1].Title = "" },
		"缺提示词":      func(p *studioplan.Plan) { p.Shots[2].Prompt = "" },
		"合计不符":      func(p *studioplan.Plan) { p.Shots[1].OutMS++ },
		"镜头过短":      func(p *studioplan.Plan) { p.Shots[1].OutMS = 300; p.Shots[2].OutMS = 2700 },
		"非素材镜头偏移":   func(p *studioplan.Plan) { p.Shots[1].InMS = 1; p.Shots[1].OutMS++ },
		"即使总时长可用也不能有超长镜头": func(p *studioplan.Plan) { p.Shots[1].OutMS = 61000 },
	} {
		t.Run(label, func(t *testing.T) {
			in, p := fixture()
			edit(&p)
			if p.Shots != nil && p.Shots[1].OutMS > 60000 {
				in.DurationMS = 64500
			}
			if err := p.Validate(in); !errors.Is(err, studioplan.ErrInvalidPlan) {
				t.Errorf("无效方案应被拒绝，实际 %v", err)
			}
		})
	}
}

func TestImageAndNovelPlan(t *testing.T) {
	in, p := fixture()
	p.Shots[0].AssetID = 91
	p.Shots[0].InMS = 0
	p.Shots[0].OutMS = 2000
	if err := p.Validate(in); err != nil {
		t.Fatal(err)
	}
	in.Mode = "novel"
	in.Assets = nil
	in.DurationMS = 3000
	p.Shots = p.Shots[1:]
	if err := p.Validate(in); err != nil {
		t.Fatal(err)
	}
}
