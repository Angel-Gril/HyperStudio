import { useMemo, useRef, useState } from "react";
import {
  mainTrack,
  type EditorClip,
  type EditorTimeline,
  type TimelineEditorHost,
} from "@/components/timeline-editor";
import { Input } from "@/components/ui/input";
import type { CanvasMedia } from "@/pages/drama/workspace/final/host";
import { cutClipHost } from "@/utils/canvas/cut-timeline";
import { seconds } from "./cut-reference";

/** 已固定的主轨来源直接复用。连入的素材按需解析，过期的请求不能替换当前选择。 */
export function useCutSource(
  timeline: EditorTimeline,
  media: ReadonlyMap<string, CanvasMedia>,
  host: TimelineEditorHost,
  reset: () => void,
  referenceIds: ReadonlySet<string>,
  preferred?: EditorClip,
) {
  const [selected, setSelected] = useState("");
  const [loaded, setLoaded] = useState<EditorClip | null>(null);
  const [loading, setLoading] = useState(false);
  const [inPoint, setInPoint] = useState("0");
  const request = useRef(0);
  const choices = useMemo(() => {
    const items = new Map<string, { label: string; clip?: EditorClip }>();
    for (const item of media.values()) {
      if (item.kind !== "audio" && !referenceIds.has(item.assetId))
        items.set(item.assetId, { label: item.label || "已连接素材" });
    }
    for (const clip of mainTrack(timeline).clips) {
      const data = cutClipHost(clip);
      if (
        data?.assetId &&
        data.src &&
        !data.followNodeId &&
        !referenceIds.has(data.assetId) &&
        (!preferred || items.get(data.assetId)?.clip !== preferred)
      )
        items.set(data.assetId, { label: data.label || "主轨素材", clip });
    }
    return items;
  }, [media, timeline, referenceIds, preferred]);

  async function choose(id: string, startMs = 0) {
    const stamp = ++request.current;
    reset();
    setSelected(id);
    setInPoint(String(startMs / 1000));
    const item = choices.get(id);
    setLoaded(item?.clip ?? null);
    setLoading(Boolean(item && !item.clip));
    if (!item || item.clip) return;
    // 宿主负责显示素材服务的错误，这里另外保留可重试的空状态。
    const next = await host.createClip({ assetId: id }).catch(() => null);
    if (stamp !== request.current) return;
    setLoading(false);
    setLoaded(next && cutClipHost(next)?.assetId === id ? next : null);
  }
  const source = choices.has(selected) ? loaded : null;
  const inMs = inPoint.trim() === "" ? NaN : Math.round(Number(inPoint) * 1000);
  const updateInPoint = (value: string) => {
    reset();
    setInPoint(value);
  };
  return { choices, source, selected, loading, inPoint, inMs, choose, updateInPoint };
}

/** 主轨的补镜和局部配画都按素材源时码选段。 */
export function CutSourceFields({ value }: { value: ReturnType<typeof useCutSource> }) {
  const { choices, source, selected, loading, choose, inPoint, updateInPoint } = value;
  const duration = source && cutClipHost(source)?.durationMs;
  return (
    <>
      <select
        aria-label="补镜素材"
        className="bg-background border-input h-8 w-full rounded-lg border px-2"
        value={choices.has(selected) ? selected : ""}
        onChange={(e) => void choose(e.target.value)}
      >
        <option value="">{choices.size ? "选择主轨或已连接素材" : "缺少可用素材"}</option>
        {[...choices].map(([id, item]) => (
          <option key={id} value={id}>
            {item.label}
          </option>
        ))}
      </select>
      {selected && (
        <p className="text-muted-foreground">
          {!choices.has(selected)
            ? "素材已移除或用于学习，请重新选择"
            : loading
              ? "读取素材中…"
              : duration
                ? "可用 " + seconds(duration) + " · 新镜静音"
                : "读取失败，请重新选择"}
        </p>
      )}
      {source?.type === "video" && (
        <label className="flex min-w-24 flex-1 flex-col gap-1">
          源入点（秒）
          <Input
            type="number"
            aria-label="源入点（秒）"
            min={0}
            step={0.001}
            value={inPoint}
            onChange={(e) => updateInPoint(e.target.value)}
          />
        </label>
      )}
    </>
  );
}
