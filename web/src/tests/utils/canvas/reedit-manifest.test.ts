import { expect, test } from "bun:test";
import type { AssetDto } from "@/api/asset/type";
import {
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

test("重剪 manifest 拒绝超过源片边界的区间", () => {
  expect(
    validateReeditManifest({
      ...manifest,
      segments: [{ ...manifest.segments[0], sourceEndMs: 6000, timelineEndMs: 3000 }],
    }),
  ).toContain("不连续或源片区间不匹配");
});
