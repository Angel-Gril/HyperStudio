import type { AssetDto } from "@/api/asset/type";
import { emptyTimeline, normalize, textClip } from "@/components/timeline-editor/model";
import type { EditorClip, EditorTimeline } from "@/components/timeline-editor/types";
import { cutClip, cutClipHost } from "./cut-timeline";

/** 重剪时间线中的一段画面，所有时间均为毫秒。 */
export type ReeditSegment = {
  /** 稳定的段 ID，供审阅和后续回写使用。 */
  id: string;
  /** 段在成片中的起点。 */
  timelineStartMs: number;
  /** 段在成片中的终点。 */
  timelineEndMs: number;
  /** 段在源片中的入点。允许和前一段的源区间交叉，表示重排。 */
  sourceStartMs: number;
  /** 段在源片中的出点。 */
  sourceEndMs: number;
  /** 这段画面承担的叙事功能。 */
  purpose: string;
};

/** 由原片或独立音频提供的连续声音时钟。 */
export type ReeditAudio = {
  /** 提供声音的素材 ID。通常与 sourceAssetId 相同。 */
  assetId: string;
  /** 声音在素材中的入点。 */
  sourceStartMs: number;
  /** 声音在素材中的出点。 */
  sourceEndMs: number;
  /** 声音放入时间线的起点，缺省为 0。 */
  timelineStartMs?: number;
  /** 声音轨音量，缺省为 100。 */
  volume?: number;
};

/** 与时间线同步的独立字幕。 */
export type ReeditSubtitle = {
  /** 字幕起点。 */
  startMs: number;
  /** 字幕终点。 */
  endMs: number;
  /** 字幕文字。 */
  text: string;
  /** 字幕样式，缺省为 subtitle。 */
  style?: "subtitle" | "title";
  /** 字幕位置，缺省为 bottom。 */
  pos?: "top" | "middle" | "bottom";
  /** 字号百分比，缺省为 100。 */
  size?: number;
};

/** 可保存、可复算的原片重剪决定。 */
export type ReeditManifest = {
  /** 当前 manifest 格式版本。 */
  version: 1;
  /** 原片视频素材 ID。 */
  sourceAssetId: string;
  /** 原片时长。 */
  sourceDurationMs: number;
  /** 成片目标时长。 */
  targetDurationMs: number;
  /** 输出画幅。 */
  ratio: "16:9" | "9:16" | "1:1";
  /** 重剪段落，按时间线顺序排列。 */
  segments: ReeditSegment[];
  /** 连续声音，可省略以生成纯画面时间线。 */
  audio?: ReeditAudio;
  /** 独立字幕，可省略。 */
  subtitles?: ReeditSubtitle[];
  /** 人工说明，便于回看为什么选择这段画面。 */
  notes?: string;
};

const integer = (value: unknown) => Number.isSafeInteger(value);
const positiveRange = (start: unknown, end: unknown) =>
  integer(start) && integer(end) && (start as number) >= 0 && (end as number) > (start as number);

/** 校验 manifest，返回用户可直接看到的中文错误；null 表示有效。 */
export function validateReeditManifest(value: unknown): string | null {
  if (!value || typeof value !== "object") return "重剪方案不是对象";
  const manifest = value as Partial<ReeditManifest>;
  if (manifest.version !== 1) return "不支持的重剪方案版本";
  if (typeof manifest.sourceAssetId !== "string" || !/^[1-9][0-9]*$/.test(manifest.sourceAssetId)) {
    return "重剪方案缺少有效源片素材";
  }
  if (
    !positiveRange(0, manifest.sourceDurationMs) ||
    !positiveRange(0, manifest.targetDurationMs)
  ) {
    return "重剪方案的源片或成片时长无效";
  }
  const sourceDurationMs = manifest.sourceDurationMs as number;
  const targetDurationMs = manifest.targetDurationMs as number;
  if (!manifest.segments?.length || manifest.segments.length > 400) return "重剪方案没有有效镜头";
  if (!manifest.segments.every((segment) => typeof segment.id === "string" && segment.id.trim())) {
    return "重剪方案存在无效镜头 ID";
  }
  let at = 0;
  for (const segment of manifest.segments) {
    if (
      !positiveRange(segment.timelineStartMs, segment.timelineEndMs) ||
      !positiveRange(segment.sourceStartMs, segment.sourceEndMs) ||
      segment.timelineStartMs !== at ||
      segment.sourceEndMs > sourceDurationMs ||
      segment.timelineEndMs > targetDurationMs ||
      segment.timelineEndMs - segment.timelineStartMs !==
        segment.sourceEndMs - segment.sourceStartMs
    ) {
      return "重剪镜头的时间线区间不连续或源片区间不匹配";
    }
    if (typeof segment.purpose !== "string") return "重剪镜头缺少画面功能";
    at = segment.timelineEndMs;
  }
  if (at !== targetDurationMs) return "重剪镜头没有覆盖完整成片时长";
  if (manifest.audio) {
    const audio = manifest.audio;
    if (
      typeof audio.assetId !== "string" ||
      !/^[1-9][0-9]*$/.test(audio.assetId) ||
      !positiveRange(audio.sourceStartMs, audio.sourceEndMs) ||
      (audio.timelineStartMs ?? 0) < 0 ||
      !integer(audio.timelineStartMs ?? 0) ||
      (audio.volume !== undefined &&
        (!integer(audio.volume) || audio.volume < 0 || audio.volume > 200))
    ) {
      return "重剪声音区间无效";
    }
  }
  if (manifest.subtitles) {
    for (const subtitle of manifest.subtitles) {
      if (
        !positiveRange(subtitle.startMs, subtitle.endMs) ||
        subtitle.endMs > targetDurationMs ||
        typeof subtitle.text !== "string" ||
        !subtitle.text.trim()
      ) {
        return "重剪字幕区间或文字无效";
      }
    }
  }
  return null;
}

/** 读取并校验外部 JSON，失败时返回 null，避免把不完整方案写入画布。 */
export function readReeditManifest(value: unknown): ReeditManifest | null {
  return validateReeditManifest(value) ? null : (value as ReeditManifest);
}

function audioClip(asset: AssetDto, audio: ReeditAudio, label: string): EditorClip {
  const base = cutClip(asset, label);
  const host = cutClipHost(base)!;
  return {
    ...base,
    id: "reedit-voice",
    type: "audio",
    startMs: audio.timelineStartMs ?? 0,
    inMs: audio.sourceStartMs,
    outMs: audio.sourceEndMs,
    overlay: null,
    text: null,
    host: { ...host, sourceMedia: "video", label: label + " · 原声" },
    volume: audio.volume ?? 100,
  };
}

/** 把已验证的 manifest 转成画布时间线，主轨画面静音，声音进入独立配音轨。 */
export function reeditManifestToTimeline(
  manifest: ReeditManifest,
  assets: readonly AssetDto[],
): EditorTimeline {
  const error = validateReeditManifest(manifest);
  if (error) throw Error(error);
  const source = assets.find((asset) => asset.id === manifest.sourceAssetId);
  if (!source || source.kind !== "video") throw Error("重剪源片素材不存在或不是视频");
  const timeline = emptyTimeline();
  timeline.ratio = manifest.ratio;
  const main = timeline.tracks.find((track) => track.kind === "main")!;
  const text = timeline.tracks.find((track) => track.kind === "text")!;
  main.name = "参考重剪 · 画面判断";
  text.name = "重剪字幕";
  for (const [index, segment] of manifest.segments.entries()) {
    const clip = cutClip(source, String(index + 1).padStart(2, "0") + " · " + segment.purpose);
    main.clips.push({
      ...clip,
      id: "reedit-" + segment.id,
      startMs: segment.timelineStartMs,
      inMs: segment.sourceStartMs,
      outMs: segment.sourceEndMs,
      muted: true,
      host: {
        ...cutClipHost(clip)!,
        label:
          segment.purpose + " · 源片 " + segment.sourceStartMs + "–" + segment.sourceEndMs + " ms",
      },
    });
  }
  if (manifest.audio) {
    const audioAsset = assets.find((asset) => asset.id === manifest.audio!.assetId);
    if (!audioAsset || (audioAsset.kind !== "video" && audioAsset.kind !== "audio")) {
      throw Error("重剪声音素材不存在或类型不支持");
    }
    const voice = timeline.tracks.find((track) => track.role === "voice")!;
    voice.name = "原片连续声音";
    voice.clips.push(audioClip(audioAsset, manifest.audio, "原片连续声音"));
  }
  for (const [index, subtitle] of (manifest.subtitles ?? []).entries()) {
    const clip = textClip(subtitle.startMs);
    clip.id = "reedit-subtitle-" + index;
    clip.outMs = subtitle.endMs - subtitle.startMs;
    clip.text = {
      text: subtitle.text,
      style: subtitle.style ?? "subtitle",
      pos: subtitle.pos ?? "bottom",
      size: subtitle.size ?? 100,
    };
    text.clips.push(clip);
  }
  return normalize(timeline);
}
