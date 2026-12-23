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
	if kind == "text" || !collaborationObjectFields(host, "assetId label sourceMedia", "", "", "durationMs endingDecision pictureDecision") {
		return false
	}
	if host["durationMs"] != nil && !validCollaborationTimelineMillis(host["durationMs"]) {
		return false
	}
	if source, exists := host["sourceMedia"]; exists && (kind != "audio" || source != "video") {
		return false
	}
	if raw, exists := host["pictureDecision"]; exists {
		decision, _ := raw.(collaborationObject)
		if (kind != "video" && kind != "image") || !validPictureDecision(decision) {
			return false
		}
	}
	if raw, exists := host["endingDecision"]; exists {
		decision, _ := raw.(collaborationObject)
		return (kind == "video" || kind == "image") && validEndingDecision(decision)
	}
	return true
}

// validPictureDecision 配画只记录本片与原声的相交区间。片段的源入出点仍由片段本身管理。
func validPictureDecision(decision collaborationObject) bool {
	if !collaborationObjectFields(decision, "reason reference condition", "", "", "startMs endMs voiceStartMs voiceEndMs") {
		return false
	}
	for _, key := range []string{"startMs", "endMs", "voiceStartMs", "voiceEndMs"} {
		if !validCollaborationTimelineMillis(decision[key]) {
			return false
		}
	}
	start, _ := decision["startMs"].(json.Number).Int64()
	end, _ := decision["endMs"].(json.Number).Int64()
	voiceStart, _ := decision["voiceStartMs"].(json.Number).Int64()
	voiceEnd, _ := decision["voiceEndMs"].(json.Number).Int64()
	_, ok := decision["reason"].(string)
	return ok && max(start, voiceStart) < min(end, voiceEnd)
}

// validEndingDecision 只允许回看时码和文字依据，参考片不能借此携带新的素材地址。
func validEndingDecision(decision collaborationObject) bool {
	if !collaborationObjectFields(decision, "method reason reference condition", "", "", "beforeMs afterMs voiceEndMs") {
		return false
	}
	if decision["method"] != "extend" && decision["method"] != "append" {
		return false
	}
	if !validCollaborationTimelineMillis(decision["beforeMs"]) || !validCollaborationTimelineMillis(decision["afterMs"]) {
		return false
	}
	if endpoint, ok := decision["voiceEndMs"]; ok && !validCollaborationTimelineMillis(endpoint) {
		return false
	}
	before, _ := decision["beforeMs"].(json.Number).Int64()
	after, _ := decision["afterMs"].(json.Number).Int64()
	_, hasReason := decision["reason"].(string)
	return hasReason && after > before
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
				if kind == "audio" && host["sourceMedia"] == "video" {
					kind = "video"
				}
				if err := visit(host, "src", kind); err != nil {
					return err
				}
			}
		}
	}
	return nil
}