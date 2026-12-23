import type { Job, BackendJobDto, BackendTaskDto, Task, Work } from "./type";
import { mapAsset } from "@/api/asset";

/** 画布和工作室共用个人方法论，参考证据不进入可用素材列表。 */
export function playbookWork(
  title: string,
  body: string,
  ratio: Work["ratio"],
  seconds: number,
): Work {
  return {
    title,
    url: "",
    body,
    tags: ["方法论"],
    assets: [],
    action: "plan",
    pages: [],
    accent: "#5573EF",
    ratio,
    seconds,
    voice: "",
  };
}

/** 只传站内编号，原始网页地址和临时预览 URL 不随任务提交。 */
export function toRequest(job: Job): BackendJobDto {
  const { assetIds, referenceId, durationMs, pages, ...rest } = job;
  return {
    ...rest,
    ...(assetIds && { asset_ids: assetIds.map(Number) }),
    ...(referenceId && { reference_id: Number(referenceId) }),
    ...(durationMs && { duration_ms: durationMs }),
    ...(pages && {
      pages: pages.map(({ assetId, ...page }) => ({
        ...page,
        ...(assetId && { asset_id: Number(assetId) }),
      })),
    }),
  };
}
/** 已排任务恢复为页面可编辑输入。 */
export function fromRequest(job: BackendJobDto): Job {
  const { asset_ids, reference_id, duration_ms, pages, ...rest } = job;
  return {
    ...rest,
    ...(asset_ids && { assetIds: asset_ids.map(String) }),
    ...(reference_id && { referenceId: String(reference_id) }),
    ...(duration_ms && { durationMs: duration_ms }),
    ...(pages && {
      pages: pages.map(({ asset_id, ...page }) => ({
        ...page,
        ...(asset_id && { assetId: String(asset_id) }),
      })),
    }),
  };
}
/** 批量与单次复刻共用相同的产物显示结构。 */
export function mapTask({ request, result, ...task }: BackendTaskDto): Task {
  return {
    ...task,
    id: String(task.id),
    request: fromRequest(request),
    result: result
      ? {
          ...result,
          assets: (result.assets ?? []).map(mapAsset),
          asset: result.asset ? mapAsset(result.asset) : undefined,
        }
      : undefined,
  };
}