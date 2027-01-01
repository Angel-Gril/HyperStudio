import { ChevronDown, Download, Film, Loader2 } from "lucide-react";
import type { EditorTimeline } from "@/components/timeline-editor/types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { cutSummary } from "@/utils/canvas/cut-timeline";

/** 额外的导出方式只对这次提交生效，不改工程或下一次导出。 */
export function CutExportActions({
  timeline,
  busy,
  comparing,
  onExport,
}: {
  /** 当前画布中已应用的时间线。 */
  timeline: EditorTimeline;
  /** 导出和回填期间不重复提交。 */
  busy: boolean;
  /** 试剪未应用时禁止导出原稿。 */
  comparing: boolean;
  /** 仅从次级菜单触发重帧检测。 */
  onExport: (reduceRepeats: boolean) => void;
}) {
  const disabled = !cutSummary(timeline).count || busy || comparing;
  const hasVideo = timeline.tracks.some(
    (t) => t.kind === "main" && t.clips.some((c) => c.type === "video"),
  );
  return (
    <div className="flex shrink-0 items-center">
      <Button
        size="sm"
        disabled={disabled}
        title={comparing ? "先应用提案或保留原剪" : undefined}
        className={hasVideo ? "rounded-r-none" : undefined}
        onClick={() => onExport(false)}
      >
        {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Download />}
        {busy ? "正在导出…" : "导出到画布"}
      </Button>
      {hasVideo && (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            aria-label="其他导出方式"
            title="其他导出方式"
            render={
              <Button
                size="icon-sm"
                className="border-primary-foreground/25 rounded-l-none border-l"
              />
            }
          >
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="bg-chrome ring-chrome-border w-64 max-w-[calc(100vw-2rem)] rounded-2xl shadow-lg ring-1 backdrop-blur-xl backdrop-saturate-150 data-open:duration-(--motion-base) data-closed:duration-(--motion-exit) motion-reduce:animate-none"
          >
            <DropdownMenuItem
              disabled={disabled}
              className="focus:bg-chrome-hover items-start rounded-xl p-3"
              onClick={() => {
                if (!disabled) onExport(true);
              }}
            >
              <Film className="mt-0.5" />
              <span className="grid gap-1">
                <span className="font-medium">减少规律重帧并导出</span>
                <span className="text-muted-foreground text-xs leading-relaxed">
                  逐镜检测，匹配时使用可变帧率。保留声音和字幕时码，导出耗时更长。
                </span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
