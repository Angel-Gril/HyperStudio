import { useEffect, useMemo, useState } from "react";
import { AudioLines } from "lucide-react";
import { InspectorSection, clipEnd, mainTrack } from "@/components/timeline-editor";
import { timecode } from "@/components/timeline-editor/preview/timecode";
import { Button } from "@/components/ui/button";
import { openInput } from "@/utils/canvas/trim-engine";
import { detachSound } from "@/utils/canvas/cut-picture";
import { CutReview, useCutReview, type ReviewProps } from "./cut-review";

/** 直接读取原片音轨信息，无需先上传一份转码音频。 */
function useSoundProbe(url: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    url: string;
    state: "audio" | "silent" | "failed";
  } | null>(null);
  useEffect(() => {
    if (!url) return;
    let active = true;
    let dispose: (() => void) | undefined;
    async function probe(src: string) {
      try {
        const input = await openInput(src);
        if (!active) {
          input.dispose();
          return;
        }
        dispose = () => input.dispose();
        const audio = await input.getPrimaryAudioTrack();
        if (active) setResult({ url: src, state: audio ? "audio" : "silent" });
      } catch {
        if (active) setResult({ url: src, state: "failed" });
      } finally {
        dispose?.();
        dispose = undefined;
      }
    }
    void probe(url);
    return () => {
      active = false;
      dispose?.();
      dispose = undefined;
    };
  }, [url, attempt]);
  return {
    state: result?.url === url ? result.state : "loading",
    retry: () => {
      setResult(null);
      setAttempt((n) => n + 1);
    },
  };
}

/** 听原片，再听同一段被拆到配音轨后的版本。 */
export function CutSoundReview(props: ReviewProps) {
  const { timeline, player, host, selectedId } = props;
  const review = useCutReview(props);
  const choices = mainTrack(timeline).clips.filter((c) => c.type === "video");
  const [selected, setSelected] = useState(() => {
    const time = player.time();
    return (
      (
        choices.find((c) => c.id === selectedId) ??
        choices.find((c) => c.startMs <= time && clipEnd(c) > time) ??
        choices[0]
      )?.id ?? ""
    );
  });
  const current = choices.find((c) => c.id === selected);
  const result = useMemo(() => detachSound(timeline, selected), [timeline, selected]);
  const url = current && !("error" in result) ? host.resolve(current).url : null;
  const { state, retry } = useSoundProbe(url);
  const candidate = state === "audio" && "timeline" in result ? result.timeline : null;
  return (
    <CutReview
      props={props}
      review={review}
      candidate={candidate}
      anchor={current?.startMs ?? 0}
      until={current && clipEnd(current)}
    >
      <InspectorSection icon={<AudioLines />} title="原片声音">
        {!current ? (
          <span>先把带声音的视频放入主轨</span>
        ) : (
          <>
            <select
              aria-label="原片片段"
              className="bg-background border-input h-8 w-full rounded-lg border px-2"
              value={selected}
              onChange={(e) => {
                review.reset();
                setSelected(e.target.value);
              }}
            >
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {timecode(c.startMs)} · {host.resolve(c).label}
                </option>
              ))}
            </select>
            <p>
              源区间 {timecode(current.inMs)} → {timecode(current.outMs)}
            </p>
            {"error" in result ? (
              <span role="status" className="text-status-warning">
                {result.error}
              </span>
            ) : !url ? (
              <p>原片已失效</p>
            ) : state === "loading" ? (
              <p role="status">正在读取原片音轨…</p>
            ) : state === "silent" ? (
              <p role="status">视频中没有音轨</p>
            ) : state === "failed" ? (
              <Button size="xs" variant="outline" onClick={retry}>
                音轨读取失败，重试
              </Button>
            ) : (
              <p className="text-muted-foreground">
                原声移至配音轨，画面静音。原有解说、环境声和配乐仍混在一起，换画时可整段保留。
              </p>
            )}
          </>
        )}
      </InspectorSection>
    </CutReview>
  );
}