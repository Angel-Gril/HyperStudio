import type { PictureDecision } from "./cut-picture";
import type { AssetDto } from "@/api/asset/type";
import {
  emptyTimeline,
  MAX_FADE_MS,
  MIN_CLIP_MS,
  normalize,
  textClip,
} from "@/components/timeline-editor/model";
import type { EditorClip, EditorTimeline } from "@/components/timeline-editor/types";
import { cutClip, cutClipHost, MAX_CUT_CLIPS, MAX_CUT_MS, MAX_TRACK_CLIPS } from "./cut-timeline";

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
  /** 画面段内的淡入和淡出长度，单位毫秒，缺省为零。 */
  fadeInMs?: number;
  fadeOutMs?: number;
  /** 这段画面承担的叙事功能。 */
  purpose: string;
  /** 与该镜交叠的旁白区间及配画依据，均使用成片时钟。 */
  decision?: Omit<PictureDecision, "startMs" | "endMs">;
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
  /** 独立音频含旁白以外的声音，需试听确定落句。 */
  mixed?: boolean;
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
  /** 可选的源片帧率。声明后工作室可以检查入点是否落在帧之间。 */
  sourceFrameRate?: number;
  /** 成片目标时长。 */
  targetDurationMs: number;
  /** 输出画幅。 */
  ratio: "16:9" | "9:16" | "1:1";
  /** 重剪段落，按时间线顺序排列。 */
  segments: ReeditSegment[];
  /** 连续声音，可省略以生成纯画面时间线。 */
  audio?: ReeditAudio;
  /** 画面含烧录字幕，并且画面与原声素材共用源时码（可为逐帧同序代理）。 */
  checkBurnedSubtitles?: boolean;
  /** 将独立字幕绑定到导入时对应的声音源区间，标题除外。 */
  linkSubtitlesToAudio?: boolean;
  /** 独立字幕，可省略。 */
  subtitles?: ReeditSubtitle[];
  /** 人工说明，便于回看为什么选择这段画面。 */
  notes?: string;
};

export type ReeditFrameAlignmentIssue = {
  segmentId: string;
  frame: number;
  actualMs: number;
  alignedMs: number;
  deltaMs: number;
};

export type ReeditFrameAlignment = {
  frameRate: number;
  issues: ReeditFrameAlignmentIssue[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);
const isAssetId = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
const isRange = (start: number, end: number) =>
  isInteger(start) && isInteger(end) && start >= 0 && end - start >= MIN_CLIP_MS;
const isFade = (ms: unknown) => isInteger(ms) && ms >= 0 && ms <= MAX_FADE_MS;

function validateAudio(audio: ReeditAudio, targetMs: number): string | null {
  if (!isRecord(audio)) return "重剪声音区间无效";
  const start = audio.timelineStartMs === undefined ? 0 : audio.timelineStartMs;
  const volume = audio.volume === undefined ? 100 : audio.volume;
  if (
    !isAssetId(audio.assetId) ||
    (audio.mixed !== undefined && typeof audio.mixed !== "boolean") ||
    !isRange(audio.sourceStartMs, audio.sourceEndMs) ||
    !isInteger(start) ||
    start < 0 ||
    start + (audio.sourceEndMs - audio.sourceStartMs) > targetMs ||
    !isInteger(volume) ||
    volume < 0 ||
    volume > 200
  )
    return "重剪声音区间或音量无效";
  return null;
}

function validateSubtitles(subtitles: ReeditSubtitle[], targetMs: number): string | null {
  for (const subtitle of subtitles) {
    if (
      !isRecord(subtitle) ||
      !isRange(subtitle.startMs, subtitle.endMs) ||
      subtitle.endMs > targetMs ||
      typeof subtitle.text !== "string" ||
      !subtitle.text.trim() ||
      (subtitle.style !== undefined &&
        subtitle.style !== "subtitle" &&
        subtitle.style !== "title") ||
      (subtitle.pos !== undefined &&
        subtitle.pos !== "top" &&
        subtitle.pos !== "middle" &&
        subtitle.pos !== "bottom") ||
      (subtitle.size !== undefined &&
        (!isInteger(subtitle.size) || subtitle.size < 60 || subtitle.size > 180))
    )
      return "重剪字幕区间、文字或样式无效";
  }
  const ordered = [...subtitles].sort((a, b) => a.startMs - b.startMs);
  return ordered.some((subtitle, index) => index > 0 && subtitle.startMs < ordered[index - 1].endMs)
    ? "重剪字幕不能在同一轨道重叠"
    : null;
}

function validDecision(segment: ReeditSegment, audio?: ReeditAudio) {
  const d = segment.decision;
  if (d === undefined) return true;
  if (!isRecord(d) || !audio || audio.volume === 0) return false;
  const start = audio.timelineStartMs ?? 0;
  return (
    typeof d.reason === "string" &&
    !!d.reason.trim() &&
    (d.condition === undefined || typeof d.condition === "string") &&
    (d.reference === undefined || typeof d.reference === "string") &&
    isInteger(d.voiceStartMs) &&
    isInteger(d.voiceEndMs) &&
    d.voiceStartMs >= start &&
    d.voiceEndMs <= start + (audio.sourceEndMs - audio.sourceStartMs) &&
    Math.max(d.voiceStartMs, segment.timelineStartMs) <
      Math.min(d.voiceEndMs, segment.timelineEndMs)
  );
}

function validateCaptionSync(manifest: Partial<ReeditManifest>) {
  const { checkBurnedSubtitles, linkSubtitlesToAudio, audio, subtitles } = manifest;
  if (
    [checkBurnedSubtitles, linkSubtitlesToAudio].some(
      (value) => value !== undefined && typeof value !== "boolean",
    )
  )
    return "重剪字幕时码设置无效";
  if (!checkBurnedSubtitles && !linkSubtitlesToAudio) return null;
  if (!audio) return "核对字幕时码需要指定声音素材";
  const start = audio.timelineStartMs ?? 0;
  const end = start + (audio.sourceEndMs - audio.sourceStartMs);
  if (
    linkSubtitlesToAudio &&
    subtitles?.some((s) => s.style !== "title" && (s.startMs < start || s.endMs > end))
  )
    return "绑定原声的字幕超出声音区间";
  return null;
}

function frameBoundaryMs(frame: number, frameRate: number) {
  return Math.floor((frame * 1000) / frameRate);
}

/** 检查重剪镜头入点是否落在源片帧时钟之间，不声明帧率时不做猜测。 */
export function inspectReeditFrameAlignment(
  manifest: ReeditManifest,
  assetDurationMs?: number | null,
): ReeditFrameAlignment | null {
  const frameRate = manifest.sourceFrameRate;
  if (!frameRate) return null;
  const limit = Math.min(manifest.sourceDurationMs, assetDurationMs ?? manifest.sourceDurationMs);
  if (manifest.segments.some((segment) => segment.sourceEndMs > limit)) return null;
  const issues = manifest.segments.flatMap((segment) => {
    const length = segment.sourceEndMs - segment.sourceStartMs;
    const requestedFrame = Math.round((segment.sourceStartMs * frameRate) / 1000);
    /** 以写入工程的整数毫秒检查出点。将取整后的时码反算帧号再向下取整会多退一帧。 */
    const frame =
      frameBoundaryMs(requestedFrame, frameRate) + length > limit
        ? requestedFrame - 1
        : requestedFrame;
    const alignedMs = frameBoundaryMs(frame, frameRate);
    if (alignedMs === segment.sourceStartMs) return [];
    return [
      {
        segmentId: segment.id,
        frame,
        actualMs: segment.sourceStartMs,
        alignedMs,
        deltaMs: alignedMs - segment.sourceStartMs,
      },
    ];
  });
  return { frameRate, issues };
}

/** 将重剪入点移到最近的源片帧前边界，并保持每个镜头原有时长。 */
export function alignReeditManifestToFrames(
  manifest: ReeditManifest,
  assetDurationMs?: number | null,
): ReeditManifest {
  const report = inspectReeditFrameAlignment(manifest, assetDurationMs);
  if (!report?.issues.length) return manifest;
  const issues = new Map(report.issues.map((issue) => [issue.segmentId, issue]));
  return {
    ...manifest,
    segments: manifest.segments.map((segment) => {
      const issue = issues.get(segment.id);
      if (!issue) return segment;
      const length = segment.sourceEndMs - segment.sourceStartMs;
      return {
        ...segment,
        sourceStartMs: issue.alignedMs,
        sourceEndMs: issue.alignedMs + length,
      };
    }),
  };
}

function validateSegments(
  segments: ReeditSegment[],
  sourceMs: number,
  targetMs: number,
): string | null {
  const ids = new Set<string>();
  let at = 0;
  for (const segment of segments) {
    if (
      !isRecord(segment) ||
      typeof segment.id !== "string" ||
      !segment.id.trim() ||
      segment.id.length > 80 ||
      ids.has(segment.id)
    )
      return "重剪方案存在无效或重复的镜头 ID";
    ids.add(segment.id);
    if (
      !isRange(segment.timelineStartMs, segment.timelineEndMs) ||
      !isRange(segment.sourceStartMs, segment.sourceEndMs) ||
      segment.timelineStartMs !== at ||
      segment.sourceEndMs > sourceMs ||
      segment.timelineEndMs > targetMs ||
      segment.timelineEndMs - segment.timelineStartMs !==
        segment.sourceEndMs - segment.sourceStartMs
    )
      return "重剪镜头的时间线区间不连续或源片区间不匹配";
    const { fadeInMs = 0, fadeOutMs = 0 } = segment;
    if (
      !isFade(fadeInMs) ||
      !isFade(fadeOutMs) ||
      fadeInMs + fadeOutMs > segment.timelineEndMs - segment.timelineStartMs
    )
      return "重剪镜头的淡入淡出应各在 0–3000 毫秒内，合计不能超过镜头时长";
    if (typeof segment.purpose !== "string" || !segment.purpose.trim())
      return "重剪镜头缺少画面功能";
    at = segment.timelineEndMs;
  }
  return at === targetMs ? null : "重剪镜头没有覆盖完整成片时长";
}

/** 校验 manifest，返回用户可直接看到的中文错误；null 表示有效。 */
export function validateReeditManifest(value: unknown): string | null {
  if (!isRecord(value)) return "重剪方案不是对象";
  const manifest = value as Partial<ReeditManifest>;
  if (manifest.version !== 1) return "不支持的重剪方案版本";
  if (!isAssetId(manifest.sourceAssetId)) return "重剪方案缺少有效源片素材";
  if (manifest.ratio !== "16:9" && manifest.ratio !== "9:16" && manifest.ratio !== "1:1") {
    return "重剪方案的成片画幅无效";
  }
  const { sourceDurationMs, targetDurationMs, segments, audio, subtitles, notes } = manifest;
  if (
    !isInteger(sourceDurationMs) ||
    sourceDurationMs < MIN_CLIP_MS ||
    !isInteger(targetDurationMs) ||
    targetDurationMs < MIN_CLIP_MS ||
    targetDurationMs > MAX_CUT_MS
  ) {
    return "重剪方案的源片或成片时长无效";
  }
  if (
    manifest.sourceFrameRate !== undefined &&
    (!Number.isFinite(manifest.sourceFrameRate) ||
      manifest.sourceFrameRate <= 0 ||
      manifest.sourceFrameRate > 120)
  ) {
    return "重剪方案的源片帧率无效";
  }
  if (!Array.isArray(segments) || !segments.length || segments.length > MAX_TRACK_CLIPS) {
    return "重剪方案没有有效镜头或超过单轨片段上限";
  }
  if (
    subtitles !== undefined &&
    (!Array.isArray(subtitles) || subtitles.length > MAX_TRACK_CLIPS)
  ) {
    return "重剪字幕格式错误或超过单轨片段上限";
  }
  if (segments.length + (subtitles?.length ?? 0) + Number(audio !== undefined) > MAX_CUT_CLIPS) {
    return "重剪方案超过时间线总片段上限";
  }
  if (notes !== undefined && typeof notes !== "string") return "重剪方案说明无效";
  return (
    validateSegments(segments, sourceDurationMs, targetDurationMs) ||
    (audio === undefined ? null : validateAudio(audio, targetDurationMs)) ||
    (segments.some((segment) => !validDecision(segment, audio))
      ? "配画依据缺失或声音锚点超出对应区间"
      : null) ||
    (subtitles === undefined ? null : validateSubtitles(subtitles, targetDurationMs)) ||
    validateCaptionSync(manifest)
  );
}
/** 读取并校验外部 JSON，失败时返回 null，避免把不完整方案写入画布。 */
export function readReeditManifest(value: unknown): ReeditManifest | null {
  return validateReeditManifest(value) ? null : (value as ReeditManifest);
}

function audioClip(
  asset: AssetDto,
  audio: ReeditAudio,
  burnedSubtitleSourceId?: string,
): EditorClip {
  const base = cutClip(asset, "原片连续声音");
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
    host: {
      ...host,
      ...(asset.kind === "video" ? { sourceMedia: "video" } : {}),
      ...(audio.mixed && { mixedAudio: true }),
      ...(burnedSubtitleSourceId && { burnedSubtitleSourceId }),
    },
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
  const sourceDurationMs = source.durationMs;
  if (
    !sourceDurationMs ||
    manifest.segments.some((segment) => segment.sourceEndMs > sourceDurationMs)
  ) {
    throw Error("重剪镜头超过源片素材实际时长，或素材时长未知");
  }
  const timeline = emptyTimeline();
  timeline.ratio = manifest.ratio;
  const main = timeline.tracks.find((track) => track.kind === "main")!;
  const text = timeline.tracks.find((track) => track.kind === "text")!;
  main.name = "参考重剪 · 画面判断";
  text.name = "重剪字幕";
  // 外部镜头名可能与内部生成的声音、字幕 ID 重名。保持旧镜头 ID 稳定。
  const ids = new Set(manifest.segments.map((s) => "reedit-" + s.id));
  const availableId = (base: string) => {
    let id = base;
    while (ids.has(id)) id += "-";
    ids.add(id);
    return id;
  };
  for (const [index, segment] of manifest.segments.entries()) {
    const clip = cutClip(source, String(index + 1).padStart(2, "0") + " · " + segment.purpose);
    main.clips.push({
      ...clip,
      id: "reedit-" + segment.id,
      startMs: segment.timelineStartMs,
      inMs: segment.sourceStartMs,
      outMs: segment.sourceEndMs,
      fadeInMs: segment.fadeInMs ?? 0,
      fadeOutMs: segment.fadeOutMs ?? 0,
      muted: true,
      host: {
        ...cutClipHost(clip)!,
        ...(segment.decision && {
          pictureDecision: {
            ...segment.decision,
            startMs: segment.timelineStartMs,
            endMs: segment.timelineEndMs,
          },
        }),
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
    if (!audioAsset.durationMs || manifest.audio.sourceEndMs > audioAsset.durationMs) {
      throw Error("重剪声音超过声音素材实际时长，或素材时长未知");
    }
    const voice = timeline.tracks.find((track) => track.role === "voice")!;
    voice.name = "原片连续声音";
    const sound = audioClip(
      audioAsset,
      manifest.audio,
      manifest.checkBurnedSubtitles ? source.id : undefined,
    );
    sound.id = availableId(sound.id);
    voice.clips.push(sound);
  }
  for (const [index, subtitle] of (manifest.subtitles ?? []).entries()) {
    const clip = textClip(subtitle.startMs);
    clip.id = availableId("reedit-subtitle-" + index);
    clip.outMs = subtitle.endMs - subtitle.startMs;
    clip.text = {
      text: subtitle.text,
      style: subtitle.style ?? "subtitle",
      pos: subtitle.pos ?? "bottom",
      size: subtitle.size ?? 100,
    };
    if (manifest.linkSubtitlesToAudio && manifest.audio && clip.text.style === "subtitle") {
      const { assetId, sourceStartMs, timelineStartMs = 0 } = manifest.audio;
      const offset = sourceStartMs - timelineStartMs;
      clip.host = {
        captionAudio: { assetId, inMs: subtitle.startMs + offset, outMs: subtitle.endMs + offset },
      };
    }
    text.clips.push(clip);
  }
  return normalize(timeline);
}
