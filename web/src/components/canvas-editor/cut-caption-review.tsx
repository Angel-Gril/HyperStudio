import { useRef } from "react";
import { LocateFixed } from "lucide-react";
import { timecode } from "@/components/timeline-editor/preview/timecode";
import { Button } from "@/components/ui/button";
import type { CaptionIssue } from "@/utils/canvas/cut-caption-sync";

function describe(issue: CaptionIssue) {
  if (issue.kind === "missing") return "绑定的原声未覆盖这段字幕，请核对静音和剪切位置";
  if (issue.kind === "subtitle")
    return "字幕超出绑定的原声区间 " + Math.abs(issue.offsetMs ?? 0) / 1000 + " 秒";
  return (
    "画面 " + (issue.pictureMs ?? 0) / 1000 + " 秒 · 原声 " + (issue.voiceMs ?? 0) / 1000 + " 秒"
  );
}

/** 工作室与画布共用源时码核对结果，画布可直接跳到发生偏差的第一帧。 */
export function CutCaptionReview({
  issues,
  onLocate,
}: {
  issues: readonly CaptionIssue[];
  onLocate?: (issue: CaptionIssue) => void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  if (!issues.length) return null;
  return (
    <details ref={panel} className="bg-muted shrink-0 rounded-lg px-3 py-2 text-xs">
      <summary aria-label="核对字幕时码" className="text-status-warning cursor-pointer font-medium">
        {issues.length} 处字幕时码待核对
      </summary>
      {issues.some((item) => item.kind === "burned") && (
        <p className="text-muted-foreground mt-2">
          烧录字幕会跟着画面移动。
          {onLocate ? "定位后可在「剪法对照」试换画面。" : "可创建多轨画布逐镜检查。"}
        </p>
      )}
      <ol className="mt-1 max-h-36 divide-y overflow-y-auto overscroll-contain tabular-nums">
        {issues.map((issue, i) => {
          const label = "第 " + issue.index + (issue.kind === "burned" ? " 镜" : " 条字幕");
          return (
            <li
              key={issue.clipId + "-" + i}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5"
            >
              {onLocate ? (
                <Button
                  variant="outline"
                  size="xs"
                  aria-label={"定位" + label}
                  onClick={() => {
                    if (panel.current) panel.current.open = false;
                    onLocate(issue);
                  }}
                >
                  <LocateFixed />
                  {label}
                </Button>
              ) : (
                <span>{label}</span>
              )}
              <span className="text-muted-foreground">
                {timecode(issue.startMs)} – {timecode(issue.endMs)}
              </span>
              <span>{describe(issue)}</span>
              {issue.kind === "burned" && (
                <span className="text-status-warning">
                  相差 {Math.abs(issue.offsetMs ?? 0) / 1000} 秒
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
