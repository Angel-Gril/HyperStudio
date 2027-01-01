import {
  clipEnd,
  clipLength,
  mainTrack,
  MIN_CLIP_MS,
  overlapsAt,
  sourceTimesJoin,
} from "@/components/timeline-editor/model";
import type { EditorClip, EditorTimeline } from "@/components/timeline-editor/types";
import { voiceClips } from "./cut-picture";
import { cutClipHost } from "./cut-timeline";

/** 原主轨里连续的一组，只有画面次序发生变化。 */
export interface CutOrder {
  /** 组首在原主轨的位置，从 0 开始。 */
  index: number;
  /** 按源片时间排列的原主轨下标。 */
  order: number[];
  /** 成片中试排区间的起止毫秒。 */
  startMs: number;
  /** 组尾出点，毫秒。 */
  endMs: number;
}

/** 只有同一固定视频的静音片段能交换。对已绑定的烧录字幕和叠加画面保留原关系。 */
function orderSources(timeline: EditorTimeline) {
  const main = mainTrack(timeline);
  const overlays = timeline.tracks.filter((t) => t.kind === "overlay" && !t.hidden);
  const voices = voiceClips(timeline);
  return main.clips.map((clip) => {
    const data = cutClipHost(clip);
    if (
      clip.type !== "video" ||
      !data?.assetId ||
      !data.src ||
      data.followNodeId ||
      (!main.muted && !clip.muted && clip.volume > 0) ||
      clip.fadeInMs ||
      clip.fadeOutMs ||
      !Number.isSafeInteger(clip.inMs) ||
      !Number.isSafeInteger(clip.outMs) ||
      clip.inMs < 0 ||
      clipLength(clip) < MIN_CLIP_MS ||
      (data.durationMs !== undefined && clip.outMs > data.durationMs)
    )
      return null;
    if (overlays.some((t) => overlapsAt(t, clip.startMs, clipLength(clip)))) return null;
    if (
      voices.some(
        (v) =>
          cutClipHost(v)?.burnedSubtitleSourceId === data.assetId &&
          v.startMs < clipEnd(clip) &&
          clipEnd(v) > clip.startMs,
      )
    )
      return null;
    return data.assetId;
  });
}

/** 查找能从头到尾接回的最长连续区间。缺口、重用和素材变化留给手工判断。 */
function contiguousOrder(clips: EditorClip[], sources: (string | null)[], start: number) {
  let earliest = clips[start].inMs;
  let latest = clips[start].outMs;
  let duration = clipLength(clips[start]);
  let match: number[] = [];
  for (let i = start + 1; i < clips.length && sources[i] === sources[start]; i++) {
    if (clipEnd(clips[i - 1]) !== clips[i].startMs) break;
    earliest = Math.min(earliest, clips[i].inMs);
    latest = Math.max(latest, clips[i].outMs);
    duration += clipLength(clips[i]);
    /** 只检查首尾都将移动且总长能覆盖源区间的候选，每个接点允许 1 ms 舍入差。 */
    if (
      earliest === clips[start].inMs ||
      latest === clips[i].outMs ||
      Math.abs(latest - earliest - duration) > i - start
    )
      continue;
    const order = Array.from({ length: i - start + 1 }, (_, offset) => start + offset).sort(
      (a, b) => clips[a].inMs - clips[b].inMs,
    );
    if (order.every((index, j) => j === 0 || sourceTimesJoin(clips[order[j - 1]], clips[index])))
      match = order;
  }
  return match;
}

/** 顺剪中保持原位的镜头把两处独立的试排分开。跨越该镜的交换仍须整组试听。 */
export function inspectCutOrder(timeline: EditorTimeline): CutOrder[] {
  const { clips, locked } = mainTrack(timeline);
  if (locked) return [];
  const sources = orderSources(timeline);
  const groups: CutOrder[] = [];
  for (let i = 0; i < clips.length; i++) {
    if (!sources[i]) continue;
    const order = contiguousOrder(clips, sources, i);
    if (!order.length) continue;
    let first = 0;
    let furthest = i - 1;
    for (let j = 0; j <= order.length; j++) {
      if (j === order.length || (order[j] === i + j && furthest < i + j)) {
        if (j > first)
          groups.push({
            index: i + first,
            order: order.slice(first, j),
            startMs: clips[i + first].startMs,
            endMs: clipEnd(clips[i + j - 1]),
          });
        first = j + 1;
      }
      if (j < order.length) furthest = Math.max(furthest, order[j]);
    }
    i += order.length - 1;
  }
  return groups;
}

/** 还原工程里留给剪辑者的顺序和取舍，忽略旧版或损坏的附注。 */
export function readOrderDecision(clip: EditorClip) {
  const data = cutClipHost(clip)?.orderDecision;
  return data &&
    typeof data.sequence === "string" &&
    typeof data.condition === "string" &&
    typeof data.reason === "string"
    ? data
    : null;
}

/** 只重算选区内的起点。校验提案仍适用于当前主轨，时间线的其他轨道按原样复用。 */
export function proposeCutOrder(
  timeline: EditorTimeline,
  group: CutOrder,
  reason: string,
  condition: string,
): EditorTimeline | null {
  const main = mainTrack(timeline);
  const valid = inspectCutOrder(timeline).find((g) => g.index === group.index);
  if (
    !valid ||
    valid.startMs !== group.startMs ||
    valid.endMs !== group.endMs ||
    valid.order.length !== group.order.length ||
    !valid.order.every((value, i) => value === group.order[i])
  )
    return null;
  const orderDecision = {
    sequence: group.order.map((index) => index + 1).join(" → "),
    reason: reason.trim(),
    condition: condition.trim(),
  };
  const clips = main.clips.slice();
  let at = group.startMs;
  for (const [offset, index] of group.order.entries()) {
    const clip = main.clips[index];
    clips[group.index + offset] = {
      ...clip,
      startMs: at,
      host: { ...cutClipHost(clip), orderDecision },
    };
    at += clipLength(clip);
  }
  return {
    ...timeline,
    tracks: timeline.tracks.map((track) => (track === main ? { ...main, clips } : track)),
  };
}
