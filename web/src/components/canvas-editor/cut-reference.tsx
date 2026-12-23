import { useState } from "react";
import { BookOpen, Flag } from "lucide-react";
import { InspectorSection, mainTrack } from "@/components/timeline-editor";
import { timecode } from "@/components/timeline-editor/preview/timecode";
import { Button } from "@/components/ui/button";
import { MethodEvidence, SaveMethod } from "./cut-methods";
import { endingEvidence, readEndingDecision, suggestGap } from "@/utils/canvas/cut-ending";
import {
  ReferenceSelect,
  ReferenceVideo,
  seconds,
  type useCutReference,
} from "./cut-reference-media";

export { seconds } from "./cut-reference-media";

/** 本片留白的依据来自所选剪辑，或人工核对的原片落句与候选切点。 */
export function useEndingReference(reference: ReturnType<typeof useCutReference>) {
  const { cut, video, inspection, methods } = reference;
  const sample = methods.example?.kind === "ending" ? methods.example : null;
  const [mark, setMark] = useState<{ endMs: number; voiceEndMs: number; key: string } | null>(null);
  const info = cut && endingEvidence(cut.timeline);
  const last = cut && mainTrack(cut.timeline).clips.at(-1);
  const previous = last && readEndingDecision(last);
  const evidence = sample ?? info ?? (video && mark?.key === inspection.key ? mark : null);
  const voiceEnd = evidence?.voiceEndMs ?? null;
  const measured = evidence && voiceEnd !== null ? evidence.endMs - voiceEnd : null;
  const beatMs = sample?.beatMs ?? info?.beatMs ?? inspection.beatMs;
  const label = sample?.label || cut?.label || video?.label || "画布视频";
  const observation =
    evidence && voiceEnd !== null && measured !== null
      ? label +
        " · " +
        timecode(voiceEnd) +
        " → " +
        timecode(evidence.endMs) +
        " · 句后 " +
        seconds(measured) +
        (beatMs ? " · 镜长中位数 " + seconds(beatMs) : "")
      : "";
  const description = [methods.snapshot, observation].filter(Boolean).join(" · ");
  return { reference, setMark, previous, evidence, voiceEnd, measured, description, beatMs, label };
}

export function CutReference({
  value,
  beatMs,
  gapMs,
  onReset,
  onSuggest,
  onPlay,
  videoRef,
}: {
  /** 参考范围和当前观察。 */
  value: ReturnType<typeof useEndingReference>;
  /** 本片常规镜头时长。 */
  beatMs: number | null;
  /** 本片句后间隙，负数表示画面先结束。 */
  gapMs: number | null;
  /** 重新选择证据时取消旧预览。 */
  onReset: () => void;
  /** 用户主动采纳时才回填时长。 */
  onSuggest: (ms: number) => void;
  /** 回看参考片时暂停主播放器。 */
  onPlay: () => void;
  /** 对照播放时暂停参考片。 */
  videoRef: React.RefObject<HTMLVideoElement | null>;
}) {
  const { reference, setMark, previous, evidence, voiceEnd, measured } = value;
  const { cut, video, inspection } = reference;
  const suggested = suggestGap({ beatMs: value.beatMs, gapMs: measured }, beatMs);
  const addition = (suggested ?? measured ?? 0) - (gapMs ?? 0);
  const clear = () => {
    onReset();
    setMark(null);
  };
  return (
    <InspectorSection icon={<BookOpen />} title="学习参考">
      <ReferenceSelect label="学习参考" value={reference} onChange={clear} />
      <MethodEvidence
        value={reference.methods}
        mode="ending"
        player={videoRef}
        onPlay={onPlay}
        reset={onReset}
      />
      {video && (
        <ReferenceVideo
          key={inspection.key}
          value={reference}
          player={videoRef}
          onPlay={onPlay}
          onError={clear}
        >
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              const el = videoRef.current;
              if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
              onReset();
              el.pause();
              setMark({
                endMs: Math.round(el.duration * 1000),
                voiceEndMs: Math.round(el.currentTime * 1000),
                key: inspection.key,
              });
            }}
          >
            <Flag />
            标记参考片落句
          </Button>
        </ReferenceVideo>
      )}
      {cut && !evidence && <span className="text-muted-foreground">参考剪辑没有主轨画面</span>}
      {cut && evidence && voiceEnd === null && (
        <span className="text-muted-foreground">参考剪辑缺少独立配音或落句标记</span>
      )}
      {evidence && voiceEnd !== null && measured !== null && (
        <div className="grid gap-1 tabular-nums">
          <span>
            {timecode(voiceEnd)} → {timecode(evidence.endMs)}　句后 {seconds(measured)}
          </span>
          {previous?.condition && (
            <span className="break-words">参考条件 · {previous.condition}</span>
          )}
          {!reference.methods.entry && measured > 0 && (
            <SaveMethod
              value={reference}
              key={JSON.stringify([reference.selected, evidence.endMs, voiceEnd, value.beatMs])}
              example={{
                kind: "ending",
                label: value.label,
                assetId: video?.assetId,
                endMs: evidence.endMs,
                voiceEndMs: voiceEnd,
                beatMs: value.beatMs,
              }}
            />
          )}
          {previous?.reason && (
            <span className="text-muted-foreground break-words">参考取舍 · {previous.reason}</span>
          )}
          {suggested !== null && value.beatMs && beatMs && (
            <span className="text-muted-foreground">
              镜长中位数 {seconds(value.beatMs)} → {seconds(beatMs)}，按比例留 {seconds(suggested)}
            </span>
          )}
          {measured <= 0 ? (
            <span>参考片没有句后留白，请自行判断收尾方式</span>
          ) : gapMs === null ? (
            <span>本片需先标记落句</span>
          ) : addition > 0 ? (
            <Button variant="secondary" size="xs" onClick={() => onSuggest(addition)}>
              {suggested === null ? "按实测值" : "按本片节奏"}增加 {seconds(addition)}
            </Button>
          ) : (
            <span>本片留白已达到参考值，可保留原剪</span>
          )}
        </div>
      )}
    </InspectorSection>
  );
}