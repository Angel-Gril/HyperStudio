import type { CutProfile } from "@/utils/canvas/cut-profile";

function seconds(ms: number | null) {
  return ms === null ? "—" : `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)} 秒`;
}

function percent(value: number) {
  return `${Math.round(value * 100)}%`;
}

/** 展示可迁移的观察值，明确它不会自动套用成片模板。 */
export function CutProfileSummary({ profile }: { profile: CutProfile }) {
  if (!profile.visualShotCount && !profile.voiceSegmentCount) return null;
  const distribution = profile.shotLengthMs;
  return (
    <details className="bg-card border-border rounded-2xl border px-4 py-3 text-sm tabular-nums">
      <summary className="cursor-pointer list-none font-medium">
        剪辑特征观察（只读） · {profile.visualShotCount} 镜 · {seconds(profile.durationMs)}
      </summary>
      <div className="text-muted-foreground mt-3 grid gap-2 text-xs">
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
          <span>实际换镜 · {profile.visualCutCount} 次</span>
          <span>镜长中位 · {seconds(distribution?.median ?? null)}</span>
          <span>
            镜长四分位 · {seconds(distribution?.p25 ?? null)}–{seconds(distribution?.p75 ?? null)}
          </span>
          <span>原声覆盖 · {percent(profile.voiceCoverage)}</span>
          <span>字幕覆盖 · {percent(profile.captionCoverage)}</span>
          <span>片尾镜长 · {seconds(profile.finalShotMs)}</span>
        </div>
        <p>
          数据可信度 ·{" "}
          {profile.quality === "strong" ? "较高" : profile.quality === "usable" ? "可参考" : "不足"}
          {profile.mixedVoiceSegmentCount > 0 &&
            ` · ${profile.mixedVoiceSegmentCount} 段原声含混音`}
        </p>
        {profile.caveats.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4">
            {profile.caveats.map((caveat) => (
              <li key={caveat}>{caveat}</li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
