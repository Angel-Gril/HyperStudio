import { useState, type RefObject } from "react";
import { BookMarked, BookmarkPlus } from "lucide-react";
import { getAsset } from "@/api/asset";
import { library, storeEntry } from "@/api/workshops";
import { playbookWork } from "@/api/workshops/convert";
import type { Entry } from "@/api/workshops/type";
import { timelineEnd, type EditorTimeline } from "@/components/timeline-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cutRatio } from "@/utils/canvas/cut-timeline";
import {
  addExample,
  readMethod,
  methodBody,
  methodSnapshot,
  type CutExample,
  type CutMethod,
} from "@/utils/canvas/cut-method";
import type { useCutReference } from "./cut-reference-media";

/** 只在主动读取时载入私人剪法库，保存后立即更新本次会话中的版本。 */
export function useCutMethods(selected: string, timeline: EditorTimeline) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const [index, setIndex] = useState(0);
  const entry = entries.find((item) => "method-" + item.id === selected);
  const method = readMethod(entry?.data.cutMethod);
  const example = method?.examples[index] ?? method?.examples[0];
  const snapshot = entry ? methodSnapshot(entry) : "";
  async function load() {
    setStatus("loading");
    try {
      const all = await library();
      setEntries(
        all.filter(
          (item) =>
            (item.kind === "playbook" || item.data?.tags?.includes("方法论")) &&
            typeof item.data?.body === "string",
        ),
      );
      setStatus("ready");
    } catch {
      setStatus("failed");
    }
  }
  async function save(title: string, details: CutMethod, existing?: Entry) {
    const work =
      existing?.data ??
      playbookWork(
        title,
        methodBody(details),
        cutRatio(timeline),
        Math.ceil(timelineEnd(timeline) / 1000),
      );
    const result = await storeEntry("playbook", { ...work, cutMethod: details }, existing);
    setEntries((prev) => [result, ...prev.filter((item) => item.id !== result.id)]);
  }
  return { entries, entry, method, example, snapshot, index, setIndex, status, load, save };
}

type Methods = ReturnType<typeof useCutMethods>;

export function MethodLibrary({ value }: { value: Methods }) {
  const { entries, status, load } = value;
  return (
    <>
      <Button size="xs" variant="ghost" disabled={status === "loading"} onClick={() => void load()}>
        <BookMarked />
        {status === "loading" ? "读取中…" : status === "ready" ? "刷新剪法库" : "读取剪法库"}
      </Button>
      {status === "failed" && <span role="alert">剪法读取失败，请重试</span>}
      {status === "ready" && !entries.length && <span role="status">还没有保存过剪法</span>}
    </>
  );
}

/** 只有用户主动回看才按素材编号请求播放地址，换样本立即销毁旧播放器。 */
function ExamplePlayer({
  example,
  player,
  onPlay,
}: {
  example: CutExample;
  player: RefObject<HTMLVideoElement | null>;
  onPlay: () => void;
}) {
  const [source, setSource] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const assetId = example.assetId;
  if (!assetId) return null;
  async function replay() {
    if (!assetId) return;
    setState("loading");
    try {
      const asset = await getAsset(assetId);
      if (asset.kind !== "video" || !asset.url || asset.id !== assetId) throw Error();
      setSource(asset.url);
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  const start = example.kind === "picture" ? example.startMs : example.voiceEndMs;
  return source ? (
    <video
      className="bg-muted max-h-40 w-full rounded-lg"
      aria-label="剪法证据"
      ref={player}
      src={source}
      onPlay={onPlay}
      onLoadedMetadata={(e) => {
        e.currentTarget.currentTime = Math.max(0, start / 1000 - 1);
      }}
      onError={() => {
        setSource("");
        setState("failed");
      }}
      preload="metadata"
      controls
      playsInline
    />
  ) : (
    <Button
      variant="outline"
      size="xs"
      disabled={state === "loading"}
      onClick={() => void replay()}
    >
      {state === "failed" ? "证据视频不可用，重试" : state === "loading" ? "读取中…" : "回看证据"}
    </Button>
  );
}

/** 逐条展示证据和例外。旧版文字方法只显示正文。 */
export function MethodEvidence({
  value,
  mode,
  player,
  onPlay,
  reset,
}: {
  value: Methods;
  mode: CutExample["kind"];
  player: RefObject<HTMLVideoElement | null>;
  onPlay: () => void;
  reset: () => void;
}) {
  const { entry, method, example, index, setIndex } = value;
  if (!entry) return null;
  return (
    <div className="grid min-w-0 gap-1.5">
      <p className="whitespace-pre-line break-words">{entry.data.body}</p>
      {method && example && (
        <>
          {method.examples.length > 1 ? (
            <select
              aria-label="剪法证据"
              className="bg-background border-input h-8 w-full rounded-lg border px-2"
              value={index}
              onChange={(event) => {
                reset();
                setIndex(Number(event.target.value));
              }}
            >
              {method.examples.map((item, i) => (
                <option value={i} key={i}>
                  {item.label} · {(item.kind === "picture" ? item.cutMs : item.voiceEndMs) / 1000}{" "}
                  秒
                </option>
              ))}
            </select>
          ) : (
            <span className="text-muted-foreground break-words">依据 · {example.label}</span>
          )}
          {example.kind !== mode && (
            <span>
              切换到{example.kind === "picture" ? "「配音配画」" : "「片尾留白」"}可按本片换算
            </span>
          )}
          <ExamplePlayer
            key={entry.id + "-" + index + "-" + entry.revision}
            example={example}
            player={player}
            onPlay={onPlay}
          />
        </>
      )}
    </div>
  );
}

/** 经验单独入库。时间线的取舍仍由 A/B 采用流程保存。 */
export function SaveMethod({
  value,
  example,
}: {
  value: ReturnType<typeof useCutReference>;
  example: CutExample;
}) {
  const { entries, status, save } = value.methods;
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [condition, setCondition] = useState("");
  const [action, setAction] = useState("");
  const [avoid, setAvoid] = useState("");
  const [target, setTarget] = useState("");
  const [result, setResult] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const compatible = entries.filter(
    (item) =>
      item.kind === "playbook" &&
      readMethod(item.data.cutMethod)?.examples[0].kind === example.kind,
  );
  const previous = compatible.find((item) => item.id === target);
  const prior = readMethod(previous?.data.cutMethod);
  const details: CutMethod | null = prior
    ? addExample(prior, example)
    : readMethod({
        version: 1,
        condition: condition.trim(),
        action: action.trim(),
        avoid: avoid.trim(),
        examples: [example],
      });
  const saving = result === "saving";
  const name = (previous?.title ?? title).trim();
  async function submit() {
    if (saving || !details || !name) return;
    setResult("saving");
    try {
      await save(name, details, previous);
      setResult("saved");
      setOpen(false);
    } catch {
      setResult("failed");
    }
  }
  if (result === "saved") return <span role="status">已存入剪法库 · {name}</span>;
  return (
    <>
      <Button size="xs" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        <BookmarkPlus />
        {open ? "收起剪法" : "保存为剪法"}
      </Button>
      {open && (
        <fieldset disabled={saving} className="grid min-w-0 gap-1.5">
          {compatible.length > 0 && (
            <select
              aria-label="保存到剪法"
              className="bg-background border-input h-8 w-full rounded-lg border px-2"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">新增剪法</option>
              {compatible.map((item) => (
                <option key={item.id} value={item.id}>
                  补充证据 · {item.title}
                </option>
              ))}
            </select>
          )}
          {previous ? (
            <>
              <p className="whitespace-pre-line break-words">{previous.data.body}</p>
              {!details && <span>这段证据已经收录</span>}
            </>
          ) : (
            <>
              <Input
                aria-label="剪法名称"
                placeholder="剪法名称"
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <Input
                aria-label="何时适用"
                placeholder="何时适用"
                maxLength={240}
                value={condition}
                onChange={(e) => setCondition(e.target.value)}
              />
              <Input
                aria-label="建议做法"
                placeholder="建议做法"
                maxLength={240}
                value={action}
                onChange={(e) => setAction(e.target.value)}
              />
              <Input
                aria-label="何时放弃"
                placeholder="何时放弃（可选）"
                maxLength={240}
                value={avoid}
                onChange={(e) => setAvoid(e.target.value)}
              />
            </>
          )}
          <Button
            size="xs"
            disabled={!name || !details || saving || status === "loading"}
            onClick={() => void submit()}
          >
            {saving ? "保存中…" : previous ? "补充这条证据" : "存入剪法库"}
          </Button>
          {result === "failed" && <span role="alert">保存失败，请核对剪法库最新版本后重试</span>}
        </fieldset>
      )}
    </>
  );
}