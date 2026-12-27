import { expect, spyOn, test } from "bun:test";
import { useEffect, useState } from "react";
import { installDom } from "@/tests/helpers/dom";
import type { CanvasNode } from "@/types";
import { CanvasReadOnlyProvider } from "@/utils/canvas/read-only";
import { clip } from "@/tests/components/timeline-editor/fixtures";

async function installTimelineDom() {
  const dom = await installDom();
  const previousRect = Object.getOwnPropertyDescriptor(globalThis, "DOMRect");
  Object.defineProperty(globalThis, "DOMRect", { value: dom.win.DOMRect, configurable: true });
  dom.win.HTMLMediaElement.prototype.pause = () => {};
  dom.win.HTMLMediaElement.prototype.load = () => {};
  return {
    ...dom,
    restore() {
      if (previousRect) Object.defineProperty(globalThis, "DOMRect", previousRect);
      else Reflect.deleteProperty(globalThis, "DOMRect");
      dom.restore();
    },
  };
}

test("流畅预览对同一视频只准备一次，画布、导出与独立音轨仍引用原素材", async () => {
  const dom = await installTimelineDom();
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack } = await import("@/components/timeline-editor/model");
  const { default: service } = await import("@/utils/requests/service");
  const { cutExportBody } = await import("@/api/canvas/cut-export");
  const timeline = emptyTimeline();
  const host = { assetId: "49", src: "/files/hd.mp4", durationMs: 196000 };
  mainTrack(timeline).clips = Array.from({ length: 49 }, (_, index) =>
    clip("picture-" + index, {
      startMs: index * 4000,
      inMs: index * 4000,
      outMs: (index + 1) * 4000,
      host,
    }),
  );
  timeline.tracks.find((t) => t.role === "voice")!.clips = [
    clip("voice", { type: "audio", host: { ...host, sourceMedia: "video" } }),
  ];
  const before = structuredClone(timeline);
  const exported = cutExportBody("cut", timeline, true);
  const post = spyOn(service, "post").mockResolvedValue({ status: "pending" });
  const get = spyOn(service, "get").mockResolvedValue({
    status: "ready",
    url: "/files/hd.mp4?v=preview",
  });
  const view = await dom.mount(
    <ReactFlowProvider>
      <CutWorkspace id="cut" timeline={timeline} active readOnly={false} />
    </ReactFlowProvider>,
  );
  const toggle = () =>
    view.container.querySelector<HTMLButtonElement>('button[aria-label="流畅预览"]');
  const image = () =>
    view.container.querySelector('[data-tour="preview"] video')?.getAttribute("src");
  try {
    expect(post).not.toHaveBeenCalled();
    expect(image()).toBe("/files/hd.mp4");
    expect(toggle()).not.toBeNull();
    await dom.click(toggle());
    const deadline = Date.now() + 5000;
    while (image() === "/files/hd.mp4" && Date.now() < deadline) await dom.flush(40);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe("/assets/49/edit-preview");
    expect(get).toHaveBeenCalledTimes(1);
    expect(image()).toBe("/files/hd.mp4?v=preview");
    expect(view.container.querySelector('[data-tour="preview"] audio')?.getAttribute("src")).toBe(
      "/files/hd.mp4",
    );
    expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
    await dom.click(toggle());
    expect(image()).toBe("/files/hd.mp4");
    post.mockResolvedValueOnce({ status: "ready", url: "/files/hd.mp4?v=preview" });
    await dom.click(toggle());
    await dom.flush(40);
    expect(image()).toBe("/files/hd.mp4?v=preview");
    await dom.act(() => {
      view.container
        .querySelector('[data-tour="preview"] video')
        ?.dispatchEvent(new dom.win.Event("error"));
    });
    expect(image()).toBe("/files/hd.mp4");
    expect(toggle()?.getAttribute("aria-pressed")).toBe("false");
    expect(timeline).toEqual(before);
    expect(cutExportBody("cut", timeline, true)).toEqual(exported);
  } finally {
    post.mockRestore();
    get.mockRestore();
    await view.unmount();
    dom.restore();
  }
}, 15000);

test("关闭流畅预览会取消等待，迟到的结果不会换掉画面，转码失败可以重试", async () => {
  const dom = await installTimelineDom();
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack } = await import("@/components/timeline-editor/model");
  const { default: service } = await import("@/utils/requests/service");
  const timeline = emptyTimeline();
  mainTrack(timeline).clips = [clip("picture", { host: { assetId: "8", src: "/files/main.mp4" } })];
  let finish!: (value: unknown) => void;
  const late = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  const ready = { status: "ready", url: "/files/main.mp4?v=preview" };
  const post = spyOn(service, "post")
    .mockReturnValueOnce(late)
    .mockResolvedValueOnce({ status: "failed" })
    .mockResolvedValue(ready);
  const view = await dom.mount(
    <ReactFlowProvider>
      <CutWorkspace id="cut" timeline={timeline} active readOnly={false} />
    </ReactFlowProvider>,
  );
  const button = () =>
    view.container.querySelector<HTMLButtonElement>('button[aria-label="流畅预览"]');
  const src = () =>
    view.container.querySelector('[data-tour="preview"] video')?.getAttribute("src");
  try {
    expect(button()).not.toBeNull();
    await dom.click(button());
    await dom.click(button());
    expect(post.mock.calls[0][2]?.signal?.aborted).toBe(true);
    await dom.act(async () => finish(ready));
    expect(src()).toBe("/files/main.mp4");
    await dom.click(button());
    await dom.flush(25);
    expect(button()?.getAttribute("aria-pressed")).toBe("false");
    expect(src()).toBe("/files/main.mp4");
    await dom.click(button());
    await dom.flush(25);
    expect(src()).toBe(ready.url);
  } finally {
    post.mockRestore();
    await view.unmount();
    dom.restore();
  }
}, 15000);

test("纯音频草稿从节点直接进入时间线，返回后显示原时长", async () => {
  const dom = await installTimelineDom();
  try {
    const { ReactFlowProvider } = await import("@xyflow/react");
    const { CutEditorProvider } = await import("@/components/canvas-editor/cut-editor");
    const { CutCanvasNode } = await import("@/components/canvas-editor/cut-node");
    const { emptyTimeline, textClip } = await import("@/components/timeline-editor/model");
    const timeline = emptyTimeline();
    timeline.tracks[3].clips = [{ ...textClip(0), type: "audio", outMs: 18000, text: null }];
    const data = { kind: "cut", label: "声音剪辑", timeline } as const;
    let showCard: (visible: boolean) => void = () => {};
    function Scene() {
      const [visible, setVisible] = useState(true);
      useEffect(() => {
        showCard = setVisible;
      }, []);
      return visible ? <CutCanvasNode id="cut1" data={data} /> : null;
    }
    const view = await dom.mount(
      <ReactFlowProvider
        initialNodes={[{ id: "cut1", type: "canvas", position: { x: 0, y: 0 }, data }]}
      >
        <CanvasReadOnlyProvider value>
          <CutEditorProvider>
            <Scene />
          </CutEditorProvider>
        </CanvasReadOnlyProvider>
      </ReactFlowProvider>,
    );
    try {
      expect(view.container.textContent).toContain("纯音频");
      expect(view.container.textContent).toContain("1 个片段 · 00:18");
      const enter = view.container.querySelector("button");
      expect(enter?.textContent).toBe("进入剪辑台");
      expect(enter?.querySelector("svg")).toBeNull();
      await dom.click(enter);
      const body = dom.win.document.body;
      const deadline = Date.now() + 3000;
      while (!body.textContent.includes("已连接素材") && Date.now() < deadline) await dom.flush(25);
      expect(body.querySelector("[data-cut-editor]")?.textContent).toContain("已连接素材");
      expect(body.querySelector('button[aria-label="流畅预览"]')).toBeNull();
      await dom.act(async () => showCard(false));
      expect(view.container.textContent).not.toContain("进入剪辑台");
      expect(body.querySelector("[data-cut-editor]")?.textContent).toContain("已连接素材");
      await dom.click(
        [...body.querySelectorAll("button")].find((b) => b.textContent === "返回画布"),
      );
      const closeDeadline = Date.now() + 3000;
      while (body.querySelector("[data-cut-editor]") && Date.now() < closeDeadline)
        await dom.flush(25);
      expect(body.querySelector("[data-cut-editor]")).toBeNull();
      await dom.act(async () => showCard(true));
      expect(view.container.textContent).toContain("1 个片段 · 00:18");
    } finally {
      await view.unmount();
    }
  } finally {
    dom.restore();
  }
});

test("剪法对照预览不写画布，采用后能一次撤销、重做、保存并按采用的出点导出", async () => {
  const dom = await installTimelineDom();
  dom.win.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const { ReactFlowProvider, useNodesData } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack } = await import("@/components/timeline-editor/model");
  const { serializeGraph, deserializeGraph } = await import("@/utils/canvas/canvas-persistence");
  const { cutExportBody } = await import("@/api/canvas/cut-export");
  const initial = emptyTimeline();
  mainTrack(initial).clips = [
    clip("last", {
      outMs: 4000,
      ref: null,
      host: { assetId: "10", label: "原素材", durationMs: 8000, src: "/files/ten.mp4" },
    }),
  ];
  initial.tracks.find((t) => t.role === "voice")!.clips = [
    clip("v", {
      type: "audio",
      outMs: 3600,
      ref: null,
      host: { assetId: "11", durationMs: 3600, src: "/files/v.wav" },
    }),
  ];
  const node: CanvasNode = {
    id: "cut",
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "cut", label: "剪辑", timeline: initial },
  };
  let timeline = initial;
  function Scene() {
    const current = useNodesData<CanvasNode>(node.id)?.data.timeline ?? initial;
    useEffect(() => {
      timeline = current;
    }, [current]);
    return <CutWorkspace id={node.id} timeline={current} active readOnly={false} />;
  }
  const view = await dom.mount(
    <ReactFlowProvider defaultNodes={[node]}>
      <Scene />
    </ReactFlowProvider>,
  );
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === label || b.textContent === label,
    );
  const last = () => mainTrack(timeline).clips.at(-1)!;
  try {
    expect(button("剪法对照")).toBeDefined();
    await dom.click(button("剪法对照"));
    expect(view.container.textContent).toContain("0.4 秒");
    await dom.type(view.container.querySelector('[aria-label="增加时长（秒）"]'), "1.75");
    await dom.type(view.container.querySelector('[aria-label="本片取舍"]'), "等风声落下");
    await dom.click(button("回看提案 B"));
    expect(button("应用 B")?.disabled).toBe(false);
    expect(last().outMs).toBe(4000);
    await dom.click(button("回看原剪 A"));
    expect(last().outMs).toBe(4000);
    await dom.click(button("回看提案 B"));
    await dom.click(button("应用 B"));
    expect(last().outMs).toBe(5750);
    expect(last().host).toMatchObject({ endingDecision: { reason: "等风声落下" } });
    await dom.click(button("撤销"));
    expect(timeline).toEqual(initial);
    await dom.click(button("重做"));
    const saved = serializeGraph([{ ...node, data: { ...node.data, timeline } }], [], {
      x: 0,
      y: 0,
      zoom: 1,
    });
    const restored = deserializeGraph(JSON.parse(JSON.stringify(saved))).nodes[0] as CanvasNode;
    expect(restored.data.timeline).toEqual(timeline);
    const output = cutExportBody(node.id, restored.data.timeline!);
    expect(output.tracks.find((t) => t.kind === "main")!.clips[0].out_ms).toBe(5750);
    expect(JSON.stringify(output)).not.toContain("等风声落下");
    await dom.click(button("剪法对照"));
    expect(view.container.textContent).toContain("等风声落下");
    await dom.click(button("保留原剪"));
    expect(last().outMs).toBe(5750);
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("从另一剪辑换算节奏，接镜与可选的续音共用一次回看、应用和撤销", async () => {
  const dom = await installTimelineDom();
  dom.win.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const { ReactFlowProvider, useNodesData } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack } = await import("@/components/timeline-editor/model");
  function cut(id: string, length: number, voiceEnd: number): CanvasNode {
    const timeline = emptyTimeline();
    const source = { assetId: id, label: id, durationMs: 8000, src: "/files/" + id + ".mp4" };
    mainTrack(timeline).clips = [
      clip("first", { outMs: length, ref: null, host: source }),
      clip("last", {
        startMs: length,
        outMs: length,
        ref: null,
        host: { ...source, assetId: id + "-end", durationMs: length },
      }),
    ];
    timeline.tracks.find((t) => t.role === "voice")!.clips = [
      clip("line", {
        type: "audio",
        ref: null,
        outMs: voiceEnd,
        host: { ...source, src: "/voice.wav" },
      }),
    ];
    timeline.tracks.find((t) => t.role === "music")!.clips = [
      clip("bed", {
        type: "audio",
        ref: null,
        outMs: length * 2,
        host: { ...source, src: "/music.wav" },
      }),
    ];
    return {
      id,
      type: "canvas",
      position: { x: 0, y: 0 },
      data: { kind: "cut", label: id, timeline },
    };
  }
  const original = cut("edit", 2000, 3500);
  const reference = cut("ref", 4000, 4000);
  let timeline = original.data.timeline!;
  function Scene() {
    const current = useNodesData<CanvasNode>(original.id)!.data.timeline!;
    useEffect(() => {
      timeline = current;
    }, [current]);
    return <CutWorkspace id={original.id} timeline={current} active readOnly={false} />;
  }
  const view = await dom.mount(
    <ReactFlowProvider defaultNodes={[original, reference]}>
      <Scene />
    </ReactFlowProvider>,
  );
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === label || b.textContent === label,
    );
  const choose = (label: string, value: string) =>
    dom.act(async () => {
      const select = view.container.querySelector<HTMLSelectElement>(
        'select[aria-label="' + label + '"]',
      )!;
      select.value = value;
      select.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
    });
  try {
    await dom.click(button("剪法对照"));
    await choose("学习参考", "cut-ref");
    await dom.click(button("按本片节奏增加 1.5 秒"));
    await choose("补镜素材", "edit");
    await dom.type(view.container.querySelector('[aria-label="源入点（秒）"]'), "3");
    await dom.type(view.container.querySelector('[aria-label="适用条件"]'), "结尾需要看清环境");
    const audio = view.container.querySelector('[aria-label="延续配乐与环境声"]');
    expect(audio?.getAttribute("aria-checked")).toBe("true");
    await dom.click(button("回看提案 B"));
    await dom.click(audio);
    expect(button("应用 B")?.disabled).toBe(true);
    expect(view.container.textContent).toContain("配乐先结束 1.5 秒");
    await dom.click(audio);
    expect(view.container.textContent).not.toContain("配乐先结束");
    await dom.click(button("回看提案 B"));
    await dom.click(button("应用 B"));
    expect(mainTrack(timeline).clips.at(-1)).toMatchObject({
      muted: true,
      inMs: 3000,
      outMs: 4500,
      startMs: 4000,
      host: {
        assetId: "edit",
        endingDecision: {
          condition: "结尾需要看清环境",
          reference: expect.stringContaining("ref"),
        },
      },
    });
    expect(timeline.tracks.find((t) => t.role === "music")!.clips[0].outMs).toBe(5500);
    expect(timeline.tracks.find((t) => t.role === "voice")).toEqual(
      original.data.timeline!.tracks.find((t) => t.role === "voice"),
    );
    await dom.click(button("撤销"));
    expect(timeline).toEqual(original.data.timeline!);
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("按参考句内切点局部配画，锁定的配音和字幕可完整撤销，参考改变后旧试剪失效", async () => {
  const dom = await installTimelineDom();
  dom.win.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const { ReactFlowProvider, useNodesData, useReactFlow } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack, textClip } = await import("@/components/timeline-editor/model");
  const scene = (id: string, length: number, cut: number): CanvasNode => {
    const timeline = emptyTimeline();
    mainTrack(timeline).clips = [
      clip("old", {
        ref: null,
        muted: true,
        outMs: cut,
        host: { assetId: "11", durationMs: cut, label: "一处山谷", src: "/main.mp4" },
      }),
      clip("new", {
        ref: null,
        startMs: cut,
        muted: true,
        outMs: 4000,
        host: { assetId: "12", durationMs: 6000, label: "出现飞鱼", src: "/new.mp4" },
      }),
    ];
    const voice = timeline.tracks.find((t) => t.role === "voice")!;
    voice.locked = true;
    voice.clips = [
      clip("line", {
        ref: null,
        type: "audio",
        outMs: length,
        host: { assetId: "13", durationMs: length, label: "它终于出现", src: "/voice.wav" },
      }),
    ];
    const caption = timeline.tracks.find((t) => t.kind === "text")!;
    caption.clips = [textClip(1800)];
    caption.locked = true;
    return {
      id,
      type: "canvas",
      position: { x: 0, y: 0 },
      data: { kind: "cut", label: id, timeline },
    };
  };
  const node = scene("target", 6000, 5600);
  const ref = scene("example", 4000, 1400);
  let timeline = node.data.timeline!;
  function Scene() {
    const { updateNodeData } = useReactFlow<CanvasNode>();
    const current = useNodesData<CanvasNode>(node.id)!.data.timeline!;
    useEffect(() => {
      timeline = current;
    }, [current]);
    return (
      <>
        <button
          type="button"
          data-other
          onClick={() =>
            updateNodeData(ref.id, { timeline: scene(ref.id, 4000, 1600).data.timeline })
          }
        />
        <CutWorkspace id={node.id} timeline={current} active readOnly={false} />
      </>
    );
  }
  const view = await dom.mount(
    <ReactFlowProvider defaultNodes={[node, ref]}>
      <Scene />
    </ReactFlowProvider>,
  );
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === label || b.textContent === label,
    );
  const choose = (label: string, value: string) =>
    dom.act(async () => {
      const select = view.container.querySelector<HTMLSelectElement>(
        'select[aria-label="' + label + '"]',
      )!;
      select.value = value;
      select.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
    });
  try {
    await dom.click(button("剪法对照"));
    await dom.click(button("配音配画"));
    expect(view.container.textContent).toContain("它终于出现");
    await choose("参考剪辑", "cut-example");
    const subtitle = node.data.timeline!.tracks.find((t) => t.kind === "text")!.clips[0];
    await choose("字幕定位", subtitle.id);
    expect(view.container.textContent).toContain("原声源区间 1.8 秒 → 3.8 秒");
    await dom.click(button("参考切点 2.5 秒作为终点"));
    expect(
      view.container.querySelector<HTMLInputElement>('[aria-label="画面起点（秒）"]')?.value,
    ).toBe("1.8");
    expect(
      view.container.querySelector<HTMLInputElement>('[aria-label="画面终点（秒）"]')?.value,
    ).toBe("2.5");
    await dom.click(button("参考切点 2.5 秒"));
    expect(
      view.container.querySelector<HTMLInputElement>('[aria-label="画面起点（秒）"]')?.value,
    ).toBe("2.5");
    expect(
      view.container.querySelector<HTMLInputElement>('[aria-label="画面终点（秒）"]')?.value,
    ).toBe("3.8");
    await choose("字幕定位", "");
    await dom.click(button("参考切点 2.1 秒"));
    await dom.type(view.container.querySelector('[aria-label="配画内容"]'), "飞鱼");
    await dom.click(button("选用 出现飞鱼"));
    await dom.click(button("回看提案 B"));
    expect(button("应用 B")?.disabled).toBe(false);
    expect(timeline).toEqual(node.data.timeline!);
    await dom.click(view.container.querySelector("[data-other]"));
    expect(button("应用 B")?.disabled).toBe(true);
    await dom.click(button("参考切点 2.4 秒"));
    await dom.type(view.container.querySelector('[aria-label="本片取舍"]'), "等解说给出线索");
    await dom.click(button("回看提案 B"));
    await dom.click(button("应用 B"));
    const shots = mainTrack(timeline).clips;
    expect(shots.map((c) => c.startMs)).toEqual([0, 2400, 5600]);
    expect(shots[1]).toMatchObject({
      muted: true,
      outMs: 3200,
      host: {
        assetId: "12",
        pictureDecision: {
          reason: "等解说给出线索",
          reference: expect.stringContaining("example"),
        },
      },
    });
    expect(timeline.tracks.filter((t) => t.kind !== "main")).toEqual(
      node.data.timeline!.tracks.filter((t) => t.kind !== "main"),
    );
    await dom.click(button("撤销"));
    expect(timeline).toEqual(node.data.timeline!);
    await dom.click(button("重做"));
    expect(mainTrack(timeline).clips).toEqual(shots);
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("参考视频实测切点可排除、回看、在句内换算。换片后不沿用旧证据，补镜排除当前参考", async () => {
  const dom = await installTimelineDom();
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack } = await import("@/components/timeline-editor/model");
  const { default: service } = await import("@/utils/requests/service");
  const timeline = emptyTimeline();
  mainTrack(timeline).clips = ["11", "12"].map((id, i) =>
    clip(id, {
      muted: true,
      ref: null,
      startMs: 3000 * i,
      outMs: 3000,
      host: { assetId: id, label: id, durationMs: 10000, src: "/" + id + ".mp4" },
    }),
  );
  timeline.tracks.find((t) => t.role === "voice")!.clips = [
    clip("line", {
      type: "audio",
      outMs: 5500,
      ref: null,
      host: { assetId: "13", src: "/narration.wav", label: "旁白", durationMs: 5500 },
    }),
  ];
  const node: CanvasNode = {
    id: "cut",
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "cut", label: "本片", timeline },
  };
  const references: CanvasNode[] = ["30", "31", "32"].map((id) => ({
    id,
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "video", assetId: id, src: "/" + id + ".mp4", label: "参考" + id },
  }));
  const post = spyOn(service, "post").mockResolvedValue({ job_id: "17" });
  const get = spyOn(service, "get")
    .mockResolvedValueOnce({
      status: "succeeded",
      result: { asset_id: "30", duration_ms: 12000, cuts_ms: [1000, 2000, 7000], black_ms: [7000] },
    })
    .mockRejectedValueOnce(new Error("reference inspection expired"))
    .mockResolvedValueOnce({
      status: "succeeded",
      result: { asset_id: "31", duration_ms: 12000, cuts_ms: [1100, 2200, 7100], black_ms: [] },
    });
  const view = await dom.mount(
    <ReactFlowProvider
      defaultNodes={[node, ...references]}
      defaultEdges={references
        .slice(0, 1)
        .map(({ id }) => ({ id: "e" + id, source: id, target: node.id }))}
    >
      <CutWorkspace id={node.id} timeline={timeline} active readOnly={false} />
    </ReactFlowProvider>,
  );
  const panel = () => view.container.querySelector('section[aria-label="剪法对照"]')!;
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (b) => b.textContent === label || b.getAttribute("aria-label") === label,
    );
  const choose = (label: string, value: string) =>
    dom.act(async () => {
      const field = panel().querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')!;
      field.value = value;
      field.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
    });
  const loadPlayer = async () => {
    const player = panel().querySelector("video")!;
    Object.defineProperty(player, "duration", { value: 12, configurable: true });
    await dom.act(async () => {
      player.dispatchEvent(new dom.win.Event("loadedmetadata", { bubbles: true }));
    });
    return player;
  };
  try {
    await dom.click(button("剪法对照"));
    await choose("学习参考", "video-30");
    const player = await loadPlayer();
    player.currentTime = 11;
    await dom.click(button("标记参考片落句"));
    expect(button("按实测值增加 0.5 秒")).toBeDefined();
    await dom.click(button("检测切点"));
    await dom.flush();
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
      "/studio/jobs",
      { action: "inspect_reference", reference_id: 30 },
    ]);
    expect(button("按本片节奏增加 2.5 秒")).toBeDefined();
    expect(panel().querySelector('option[value="7000"]')?.textContent).toContain("过黑");
    await choose("候选切点", "1000");
    expect(player.currentTime).toBeCloseTo(1, 1);
    await dom.click(button("排除此点"));
    expect(button("按本片节奏增加 0.357 秒")).toBeDefined();
    await dom.click(button("恢复此点"));
    expect(button("按本片节奏增加 2.5 秒")).toBeDefined();
    await dom.click(button("配音配画"));
    const ref = await loadPlayer();
    ref.currentTime = 1;
    await dom.click(button("标记参考句首"));
    ref.currentTime = 5;
    await dom.click(button("标记参考句尾"));
    const candidates = panel().querySelector<HTMLSelectElement>('[aria-label="候选切点"]')!;
    expect([...candidates.options].map((o) => o.value).filter(Boolean)).toEqual(["2000"]);
    await choose("候选切点", "2000");
    await dom.click(button("用作切点"));
    await dom.click(button("参考切点 1.375 秒"));
    expect(panel().querySelector<HTMLInputElement>('[aria-label="画面起点（秒）"]')?.value).toBe(
      "1.375",
    );
    expect(panel().querySelector('[aria-label="补镜素材"]')?.textContent).not.toContain("参考30");
    await choose("参考剪辑", "video-31");
    expect(panel().querySelector('[aria-label="参考剪辑"]')?.textContent).toContain("参考32");
    expect(panel().querySelector('[aria-label="补镜素材"]')?.textContent).not.toContain("参考32");
    expect(panel().querySelector('[aria-label="候选切点"]')).toBeNull();
    expect(button("参考切点 1.375 秒")).toBeUndefined();
    await loadPlayer();
    await dom.click(button("检测切点"));
    await dom.flush();
    expect(panel().textContent).toContain("读取切点失败");
    await dom.click(button("重试检测"));
    await dom.flush();
    expect(panel().querySelector('[aria-label="候选切点"]')).toBeDefined();
    expect(post).toHaveBeenCalledTimes(3);
    expect(get).toHaveBeenCalledTimes(3);
  } finally {
    post.mockRestore();
    get.mockRestore();
    await view.unmount();
    dom.restore();
  }
});

test("保存有条件的剪法后可在另一画布读取，按新片镜长和落句换算，原片不跟进补镜", async () => {
  const dom = await installTimelineDom();
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack } = await import("@/components/timeline-editor/model");
  const { default: service } = await import("@/utils/requests/service");
  const scene = (id: string, length: number, gap: number): CanvasNode => {
    const timeline = emptyTimeline();
    mainTrack(timeline).clips = [0, 1].map((i) =>
      clip(id + i, {
        ref: null,
        muted: true,
        startMs: i * length,
        outMs: length,
        host: { assetId: id + i, src: "/" + id + i + ".mp4", label: id + i, durationMs: 12000 },
      }),
    );
    timeline.tracks.find((t) => t.role === "voice")!.clips = [
      clip("voice", {
        type: "audio",
        ref: null,
        outMs: 2 * length - gap,
        host: { assetId: "99", src: "/track.wav" },
      }),
    ];
    return {
      id,
      type: "canvas",
      position: { x: 0, y: 0 },
      data: { kind: "cut", label: id, timeline },
    };
  };
  const mount = (source: CanvasNode, others: CanvasNode[]) =>
    dom.mount(
      <ReactFlowProvider defaultNodes={[source, ...others]}>
        <CutWorkspace id={source.id} timeline={source.data.timeline!} active readOnly={false} />
      </ReactFlowProvider>,
    );
  let view = await mount(scene("1", 3000, 0), [scene("2", 4000, 2000)]);
  const button = (name: string) =>
    [...view.container.querySelectorAll("button")].find(
      (b) => b.textContent === name || b.getAttribute("aria-label") === name,
    );
  const choose = (value: string) =>
    dom.act(async () => {
      const select = view.container.querySelector<HTMLSelectElement>(
        'select[aria-label="学习参考"]',
      )!;
      select.value = value;
      select.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
    });
  const type = (name: string, value: string) =>
    dom.type(view.container.querySelector('[aria-label="' + name + '"]'), value);
  const post = spyOn(service, "post").mockImplementation(async (_url, data) => ({
    ...(data as object),
    id: "42",
    revision: 1,
  }));
  const get = spyOn(service, "get");
  try {
    await dom.click(button("剪法对照"));
    await choose("cut-2");
    await dom.click(button("保存为剪法"));
    await type("剪法名称", "落句与余韵");
    await type("何时适用", "动作已结束，环境仍有细节");
    await type("建议做法", "按镜长留一点空白");
    await type("何时放弃", "下一段旁白已进入");
    await dom.click(button("存入剪法库"));
    await dom.flush();
    expect(post).toHaveBeenCalledTimes(1);
    const saved = post.mock.calls[0]![1] as { data: { body: string } };
    expect(post.mock.calls[0]![0]).toBe("/studio/library");
    expect(saved).toMatchObject({
      kind: "playbook",
      title: "落句与余韵",
      data: {
        assets: [],
        cutMethod: {
          condition: "动作已结束，环境仍有细节",
          examples: [{ kind: "ending", beatMs: 4000, voiceEndMs: 6000, endMs: 8000 }],
        },
      },
    });
    expect(saved.data.body).not.toContain("4000");
    expect(view.container.textContent).toContain("已存入剪法库");
    expect(button("应用 B")?.disabled).toBe(true);
    await view.unmount();
    get.mockResolvedValue({
      items: [
        { ...saved, id: "42", revision: 1 },
        {
          id: "3",
          title: "旧版",
          kind: "playbook",
          revision: 3,
          data: { body: "先让观众看清动作" },
        },
      ],
    });
    view = await mount(scene("3", 2000, 400), []);
    await dom.click(button("剪法对照"));
    await dom.click(button("读取剪法库"));
    await dom.flush();
    await choose("method-42");
    expect(view.container.textContent).toContain("下一段旁白已进入");
    expect(button("按本片节奏增加 0.6 秒")).toBeDefined();
    await choose("method-3");
    expect(view.container.textContent).toContain("先让观众看清动作");
    expect(button("按本片节奏增加 0.6 秒")).toBeUndefined();
  } finally {
    post.mockRestore();
    get.mockRestore();
    await view.unmount();
    dom.restore();
  }
});

test("长混音按字幕定位时只在本句换算，不把整段声音当成一句", async () => {
  const dom = await installTimelineDom();
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack, textClip } = await import("@/components/timeline-editor/model");
  const makeScene = (id: string, long: boolean): CanvasNode => {
    const t = emptyTimeline();
    const length = long ? 180000 : 4000;
    const source = { assetId: "9", durationMs: 200000, src: "/s.mp4", label: "活动主体" };
    mainTrack(t).clips = [
      clip(id + "-1", { ref: null, host: source, muted: true, outMs: 2000 }),
      clip(id + "-2", {
        ref: null,
        host: source,
        muted: true,
        startMs: 2000,
        inMs: 4000,
        outMs: length + 2000,
      }),
    ];
    t.tracks.find((tr) => tr.role === "voice")!.clips = [
      clip("mix", {
        type: "audio",
        ref: null,
        outMs: length,
        host: {
          assetId: "8",
          src: "/mix.wav",
          durationMs: length,
          mixedAudio: true,
          label: "原片混音",
        },
      }),
    ];
    t.tracks.find((tr) => tr.kind === "text")!.clips = long
      ? [textClip(1000), textClip(90000)]
      : [textClip(1000)];
    return {
      id,
      type: "canvas",
      position: { x: 0, y: 0 },
      data: { kind: "cut", label: id, timeline: t },
    };
  };
  const current = makeScene("current", true);
  const timeline = current.data.timeline!;
  const other = makeScene("example", false);
  const view = await dom.mount(
    <ReactFlowProvider defaultNodes={[current, other]}>
      <CutWorkspace id={current.id} timeline={timeline} active readOnly={false} />
    </ReactFlowProvider>,
  );
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === label || b.textContent === label,
    );
  const choose = (label: string, value: string) =>
    dom.act(async () => {
      const el = view.container.querySelector<HTMLSelectElement>(
        'select[aria-label="' + label + '"]',
      )!;
      el.value = value;
      el.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
    });
  try {
    await dom.click(button("剪法对照"));
    await dom.click(button("配音配画"));
    await choose("参考剪辑", "cut-example");
    expect(!!button("参考切点 90 秒")).toBe(false);
    expect(view.container.textContent).toContain("先在「字幕定位」中选择一句");
    const caption = timeline.tracks.find((tr) => tr.kind === "text")!.clips[1];
    await choose("字幕定位", caption.id);
    expect(button("参考切点 91 秒")).toBeDefined();
    await dom.click(button("参考切点 91 秒"));
    expect(
      view.container.querySelector<HTMLInputElement>('[aria-label="画面起点（秒）"]')?.value,
    ).toBe("91");
    expect(mainTrack(timeline).clips[1].startMs).toBe(2000);
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("从字幕时码差异定位原镜，按原声回看 B，应用和撤销时重新检查", async () => {
  const dom = await installTimelineDom();
  dom.win.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const { ReactFlowProvider, useNodesData } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack } = await import("@/components/timeline-editor/model");
  const initial = emptyTimeline();
  const source = { assetId: "7", src: "/proxy.mp4", durationMs: 50000, label: "有字幕的画面" };
  mainTrack(initial).clips = [
    clip("open", { ref: null, host: source, muted: true, outMs: 30000 }),
    clip("risk", {
      ref: null,
      host: source,
      muted: true,
      startMs: 30000,
      inMs: 38000,
      outMs: 42000,
    }),
  ];
  initial.tracks.find((t) => t.role === "voice")!.clips = [
    clip("sound", {
      type: "audio",
      ref: null,
      outMs: 34000,
      host: {
        assetId: "9",
        src: "/original.mp4",
        durationMs: 50000,
        burnedSubtitleSourceId: "7",
        sourceMedia: "video",
      },
    }),
  ];
  const node: CanvasNode = {
    id: "cut",
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "cut", label: "剪辑", timeline: initial },
  };
  let timeline = initial;
  function Scene() {
    const current = useNodesData<CanvasNode>(node.id)?.data.timeline ?? initial;
    useEffect(() => {
      timeline = current;
    }, [current]);
    return <CutWorkspace id={node.id} timeline={current} active readOnly={false} />;
  }
  const view = await dom.mount(
    <ReactFlowProvider defaultNodes={[node]}>
      <Scene />
    </ReactFlowProvider>,
  );
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === label || b.textContent === label,
    );
  try {
    expect(view.container.textContent).toContain("1 处字幕时码待核对");
    expect(view.container.textContent).toContain("画面 38 秒 · 原声 30 秒");
    await dom.click(view.container.querySelector('summary[aria-label="核对字幕时码"]'));
    await dom.click(button("定位第 2 镜"));
    await dom.click(button("剪法对照"));
    expect(view.container.querySelector<HTMLSelectElement>('[aria-label="原剪镜头"]')?.value).toBe(
      "risk",
    );
    await dom.click(button("按原声时码选画面"));
    expect(
      view.container.querySelector<HTMLInputElement>('[aria-label="源入点（秒）"]')?.value,
    ).toBe("30");
    await dom.click(button("回看提案 B"));
    expect(timeline).toEqual(initial);
    await dom.click(button("应用 B"));
    expect(mainTrack(timeline).clips[1].inMs).toBe(30000);
    expect(view.container.textContent).not.toContain("字幕时码待核对");
    expect(timeline.tracks.find((t) => t.role === "voice")).toEqual(
      initial.tracks.find((t) => t.role === "voice"),
    );
    await dom.click(button("撤销"));
    expect(view.container.textContent).toContain("1 处字幕时码待核对");
    expect(timeline).toEqual(initial);
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("衔接试排只换选中的一组，换组清除旧预览和取舍，采用可撤销", async () => {
  const dom = await installTimelineDom();
  dom.win.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const { ReactFlowProvider, useNodesData } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline, mainTrack, textClip } = await import("@/components/timeline-editor/model");
  const initial = emptyTimeline();
  mainTrack(initial).clips = [1, 0, 2, 4, 3].map((n, i) =>
    clip("shot" + n, {
      startMs: i * 1000,
      inMs: n * 1000,
      outMs: (n + 1) * 1000,
      muted: true,
      ref: null,
      host: { assetId: "4", durationMs: 5000, src: "/clip.mp4", label: "镜头" + n },
    }),
  );
  const cue = textClip(0);
  cue.text = { ...cue.text!, text: "屋檐下传来响动", style: "subtitle" };
  initial.tracks[0].clips = [cue];
  const node: CanvasNode = {
    id: "cut",
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "cut", label: "剪辑", timeline: initial },
  };
  let timeline = initial;
  function Scene() {
    const current = useNodesData<CanvasNode>(node.id)?.data.timeline ?? initial;
    useEffect(() => {
      timeline = current;
    }, [current]);
    return <CutWorkspace id={node.id} timeline={current} active readOnly={false} />;
  }
  const view = await dom.mount(
    <ReactFlowProvider defaultNodes={[node]}>
      <Scene />
    </ReactFlowProvider>,
  );
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === label || b.textContent === label,
    );
  const field = () => view.container.querySelector<HTMLInputElement>('[aria-label="本片取舍"]')!;
  try {
    await dom.click(button("剪法对照"));
    await dom.click(button("镜头衔接"));
    const panel = () => view.container.querySelector('section[aria-label="剪法对照"]')!;
    expect(panel().textContent).toContain("2 → 1");
    expect(panel().textContent).toContain("屋檐下传来响动");
    await dom.type(field(), "让动作连起来");
    await dom.click(button("回看提案 B"));
    expect(button("应用 B")?.disabled).toBe(false);
    expect(timeline).toEqual(initial);
    const select = panel().querySelector<HTMLSelectElement>('[aria-label="衔接区间"]')!;
    expect(select.options).toHaveLength(2);
    await dom.act(async () => {
      select.selectedIndex = 1;
      select.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
    });
    expect(button("应用 B")?.disabled).toBe(true);
    expect(field().value).toBe("");
    expect(panel().textContent).toContain("5 → 4");
    expect(panel().textContent).not.toContain("屋檐下传来响动");
    await dom.type(field(), "追随视线");
    await dom.click(button("回看提案 B"));
    await dom.click(button("应用 B"));
    expect(mainTrack(timeline).clips.map((c) => c.id)).toEqual([
      "shot1",
      "shot0",
      "shot2",
      "shot3",
      "shot4",
    ]);
    expect(mainTrack(timeline).clips[3].host).toMatchObject({
      orderDecision: { reason: "追随视线", sequence: "5 → 4" },
    });
    await dom.click(button("撤销"));
    expect(timeline).toEqual(initial);
  } finally {
    await view.unmount();
    dom.restore();
  }
}, 15_000);

test("剪辑台收到远端时间线后，旧的撤销快照不能覆盖远端改动", async () => {
  const dom = await installTimelineDom();
  const { ReactFlowProvider, useNodesData, useStoreApi } = await import("@xyflow/react");
  const { default: CutWorkspace } = await import("@/components/canvas-editor/cut-workspace");
  const { emptyTimeline } = await import("@/components/timeline-editor/model");
  const initial = emptyTimeline();
  const node: CanvasNode = {
    id: "cut1",
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "cut", label: "剪辑", timeline: initial },
  };
  function Scene() {
    const store = useStoreApi<CanvasNode>();
    const current = useNodesData<CanvasNode>(node.id);
    const timeline = current?.data.timeline ?? initial;
    const receive = () => {
      store.getState().setNodes([
        {
          ...node,
          data: {
            ...node.data,
            timeline: {
              ...timeline,
              tracks: timeline.tracks.map((track) =>
                track.id === "voice1" ? { ...track, name: "远端配音" } : track,
              ),
            },
          },
        },
      ]);
    };
    return (
      <>
        <button type="button" onClick={receive} data-receive />
        <CutWorkspace id={node.id} timeline={timeline} active readOnly={false} />
      </>
    );
  }
  const view = await dom.mount(
    <ReactFlowProvider initialNodes={[node]}>
      <Scene />
    </ReactFlowProvider>,
  );
  try {
    const undo = view.container.querySelector<HTMLButtonElement>('button[aria-label="撤销"]')!;
    await dom.click(view.container.querySelector('button[aria-label="锁定"]'));
    expect(undo.disabled).toBe(false);
    await dom.click(view.container.querySelector("[data-receive]"));
    expect(view.container.textContent).toContain("远端配音");
    expect(undo.disabled).toBe(true);
  } finally {
    await view.unmount();
    dom.restore();
  }
});
