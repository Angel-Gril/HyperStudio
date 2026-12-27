import { expect, test } from "bun:test";
import { installDom } from "@/tests/helpers/dom";
import { emptyTimeline, mainTrack, textClip } from "@/components/timeline-editor/model";
import { cutExportMessage } from "@/utils/canvas/cut-export";

test("导出状态区分普通导出、实测无规律和实际减少帧数", () => {
  expect(cutExportMessage()).toBe("成片已导出到画布");
  expect(cutExportMessage({ adjustedClips: 0, removedFrames: 0 })).toContain(
    "未发现可安全减少的规律重帧",
  );
  expect(cutExportMessage({ adjustedClips: 0, removedFrames: 0 })).toContain(
    "成片时长、声音和字幕时码保留",
  );
  expect(cutExportMessage({ adjustedClips: 3, removedFrames: 41 })).toContain(
    "3 个镜头共减少 41 帧",
  );
  expect(cutExportMessage({ adjustedClips: 3, removedFrames: 41 })).toContain(
    "成片时长、声音和字幕时码保留",
  );
});

test("仅主轨视频提供按次减少重帧，普通导出和对照锁定沿用原有操作", async () => {
  const dom = await installDom();
  const { CutExportActions } = await import("@/components/canvas-editor/cut-export-actions");
  const timeline = emptyTimeline();
  mainTrack(timeline).clips = [{ ...textClip(0), type: "video", outMs: 5000, text: null }];
  const modes: boolean[] = [];
  const onExport = (mode: boolean) => {
    modes.push(mode);
  };
  const mount = (busy = false, comparing = false) =>
    dom.mount(
      <CutExportActions
        timeline={timeline}
        busy={busy}
        comparing={comparing}
        onExport={onExport}
      />,
    );
  const button = (name: string) =>
    dom.win.document.body.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]');
  const view = await mount();
  try {
    await dom.click(view.container.querySelector("button"));
    expect(modes).toEqual([false]);
    await dom.click(button("其他导出方式"));
    await dom.flush(30);
    const option = dom.win.document.querySelector('[role="menuitem"]');
    expect(option?.textContent).toContain("减少规律重帧");
    await dom.click(option);
    expect(modes).toEqual([false, true]);
    await dom.click(view.container.querySelector("button"));
    expect(modes).toEqual([false, true, false]);
  } finally {
    await view.unmount();
  }
  try {
    for (const [busy, comparing] of [
      [true, false],
      [false, true],
    ]) {
      const locked = await mount(busy, comparing);
      try {
        expect(locked.container.querySelector("button")?.disabled).toBe(true);
        expect(button("其他导出方式")?.disabled).toBe(true);
      } finally {
        await locked.unmount();
      }
    }
    mainTrack(timeline).clips[0].type = "image";
    const still = await mount();
    try {
      expect(button("其他导出方式")).toBeNull();
      expect(still.container.textContent).toContain("导出到画布");
    } finally {
      await still.unmount();
    }
  } finally {
    dom.restore();
  }
});
