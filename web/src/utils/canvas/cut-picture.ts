import {
  addAttached,
  addTrack,
  clipEnd,
  clipLength,
  mainTrack,
  MAX_IMAGE_MS,
  MIN_CLIP_MS,
  newId,
  overlapsAt,
  splitAt,
  updateClip,
} from "@/components/timeline-editor/model";
import type { EditorClip, EditorTimeline, EditError } from "@/components/timeline-editor/types";
import { canAddClips, cutClipHost, visualCuts } from "./cut-timeline";

/** 配画时采用的本片画面和解说区间。 */
export interface PictureDecision {
  /** 当时画面在主轨的起止毫秒。 */
  startMs: number;
  endMs: number;
  /** 原声起止毫秒。 */
  voiceStartMs: number;
  voiceEndMs: number;
  /** 本片取舍与适用条件。 */
  reason: string;
  condition?: string;
  /** 参考名称与观察时码。 */
  reference?: string;
}

/** 从导入画布恢复可读的配画依据。 */
export function readPictureDecision(clip: EditorClip) {
  const data = cutClipHost(clip)?.pictureDecision;
  if (
    !data ||
    typeof data.reason !== "string" ||
    (data.reference !== undefined && typeof data.reference !== "string") ||
    (data.condition !== undefined && typeof data.condition !== "string")
  )
    return null;
  if (
    ![data.startMs, data.endMs, data.voiceStartMs, data.voiceEndMs].every(
      (ms) => Number.isSafeInteger(ms) && ms >= 0,
    )
  )
    return null;
  return Math.max(data.startMs, data.voiceStartMs) < Math.min(data.endMs, data.voiceEndMs)
    ? data
    : null;
}

/** 能作为叙事锚点的独立配音和原片混音，按时间排列。 */
export function voiceClips(timeline: EditorTimeline) {
  return timeline.tracks
    .filter((t) => t.kind === "audio" && t.role === "voice" && !t.muted)
    .flatMap((t) => t.clips.filter((c) => c.type === "audio" && !c.muted && c.volume > 0))
    .sort((a, b) => a.startMs - b.startMs);
}

/** 原视频只引用一次。画面静音，并将同一区间、音量和淡变交给独立音轨。 */
export function detachSound(
  timeline: EditorTimeline,
  clipId: string,
): { timeline: EditorTimeline } | EditError {
  const main = mainTrack(timeline);
  const clip = main.clips.find((c) => c.id === clipId);
  const host = clip && cutClipHost(clip);
  if (!clip || clip.type !== "video" || !host?.assetId || !host.src || host.followNodeId)
    return { error: "请选择已固定的视频片段" };
  if (main.locked) return { error: "主轨已锁定" };
  if (main.muted || clip.muted || clip.volume === 0) return { error: "这段原声已静音" };
  if (voiceClips(timeline).some((c) => c.startMs < clipEnd(clip) && clipEnd(c) > clip.startMs))
    return { error: "此处已有配音，请先核对重叠时段" };
  const voices = timeline.tracks.filter((t) => t.kind === "audio" && t.role === "voice");
  let id = voices.find(
    (t) => !t.locked && !t.muted && !overlapsAt(t, clip.startMs, clipLength(clip)),
  )?.id;
  let next = timeline;
  if (!id) {
    if (voices.length) return { error: "配音轨已锁定、静音或此处已有片段" };
    const added = addTrack(timeline, "audio");
    if ("error" in added) return added;
    id = added.trackId;
    next = {
      ...added.timeline,
      tracks: added.timeline.tracks.map((t) =>
        t.id === id ? { ...t, name: "原片声音", role: "voice" } : t,
      ),
    };
  }
  const target = next.tracks.find((t) => t.id === id)!;
  if (!canAddClips(next, target.clips.length, 1)) return { error: "时间线片段数量已达上限" };
  const audio: EditorClip = {
    ...clip,
    id: newId(),
    type: "audio",
    ref: null,
    overlay: null,
    text: null,
    host: {
      assetId: host.assetId,
      src: host.src,
      durationMs: host.durationMs,
      label: (host.label || "视频") + " · 原声",
      sourceMedia: "video",
    },
  };
  return addAttached(updateClip(next, clip.id, { muted: true }), id, audio);
}

/** 一处可回放的句内切点，三个值均为片内时间（毫秒）。 */
export interface PictureCue {
  startMs: number;
  endMs: number;
  cutMs: number;
}

/** 用字幕时间定位到连续原声里的某句话，保留音轨和源时码。 */
export function voiceWindows(timeline: EditorTimeline, voice: EditorClip) {
  return timeline.tracks
    .filter((t) => t.kind === "text" && !t.hidden)
    .flatMap((t) => t.clips)
    .flatMap((caption) => {
      if (caption.text?.style !== "subtitle") return [];
      const startMs = Math.max(voice.startMs, caption.startMs);
      const endMs = Math.min(clipEnd(voice), clipEnd(caption));
      if (endMs - startMs < MIN_CLIP_MS) return [];
      const inMs = voice.inMs + startMs - voice.startMs;
      return [{ caption, line: { ...voice, startMs, inMs, outMs: inMs + endMs - startMs } }];
    })
    .sort((a, b) => a.line.startMs - b.line.startMs);
}

/** 优先采用保存的取舍，其次用唯一覆盖切点的字幕定位；有歧义时沿用原声区间。 */
export function pictureCues(timeline: EditorTimeline) {
  const shots = visualCuts(timeline);
  const byEnd = new Map(mainTrack(timeline).clips.map((clip) => [clipEnd(clip), clip]));
  return voiceClips(timeline).flatMap((line) => {
    const endMs = clipEnd(line);
    const windows = voiceWindows(timeline, line);
    return shots
      .filter((shot) => shot.startMs > line.startMs && shot.startMs < endMs)
      .map((shot) => {
        // 补镜可以从切点开始，也可以在这里结束，切回原画面。
        const cutMs = shot.startMs;
        const previous = byEnd.get(cutMs);
        const after = readPictureDecision(shot);
        const before = previous && readPictureDecision(previous);
        const decision =
          [after?.startMs === cutMs && after, before?.endMs === cutMs && before].find(
            (item) =>
              item &&
              item.voiceStartMs >= line.startMs &&
              item.voiceEndMs <= endMs &&
              item.voiceStartMs < cutMs &&
              cutMs < item.voiceEndMs,
          ) || null;
        const covering = decision
          ? []
          : windows.filter(({ line }) => line.startMs < cutMs && cutMs < clipEnd(line));
        const anchor = covering.length === 1 ? covering[0].line : line;
        const cue = {
          startMs: decision?.voiceStartMs ?? anchor.startMs,
          cutMs,
          endMs: decision?.voiceEndMs ?? clipEnd(anchor),
        };
        return { shot, line, cue, decision };
      });
  });
}

/** 参考片中切点在原句中的相对位置，按本句实长回算；越界的结果由试剪面板提示。 */
export function mapCue(cue: PictureCue, line: EditorClip) {
  const fraction = (cue.cutMs - cue.startMs) / (cue.endMs - cue.startMs);
  return line.startMs + Math.round(fraction * clipLength(line));
}

interface PictureOptions extends Pick<
  PictureDecision,
  "startMs" | "endMs" | "reason" | "condition" | "reference"
> {
  /** 本片选定的配音与主轨镜头。 */
  lineId: string;
  /** 可选字幕锚点，只用于定位当前配音里的短句。 */
  captionId?: string;
  clipId: string;
  /** 补镜版本和素材内的入点。 */
  source: EditorClip;
  inMs: number;
}

/** 一次只替换同一镜头内的等长区间，复用编辑器切分规则，旁白、字幕与其他镜头保持原时码。 */
export function replacePicture(
  timeline: EditorTimeline,
  options: PictureOptions,
): { timeline: EditorTimeline } | EditError {
  const { lineId, clipId, source, inMs, startMs, endMs } = options;
  const main = mainTrack(timeline);
  const target = main.clips.find((c) => c.id === clipId);
  const raw = voiceClips(timeline).find((c) => c.id === lineId);
  const voice =
    raw && options.captionId
      ? voiceWindows(timeline, raw).find((w) => w.caption.id === options.captionId)?.line
      : raw;
  if (main.locked) return { error: "主轨已锁定" };
  if (!target || !voice) return { error: "请选择本片的配音和画面" };
  if (cutClipHost(target)?.followNodeId) return { error: "请先固定要替换的画面版本" };
  if (target.type === "video" && !target.muted && !main.muted && target.volume > 0)
    return { error: "原镜包含声音，请先分离原声或静音" };
  const duration = endMs - startMs;
  if (
    ![inMs, startMs, endMs].every(Number.isSafeInteger) ||
    inMs < 0 ||
    startMs < target.startMs ||
    endMs > clipEnd(target) ||
    duration < MIN_CLIP_MS
  )
    return { error: "换画区间需在原镜内，且至少 0.5 秒" };
  if (startMs >= clipEnd(voice) || endMs <= voice.startMs)
    return { error: "换画区间未覆盖所选配音" };
  const data = cutClipHost(source);
  if (
    !data?.assetId ||
    !data.src ||
    data.followNodeId ||
    (source.type !== "image" && source.type !== "video")
  )
    return { error: "请选择固定的图片或视频" };
  const limit = source.type === "image" ? MAX_IMAGE_MS : data.durationMs;
  if (
    !limit ||
    !Number.isSafeInteger(limit) ||
    inMs + duration > limit ||
    (source.type === "image" && inMs !== 0)
  )
    return { error: "素材余量不足，请调整源入点或换画区间" };
  if (
    cutClipHost(target)?.assetId === data.assetId &&
    (target.type === "image" || inMs === target.inMs + startMs - target.startMs)
  )
    return { error: "这段画面与原剪相同" };
  const trimStart = startMs > target.startMs;
  const trimEnd = endMs < clipEnd(target);
  if (!canAddClips(timeline, main.clips.length, Number(trimStart) + Number(trimEnd)))
    return { error: "时间线片段数量已达上限" };
  let next = timeline;
  let id = clipId;
  if (trimStart) {
    const split = splitAt(next, id, startMs);
    if ("error" in split) return split;
    next = split.timeline;
    id = split.selectId;
  }
  if (trimEnd) {
    const split = splitAt(next, id, endMs);
    if ("error" in split) return split;
    next = split.timeline;
  }
  const pictureDecision: PictureDecision = {
    startMs,
    endMs,
    voiceStartMs: voice.startMs,
    voiceEndMs: clipEnd(voice),
    reason: options.reason.trim(),
    ...(options.reference?.trim() ? { reference: options.reference.trim() } : {}),
    ...(options.condition?.trim() ? { condition: options.condition.trim() } : {}),
  };
  return {
    timeline: updateClip(next, id, {
      type: source.type,
      inMs,
      outMs: inMs + duration,
      muted: true,
      ref: null,
      host: {
        assetId: data.assetId,
        src: data.src,
        label: data.label,
        durationMs: limit,
        pictureDecision,
      },
    }),
  };
}