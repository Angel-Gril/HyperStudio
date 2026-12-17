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
>;
/** 获取当前账号可用的引擎。 */
export const capabilities = () => service.get<Capabilities>("/studio/capabilities");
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
export const submitJob = (input: Record<string, unknown>) =>
  service.post<{ job_id: string }>("/studio/jobs", input);
/** 获取后台进度。 */
export const getJob = (id: string, signal: AbortSignal) =>
  service.get<{ status: string; result?: unknown; message?: string }>(
    "/studio/jobs/" + id,
    undefined,
    { signal, silent: true },
  );
