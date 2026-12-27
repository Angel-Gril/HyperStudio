import { expect, test } from "bun:test";
import { emptyTimeline, mainTrack, clipEnd, normalize } from "@/components/timeline-editor/model";
import { clip } from "@/tests/components/timeline-editor/fixtures";
import {
  inspectEnding,
  proposeEnding,
  suggestGap,
  endingEvidence,
  appendEnding,
  continueEndingAudio,
  readEndingDecision,
} from "@/utils/canvas/cut-ending";

function sample() {
  const timeline = emptyTimeline();
  const last = clip("end", { inMs: 3000, outMs: 8000, fadeOutMs: 300, host: { assetId: "a" } });
  const main = mainTrack(timeline);
  main.clips = [last];
  const voice = timeline.tracks.find((track) => track.role === "voice")!;
  voice.clips = [clip("line", { type: "audio", outMs: 4100 })];
  return { timeline, main, voice, last };
}

test("按源出点计算余量，预览保留原剪和声音", () => {
  const { timeline, last, voice } = sample();
  expect(inspectEnding(timeline, 9250)).toMatchObject({ gapMs: 900, roomMs: 1250 });
  const next = proposeEnding(timeline, 9250, 1200, "看完动作");
  const tail = mainTrack(next!).clips.at(-1)!;
  expect(clipEnd(tail)).toBe(6200);
  expect(tail.host).toMatchObject({ assetId: "a", endingDecision: { reason: "看完动作" } });
  expect(next!.tracks.find((t) => t.id === voice.id)).toEqual(voice);
  expect(last.outMs).toBe(8000);
  expect(proposeEnding(timeline, 9250, 1251, "")).toBeNull();
});

test("排除静音和配乐，锁轨禁止应用", () => {
  const { timeline, main, voice } = sample();
  voice.muted = true;
  expect(inspectEnding(timeline, 9200)?.gapMs).toBeNull();
  voice.muted = false;
  voice.role = "music";
  expect(inspectEnding(timeline, 9200)?.gapMs).toBeNull();
  main.locked = true;
  expect(proposeEnding(timeline, 9200, 500, "")).toBeNull();
  expect(inspectEnding(emptyTimeline(), 0)).toBeNull();
});

test("只延续与末镜齐尾且有源余量的配乐和环境声，保持淡出和源入点", () => {
  const { timeline, voice } = sample();
  const music = timeline.tracks.find((t) => t.role === "music")!;
  const bed = clip("music", {
    type: "audio",
    startMs: 1000,
    inMs: 1200,
    outMs: 5200,
    fadeOutMs: 600,
    host: { src: "/song.wav", assetId: "song", durationMs: 7200 },
  });
  music.clips = [bed];
  const effect = { ...music, id: "fx", role: "sfx" as const, clips: [{ ...bed, id: "wind" }] };
  timeline.tracks.push(effect);
  const extended = continueEndingAudio(timeline, 5000, 1000);
  expect(extended.tracks.find((t) => t.role === "music")!.clips[0]).toMatchObject({
    inMs: 1200,
    outMs: 6200,
    fadeOutMs: 600,
  });
  expect(extended.tracks.at(-1)!.clips[0].outMs).toBe(6200);
  expect(extended.tracks.find((t) => t.id === voice.id)).toEqual(voice);
  expect(bed.outMs).toBe(5200);
  expect(continueEndingAudio(timeline, 5000, 2001)).toBe(timeline);
  expect(continueEndingAudio(timeline, 5100, 1000)).toBe(timeline);
  music.locked = true;
  effect.muted = true;
  expect(continueEndingAudio(timeline, 5000, 1000)).toBe(timeline);
});

test("末镜余量受导出上限约束，保存手标落句供重开时核对", () => {
  const { timeline, main, last, voice } = sample();
  voice.clips = [];
  const next = proposeEnding(timeline, 11000, 1200, "风声过完", { voiceEndMs: 3850 })!;
  expect(endingEvidence(next)?.voiceEndMs).toBe(3850);
  main.clips = [clip("long", { outMs: 1794900 }), { ...last, startMs: 1794900 }];
  expect(inspectEnding(timeline, 11000)?.roomMs).toBe(100);
  expect(proposeEnding(timeline, 11000, 101, "")).toBeNull();
});

test("解说越过画面末端时先补缺口", () => {
  const { timeline, voice } = sample();
  voice.clips[0].outMs = 5600;
  expect(inspectEnding(timeline, 9200)?.gapMs).toBe(-600);
  expect(proposeEnding(timeline, 9200, 500, "")).toBeNull();
  expect(proposeEnding(timeline, 9200, 600, "")).toBeTruthy();
  expect(proposeEnding(timeline, 0, 600, "")).toBeNull();
});

test("手标落句可重设，忽略过期或格式异常的旧决定", () => {
  const { timeline, voice } = sample();
  voice.clips = [];
  const first = proposeEnding(timeline, 10000, 1000, "", { voiceEndMs: 3400 })!;
  expect(endingEvidence(first)).toMatchObject({ voiceEndMs: 3400, manual: true });
  const next = proposeEnding(first, 10000, 1000, "", { voiceEndMs: 3600 })!;
  expect(endingEvidence(next)).toMatchObject({ voiceEndMs: 3600, manual: true });
  const last = mainTrack(next).clips.at(-1)!;
  expect(readEndingDecision(last)?.afterMs).toBe(7000);
  last.outMs -= 500;
  expect(endingEvidence(next)?.voiceEndMs).toBeNull();
  last.host = {
    assetId: "a",
    endingDecision: {
      method: "append",
      beforeMs: 3000,
      afterMs: 6500,
      voiceEndMs: 3500,
      reason: { text: "对象" },
    },
  };
  expect(readEndingDecision(last)).toBeNull();
  expect(endingEvidence(next)?.voiceEndMs).toBeNull();
});

test("参考只贡献句后留白与镜长关系，节奏不同的作品产生不同建议", () => {
  const { timeline, main, last, voice } = sample();
  main.clips = [clip("a", { outMs: 2000 }), clip("b", { outMs: 4000 }), last];
  voice.clips[0].startMs = 5100;
  const reference = endingEvidence(normalize(timeline));
  expect(reference).toMatchObject({ endMs: 11000, voiceEndMs: 9200, beatMs: 3000, gapMs: 1800 });
  expect(suggestGap(reference!, 1500)).toBe(900);
  expect(suggestGap(reference!, 6000)).toBe(3600);
  voice.clips[0].volume = 0;
  expect(suggestGap(endingEvidence(normalize(timeline))!, 3000)).toBeNull();
});

test("接空镜只取指定区间，忽略旧跟随引用和旧决策，源时长和最短镜长均校验", () => {
  const { timeline, main } = sample();
  const extra = clip("alt", {
    host: {
      assetId: "b",
      src: "/b.mp4",
      durationMs: 8000,
      pictureDecision: { reason: "之前的决定" },
    },
  });
  const next = appendEnding(timeline, extra, 3400, 2000, "落回环境");
  expect(mainTrack(next!).clips.at(-1)?.host).not.toHaveProperty("pictureDecision");
  expect(mainTrack(next!).clips.at(-1)).toMatchObject({
    startMs: 5000,
    inMs: 3400,
    outMs: 5400,
    muted: true,
    host: { assetId: "b", endingDecision: { reason: "落回环境" } },
  });
  expect(main.clips).toHaveLength(1);
  expect(appendEnding(timeline, extra, 7000, 1500, "")).toBeNull();
  expect(appendEnding(timeline, extra, 0, 499, "")).toBeNull();
  expect(appendEnding(timeline, extra, 0, NaN, "")).toBeNull();
  expect(
    appendEnding(
      timeline,
      { ...extra, host: { ...(extra.host as object), followNodeId: "n" } },
      0,
      1000,
      "",
    ),
  ).toBeNull();
  main.locked = true;
  expect(appendEnding(timeline, extra, 0, 1000, "")).toBeNull();
});

test("原片混音的出点不能视为解说落句，手标后重开沿用已标明的位置", () => {
  const { timeline, voice } = sample();
  voice.clips[0].host = { assetId: "11", src: "/raw.mp4", sourceMedia: "video" };
  expect(endingEvidence(timeline)).toMatchObject({ manual: true, voiceEndMs: null, gapMs: null });
  const next = proposeEnding(timeline, 11000, 1000, "收住声音", { voiceEndMs: 3100 })!;
  expect(endingEvidence(next)).toMatchObject({ manual: true, voiceEndMs: 3100, gapMs: 2900 });
});

test("同一素材连续分割不构成换镜，不改变镜长统计", () => {
  const { timeline, main, last } = sample();
  const host = { assetId: "same", src: "/same.mp4" };
  main.clips = [
    clip("a", { outMs: 1000, host }),
    clip("b", { inMs: 1000, outMs: 5000, host }),
    last,
  ];
  expect(endingEvidence(normalize(timeline))).toMatchObject({ beatMs: 5000 });
  main.clips[1].inMs = 999;
  expect(endingEvidence(normalize(timeline))).toMatchObject({ beatMs: 5001 });
  main.clips[1].inMs = 1001;
  expect(endingEvidence(normalize(timeline))).toMatchObject({ beatMs: 4999 });
  main.clips[1].inMs = 1200;
  expect(endingEvidence(normalize(timeline))).toMatchObject({ beatMs: 2400 });
});
