import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNodeConnections, useNodesData, useReactFlow } from "@xyflow/react";
import { toast } from "sonner";
import { Clapperboard, Columns2 } from "lucide-react";
import { getAsset } from "@/api/asset";
import { Button } from "@/components/ui/button";
import { CutComparison } from "./cut-comparison";
import { CutCaptionReview } from "./cut-caption-review";
import { inspectCaptionSync } from "@/utils/canvas/cut-caption-sync";
import { readPictureDecision } from "@/utils/canvas/cut-picture";
import { readOrderDecision } from "@/utils/canvas/cut-order";
import { seconds } from "./cut-reference-media";
import {
  TimelineEditor,
  InspectorSection,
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
import { buildCutProfile } from "@/utils/canvas/cut-profile";
import type { CanvasNode } from "@/types";
import { CutProfileSummary } from "./cut-profile-summary";
import { useCutPreview } from "./use-cut-preview";

/** 只有打开工作台时才订阅相连的素材。时间线存回节点，随画布的乐观锁和本地草稿一起保存。 */
export default function CutWorkspace({
  id,
  timeline,
  readOnly,
  active,
  onComparingChange,
}: {
  id: string;
  timeline: EditorTimeline;
  readOnly: boolean;
  active: boolean;
  /** 对照期间阻止误导出原稿。 */
  onComparingChange?: (comparing: boolean) => void;
}) {
  const links = useNodeConnections({ id, handleType: "target" });
  const sources = useNodesData<CanvasNode>(links.map((edge) => edge.source));
  const sourceOf = useCallback(
    (nodeId: string) => sources.find((item) => item.id === nodeId)?.data,
    [sources],
  );
  const { updateNodeData } = useReactFlow<CanvasNode>();
  const [history, setHistory] = useState(emptyHistory<EditorTimeline>);
  const [focus, setFocus] = useState<{ clipId: string; atMs: number; nonce: number }>();
  const issues = useMemo(() => inspectCaptionSync(timeline), [timeline]);
  const profile = useMemo(() => buildCutProfile(timeline), [timeline]);
  const [comparison, setComparison] = useState<{ preview: EditorTimeline | null } | null>(null);
  const comparing = comparison !== null;
  useLayoutEffect(() => {
    onComparingChange?.(comparing);
    return () => onComparingChange?.(false);
  }, [comparing, onComparingChange]);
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
      setComparison(null);
      setFocus(undefined);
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
  const media = useMemo(() => {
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
    return media;
  }, [sources]);
  const host = useMemo<TimelineEditorHost>(() => {
    const used = new Set<string>();
    for (const track of timeline.tracks)
      for (const clip of track.clips) {
        const item = clip.host as { assetId?: string } | null;
        if (item?.assetId) used.add("asset:" + item.assetId);
      }
    const tab = canvasTab([...media.values()], used);
    return {
      toolbarExtra: (disabled) => (
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="rounded-full px-2 text-xs"
            disabled={disabled}
            onClick={() => setComparison({ preview: null })}
          >
            <Columns2 />
            剪法对照
          </Button>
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
        </div>
      ),
      inspectorExtra: (clip) => {
        const decision = readPictureDecision(clip);
        const order = readOrderDecision(clip);
        if (!decision && !order) return null;
        return (
          <>
            {order && (
              <InspectorSection title="衔接取舍" icon={<Columns2 />}>
                <p className="break-words tabular-nums">试排时的原镜号 · {order.sequence}</p>
                {order.reason && <p className="break-words">{order.reason}</p>}
                {order.condition && (
                  <p className="text-muted-foreground break-words">适用条件 · {order.condition}</p>
                )}
              </InspectorSection>
            )}
            {decision && (
              <InspectorSection title={order ? "原剪配画依据" : "配画依据"} icon={<Clapperboard />}>
                <p className="text-muted-foreground">
                  选镜时的原声 {seconds(decision.voiceStartMs)} → {seconds(decision.voiceEndMs)}
                </p>
                {decision.reason && <p className="break-words">{decision.reason}</p>}
                {decision.condition && (
                  <p className="text-muted-foreground break-words">
                    适用条件 · {decision.condition}
                  </p>
                )}
                {decision.reference && (
                  <p className="text-muted-foreground break-words">{decision.reference}</p>
                )}
              </InspectorSection>
            )}
          </>
        );
      },
      resolve: (clip) => {
        const host = clip.host as { followNodeId?: string } | null;
        return cutMediaForCanvas(
          clip,
          host?.followNodeId ? sourceOf(host.followNodeId) : undefined,
        );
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
  }, [sourceOf, media, timeline, change, ratio]);
  const shown = comparison?.preview ?? timeline;
  const preview = useCutPreview(shown, sourceOf, host.resolve, active && !readOnly);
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
      {!comparing && (
        <>
          <CutProfileSummary profile={profile} />
          <CutCaptionReview
            issues={issues}
            onLocate={(issue) =>
              setFocus((prior) => ({
                clipId: issue.clipId,
                atMs: issue.startMs,
                nonce: (prior?.nonce ?? 0) + 1,
              }))
            }
          />
        </>
      )}
      <div className="min-h-0 flex-1" onErrorCapture={preview.handleError}>
        <TimelineEditor
          focus={focus}
          timeline={shown}
          previewControl={preview.control}
          resolvePreview={preview.resolve}
          readOnly={readOnly || comparing}
          comparisonPanel={
            comparison
              ? (player, selectedId) => (
                  <CutComparison
                    nodeId={id}
                    selectedId={selectedId}
                    timeline={timeline}
                    preview={comparison.preview}
                    host={host}
                    player={player}
                    media={media}
                    onPreview={(preview) => setComparison({ preview })}
                    onClose={() => setComparison(null)}
                    onApply={() => {
                      if (
                        !comparison.preview ||
                        !editable.current ||
                        expectedTimeline.current !== timeline
                      )
                        return;
                      change(comparison.preview);
                      setComparison(null);
                    }}
                    readOnly={readOnly || !active}
                  />
                )
              : undefined
          }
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
