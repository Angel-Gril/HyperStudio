import type { AssetDto } from "@/api/asset/type";
import type { CutCadence } from "@/api/canvas/cut-export";
import { ANIMATED_EDGE_OPTIONS } from "@/constants/canvas";
import type { CanvasEdge, CanvasNode, CanvasNodeData, FlowNode } from "@/types";
import { planAssetNodes } from "./asset-nodes";
import { nodeFrameSize } from "./node-frame";
import { newNodeLabel } from "./node-label";
import { placeBeside } from "./place-beside";

/** 没有检测记录时只提示完成，不把缺失数据当作没有重复。 */
export function cutExportMessage(result?: CutCadence) {
  if (!result) return "成片已导出到画布";
  return result.removedFrames > 0
    ? `成片已导出到画布，${result.adjustedClips} 个镜头共减少 ${result.removedFrames} 帧，画面节奏已重新分配，成片时长、声音和字幕时码保留`
    : "成片已导出到画布，未发现可安全减少的规律重帧，成片时长、声音和字幕时码保留";
}

/** 导出文件同步为剪辑节点的当前视频输出。 */
export function cutOutput({
  assetId,
  src,
  mediaAspect,
}: Pick<CanvasNodeData, "assetId" | "src" | "mediaAspect">) {
  return { assetId, src, mediaAspect, mediaType: "video", status: "done" } as const;
}

/** 成片节点与来源线使用任务编号，刷新重试时不会重复插入。 */
export function placeCutExport(
  source: CanvasNode,
  nodes: FlowNode[],
  asset: AssetDto,
  jobId: string,
  cadence?: CutCadence,
): { node: CanvasNode; edge: CanvasEdge; output: ReturnType<typeof cutOutput> } {
  const size = nodeFrameSize(asset.width && asset.height ? asset.width / asset.height : 16 / 9);
  const position = placeBeside({ source, nodes, size });
  const [node] = planAssetNodes([asset], position, [], () => `cut-export-${jobId}`);
  node.data.label = newNodeLabel(
    `${source.data.label} · ${cadence?.removedFrames ? "重帧校正版" : "成片"}`,
    nodes.map((item) => item.data.label),
  );
  return {
    node,
    output: cutOutput(node.data),
    edge: {
      id: `cut-source-${jobId}`,
      source: source.id,
      target: node.id,
      sourceHandle: null,
      targetHandle: null,
      ...ANIMATED_EDGE_OPTIONS,
    },
  };
}
