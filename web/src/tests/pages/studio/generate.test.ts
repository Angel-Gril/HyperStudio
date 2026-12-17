import { describe, expect, test } from "bun:test";
import { defaultCapabilities } from "@/utils/admin/model-template";
import type { ModelInfo } from "@/api/model/type";
import { evaluateSend } from "@/utils/conversation/submission";
import { generationParams, shotRequest, defaultOp } from "@/pages/studio/generate-model";

const video = (): ModelInfo => ({
  kind: "video",
  key: "demo",
  label: "模型",
  capabilities: defaultCapabilities("video"),
  pricing: { billing: "per_second", per_second: 3 },
});
describe("单镜补生成", () => {
  test("套用画幅、按秒向上取整、复用报价与对话生成参数", () => {
    const model = video();
    const params = generationParams(model, "9:16", 5240);
    const send = evaluateSend({
      model,
      text: " 雨天 ",
      params,
      refs: [],
      available: 20,
      sending: false,
    });
    expect(send.canSend).toBeTrue();
    expect(send.creditsTotal).toBe(18);
    expect(send.input).toMatchObject({
      op: "t2v",
      aspect_ratio: "9:16",
      duration: 6,
      count: 1,
      prompt: "雨天",
    });
    expect(shotRequest(model, send)).toMatchObject({
      kind: "video",
      modelId: "demo",
      prompt: "雨天",
      count: 1,
      input: send.input,
    });
  });
  test("不足模型最短时长时取最短值，余额不足禁止下单", () => {
    const model = video();
    const params = generationParams(model, "1:1", 750);
    expect(params.duration).toBe(5);
    const send = evaluateSend({
      model,
      text: "日落",
      params,
      refs: [],
      available: 2,
      sending: false,
    });
    expect(send.canSend).toBeFalse();
    expect(shotRequest(model, send)).toBeNull();
  });
  test("支持参考图模型，由图片引用切换生成方式", () => {
    const model = video();
    expect(defaultOp(model, false)).toBe("t2v");
    expect(defaultOp(model, true)).toBe("i2v");
    model.capabilities.ops = ["omni"];
    expect(defaultOp(model, false)).toBeUndefined();
    expect(defaultOp(model, true)).toBe("omni");
    const params = generationParams(model, "16:9", 15000);
    expect(params.duration).toBe(10);
    const send = evaluateSend({
      model,
      text: "行驶",
      params: { ...params, op: "omni" },
      refs: [{ kind: "image", id: "ref", assetId: "27", name: "车", status: "done" }],
      available: null,
      sending: false,
    });
    expect(shotRequest(model, send)?.input.images).toEqual([27]);
  });
  test("不误触多次生成", () => {
    const model = video();
    const send = evaluateSend({
      model,
      text: "行驶",
      params: { ...generationParams(model, "16:9", 5000), count: 2 },
      refs: [],
      available: null,
      sending: false,
    });
    expect(send.count).toBe(2);
    expect(shotRequest(model, send)).toBeNull();
  });
});
