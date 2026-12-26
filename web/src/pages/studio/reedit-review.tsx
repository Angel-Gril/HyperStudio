import { useMemo, useState } from "react";
import type { AssetDto } from "@/api/asset/type";
import { CutCaptionReview } from "@/components/canvas-editor/cut-caption-review";
import { Checkbox } from "@/components/ui/checkbox";
import { inspectCaptionSync } from "@/utils/canvas/cut-caption-sync";
import {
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
      return { issues: inspectCaptionSync(reeditManifestToTimeline(manifest, assets)) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "无法读取重剪方案" };
    }
  }, [manifest, assets]);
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
