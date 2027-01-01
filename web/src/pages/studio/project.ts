import type { AssetDto, BackendAssetDto } from "@/api/asset/type";
import { mapAsset } from "@/api/asset";
import type { StylePlaybook } from "@/api/studio";
import { emptyTimeline, mainTrack, normalize, textClip } from "@/components/timeline-editor/model";
import { cutClip } from "@/utils/canvas/cut-timeline";
import { reeditManifestToTimeline, type ReeditManifest } from "@/utils/canvas/reedit-manifest";
import { planAssetNodes } from "@/utils/canvas/asset-nodes";
import { serializeGraph } from "@/utils/canvas/canvas-persistence";
import { ANIMATED_EDGE_OPTIONS } from "@/constants/canvas";
import type { CanvasNode } from "@/types";

/** 源片中的半开区间，单位为毫秒。 */
export type Scene = { start_ms: number; end_ms: number; description?: string };
/** 保留导演的创作意图，绑定的素材可以独立替换。 */
export type Shot = {
  kind: "asset" | "motion" | "generate";
  asset_id: number;
  in_ms: number;
  out_ms: number;
  title: string;
  subtitle: string;
  voiceover: string;
  prompt: string;
  style: "title" | "quote" | "stats";
  accent: string;
};
/** 与后端 studioplan.Plan 对齐。 */
export type Plan = { analysis: string; script: string; body: string; shots: Shot[] };
/** 外部处理步骤。 */
export type Action =
  | "produce"
  | "plan"
  | "speech"
  | "hyperframes"
  | "openmotion"
  | "archive"
  | "popost"
  | "firered"
  | "index_shots"
  | "synthesize";
/** 轮询恢复时定位原镜头。 */
export type Job = { id: string; action: Action; index: number };
/** 一次服务器导出对应一个独立的可编辑画布。 */
export type Render = {
  canvas: string;
  resultId?: string;
  job?: string;
  asset?: AssetDto;
  error?: string;
};
/** 保存到个人草稿的创作状态，无凭据和本地二进制。 */
export type Project = {
  version: 1;
  title: string;
  mode: "topic" | "reference" | "novel";
  ratio: "9:16" | "16:9" | "1:1";
  seconds: number;
  topic: string;
  reference?: AssetDto;
  assets: AssetDto[];
  voice: string;
  music: string;
  mute: boolean;
  plan: Plan;
  /** 可选的原片重剪决定；存在时由 buildEdit 直接生成重排时间线。 */
  reeditManifest?: ReeditManifest;
  scenes: Scene[];
  notes: string;
  job?: Job;
  completedProduction?: Render;
  renders: Render[];
  motionProject?: string;
};
export const blankProject = (): Project => ({
  version: 1,
  title: "未命名剪辑",
  mode: "topic",
  ratio: "9:16",
  seconds: 30,
  topic: "",
  assets: [],
  voice: "",
  music: "",
  mute: false,
  plan: { analysis: "", script: "", body: "", shots: [] },
  scenes: [],
  notes: "",
  renders: [],
});
export const newShot = (ms = 3000): Shot => ({
  kind: "motion",
  asset_id: 0,
  in_ms: 0,
  out_ms: ms,
  title: "",
  subtitle: "",
  voiceover: "",
  prompt: "",
  style: "title",
  accent: "#5573EF",
});
export const lengthOf = (s: Shot) => s.out_ms - s.in_ms;
export const totalOf = (shots: Shot[]) => shots.reduce((ms, s) => ms + lengthOf(s), 0);
export const mediaLimit = (a: AssetDto) => (a.kind === "image" ? 30000 : (a.durationMs ?? 0));
export const mergeAssets = (old: AssetDto[], add: AssetDto[]) => [
  ...new Map([...old, ...add].map((a) => [a.id, a])).values(),
];
export const labelOf = (a: AssetDto) => a.fileName || "素材 " + a.id;

/** 合并不足半秒的参考切点，再用自己的素材填充相同时长的镜头。 */
export function roughCut(assets: AssetDto[], scenes: Scene[]): Plan {
  const videos = assets.filter((a) => a.kind !== "audio" && mediaLimit(a) >= 500);
  if (!videos.length) throw Error("请先添加图片或视频，视频至少需要 0.5 秒");
  const lengths: number[] = [];
  let carry = 0;
  for (const c of scenes) {
    carry += c.end_ms - c.start_ms;
    if (carry >= 500) {
      lengths.push(carry);
      carry = 0;
    }
  }
  if (carry && lengths.length) lengths[lengths.length - 1] += carry;
  if (lengths.length > 80) throw Error("拆解超过 80 镜，请分段剪辑");
  const cursor = new Map<string, number>();
  const shots = (
    lengths.length ? lengths : videos.map((a) => (a.kind === "image" ? 3000 : mediaLimit(a)))
  ).map((duration, i) => {
    const asset = videos[i % videos.length];
    const ms = Math.min(duration, mediaLimit(asset));
    const previous = cursor.get(asset.id) ?? 0;
    const from = asset.kind === "video" && previous + ms <= mediaLimit(asset) ? previous : 0;
    cursor.set(asset.id, from + ms);
    return {
      ...newShot(ms),
      kind: "asset" as const,
      asset_id: Number(asset.id),
      in_ms: from,
      out_ms: from + ms,
      title: labelOf(asset).slice(0, 60),
    };
  });
  return {
    analysis: lengths.length
      ? "按照参考节奏排列，长度不足的素材已按实际可用范围截取。"
      : "按素材顺序排列，图片默认展示 3 秒。",
    script: "",
    body: "",
    shots,
  };
}

/** 只复用时长和排版，不复制素材、文案、发布历史。 */
export function makeTemplate(p: Project) {
  return {
    ratio: p.ratio,
    slots: p.plan.shots.map((s) => ({
      ms: lengthOf(s),
      kind: s.kind,
      style: s.style,
      accent: s.accent,
    })),
  };
}
export function fromTemplate(t: ReturnType<typeof makeTemplate>): Project {
  const p = blankProject();
  p.ratio = t.ratio;
  p.plan.shots = t.slots.map((s) => ({
    ...newShot(s.ms),
    kind: s.kind,
    style: s.style,
    accent: s.accent,
  }));
  p.seconds = totalOf(p.plan.shots) / 1000;
  let offset = 0;
  p.scenes = t.slots.map((s) => {
    const start_ms = offset;
    offset += s.ms;
    return { start_ms, end_ms: offset };
  });
  p.notes = JSON.stringify(t);
  return p;
}

/** 绑定生成结果时保留动效参数，以便下一版本只重渲染这一个镜头。 */
export function bindAsset(p: Project, index: number, a: AssetDto, generated = false): Project {
  const shots = p.plan.shots.map((s, i) =>
    i !== index
      ? s
      : {
          ...s,
          asset_id: Number(a.id),
          kind: generated ? s.kind : ("asset" as const),
          in_ms: 0,
          out_ms: Math.min(lengthOf(s), mediaLimit(a)),
        },
  );
  return { ...p, assets: mergeAssets(p.assets, [a]), plan: { ...p.plan, shots } };
}

/** 将多片归纳出的方法论整理成可直接供 Astra 遵循的结构化剪辑说明。 */
export function formatPlaybookNotes(pb: StylePlaybook): string {
  return [
    pb.title ? "【方法论】" + pb.title : "",
    pb.common_patterns ? "共通规律：" + pb.common_patterns : "",
    pb.pacing_rules ? "节奏规则：" + pb.pacing_rules : "",
    pb.narrative_arc ? "叙事弧线：" + pb.narrative_arc : "",
    pb.voiceover_style ? "旁白风格：" + pb.voiceover_style : "",
    pb.editing_notes ? "剪辑指令：" + pb.editing_notes : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 24000);
}

/** 所有异步结果只影响发起的步骤。 */
export function applyResult(p: Project, job: Job, result: unknown): Project {
  const next = { ...p, job: undefined, completedProduction: undefined };
  switch (job.action) {
    case "produce": {
      const data = result as {
        plan: Plan;
        assets: BackendAssetDto[] | null;
        voice_id: number;
        canvas: string;
        asset?: BackendAssetDto;
        warning?: string;
      };
      const renders = data.canvas
        ? [
            {
              canvas: data.canvas,
              job: job.id,
              asset: data.asset ? mapAsset(data.asset) : undefined,
              error: data.warning,
            },
            ...p.renders,
          ].slice(0, 30)
        : p.renders;
      return {
        ...next,
        plan: data.plan,
        assets: mergeAssets(p.assets, (data.assets ?? []).map(mapAsset)),
        renders,
        voice: data.voice_id ? String(data.voice_id) : "",
        mute: p.mute || (!!data.voice_id && String(data.voice_id) !== p.voice),
      };
    }
    case "plan":
      return { ...next, plan: result as Plan };
    case "popost":
    case "firered": {
      const data = result as { shots: Scene[]; summary: string; template?: unknown };
      return {
        ...next,
        scenes: data.shots,
        notes: [
          data.summary,
          JSON.stringify(data.shots),
          data.template ? JSON.stringify(data.template) : "",
        ]
          .join("\n")
          .slice(0, 24000),
      };
    }
    case "hyperframes":
      return bindAsset(next, job.index, mapAsset(result as BackendAssetDto), true);
    case "speech": {
      const voice = mapAsset(result as BackendAssetDto);
      return { ...next, assets: mergeAssets(p.assets, [voice]), voice: voice.id, mute: true };
    }
    case "openmotion": {
      const data = result as { project_id: string };
      return {
        ...next,
        motionProject: data.project_id,
      };
    }
    case "index_shots":
      return next;
    case "synthesize": {
      const pb = result as StylePlaybook;
      const notes = formatPlaybookNotes(pb);
      return {
        ...next,
        notes,
        plan: {
          ...p.plan,
          analysis: p.plan.analysis || notes,
        },
      };
    }
    case "archive":
      return next;
  }
}

/** 从一份计划同时产生编辑器草稿和导出快照，避免预览、成片使用两套时间码。 */
export function buildEdit(p: Project) {
  if (p.reeditManifest) return buildReeditEdit(p, p.reeditManifest);
  const shots = p.plan.shots;
  if (!shots.length || shots.length > 80) throw Error("需要 1 至 80 个镜头");
  const timeline = emptyTimeline();
  timeline.ratio = p.ratio;
  const main = mainTrack(timeline);
  const text = timeline.tracks.find((t) => t.kind === "text")!;
  const used = new Map<string, AssetDto>();
  let at = 0;
  for (const [i, s] of shots.entries()) {
    const a = p.assets.find((v) => v.id === String(s.asset_id));
    if (!a || a.kind === "audio") throw Error("第 " + (i + 1) + " 镜还缺画面");
    const ms = lengthOf(s);
    if (
      !Number.isSafeInteger(s.in_ms) ||
      !Number.isSafeInteger(s.out_ms) ||
      ms < 500 ||
      s.in_ms < 0 ||
      s.out_ms > mediaLimit(a) ||
      (a.kind === "image" && s.in_ms !== 0)
    )
      throw Error("第 " + (i + 1) + " 镜的入出点越界或时长不足 0.5 秒");
    used.set(a.id, a);
    main.clips.push({ ...cutClip(a, labelOf(a)), muted: p.mute, inMs: s.in_ms, outMs: s.out_ms });
    if (s.subtitle.trim()) {
      const clip = textClip(at);
      clip.outMs = ms;
      clip.text!.text = s.subtitle.trim();
      text.clips.push(clip);
    }
    at += ms;
  }
  if (at > 1800000) throw Error("请将总时长控制在 30 分钟以内");
  for (const role of ["voice", "music"] as const) {
    const id = p[role];
    if (!id) continue;
    const a = p.assets.find((v) => v.id === id);
    if (!a || a.kind !== "audio" || mediaLimit(a) < 500) throw Error("请重新选择有效音频");
    used.set(id, a);
    const track = timeline.tracks.find((t) => t.role === role)!;
    track.clips.push({
      ...cutClip(a, labelOf(a)),
      outMs: Math.min(at, mediaLimit(a)),
      volume: role === "music" ? 18 : 100,
    });
  }
  const normalized = normalize(timeline);
  const nodes = planAssetNodes([...used.values()], { x: 0, y: 0 }, []);
  const cut: CanvasNode = {
    id: "studio-cut",
    type: "canvas",
    position: { x: Math.max(...nodes.map((n) => n.position.x)) + 500, y: 0 },
    data: { kind: "cut", label: p.title, status: "idle", timeline: normalized },
  };
  const edges = nodes.map((n) => ({
    ...ANIMATED_EDGE_OPTIONS,
    id: "studio-" + n.id,
    source: n.id,
    target: cut.id,
    sourceHandle: null,
    targetHandle: null,
  }));
  return {
    timeline: normalized,
    graph: serializeGraph([...nodes, cut], edges, { x: 80, y: 110, zoom: 0.55 }),
  };
}

/** 从可复算的重剪 manifest 生成画布图和多轨时间线。 */
function buildReeditEdit(p: Project, manifest: ReeditManifest) {
  const timeline = reeditManifestToTimeline(manifest, p.assets);
  const usedIds = new Set([manifest.sourceAssetId, manifest.audio?.assetId].filter(Boolean));
  const used = p.assets.filter((asset) => usedIds.has(asset.id));
  const nodes = planAssetNodes(used, { x: 0, y: 0 }, []);
  const cut: CanvasNode = {
    id: "studio-cut",
    type: "canvas",
    position: { x: Math.max(...nodes.map((node) => node.position.x)) + 500, y: 0 },
    data: { kind: "cut", label: p.title, status: "idle", timeline },
  };
  const edges = nodes.map((node) => ({
    ...ANIMATED_EDGE_OPTIONS,
    id: "studio-" + node.id,
    source: node.id,
    target: cut.id,
    sourceHandle: null,
    targetHandle: null,
  }));
  return {
    timeline,
    graph: serializeGraph([...nodes, cut], edges, { x: 80, y: 110, zoom: 0.55 }),
  };
}

/** 将外部重剪方案和它引用的素材装进工作室草稿。 */
export function prepareReeditProject(
  project: Project,
  manifest: ReeditManifest,
  assets: readonly AssetDto[],
): Project {
  const source = assets.find((asset) => asset.id === manifest.sourceAssetId);
  if (!source || source.kind !== "video") throw Error("重剪方案的源片素材不存在");
  reeditManifestToTimeline(manifest, assets);
  const shots = manifest.segments.map((segment) => ({
    ...newShot(segment.timelineEndMs - segment.timelineStartMs),
    kind: "asset" as const,
    asset_id: Number(manifest.sourceAssetId),
    in_ms: segment.sourceStartMs,
    out_ms: segment.sourceEndMs,
    title: segment.purpose.slice(0, 60),
  }));
  return {
    ...project,
    mode: "reference",
    ratio: manifest.ratio,
    seconds: manifest.targetDurationMs / 1000,
    reference: source,
    assets: mergeAssets(project.assets, [...assets]),
    reeditManifest: manifest,
    plan: {
      analysis: manifest.notes ?? "已导入原片重剪方案",
      script: "",
      body: "",
      shots,
    },
    scenes: manifest.segments.map((segment) => ({
      start_ms: segment.timelineStartMs,
      end_ms: segment.timelineEndMs,
      description: segment.purpose,
    })),
    notes: manifest.notes ?? project.notes,
    job: undefined,
    completedProduction: undefined,
    renders: [],
  };
}
