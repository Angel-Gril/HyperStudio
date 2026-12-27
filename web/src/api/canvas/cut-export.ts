import { toTrackBody } from "@/api/drama/timeline";
import type { DramaClipHost } from "@/api/drama/type";
import type { EditorTimeline } from "@/components/timeline-editor/types";
import { cutClipHost, cutRatio } from "@/utils/canvas/cut-timeline";
import service from "@/utils/requests/service";

/** 复用多轨请求格式，只发送时间线字段与素材编号。 */
export function cutExportBody(nodeId: string, timeline: EditorTimeline, reduceRepeats = false) {
  return {
    node_id: nodeId,
    ratio: cutRatio(timeline),
    ...(reduceRepeats && { reduce_repeats: true }),
    tracks: timeline.tracks.map((track) =>
      toTrackBody({
        ...track,
        clips: track.clips.map((clip) => {
          if (clip.type === "text") return clip;
          const data = cutClipHost(clip);
          const host: DramaClipHost = {
            kind: "asset",
            assetId: data?.assetId ?? "",
            media: clip.type === "audio" && data?.sourceMedia === "video" ? "video" : clip.type,
            segmentId: "",
            taskId: "",
            pinned: false,
          };
          return { ...clip, host };
        }),
      }),
    ),
  };
}

/** 提交后台合成，返回用于查询进度的任务编号。 */
export async function exportCanvasCut(
  canvasId: string,
  nodeId: string,
  timeline: EditorTimeline,
  reduceRepeats = false,
) {
  const result = await service.post<{ job_id: string }>(
    `/canvas/${canvasId}/cut/exports`,
    cutExportBody(nodeId, timeline, reduceRepeats),
  );
  return result.job_id;
}

/** 用户选择减少重帧后返回的实测结果。 */
export type CutCadence = {
  /** 发生校正的主轨片段数。 */
  adjustedClips: number;
  /** 实际减少的重复帧数。 */
  removedFrames: number;
};

/** 读取当前画布的导出进度。普通导出和旧版任务均不带检测结果。 */
export async function getCutExport(canvasId: string, jobId: string, signal: AbortSignal) {
  const result = await service.get<{
    status: "pending" | "running" | "failed" | "succeeded";
    asset_id?: string;
    cadence?: { adjusted_clips: number; removed_frames: number };
  }>(`/canvas/${canvasId}/cut/exports/${jobId}`, undefined, { silent: true, signal });
  return {
    status: result.status,
    asset_id: result.asset_id,
    cadence: result.cadence && {
      adjustedClips: result.cadence.adjusted_clips,
      removedFrames: result.cadence.removed_frames,
    },
  };
}
