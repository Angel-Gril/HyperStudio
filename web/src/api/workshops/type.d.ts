import type { AssetDto, BackendAssetDto } from "@/api/asset/type";
import type { Plan, Project } from "@/pages/studio/project";
import type { CutMethod } from "@/utils/canvas/cut-method";

/** 画幅与图文、视频类型。 */
export type Ratio = Project["ratio"] | "3:4";
/** 工作室支持的生产任务。 */
export type Action = "remix" | "carousel" | "plan" | "produce";
/** 一页可编辑图文的输入。 */
export interface Page {
  /** 页标题。 */
  title: string;
  /** 分页正文。 */
  body: string;
  /** 本页配图。 */
  asset?: AssetDto;
}
/** 收藏与模板保存的作者输入，素材只保存站内引用和预览信息。 */
export interface Work {
  /** 画布剪法的适用条件及可回看证据，旧版方法论只有正文。 */
  cutMethod?: CutMethod;
  /** 作品标题。 */
  title: string;
  /** 原始链接。 */
  url: string;
  /** 摘录与制作要求。 */
  body: string;
  /** 用户的自由标签。 */
  tags: string[];
  /** 自有素材，和原片分离。 */
  assets: AssetDto[];
  /** 原片单独记录。 */
  reference?: AssetDto;
  /** 上次编辑的生产方式。 */
  action: Action;
  /** 图文页面。 */
  pages: Page[];
  /** 图文强调色。 */
  accent: string;
  /** 目标画幅。 */
  ratio: Ratio;
  /** 出片时长，秒。 */
  seconds: number;
  /** 选填 AI 声音。 */
  voice: string;
  /** 最近一次分析。 */
  plan?: Plan;
  /** 仍在进行的分析任务。 */
  analysisId?: string;
}
/** 私人工作室条目。 */
export interface Entry {
  /** 条目编号。 */
  id: string;
  /** 收藏、模板或剪辑方法论。 */
  kind: "inspiration" | "template" | "playbook";
  /** 用户显示标题。 */
  title: string;
  /** 版本用于防止并发覆盖。 */
  revision: number;
  /** 收藏内容。 */
  data: Work;
}
/** 提交的一页。 */
interface RequestPage {
  /** 页标题。 */
  title: string;
  /** 内容。 */
  body: string;
  /** 站内图片素材 ID。 */
  assetId?: string;
}
/** 排队前的生产请求。 */
export interface Job {
  /** 任务名称。 */
  name: string;
  /** 任务种类。 */
  action: Action;
  /** 视频或图片素材 ID。 */
  assetIds?: string[];
  /** 参考视频 ID。 */
  referenceId?: string;
  /** 成片比例。 */
  ratio?: Ratio;
  /** 目标毫秒数。 */
  durationMs?: number;
  /** 自定义配色。 */
  accent?: string;
  /** 图文内容。 */
  pages?: RequestPage[];
  /** 选填 AI 语音。 */
  voice?: string;
  /** 文案。 */
  topic?: string;
  /** 下单时选定的剪法版本和使用条件，与本片选题独立。 */
  notes?: string;
  /** 剪辑模式。 */
  mode?: "topic" | "reference";
}
/** 传输给生产接口的请求。 */
export interface BackendJobDto extends Omit<
  Job,
  "assetIds" | "referenceId" | "durationMs" | "pages"
> {
  /** 素材编号。 */
  asset_ids?: number[];
  /** 参考片编号。 */
  reference_id?: number;
  /** 时长，毫秒。 */
  duration_ms?: number;
  /** 按页关联图片。 */
  pages?: Array<{ title: string; body: string; asset_id?: number }>;
}
/** 生产参数。 */
export interface Batch {
  /** 单次生产的任务列表。 */
  items: Job[];
  /** 首次执行时刻，RFC3339。 */
  at?: string;
  /** 是否按天运行。 */
  daily: boolean;
  /** 轮数。 */
  runs: number;
  /** 允许的总模型调用次数。 */
  budget: number;
  /** 选填飞书回写。 */
  feishu: boolean;
}
/** 复刻引擎的质量报告。 */
export interface Report {
  /** 人类可读的检测结果。 */
  summary?: string;
  /** 引擎是否进行了修正。 */
  corrected?: boolean;
  /** 对比样本。 */
  samples?: Array<{ at_ms: number; similarity: number }>;
}
/** 原始作品、拆解、自动出片的输出。 */
export interface BackendOutputDto extends Partial<Plan> {
  /** 复刻结果或自动出片素材。 */
  assets?: BackendAssetDto[];
  /** 自动出片结果。 */
  asset?: BackendAssetDto;
  /** 原生可编辑工程是否可取。 */
  archive?: boolean;
  /** 复刻质检。 */
  report?: Report;
  /** 可编辑画布。 */
  canvas?: string;
  /** AI 计划。 */
  plan?: Plan;
  /** 出片警告。 */
  warning?: string;
}
/** 生产任务。 */
export interface Task {
  /** 任务号。 */
  id: string;
  /** 初次提交的参数。 */
  request: Job;
  /** 服务端状态。 */
  status: "pending" | "running" | "failed" | "cancelled" | "succeeded";
  /** 失败原因。 */
  message?: string;
  /** 预计执行时间。 */
  at: string;
  /** 飞书回写是否开启。 */
  feishu: boolean;
  /** 同步状态。 */
  sync?: string;
  /** 批次标识。 */
  batch: string;
  /** 归一化输出。 */
  result?: Omit<BackendOutputDto, "assets" | "asset"> & { assets: AssetDto[]; asset?: AssetDto };
}
/** 任务接口数据。 */
export interface BackendTaskDto extends Omit<Task, "request" | "result"> {
  /** 排程参数。 */
  request: BackendJobDto;
  /** 任务原始输出。 */
  result?: BackendOutputDto;
}
/** 任务表及当前服务器能力。 */
export interface Queue {
  /** 可见的生产历史。 */
  items: Task[];
  /** 服务器是否启用飞书。 */
  feishu: boolean;
  /** 外部图库。 */
  pexels: boolean;
}