package repository

import (
	"encoding/json"
	"slices"

	"video-canvas/internal/drama"
	"video-canvas/internal/model"
)

// validCollaborationTimeline 校验协作提交的剪辑轨道及片段结构。
func validCollaborationTimeline(timeline collaborationObject) bool {
	const trackLimit = 1 + drama.MaxOverlayTracks + drama.MaxTextTracks + drama.MaxAudioTracks
	if ratio, exists := timeline["ratio"]; exists {
		text, ok := ratio.(string)
		if !ok || !model.ValidCanvasCutRatio(text) {
			return false
		}
	}
	return collaborationObjectFields(timeline, "ratio", "", "", "tracks") &&
		collaborationObjects(timeline["tracks"], trackLimit, validCollaborationTimelineTrack)
}

// validCollaborationTimelineTrack 校验轨道元数据和片段列表。
func validCollaborationTimelineTrack(track collaborationObject) bool {
	if !collaborationObjectFields(track, "id kind name", "", "muted hidden locked", "role clips") {
		return false
	}
	kind, _ := track["kind"].(string)
	id, _ := track["id"].(string)
	if !validCollaborationRecordID(id) || !slices.Contains([]string{drama.TrackMain, drama.TrackOverlay, drama.TrackAudio, drama.TrackText}, kind) {
		return false
	}
	if role := track["role"]; role != nil && role != drama.RoleVoice && role != drama.RoleMusic && role != drama.RoleSfx {
		return false
	}
	return collaborationObjects(track["clips"], drama.MaxClipsPerTrack, validCollaborationTimelineClip)
}

// validCollaborationTimelineClip 检查编辑参数，并限制素材信息为标识和显示用元数据。
func validCollaborationTimelineClip(clip collaborationObject) bool {
	if !collaborationObjectFields(clip, "id type", "volume", "muted", "ref startMs inMs outMs fadeInMs fadeOutMs overlay text host") {
		return false
	}
	id, _ := clip["id"].(string)
	kind, _ := clip["type"].(string)
	if !validCollaborationRecordID(id) || !slices.Contains([]string{"video", "image", "audio", "text"}, kind) || clip["ref"] != nil {
		return false
	}
	for _, key := range []string{"startMs", "inMs", "outMs", "fadeInMs", "fadeOutMs"} {
		if !validCollaborationTimelineMillis(clip[key]) {
			return false
		}
	}
	overlay, _ := clip["overlay"].(collaborationObject)
	text, _ := clip["text"].(collaborationObject)
	host, _ := clip["host"].(collaborationObject)
	return (clip["overlay"] == nil || collaborationObjectFields(overlay, "", "x y scale opacity", "", "")) &&
		(clip["text"] == nil || collaborationObjectFields(text, "text style pos", "size", "", "")) &&
		(clip["host"] == nil || validCollaborationTimelineHost(kind, host))
}

// validCollaborationTimelineHost 允许导入后暂缺素材的片段继续保留原来的标题和时长。
func validCollaborationTimelineHost(kind string, host collaborationObject) bool {
	return kind != "text" && collaborationObjectFields(host, "assetId label", "", "", "durationMs") &&
		(host["durationMs"] == nil || validCollaborationTimelineMillis(host["durationMs"]))
}

// validCollaborationTimelineMillis 校验前端能精确计算的非负整数毫秒值。
func validCollaborationTimelineMillis(value any) bool {
	number, ok := value.(json.Number)
	if !ok {
		return false
	}
	millis, err := number.Int64()
	return err == nil && millis >= 0 && millis <= 1<<53-1
}

// visitCollaborationTimelineReferences 让剪辑片段复用协作素材导入与成员地址投影。
func visitCollaborationTimelineReferences(timeline collaborationObject, visit collaborationReference) error {
	tracks, _ := timeline["tracks"].([]any)
	for _, item := range tracks {
		track, _ := item.(collaborationObject)
		clips, _ := track["clips"].([]any)
		for _, item := range clips {
			clip, _ := item.(collaborationObject)
			host, _ := clip["host"].(collaborationObject)
			if _, hasAsset := host["assetId"]; hasAsset {
				kind, _ := clip["type"].(string)
				if err := visit(host, "src", kind); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
