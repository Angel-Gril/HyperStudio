import type { Action, Batch, Entry, Job, Work, Page } from "@/api/workshops/type";
import type { AssetDto } from "@/api/asset/type";
import { blankProject, type Project } from "@/pages/studio/project";

export const labels: Record<Action, string> = {
  remix: "视频复刻",
  carousel: "图文复刻",
  plan: "AI 拆解",
  produce: "自动出片",
};
export const ratios = ["9:16", "1:1", "16:9", "3:4"] as const;
export const blankPage = (): Page => ({ title: "", body: "" });
export const blankWork = (): Work => ({
  title: "",
  url: "",
  body: "",
  tags: [],
  assets: [],
  action: "remix",
  pages: [blankPage()],
  accent: "#96FACB",
  ratio: "3:4",
  seconds: 30,
  voice: "",
});

/** 收藏是有版本的自由表单，旧记录可能没有新增的列表和字段。 */
export function normalizeWork(raw: Partial<Work>): Work {
  const base = blankWork();
  return {
    ...base,
    ...raw,
    assets: raw.assets ?? [],
    tags: raw.tags ?? [],
    pages: raw.pages?.length ? raw.pages : base.pages,
  };
}
export const splitTags = (s: string) =>
  Array.from(new Set(s.split(/[\s,#，、＃]+/u).filter(Boolean)));
export function cleanURL(url: string) {
  try {
    const link = new URL(url);
    return /^https?:$/.test(link.protocol) ? link.href : "";
  } catch {
    return "";
  }
}
export const isReference = (a: AssetDto) => a.kind === "video" && a.mimeType === "video/mp4";
export const imageOK = (a: AssetDto) =>
  a.kind === "image" && ["image/jpeg", "image/png", "image/webp"].includes(a.mimeType);
const mib = 1024 * 1024;
const fileSizeIssue = (a: AssetDto) => (a.byteSize > 100 * mib ? "素材超过 100 MiB" : null);
export function mediaIssue(a: AssetDto, kind: "reference" | "asset" | "image") {
  const issue = fileSizeIssue(a);
  if (issue) return issue;
  if (kind === "reference") return isReference(a) ? null : "请选择 MP4 视频";
  if (kind === "image") return imageOK(a) ? null : "请选择 JPEG、PNG 或 WebP 图片";
  return imageOK(a) || isReference(a) ? null : "需要 MP4 或 JPEG、PNG、WebP 图片";
}
/** 取出收藏中第一条参考片，避免提交时把它当成可用成片素材。 */
export function workFromEntry(raw: Work): Work {
  const w = normalizeWork(raw);
  const reference = w.reference ?? w.assets.find(isReference);
  const assets = w.assets.filter((a) => a.id !== reference?.id);
  const photos = assets.filter(imageOK);
  const pages = w.pages.some((p) => p.title || p.body || p.asset)
    ? w.pages
    : (photos.length ? photos.slice(0, 9) : [undefined]).map((asset, i) => ({
        title: (i ? (asset?.fileName ?? w.title) : w.title).slice(0, 120),
        body: i ? "" : w.body.slice(0, 1000),
        asset,
      }));
  return { ...w, reference, assets, pages, action: reference ? "remix" : "carousel" };
}
const videoRatio = (w: Work) => (w.ratio === "3:4" ? "9:16" : w.ratio);
/** 交给工作室时复制灵感，保留已审阅的分镜。 */
export function toStudio(w: Work): Project {
  const p = blankProject();
  return {
    ...p,
    title: w.title.trim() || "我的灵感",
    mode: w.reference ? "reference" : "topic",
    assets: w.assets,
    reference: w.reference,
    topic: w.body.trim() || w.title,
    ratio: videoRatio(w),
    seconds: w.seconds,
    plan: w.plan ?? p.plan,
  };
}
/** 请求仅包含当前模式实际用到的内容，切换方式时不携带无关参数。 */
export function makeJob(w: Work, action: Action, method?: Entry): Job {
  const base = { action, name: w.title.trim() };
  if (action === "carousel")
    return {
      ...base,
      accent: w.accent,
      ratio: w.ratio,
      pages: w.pages.map((p) => ({
        title: p.title.trim(),
        body: p.body,
        ...(p.asset && { assetId: p.asset.id }),
      })),
    };
  const media = {
    assetIds: w.assets.map((a) => a.id),
    ...(w.reference && { referenceId: w.reference.id }),
  };
  if (action === "remix") return { ...base, ...media };
  return {
    ...base,
    ...media,
    mode: w.reference ? "reference" : "topic",
    topic: w.body.trim() || base.name,
    ...(method?.kind === "playbook" &&
      method.data.body.trim() && {
        notes: method.title + " · v" + method.revision + "\n" + method.data.body.trim(),
      }),
    durationMs: w.seconds * 1000,
    ratio: videoRatio(w),
    ...(action === "produce" && w.voice && { voice: w.voice }),
  };
}
export function jobIssue(job: Job) {
  if (!job.name.trim() || job.name.length > 120) return "请填写 1–120 字的项目名称";
  if (job.action === "carousel") {
    if (!job.pages?.length || job.pages.length > 9) return "图文需包含 1–9 页";
    const i = job.pages.findIndex(
      (p) => !p.title.trim() || p.title.length > 120 || p.body.length > 1000,
    );
    if (i >= 0) return "请检查第 " + (i + 1) + " 页标题与正文";
    if (!/^#[0-9a-f]{6}$/i.test(job.accent ?? "")) return "请选择强调色";
    return "";
  }
  const ids = job.assetIds ?? [];
  if (new Set(ids).size !== ids.length || (job.referenceId && ids.includes(job.referenceId)))
    return "素材不能重复或与参考片相同";
  if (job.action === "remix") {
    if (!job.referenceId) return "请选择参考片";
    if (ids.length < 1 || ids.length > 12) return "需要 1–12 份替换素材";
    return "";
  }
  if (ids.length > 24) return "分镜规划最多选 24 份素材";
  if (
    !job.durationMs ||
    job.durationMs < 1000 ||
    job.durationMs > 180000 ||
    !Number.isInteger(job.durationMs)
  )
    return "时长需为 1–180 秒";
  if (!job.topic?.trim()) return "请输入主题或正文";
  if (job.notes && Array.from(job.notes).length > 24000)
    return "剪法名称、版本和正文合计最多 24000 字，请缩短后再试";
  return "";
}
/** 任务只提交 ID，在复刻或加入生产批次前用素材元数据检查限制。 */
export function workIssue(w: Work) {
  const issue = jobIssue(makeJob(w, w.action));
  if (issue || (w.action !== "remix" && w.action !== "carousel")) return issue;
  const files = new Map<string, AssetDto>();
  if (w.action === "remix") {
    if (w.reference) {
      if ((w.reference.durationMs ?? 0) > 300000) return "参考片最长 300 秒";
      files.set(w.reference.id, w.reference);
    }
    for (const asset of w.assets) files.set(asset.id, asset);
  } else {
    for (const { asset } of w.pages) if (asset) files.set(asset.id, asset);
  }
  let bytes = 0;
  for (const asset of files.values()) {
    const problem = fileSizeIssue(asset);
    if (problem) return problem;
    bytes += asset.byteSize ?? 0;
  }
  /** 表单还会增加字节，实际请求大小由服务端核验。 */
  return bytes >= 180 * mib ? "复刻素材和表单合计不能超过 180 MiB" : "";
}
/** 生产计划只按调用次数预算，不估算渠道价格。 */
export function callCount(items: Job[], runs: number) {
  return (
    runs *
    items.reduce(
      (n, j) => n + (j.action === "produce" ? (j.voice ? 2 : 1) : j.action === "plan" ? 1 : 0),
      0,
    )
  );
}
/** 按浏览器时区解释日期，拒绝跨月滚动和夏令时跳过的本地时刻。 */
export function parseLocalDate(input: string) {
  const t = new Date(input);
  if (
    !Number.isFinite(+t) ||
    new Date(+t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16) !== input
  )
    throw Error("请选择有效的本地时间");
  if (+t <= Date.now()) throw Error("首次运行时间须晚于现在");
  return t.toISOString();
}
/** 下单前的本地参数。 */
export type Schedule = {
  /** 立即、延时一次或每日重复。 */
  when: "now" | "once" | "daily";
  /** 本地时间。 */
  at?: string;
  /** 轮数。 */
  runs: number;
  /** 模型调用上限。 */
  budget: number;
  /** 是否回写。 */
  feishu: boolean;
};
export function batch(items: Job[], options: Schedule): Batch {
  const { when, feishu, budget } = options;
  const daily = when === "daily";
  const runs = daily ? options.runs : 1;
  if (!items.length || items.length > 32) throw Error("每批可安排 1–32 项");
  const issue = items.map(jobIssue).find(Boolean);
  if (issue) throw Error(issue);
  if (daily && (!Number.isInteger(runs) || runs < 2 || runs > 31))
    throw Error("重复生产需安排 2–31 轮");
  if (items.length * runs > 500) throw Error("总量不能超过 500 项");
  if (!Number.isInteger(budget) || budget < callCount(items, runs) || budget > 200)
    throw Error("请检查本批模型预算，最多 200 次");
  return {
    items,
    feishu,
    budget,
    runs,
    daily,
    ...(when !== "now" && { at: parseLocalDate(options.at ?? "") }),
  };
}