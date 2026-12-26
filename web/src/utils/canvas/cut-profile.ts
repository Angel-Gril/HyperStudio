import { clipEnd, clipLength, mainTrack, timelineEnd } from "@/components/timeline-editor/model";
import type { EditorClip, EditorTimeline } from "@/components/timeline-editor/types";
import { voiceClips } from "./cut-picture";
import { isSourceMix, visualCuts } from "./cut-timeline";

/**
 * 可迁移的剪辑特征，只描述当前时间线里实际观察到的分布。
 * 这些数值用于和参考片比较，不直接推导下一处切点。
 */
export type CutProfile = {
  /** 时间线结束点，单位为毫秒。 */
  durationMs: number;
  /** 主轨中可见画面片段数量。 */
  visualShotCount: number;
  /** 主轨实际换镜次数。 */
  visualCutCount: number;
  /** 主轨画面片段长度分布，无法提取时为 null。 */
  shotLengthMs: Distribution | null;
  /** 原声片段合并后的时间线覆盖比例。 */
  voiceCoverage: number;
  /** 可识别的原声片段数量。 */
  voiceSegmentCount: number;
  /** 含混音标记的原声片段数量。 */
  mixedVoiceSegmentCount: number;
  /** 独立字幕合并后的时间线覆盖比例。 */
  captionCoverage: number;
  /** 独立字幕数量。 */
  captionCount: number;
  /** 最后一个画面片段的长度，单位为毫秒。 */
  finalShotMs: number | null;
  /** 数据量对应的可信度提示。 */
  quality: "insufficient" | "usable" | "strong";
  /** 影响解释范围的已知限制。 */
  caveats: string[];
};

export type Distribution = {
  /** 最短片段长度，单位为毫秒。 */
  min: number;
  /** 片段长度第 25 百分位，单位为毫秒。 */
  p25: number;
  /** 片段长度中位数，单位为毫秒。 */
  median: number;
  /** 片段长度第 75 百分位，单位为毫秒。 */
  p75: number;
  /** 最长片段长度，单位为毫秒。 */
  max: number;
};

function percentile(values: readonly number[], fraction: number) {
  if (!values.length) return null;
  const index = (values.length - 1) * fraction;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return values[lower];
  return Math.round(values[lower] + (values[upper] - values[lower]) * (index - lower));
}

function distribution(values: readonly number[]): Distribution | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    min: sorted[0],
    p25: percentile(sorted, 0.25)!,
    median: percentile(sorted, 0.5)!,
    p75: percentile(sorted, 0.75)!,
    max: sorted[sorted.length - 1],
  };
}

function visiblePictureClips(timeline: EditorTimeline) {
  return mainTrack(timeline)
    .clips.filter(
      (clip) =>
        (clip.type === "video" || clip.type === "image") &&
        clip.overlay?.opacity !== 0 &&
        clipLength(clip) > 0,
    )
    .sort((a, b) => a.startMs - b.startMs);
}

function mergedCoverage(clips: readonly EditorClip[], durationMs: number) {
  if (!durationMs || !clips.length) return 0;
  const ranges = clips
    .map((clip) => [Math.max(0, clip.startMs), Math.min(durationMs, clipEnd(clip))] as const)
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  if (!ranges.length) return 0;
  let covered = 0;
  let start = ranges[0][0];
  let end = ranges[0][1];
  for (const [nextStart, nextEnd] of ranges.slice(1)) {
    if (nextStart > end) {
      covered += end - start;
      start = nextStart;
      end = nextEnd;
    } else {
      end = Math.max(end, nextEnd);
    }
  }
  covered += end - start;
  return Math.max(0, Math.min(1, covered / durationMs));
}

function subtitleClips(timeline: EditorTimeline) {
  return timeline.tracks
    .filter((track) => track.kind === "text" && !track.hidden)
    .flatMap((track) => track.clips)
    .filter((clip) => clip.text?.style === "subtitle" && clipLength(clip) > 0);
}

/** 从时间线提取可比较的观察值，不修改时间线，也不替用户做剪辑决定。 */
export function buildCutProfile(timeline: EditorTimeline): CutProfile {
  const durationMs = Math.max(0, timelineEnd(timeline));
  const pictures = visiblePictureClips(timeline);
  const cuts = visualCuts(timeline);
  const voices = voiceClips(timeline);
  const captions = subtitleClips(timeline);
  const shotLengths = pictures.map(clipLength).filter((value) => value > 0);
  const shotLengthMs = distribution(shotLengths);
  const voiceCoverage = mergedCoverage(voices, durationMs);
  const captionCoverage = mergedCoverage(captions, durationMs);
  const caveats: string[] = [];
  if (pictures.length < 3) caveats.push("画面镜头太少，镜长分布只能作为弱证据");
  if (!voices.length) caveats.push("没有可识别的原声轨，无法比较配音覆盖");
  if (voices.some(isSourceMix))
    caveats.push("原声包含混音，声音覆盖只代表素材区间，不代表旁白落句");
  if (!captions.length) caveats.push("没有独立字幕，字幕覆盖暂不可比较");
  const quality =
    pictures.length >= 8 && voices.length > 0
      ? "strong"
      : pictures.length >= 3 || voices.length > 0
        ? "usable"
        : "insufficient";
  return {
    durationMs,
    visualShotCount: pictures.length,
    visualCutCount: cuts.length,
    shotLengthMs,
    voiceCoverage,
    voiceSegmentCount: voices.length,
    mixedVoiceSegmentCount: voices.filter(isSourceMix).length,
    captionCoverage,
    captionCount: captions.length,
    finalShotMs: shotLengths.at(-1) ?? null,
    quality,
    caveats,
  };
}
