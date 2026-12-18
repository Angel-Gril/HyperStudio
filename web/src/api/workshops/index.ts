import service from "@/utils/requests/service";
import { mapAsset } from "@/api/asset";
import type { BackendAssetDto } from "@/api/asset/type";
import type { BackendTaskDto, Batch, Entry, Queue, Work } from "./type";
import { mapTask, toRequest } from "./convert";

/** 获取个人收藏和复刻模板。
 * @param signal 页面离开时取消请求。
 * @returns 仅当前用户可见的条目。
 */
export const library = async (signal?: AbortSignal) =>
  (await service.get<{ items?: Entry[] }>("/studio/library", undefined, { signal, silent: true }))
    .items ?? [];
/** 收藏或更新工作室内容。
 * @param kind 收藏或模板。
 * @param data 编辑中的表单。
 * @param previous 更新时需携带上一版本。
 * @returns 服务端最新的条目。
 */
export const storeEntry = (kind: Entry["kind"], data: Work, previous?: Entry) => {
  const payload = { kind, title: data.title.trim(), data };
  return previous
    ? service.put<Entry>("/studio/library/" + encodeURIComponent(previous.id), {
        ...payload,
        revision: previous.revision,
      })
    : service.post<Entry>("/studio/library", payload);
};
/** 删除个人条目，保留站内素材。
 * @param id 条目编号。
 */
export const deleteEntry = (id: string) =>
  service.delete<null>("/studio/library/" + encodeURIComponent(id));
/** 服务端提取可访问的分享内容，并将获得的媒体加入本人资产。
 * @param url 用户输入的分享文本或图库结果地址。
 * @returns 正文及逐个映射的附件。
 */
export async function collect(url: string) {
  const data = await service.post<{
    url: string;
    title?: string;
    body?: string;
    assets?: BackendAssetDto[];
    warning?: string;
  }>("/studio/collect", { url }, { timeout: 180000 });
  return { ...data, assets: (data.assets ?? []).map(mapAsset) };
}
/** 通过管理员配置的外部图库查询公开预览。
 * @param q 关键词。
 * @returns 可选图库条目。
 */
export const searchMedia = async (q: string) =>
  (
    await service.get<{
      items?: Array<{
        url: string;
        preview: string;
        kind: "image" | "video";
        author: string;
        source: string;
      }>;
    }>("/studio/media", { q })
  ).items ?? [];
/** 读取可恢复的生产任务。
 * @param signal 页面离开后中止轮询。
 * @returns 任务和管理员启用的能力。
 */
export async function productions(signal?: AbortSignal): Promise<Queue> {
  const r = await service.get<Omit<Queue, "items"> & { items?: BackendTaskDto[] }>(
    "/studio/productions",
    undefined,
    { signal, silent: true },
  );
  return { ...r, items: (r.items ?? []).map(mapTask) };
}
/** 统一排队手动复刻、批量生产、定时执行。
 * @param data 已确认的任务、预算和排程。
 * @returns 实际创建的执行记录。
 */
export const enqueue = async (data: Batch) =>
  (
    await service.post<{ items?: BackendTaskDto[] }>("/studio/productions", {
      ...data,
      items: data.items.map(toRequest),
    })
  ).items?.map(mapTask) ?? [];
/** 只针对已知任务操作，取消整批仅影响尚未执行的项。
 * @param id 任务号。
 * @param action 服务端支持的动作。
 */
export const controlTask = (id: string, action: "cancel" | "retry" | "stop") =>
  service.post<unknown>("/studio/productions/" + encodeURIComponent(id) + "/" + action);
/** 附带登录凭据下载工程。
 * @param id 已完成的任务号。
 * @returns ZIP 压缩包。
 */
export async function archive(id: string) {
  const file = await service.get<Blob>(
    "/studio/productions/" + encodeURIComponent(id) + "/archive",
    undefined,
    { responseType: "blob" },
  );
  if (!file.size || (await file.slice(0, 4).text()) !== "PK\x03\x04")
    throw Error("工程下载不完整，请刷新后重试");
  return file;
}
