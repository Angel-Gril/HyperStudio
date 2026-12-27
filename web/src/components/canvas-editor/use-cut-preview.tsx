import { useCallback, useEffect, useMemo, useState, type SyntheticEvent } from "react";
import { Gauge, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { requestEditPreview } from "@/api/asset";
import type { EditorTimeline, TimelineEditorHost } from "@/components/timeline-editor";
import { Button } from "@/components/ui/button";
import type { CanvasNodeData } from "@/types";
import { cutPreviewAssetId } from "@/utils/canvas/cut-timeline";

type SourceOf = (id: string) => CanvasNodeData | undefined;

/**
 * 仅按可见视频的素材集合准备预览。切分、A/B 换序或改字幕不重新排队。
 */
function previewKey(timeline: EditorTimeline, sourceOf: SourceOf) {
  const ids = new Set<string>();
  for (const track of timeline.tracks) {
    if (track.hidden || (track.kind !== "main" && track.kind !== "overlay")) continue;
    for (const clip of track.clips) {
      const id = cutPreviewAssetId(clip, sourceOf);
      if (id && /^[1-9][0-9]*$/.test(id)) ids.add(id);
    }
  }
  return [...ids].sort().join(",");
}

/**
 * 只提交一次。轮询有时限，切回原画或退出剪辑台时同时释放请求和定时器。
 */
async function prepareVideo(id: string, signal: AbortSignal) {
  const deadline = Date.now() + 10 * 60_000;
  let result = await requestEditPreview(id, true, signal);
  while (result.status === "pending" || result.status === "running") {
    if (signal.aborted || Date.now() >= deadline) return;
    await new Promise<void>((done) => {
      const finish = () => {
        window.clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        done();
      };
      const timer = window.setTimeout(finish, 1500);
      signal.addEventListener("abort", finish, { once: true });
    });
    if (signal.aborted) return;
    result = await requestEditPreview(id, false, signal);
  }
  if (result.status === "ready") return result.url;
}

/**
 * 每次最多等待两份转码，整批就绪后切一次画面。素材加载失败时自动用回原画。
 */
export function useCutPreview(
  timeline: EditorTimeline,
  sourceOf: SourceOf,
  original: TimelineEditorHost["resolve"],
  available: boolean,
) {
  const key = useMemo(
    () => (available ? previewKey(timeline, sourceOf) : ""),
    [available, timeline, sourceOf],
  );
  const [enabled, setEnabled] = useState(false);
  const [ready, setReady] = useState<{ key: string; urls: ReadonlyMap<string, string> }>();
  const urls = enabled && ready?.key === key ? ready.urls : undefined;
  const pending = enabled && !urls;
  const reset = useCallback(() => {
    setEnabled(false);
    setReady(undefined);
  }, []);
  useEffect(() => {
    if (!key || !pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    const ids = key.split(",");
    const queue = ids.values();
    const completed = new Map<string, string>();
    const worker = async () => {
      for (const id of queue) {
        if (signal.aborted) return;
        const url = await prepareVideo(id, signal).catch(() => undefined);
        if (url) completed.set(id, url);
      }
    };
    void Promise.all([worker(), worker()]).then(() => {
      if (signal.aborted) return;
      if (!completed.size) {
        reset();
        toast.warning("流畅预览暂不可用，正在使用原画");
        return;
      }
      if (completed.size < ids.length)
        toast.warning(ids.length - completed.size + " 个视频仍使用原画");
      setReady({ key, urls: completed });
    });
    return () => controller.abort();
  }, [key, pending, reset]);

  const resolve = useCallback<TimelineEditorHost["resolve"]>(
    (clip) => {
      const media = original(clip);
      const id = cutPreviewAssetId(clip, sourceOf);
      const url = id && urls?.get(id);
      return url && media.state === "ready" ? { ...media, url } : media;
    },
    [original, sourceOf, urls],
  );
  const handleError = (event: SyntheticEvent) => {
    const video = event.target as HTMLVideoElement;
    if (
      !urls ||
      video.tagName !== "VIDEO" ||
      ![...urls.values()].includes(video.getAttribute("src") ?? "")
    )
      return;
    reset();
    toast.warning("预览视频加载失败，已切回原画");
  };
  const label = pending
    ? "正在准备预览，点击停止等待"
    : enabled
      ? "切回原画"
      : "流畅预览，导出使用原素材";
  const control = key && (
    <Button
      type="button"
      aria-label="流畅预览"
      title={label}
      aria-pressed={enabled}
      aria-busy={pending}
      size="sm"
      variant={enabled ? "secondary" : "ghost"}
      className="shrink-0 gap-1.5 rounded-full px-2 text-xs aria-pressed:text-primary"
      onClick={() => (enabled ? reset() : setEnabled(true))}
    >
      {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Gauge />}
      <span className="hidden @min-[6rem]:inline">{pending ? "准备中…" : "流畅预览"}</span>
    </Button>
  );
  return { control, resolve: urls ? resolve : original, handleError };
}
