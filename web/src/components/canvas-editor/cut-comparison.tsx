import { useMemo, useState } from "react";
import { Clapperboard } from "lucide-react";
import { InspectorSection, mainTrack, Segmented } from "@/components/timeline-editor";
import { StatStrip } from "@/components/timeline-editor/inspector-fields";
import { timecode } from "@/components/timeline-editor/preview/timecode";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cutClipHost } from "@/utils/canvas/cut-timeline";
import { lastLinkedCaption } from "@/utils/canvas/cut-caption-sync";
import {
  appendEnding,
  continueEndingAudio,
  endingEvidence,
  inspectEnding,
  proposeEnding,
  readEndingDecision,
} from "@/utils/canvas/cut-ending";
import { CutReference, seconds, useEndingReference } from "./cut-reference";
import { useCutReference } from "./cut-reference-media";
import {
  CutReview,
  useCutReview,
  type ReviewProps,
  type ReviewMode,
  type ComparisonProps,
} from "./cut-review";
import { CutPictureReview } from "./cut-picture-review";
import { CutOrderReview } from "./cut-order-review";
import { CutSoundReview } from "./cut-sound-review";
import { voiceClips } from "@/utils/canvas/cut-picture";
import { CutSourceFields, useCutSource } from "./cut-source";

/** 从已选配音或主轨片段进入对应问题，用户仍可随时换一种对照。 */
export function CutComparison(props: ComparisonProps) {
  const [mode, setMode] = useState<ReviewMode>(() => {
    const main = mainTrack(props.timeline);
    const selected = main.clips.find((c) => c.id === props.selectedId);
    if (selected?.type === "video" && !selected.muted && !main.muted && selected.volume > 0)
      return "sound";
    if (selected || voiceClips(props.timeline).some((c) => c.id === props.selectedId))
      return "picture";
    return "ending";
  });
  const change = (next: ReviewMode) => {
    props.onPreview(null);
    setMode(next);
  };
  const reference = useCutReference(props.nodeId, props.media, props.timeline);
  const context = { ...props, mode, onMode: change, reference };
  if (mode === "order") return <CutOrderReview {...context} />;
  if (mode === "picture") return <CutPictureReview {...context} />;
  if (mode === "sound") return <CutSoundReview {...context} />;
  return <EndingReview {...context} />;
}

/** 先量配音落点与原片余量，再让剪辑者决定延长或另接画面。 */
function EndingReview(props: ReviewProps) {
  const { timeline, host, player, media } = props;
  const last = mainTrack(timeline).clips.at(-1);
  const resolved = last && host.resolve(last);
  const sourceMs = resolved?.state === "ready" ? resolved.durationMs : 0;
  const info = useMemo(() => inspectEnding(timeline, sourceMs), [timeline, sourceMs]);
  const lastCaption = useMemo(() => lastLinkedCaption(timeline), [timeline]);
  const canExtend = info && info.roomMs > 0 && !cutClipHost(info.last)?.followNodeId;
  const [method, setMethod] = useState<"extend" | "append">(canExtend ? "extend" : "append");
  const [length, setLength] = useState("");
  const [manualEnd, setManualEnd] = useState<number | null>(null);
  const [carrySound, setCarrySound] = useState(true);
  const review = useCutReview(props);
  const { reason, condition, reset, referencePlayer } = review;
  const reference = useEndingReference(props.reference);
  const selection = useCutSource(timeline, media, host, reset, props.reference.referenceIds);
  const { source, inMs } = selection;
  const extraMs = Math.round(Number(length) * 1000);
  const voiceEndMs = manualEnd ?? info?.voiceEndMs ?? null;
  const mark = info?.manual ? (voiceEndMs ?? undefined) : undefined;
  const description = reference.description;
  const raw = useMemo(() => {
    const notes = { reference: description, condition, voiceEndMs: mark };
    return method === "extend"
      ? proposeEnding(timeline, sourceMs, extraMs, reason, notes)
      : source && appendEnding(timeline, source, inMs, extraMs, reason, notes);
  }, [timeline, sourceMs, method, extraMs, source, inMs, reason, description, condition, mark]);
  const withSound = useMemo(
    () => (raw && info ? continueEndingAudio(raw, info.endMs, extraMs) : null),
    [raw, info, extraMs],
  );
  const candidate = carrySound ? withSound : raw;
  const musicEndMs = candidate ? endingEvidence(candidate)?.musicEndMs : null;
  if (!info || !resolved)
    return (
      <section className="bg-chrome flex h-full flex-col items-center justify-center gap-3 rounded-2xl">
        <p className="text-muted-foreground text-sm">主轨还没有画面</p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            review.stop();
            props.onClose();
          }}
        >
          返回剪辑
        </Button>
      </section>
    );
  const previous = readEndingDecision(info.last);
  const gap = voiceEndMs === null ? null : info.endMs - voiceEndMs;
  const anchor = Math.max(
    0,
    Math.min(voiceEndMs ?? lastCaption?.startMs ?? info.endMs, info.endMs) -
      Math.min(info.beatMs ?? 3000, 5000),
  );
  const tracks = withSound?.tracks.filter(
    (t, i) => t.kind === "audio" && t.clips.at(-1) !== raw?.tracks[i].clips.at(-1),
  );
  const error = () => {
    if (!Number.isSafeInteger(extraMs) || extraMs <= 0) return "请填写增加的时长";
    if (gap !== null && gap + extraMs < 0)
      return "画面还差 " + seconds(-gap - extraMs) + " 才到配音结束";
    if (method === "extend") return "末镜余量不足，请缩短时长或接入另一镜";
    if (!source) return "请选择补镜素材";
    if (extraMs < 500) return "新增镜头至少 0.5 秒";
    const duration = cutClipHost(source)?.durationMs;
    if (duration && duration < inMs + extraMs)
      return "源入点后还差 " + seconds(inMs + extraMs - duration) + "，请调整入点或时长";
    return "请核对源入点、主轨片段数与片长";
  };
  return (
    <CutReview props={props} review={review} candidate={candidate} anchor={anchor}>
      <StatStrip
        items={[
          { label: "配音结束", value: voiceEndMs === null ? "待标记" : timecode(voiceEndMs) },
          { label: "原剪留白", value: gap === null ? "—" : seconds(gap) },
          { label: "提案留白", value: gap === null || !candidate ? "—" : seconds(gap + extraMs) },
        ]}
      />
      {info.manual && lastCaption && lastCaption.endMs <= info.endMs && (
        <p className="text-muted-foreground">
          末条绑定字幕在 {seconds(lastCaption.endMs)} 结束，之后还有{" "}
          {seconds(info.endMs - lastCaption.endMs)} 画面。回看原剪，听到旁白结束再标记落句。
        </p>
      )}
      {info.manual && (
        <Button
          variant="outline"
          size="xs"
          onClick={() => {
            reset();
            player.pause();
            setManualEnd(Math.min(info.endMs, Math.round(player.time())));
          }}
        >
          {voiceEndMs === null ? "以播放头标记本片落句" : "以播放头重设本片落句"}
        </Button>
      )}
      {previous && (
        <details className="text-muted-foreground break-words">
          <summary className="cursor-pointer">
            上次取舍 ·{" "}
            {previous.reason || (previous.method === "append" ? "接入另一镜" : "延长末镜")}
          </summary>
          <p>
            {timecode(previous.beforeMs)} → {timecode(previous.afterMs)}　{previous.condition}
          </p>
          <p>{previous.reference}</p>
        </details>
      )}
      <CutReference
        value={reference}
        gapMs={gap}
        beatMs={info.beatMs}
        videoRef={referencePlayer}
        onPlay={player.pause}
        onReset={reset}
        onSuggest={(ms) => {
          reset();
          setLength(String(ms / 1000));
        }}
      />
      <InspectorSection title="片尾画面" icon={<Clapperboard />}>
        <Segmented
          label="收尾方式"
          value={method}
          disabled={info.locked}
          options={[
            { value: "extend", label: "延长末镜" },
            { value: "append", label: "接入另一镜" },
          ]}
          onChange={(value) => {
            reset();
            setMethod(value);
          }}
        />
        {method === "extend" ? (
          <p className="text-muted-foreground break-words">
            {resolved.label} · 出点 {timecode(info.last.outMs)} ·{" "}
            {canExtend ? "可延长 " + seconds(info.roomMs) : "余量不足或版本未固定，请接入另一镜"}
          </p>
        ) : (
          <CutSourceFields value={selection} />
        )}
        <label className="grid gap-1">
          增加时长（秒）
          <Input
            aria-label="增加时长（秒）"
            type="number"
            min={0}
            step={0.001}
            value={length}
            placeholder="输入秒数"
            onChange={(e) => {
              reset();
              setLength(e.target.value);
            }}
          />
        </label>
        {info.locked ? (
          <span>主轨已锁定</span>
        ) : (
          length &&
          !candidate &&
          !selection.loading && (
            <span role="alert" className="text-status-warning">
              {error()}
            </span>
          )
        )}
        {raw && withSound !== raw && (
          <label className="flex items-start gap-2">
            <Checkbox
              aria-label="延续配乐与环境声"
              checked={carrySound}
              onCheckedChange={(checked) => {
                reset();
                setCarrySound(checked);
              }}
            />
            <span>
              延续配乐与环境声
              <span className="text-muted-foreground mt-1 block">
                {tracks?.map((t) => t.name).join("、")} · 沿用原淡出
              </span>
            </span>
          </label>
        )}
        {candidate &&
          musicEndMs !== null &&
          musicEndMs !== undefined &&
          musicEndMs < info.endMs + extraMs && (
            <span className="text-muted-foreground">
              配乐先结束 {seconds(info.endMs + extraMs - musicEndMs)}
            </span>
          )}
      </InspectorSection>
    </CutReview>
  );
}
