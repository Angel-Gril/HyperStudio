import { expect, mock, spyOn, test } from "bun:test";

import type { CanvasNode } from "@/types";
import { installDom, installStaticMotionDom } from "@/tests/helpers/dom";

test("视频备案清单默认只包含当前渠道未备案图片", async () => {
  const { getUnfiledVideoImages } = await import("@/components/canvas-editor/video-filing");
  const images = ["101", "102", "103", "104"].map((id) => ({ id, label: `图片 ${id}` }));
  const pending = getUnfiledVideoImages(images, {
    images: [
      { asset_id: "101", state: "active" },
      { asset_id: "102", state: "missing" },
      { asset_id: "103", state: "active" },
      { asset_id: "104", state: "missing" },
    ],
  });
  expect(pending.map((image) => image.id)).toEqual(["102", "104"]);
});

test("选区备案预检按不同素材分类并排除已备案、处理中及无结果项", async () => {
  const { selectionFilingSummary } = await import("@/utils/canvas/selection-media");
  const nodes = [
    { kind: "image", label: "待备案", assetId: "101", src: "/101.png" },
    { kind: "image", label: "重复引用", assetId: "101", src: "/101.png" },
    { kind: "image", label: "已备案", assetId: "102", src: "/102.png" },
    { kind: "image", label: "备案中", assetId: "103", src: "/103.png" },
    { kind: "image", label: "需处理", assetId: "104", src: "/104.png" },
    { kind: "image", label: "待出图" },
    { kind: "image", label: "生成中", status: "running" },
    { kind: "video", label: "视频素材", assetId: "105", src: "/105.mp4" },
  ] as never[];
  const result = selectionFilingSummary(
    nodes,
    new Map([
      ["102", "active"],
      ["103", "pending"],
      ["104", "attention"],
    ]),
  );
  expect(result).toEqual({
    assetIds: ["101"],
    unfiled: 1,
    active: 1,
    inProgress: 1,
    attention: 1,
    unknown: 0,
    checking: 0,
    noResult: 1,
    generating: 1,
    duplicates: 1,
    total: 4,
  });
});

test.each([
  { summaries: null, field: "checking", count: 1 },
  { summaries: "unavailable", field: "unknown", count: 1 },
])("选区备案预检在状态$字段不可用时不误报未备案", async ({ summaries, field, count }) => {
  const { selectionFilingSummary } = await import("@/utils/canvas/selection-media");
  const result = selectionFilingSummary(
    [{ kind: "image", label: "图片", assetId: "101", src: "/101.png" }] as never[],
    summaries as never,
  );
  expect(result.unfiled).toBe(0);
  expect(result[field as "checking" | "unknown"]).toBe(count);
  expect(result.assetIds).toEqual([]);
});

test("未选中图片在标题旁显示备案状态：没记录只在连到支持备案的视频节点时显示，缩小后保留图标", async () => {
  const dom = await installStaticMotionDom();
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "Image", { configurable: true, value: dom.win.Image });
  const { ReactFlowProvider, useStoreApi } = await import("@xyflow/react");
  const { useState } = await import("react");
  const { CanvasFilingProvider } = await import("@/components/canvas-editor/canvas-filing");
  const { ImageCanvasNode } = await import("@/components/canvas-editor/video-node");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { useModelsStore } = await import("@/store/models");
  const { default: service } = await import("@/utils/requests/service");
  useModelsStore.setState({ byKind: {} });
  const asset = { id: 101, kind: "image", url: "/files/101.png" };
  let finishLoading: (value: never) => void = () => {};
  const request = spyOn(service, "get").mockImplementation(async (url) => {
    if (url === "/models")
      return [
        { key: "kling", kind: "video", label: "可灵" },
        { key: "seedance", kind: "video", label: "Seedance", supports_filing: true },
      ] as never;
    if (url !== "/virtual-humans") return [] as never;
    return new Promise<never>((resolve) => {
      finishLoading = resolve;
    });
  });
  const video = (id: string, model: string) => ({
    id,
    type: "canvas" as const,
    position: { x: 400, y: 0 },
    data: { kind: "video" as const, label: id, model },
  });
  const link = (id: string, source: string, target: string) => ({ id, source, target });
  function Example() {
    const [assetId, setAssetId] = useState("101");
    const store = useStoreApi();
    return (
      <>
        <button onClick={() => setAssetId("102")}>切换图片版本</button>
        <button onClick={() => setAssetId("101")}>切回已备案版本</button>
        <button onClick={() => store.setState({ transform: [0, 0, 0.45] })}>缩小</button>
        <button onClick={() => store.setState({ transform: [0, 0, 0.6] })}>缩放至 60%</button>
        <button onClick={() => store.setState({ transform: [0, 0, 0.65] })}>缩放至 65%</button>
        <ImageCanvasNode
          id="picture"
          data={{ kind: "image", label: "林夏主图", assetId, src: `/files/${assetId}.png` }}
        />
        <ImageCanvasNode id="empty" data={{ kind: "image", label: "空图片" }} />
        <ImageCanvasNode
          id="lonely"
          data={{ kind: "image", label: "没连线", assetId: "103", src: "/files/103.png" }}
        />
        <ImageCanvasNode
          id="kling-only"
          data={{ kind: "image", label: "只连可灵", assetId: "104", src: "/files/104.png" }}
        />
        <ImageCanvasNode
          id="default-model"
          data={{ kind: "image", label: "连默认模型", assetId: "105", src: "/files/105.png" }}
        />
      </>
    );
  }
  const view = await dom.mount(
    <ReactFlowProvider
      initialNodes={[
        video("to-seedance", "seedance"),
        video("to-kling", "kling"),
        { ...video("to-default", "seedance"), data: { kind: "video", label: "默认" } },
      ]}
      initialEdges={[
        link("e1", "picture", "to-seedance"),
        link("e2", "kling-only", "to-kling"),
        link("e3", "default-model", "to-default"),
      ]}
    >
      <TooltipProvider>
        <CanvasFilingProvider nodes={[]} locate={() => false}>
          <Example />
        </CanvasFilingProvider>
      </TooltipProvider>
    </ReactFlowProvider>,
  );
  const badge = (label: string) =>
    view.container.querySelector<HTMLElement>(`[aria-label="${label}"] [role="status"]`);
  const status = () => badge("林夏主图");
  const button = (text: string) =>
    [...view.container.querySelectorAll("button")].find((item) => item.textContent === text);
  try {
    expect(status()).toBeNull();
    await dom.act(() => {
      finishLoading({
        filing_ready: true,
        filing_channels: [{ key: "ark", site: "cn-beijing" }],
        items: [
          {
            id: "human-101",
            images: [
              {
                id: "image-101",
                asset,
                filings: [
                  { channel: "ark", site: "cn-beijing", status: "active" },
                  { channel: "byteplus", site: "intl", status: "failed" },
                ],
              },
            ],
          },
        ],
      } as never);
    });
    expect(status()?.previousElementSibling?.textContent).toBe("林夏主图");
    expect(status()?.textContent).toBe("已备案");
    expect(view.container.querySelector('[aria-label="空图片"] [role="status"]')).toBeNull();
    // 没有备案记录时只看相关性：没连线、只连不支持备案的模型都不出现，
    // 没选模型的视频节点按清单第一个模型（可灵）算，同样不出现
    expect(badge("没连线")).toBeNull();
    expect(badge("只连可灵")).toBeNull();
    expect(badge("连默认模型")).toBeNull();
    await dom.click(button("切换图片版本"));
    // 连到支持备案的视频节点：出现，但弱化成无边框提示
    expect(status()?.textContent).toBe("未备案");
    expect(status()?.dataset.state).toBe("missing");
    expect(status()?.className).not.toContain("border");
    // 弱化状态在低清档直接隐藏，不缩成图标
    await dom.click(button("缩小"));
    await dom.flush(300);
    expect(status()).toBeNull();
    await dom.click(button("切回已备案版本"));
    expect(status()?.querySelector("svg")).not.toBeNull();
    expect(status()?.querySelector(".sr-only")?.textContent).toBe("已备案");
    // 尺寸变量只写在徽标自己身上：写在画布根节点会被所有后代继承，
    // 每个缩放帧都要把整张画布几千个元素的样式重算一遍
    const carriers = () =>
      [...view.container.querySelectorAll<HTMLElement>("*")].filter((element) =>
        element.style.getPropertyValue("--filing-badge-compact-size"),
      );
    expect(carriers()).toEqual([status() as HTMLElement]);
    const compactSize = () => status()?.style.getPropertyValue("--filing-badge-compact-size");
    expect(compactSize()).toBe(`${16 / 0.45}px`);
    await dom.click(button("缩放至 60%"));
    await dom.flush(300);
    expect(status()?.querySelector(".sr-only")).not.toBeNull();
    expect(compactSize()).toBe(`${16 / 0.6}px`);
    expect(carriers()).toEqual([status() as HTMLElement]);
    await dom.click(button("缩放至 65%"));
    await dom.flush(300);
    expect(status()?.querySelector(".sr-only")).toBeNull();
  } finally {
    await view.unmount();
    request.mockRestore();
    useModelsStore.setState({ byKind: {} });
    if (originalImage) Object.defineProperty(globalThis, "Image", originalImage);
    else Reflect.deleteProperty(globalThis, "Image");
    dom.restore();
  }
});

test("选中图片的备案入口与标题使用相同的跨渠道状态", async () => {
  const dom = await installStaticMotionDom();
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "Image", { configurable: true, value: dom.win.Image });
  const { ReactFlow } = await import("@xyflow/react");
  const { CanvasFilingProvider } = await import("@/components/canvas-editor/canvas-filing");
  const { canvasNodeTypes } = await import("@/components/canvas-editor/renderers");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: service } = await import("@/utils/requests/service");
  const nodes: CanvasNode[] = [
    {
      id: "picture",
      type: "canvas",
      position: { x: 0, y: 0 },
      selected: true,
      data: { kind: "image", label: "林夏主图", assetId: "101", src: "/files/101.png" },
    },
  ];
  const request = spyOn(service, "get").mockImplementation(async (path) => {
    if (path !== "/virtual-humans") return [] as never;
    return {
      filing_ready: true,
      filing_channels: [{ key: "ark", site: "cn-beijing" }],
      items: [
        {
          id: "human-101",
          images: [
            {
              id: "image-101",
              asset: { id: 101, kind: "image", url: "/files/101.png" },
              filings: [
                { channel: "ark", site: "cn-beijing", status: "active" },
                { channel: "byteplus", site: "intl", status: "failed" },
              ],
            },
          ],
        },
      ],
    } as never;
  });
  const view = await dom.mount(
    <TooltipProvider>
      <CanvasFilingProvider nodes={nodes} locate={() => false}>
        <ReactFlow defaultNodes={nodes} nodeTypes={canvasNodeTypes} width={800} height={600} />
      </CanvasFilingProvider>
    </TooltipProvider>,
  );
  try {
    expect(
      view.container.querySelector('[aria-label="林夏主图"] [role="status"]')?.textContent,
    ).toBe("已备案");
    const entry = view.container.querySelector('[aria-label^="查看人像备案"]');
    expect(entry?.getAttribute("aria-label")).toBe("查看人像备案，已备案");
  } finally {
    await view.unmount();
    await dom.flush();
    request.mockRestore();
    if (originalImage) Object.defineProperty(globalThis, "Image", originalImage);
    else Reflect.deleteProperty(globalThis, "Image");
    dom.restore();
  }
});

test.each([
  { name: "打开弹窗并载入选中的当前图片", configured: true, secondImageSelected: true },
  { name: "没有配置备案渠道时隐藏入口", configured: false, secondImageSelected: true },
  { name: "单张有效图片也显示可备案数量", configured: true, secondImageSelected: false },
  {
    name: "混合已备案、失败与无结果时优先提示需要处理",
    configured: true,
    secondImageSelected: true,
    mixedStates: true,
  },
])("选区批量备案：$name", async ({ configured, secondImageSelected, mixedStates }) => {
  const dom = await installStaticMotionDom();
  const { ReactFlow } = await import("@xyflow/react");
  const { CanvasFilingProvider } = await import("@/components/canvas-editor/canvas-filing");
  const { SelectionToolbar } = await import("@/components/canvas-editor/selection-toolbar");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: service } = await import("@/utils/requests/service");
  const firstImage = {
    kind: "image",
    label: "首张图片",
    src: "/files/101.png",
    assetId: "101",
  } as const;
  const pictures: CanvasNode["data"][] = [
    firstImage,
    {
      ...firstImage,
      label: "第二张图片",
      activeOutputId: "current",
      outputs: [
        { id: "old", assetId: "104", src: "/files/104.png", mediaType: "image", createdAt: 0 },
        { id: "current", assetId: "102", src: "/files/102.png", mediaType: "image", createdAt: 1 },
      ],
    },
    { ...firstImage, label: "重复图片" },
    { kind: "video", label: "视频", src: "/files/103.mp4", assetId: "103" },
    { kind: "image", label: "空图片" },
  ];
  const nodes: CanvasNode[] = pictures.map((data, index) => ({
    id: `node-${index}`,
    type: "canvas",
    position: { x: 240 * index, y: 0 },
    data,
    selected: index !== 1 || secondImageSelected,
  }));
  const get = spyOn(service, "get").mockImplementation(async (path) => {
    if (path === "/virtual-humans") {
      return {
        items: mixedStates
          ? [
              {
                id: "human-selection",
                name: "选区角色",
                images: [101, 102].map((id) => ({
                  id: `image-${id}`,
                  asset: { id, kind: "image", url: `/files/${id}.png` },
                  filings: [
                    {
                      channel: "ark",
                      site: "cn-beijing",
                      status: id === 101 ? "active" : "failed",
                    },
                  ],
                })),
              },
            ]
          : [],
        filing_ready: configured,
        filing_channels: configured ? [{ key: "ark", site: "cn-beijing" }] : [],
      } as never;
    }
    const id = path.split("/").at(-1);
    return { id, kind: "image", url: `/files/${id}.png`, fileName: `${id}.png` } as never;
  });
  const view = await dom.mount(
    <TooltipProvider>
      <CanvasFilingProvider nodes={nodes} locate={() => false}>
        <ReactFlow
          defaultNodes={nodes}
          nodeTypes={{ canvas: () => null }}
          width={1200}
          height={600}
        >
          <SelectionToolbar onFanOut={() => {}} onGroup={() => {}} />
        </ReactFlow>
      </CanvasFilingProvider>
    </TooltipProvider>,
  );
  try {
    const toolbar = view.container.querySelector(".react-flow__node-toolbar");
    expect(toolbar).not.toBeNull();
    const entry = toolbar?.querySelector('button[aria-label^="批量备案"]');
    if (!configured) {
      expect(entry).toBeNull();
      return;
    }
    if (mixedStates) {
      expect(entry).toBeNull();
      const attention = toolbar?.querySelector('button[aria-label^="处理问题"]');
      expect(attention?.textContent).toBe("需处理 1");
      expect(attention?.getAttribute("aria-label")).toContain("已有渠道通过 1 张");
      await dom.click(attention);
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("需处理");
      expect(get.mock.calls.some(([path]) => path.startsWith("/assets/"))).toBe(false);
      return;
    }
    expect(entry).not.toBeNull();
    expect(entry?.getAttribute("aria-label")).toBe(
      secondImageSelected ? "批量备案 2 张" : "批量备案 1 张",
    );
    expect(entry?.textContent).toBe(secondImageSelected ? "待备 2" : "待备 1");
    expect(toolbar?.querySelectorAll('button[aria-label^="批量备案"]')).toHaveLength(1);
    await dom.click(entry);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(`已选 ${secondImageSelected ? 2 : 1} 张`);
    expect(get.mock.calls.flatMap(([path]) => (path.startsWith("/assets/") ? [path] : []))).toEqual(
      secondImageSelected ? ["/assets/101", "/assets/102"] : ["/assets/101"],
    );
  } finally {
    await view.unmount();
    get.mockRestore();
    dom.restore();
  }
});

test("首次读取失败时显示状态未知，重试成功后显示已备案并保留最后一次结果", async () => {
  const dom = await installStaticMotionDom();
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { CanvasFilingProvider, useCanvasFiling } =
    await import("@/components/canvas-editor/canvas-filing");
  const { ImageFilingBadge } = await import("@/components/canvas-editor/image-filing-badge");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { useModelsStore } = await import("@/store/models");
  const { default: service } = await import("@/utils/requests/service");
  useModelsStore.setState({ byKind: {} });
  const asset = { id: 101, kind: "image", url: "/files/101.png" };
  let fail = true;
  const get = spyOn(service, "get").mockImplementation(async (url) => {
    if (url === "/models")
      return [
        { key: "seedance", kind: "video", label: "Seedance", supports_filing: true },
      ] as never;
    if (url !== "/virtual-humans") return [] as never;
    if (fail) throw new Error("offline");
    return {
      filing_ready: true,
      filing_channels: [{ key: "ark", site: "cn-beijing" }],
      items: [{ id: "human-101", images: [{ id: "image-101", asset, status: "active" }] }],
    } as never;
  });
  function Reload() {
    const filing = useCanvasFiling();
    return <button onClick={() => filing?.show()}>刷新备案</button>;
  }
  const view = await dom.mount(
    <ReactFlowProvider
      initialNodes={[
        {
          id: "video",
          position: { x: 400, y: 0 },
          data: { kind: "video", label: "视频", model: "seedance" },
        },
      ]}
      initialEdges={[{ id: "edge", source: "picture", target: "video" }]}
    >
      <TooltipProvider>
        <ImageFilingBadge nodeId="picture" assetId="101" shortSide={324} />
        <CanvasFilingProvider nodes={[]} locate={() => false}>
          <ImageFilingBadge nodeId="picture" assetId="101" shortSide={324} />
          {/* 没连线的图片：读取失败也不提示状态未知 */}
          <ImageFilingBadge nodeId="lonely" assetId="102" shortSide={324} />
          <Reload />
        </CanvasFilingProvider>
      </TooltipProvider>
    </ReactFlowProvider>,
  );
  const status = () => view.container.querySelector('[role="status"]');
  const reload = () => dom.click(view.container.querySelector("button"));
  try {
    expect(view.container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(status()?.textContent).toBe("状态未知");
    fail = false;
    await reload();
    expect(status()?.textContent).toBe("已备案");
    fail = true;
    await reload();
    expect(status()?.textContent).toBe("已备案");
  } finally {
    await view.unmount();
    get.mockRestore();
    useModelsStore.setState({ byKind: {} });
    dom.restore();
  }
});

test("画布抽屉跨渠道统计与筛选一致，单图记录不沿用旧筛选", async () => {
  const dom = await installDom();
  const { CanvasFilingEntry, CanvasFilingProvider, useCanvasFiling } =
    await import("@/components/canvas-editor/canvas-filing");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: service } = await import("@/utils/requests/service");
  const nodes: CanvasNode[] = ["first", "copy", "pending"].map((id) => ({
    id,
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "image", label: id, assetId: id === "pending" ? "102" : "101" },
  }));
  const response = (asset: number, name: string, status: "active" | "failed") => ({
    id: `human-${asset}`,
    name,
    status,
    images: [
      {
        id: `image-${asset}`,
        status,
        error: "",
        asset: { id: asset, kind: "image", url: `/files/${asset}.png` },
        filings: [
          {
            channel: "ark",
            site: "cn-beijing",
            status,
            ...(status === "failed" && { error: "审核未通过，请换图" }),
          },
          ...(asset === 101
            ? [{ channel: "byteplus", site: "ap-southeast-1", status: "pending", phase: "paused" }]
            : []),
        ],
      },
    ],
  });
  const request = spyOn(service, "get").mockResolvedValue({
    filing_ready: true,
    filing_channels: [{ key: "ark", site: "cn-beijing" }],
    items: [
      response(101, "画布角色", "active"),
      response(102, "失败角色", "failed"),
      response(103, "其他画布", "active"),
    ],
  } as never);
  const locate = mock(() => true);
  function OpenImage() {
    const filing = useCanvasFiling();
    return <button onClick={() => filing?.show("102")}>查看失败图片记录</button>;
  }
  const view = await dom.mount(
    <TooltipProvider>
      <CanvasFilingProvider nodes={nodes} locate={locate}>
        <CanvasFilingEntry />
        <OpenImage />
      </CanvasFilingProvider>
    </TooltipProvider>,
  );
  const entry = () => view.container.querySelector('[aria-label="人像备案"]');
  const sheet = () => document.querySelector('[data-slot="sheet-content"][data-open]');
  const button = (text: string) =>
    [...(sheet()?.querySelectorAll("button") ?? [])].find(
      (item) => item.textContent?.trim() === text,
    );
  try {
    expect(entry()?.querySelector("svg")).not.toBeNull();
    expect(entry()?.textContent).toBe("");
    await dom.click(entry());
    expect(sheet()?.textContent).toContain("审核未通过，请换图");
    expect(sheet()?.textContent).not.toContain("图片状态与处理记录");
    // 打开抽屉时自动刷新，不再放手动刷新按钮
    expect(sheet()?.querySelector('button[aria-label="刷新备案状态"]')).toBeNull();
    // 状态只有一个分段：全部 / 需处理 / 进行中 / 已备案，数字跟在文字后面
    expect(button("全部2")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("进行中0")).toBeDefined();
    expect(button("需处理2")).toBeDefined();
    expect(button("已备案1")).toBeDefined();
    expect(sheet()?.querySelectorAll('[aria-label="备案状态概览"]')).toHaveLength(0);
    // 行内操作放在信息列里，和名称在同一个容器
    const handle = button("处理");
    expect(handle?.closest('[data-slot="filing-row-info"]')?.textContent).toContain("画布角色");
    await dom.click(button("需处理2"));
    expect(sheet()?.textContent).toContain("失败角色");
    expect(sheet()?.textContent).toContain("画布角色");
    expect(button("全部2")?.getAttribute("aria-pressed")).toBe("false");
    expect(button("需处理2")?.getAttribute("aria-pressed")).toBe("true");
    await dom.click(sheet()?.querySelector('[data-slot="sheet-close"]'));
    expect(sheet()).toBeNull();
    await dom.click(entry());
    await dom.click(button("已备案1"));
    expect(sheet()?.textContent).toContain("画布角色");
    expect(sheet()?.textContent).not.toContain("失败角色");
    expect(sheet()?.textContent).not.toContain("其他画布");
    const thumbnails = sheet()?.querySelectorAll('[aria-label="定位 画布角色 的图片"]');
    expect(thumbnails).toHaveLength(1);
    await dom.click(thumbnails?.[0]);
    expect(locate).toHaveBeenCalledWith("first");
    await dom.click(sheet()?.querySelector('[data-slot="sheet-close"]'));
    await dom.click(
      [...view.container.querySelectorAll("button")].find(
        (item) => item.textContent === "查看失败图片记录",
      ),
    );
    expect(sheet()?.textContent).toContain("失败角色");
    expect(sheet()?.textContent).not.toContain("画布角色");
    expect(button("全部1")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("需处理1")).toBeDefined();
    // 聚焦单图时数字只统计这一张，范围提示说明原因，点 × 回到整个画布
    expect(sheet()?.querySelector('[data-slot="filing-scope"]')?.textContent).toContain("仅看");
    await dom.click(sheet()?.querySelector('[aria-label="查看整个画布"]'));
    expect(sheet()?.querySelector('[data-slot="filing-scope"]')).toBeNull();
    expect(sheet()?.textContent).toContain("画布角色");
    expect(button("全部2")).toBeDefined();
  } finally {
    await view.unmount();
    request.mockRestore();
    dom.restore();
  }
});

test("确认提交自动打开批次，关闭后可回到该批次并同步最新结果", async () => {
  const dom = await installDom();
  const { CanvasFilingEntry, CanvasFilingProvider, useCanvasFiling } =
    await import("@/components/canvas-editor/canvas-filing");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: service } = await import("@/utils/requests/service");
  const asset = { id: 101, kind: "image", url: "/files/101.png", fileName: "画布角色.png" };
  const batch = {
    id: "canvas-batch",
    mode: "each",
    created_at: "2026-12-06T12:00:00Z",
    paused: false,
    items: [{ asset_id: "101", image_id: "image-101", name: "画布角色", state: "queued" }],
  };
  let currentBatch = batch;
  const get = spyOn(service, "get").mockImplementation(async (path) => {
    if (path === "/assets/101") return asset as never;
    if (path === "/virtual-human-filings/batches/canvas-batch") return currentBatch as never;
    return {
      items: [],
      filing_ready: true,
      filing_channels: [{ key: "ark", site: "cn-beijing" }],
    } as never;
  });
  const post = spyOn(service, "post").mockImplementation(async (path) =>
    path.endsWith("/preview")
      ? ([{ asset_id: "101", name: "画布角色", state: "ready" }] as never)
      : (batch as never),
  );
  const onAccepted = mock(() => {});
  const outside = mock(() => {});
  function Start() {
    const filing = useCanvasFiling();
    return <button onClick={() => filing?.start({ ids: ["101"], onAccepted })}>发起备案</button>;
  }
  const view = await dom.mount(
    <TooltipProvider>
      <CanvasFilingProvider nodes={[]} locate={() => false}>
        <CanvasFilingEntry />
        <Start />
        <button onClick={outside}>画布外部操作</button>
      </CanvasFilingProvider>
    </TooltipProvider>,
  );
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
  const sheet = () => document.querySelector('[data-slot="sheet-content"][data-open]');
  try {
    await dom.click(button("发起备案"));
    await dom.click(button("检查并预览"));
    await dom.click(button("提交 1 张"));
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(sheet()?.textContent).toContain("画布角色");
    expect(Boolean(document.querySelector('[data-slot="sheet-overlay"]'))).toBe(false);
    // 和任务历史一样从画布左侧弹出
    expect(sheet()?.getAttribute("data-side")).toBe("left");
    await dom.click(button("画布外部操作"));
    expect(outside).toHaveBeenCalledTimes(1);
    expect(Boolean(sheet())).toBe(true);
    await dom.click(sheet()?.querySelector('[data-slot="sheet-close"]'));
    expect(sheet()).toBeNull();
    currentBatch = {
      ...batch,
      items: batch.items.map((item) => ({ ...item, state: "active" })),
    };
    await dom.click(view.container.querySelector('[aria-label="人像备案"]'));
    expect(sheet()?.textContent).toContain("画布角色");
    expect(sheet()?.textContent).toContain("1 项可用");
    // 批次页标题栏有返回，回到图片列表后批次入口在底部，刚提交的批次出现在范围行
    await dom.click(sheet()?.querySelector('[aria-label="返回图片列表"]'));
    expect(button("本次提交")).toBeDefined();
    expect(sheet()?.querySelector('[data-slot="filing-footer"]')?.textContent).toContain(
      "批次记录",
    );
    await dom.click(button("批次记录"));
    expect(sheet()?.querySelector('[aria-label="返回图片列表"]')).not.toBeNull();
  } finally {
    await view.unmount();
    post.mockRestore();
    get.mockRestore();
    dom.restore();
  }
});

test("批次全部被跳过时，查看备案进度不触发提交成功的回调", async () => {
  const dom = await installDom();
  const { CanvasFilingProvider, useCanvasFiling } =
    await import("@/components/canvas-editor/canvas-filing");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: service } = await import("@/utils/requests/service");
  const asset = { id: 101, kind: "image", url: "/files/101.png", fileName: "画布角色.png" };
  const skipped = {
    id: "skipped-batch",
    mode: "each",
    created_at: "2026-12-06T12:00:00Z",
    paused: false,
    items: [{ asset_id: "101", name: "画布角色", state: "skipped", reason: "already_enrolled" }],
  };
  const get = spyOn(service, "get").mockImplementation(async (path) =>
    path === "/assets/101"
      ? (asset as never)
      : ({
          items: [],
          filing_ready: true,
          filing_channels: [{ key: "ark", site: "cn-beijing" }],
        } as never),
  );
  const post = spyOn(service, "post").mockImplementation(async (path) =>
    path.endsWith("/preview")
      ? ([{ asset_id: "101", name: "画布角色", state: "ready" }] as never)
      : (skipped as never),
  );
  const onAccepted = mock(() => {});
  function Start() {
    const filing = useCanvasFiling();
    return <button onClick={() => filing?.start({ ids: ["101"], onAccepted })}>发起备案</button>;
  }
  const view = await dom.mount(
    <TooltipProvider>
      <CanvasFilingProvider nodes={[]} locate={() => false}>
        <Start />
      </CanvasFilingProvider>
    </TooltipProvider>,
  );
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
  try {
    await dom.click(button("发起备案"));
    await dom.click(button("检查并预览"));
    await dom.click(button("提交 1 张"));
    await dom.click(button("查看备案进度"));
    expect(onAccepted).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    post.mockRestore();
    get.mockRestore();
    dom.restore();
  }
});

test("管理员没配置人像库时，画布不显示备案徽标和入口", async () => {
  const dom = await installStaticMotionDom();
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "Image", { configurable: true, value: dom.win.Image });
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { CanvasFilingEntry, CanvasFilingProvider } =
    await import("@/components/canvas-editor/canvas-filing");
  const { ImageCanvasNode } = await import("@/components/canvas-editor/video-node");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { default: service } = await import("@/utils/requests/service");
  const request = spyOn(service, "get").mockImplementation(async (url) =>
    url === "/virtual-humans"
      ? ({ items: [], filing_ready: false, filing_channels: [] } as never)
      : ([] as never),
  );
  const view = await dom.mount(
    <ReactFlowProvider>
      <TooltipProvider>
        <CanvasFilingProvider nodes={[]} locate={() => false}>
          <CanvasFilingEntry />
          <ImageCanvasNode
            id="picture"
            data={{ kind: "image", label: "林夏主图", assetId: "101", src: "/files/101.png" }}
          />
        </CanvasFilingProvider>
      </TooltipProvider>
    </ReactFlowProvider>,
  );
  try {
    expect(request).toHaveBeenCalled();
    expect(view.container.querySelector('[aria-label="林夏主图"]')).not.toBeNull();
    expect(view.container.querySelector('[aria-label="林夏主图"] [role="status"]')).toBeNull();
    expect(view.container.querySelector('[aria-label="人像备案"]')).toBeNull();
  } finally {
    await view.unmount();
    request.mockRestore();
    if (originalImage) Object.defineProperty(globalThis, "Image", originalImage);
    else Reflect.deleteProperty(globalThis, "Image");
    dom.restore();
  }
});
