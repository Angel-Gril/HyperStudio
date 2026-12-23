import {
  clipEnd,
  insertMain,
  mainTrack,
  MAX_IMAGE_MS,
  MIN_CLIP_MS,
  newId,
  updateClip,
} from "@/components/timeline-editor/model";
import type { EditorClip, EditorTimeline } from "@/components/timeline-editor/types";
import { cutClipHost, canAddClips, MAX_CUT_MS, medianShotMs, visualCuts } from "./cut-timeline";

/** 末镜上的剪辑依据。只保存当时的判断与时码，不把参考素材带进作品。 */
export interface EndingDecision {
  /** 延长原镜或另接画面。 */
  method: "extend" | "append";
  /** 更改前的主轨末端（毫秒）。 */
  beforeMs: number;
  /** 采用时的主轨末端（毫秒）。 */
  afterMs: number;
  /** 本片的选择理由。 */
  reason: string;
  /** 参考来源和实测区间，缺省表示独立判断。 */
  reference?: string;
  /** 经验适用或失效的条件。 */
  condition?: string;
  /** 混合原声里手工标记的落句位置，毫秒。 */
  voiceEndMs?: number;
}

/** 可选的观察记录，随选择写入片段。 */
type Notes = Pick<EndingDecision, "reference" | "condition" | "voiceEndMs">;

/** 本地草稿和导入文件可能来自旧客户端，异常字段不参与显示或推断。 */
export function readEndingDecision(clip: EditorClip) {
  const saved = cutClipHost(clip)?.endingDecision;
  if (
    !saved ||
    (saved.method !== "extend" && saved.method !== "append") ||
    typeof saved.reason !== "string" ||
    (saved.reference !== undefined && typeof saved.reference !== "string") ||
    (saved.condition !== undefined && typeof saved.condition !== "string") ||
    !Number.isSafeInteger(saved.beforeMs) ||
    saved.beforeMs < 0 ||
    !Number.isSafeInteger(saved.afterMs) ||
    saved.afterMs <= saved.beforeMs ||
    (saved.voiceEndMs !== undefined &&
      (!Number.isSafeInteger(saved.voiceEndMs) ||
        saved.voiceEndMs < 0 ||
        saved.voiceEndMs > saved.afterMs))
  )
    return null;
  return saved;
}

/** 只量可听配音轨的末端，混合在视频里的说话声需要人工标记。 */
export function endingEvidence(timeline: EditorTimeline) {
  const main = mainTrack(timeline);
  const last = main.clips.at(-1);
  if (!last) return null;
  let voiceEndMs: number | null = null;
  let mixEndMs: number | null = null;
  let musicEndMs: number | null = null;
  for (const track of timeline.tracks) {
    if (track.kind !== "audio" || track.muted) continue;
    for (const clip of track.clips) {
      if (clip.muted || clip.volume === 0) continue;
      if (track.role === "voice") {
        if (cutClipHost(clip)?.sourceMedia === "video")
          mixEndMs = Math.max(mixEndMs ?? 0, clipEnd(clip));
        else voiceEndMs = Math.max(voiceEndMs ?? 0, clipEnd(clip));
      }
      if (track.role === "music") musicEndMs = Math.max(musicEndMs ?? 0, clipEnd(clip));
    }
  }
  const endMs = clipEnd(last);
  const saved = readEndingDecision(last);
  const manual = voiceEndMs === null || (mixEndMs !== null && mixEndMs >= voiceEndMs);
  if (manual) voiceEndMs = saved?.afterMs === endMs ? (saved.voiceEndMs ?? null) : null;
  const beatMs = medianShotMs(visualCuts(timeline).map((clip) => clip.startMs));
  return {
    endMs,
    manual,
    voiceEndMs,
    musicEndMs,
    beatMs,
    gapMs: voiceEndMs === null ? null : endMs - voiceEndMs,
  };
}

/** 同样的落句关系，按两片去掉末镜后的镜长中位数换算。缺少证据时交给剪辑者。 */
export function suggestGap(
  reference: { beatMs: number | null; gapMs: number | null },
  beatMs: number | null,
) {
  if (!reference.beatMs || !beatMs || reference.gapMs === null || reference.gapMs <= 0) return null;
  return Math.round((reference.gapMs * beatMs) / reference.beatMs);
}

/** 片长用主轨末端，余量用源出点。自由摆放的音轨可以比主轨长。 */
export function inspectEnding(timeline: EditorTimeline, sourceMs: number) {
  const evidence = endingEvidence(timeline);
  const main = mainTrack(timeline);
  const last = main.clips.at(-1);
  if (!evidence || !last) return null;
  const limit = last.type === "image" ? Math.min(MAX_IMAGE_MS, sourceMs) : sourceMs;
  const roomMs = Number.isSafeInteger(limit)
    ? Math.max(0, Math.min(limit - last.outMs, MAX_CUT_MS - evidence.endMs))
    : 0;
  return { ...evidence, last, locked: main.locked, roomMs };
}

function decision(
  method: EndingDecision["method"],
  beforeMs: number,
  extraMs: number,
  reason: string,
  notes?: Notes,
): EndingDecision {
  const reference = notes?.reference?.trim();
  const condition = notes?.condition?.trim();
  return {
    method,
    beforeMs,
    afterMs: beforeMs + extraMs,
    reason: reason.trim(),
    ...(notes?.voiceEndMs !== undefined ? { voiceEndMs: notes.voiceEndMs } : {}),
    ...(reference ? { reference } : {}),
    ...(condition ? { condition } : {}),
  };
}

/** 草案由原时间线生成，切换预览或重复调参都不会叠加秒数。 */
export function proposeEnding(
  timeline: EditorTimeline,
  sourceMs: number,
  extraMs: number,
  reason: string,
  notes?: Notes,
) {
  const info = inspectEnding(timeline, sourceMs);
  if (
    !info ||
    info.locked ||
    !Number.isSafeInteger(extraMs) ||
    extraMs <= 0 ||
    extraMs > info.roomMs ||
    (info.gapMs ?? 0) + extraMs < 0
  )
    return null;
  const host = cutClipHost(info.last);
  if (host?.followNodeId || !host?.assetId) return null;
  return updateClip(timeline, info.last.id, {
    outMs: info.last.outMs + extraMs,
    host: { ...host, endingDecision: decision("extend", info.endMs, extraMs, reason, notes) },
  });
}

/** 接入一段固定素材，源声默认静音，避免换景时混入下一句解说或另一首配乐。 */
export function appendEnding(
  timeline: EditorTimeline,
  source: EditorClip,
  inMs: number,
  lengthMs: number,
  reason: string,
  notes?: Notes,
) {
  const main = mainTrack(timeline);
  const evidence = endingEvidence(timeline);
  const host = cutClipHost(source);
  if (!evidence || main.locked || !host?.assetId || host.followNodeId || !host.src) return null;
  if (!canAddClips(timeline, main.clips.length, 1) || evidence.endMs + lengthMs > MAX_CUT_MS)
    return null;
  if (source.type !== "video" && source.type !== "image") return null;
  if (source.type === "image" && inMs !== 0) return null;
  const limit = source.type === "image" ? MAX_IMAGE_MS : host.durationMs;
  if (
    !limit ||
    !Number.isSafeInteger(limit) ||
    !Number.isSafeInteger(inMs) ||
    inMs < 0 ||
    !Number.isSafeInteger(lengthMs) ||
    lengthMs < MIN_CLIP_MS ||
    inMs + lengthMs > limit ||
    (evidence.gapMs ?? 0) + lengthMs < 0
  )
    return null;
  return insertMain(timeline, main.clips.length, {
    ...source,
    id: newId(),
    inMs,
    outMs: inMs + lengthMs,
    muted: true,
    ref: null,
    fadeInMs: 0,
    fadeOutMs: 0,
    overlay: null,
    host: {
      assetId: host.assetId,
      src: host.src,
      label: host.label,
      durationMs: limit,
      endingDecision: decision("append", evidence.endMs, lengthMs, reason, notes),
    },
  });
}

/** 仅延续原本和画面齐尾的最后一段固定录音。若源余量不足，保留原淡出位置。 */
export function continueEndingAudio(timeline: EditorTimeline, beforeMs: number, extraMs: number) {
  if (!Number.isSafeInteger(extraMs) || extraMs <= 0) return timeline;
  let next = timeline;
  for (const track of timeline.tracks) {
    if (
      track.kind !== "audio" ||
      track.locked ||
      track.muted ||
      (track.role !== "music" && track.role !== "sfx")
    )
      continue;
    const tail = track.clips.at(-1);
    if (!tail || tail.muted || tail.volume === 0 || clipEnd(tail) !== beforeMs) continue;
    const data = cutClipHost(tail);
    if (
      !data?.assetId ||
      !data.src ||
      data.followNodeId ||
      !data.durationMs ||
      !Number.isSafeInteger(data.durationMs) ||
      data.durationMs - tail.outMs < extraMs
    )
      continue;
    next = updateClip(next, tail.id, { outMs: tail.outMs + extraMs });
  }
  return next;
}