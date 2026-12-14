import { useLayoutEffect, useRef } from "react";
import { useStore, useStoreApi, type ReactFlowState } from "@xyflow/react";
import { Check, Circle, Clock3, HelpCircle, TriangleAlert } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { useLowDetail } from "@/components/canvas/hooks/use-low-detail";
import { DURATION, EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";
import type { CanvasNodeData } from "@/types";
import {
  IMAGE_FILING_SUMMARY_LABELS,
  nodeUsesFilingModel,
  type FilingVideoModels,
  type ImageFilingSummary,
} from "@/utils/virtual-human/canvas-filing";

import { useCanvasFiling } from "./canvas-filing";

const BADGES = {
  active: { icon: Check, text: IMAGE_FILING_SUMMARY_LABELS.active, tone: "text-status-success" },
  attention: {
    icon: TriangleAlert,
    text: IMAGE_FILING_SUMMARY_LABELS.attention,
    tone: "text-destructive",
  },
  pending: { icon: Clock3, text: IMAGE_FILING_SUMMARY_LABELS.pending, tone: "text-status-warning" },
  missing: { icon: Circle, text: "未备案", tone: "text-muted-foreground" },
  unavailable: { icon: HelpCircle, text: "状态未知", tone: "text-muted-foreground" },
} as const;

type BadgeStatus = ImageFilingSummary | "missing" | "unavailable";

/** 没有备案记录的两种状态只是提示：外观弱化，低清档直接隐藏。 */
const isWeak = (status: BadgeStatus) => status === "missing" || status === "unavailable";

/** 图片节点是否连到了走备案引用的视频节点；只读连线索引，节点拖动时不重算。 */
function feedsFilingVideo(
  state: ReactFlowState,
  nodeId: string,
  videoModels: FilingVideoModels | null,
) {
  const outgoing = videoModels && state.connectionLookup.get(`${nodeId}-source`);
  if (!outgoing) return false;
  for (const { target } of outgoing.values()) {
    const data = state.nodeLookup.get(target)?.data as CanvasNodeData | undefined;
    if (data?.kind === "video" && nodeUsesFilingModel(data.model, videoModels)) return true;
  }
  return false;
}

export function ImageFilingBadge({
  nodeId,
  assetId,
  shortSide,
}: {
  nodeId: string;
  assetId: string;
  shortSide: number;
}) {
  const filing = useCanvasFiling();
  const summaries = filing?.imageSummaries;
  const status: BadgeStatus | undefined = !summaries
    ? undefined
    : summaries === "unavailable"
      ? summaries
      : (summaries.get(assetId) ?? "missing");
  // 备案只对真人图、走方舟官方渠道的视频有意义：没有记录时，只有这张图连到了这类视频节点才值得提示
  const relevant = useStore(
    (state) =>
      !!status && isWeak(status) && feedsFilingVideo(state, nodeId, filing?.videoModels ?? null),
  );
  if (!status || (isWeak(status) && !relevant)) return null;
  return <FilingBadge status={status} shortSide={shortSide} />;
}

function FilingBadge({ status, shortSide }: { status: BadgeStatus; shortSide: number }) {
  const compact = useLowDetail();
  const tooSmall = useStore((state) => state.transform[2] * shortSide < 24);
  const weak = isWeak(status);
  // 弱化状态在低清档不渲染：徽标元素出现 / 消失时尺寸变量要跟着重写，所以它也是 effect 的依赖
  const hidden = tooSmall || (weak && compact);
  const reduceMotion = useReducedMotion();
  const store = useStoreApi();
  const badge = useRef<HTMLSpanElement>(null);
  // 缩小后的图标保持约 16 屏幕像素：尺寸变量只写在徽标自己身上。
  // 别写到画布根节点：自定义属性会被继承，每个缩放帧都会让整张画布几千个元素重算样式
  useLayoutEffect(() => {
    const element = badge.current;
    if (!compact || !element) return;
    const sync = (zoom: number) =>
      element.style.setProperty("--filing-badge-compact-size", `${16 / zoom}px`);
    sync(store.getState().transform[2]);
    return store.subscribe((next, previous) => {
      if (next.transform[2] !== previous.transform[2]) sync(next.transform[2]);
    });
  }, [compact, store, hidden]);
  if (hidden) return null;
  const { icon: Icon, text, tone } = BADGES[status];
  return (
    <span
      ref={badge}
      role="status"
      data-state={status}
      className={cn(
        "pointer-events-none -ml-0.5 inline-flex flex-none items-center justify-center text-[11px] leading-none",
        weak
          ? "text-muted-foreground h-[18px] px-0.5"
          : "bg-popover text-popover-foreground border-border rounded-sm border",
        !weak && (compact ? "size-[var(--filing-badge-compact-size,32px)]" : "h-[18px] px-1"),
      )}
    >
      <motion.span
        key={status}
        initial={reduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: DURATION.fast, ease: EASE_OUT }}
        className={cn("inline-flex items-center gap-1", compact && "size-full justify-center")}
      >
        <Icon aria-hidden="true" className={cn(tone, compact ? "size-3/4" : "size-3")} />
        <span className={compact ? "sr-only" : undefined}>{text}</span>
      </motion.span>
    </span>
  );
}
