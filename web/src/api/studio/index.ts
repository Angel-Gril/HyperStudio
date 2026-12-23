import service from "@/utils/requests/service";
import type { Project } from "@/pages/studio/project";

/** 服务端持久化的工作室工程。 */
export type Draft = {
  id: string;
  title: string;
  revision: number;
  updated_at: string;
  data: Project;
};
/** 可用能力按后台授权和引擎配置变化。 */
export type Capabilities = Record<
  "astra" | "hyperframes" | "zip" | "openmotion" | "firered" | "popost",
  boolean
> & {
  asr?: boolean;
  tts?: boolean;
};
/** 预拆解后的长视频镜头语义索引项。 */
export type AssetShot = {
  id: string;
  asset_id: string;
  shot_index: number;
  in_ms: number;
  out_ms: number;
  shot_type: string;
  subject: string;
  mood: string;
  summary: string;
  tags: string[];
};
/** 多条参考片横向归纳出的剪辑方法论。 */
export type StylePlaybook = {
  title: string;
  common_patterns: string;
  pacing_rules: string;
  narrative_arc: string;
  voiceover_style: string;
  editing_notes: string;
};
/** 获取当前账号可用的引擎。 */
export const capabilities = () => service.get<Capabilities>("/studio/capabilities");
/** 查询当前用户指定视频素材已建立的镜头语义索引。 */
export const listAssetShots = (assetIds: string[]) =>
  assetIds.length
    ? service.get<{ items: Record<string, AssetShot[]> }>("/studio/shots", {
        asset_ids: assetIds.join(","),
      })
    : Promise.resolve({ items: {} as Record<string, AssetShot[]> });
/** 指定素材时只在本次选区内排序。省略选区的工作室仍可搜索全库。 */
export const searchAssetShots = (q: string, limit = 30, assetIds?: readonly string[]) => {
  if (assetIds?.length === 0) return Promise.resolve({ items: [] as AssetShot[] });
  return service.get<{ items: AssetShot[] }>(
    "/studio/shots/search",
    {
      q,
      limit,
      ...(assetIds ? { asset_ids: assetIds.join(",") } : {}),
    },
    assetIds ? { silent: true } : undefined,
  );
};
/** 获取个人草稿摘要。 */
export const listDrafts = () => service.get<{ items: Omit<Draft, "data">[] }>("/studio/drafts");
/** 恢复工作室工程和未完成任务。 */
export const getDraft = (id: string) => service.get<Draft>("/studio/drafts/" + id);
/** 保存当前用户的草稿，更新要带上次读取的版本。 */
export const saveDraft = (data: Project, draft?: Draft) => {
  const body = { title: data.title.trim() || "未命名剪辑", data, revision: draft?.revision };
  return draft
    ? service.put<Draft>("/studio/drafts/" + draft.id, body)
    : service.post<Draft>("/studio/drafts", body);
};
/** 排队处理剪辑请求。 */
export const submitJob = (input: Record<string, unknown>, signal?: AbortSignal) =>
  service.post<{ job_id: string }>(
    "/studio/jobs",
    input,
    signal ? { signal, silent: true } : undefined,
  );
/** 获取后台进度。 */
export const getJob = (id: string, signal: AbortSignal) =>
  service.get<{ status: string; result?: unknown; message?: string }>(
    "/studio/jobs/" + id,
    undefined,
    { signal, silent: true },
  );