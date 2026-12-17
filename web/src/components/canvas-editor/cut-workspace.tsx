import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNodeConnections, useNodesData, useReactFlow } from "@xyflow/react";
import { toast } from "sonner";
import { getAsset } from "@/api/asset";
import {
  TimelineEditor,
  emptyHistory,
  pushHistory,
  undoHistory,
  redoHistory,
  type EditorTimeline,
  type TimelineEditorHost,
} from "@/components/timeline-editor";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { canvasTab, type CanvasMedia } from "@/pages/drama/workspace/final/host";
import { canonicalStructuredValue } from "@/utils/canvas/collaboration-graph";
import { cutClip, cutMediaForCanvas, cutRatio } from "@/utils/canvas/cut-timeline";
import type { CanvasNode } from "@/types";

/** 只有打开工作台时才订阅相连的素材。时间线存回节点，随画布的乐观锁和本地草稿一起保存。 */
export default function CutWorkspace({
  id,
  timeline,
  readOnly,
  active,
}: {
  id: string;
  timeline: EditorTimeline;
  readOnly: boolean;
  active: boolean;
}) {
  const links = useNodeConnections({ id, handleType: "target" });
  const sources = useNodesData<CanvasNode>(links.map((edge) => edge.source));
  const { updateNodeData } = useReactFlow<CanvasNode>();
  const [history, setHistory] = useState(emptyHistory<EditorTimeline>);
  const expectedTimeline = useRef(timeline);
  const editable = useRef(false);
  useLayoutEffect(() => {
    const previous = expectedTimeline.current;
    expectedTimeline.current = timeline;
    if (
      previous !== timeline &&
      JSON.stringify(canonicalStructuredValue(previous)) !==
        JSON.stringify(canonicalStructuredValue(timeline))
    ) {
      setHistory(emptyHistory);
    }
  }, [timeline]);
  useLayoutEffect(() => {
    editable.current = active && !readOnly;
    return () => {
      editable.current = false;
    };
  }, [readOnly, active]);
  const change = useCallback(
    (next: EditorTimeline) => {
      if (!editable.current) return;
      setHistory((prev) => pushHistory(prev, timeline));
      expectedTimeline.current = next;
      updateNodeData(id, { timeline: next });
    },
    [id, timeline, updateNodeData],
  );
  const ratio = cutRatio(timeline);
  const host = useMemo<TimelineEditorHost>(() => {
    const media = new Map<string, CanvasMedia>();
    for (const { data } of sources) {
      const { kind, assetId, src, label } = data;
      const mediaKind = kind === "cut" ? "video" : kind;
      if (
        assetId &&
        src &&
        (mediaKind === "video" || mediaKind === "audio" || mediaKind === "image")
      )
        media.set(assetId, { kind: mediaKind, assetId, url: src, label });
    }
    const used = new Set<string>();
    for (const track of timeline.tracks)
      for (const clip of track.clips) {
        const item = clip.host as { assetId?: string } | null;
        if (item?.assetId) used.add("asset:" + item.assetId);
      }
    const tab = canvasTab([...media.values()], used);
    return {
      toolbarExtra: (disabled) => (
        <Select<NonNullable<EditorTimeline["ratio"]>>
          value={ratio}
          disabled={disabled}
          onValueChange={(value) => {
            if (value && value !== ratio) change({ ...timeline, ratio: value });
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={`剪辑画幅 ${ratio}`}
            className="rounded-full px-2 text-xs tabular-nums"
          >
            {ratio}
          </SelectTrigger>
          <SelectContent className="tabular-nums">
            <SelectItem value="16:9">16:9 横屏</SelectItem>
            <SelectItem value="9:16">9:16 竖屏</SelectItem>
            <SelectItem value="1:1">1:1 方形</SelectItem>
          </SelectContent>
        </Select>
      ),
      resolve: (clip) => {
        const host = clip.host as { followNodeId?: string } | null;
        const source = host?.followNodeId
          ? sources.find((item) => item.id === host.followNodeId)
          : undefined;
        return cutMediaForCanvas(clip, source?.data);
      },
      tabs: [{ ...tab, label: "已连接素材", emptyText: "将画布上的视频、图片或音频连到剪辑节点" }],
      createClip: async (payload) => {
        if (!editable.current) return null;
        const source = media.get((payload as { assetId: string }).assetId);
        if (!source) return null;
        try {
          const asset = await getAsset(source.assetId);
          return editable.current ? cutClip(asset, source.label) : null;
        } catch {
          if (editable.current) toast.error("素材读取失败，请重试");
          return null;
        }
      },
    };
  }, [sources, timeline, change, ratio]);
  const moveHistory = (redo: boolean) => {
    if (!editable.current) return;
    const next = (redo ? redoHistory : undoHistory)(history, timeline);
    if (next) {
      setHistory(next.history);
      expectedTimeline.current = next.value;
      updateNodeData(id, { timeline: next.value });
    }
  };
  return (
    <>
      <div className="min-h-0 flex-1">
        <TimelineEditor
          timeline={timeline}
          readOnly={readOnly}
          ratio={ratio}
          layoutId="canvas-cut"
          host={host}
          onChange={change}
          history={{
            canUndo: !!history.past.length,
            canRedo: !!history.future.length,
            undo: () => moveHistory(false),
            redo: () => moveHistory(true),
          }}
        />
      </div>
    </>
  );
}
