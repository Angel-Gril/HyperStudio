import type { PictureCue } from "./cut-picture";

/** 样本仅记录当时的参考名称、可选的站内视频版本和时码，独立于制作素材。 */
export type CutExample = {
  label: string;
  assetId?: string;
} & (
  | ({ kind: "picture" } & PictureCue)
  | { kind: "ending"; voiceEndMs: number; endMs: number; beatMs: number | null }
);

/** 工作室方法论里的可计算剪辑经验。旧条目继续使用已有的正文。 */
export interface CutMethod {
  version: 1;
  condition: string;
  action: string;
  avoid: string;
  examples: CutExample[];
}

function validExample(value: unknown): value is CutExample {
  if (!value || typeof value !== "object") return false;
  const item = value as CutExample;
  if (typeof item.label !== "string" || !item.label.trim() || !Number.isSafeInteger(item.endMs))
    return false;
  if (
    item.assetId !== undefined &&
    (typeof item.assetId !== "string" || !/^[1-9][0-9]*$/.test(item.assetId))
  )
    return false;
  if (item.kind === "ending")
    return (
      Number.isSafeInteger(item.voiceEndMs) &&
      item.voiceEndMs >= 0 &&
      item.voiceEndMs < item.endMs &&
      (item.beatMs === null || (Number.isSafeInteger(item.beatMs) && item.beatMs > 0))
    );
  return (
    item.kind === "picture" &&
    Number.isSafeInteger(item.startMs) &&
    Number.isSafeInteger(item.cutMs) &&
    item.startMs >= 0 &&
    item.startMs < item.cutMs &&
    item.cutMs < item.endMs
  );
}

/** 只有可解释、可复算且问题相同的证据才进入画布的换算控件。 */
export function readMethod(value: unknown): CutMethod | null {
  if (!value || typeof value !== "object") return null;
  const method = value as CutMethod;
  const samples = method.examples;
  if (
    method.version !== 1 ||
    typeof method.condition !== "string" ||
    !method.condition.trim() ||
    typeof method.action !== "string" ||
    !method.action.trim() ||
    typeof method.avoid !== "string"
  )
    return null;
  if (
    !Array.isArray(samples) ||
    !samples.length ||
    !samples.every((item) => validExample(item) && item.kind === samples[0].kind)
  )
    return null;
  return method;
}

/** 同一组观察只增补不同的实例，不平均出固定的参考秒数。 */
export function addExample(method: CutMethod, example: CutExample): CutMethod | null {
  if (!validExample(example) || example.kind !== method.examples[0]?.kind) return null;
  const duplicate = method.examples.some((item) => {
    if (
      (item.assetId ?? item.label) !== (example.assetId ?? example.label) ||
      item.endMs !== example.endMs
    )
      return false;
    if (item.kind === "ending")
      return example.kind === "ending" && item.voiceEndMs === example.voiceEndMs;
    return (
      example.kind === "picture" && item.startMs === example.startMs && item.cutMs === example.cutMs
    );
  });
  return duplicate ? null : { ...method, examples: [...method.examples, example] };
}

/** 小镜和工作室读取判断本身，素材名称与实测时码只保留在结构化记录里。 */
export function methodBody(method: CutMethod) {
  return [
    "适用条件　" + method.condition,
    "剪辑建议　" + method.action,
    method.avoid ? "例外　" + method.avoid : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 采用时保留当时的方法版本和正文，后续更新库不会改写这条时间线。 */
export function methodSnapshot(item: { title: string; revision: number; data: { body: string } }) {
  return item.title + " · v" + item.revision + " · " + item.data.body.trim().slice(0, 1000);
}