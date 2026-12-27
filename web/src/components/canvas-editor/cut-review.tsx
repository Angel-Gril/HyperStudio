import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Check, Play } from "lucide-react";
import type {
  EditorTimeline,
  PlayerHandle,
  TimelineEditorHost,
} from "@/components/timeline-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CanvasMedia } from "@/pages/drama/workspace/final/host";
import { Segmented } from "@/components/timeline-editor";
import type { useCutReference } from "./cut-reference-media";

/** 剪法对照的当前问题。 */
export type ReviewMode = "ending" | "picture" | "sound" | "order";

/** 对照只把草案交给播放器。确认时才交给画布的编辑历史。 */
export interface ComparisonProps {
  /** 进入时所选的时间线片段。 */
  selectedId: string | null;
  /** 本次剪辑节点。 */
  nodeId: string;
  /** 保存中的原剪。 */
  timeline: EditorTimeline;
  /** 正在回看的方案，null 表示原剪。 */
  preview: EditorTimeline | null;
  /** 复用原有媒体解析和素材读取。 */
  host: TimelineEditorHost;
  /** 共用播放头，保证 A/B 从相同位置起播。 */
  player: PlayerHandle;
  /** 当前连接的素材。 */
  media: ReadonlyMap<string, CanvasMedia>;
  /** 更新临时画面与轨道。 */
  onPreview: (next: EditorTimeline | null) => void;
  /** 应用刚才看到的版本。 */
  onApply: () => void;
  /** 放弃未提交的调整。 */
  onClose: () => void;
  /** 编辑权限发生变化时禁止写入。 */
  readOnly: boolean;
}

export interface ReviewProps extends ComparisonProps {
  /** 试剪共用已检查的参考素材与排除项。 */
  reference: ReturnType<typeof useCutReference>;
  /** 当前对照问题。 */
  mode: ReviewMode;
  /** 切换问题时清掉未采用的提案。 */
  onMode: (mode: ReviewMode) => void;
}

/** 任一输入变化后必须再看一次 B，才能提交。 */
export function useCutReview({ preview, onPreview, player }: ComparisonProps) {
  const [reason, setReason] = useState("");
  const [condition, setCondition] = useState("");
  const referencePlayer = useRef<HTMLVideoElement>(null);
  const stop = () => {
    player.pause();
    referencePlayer.current?.pause();
  };
  const reset = () => {
    if (!preview) return;
    stop();
    onPreview(null);
  };
  const notes = (
    <>
      <label className="grid gap-1">
        适用条件
        <Input
          aria-label="适用条件"
          maxLength={240}
          placeholder="什么情况下适用？"
          value={condition}
          onChange={(e) => {
            reset();
            setCondition(e.target.value);
          }}
        />
      </label>
      <label className="grid gap-1">
        本片取舍
        <Input
          aria-label="本片取舍"
          maxLength={240}
          placeholder="选这一版的原因"
          value={reason}
          onChange={(e) => {
            reset();
            setReason(e.target.value);
          }}
        />
      </label>
    </>
  );
  function clearNotes() {
    setReason("");
    setCondition("");
  }
  return { reason, condition, referencePlayer, stop, reset, notes, clearNotes };
}

/** A、B 回放共用同一范围，离开面板时撤销自动停播订阅。 */
export function CutReview({
  props,
  review,
  candidate,
  anchor,
  until,
  children,
}: {
  /** 当前画布的对照会话。 */
  props: ReviewProps;
  /** 取舍、参考播放器及控制。 */
  review: ReturnType<typeof useCutReview>;
  /** 当前参数下可采用的时间线。 */
  candidate: EditorTimeline | null;
  /** 预览开始时间。 */
  anchor: number;
  /** 回看局部区间时的终点，片尾省略。 */
  until?: number;
  children: ReactNode;
}) {
  const { player, preview, onPreview, onApply, onClose, readOnly } = props;
  const { stop, notes } = review;
  const emptyOrder = props.mode === "order" && !candidate;
  const off = useRef<(() => void) | null>(null);
  const cancel = () => {
    off.current?.();
    off.current = null;
  };
  useEffect(() => cancel, []);
  useEffect(() => {
    if (preview && preview !== candidate) {
      cancel();
      player.pause();
      onPreview(null);
    }
  }, [candidate, preview, player, onPreview]);
  function replay(next: EditorTimeline | null) {
    cancel();
    stop();
    onPreview(next);
    player.seek(anchor);
    if (until !== undefined) {
      off.current = player.subscribe((ms) => {
        if (!player.playing() || ms >= until) {
          cancel();
          if (ms >= until) player.pause();
        }
      });
    }
    player.toggle();
  }
  function close() {
    cancel();
    stop();
    onClose();
  }
  return (
    <section
      aria-label="剪法对照"
      className="bg-chrome ring-chrome-border @container flex size-full min-h-0 flex-col rounded-2xl text-xs ring-1 ring-inset"
    >
      <header className="flex items-center gap-2 px-2 py-1.5">
        <Button size="icon-sm" variant="ghost" aria-label="返回剪辑" onClick={close}>
          <ArrowLeft />
        </Button>
        <h3 className="flex-1 text-sm font-semibold">剪法对照</h3>
        <span role="status" className="text-muted-foreground pr-1">
          {preview ? "B · 试剪" : "A · 原剪"}
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3 tabular-nums">
        <div className="shrink-0">
          <Segmented
            label="对照内容"
            disabled={false}
            value={props.mode}
            options={[
              { value: "sound", label: "原声上轨" },
              { value: "picture", label: "配音配画" },
              { value: "order", label: "镜头衔接" },
              { value: "ending", label: "片尾留白" },
            ]}
            onChange={(mode) => {
              cancel();
              stop();
              props.onMode(mode);
            }}
          />
        </div>
        {children}
        {props.mode !== "sound" && !emptyOrder && notes}
      </div>
      <footer className="border-chrome-border grid grid-cols-2 gap-1.5 border-t p-2 @min-[340px]:grid-cols-[1fr_1fr_auto_auto]">
        <Button
          size="xs"
          variant={preview ? "outline" : "secondary"}
          aria-label="回看原剪 A"
          disabled={emptyOrder}
          aria-pressed={!preview}
          onClick={() => replay(null)}
        >
          <Play />A 原剪
        </Button>
        <Button
          size="xs"
          variant={preview ? "secondary" : "outline"}
          aria-label="回看提案 B"
          aria-pressed={!!preview}
          disabled={!candidate}
          onClick={() => replay(candidate)}
        >
          <Play />B 试剪
        </Button>
        <Button size="xs" variant="ghost" onClick={close}>
          保留原剪
        </Button>
        <Button
          size="xs"
          disabled={!preview || preview !== candidate || readOnly}
          onClick={() => {
            cancel();
            stop();
            onApply();
          }}
        >
          <Check />
          应用 B
        </Button>
      </footer>
    </section>
  );
}
