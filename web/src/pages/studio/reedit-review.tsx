import { useMemo, useState } from "react";
import type { AssetDto } from "@/api/asset/type";
import { CutCaptionReview } from "@/components/canvas-editor/cut-caption-review";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { inspectCaptionSync } from "@/utils/canvas/cut-caption-sync";
import {
  alignReeditManifestToFrames,
  inspectReeditFrameAlignment,
  reeditManifestToTimeline,
  validateReeditManifest,
  type ReeditManifest,
} from "@/utils/canvas/reedit-manifest";

/** 只声明有证据的时码关系。旧项目、干净画面和独立声源都不自动启用。 */
export function ReeditReview({
  manifest,
  assets,
  locked,
  onChange,
}: {
  manifest: ReeditManifest;
  assets: readonly AssetDto[];
  locked: boolean;
  onChange: (next: ReeditManifest) => void;
}) {
  const [error, setError] = useState("");
  const review = useMemo(() => {
    try {
      const timeline = reeditManifestToTimeline(manifest, assets);
      const duration = assets.find((asset) => asset.id === manifest.sourceAssetId)?.durationMs;
      return {
        issues: inspectCaptionSync(timeline),
        frameReview: inspectReeditFrameAlignment(manifest, duration),
        duration,
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "无法读取重剪方案" };
    }
  }, [manifest, assets]);
  const { frameReview } = review;
  if (!review.issues)
    return (
      <p role="alert" className="text-destructive text-sm">
        {review.error}
      </p>
    );
  const change = (
    key: "checkBurnedSubtitles" | "linkSubtitlesToAudio" | "mixed",
    value: boolean,
  ) => {
    if (locked) return;
    const next =
      key === "mixed" && manifest.audio
        ? { ...manifest, audio: { ...manifest.audio, mixed: value } }
        : { ...manifest, [key]: value };
    const problem = validateReeditManifest(next);
    setError(problem ?? "");
    if (!problem) onChange(next);
  };
  const alignFrames = () => {
    if (locked || !frameReview?.issues.length) return;
    const next = alignReeditManifestToFrames(manifest, review.duration);
    const problem = validateReeditManifest(next);
    setError(problem ?? "");
    if (!problem) onChange(next);
  };
  const count = manifest.segments.filter((s) => s.decision).length;
  const captions = manifest.subtitles?.filter((s) => s.style !== "title").length ?? 0;
  return (
    <section
      aria-label="重剪方案"
      className="bg-card border-border grid gap-3 rounded-2xl border p-4 text-sm"
    >
      <div role="status">
        <p className="font-medium">
          已载入重剪方案 · {manifest.segments.length} 镜 · {manifest.targetDurationMs / 1000} 秒 ·{" "}
          {manifest.audio ? "独立声音轨" : "无声音"}
        </p>
        {manifest.notes && (
          <p className="text-muted-foreground mt-1 break-words">{manifest.notes}</p>
        )}
        {count > 0 && (
          <p className="text-muted-foreground mt-1 text-xs">
            {count} 镜有配画依据，可在画布的镜头属性中查看。
          </p>
        )}
      </div>
      {frameReview && frameReview.issues.length > 0 && (
        <div className="bg-amber-500/10 border-amber-500/30 grid gap-2 rounded-lg border p-3">
          <p className="font-medium">
            检测到 {frameReview.issues.length} 个镜头的源片入点没有落在帧边界
          </p>
          <p className="text-muted-foreground text-xs">
            源片帧率 {frameReview.frameRate}{" "}
            fps。修正会平移画面入点和出点，保留镜头时长、声音和字幕时码。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              aria-label="按源片帧时钟修正"
              disabled={locked}
              size="sm"
              variant="outline"
              onClick={alignFrames}
            >
              按源片帧时钟修正
            </Button>
            <span className="text-muted-foreground text-xs">
              示例{" "}
              {frameReview.issues
                .slice(0, 3)
                .map((issue) => `${issue.segmentId} ${issue.deltaMs}ms`)
                .join("、")}
            </span>
          </div>
        </div>
      )}
      {frameReview && frameReview.issues.length === 0 && (
        <p className="text-muted-foreground text-xs" role="status">
          源片入点已按 {frameReview.frameRate} fps 帧时钟对齐。
        </p>
      )}
      {manifest.audio && (
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <label className="flex items-center gap-2">
            <Checkbox
              aria-label="核对烧录字幕"
              disabled={locked}
              checked={!!manifest.checkBurnedSubtitles}
              onCheckedChange={(value) => change("checkBurnedSubtitles", value)}
            />
            画面带烧录字幕，且与原声共用源时码
          </label>
          {assets.some(
            (asset) => asset.id === manifest.audio?.assetId && asset.kind === "audio",
          ) && (
            <label className="flex items-center gap-2">
              <Checkbox
                aria-label="原声为混音"
                disabled={locked}
                checked={!!manifest.audio.mixed}
                onCheckedChange={(value) => change("mixed", value)}
              />
              原声含音乐或环境声，试听确认落句
            </label>
          )}
          {captions > 0 && (
            <label className="flex items-center gap-2">
              <Checkbox
                aria-label="绑定独立字幕"
                disabled={locked}
                checked={!!manifest.linkSubtitlesToAudio}
                onCheckedChange={(value) => change("linkSubtitlesToAudio", value)}
              />
              将 {captions} 条独立字幕绑定到当前原声区间
            </label>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <CutCaptionReview issues={review.issues} />
      <p className="text-muted-foreground text-xs">
        仅核对时码，字幕内容需试听确认。设置只影响之后创建的画布。
      </p>
    </section>
  );
}
