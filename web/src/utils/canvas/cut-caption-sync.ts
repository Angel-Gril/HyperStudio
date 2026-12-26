import { clipEnd, mainTrack } from "@/components/timeline-editor/model";
import type { EditorClip, EditorTimeline } from "@/components/timeline-editor/types";
import { voiceClips } from "./cut-picture";
import { cutClipHost } from "./cut-timeline";

/** 30 fps 时间线上容许一帧以内的毫秒取整误差。 */
const FRAME_MS = 1000 / 30;

/** 同源烧录字幕的交集区间。换画时只提议覆盖当前声音的部分。 */
export function burnedCaptionRange(
  clip: EditorClip,
  voice: EditorClip,
  from = clip.startMs,
  to = clipEnd(clip),
) {
  const data = cutClipHost(clip);
  const sound = cutClipHost(voice);
  const assetId = sound?.burnedSubtitleSourceId;
  if (
    !assetId ||
    typeof assetId !== "string" ||
    sound?.followNodeId ||
    clip.type !== "video" ||
    data?.followNodeId ||
    data?.assetId !== assetId
  )
    return null;
  const startMs = Math.max(clip.startMs, voice.startMs, from);
  const endMs = Math.min(clipEnd(clip), clipEnd(voice), to);
  if (!(startMs < endMs)) return null;
  const pictureMs = clip.inMs + startMs - clip.startMs;
  const voiceMs = voice.inMs + startMs - voice.startMs;
  const offsetMs = pictureMs - voiceMs;
  return Math.abs(offsetMs) > FRAME_MS ? { startMs, endMs, pictureMs, voiceMs, offsetMs } : null;
}

/** 导出前可定位的原声与字幕时码差异，区间按当前成片时间计算。 */
export interface CaptionIssue {
  /** 烧录字幕、独立字幕或原声缺失。 */
  kind: "burned" | "subtitle" | "missing";
  /** 需要回看的当前片段 ID。 */
  clipId: string;
  /** 所在轨道内从 1 开始的片段序号。 */
  index: number;
  /** 需要回看的起点，毫秒。 */
  startMs: number;
  /** 需要回看的终点，毫秒。 */
  endMs: number;
  /** 烧录字幕在交叠起点的画面源时码，毫秒。 */
  pictureMs?: number;
  /** 交叠起点的配音源时码，毫秒。 */
  voiceMs?: number;
  /** 字幕对应的源时码减去实际配音源时码，毫秒。 */
  offsetMs?: number;
}

/** 换画本身合法。只核查被明确标为与声音共用时码的画面，按每段实际发声区间计算。 */
function burnedIssues(timeline: EditorTimeline, voices: EditorClip[]) {
  const issues: CaptionIssue[] = [];
  const main = mainTrack(timeline);
  for (const voice of voices) {
    if (!cutClipHost(voice)?.burnedSubtitleSourceId) continue;
    for (const [index, clip] of main.clips.entries()) {
      const range = burnedCaptionRange(clip, voice);
      if (range) issues.push({ kind: "burned", clipId: clip.id, index: index + 1, ...range });
    }
  }
  return issues;
}

/** 一句可被切成多条字幕或由多段原声覆盖。保留在原句源区间内的子片段仍然有效。 */
function subtitleIssue(clip: EditorClip, index: number, voices: EditorClip[]): CaptionIssue | null {
  const anchor = cutClipHost(clip)?.captionAudio;
  if (
    !anchor ||
    typeof anchor.assetId !== "string" ||
    !anchor.assetId ||
    !Number.isSafeInteger(anchor.inMs) ||
    !Number.isSafeInteger(anchor.outMs) ||
    anchor.inMs < 0 ||
    anchor.outMs <= anchor.inMs
  )
    return null;
  const end = clipEnd(clip);
  const target = { clipId: clip.id, index: index + 1 };
  const matching = voices.filter(
    (v) =>
      cutClipHost(v)?.assetId === anchor.assetId && v.startMs < end && clipEnd(v) > clip.startMs,
  );
  // 同素材可出现在多条配音轨。先合并仍覆盖原句的部分，再向用户报告首个缺口。
  const ranges = matching
    .map((voice) => {
      const base = voice.startMs - voice.inMs;
      return {
        start: Math.max(voice.startMs, base + anchor.inMs),
        end: Math.min(clipEnd(voice), base + anchor.outMs),
      };
    })
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  let startMs = clip.startMs;
  let endMs = end;
  for (const range of ranges) {
    if (range.start > startMs + FRAME_MS) {
      endMs = Math.min(end, range.start);
      break;
    }
    startMs = Math.max(startMs, range.end);
  }
  if (endMs - startMs <= FRAME_MS) return null;
  const voice = matching.find((v) => v.startMs <= startMs + FRAME_MS && clipEnd(v) > startMs);
  if (!voice)
    return {
      ...target,
      kind: "missing",
      startMs,
      endMs: Math.min(endMs, matching.find((v) => v.startMs > startMs)?.startMs ?? endMs),
    };
  const voiceMs = voice.inMs + startMs - voice.startMs;
  const early = Math.max(0, anchor.inMs - voiceMs);
  const late = Math.min(0, anchor.outMs - (voiceMs + Math.min(end, clipEnd(voice)) - startMs));
  const offsetMs = early >= -late ? early : late;
  return { ...target, kind: "subtitle", startMs, endMs, voiceMs, offsetMs };
}

/** 每次从当前时间线计算，重排、静音、撤销和画布重载均使用同一份判断。 */
export function inspectCaptionSync(timeline: EditorTimeline) {
  const voices = voiceClips(timeline).filter((clip) => !cutClipHost(clip)?.followNodeId);
  const issues = burnedIssues(timeline, voices);
  for (const track of timeline.tracks) {
    if (track.kind !== "text" || track.hidden) continue;
    for (const [index, clip] of track.clips.entries()) {
      if (clip.text?.style !== "subtitle") continue;
      const issue = subtitleIssue(clip, index, voices);
      if (issue) issues.push(issue);
    }
  }
  return issues.sort((a, b) => a.startMs - b.startMs);
}

/** 只用于定位试听。最后一条可见字幕未绑定或已经偏移时，不回退到更早的一句。 */
export function lastLinkedCaption(timeline: EditorTimeline) {
  const last = timeline.tracks
    .filter((t) => t.kind === "text" && !t.hidden)
    .flatMap((t) => t.clips)
    .filter((c) => c.text?.style === "subtitle")
    .sort((a, b) => clipEnd(b) - clipEnd(a))[0];
  if (!last || !cutClipHost(last)?.captionAudio) return null;
  const voices = voiceClips(timeline).filter((v) => !cutClipHost(v)?.followNodeId);
  if (subtitleIssue(last, 0, voices)) return null;
  return { startMs: last.startMs, endMs: clipEnd(last) };
}
