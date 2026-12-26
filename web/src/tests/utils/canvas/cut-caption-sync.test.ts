import { expect, test } from "bun:test";
import type { AssetDto } from "@/api/asset/type";
import { cutExportBody } from "@/api/canvas/cut-export";
import { mainTrack, splitAt, updateClip, updateTrack } from "@/components/timeline-editor/model";
import { inspectCaptionSync, lastLinkedCaption } from "@/utils/canvas/cut-caption-sync";
import { endingEvidence } from "@/utils/canvas/cut-ending";
import {
  readReeditManifest,
  reeditManifestToTimeline,
  type ReeditManifest,
} from "@/utils/canvas/reedit-manifest";

const manifest: ReeditManifest = {
  version: 1,
  sourceAssetId: "7",
  sourceDurationMs: 50000,
  targetDurationMs: 34000,
  ratio: "16:9",
  segments: [
    {
      id: "first",
      timelineStartMs: 0,
      timelineEndMs: 30000,
      sourceStartMs: 0,
      sourceEndMs: 30000,
      purpose: "交代空间",
    },
    {
      id: "detail",
      timelineStartMs: 30000,
      timelineEndMs: 34000,
      sourceStartMs: 38000,
      sourceEndMs: 42000,
      purpose: "行为细节",
    },
  ],
  audio: { assetId: "9", sourceStartMs: 2000, sourceEndMs: 34000, timelineStartMs: 2000 },
  subtitles: [{ startMs: 30000, endMs: 33000, text: "此时的水面" }],
};
const assets = ["7", "9"].map(
  (id) => ({ id, kind: "video", url: "/files/" + id, durationMs: 50000 }) as AssetDto,
);
const make = (patch: Partial<ReeditManifest> = {}) =>
  reeditManifestToTimeline({ ...manifest, ...patch }, assets);

test("只对明确具有烧录字幕且与原声共用时码的素材计算偏移", () => {
  expect(inspectCaptionSync(make())).toEqual([]);
  expect(inspectCaptionSync(make({ audio: { ...manifest.audio!, assetId: "7" } }))).toEqual([]);
  const timeline = make({ checkBurnedSubtitles: true });
  expect(inspectCaptionSync(JSON.parse(JSON.stringify(timeline)))).toMatchObject([
    {
      kind: "burned",
      clipId: "reedit-detail",
      index: 2,
      startMs: 30000,
      endMs: 34000,
      pictureMs: 38000,
      voiceMs: 30000,
      offsetMs: 8000,
    },
  ]);
  expect(
    inspectCaptionSync(updateClip(timeline, "reedit-detail", { inMs: 30000, outMs: 34000 })),
  ).toEqual([]);
  expect(
    inspectCaptionSync(updateClip(timeline, "reedit-detail", { host: { assetId: "12" } })),
  ).toEqual([]);
  expect(
    inspectCaptionSync(
      updateClip(timeline, "reedit-detail", { host: { assetId: "7", followNodeId: "other" } }),
    ),
  ).toEqual([]);
  expect(inspectCaptionSync(updateTrack(timeline, "voice1", { muted: true }))).toEqual([]);
  expect(inspectCaptionSync(updateClip(timeline, "reedit-voice", { volume: 0 }))).toEqual([]);
});

test("剪短、移动或拆分声音后按实际交集与入点重新计算", () => {
  const timeline = make({ checkBurnedSubtitles: true });
  const moved = updateClip(timeline, "reedit-voice", { startMs: 31000, inMs: 6000, outMs: 7500 });
  expect(inspectCaptionSync(moved)).toMatchObject([
    {
      startMs: 31000,
      endMs: 32500,
      pictureMs: 39000,
      voiceMs: 6000,
      offsetMs: 33000,
    },
  ]);
  const split = splitAt(timeline, "reedit-voice", 27000, () => "second");
  if ("error" in split) throw Error(split.error);
  expect(inspectCaptionSync(split.timeline)).toHaveLength(1);
  const late = updateClip(split.timeline, "second", { inMs: 36000, outMs: 43000 });
  expect(inspectCaptionSync(late).map((i) => i.offsetMs)).toEqual([-9000, -1000]);
  const fine = updateClip(timeline, "reedit-detail", { inMs: 30033, outMs: 34033 });
  expect(inspectCaptionSync(fine)).toEqual([]);
  expect(mainTrack(timeline).clips[1].inMs).toBe(38000);
});

test("按原声绑定的独立字幕可自由换画，分割后仍能核对，静音和移动能发现", () => {
  const timeline = make({ linkSubtitlesToAudio: true });
  expect(inspectCaptionSync(timeline)).toEqual([]);
  const split = splitAt(timeline, "reedit-voice", 31000, () => "later");
  if ("error" in split) throw Error(split.error);
  expect(inspectCaptionSync(split.timeline)).toEqual([]);
  const splitText = splitAt(split.timeline, "reedit-subtitle-0", 31500, () => "word");
  if ("error" in splitText) throw Error(splitText.error);
  expect(inspectCaptionSync(splitText.timeline)).toEqual([]);
  const shifted = updateClip(timeline, "reedit-subtitle-0", { startMs: 30800 });
  expect(inspectCaptionSync(shifted)).toMatchObject([
    { kind: "subtitle", clipId: "reedit-subtitle-0", offsetMs: -800 },
  ]);
  expect(inspectCaptionSync(updateClip(shifted, "reedit-voice", { startMs: 2800 }))).toEqual([]);
  expect(inspectCaptionSync(updateTrack(shifted, "text1", { hidden: true }))).toEqual([]);
  expect(inspectCaptionSync(updateClip(timeline, "reedit-voice", { muted: true }))).toMatchObject([
    { kind: "missing" },
  ]);
  expect(inspectCaptionSync(updateClip(split.timeline, "later", { inMs: 31500 }))).toMatchObject([
    { kind: "subtitle", offsetMs: -500 },
  ]);
  expect(cutExportBody("c", timeline)).toEqual(cutExportBody("c", make()));
});

test("字幕头尾同时伸出原句时不能抵消，重叠的同源配音另有正确覆盖时不误报", () => {
  const timeline = make({ linkSubtitlesToAudio: true });
  const longer = updateClip(timeline, "reedit-subtitle-0", { startMs: 29500, outMs: 4000 });
  expect(inspectCaptionSync(longer)).toMatchObject([{ kind: "subtitle", offsetMs: 500 }]);
  const voice = timeline.tracks.find((track) => track.role === "voice")!;
  const other = { ...voice.clips[0], id: "alt", inMs: 5000, startMs: 0, outMs: 39000 };
  timeline.tracks.push({ ...voice, id: "other", clips: [other] });
  expect(inspectCaptionSync(timeline)).toEqual([]);
  const gap = updateClip(timeline, "reedit-voice", { startMs: 31000, inMs: 31000 });
  expect(inspectCaptionSync(gap)).toMatchObject([{ kind: "subtitle" }]);
});

test("导入者将镜头命名为 voice 或 subtitle-0 时各轨片段仍然能被唯一定位", () => {
  const timeline = make({
    segments: manifest.segments.map((s, i) => ({ ...s, id: i ? "subtitle-0" : "voice" })),
  });
  const ids = timeline.tracks.flatMap((t) => t.clips.map((c) => c.id));
  expect(new Set(ids).size).toBe(ids.length);
});

test("外置混音留白只提供末条字幕回放位置，不将文件尾或字幕尾当作落句", () => {
  const sound = { ...assets[1], kind: "audio" as const };
  const source = { ...manifest, linkSubtitlesToAudio: true };
  const music = { ...source, audio: { ...source.audio!, mixed: true } };
  const timeline = reeditManifestToTimeline(music, [assets[0], sound]);
  expect(endingEvidence(timeline)).toMatchObject({ manual: true, voiceEndMs: null, gapMs: null });
  expect(lastLinkedCaption(timeline)).toMatchObject({ startMs: 30000, endMs: 33000 });
  expect(
    lastLinkedCaption(updateClip(timeline, "reedit-subtitle-0", { startMs: 30500 })),
  ).toBeNull();
  expect(lastLinkedCaption(updateTrack(timeline, "text1", { hidden: true }))).toBeNull();
  expect(lastLinkedCaption(updateClip(timeline, "reedit-voice", { muted: true }))).toBeNull();
  const voice = reeditManifestToTimeline(source, [assets[0], sound]);
  expect(endingEvidence(voice)).toMatchObject({ manual: false, voiceEndMs: 34000 });
  expect(cutExportBody("c", timeline)).toEqual(cutExportBody("c", voice));
  expect(readReeditManifest({ ...source, audio: { ...source.audio!, mixed: "false" } })).toBeNull();
});

test("校验字幕与声音的声明，标题独立于旁白", () => {
  for (const patch of [
    { checkBurnedSubtitles: "true" },
    { linkSubtitlesToAudio: 1 },
    { checkBurnedSubtitles: true, audio: undefined },
    { linkSubtitlesToAudio: true, audio: undefined },
    { linkSubtitlesToAudio: true, subtitles: [{ startMs: 0, endMs: 3000, text: "越界" }] },
  ])
    expect(readReeditManifest({ ...manifest, ...patch })).toBeNull();
  const title = make({
    linkSubtitlesToAudio: true,
    subtitles: [{ startMs: 0, endMs: 1000, text: "片头", style: "title" }],
  });
  expect(inspectCaptionSync(title)).toEqual([]);
});
