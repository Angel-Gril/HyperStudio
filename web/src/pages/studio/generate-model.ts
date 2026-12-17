import type { SubmitRecordRequest } from "@/api/conversation/type";
import type { ModelInfo } from "@/api/model/type";
import type { SendState } from "@/utils/conversation/submission";
import { segmentParams } from "@/utils/drama/video-models";
import { fanoutParam } from "@/utils/pricing/quote";

/** 输入参考图时只显示支持图生或全能参考的模型。 */
export function defaultOp(model: ModelInfo, withImage: boolean) {
  const { ops, refs } = model.capabilities;
  if (!withImage) return ops?.includes("t2v") ? "t2v" : undefined;
  if (!refs.image?.on || refs.image.max <= 0) return undefined;
  return ops?.find((op) => op === "i2v" || op === "omni");
}

/** 依据目标片长和画幅挑选站内参数，只提交一份镜头。 */
export function generationParams(model: ModelInfo, ratio: string, durationMs: number) {
  const caps = model.capabilities;
  const params = segmentParams(caps, {
    seconds: Math.ceil(durationMs / 1000),
    ratio,
    overrides: {},
  });
  const count = fanoutParam(caps);
  if (count) params[count] = 1;
  params.op = defaultOp(model, false);
  return params;
}

/** 用首页生成记录保存任务与提示词；防止模型默认值误触多份计费。 */
export function shotRequest(model: ModelInfo, send: SendState): SubmitRecordRequest | null {
  if (!send.canSend || send.count !== 1 || typeof send.input.prompt !== "string") return null;
  const prompt = send.input.prompt.trim();
  if (!prompt) return null;
  return {
    kind: "video",
    modelId: model.key,
    prompt,
    count: 1,
    input: send.input,
    title: "剪辑补镜 · " + Array.from(prompt).slice(0, 22).join(""),
  };
}
