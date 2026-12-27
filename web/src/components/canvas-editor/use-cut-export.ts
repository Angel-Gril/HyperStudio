import { useContext, useEffect, useRef, useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { toast } from "sonner";
import { getAsset } from "@/api/asset";
import { exportCanvasCut, getCutExport } from "@/api/canvas/cut-export";
import type { EditorTimeline } from "@/components/timeline-editor/types";
import type { CanvasEdge, FlowNode } from "@/types";
import { CanvasIdContext } from "@/utils/canvas/canvas-id";
import { cutExportMessage, placeCutExport } from "@/utils/canvas/cut-export";
import { resolveCutExportTimeline } from "@/utils/canvas/cut-timeline";
import { isGroupNode } from "@/utils/canvas/group";
import { ApiError } from "@/utils/requests/request";

/** 同一浏览器刷新或返回画布时可找回尚未放入画布的导出任务。 */
function readJob(key: string | null) {
  try {
    return key ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function rememberJob(key: string, value: string | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* 存储不可用时当前会话仍能完成 */
  }
}

/** 节点承担合成轮询，关闭剪辑台后导出仍可完成。 */
export function useCutExport(nodeId: string, readOnly: boolean) {
  const canvasId = useContext(CanvasIdContext);
  const key = canvasId ? `vc-cut-export:${canvasId}:${nodeId}` : null;
  const { getNode, getNodes, getEdges, setNodes, setEdges } = useReactFlow<FlowNode, CanvasEdge>();
  const [job, setJob] = useState(() => readJob(key));
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    if (!key || !canvasId || !job || readOnly) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const finish = () => {
      rememberJob(key, null);
      setJob(null);
    };
    const poll = async () => {
      try {
        const result = await getCutExport(canvasId, job, controller.signal);
        if (controller.signal.aborted) return;
        if (result.status === "failed") {
          toast.error("成片合成失败，请重试导出");
          finish();
          return;
        }
        if (result.status === "succeeded" && result.asset_id) {
          const asset = await getAsset(result.asset_id);
          if (controller.signal.aborted) return;
          const source = getNode(nodeId);
          if (source && !isGroupNode(source)) {
            const { node, edge, output } = placeCutExport(
              source,
              getNodes(),
              asset,
              job,
              result.cadence,
            );
            setNodes((nodes) => {
              const updated = nodes.map((item) =>
                item.id === nodeId && !isGroupNode(item)
                  ? { ...item, data: { ...item.data, ...output } }
                  : item,
              );
              return updated.some((item) => item.id === node.id) ? updated : [...updated, node];
            });
            setEdges((edges) =>
              edges.some((item) => item.id === edge.id) ? edges : [...edges, edge],
            );
            toast.success(cutExportMessage(result.cadence));
          }
          finish();
          return;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) {
          toast.error("导出结果已不可用，请重试导出");
          finish();
          return;
        }
      }
      timer = window.setTimeout(() => void poll(), 1500);
    };
    void poll();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [canvasId, job, key, nodeId, readOnly, getNode, getNodes, setNodes, setEdges]);

  const submit = async (timeline: EditorTimeline, reduceRepeats = false) => {
    if (!canvasId || !key || readOnly || job || pending.current) return;
    const sources = new Set(
      getEdges()
        .filter((edge) => edge.target === nodeId)
        .map((edge) => edge.source),
    );
    const resolved = resolveCutExportTimeline(timeline, (sourceId) => {
      const source = sources.has(sourceId) ? getNode(sourceId) : undefined;
      return source && !isGroupNode(source) ? source.data : undefined;
    });
    if (!resolved) {
      toast.error("有跟随片段缺少可用的采用版本，请补齐素材后再导出");
      return;
    }
    pending.current = true;
    setSubmitting(true);
    try {
      const id = await exportCanvasCut(canvasId, nodeId, resolved, reduceRepeats);
      rememberJob(key, id);
      setJob(id);
    } catch {
      /** API 已反馈失败，保留当前剪辑供重试。 */
    } finally {
      setSubmitting(false);
      pending.current = false;
    }
  };
  return { submit, busy: submitting || !!job, enabled: !!canvasId && !readOnly };
}
