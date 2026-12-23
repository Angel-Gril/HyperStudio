import { expect, test } from "bun:test";
import { clip } from "@/tests/components/timeline-editor/fixtures";
import { mapCue } from "@/utils/canvas/cut-picture";
import { suggestGap } from "@/utils/canvas/cut-ending";
import {
  readMethod,
  methodBody,
  addExample,
  methodSnapshot,
  type CutExample,
  type CutMethod,
} from "@/utils/canvas/cut-method";

const first: CutExample = {
  kind: "picture",
  label: "雨林",
  assetId: "100",
  startMs: 59000,
  cutMs: 60900,
  endMs: 63500,
};
const rule: CutMethod = {
  version: 1,
  condition: "旁白跨镜，前镜已交代方位",
  action: "听到动作再切近景",
  avoid: "会提前暴露结果",
  examples: [first],
};

test("交给工作室的是选镜判断，具体片名和秒数只作可回看的证据", () => {
  const body = methodBody(rule);
  expect(body).toContain(rule.condition);
  expect(body).toContain(rule.action);
  expect(body).toContain(rule.avoid);
  expect(body).not.toContain("雨林");
  expect(body).not.toContain("60900");
  expect(readMethod(JSON.parse(JSON.stringify(rule)))).toEqual(rule);
  const snapshot = methodSnapshot({ title: "句内换画", revision: 4, data: { body } });
  expect(snapshot).toContain("句内换画");
  expect(snapshot).toContain("v4");
  expect(snapshot).toContain(rule.avoid);
});

test("多条样本独立回算，复查同一段不会重复加入，不把片尾当句内例子", () => {
  const another: CutExample = {
    ...first,
    assetId: "101",
    label: "山脉",
    startMs: 40000,
    cutMs: 42500,
    endMs: 45000,
  };
  const method = addExample(rule, another)!;
  expect(method.examples).toHaveLength(2);
  expect(rule.examples).toHaveLength(1);
  expect(addExample(method, { ...another, label: "改名" })).toBeNull();
  const line = clip("voice", { type: "audio", startMs: 1000, outMs: 9000 });
  expect(method.examples.map((e) => (e.kind === "picture" ? mapCue(e, line) : null))).toEqual([
    4800, 5500,
  ]);
  const ending: CutExample = {
    kind: "ending",
    label: "风声",
    voiceEndMs: 9000,
    endMs: 12000,
    beatMs: 1500,
  };
  expect(addExample(method, ending)).toBeNull();
  const saved = readMethod({ ...rule, examples: [ending] })!;
  const evidence = saved.examples[0];
  if (evidence.kind !== "ending") throw Error("片尾类型有误");
  expect(
    suggestGap({ gapMs: evidence.endMs - evidence.voiceEndMs, beatMs: evidence.beatMs }, 2100),
  ).toBe(4200);
});

test("旧方法论、过期格式和超出句段的切点可保留文字，不能用来换算", () => {
  for (const value of [
    null,
    { body: "旧版" },
    { ...rule, version: 99 },
    { ...rule, examples: [] },
    { ...rule, examples: [null] },
    { ...rule, examples: [{ ...first, assetId: "https://example.com/video.mp4" }] },
    { ...rule, examples: [{ ...first, cutMs: first.endMs }] },
    { ...rule, examples: [{ ...first, endMs: Infinity }] },
    {
      ...rule,
      examples: [{ kind: "ending", label: "风声", voiceEndMs: 0, endMs: 2000, beatMs: -1000 }],
    },
  ])
    expect(readMethod(value)).toBeNull();
});