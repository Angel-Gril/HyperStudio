import { toTrackBody } from "@/api/drama/timeline";
import type { DramaClipHost } from "@/api/drama/type";
import type { EditorTimeline } from "@/components/timeline-editor/types";
import { cutClipHost, cutRatio } from "@/utils/canvas/cut-timeline";
import service from "@/utils/requests/service";

/** 复用多轨请求格式，只发送时间线字段与素材编号。 */
export function cutExportBody(nodeId: string, timeline: EditorTimeline) {
  return {
    node_id: nodeId,
    ratio: cutRatio(timeline),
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
export async function exportCanvasCut(canvasId: string, nodeId: string, timeline: EditorTimeline) {
  const result = await service.post<{ job_id: string }>(
    `/canvas/${canvasId}/cut/exports`,
    cutExportBody(nodeId, timeline),
  );
  return result.job_id;
}

/** 读取当前画布的导出进度。 */
export function getCutExport(canvasId: string, jobId: string, signal: AbortSignal) {
  return service.get<{ status: "pending" | "running" | "failed" | "succeeded"; asset_id?: string }>(
    `/canvas/${canvasId}/cut/exports/${jobId}`,
    undefined,
    { silent: true, signal },
  );
}