import { useMemo, useState } from "react";
import { AudioLines, Clapperboard, LocateFixed } from "lucide-react";
import {
  InspectorSection,
  clipEnd,
  mainTrack,
  type EditorClip,
} from "@/components/timeline-editor";
import { timecode } from "@/components/timeline-editor/preview/timecode";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  readPictureDecision,
  replacePicture,
  voiceClips,
  voiceWindows,
} from "@/utils/canvas/cut-picture";
import { cutClipHost, isSourceMix } from "@/utils/canvas/cut-timeline";
import { burnedCaptionRange } from "@/utils/canvas/cut-caption-sync";
import { CutReview, useCutReview, type ReviewProps } from "./cut-review";
import { CutShotSearch } from "./cut-shot-search";
import { CutSourceFields, useCutSource } from "./cut-source";
import { seconds } from "./cut-reference";
import { PictureReference, usePictureReference } from "./cut-picture-reference";

/** 点击时间线中的配音进入时，优先选该句；从主轨进入时找同一时段的配音。 */
function defaultLine({ timeline, selectedId, player }: ReviewProps) {
  const lines = voiceClips(timeline);
  const shot = mainTrack(timeline).clips.find((c) => c.id === selectedId);
  const at = player.time();
  return (
    (
      lines.find((c) => c.id === selectedId) ??
      lines.find(
        (c) => shot && c.startMs <= at && at < clipEnd(c) && burnedCaptionRange(shot, c),
      ) ??
      lines.find((c) => (shot ? intersects(c, shot) : c.startMs <= at && at < clipEnd(c))) ??
      lines[0]
    )?.id ?? ""
  );
}

const intersects = (a: EditorClip, b: EditorClip) =>
  a.startMs < clipEnd(b) && b.startMs < clipEnd(a);
const millis = (s: string) => (s.trim() ? Math.round(Number(s) * 1000) : NaN);

/** 主轨只替换一段，原剪和试剪从同一位置开始试听，交给编辑器的都是普通可编辑片段。 */
export function CutPictureReview(props: ReviewProps) {
  const { timeline, player, media, host } = props;
  const review = useCutReview(props);
  const { reason, condition, reset } = review;
  const lines = useMemo(() => voiceClips(timeline), [timeline]);
  const [lineId, setLineId] = useState(() => defaultLine(props));
  const [captionId, setCaptionId] = useState("");
  const [shotId, setShotId] = useState(() => props.selectedId ?? "");
  const { rawLine, captions, focus, line, shots, target } = useMemo(() => {
    const rawLine = lines.find((c) => c.id === lineId);
    const captions = rawLine ? voiceWindows(timeline, rawLine) : [];
    const focus = captions.find((item) => item.caption.id === captionId);
    const line = focus?.line ?? rawLine;
    const shots = mainTrack(timeline).clips.filter((c) => line && intersects(c, line));
    const target = shots.find((c) => c.id === shotId) ?? shots[0];
    return { rawLine, captions, focus, line, shots, target };
  }, [timeline, lines, lineId, captionId, shotId]);
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const startMs =
    start === null ? Math.max(target?.startMs ?? 0, focus?.line.startMs ?? 0) : millis(start);
  const endMs =
    end === null
      ? Math.min(target ? clipEnd(target) : 0, focus ? clipEnd(focus.line) : Infinity)
      : millis(end);
  const reference = usePictureReference(props);
  const selection = useCutSource(
    timeline,
    media,
    host,
    reset,
    props.reference.referenceIds,
    target,
  );
  const { source, inMs } = selection;
  const description = reference.description;
  const targetId = target?.id ?? "";
  const proposal = useMemo(() => {
    if (!lineId || !source || !targetId) return null;
    return replacePicture(timeline, {
      lineId,
      captionId,
      clipId: targetId,
      source,
      inMs,
      startMs,
      endMs,
      reason,
      condition,
      reference: description,
    });
  }, [
    timeline,
    lineId,
    captionId,
    source,
    targetId,
    inMs,
    startMs,
    endMs,
    reason,
    condition,
    description,
  ]);
  const candidate = proposal && "timeline" in proposal ? proposal.timeline : null;
  const rangeValid =
    target && startMs >= target.startMs && endMs <= clipEnd(target) && startMs < endMs;
  const alignment = rangeValid && line && burnedCaptionRange(target, line, startMs, endMs);
  const picture = target && cutClipHost(target);
  const pictureId = picture?.assetId;
  const anchor = Math.max(
    0,
    (rangeValid ? startMs : (target?.startMs ?? line?.startMs ?? 0)) - 1200,
  );
  const until = rangeValid ? endMs + 1200 : line && clipEnd(line) + 1200;
  const previous = target && readPictureDecision(target);
  function selectShot(id: string) {
    reset();
    setShotId(id);
    setStart(null);
    setEnd(null);
  }
  function position(label: string, value: string, update: (s: string) => void) {
    return (
      <label className="flex min-w-0 flex-1 flex-col gap-1">
        {label}（秒）
        <Input
          type="number"
          min={0}
          step={0.001}
          aria-label={label + "（秒）"}
          value={value}
          onChange={(e) => {
            reset();
            update(e.target.value);
          }}
        />
        <Button
          variant="ghost"
          size="xs"
          aria-label={"播放头设为" + label}
          onClick={() => {
            reset();
            player.pause();
            update(String(Math.round(player.time()) / 1000));
          }}
        >
          <LocateFixed />
          播放头
        </Button>
      </label>
    );
  }
  return (
    <CutReview props={props} review={review} candidate={candidate} anchor={anchor} until={until}>
      <InspectorSection title="按原声选画面" icon={<AudioLines />}>
        {!line ? (
          <>
            <p className="text-muted-foreground">
              需要一段可听的配音，可先将主轨视频的原声独立上轨。
            </p>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                review.stop();
                props.onMode("sound");
              }}
            >
              选择原片声音
            </Button>
          </>
        ) : (
          <>
            <select
              aria-label="配音片段"
              className="bg-background border-input h-8 w-full rounded-lg border px-2"
              value={line.id}
              onChange={(e) => {
                selectShot("");
                setCaptionId("");
                setLineId(e.target.value);
              }}
            >
              {lines.map((c) => (
                <option key={c.id} value={c.id}>
                  {timecode(c.startMs)} · {host.resolve(c).label}
                </option>
              ))}
            </select>
            {captions.length > 0 && (
              <select
                aria-label="字幕定位"
                className="bg-background border-input h-8 w-full min-w-0 rounded-lg border px-2"
                value={captionId}
                onChange={(e) => {
                  selectShot("");
                  setCaptionId(e.target.value);
                  const single = captions.find((item) => item.caption.id === e.target.value);
                  player.pause();
                  player.seek(single?.line.startMs ?? rawLine?.startMs ?? 0);
                }}
              >
                <option value="">整段原声 · 按字幕定位一句</option>
                {captions.map(({ caption, line: segment }) => (
                  <option key={caption.id} value={caption.id}>
                    {timecode(segment.startMs)} · {caption.text?.text || "字幕"}
                  </option>
                ))}
              </select>
            )}
            <p>
              {focus ? "字幕区间" : "配音"} {timecode(line.startMs)} → {timecode(clipEnd(line))} ·{" "}
              {shots.length} 镜
            </p>
            {focus && (
              <p className="text-muted-foreground break-words">{focus.caption.text?.text}</p>
            )}
            <p className="text-muted-foreground">
              原声源区间 {seconds(line.inMs)} → {seconds(line.outMs)}
            </p>
            {target ? (
              <select
                aria-label="原剪镜头"
                className="bg-background border-input h-8 w-full rounded-lg border px-2"
                value={target.id}
                onChange={(e) => selectShot(e.target.value)}
              >
                {shots.map((c) => (
                  <option key={c.id} value={c.id}>
                    {timecode(c.startMs)} · {host.resolve(c).label}
                  </option>
                ))}
              </select>
            ) : (
              <span>这句配音所在的区间没有主轨画面</span>
            )}
            {target && (
              <p className="text-muted-foreground">
                原镜 {seconds(target.startMs)} → {seconds(clipEnd(target))} · 源入点{" "}
                {seconds(target.inMs)}
              </p>
            )}
          </>
        )}
        {previous && (
          <details className="text-muted-foreground break-words">
            <summary className="cursor-pointer">
              上次取舍 · {previous.reason || "保留原声换画"}
            </summary>
            <p>
              {seconds(previous.startMs)} → {seconds(previous.endMs)}　{previous.condition}
            </p>
            <p>{previous.reference}</p>
          </details>
        )}
      </InspectorSection>
      {line && target && (
        <>
          <PictureReference
            line={line}
            needsCaption={!focus && (captions.length > 1 || isSourceMix(line))}
            hasCaptions={captions.length > 0}
            reference={reference}
            review={review}
            onPlay={player.pause}
            onChoose={(ms, edge) => {
              const at = edge === "end" ? ms - 1 : ms;
              const shot = shots.find((c) => at >= c.startMs && at < clipEnd(c));
              if (shot && shot.id !== target.id) selectShot(shot.id);
              reset();
              if (edge === "end") {
                if (startMs >= ms) setStart(null);
                setEnd(String(ms / 1000));
              } else {
                if (endMs <= ms) setEnd(null);
                setStart(String(ms / 1000));
              }
            }}
          />
          <InspectorSection title="等长换画" icon={<Clapperboard />}>
            <div className="flex gap-2">
              {position("画面起点", start ?? String(startMs / 1000), setStart)}
              {position("画面终点", end ?? String(endMs / 1000), setEnd)}
            </div>
            {rangeValid ? (
              <p>所需画面 {seconds(endMs - startMs)} · 原声与字幕沿用原时码</p>
            ) : (
              <p role="alert" className="text-status-warning">
                请在原镜内选择换画区间
              </p>
            )}
            {alignment &&
              pictureId &&
              selection.choices.has(pictureId) &&
              alignment.voiceMs + alignment.endMs - alignment.startMs <=
                (picture?.durationMs ?? 0) && (
                <div className="grid gap-1">
                  <p className="text-status-warning">
                    烧录字幕与原声相差 {seconds(Math.abs(alignment.offsetMs))}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setStart(String(alignment.startMs / 1000));
                      setEnd(String(alignment.endMs / 1000));
                      void selection.choose(pictureId, alignment.voiceMs);
                    }}
                  >
                    按原声时码选画面
                  </Button>
                  <p className="text-muted-foreground">
                    试换为原声同期画面，也可以在下方另选无字幕素材。
                  </p>
                </div>
              )}
            <CutShotSearch selection={selection} media={media} duration={endMs - startMs} />
            <CutSourceFields value={selection} />
            {proposal && "error" in proposal && (
              <span role="alert" className="text-status-warning">
                {proposal.error}
              </span>
            )}
            {candidate && source && (
              <p className="text-muted-foreground break-words">
                {cutClipHost(source)?.label} · 源区间 {seconds(inMs)} →{" "}
                {seconds(inMs + endMs - startMs)}
              </p>
            )}
          </InspectorSection>
        </>
      )}
    </CutReview>
  );
}
