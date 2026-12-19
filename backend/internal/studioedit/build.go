// Package studioedit 将绑定素材的剪辑计划转换为可编辑的连镜画布与后台合成快照。
package studioedit

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/studioplan"
)

// Build 只读取调用方已验证用户归属的素材，所有镜头（包括动效和补拍）应已绑定素材编号。
// 和前端 buildEdit 一样，画布和导出从同一套时间码派生。任一校验失败都不返回部分结果。
func Build(plan studioplan.Plan, ratio string, assets map[uint64]model.AssetView, voiceID, musicID uint64, mute bool) (graph json.RawMessage, tracks json.RawMessage, err error) {
	return BuildWithVoices(plan, ratio, assets, voiceID, nil, musicID, mute)
}

// BuildWithVoices 支持整轨配音或按镜头对齐的分段配音（shotVoices 键为镜头序号，值为音频素材编号）。
func BuildWithVoices(plan studioplan.Plan, ratio string, assets map[uint64]model.AssetView, voiceID uint64, shotVoices map[int]uint64, musicID uint64, mute bool) (graph json.RawMessage, tracks json.RawMessage, err error) {
	if !model.ValidCanvasCutRatio(ratio) || len(plan.Shots) == 0 || len(plan.Shots) > studioplan.MaxShots {
		return nil, nil, studioplan.ErrInvalidPlan
	}
	b := builder{assets: assets, used: map[uint64]drama.TimelineAsset{}, tracks: drama.DefaultTimeline(nil, nil)}
	starts := make([]int64, len(plan.Shots))
	durations := make([]int64, len(plan.Shots))
	for i, shot := range plan.Shots {
		starts[i] = b.at
		if err := b.addShot(i, shot, mute); err != nil {
			return nil, nil, err
		}
		durations[i] = b.at - starts[i]
	}
	if len(shotVoices) > 0 {
		if err := b.addShotVoices(shotVoices, starts, durations); err != nil {
			return nil, nil, err
		}
	} else if err := b.addAudio(voiceID, drama.RoleVoice, 100); err != nil {
		return nil, nil, err
	}
	if err := b.addAudio(musicID, drama.RoleMusic, 18); err != nil {
		return nil, nil, err
	}
	if err := drama.ValidateTimeline(b.tracks, nil, b.used); err != nil {
		return nil, nil, fmt.Errorf("校验时间线: %w", err)
	}
	tracks, err = json.Marshal(b.tracks)
	if err != nil {
		return nil, nil, err
	}
	graph, err = b.graph(ratio)
	if err != nil {
		return nil, nil, err
	}
	return graph, tracks, nil
}

type builder struct {
	assets map[uint64]model.AssetView
	tracks []drama.Track
	used   map[uint64]drama.TimelineAsset
	order  []uint64
	at     int64
}

func (b *builder) use(a model.AssetView) {
	if _, ok := b.used[a.ID]; ok {
		return
	}
	b.used[a.ID] = drama.TimelineAsset{Media: a.Kind, DurationMS: a.DurationMs}
	b.order = append(b.order, a.ID)
}

func mediaLimit(a model.AssetView) int64 {
	if a.Kind == drama.MediaImage {
		return drama.MaxImageMS
	}
	return a.DurationMs
}

func (b *builder) addShot(i int, shot studioplan.Shot, mute bool) error {
	a, ok := b.assets[shot.AssetID]
	if !ok || a.ID == 0 || a.ID != shot.AssetID || (a.Kind != drama.MediaVideo && a.Kind != drama.MediaImage) {
		return fmt.Errorf("第 %d 镜没有可用画面", i+1)
	}
	if shot.InMS < 0 || shot.OutMS <= shot.InMS || shot.OutMS > mediaLimit(a) || (a.Kind == drama.MediaImage && shot.InMS != 0) {
		return fmt.Errorf("第 %d 镜的入出点越界", i+1)
	}
	ms := shot.OutMS - shot.InMS
	if ms < drama.MinClipMS || ms > drama.MaxTimelineMS-b.at {
		return errors.New("单镜时长至少 0.5 秒，总时长不超过 30 分钟")
	}
	b.use(a)
	main := &b.tracks[drama.MainTrack(b.tracks)]
	suffix := strconv.Itoa(i + 1)
	main.Clips = append(main.Clips, drama.TimelineClip{
		ID: "shot-" + suffix, Kind: drama.ClipAsset, AssetID: a.ID, Media: a.Kind,
		InMS: shot.InMS, OutMS: shot.OutMS, Muted: mute, Volume: 100,
	})
	if text := strings.TrimSpace(shot.Subtitle); text != "" {
		b.tracks[0].Clips = append(b.tracks[0].Clips, drama.TimelineClip{
			ID: "caption-" + suffix, Kind: drama.ClipText, StartMS: b.at, OutMS: ms, Volume: 100,
			Text: text, Style: drama.TextSubtitle, Pos: drama.PosBottom, Size: 100,
		})
	}
	b.at += ms
	return nil
}

func (b *builder) addShotVoices(shotVoices map[int]uint64, starts, durations []int64) error {
	voiceTrackIdx := -1
	for i, tr := range b.tracks {
		if tr.Role == drama.RoleVoice {
			voiceTrackIdx = i
			break
		}
	}
	if voiceTrackIdx < 0 {
		return errors.New("缺少配音轨道")
	}
	clips := make([]drama.TimelineClip, 0, len(shotVoices))
	for i := range starts {
		id := shotVoices[i]
		if id == 0 {
			continue
		}
		a, ok := b.assets[id]
		if !ok || a.ID != id || a.Kind != drama.MediaAudio || a.DurationMs < drama.MinClipMS {
			return errors.New("请重新选择有效配音")
		}
		b.use(a)
		clipLen := min(durations[i], a.DurationMs)
		if clipLen < drama.MinClipMS {
			continue
		}
		clips = append(clips, drama.TimelineClip{
			ID:      "voice-shot-" + strconv.Itoa(i+1),
			Kind:    drama.ClipAsset,
			AssetID: id,
			Media:   a.Kind,
			StartMS: starts[i],
			InMS:    0,
			OutMS:   clipLen,
			Volume:  100,
		})
	}
	b.tracks[voiceTrackIdx].Clips = clips
	return nil
}

func (b *builder) addAudio(id uint64, role string, volume int) error {
	if id == 0 {
		return nil
	}
	a, ok := b.assets[id]
	if !ok || a.ID != id || a.Kind != drama.MediaAudio || a.DurationMs < drama.MinClipMS {
		return errors.New("请重新选择有效音频")
	}
	b.use(a)
	for i, tr := range b.tracks {
		if tr.Role == role {
			b.tracks[i].Clips = []drama.TimelineClip{{
				ID: role + "-clip", Kind: drama.ClipAsset, AssetID: id, Media: a.Kind,
				OutMS: min(b.at, a.DurationMs), Volume: volume,
			}}
			return nil
		}
	}
	return errors.New("缺少音频轨道")
}
