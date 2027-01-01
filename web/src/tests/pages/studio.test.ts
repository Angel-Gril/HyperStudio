import { describe, expect, test } from "bun:test";
import {
  buildEdit,
  roughCut,
  makeTemplate,
  blankProject,
  fromTemplate,
  applyResult,
  prepareReeditProject,
} from "@/pages/studio/project";
import type { ReeditManifest } from "@/utils/canvas/reedit-manifest";
import type { AssetDto } from "@/api/asset/type";

const video = {
  id: "7",
  fileName: "自有产品.mp4",
  kind: "video",
  durationMs: 18000,
  url: "/files/7",
  width: 1080,
  height: 1920,
} as AssetDto;
const audio = { ...video, id: "8", kind: "audio" as const };
const project = { ...blankProject(), assets: [video, audio], music: "8", voice: "8" };
describe("工作室剪辑", () => {
  test("主轨按入出点裁剪，保存画布和中文字幕、声音", () => {
    const plan = roughCut(
      [video],
      [
        { start_ms: 0, end_ms: 2000 },
        { start_ms: 2000, end_ms: 7000 },
      ],
    );
    plan.shots[0].subtitle = "开场";
    plan.shots[0].in_ms = 1500;
    plan.shots[0].out_ms = 3500;
    const { graph, timeline } = buildEdit({ ...project, plan });
    expect(timeline.ratio).toBe("9:16");
    expect(
      timeline.tracks
        .find((t) => t.kind === "main")
        ?.clips.map((c) => [c.inMs, c.outMs, c.startMs]),
    ).toEqual([
      [1500, 3500, 0],
      [2000, 7000, 2000],
    ]);
    expect(timeline.tracks.find((t) => t.kind === "text")?.clips[0].text?.text).toBe("开场");
    expect(timeline.tracks.filter((t) => t.kind === "audio").map((t) => t.clips[0].outMs)).toEqual([
      7000, 7000,
    ]);
    expect(graph.nodes.find((n) => n.id === "studio-cut")?.data).toMatchObject({
      kind: "cut",
      timeline,
    });
    expect(graph.edges.length).toBe(2);
  });
  test("模板移除原素材和脚本，恢复镜头时长与画幅", () => {
    const template = makeTemplate({ ...project, plan: roughCut([video], []) });
    expect(JSON.stringify(template)).not.toContain("自有产品");
    const copy = fromTemplate(template);
    expect(copy.assets).toEqual([]);
    expect(roughCut([video], copy.scenes).shots.map((s) => s.out_ms - s.in_ms)).toEqual(
      template.slots.map((s) => s.ms),
    );
    expect(copy.plan.shots[0].asset_id).toBe(0);
    expect(() => buildEdit(copy)).toThrow();
  });
  test("拒绝缺镜、越界和声轨错用", () => {
    const plan = roughCut([video], []);
    expect(() => buildEdit({ ...project, plan, assets: [] })).toThrow();
    plan.shots[0].out_ms = 19000;
    expect(() => buildEdit({ ...project, plan })).toThrow();
    plan.shots[0].out_ms = 3000;
    expect(() => buildEdit({ ...project, plan, voice: "7" })).toThrow();
  });
  test("自动出片恢复已渲染画面、旁白和多轨工程", () => {
    const plan = roughCut([video], []);
    const data = applyResult(
      blankProject(),
      { action: "produce", id: "8", index: 0 },
      {
        plan,
        assets: [
          { ...video, duration_ms: 18000 },
          { ...audio, duration_ms: 12000 },
        ],
        voice_id: 8,
        canvas: "project",
        asset: { id: 10, kind: "video", url: "/files/10" },
      },
    );
    expect(data.renders[0].asset?.id).toBe("10");
    expect(data.voice).toBe("8");
    expect(data.mute).toBe(true);
    expect(buildEdit(data).graph.nodes.length).toBe(3);
  });
  test("重剪 manifest 走正式工作室入口，生成重排主轨和独立原声轨", () => {
    const manifest: ReeditManifest = {
      version: 1,
      sourceAssetId: "7",
      sourceDurationMs: 18000,
      targetDurationMs: 5000,
      ratio: "16:9",
      segments: [
        {
          id: "second",
          timelineStartMs: 0,
          timelineEndMs: 2000,
          sourceStartMs: 4000,
          sourceEndMs: 6000,
          purpose: "动作先行",
        },
        {
          id: "first",
          timelineStartMs: 2000,
          timelineEndMs: 5000,
          sourceStartMs: 0,
          sourceEndMs: 3000,
          purpose: "回到空间",
        },
      ],
      audio: { assetId: "7", sourceStartMs: 0, sourceEndMs: 5000 },
    };
    const result = buildEdit(prepareReeditProject(project, manifest, [video]));
    const main = result.timeline.tracks.find((track) => track.kind === "main")!;
    const voice = result.timeline.tracks.find((track) => track.role === "voice")!;
    expect(main.clips.map((clip) => [clip.inMs, clip.outMs, clip.muted])).toEqual([
      [4000, 6000, true],
      [0, 3000, true],
    ]);
    expect(voice.clips[0]).toMatchObject({ type: "audio", inMs: 0, outMs: 5000 });
    expect(result.graph.nodes.find((node) => node.id === "studio-cut")?.data.timeline).toEqual(
      result.timeline,
    );
  });
  test("导入重剪方案后草稿带上源片素材、镜头列表和 manifest", () => {
    const manifest: ReeditManifest = {
      version: 1,
      sourceAssetId: "7",
      sourceDurationMs: 18000,
      targetDurationMs: 5000,
      ratio: "16:9",
      segments: [
        {
          id: "s1",
          timelineStartMs: 0,
          timelineEndMs: 5000,
          sourceStartMs: 1000,
          sourceEndMs: 6000,
          purpose: "动作镜头",
        },
      ],
    };
    const next = prepareReeditProject(blankProject(), manifest, [video]);
    expect(next.reeditManifest).toEqual(manifest);
    expect(next.assets.map((asset) => asset.id)).toEqual(["7"]);
    expect(next.plan.shots[0]).toMatchObject({ asset_id: 7, in_ms: 1000, out_ms: 6000 });
    expect(next.seconds).toBe(5);
    expect(() =>
      prepareReeditProject(blankProject(), manifest, [{ ...video, durationMs: 4000 }]),
    ).toThrow();
  });
  test("渲染动效后只补本镜，重新规划不沿用旧导出", () => {
    const base = { ...project, plan: roughCut([video, video], []) };
    base.plan.shots[0].kind = "motion";
    const p = applyResult(
      base,
      { action: "hyperframes", index: 0, id: "4" },
      { id: 9, kind: "video", url: "/files/9", duration_ms: 18000 },
    );
    expect(p.plan.shots[0].asset_id).toBe(9);
    expect(p.plan.shots[1].asset_id).toBe(7);
    expect(p.assets.at(-1)?.durationMs).toBe(18000);
  });
  test("多片归纳将剪辑方法论写入结构模板，拆镜索引完成后清理任务状态", () => {
    const synthesized = applyResult(
      { ...blankProject(), job: { action: "synthesize", id: "12", index: 0 } },
      { action: "synthesize", id: "12", index: 0 },
      {
        title: "自然纪录片共通节奏",
        common_patterns: "航拍建立空间后切入动物特写",
        pacing_rules: "首镜 3 秒，主体镜头 2-5 秒",
        narrative_arc: "悬念-冲突-升华",
        voiceover_style: "克制留白",
        editing_notes: "开篇先给宏观奇观，再给动物生存细节",
      },
    );
    expect(synthesized.job).toBeUndefined();
    expect(synthesized.notes).toContain("自然纪录片共通节奏");
    expect(synthesized.notes).toContain("开篇先给宏观奇观");
    expect(synthesized.plan.analysis).toContain("航拍建立空间");

    const indexed = applyResult(
      { ...project, job: { action: "index_shots", id: "13", index: 0 } },
      { action: "index_shots", id: "13", index: 0 },
      { asset_id: "7", count: 3, shots: [] },
    );
    expect(indexed.job).toBeUndefined();
    expect(indexed.assets.length).toBe(2);
  });
});
