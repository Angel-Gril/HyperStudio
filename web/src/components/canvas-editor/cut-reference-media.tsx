import { useMemo, useState, type ReactNode, type RefObject } from "react";
import { useStore } from "@xyflow/react";
import { ScanLine } from "lucide-react";
import { timecode } from "@/components/timeline-editor/preview/timecode";
import { Button } from "@/components/ui/button";
import type { CanvasNodeData } from "@/types";
import type { CanvasMedia } from "@/pages/drama/workspace/final/host";
import type { PictureCue } from "@/utils/canvas/cut-picture";
import { useReferenceInspection } from "./use-reference-inspection";
import type { EditorTimeline } from "@/components/timeline-editor";
import { MethodLibrary, useCutMethods } from "./cut-methods";

/** 保留毫秒精度，避免短留白四舍五入成零。 */
export const seconds = (ms: number) => String(ms / 1000) + " 秒";

/** 保持两个对照面板的参考选择一致，忽略画布平移、缩放和节点选择。 */
export function useCutReference(
  nodeId: string,
  media: ReadonlyMap<string, CanvasMedia>,
  timeline: EditorTimeline,
) {
  const cuts = useStore(
    (state) =>
      state.nodes.flatMap((node) => {
        const data = node.data as CanvasNodeData;
        if (node.id === nodeId || node.type !== "canvas" || data.kind !== "cut" || !data.timeline)
          return [];
        return [{ id: "cut-" + node.id, label: data.label || "剪辑节点", timeline: data.timeline }];
      }),
    (a, b) =>
      a.length === b.length &&
      a.every(
        (item, i) =>
          item.id === b[i].id && item.label === b[i].label && item.timeline === b[i].timeline,
      ),
  );
  const otherVideos = useStore(
    (state) =>
      state.nodes.flatMap((node) => {
        const { kind, assetId, src, label } = node.data as CanvasNodeData;
        if (node.type !== "canvas" || kind !== "video" || !assetId || !src || media.has(assetId))
          return [];
        return [{ kind: "video" as const, assetId, url: src, label }];
      }),
    (a, b) =>
      a.length === b.length &&
      a.every((v, i) => v.assetId === b[i].assetId && v.url === b[i].url && v.label === b[i].label),
  );
  const videos = useMemo(() => {
    const available = new Map(media);
    for (const item of otherVideos) available.set(item.assetId, item);
    return [...available.values()].filter((item) => item.kind === "video");
  }, [media, otherVideos]);
  const [selected, setSelected] = useState("");
  const methods = useCutMethods(selected, timeline);
  function choose(id: string) {
    methods.setIndex(0);
    setSelected(id);
  }
  const cut = cuts.find((c) => c.id === selected);
  const video = videos.find((v) => "video-" + v.assetId === selected);
  const inspection = useReferenceInspection(video);
  const method = methods.method;
  const referenceIds = useMemo(() => {
    const ids = new Set<string>();
    if (video) ids.add(video.assetId);
    for (const sample of method?.examples ?? []) {
      if (sample.assetId) ids.add(sample.assetId);
    }
    return ids;
  }, [video, method]);
  return { cuts, videos, selected, choose, cut, video, inspection, media, methods, referenceIds };
}

type Reference = ReturnType<typeof useCutReference>;

export function ReferenceSelect({
  value,
  label,
  onChange,
}: {
  value: Reference;
  label: string;
  onChange: () => void;
}) {
  const { cuts, videos, selected, choose, cut, video, methods } = value;
  return (
    <>
      <select
        aria-label={label}
        className="bg-background border-input h-8 w-full rounded-lg border px-2"
        value={cut || video || methods.entry ? selected : ""}
        onChange={(e) => {
          onChange();
          choose(e.target.value);
        }}
      >
        <option value="">自主判断</option>
        {methods.entries.length > 0 && (
          <optgroup label="已存剪法">
            {methods.entries.map((item) => (
              <option key={item.id} value={"method-" + item.id}>
                {item.title} · v{item.revision}
              </option>
            ))}
          </optgroup>
        )}
        {cuts.map((item) => (
          <option key={item.id} value={item.id}>
            剪辑 · {item.label}
          </option>
        ))}
        {videos.map((item) => (
          <option key={item.assetId} value={"video-" + item.assetId}>
            {value.media.has(item.assetId) ? "已连接" : "仅学习"} · {item.label || "画布视频"}
          </option>
        ))}
      </select>
      <MethodLibrary value={methods} />
      {selected && !video && !cut && !methods.entry && (
        <span role="status">参考已移除，请重新选择</span>
      )}
    </>
  );
}

interface VideoProps {
  /** 当前选中的学习来源。 */
  value: Reference;
  /** 参考单独播放，A/B 时由宿主暂停。 */
  player: RefObject<HTMLVideoElement | null>;
  onPlay: () => void;
  /** 参考失效时丢弃依赖它的标记。 */
  onError: () => void;
  /** 配音配画可按句段筛选，并选用一个切点。 */
  marks?: Partial<PictureCue>;
  onCut?: (ms: number | undefined) => void;
  /** 听完原声后手工标记句段。 */
  children: ReactNode;
}

/** 参考视频切点只用于定位和计算，用户确认后才回填句内切点。 */
export function ReferenceVideo({
  value,
  player,
  onPlay,
  onError,
  marks,
  onCut,
  children,
}: VideoProps) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [picked, setPicked] = useState<number>();
  const { video, inspection } = value;
  if (!video) return null;
  const { valid, cuts, excluded, beatMs, pending, error, start, toggle } = inspection;
  const filtered = cuts?.filter(
    (ms) => ms > (marks?.startMs ?? 0) && ms < (marks?.endMs ?? Infinity),
  );
  const selected = picked !== undefined && filtered?.includes(picked) ? picked : undefined;
  const ignored = selected !== undefined && excluded.includes(selected);
  return (
    <>
      <video
        aria-label="回看参考视频"
        ref={player}
        className="bg-muted max-h-40 w-full rounded-lg"
        src={video.url}
        controls
        playsInline
        preload="metadata"
        onPlay={onPlay}
        onLoadedMetadata={() => setState("ready")}
        onError={() => {
          onError();
          setState("failed");
        }}
      />
      {state === "failed" && <span role="alert">参考视频读取失败，请检查格式和链接</span>}
      {state === "ready" && (
        <>
          {children}
          {valid && !cuts && (
            <Button variant="outline" size="xs" disabled={pending} onClick={start}>
              <ScanLine />
              {pending ? "正在检测画面切点…" : error ? "重试检测" : "检测切点"}
            </Button>
          )}
          {error && (
            <span role="alert" className="text-status-warning">
              {error}
            </span>
          )}
          {cuts && (
            <span role="status" className="text-muted-foreground">
              {cuts.length
                ? "候选切点 " +
                  (cuts.length - excluded.length) +
                  " / " +
                  cuts.length +
                  (beatMs ? " · 镜长中位数 " + seconds(beatMs) : "")
                : "未检测到明显切点，可手动标记"}
            </span>
          )}
          {filtered && filtered.length > 0 && (
            <>
              <select
                className="bg-background border-input h-8 w-full rounded-lg border px-2"
                aria-label="候选切点"
                value={selected ?? ""}
                onChange={(event) => {
                  const ms = Number(event.target.value);
                  setPicked(ms || undefined);
                  const el = player.current;
                  if (ms && el) {
                    el.pause();
                    el.currentTime = ms / 1000;
                  }
                }}
              >
                <option value="">定位到候选切点</option>
                {filtered.map((ms) => (
                  <option key={ms} value={ms}>
                    {timecode(ms)} · {seconds(ms)}
                    {inspection.black.includes(ms) ? " · 过黑" : ""}
                    {excluded.includes(ms) ? " · 已排除" : ""}
                  </option>
                ))}
              </select>
              {selected !== undefined && (
                <div className="flex flex-wrap gap-1">
                  {onCut && !ignored && (
                    <Button size="xs" variant="secondary" onClick={() => onCut(selected)}>
                      用作切点
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      if (!ignored && marks?.cutMs === selected) onCut?.(undefined);
                      toggle(selected);
                    }}
                  >
                    {ignored ? "恢复此点" : "排除此点"}
                  </Button>
                </div>
              )}
            </>
          )}
          {!!cuts?.length && filtered?.length === 0 && (
            <span role="status">标记区间内没有候选切点</span>
          )}
        </>
      )}
    </>
  );
}