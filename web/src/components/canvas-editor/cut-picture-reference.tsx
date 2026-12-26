import { useMemo, useState } from "react";
import { BookOpen } from "lucide-react";
import { InspectorSection, type EditorClip } from "@/components/timeline-editor";
import { timecode } from "@/components/timeline-editor/preview/timecode";
import { Button } from "@/components/ui/button";
import { mapCue, pictureCues, type PictureCue } from "@/utils/canvas/cut-picture";
import { cutClipHost } from "@/utils/canvas/cut-timeline";
import { ReferenceSelect, ReferenceVideo, seconds } from "./cut-reference-media";
import type { ReviewProps, useCutReview } from "./cut-review";
import { MethodEvidence, SaveMethod } from "./cut-methods";

/** 真实画面切点只在选中的解说区间内有意义，参考素材变化后标记失效。 */
export function usePictureReference({ reference }: ReviewProps) {
  const { video, cut, inspection } = reference;
  const [point, setPoint] = useState("");
  const [record, saveMarks] = useState<{ key: string; values: Partial<PictureCue> } | null>(null);
  const marks = record?.key === inspection.key ? record.values : {};
  const setMarks = (values: Partial<PictureCue>) => saveMarks({ key: inspection.key, values });
  const observations = useMemo(() => {
    if (!cut) return [];
    return pictureCues(cut.timeline)
      .filter((item) => item.canMap)
      .map(({ line, shot, cue, decision }) => {
        const voice = cutClipHost(line)?.label ?? "配音";
        const label = cutClipHost(shot)?.label ?? "画面";
        return {
          id: JSON.stringify([line.id, shot.id]),
          label: timecode(cue.cutMs) + " · " + voice + " → " + label,
          decision,
          cue,
        };
      });
  }, [cut]);
  const entry = observations.find((o) => o.id === point) ?? observations[0];
  const { startMs, endMs, cutMs } = marks;
  const valid =
    video &&
    startMs !== undefined &&
    endMs !== undefined &&
    cutMs !== undefined &&
    startMs < cutMs &&
    cutMs < endMs;
  const { methods } = reference;
  const stored = methods.example?.kind === "picture" ? methods.example : null;
  const cue = stored ?? (valid ? { startMs, cutMs, endMs } : entry?.cue);
  const label = stored?.label || cut?.label || video?.label || "参考视频";
  const observation = cue
    ? label +
      " · 句段 " +
      seconds(cue.startMs) +
      " → " +
      seconds(cue.endMs) +
      " · 切点 " +
      seconds(cue.cutMs)
    : "";
  const description = [methods.snapshot, observation].filter(Boolean).join(" · ");
  return {
    reference,
    entry,
    setPoint,
    observations,
    cue,
    description,
    observation,
    marks,
    setMarks,
    label,
  };
}
const points = [
  { key: "startMs", name: "句首" },
  { key: "cutMs", name: "切点" },
  { key: "endMs", name: "句尾" },
] as const;

/** 参考位置可用作补镜的入点或出点，也可以继续手动调整。 */
export function PictureReference({
  reference,
  review,
  line,
  needsCaption,
  hasCaptions,
  onPlay,
  onChoose,
}: {
  reference: ReturnType<typeof usePictureReference>;
  review: ReturnType<typeof useCutReview>;
  line: EditorClip;
  /** 混音或连续多句尚未定位到可换算的本片句段。 */
  needsCaption: boolean;
  /** 有字幕时可从上方选择一句，否则仍可直接手动配画。 */
  hasCaptions: boolean;
  onPlay: () => void;
  onChoose: (ms: number, edge: "start" | "end") => void;
}) {
  const {
    reference: value,
    entry,
    setPoint,
    observations,
    cue,
    observation,
    marks,
    setMarks,
  } = reference;
  const { cut, video, inspection, methods } = value;
  const { reset, referencePlayer } = review;
  const mapped = cue && !needsCaption ? mapCue(cue, line) : undefined;
  const clear = () => {
    reset();
    setPoint("");
    setMarks({});
  };
  return (
    <InspectorSection title="学习换镜时机" icon={<BookOpen />}>
      <ReferenceSelect label="参考剪辑" value={value} onChange={clear} />
      <MethodEvidence
        value={methods}
        mode="picture"
        player={referencePlayer}
        onPlay={onPlay}
        reset={reset}
      />
      {cut &&
        (observations.length ? (
          <select
            aria-label="参考句内切点"
            className="bg-background border-input h-8 w-full rounded-lg border px-2"
            value={entry?.id}
            onChange={(e) => {
              reset();
              setPoint(e.target.value);
            }}
          >
            {observations.map((o) => (
              <option value={o.id} key={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-muted-foreground">参考剪辑没有可对照的句内切点</span>
        ))}
      {video && (
        <ReferenceVideo
          key={inspection.key}
          value={value}
          player={referencePlayer}
          onPlay={onPlay}
          onError={clear}
          marks={marks}
          onCut={(cutMs) => {
            reset();
            setMarks({ ...marks, cutMs });
          }}
        >
          <div className="grid grid-cols-3 gap-1">
            {points.map(({ key, name }) => (
              <Button
                key={key}
                size="xs"
                variant="outline"
                aria-label={"标记参考" + name}
                onClick={() => {
                  const el = referencePlayer.current;
                  if (!el) return;
                  el.pause();
                  reset();
                  setMarks({ ...marks, [key]: Math.round(el.currentTime * 1000) });
                }}
              >
                {name}
                {marks[key] === undefined ? "" : " ✓"}
              </Button>
            ))}
          </div>
          {!cue && (
            <span className="text-muted-foreground">
              {marks.startMs !== undefined &&
              marks.endMs !== undefined &&
              marks.startMs >= marks.endMs
                ? "句尾需晚于句首"
                : "听原声标记句首和句尾，再选句内切点或手动标记"}
            </span>
          )}
        </ReferenceVideo>
      )}
      {cue && needsCaption && (
        <p className="text-muted-foreground">
          {hasCaptions
            ? "先在「字幕定位」中选择一句，再按本句换算切点。也可手动选择换画区间。"
            : "混音还没有可定位的字幕。可先手动选择换画区间，添加字幕后再按句换算。"}
        </p>
      )}
      {cue && (
        <>
          <p className="break-words">{observation}</p>
          {!methods.entry && (
            <SaveMethod
              value={value}
              key={JSON.stringify([value.selected, cue])}
              example={{ ...cue, kind: "picture", label: reference.label, assetId: video?.assetId }}
            />
          )}
          {entry?.decision?.condition && <p>参考条件 · {entry.decision.condition}</p>}
          {entry?.decision?.reason && <p>参考取舍 · {entry.decision.reason}</p>}
          {mapped !== undefined && (
            <>
              <p className="text-muted-foreground">
                参考在句内{" "}
                {Math.round(((cue.cutMs - cue.startMs) * 100) / (cue.endMs - cue.startMs))}%
                换镜。本片从 {seconds(line.startMs)} 起，按所选配音长度换算。
              </p>
              <p>参考切点 {seconds(mapped)}</p>
              <div className="grid grid-cols-2 gap-1">
                <Button
                  size="xs"
                  variant="secondary"
                  aria-label={"参考切点 " + seconds(mapped)}
                  onClick={() => onChoose(mapped, "start")}
                >
                  作为起点
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  aria-label={"参考切点 " + seconds(mapped) + "作为终点"}
                  onClick={() => onChoose(mapped, "end")}
                >
                  作为终点
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </InspectorSection>
  );
}
