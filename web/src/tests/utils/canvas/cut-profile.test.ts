import { expect, test } from "bun:test";
import { emptyTimeline, mainTrack, textClip } from "@/components/timeline-editor/model";
import { clip } from "@/tests/components/timeline-editor/fixtures";
import { buildCutProfile } from "@/utils/canvas/cut-profile";

test("提取镜长分布、原声字幕覆盖和片尾镜长，不把观察值变成剪辑决定", () => {
  const timeline = emptyTimeline();
  mainTrack(timeline).clips = [
    clip("a", { startMs: 0, outMs: 2000, volume: 0, muted: false }),
    clip("b", { startMs: 2000, outMs: 3000, muted: false }),
    clip("c", { startMs: 5000, outMs: 4000, muted: false }),
    clip("d", { startMs: 9000, outMs: 6000, muted: false }),
  ];
  const voice = timeline.tracks.find((track) => track.role === "voice")!;
  voice.clips = [
    clip("voice-a", { startMs: 0, outMs: 5000, type: "audio" }),
    clip("voice-b", { startMs: 4500, outMs: 3000, type: "audio", host: { mixedAudio: true } }),
  ];
  const text = timeline.tracks.find((track) => track.kind === "text")!;
  text.clips = [
    { ...textClip(1000), outMs: 3000 },
    { ...textClip(7000), outMs: 2000 },
  ];
  const profile = buildCutProfile(timeline);
  expect(profile).toMatchObject({
    durationMs: 15000,
    visualShotCount: 4,
    visualCutCount: 3,
    voiceSegmentCount: 2,
    mixedVoiceSegmentCount: 1,
    captionCount: 2,
    finalShotMs: 6000,
    quality: "usable",
  });
  expect(profile.shotLengthMs).toEqual({
    min: 2000,
    p25: 2750,
    median: 3500,
    p75: 4500,
    max: 6000,
  });
  expect(profile.voiceCoverage).toBeCloseTo(0.5);
  expect(profile.captionCoverage).toBeCloseTo(5 / 15);
  expect(profile.caveats).toContain("原声包含混音，声音覆盖只代表素材区间，不代表旁白落句");
});

test("没有有效画面和声音时标为不足，并且不抛错", () => {
  const profile = buildCutProfile(emptyTimeline());
  expect(profile.quality).toBe("insufficient");
  expect(profile.visualShotCount).toBe(0);
  expect(profile.shotLengthMs).toBeNull();
  expect(profile.caveats).toContain("没有可识别的原声轨，无法比较配音覆盖");
});
