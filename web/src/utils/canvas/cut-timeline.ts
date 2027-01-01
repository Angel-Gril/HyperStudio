import type { AssetDto } from "@/api/asset/type";
import {
  clipLength,
  mainTrack,
  MAX_IMAGE_MS,
  sourceTimesJoin,
  timelineEnd,
} from "@/components/timeline-editor/model";
import type { EditorClip, ClipMedia, EditorTimeline } from "@/components/timeline-editor/types";
import type { CanvasNodeData } from "@/types";
import { assetClip, thumbUrlOf } from "@/utils/drama/timeline";
import { activeOutputIdOf, readOutputs } from "@/utils/canvas/outputs";
import type { EndingDecision } from "./cut-ending";
import type { PictureDecision } from "./cut-picture";

/** 与后端的 drama 时间线导出边界一致。 */
export const MAX_CUT_MS = 30 * 60 * 1000;
export const MAX_TRACK_CLIPS = 200;
export const MAX_CUT_CLIPS = 400;

/** 同时校验目标轨和整个工程可新增的片段数。 */
export function canAddClips(timeline: EditorTimeline, trackCount: number, additional: number) {
  return (
    trackCount + additional <= MAX_TRACK_CLIPS &&
    timeline.tracks.reduce((count, t) => count + t.clips.length, 0) + additional <= MAX_CUT_CLIPS
  );
}

type CutClipHost = {
  /** 最近一次片尾取舍，和镜头一起保存、撤销。 */
  endingDecision?: EndingDecision;
  /** 声音取自原视频。音轨引用同一份素材，导出时读取其音频流。 */
  sourceMedia?: "video";
  /** 外置音频为混音，文件结尾不代表旁白落句。 */
  mixedAudio?: boolean;
  /** 最近一次按原声配画时采用的依据。 */
  pictureDecision?: PictureDecision;
  /** 采用局部衔接试剪时记录的原镜号与取舍。 */
  orderDecision?: {
    /** 按试剪顺序排列的原镜号。 */
    sequence: string;
    /** 选择该衔接的原因。 */
    reason: string;
    /** 这次取舍适用的情境。 */
    condition: string;
  };
  /** 该原声与指定视频的烧录字幕共用源时码，包含同序代理。 */
  burnedSubtitleSourceId?: string;
  /** 独立字幕在配音素材中对应的原始区间，切分后保留以供复核。 */
  captionAudio?: {
    /** 绑定的配音素材编号。 */
    assetId: string;
    /** 句首在配音素材中的毫秒数。 */
    inMs: number;
    /** 句尾在配音素材中的毫秒数。 */
    outMs: number;
  };
  assetId?: string;
  src?: string;
  followNodeId?: string;
  label?: string;
  durationMs?: number;
};

export const cutClipHost = (clip: EditorClip) => clip.host as CutClipHost | null;

/** 视频原声或标明的外置混音可能包含多句旁白、间奏和环境声。 */
export function isSourceMix(clip: EditorClip) {
  const host = cutClipHost(clip);
  return host?.sourceMedia === "video" || host?.mixedAudio === true;
}

/** 位于实际换画处的主轨片段。同一来源只切开声音或字幕，不会给参考节奏增加切点。 */
export function visualCuts(timeline: EditorTimeline) {
  return mainTrack(timeline).clips.filter((clip, index, clips) => {
    if (index === 0) return false;
    const previous = clips[index - 1];
    const before = cutClipHost(previous);
    const after = cutClipHost(clip);
    const same =
      before?.followNodeId || after?.followNodeId
        ? before?.followNodeId === after?.followNodeId
        : before?.assetId && before.assetId === after?.assetId;
    if (!same || previous.type !== clip.type) return true;
    return clip.type !== "image" && !sourceTimesJoin(previous, clip);
  });
}

/** 按升序的画面切点计算镜长中位数。末镜从最后一个切点开始，不参与统计。 */
export function medianShotMs(cuts: readonly number[]) {
  if (!cuts.length) return null;
  const lengths = cuts.map((ms, i) => ms - (cuts[i - 1] ?? 0)).sort((a, b) => a - b);
  const middle = Math.floor(lengths.length / 2);
  return Math.round((lengths[middle] + lengths[Math.floor((lengths.length - 1) / 2)]) / 2);
}

/** 旧项目没有保存画幅。对导入文件中未知的值也按横屏预览与导出。 */
export function cutRatio({ ratio }: EditorTimeline) {
  return ratio === "9:16" || ratio === "1:1" ? ratio : "16:9";
}

function adoptedCutOutput(source?: CanvasNodeData) {
  if (source) return readOutputs(source).find((item) => item.id === activeOutputIdOf(source));
}

/** 跟随节点的画面只对当前采用版本请求预览，音轨始终使用原地址。 */
export function cutPreviewAssetId(
  clip: EditorClip,
  sourceOf: (id: string) => CanvasNodeData | undefined,
) {
  if (clip.type !== "video") return;
  const host = cutClipHost(clip);
  if (host?.followNodeId) return adoptedCutOutput(sourceOf(host.followNodeId))?.assetId;
  return host?.src ? host.assetId : undefined;
}

export function resolveCutExportTimeline(
  timeline: EditorTimeline,
  sourceOf: (id: string) => CanvasNodeData | undefined,
): EditorTimeline | null {
  const tracks = [];
  for (const track of timeline.tracks) {
    if (track.hidden && (track.kind === "overlay" || track.kind === "text")) {
      tracks.push({ ...track, clips: [] });
      continue;
    }
    const clips = [];
    for (const clip of track.clips) {
      if (track.kind === "audio" && (track.muted || clip.muted || clip.volume === 0)) continue;
      const host = cutClipHost(clip);
      if (clip.type === "text" || !host?.followNodeId) {
        clips.push(clip);
        continue;
      }
      const selected = adoptedCutOutput(sourceOf(host.followNodeId));
      if (!selected?.assetId) return null;
      clips.push({ ...clip, host: { ...host, assetId: selected.assetId } });
    }
    tracks.push({ ...track, clips });
  }
  return { ...timeline, tracks };
}

/** 放上轨时保存素材引用和时长，断开来源节点后仍能继续剪。 */
export function cutClip(asset: AssetDto, label: string): EditorClip {
  const clip = assetClip(asset);
  return {
    ...clip,
    ref: null,
    host: {
      assetId: asset.id,
      src: asset.url,
      label,
      durationMs: asset.kind === "image" ? MAX_IMAGE_MS : clip.outMs,
    },
  };
}

/** 编辑器创建的文字片段没有素材引用，导入时缺失的素材也保留原有时长。 */
export function cutMedia(clip: EditorClip): ClipMedia {
  const host = cutClipHost(clip);
  const url = host?.src || null;
  return {
    state: url || clip.type === "text" ? "ready" : "broken",
    url,
    label: clip.text?.text || host?.label || "素材已失效",
    durationMs: host?.durationMs || clipLength(clip),
    thumbUrl: url && clip.type !== "text" ? thumbUrlOf(url, clip.type) : null,
  };
}

/** Imported clips with followNodeId resolve the connected node's currently adopted version. */
export function cutMediaForCanvas(clip: EditorClip, source?: CanvasNodeData): ClipMedia {
  const host = cutClipHost(clip);
  if (!host?.followNodeId) return cutMedia(clip);
  const output = adoptedCutOutput(source);
  if (!output) {
    return {
      state: source ? "placeholder" : "broken",
      url: null,
      durationMs: host.durationMs || clipLength(clip),
      label: source?.label || host.label || "暂无采用版本",
      thumbUrl: null,
    };
  }
  const mediaKind = clip.type === "audio" ? "audio" : clip.type === "image" ? "image" : "video";
  return {
    state: "ready",
    url: output.src,
    durationMs: host.durationMs || clipLength(clip),
    label: host.label || "画布素材",
    thumbUrl: thumbUrlOf(output.src, mediaKind),
  };
}

/** 取时间线上最早的可见镜头；相同起点优先取上层轨道。 */
export function cutSummary(timeline: EditorTimeline) {
  let cover: EditorClip | null = null;
  let count = 0;
  let audioOnly = true;
  for (const track of timeline.tracks) {
    count += track.clips.length;
    for (const clip of track.clips) {
      if (clip.type !== "audio") audioOnly = false;
      if (
        track.hidden ||
        clip.overlay?.opacity === 0 ||
        (clip.type !== "video" && clip.type !== "image")
      )
        continue;
      if (!cover || clip.startMs < cover.startMs) cover = clip;
    }
  }
  return { cover, count, audioOnly: count > 0 && audioOnly, durationMs: timelineEnd(timeline) };
}
