import { expect, test } from "bun:test";
import { useState } from "react";
import { installDom } from "@/tests/helpers/dom";
import { blankProject, buildEdit, prepareReeditProject } from "@/pages/studio/project";
import { inspectCaptionSync } from "@/utils/canvas/cut-caption-sync";
import type { AssetDto } from "@/api/asset/type";
import type { ReeditManifest } from "@/utils/canvas/reedit-manifest";

const manifest: ReeditManifest = {
  version: 1,
  sourceAssetId: "7",
  sourceDurationMs: 12000,
  targetDurationMs: 3000,
  ratio: "16:9",
  segments: [
    {
      id: "a",
      timelineStartMs: 0,
      timelineEndMs: 3000,
      sourceStartMs: 5000,
      sourceEndMs: 8000,
      purpose: "看清动作",
      decision: {
        voiceStartMs: 0,
        voiceEndMs: 3000,
        condition: "有完整动作",
        reason: "先给出结果",
      },
    },
  ],
  audio: { assetId: "7", sourceStartMs: 0, sourceEndMs: 3000 },
  subtitles: [{ startMs: 0, endMs: 2000, text: "云层开了" }],
};
const assets = [{ id: "7", kind: "video", url: "/files/7", durationMs: 12000 } as AssetDto];

test("旧方案显式声明同源后在工作室预警，创建的多轨工程保留两类核对信息", async () => {
  const dom = await installDom();
  const { ReeditReview } = await import("@/pages/studio/reedit-review");
  let saved = manifest;
  function Scene() {
    const [value, setValue] = useState(manifest);
    return (
      <ReeditReview
        manifest={value}
        assets={assets}
        locked={false}
        onChange={(next) => {
          saved = next;
          setValue(next);
        }}
      />
    );
  }
  const view = await dom.mount(<Scene />);
  const box = (label: string) => view.container.querySelector('[aria-label="' + label + '"]');
  try {
    expect(view.container.textContent).toContain("1 镜有配画依据");
    expect(view.container.textContent).not.toContain("待核对");
    await dom.click(box("核对烧录字幕"));
    expect(view.container.textContent).toContain("1 处字幕时码待核对");
    expect(view.container.textContent).toContain("画面 5 秒 · 原声 0 秒");
    await dom.click(box("绑定独立字幕"));
    const { timeline } = buildEdit(prepareReeditProject(blankProject(), saved, assets));
    expect(inspectCaptionSync(timeline)).toHaveLength(1);
    expect(timeline.tracks.find((t) => t.kind === "text")!.clips[0].host).toMatchObject({
      captionAudio: { assetId: "7", inMs: 0, outMs: 2000 },
    });
    await dom.click(box("核对烧录字幕"));
    expect(view.container.textContent).not.toContain("待核对");
    expect(saved.segments).toBe(manifest.segments);
    expect(manifest.linkSubtitlesToAudio).toBeUndefined();
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("工作室遇到旧草稿缺素材、损坏的方案或字幕超过原声区间时给出可读提示", async () => {
  const dom = await installDom();
  const { ReeditReview } = await import("@/pages/studio/reedit-review");
  const fail = () => {
    throw Error("不应修改无效方案");
  };
  const partial = {
    ...manifest,
    segments: [{ ...manifest.segments[0], decision: undefined }],
    audio: { ...manifest.audio!, sourceEndMs: 1000 },
  };
  const view = await dom.mount(
    <>
      <ReeditReview manifest={manifest} assets={[]} locked={false} onChange={fail} />
      <ReeditReview
        manifest={{ ...manifest, sourceFrameRate: 30, segments: [] }}
        assets={assets}
        locked={false}
        onChange={fail}
      />
      <ReeditReview manifest={partial} assets={assets} locked={false} onChange={fail} />
      <ReeditReview
        manifest={
          { ...manifest, sourceFrameRate: 30, segments: [null] } as unknown as ReeditManifest
        }
        assets={assets}
        locked={false}
        onChange={fail}
      />
    </>,
  );
  try {
    expect(view.container.textContent).toContain("重剪源片素材不存在");
    expect(view.container.textContent).toContain("没有有效镜头");
    await dom.click(view.container.querySelector('[aria-label="绑定独立字幕"]'));
    expect(view.container.textContent).toContain("绑定原声的字幕超出声音区间");
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("外置音频可声明为含环境声的混音，保留原始声音入出点", async () => {
  const dom = await installDom();
  const { ReeditReview } = await import("@/pages/studio/reedit-review");
  let saved: ReeditManifest | undefined;
  const other = { ...manifest, audio: { ...manifest.audio!, assetId: "9" } };
  const view = await dom.mount(
    <ReeditReview
      manifest={other}
      assets={[...assets, { ...assets[0], id: "9", kind: "audio" }]}
      locked={false}
      onChange={(v) => {
        saved = v;
      }}
    />,
  );
  try {
    await dom.click(view.container.querySelector('[aria-label="原声为混音"]'));
    expect(saved?.audio).toEqual({ ...other.audio, mixed: true });
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("源片声明帧率后提示入点取整，并可保持镜头时长修正", async () => {
  const dom = await installDom();
  const { ReeditReview } = await import("@/pages/studio/reedit-review");
  const frameTimed = {
    ...manifest,
    sourceFrameRate: 30,
    segments: [{ ...manifest.segments[0], sourceStartMs: 5001, sourceEndMs: 8001 }],
  } satisfies ReeditManifest;
  let saved = frameTimed;
  const view = await dom.mount(
    <ReeditReview
      manifest={frameTimed}
      assets={assets}
      locked={false}
      onChange={(next) => {
        saved = next;
      }}
    />,
  );
  try {
    expect(view.container.textContent).toContain("源片入点没有落在帧边界");
    await dom.click(view.container.querySelector('[aria-label="按源片帧时钟修正"]'));
    expect(saved.segments[0]).toMatchObject({ sourceStartMs: 5000, sourceEndMs: 8000 });
  } finally {
    await view.unmount();
    dom.restore();
  }
});
