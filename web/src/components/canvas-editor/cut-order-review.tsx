import { useMemo, useState } from "react";
import { ArrowRightLeft } from "lucide-react";
import { InspectorSection, mainTrack } from "@/components/timeline-editor";
import { clipEnd } from "@/components/timeline-editor/model";
import { timecode } from "@/components/timeline-editor/preview/timecode";
import { inspectCutOrder, proposeCutOrder } from "@/utils/canvas/cut-order";
import { readPictureDecision } from "@/utils/canvas/cut-picture";
import { cutClipHost } from "@/utils/canvas/cut-timeline";
import { CutReview, useCutReview, type ReviewProps } from "./cut-review";

/** 同一段原声下回看换序前后的动作，区间两侧各带一秒供判断接点。 */
export function CutOrderReview(props: ReviewProps) {
  const { timeline, reference, selectedId, player, host } = props;
  const main = mainTrack(timeline);
  const review = useCutReview(props);
  const { reason, condition } = review;
  const groups = useMemo(
    () =>
      inspectCutOrder(timeline).filter((group) => {
        const id = cutClipHost(main.clips[group.index])?.assetId;
        return id && !reference.referenceIds.has(id);
      }),
    [timeline, main, reference.referenceIds],
  );
  const [selected, setSelected] = useState(
    () => groups.find((g) => g.order.some((i) => main.clips[i].id === selectedId))?.index,
  );
  const group = groups.find((g) => g.index === selected) ?? groups[0];
  const candidate = useMemo(
    () => (group ? proposeCutOrder(timeline, group, reason, condition) : null),
    [timeline, group, reason, condition],
  );
  const anchor = Math.max(0, (group?.startMs ?? 0) - 1000);
  const captions = group
    ? timeline.tracks
        .filter((t) => t.kind === "text" && !t.hidden)
        .flatMap((t) => t.clips)
        .filter(
          (c) =>
            c.text?.style === "subtitle" && c.startMs < group.endMs && clipEnd(c) > group.startMs,
        )
        .sort((a, b) => a.startMs - b.startMs)
    : [];
  const original = group ? group.order.map((_, offset) => group.index + offset) : [];
  return (
    <CutReview
      props={props}
      review={review}
      candidate={candidate}
      anchor={anchor}
      until={group && group.endMs + 1000}
    >
      {group ? (
        <>
          <label className="grid min-w-0 gap-1">
            衔接区间 · {groups.length} 组
            <select
              aria-label="衔接区间"
              className="bg-background border-input h-8 min-w-0 rounded-lg border px-2"
              value={group.index}
              onChange={(e) => {
                review.stop();
                props.onPreview(null);
                review.clearNotes();
                const index = Number(e.target.value);
                setSelected(index);
                player.seek(Math.max(0, main.clips[index].startMs - 1000));
              }}
            >
              {groups.map((g) => (
                <option key={g.index} value={g.index}>
                  {timecode(g.startMs)} – {timecode(g.endMs)} · 第 {g.index + 1}–
                  {g.index + g.order.length} 镜
                </option>
              ))}
            </select>
          </label>
          <InspectorSection title="按源片次序试排" icon={<ArrowRightLeft />}>
            <p className="break-words">A 原剪　{original.map((i) => i + 1).join(" → ")}</p>
            <p className="break-words">B 试剪　{group.order.map((i) => i + 1).join(" → ")}</p>
            <p className="text-muted-foreground leading-relaxed">
              两版使用相同的声音和字幕。听到主体被点名时，看看画面是否接得上。
            </p>
          </InspectorSection>
          {captions.length > 0 && (
            <div className="grid gap-1">
              <h4 className="font-medium">这段字幕</h4>
              {captions.map((c) => (
                <p key={c.id} className="break-words">
                  <span className="text-muted-foreground">{timecode(c.startMs)} </span>
                  {c.text?.text}
                </p>
              ))}
            </div>
          )}
          <details className="text-muted-foreground break-words">
            <summary className="cursor-pointer">原剪素材与选镜理由</summary>
            {original.map((i) => {
              const clip = main.clips[i];
              const decision = readPictureDecision(clip);
              return (
                <div key={clip.id} className="mt-2 grid gap-1">
                  <p className="text-foreground">
                    第 {i + 1} 镜 · {host.resolve(clip).label}
                  </p>
                  <p>
                    源片 {timecode(clip.inMs)} → {timecode(clip.outMs)}
                  </p>
                  {decision?.reason && <p>{decision.reason}</p>}
                </div>
              );
            })}
          </details>
        </>
      ) : (
        <p className="text-muted-foreground leading-relaxed">
          {main.locked
            ? "主轨已锁定，解锁后可以对照镜头衔接。"
            : "未找到能按源片顺序连续接回的镜头。试排只检查同一固定视频里的静音片段，跳过淡变、可见叠加和已绑定的烧录字幕。"}
        </p>
      )}
    </CutReview>
  );
}
