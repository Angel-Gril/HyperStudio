import { expect, test } from "bun:test";
import {
  emptyTimeline,
  mainTrack,
  normalize,
  textClip,
  clipEnd,
} from "@/components/timeline-editor/model";
import { clip } from "@/tests/components/timeline-editor/fixtures";
import { cutExportBody } from "@/api/canvas/cut-export";
import { resolveCutExportTimeline } from "@/utils/canvas/cut-timeline";
import {
  detachSound,
  voiceClips,
  pictureCues,
  mapCue,
  voiceWindows,
  replacePicture,
  readPictureDecision,
} from "@/utils/canvas/cut-picture";

function scene() {
  const timeline = emptyTimeline();
  const main = mainTrack(timeline);
  const source = clip("old", {
    ref: null,
    inMs: 1000,
    outMs: 7000,
    volume: 75,
    fadeOutMs: 250,
    host: { assetId: "31", src: "/source.mp4", label: "原片", durationMs: 13000 },
  });
  main.clips = [
    source,
    clip("next", {
      startMs: 6000,
      outMs: 1700,
      ref: null,
      muted: true,
      host: { assetId: "32", src: "/shot.mp4", label: "接镜", durationMs: 4000 },
    }),
  ];
  const voice = timeline.tracks.find((t) => t.role === "voice")!;
  const text = timeline.tracks.find((t) => t.kind === "text")!;
  text.locked = true;
  text.clips = [textClip(2600)];
  const other = clip("other", {
    ref: null,
    host: { assetId: "33", src: "/part.mp4", durationMs: 15000, label: "动作" },
  });
  return { timeline, main, source, voice, text, other };
}

test("把视频的原声独立上轨，源入出点、增益、淡出和锁定字幕保持同步", () => {
  const { timeline, source, text } = scene();
  const detached = detachSound(timeline, source.id);
  if ("error" in detached) throw new Error(detached.error);
  const edit = detached.timeline;
  expect(mainTrack(edit).clips[0].muted).toBe(true);
  expect(source.muted).toBe(false);
  const [line] = voiceClips(edit);
  expect(line.id).not.toBe(source.id);
  expect(line).toMatchObject({
    type: "audio",
    startMs: 0,
    inMs: 1000,
    outMs: 7000,
    volume: 75,
    fadeOutMs: 250,
    host: { assetId: "31", sourceMedia: "video" },
  });
  expect(edit.tracks.find((t) => t.id === text.id)).toEqual(text);
  expect(detachSound(edit, source.id)).toHaveProperty("error");
  const exported = cutExportBody(
    "node",
    resolveCutExportTimeline(edit, () => undefined)!,
  );
  expect(exported.tracks.find((t) => t.role === "voice")?.clips[0]).toMatchObject({
    asset_id: 31,
    media: "video",
    in_ms: 1000,
    out_ms: 7000,
  });
});

test("主轨锁定、跟随版本、静音以及同段已有配音时不能叠加原声", () => {
  const { timeline, main, source, voice } = scene();
  main.locked = true;
  expect(detachSound(timeline, source.id)).toHaveProperty("error");
  main.locked = false;
  source.muted = true;
  expect(detachSound(timeline, source.id)).toHaveProperty("error");
  source.muted = false;
  voice.clips = [clip("voice", { type: "audio", outMs: 2500 })];
  expect(detachSound(timeline, source.id)).toHaveProperty("error");
  voice.clips = [];
  source.host = { ...(source.host as object), followNodeId: "link" };
  expect(detachSound(timeline, source.id)).toHaveProperty("error");
});

test("一句原声跨三镜，局部换画后后续镜头、配音和字幕时码相同，导出只含采用区间", () => {
  const { timeline, source, other } = scene();
  const detached = detachSound(timeline, source.id);
  if ("error" in detached) throw new Error(detached.error);
  const base = detached.timeline;
  const [line] = voiceClips(base);
  base.tracks.find((t) => t.role === "voice")!.locked = true;
  const options = {
    lineId: line.id,
    clipId: "old",
    startMs: 2000,
    endMs: 4300,
    source: other,
    inMs: 2800,
    reason: "让动作跟着名字出现",
    condition: "前一镜看清线索",
    reference: "参考片实测",
  };
  const proposal = replacePicture(base, options);
  if ("error" in proposal) throw new Error(proposal.error);
  const next = proposal.timeline;
  const clips = mainTrack(next).clips;
  expect(clips.map((c) => [c.startMs, c.inMs, c.outMs])).toEqual([
    [0, 1000, 3000],
    [2000, 2800, 5100],
    [4300, 5300, 7000],
    [6000, 0, 1700],
  ]);
  expect(clips[1].muted).toBe(true);
  expect(clips[2].fadeOutMs).toBe(250);
  expect(readPictureDecision(clips[1])).toMatchObject({
    reason: options.reason,
    condition: options.condition,
    reference: options.reference,
    voiceStartMs: 0,
    voiceEndMs: 6000,
  });
  expect(clips[3]).toEqual(mainTrack(base).clips[1]);
  expect(next.tracks.filter((t) => t.kind !== "main")).toEqual(
    base.tracks.filter((t) => t.kind !== "main"),
  );
  expect(mainTrack(base).clips).toHaveLength(2);
  const wire = cutExportBody("node", next);
  expect(wire.tracks.find((t) => t.kind === "main")!.clips[1]).toMatchObject({
    asset_id: 33,
    muted: true,
    in_ms: 2800,
    out_ms: 5100,
  });
  expect(JSON.stringify(wire)).not.toContain(options.reason);
  for (const change of [
    { startMs: 499 },
    { startMs: 4300 },
    { endMs: 5501 },
    { endMs: 6001 },
    { inMs: 14000 },
    { lineId: "lost" },
    { clipId: "next" },
  ]) {
    expect(replacePicture(base, { ...options, ...change })).toHaveProperty("error");
  }
  mainTrack(base).locked = true;
  expect(replacePicture(base, options)).toHaveProperty("error");
});

test("根据参考配音里实际切点的位置映射到本句，样片没有句内切点时留空", () => {
  const { timeline, source, main, voice } = scene();
  source.muted = true;
  voice.clips = [clip("voice", { type: "audio", startMs: 5000, outMs: 3000 })];
  const [{ cue, shot, line }] = pictureCues(timeline);
  expect(line.id).toBe(voice.clips[0].id);
  expect(shot.id).toBe(main.clips[1].id);
  expect(cue).toMatchObject({ startMs: 5000, endMs: 8000, cutMs: 6000 });
  expect(mapCue(cue!, clip("line", { startMs: 1700, outMs: 6000 }))).toBe(3700);
  expect(mapCue(cue!, clip("slower", { startMs: 1700, outMs: 9000 }))).toBe(4700);
  main.clips[1].host = source.host;
  main.clips[1].inMs = source.outMs;
  main.clips[1].outMs = source.outMs + 1700;
  expect(pictureCues(timeline)).toEqual([]);
  main.clips[1].inMs -= 100;
  expect(pictureCues(timeline)).toHaveLength(1);
  voice.muted = true;
  expect(pictureCues(timeline)).toEqual([]);
  expect(voiceClips(normalize(timeline))).toEqual([]);
  expect(clipEnd(source)).toBe(6000);
});

test("用字幕在连续原声中定位一句，参考切点按这句换算，不切断声音，记录选中区间", () => {
  const { timeline, source, text, other } = scene();
  const detached = detachSound(timeline, source.id);
  if ("error" in detached) throw Error(detached.error);
  const edit = detached.timeline;
  const [voice] = voiceClips(edit);
  const [anchor] = voiceWindows(edit, voice);
  expect(anchor.caption.id).toBe(text.clips[0].id);
  expect(anchor.line).toMatchObject({ startMs: 2600, inMs: 3600, outMs: 5600 });
  const startMs = mapCue({ startMs: 3000, cutMs: 4000, endMs: 7000 }, anchor.line);
  expect(startMs).toBe(3100);
  const parameters = {
    lineId: voice.id,
    clipId: source.id,
    captionId: anchor.caption.id,
    startMs,
    endMs: 4600,
    source: other,
    inMs: 0,
    reason: "原声继续",
  };
  const result = replacePicture(edit, parameters);
  if ("error" in result) throw Error(result.error);
  const updated = result.timeline;
  expect(voiceClips(updated)).toEqual([voice]);
  expect(readPictureDecision(mainTrack(updated).clips[1])).toMatchObject({
    voiceStartMs: 2600,
    voiceEndMs: 4600,
  });
  expect(pictureCues(updated)[0].cue).toEqual({ startMs: 2600, cutMs: 3100, endMs: 4600 });
  expect(replacePicture(edit, { ...parameters, captionId: "lost" })).toHaveProperty("error");
  expect(replacePicture(edit, { ...parameters, startMs: 0, endMs: 2000 })).toHaveProperty("error");
});

test("先遮住答案再切回原镜，重读切点时能找到前镜保存的字幕区间和取舍", () => {
  const { timeline, source, other } = scene();
  const detached = detachSound(timeline, source.id);
  if ("error" in detached) throw Error(detached.error);
  const edit = detached.timeline;
  const [voice] = voiceClips(edit);
  const [anchor] = voiceWindows(edit, voice);
  const result = replacePicture(edit, {
    lineId: voice.id,
    clipId: source.id,
    captionId: anchor.caption.id,
    startMs: 0,
    endMs: 3300,
    source: other,
    inMs: 200,
    reason: "先让观众在环境里找",
  });
  if ("error" in result) throw Error(result.error);
  const [change] = pictureCues(result.timeline);
  expect(change.cue).toEqual({ startMs: 2600, cutMs: 3300, endMs: 4600 });
  expect(change.decision?.reason).toBe("先让观众在环境里找");
  expect(change.shot.host).toEqual(source.host);
  const [first, second] = mainTrack(result.timeline).clips;
  first.outMs -= 100;
  second.startMs -= 100;
  expect(pictureCues(result.timeline)[0].decision).toBeNull();
});

test("连续旁白中的参考换镜按唯一覆盖该切点的字幕定位", () => {
  const { timeline, voice, text } = scene();
  voice.clips = [clip("voice", { type: "audio", startMs: 500, outMs: 7600 })];
  text.clips = [{ ...textClip(5200), outMs: 1800 }];
  const [observation] = pictureCues(timeline);
  expect(observation.cue).toEqual({ startMs: 5200, cutMs: 6000, endMs: 7000 });
  expect(observation.line).toBe(voice.clips[0]);
  expect(mapCue(observation.cue, clip("target", { startMs: 1000, outMs: 3600 }))).toBe(2600);

  text.clips.push({ ...textClip(5800), outMs: 1600 });
  expect(pictureCues(timeline)[0].cue).toEqual({ startMs: 500, cutMs: 6000, endMs: 8100 });
  text.hidden = true;
  expect(pictureCues(timeline)[0].cue).toEqual({ startMs: 500, cutMs: 6000, endMs: 8100 });
});