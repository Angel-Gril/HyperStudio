import { readPictureDecision } from "@/utils/canvas/cut-picture";
import { expect, test } from "bun:test";
import type { AssetDto } from "@/api/asset/type";
import { cutExportBody } from "@/api/canvas/cut-export";
import {
  alignReeditManifestToFrames,
  inspectReeditFrameAlignment,
  readReeditManifest,
  reeditManifestToTimeline,
  validateReeditManifest,
  type ReeditManifest,
} from "@/utils/canvas/reedit-manifest";

const source = {
  id: "7",
  fileName: "纪录片.mp4",
  kind: "video",
  durationMs: 5000,
  url: "/files/7",
  width: 1920,
  height: 1080,
} as AssetDto;

const manifest: ReeditManifest = {
  version: 1,
  sourceAssetId: "7",
  sourceDurationMs: 5000,
  targetDurationMs: 3000,
  ratio: "16:9",
  segments: [
    {
      id: "wide",
      timelineStartMs: 0,
      timelineEndMs: 1000,
      sourceStartMs: 3000,
      sourceEndMs: 4000,
      purpose: "先给远景建立空间",
    },
    {
      id: "detail",
      timelineStartMs: 1000,
      timelineEndMs: 3000,
      sourceStartMs: 0,
      sourceEndMs: 2000,
      purpose: "再切入主体细节",
    },
  ],
  audio: { assetId: "7", sourceStartMs: 0, sourceEndMs: 3000 },
  subtitles: [{ startMs: 0, endMs: 1000, text: "空间" }],
};

test("重剪 manifest 允许源片镜头重排，但要求时间线连续", () => {
  expect(validateReeditManifest(manifest)).toBeNull();
  expect(readReeditManifest(JSON.parse(JSON.stringify(manifest)))).toEqual(manifest);
  expect(
    validateReeditManifest({
      ...manifest,
      segments: [
        ...manifest.segments,
        { ...manifest.segments[0], id: "gap", timelineStartMs: 3100 },
      ],
    }),
  ).toContain("不连续");
});

test("重剪 manifest 能识别并修正落在源片帧之间的入点", () => {
  const frameTimed: ReeditManifest = {
    ...manifest,
    sourceFrameRate: 30,
    sourceDurationMs: 200000,
    segments: [
      {
        ...manifest.segments[0],
        sourceStartMs: 145867,
        sourceEndMs: 146867,
      },
      { ...manifest.segments[1], sourceStartMs: 0, sourceEndMs: 2000 },
    ],
  };
  const report = inspectReeditFrameAlignment(frameTimed);
  expect(report?.frameRate).toBe(30);
  expect(report?.issues).toEqual([
    { segmentId: "wide", frame: 4376, actualMs: 145867, alignedMs: 145866, deltaMs: -1 },
  ]);
  const aligned = alignReeditManifestToFrames(frameTimed);
  expect(aligned.segments[0]).toMatchObject({ sourceStartMs: 145866, sourceEndMs: 146866 });
  expect(aligned.segments[0].timelineEndMs - aligned.segments[0].timelineStartMs).toBe(
    aligned.segments[0].sourceEndMs - aligned.segments[0].sourceStartMs,
  );
  expect(aligned.segments[1]).toEqual(frameTimed.segments[1]);
});

test("没有声明源片帧率时不猜测帧边界", () => {
  expect(inspectReeditFrameAlignment(manifest)).toBeNull();
  expect(alignReeditManifestToFrames(manifest)).toBe(manifest);
});

test("帧修正不会把镜头出点推过源片尾部", () => {
  const nearEnd: ReeditManifest = {
    ...manifest,
    sourceFrameRate: 30,
    sourceDurationMs: 5000,
    segments: [
      {
        ...manifest.segments[0],
        sourceStartMs: 3999,
        sourceEndMs: 4999,
      },
      { ...manifest.segments[1], sourceStartMs: 0, sourceEndMs: 2000 },
    ],
  };
  const aligned = alignReeditManifestToFrames(nearEnd);
  expect(aligned.segments[0]).toMatchObject({ sourceStartMs: 4000, sourceEndMs: 5000 });
  expect(validateReeditManifest(aligned)).toBeNull();
});

test("重剪 manifest 拒绝不可信的源片帧率", () => {
  for (const sourceFrameRate of [0, -1, 121, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(validateReeditManifest({ ...manifest, sourceFrameRate })).toContain("源片帧率无效");
  }
});

test("帧修正保留刚好贴住片尾的帧，处理小数帧率和被截短的素材", () => {
  for (const fps of [30, 24000 / 1001, 30000 / 1001, 60]) {
    const last = Math.floor((119 * 1000) / fps);
    const input = {
      ...manifest,
      sourceDurationMs: last + 1000,
      sourceFrameRate: fps,
      segments: [
        { ...manifest.segments[0], sourceStartMs: last, sourceEndMs: last + 1000 },
        manifest.segments[1],
      ],
    };
    expect(validateReeditManifest(input)).toBeNull();
    expect(alignReeditManifestToFrames(input)).toBe(input);
  }
  const input = {
    ...manifest,
    sourceDurationMs: 6000,
    sourceFrameRate: 30,
    segments: [
      { ...manifest.segments[0], sourceStartMs: 3999, sourceEndMs: 4999 },
      manifest.segments[1],
    ],
  };
  const result = alignReeditManifestToFrames(input, 4999);
  expect(result.segments[0]).toMatchObject({ sourceStartMs: 3966, sourceEndMs: 4966 });
  expect(alignReeditManifestToFrames(result, 4999)).toBe(result);
  expect(result.audio).toBe(input.audio);
  expect(result.subtitles).toBe(input.subtitles);
  expect(
    reeditManifestToTimeline(result, [{ ...source, durationMs: 4999 }]).tracks.find(
      (t) => t.kind === "main",
    )!.clips[0].inMs,
  ).toBe(3966);
});

test("重剪 manifest 生成静音主轨、连续原声和字幕轨", () => {
  const timeline = reeditManifestToTimeline(manifest, [source]);
  const main = timeline.tracks.find((track) => track.kind === "main")!;
  const voice = timeline.tracks.find((track) => track.role === "voice")!;
  const text = timeline.tracks.find((track) => track.kind === "text")!;
  expect(timeline.ratio).toBe("16:9");
  expect(main.clips.map((clip) => [clip.startMs, clip.inMs, clip.outMs, clip.muted])).toEqual([
    [0, 3000, 4000, true],
    [1000, 0, 2000, true],
  ]);
  expect(voice.clips).toHaveLength(1);
  expect(voice.clips[0]).toMatchObject({ type: "audio", inMs: 0, outMs: 3000, startMs: 0 });
  expect(text.clips[0].text?.text).toBe("空间");
  expect(text.clips[0].outMs).toBe(1000);
});

test("导入和首帧修正保留画面淡入淡出，导出时不会给独立旁白加淡变", () => {
  const raw = {
    ...manifest,
    sourceFrameRate: 30,
    segments: [
      { ...manifest.segments[0], sourceStartMs: 3001, sourceEndMs: 4001, fadeInMs: 300 },
      { ...manifest.segments[1], fadeOutMs: 967 },
    ],
  };
  const reloaded = readReeditManifest(JSON.parse(JSON.stringify(raw)));
  const timeline = reeditManifestToTimeline(alignReeditManifestToFrames(reloaded!), [source]);
  const { tracks } = cutExportBody("test", timeline, true);
  const main = tracks.find((t) => t.kind === "main")!;
  expect(main.clips[0]).toMatchObject({ in_ms: 3000, fade_in_ms: 300, fade_out_ms: 0 });
  expect(main.clips[1]).toMatchObject({ in_ms: 0, fade_in_ms: 0, fade_out_ms: 967 });
  expect(tracks.find((t) => t.role === "voice")!.clips[0]).toMatchObject({
    fade_in_ms: 0,
    fade_out_ms: 0,
  });
});

test("重剪方案拒绝超出编辑器范围或相互重叠的淡变", () => {
  for (const fade of [
    { fadeInMs: -10 },
    { fadeOutMs: 0.1 },
    { fadeOutMs: null },
    { fadeInMs: "200" },
    { fadeInMs: 500, fadeOutMs: 501 },
  ]) {
    const segments = [{ ...manifest.segments[0], ...fade }, manifest.segments[1]];
    expect(validateReeditManifest({ ...manifest, segments })).toContain("淡入淡出");
  }
  const long = { ...manifest.segments[0], timelineEndMs: 4000, sourceStartMs: 0, fadeOutMs: 3001 };
  expect(
    validateReeditManifest({ ...manifest, targetDurationMs: 4000, segments: [long] }),
  ).toContain("淡入淡出");
});

test("重剪 manifest 拒绝超过源片边界的区间", () => {
  expect(
    validateReeditManifest({
      ...manifest,
      segments: [{ ...manifest.segments[0], sourceEndMs: 6000, timelineEndMs: 3000 }],
    }),
  ).toContain("不连续或源片区间不匹配");
});

test("导入校验能处理任意 JSON，并拒绝编辑器无法保留的内容", () => {
  const bad = [
    { segments: { length: 2 } },
    { segments: [null] },
    { ratio: "4:3" },
    { segments: [manifest.segments[0], { ...manifest.segments[1], id: "wide" }] },
    { subtitles: {} },
    { subtitles: [null] },
    { subtitles: [{ startMs: 0, endMs: 1000, text: "空间", pos: "outside" }] },
    { subtitles: [{ startMs: 0, endMs: 1000, text: "空间", size: 999 }] },
    { subtitles: [...manifest.subtitles!, { startMs: 500, endMs: 1500, text: "重叠" }] },
    { audio: { ...manifest.audio, timelineStartMs: 1000 } },
  ];
  for (const patch of bad) expect(readReeditManifest({ ...manifest, ...patch })).toBeNull();
});

test("转换使用当前素材的有效时长", () => {
  expect(() => reeditManifestToTimeline(manifest, [{ ...source, durationMs: 3500 }])).toThrow();
  expect(() => reeditManifestToTimeline(manifest, [{ ...source, durationMs: null }])).toThrow();
  const other = { ...source, id: "8", kind: "audio" as const, durationMs: 2500 };
  const withOther = { ...manifest, audio: { ...manifest.audio!, assetId: "8" } };
  expect(() => reeditManifestToTimeline(withOther, [source, other])).toThrow();
});

test("独立音频保留真实媒体类型", () => {
  const other = { ...source, id: "8", kind: "audio" as const };
  const withOther = { ...manifest, audio: { ...manifest.audio!, assetId: "8" } };
  const voice = reeditManifestToTimeline(withOther, [source, other]).tracks.find(
    (track) => track.role === "voice",
  );
  expect(voice?.clips[0]).toMatchObject({ type: "audio", host: { assetId: "8" } });
  expect(voice?.clips[0].host).not.toHaveProperty("sourceMedia");
});

test("带参考依据的方案在画布审阅中保留声音锚点和适用条件", () => {
  const decision = {
    reason: "在旁白说出数量前先展示整群，保留观众判断规模的时间",
    condition: "全景能辨认群体。若主体太小则先交代个体",
    reference: "行为观察 · 12–18 秒",
    voiceStartMs: 250,
    voiceEndMs: 1800,
  };
  const input = {
    ...manifest,
    segments: [{ ...manifest.segments[0], decision }, manifest.segments[1]],
  };
  const timeline = reeditManifestToTimeline(input, [source]);
  const picture = timeline.tracks.find((track) => track.kind === "main")!.clips[0];
  expect(readPictureDecision(picture)).toEqual({ ...decision, startMs: 0, endMs: 1000 });
  for (const patch of [
    { voiceStartMs: 1000 },
    { voiceEndMs: 4000 },
    { reference: 123 },
    { reason: "" },
  ]) {
    expect(
      readReeditManifest({
        ...input,
        segments: [
          { ...input.segments[0], decision: { ...decision, ...patch } },
          input.segments[1],
        ],
      }),
    ).toBeNull();
  }
  expect(readReeditManifest({ ...input, audio: undefined })).toBeNull();
});
