import { expect, test } from "bun:test";
import { emptyTimeline, mainTrack, normalize, textClip } from "@/components/timeline-editor/model";
import { clip } from "@/tests/components/timeline-editor/fixtures";
import { cutExportBody } from "@/api/canvas/cut-export";
import { inspectCutOrder, proposeCutOrder, readOrderDecision } from "@/utils/canvas/cut-order";

function scene(order: number[]) {
  const timeline = emptyTimeline();
  mainTrack(timeline).clips = order.map((n, i) =>
    clip("shot-" + i, {
      inMs: n * 1000,
      outMs: (n + 1) * 1000,
      muted: true,
      ref: null,
      host: { assetId: "4", durationMs: 60000, src: "/video.mp4" },
    }),
  );
  timeline.tracks[0].clips = [textClip(800)];
  timeline.tracks[3].clips = [
    clip("voice", { type: "audio", outMs: order.length * 1000, host: { assetId: "5" } }),
  ];
  return normalize(timeline);
}

test("源片中相连的片段可分组试放，分隔两组的顺剪、片头预叙和回扣都留在原位", () => {
  const timeline = scene([20, 1, 3, 2, 5, 4, 6, 7, 9, 10, 8, 11, 20]);
  const before = structuredClone(timeline);
  const groups = inspectCutOrder(timeline);
  expect(groups.map((g) => g.order)).toEqual([
    [3, 2, 5, 4],
    [10, 8, 9],
  ]);
  expect(groups[0]).toMatchObject({ index: 2, startMs: 2000, endMs: 6000 });
  const proposal = proposeCutOrder(timeline, groups[0], "先跟完这个动作", "旁白仍在同一件事上");
  expect(proposal).not.toBeNull();
  const main = mainTrack(proposal!);
  expect(main.clips.map((c) => c.inMs / 1000)).toEqual([20, 1, 2, 3, 4, 5, 6, 7, 9, 10, 8, 11, 20]);
  expect(main.clips.map((c) => c.startMs)).toEqual(mainTrack(timeline).clips.map((c) => c.startMs));
  expect(proposal!.tracks.filter((t) => t.kind !== "main")).toEqual(
    timeline.tracks.filter((t) => t.kind !== "main"),
  );
  expect(readOrderDecision(main.clips[2])).toMatchObject({
    reason: "先跟完这个动作",
    condition: "旁白仍在同一件事上",
  });
  expect(JSON.stringify(cutExportBody("cut", proposal!))).not.toContain("先跟完这个动作");
  expect(inspectCutOrder(proposal!).map((g) => g.order)).toEqual([[10, 8, 9]]);
  expect(proposeCutOrder(proposal!, groups[0], "", "")).toBeNull();
  expect(timeline).toEqual(before);
});

test("按时长重排，容忍源片毫秒取整，保留主轨首尾和每一镜的入出点", () => {
  const raw = scene([0, 2, 1, 4]);
  const clips = mainTrack(raw).clips;
  clips[1].outMs = 4000;
  clips[2].outMs = 1999;
  const timeline = normalize(raw);
  const [group] = inspectCutOrder(timeline);
  const result = proposeCutOrder(timeline, group, "", "");
  expect(mainTrack(result!).clips.map((c) => [c.startMs, c.inMs, c.outMs])).toEqual([
    [0, 0, 1000],
    [1000, 1000, 1999],
    [1999, 2000, 4000],
    [3999, 4000, 5000],
  ]);
});

test("避免给顺剪、重复、素材缺口和未闭合的局部逆序生成提案", () => {
  for (const order of [
    [0, 1, 2],
    [0, 2, 2, 3],
    [7, 2, 4, 9],
    [5, 1, 3, 4, 6],
  ])
    expect(inspectCutOrder(scene(order))).toEqual([]);
});

test("保护原声、锁定、跟随版本、淡变、叠加和绑定烧录字幕的区间", () => {
  for (const change of [
    { muted: false },
    { fadeInMs: 100 },
    { fadeOutMs: 100 },
    { type: "image" },
    { host: null },
    { host: { assetId: "6", src: "/another.mp4" } },
    { host: { assetId: "4", src: "/video.mp4", followNodeId: "n1" } },
  ]) {
    const timeline = scene([2, 1]);
    Object.assign(mainTrack(timeline).clips[0], change);
    expect(inspectCutOrder(timeline)).toEqual([]);
  }
  const timeline = scene([2, 1]);
  const main = mainTrack(timeline);
  main.locked = true;
  expect(inspectCutOrder(timeline)).toEqual([]);
  main.locked = false;
  timeline.tracks[1].clips = [clip("overlay", { startMs: 1500 })];
  expect(inspectCutOrder(timeline)).toEqual([]);
  timeline.tracks[1].hidden = true;
  expect(inspectCutOrder(timeline)).toHaveLength(1);
  timeline.tracks[3].clips[0].host = { assetId: "5", burnedSubtitleSourceId: "4" };
  expect(inspectCutOrder(timeline)).toEqual([]);
});
