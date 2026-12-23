import { useEffect, useState } from "react";
import { getJob, submitJob } from "@/api/studio";
import type { CanvasMedia } from "@/pages/drama/workspace/final/host";
import { medianShotMs } from "@/utils/canvas/cut-timeline";
import { ApiError } from "@/utils/requests/request";

interface Inspection {
  /** 已提交的检测可在切换参考后继续查询。 */
  jobId?: string;
  /** 后端按原视频时间顺序返回的候选切点，空数组代表本次未检出。 */
  cuts?: number[];
  /** 黑场前后两次画面变化合并为一个过黑位置。 */
  black?: number[];
  /** 回看后排除的高速运动、闪光等误判。 */
  excluded?: number[];
  error?: string;
}

function readInspection(result: unknown, assetId: string): Inspection {
  const data = result as
    | { asset_id?: string; duration_ms?: number; cuts_ms?: number[]; black_ms?: number[] }
    | undefined;
  if (data?.asset_id !== assetId) return { error: "参考片与检测结果不匹配，请重新检测" };
  const { cuts_ms: cuts, duration_ms: duration } = data;
  if (
    !duration ||
    !Number.isSafeInteger(duration) ||
    !Array.isArray(cuts) ||
    cuts.some((ms, i) => !Number.isSafeInteger(ms) || ms <= (cuts[i - 1] ?? 0) || ms >= duration)
  )
    return { error: "切点数据不完整，请重新检测" };
  return { cuts, black: Array.isArray(data.black_ms) ? data.black_ms : [] };
}

/** 同一对照会话按素材和版本复用检测结果，只轮询当前参考。 */
export function useReferenceInspection(video?: CanvasMedia) {
  const [records, setRecords] = useState<Record<string, Inspection>>({});
  const assetId = video?.assetId;
  const key = JSON.stringify([assetId, video?.url]);
  const record = records[key];
  const { cuts, excluded = [], jobId, error } = record ?? {};
  const pending = !!record && !cuts && !error;
  const valid = Number.isSafeInteger(Number(assetId)) && Number(assetId) > 0;
  useEffect(() => {
    if (!assetId || !pending) return;
    const ctl = new AbortController();
    let timer: number | undefined;
    const save = (result: Inspection) => {
      if (!ctl.signal.aborted) setRecords((all) => ({ ...all, [key]: result }));
    };
    const poll = async () => {
      try {
        if (!jobId) {
          const { job_id } = await submitJob(
            { action: "inspect_reference", reference_id: Number(assetId) },
            ctl.signal,
          );
          save(job_id ? { jobId: job_id } : { error: "未能取得检测任务" });
          return;
        }
        const state = await getJob(jobId, ctl.signal);
        if (ctl.signal.aborted) return;
        if (state.status === "succeeded") save(readInspection(state.result, assetId));
        else if (state.status === "pending" || state.status === "running")
          timer = window.setTimeout(() => void poll(), 1600);
        else save({ error: state.message || "检测失败，可手动标记" });
      } catch (err) {
        save({
          jobId,
          error:
            err instanceof ApiError && err.status === 403
              ? "当前账号未开通工作室，可手动标记"
              : "读取切点失败，可重试或手动标记",
        });
      }
    };
    void poll();
    return () => {
      ctl.abort();
      window.clearTimeout(timer);
    };
  }, [key, assetId, jobId, pending]);
  function start() {
    if (!valid || pending) return;
    setRecords((all) => ({ ...all, [key]: {} }));
  }
  function toggle(ms: number) {
    const next = excluded.includes(ms) ? excluded.filter((x) => x !== ms) : [...excluded, ms];
    setRecords((all) => ({ ...all, [key]: { ...record, excluded: next } }));
  }
  const included = cuts?.filter((ms) => !excluded.includes(ms)) ?? [];
  return {
    key,
    valid,
    cuts,
    black: record?.black ?? [],
    excluded,
    beatMs: medianShotMs(included),
    pending,
    error,
    start,
    toggle,
  };
}