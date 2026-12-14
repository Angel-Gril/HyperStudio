import { expect, test } from "bun:test";
import type { CanvasGraphDto } from "@/api/canvas/type";
import {
  applyCollaborationChanges,
  diffCollaborationGraph,
} from "@/utils/canvas/collaboration-graph";
import type {
  VirtualHumanDto,
  ChannelFiling,
  VirtualHumanImageDto,
} from "@/api/virtual-human/type";
import type { CanvasNode } from "@/types";
import {
  canvasFilingImages,
  canvasFilingRows,
  canvasImageFilingSummaries,
  filingVideoModels,
  isCanvasFilingRequired,
  nodeUsesFilingModel,
} from "@/utils/virtual-human/canvas-filing";
import type { IncomingLink } from "@/utils/tasks/capabilities";
import { deserializeGraph, serializeGraph } from "@/utils/canvas/canvas-persistence";
import { contentKey } from "@/utils/canvas/history";

import { makeData } from "../tasks/fixtures";

test("图片备案汇总优先显示通过，并区分待处理、审核中和历史记录", () => {
  const channel = (
    status: ChannelFiling["status"],
    extra?: Partial<ChannelFiling>,
  ): ChannelFiling => ({
    channel: "ark",
    site: "cn-beijing",
    status,
    ...extra,
  });
  const image = (id: string, filings?: ChannelFiling[]): VirtualHumanImageDto => ({
    id,
    asset: { id } as VirtualHumanImageDto["asset"],
    status: "active",
    error: "",
    filings,
  });
  const statuses = canvasImageFilingSummaries([
    {
      images: [
        image("mixed", [channel("active"), channel("failed")]),
        image("paused", [channel("pending", { phase: "paused" })]),
        image("manual", [channel("pending", { canRefresh: true })]),
        image("pending", [channel("pending")]),
        image("failed", [channel("failed")]),
        image("legacy"),
        image("mixed", [channel("failed")]),
      ],
    } as VirtualHumanDto,
  ]);
  expect([...statuses]).toEqual([
    ["mixed", "active"],
    ["paused", "attention"],
    ["manual", "attention"],
    ["pending", "pending"],
    ["failed", "attention"],
    ["legacy", "active"],
  ]);
  expect(statuses.has("other")).toBe(false);
});

test("协作画布同步并清除视频参考图的严格备案要求", () => {
  const before: CanvasGraphDto = {
    nodes: [
      {
        type: "canvas",
        id: "video",
        position: { x: 0, y: 0 },
        data: { kind: "video", label: "视频" },
      },
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  const node = before.nodes[0]!;
  if (node.type !== "canvas") throw new Error("缺少视频节点");
  const after = {
    ...before,
    nodes: [{ ...node, data: { ...node.data, filedImageRefs: ["asset:12"] } }],
  };
  expect(applyCollaborationChanges(before, diffCollaborationGraph(before, after))).toEqual(after);
  expect(diffCollaborationGraph(after, before)[0]?.fields).toEqual({ "data.filedImageRefs": null });
});

test("角色主图的要求跟随版本，补充图按素材区分", () => {
  const main: IncomingLink = {
    edgeId: "edge",
    sourceId: "role",
    sourceKind: "character",
    sourceLabel: "角色",
    targetHandle: null,
    assetId: "12",
    fromCharacter: { id: "role", part: "avatar", index: 0 },
  };
  const extra: IncomingLink = {
    ...main,
    assetId: "13",
    fromCharacter: { id: "role", part: "extra", index: 0 },
  };
  const [avatar, alternate] = canvasFilingImages({ images: [12, 13] }, [main, extra]);
  expect(avatar?.key).not.toBe(alternate?.key);
  expect(canvasFilingImages({ images: [14] }, [{ ...main, assetId: "14" }])[0]?.key).toBe(
    avatar?.key,
  );
  expect(
    canvasFilingImages({ images: [13] }, [
      { ...extra, fromCharacter: { id: "role", part: "extra", index: 1 } },
    ])[0]?.key,
  ).toBe(alternate?.key);
});

test("同一素材被多个来源引用时，保留手选及各来源的备案要求", () => {
  const link: IncomingLink = {
    edgeId: "edge",
    sourceId: "first",
    sourceKind: "image",
    sourceLabel: "主图",
    targetHandle: null,
    assetId: "12",
  };
  const [image] = canvasFilingImages({ images: [12] }, [link, { ...link, sourceId: "second" }]);
  expect(image).toBeDefined();
  expect(isCanvasFilingRequired(image!, ["asset:12"])).toBe(true);
  expect(isCanvasFilingRequired(image!, ["source:second"])).toBe(true);
  expect(isCanvasFilingRequired(image!, ["asset:13"])).toBe(false);
});

test("抽屉包含当前画布图片和视频参考，按素材去重并区分各渠道结果", () => {
  const image = (id: string, assetId: string): CanvasNode => ({
    id,
    type: "canvas",
    position: { x: 0, y: 0 },
    data: { kind: "image", label: id, assetId },
  });
  const video = image("video", "100");
  video.data = { kind: "video", label: "视频", params: { images: ["102"] } };
  const humans: VirtualHumanDto[] = [
    {
      id: "human",
      name: "角色",
      status: "active",
      createdAt: "",
      images: ["100", "101", "102"].map((id) => ({
        id,
        asset: { id, kind: "image", url: `/files/${id}` } as NonNullable<
          VirtualHumanDto["images"][number]["asset"]
        >,
        status: "active",
        error: "",
        filings: [
          { channel: "first", site: "cn-beijing", status: "active" },
          { channel: "second", site: "cn-beijing", status: "failed", error: "图片需调整" },
        ],
      })),
    },
  ];
  const rows = canvasFilingRows([image("first", "100"), image("copy", "100"), video], humans);
  expect(rows.map((row) => [row.asset.id, row.nodeId])).toEqual([
    ["100", "first"],
    ["102", "video"],
  ]);
  expect(rows[0]?.filings.map(({ channel, status }) => [channel, status])).toEqual([
    ["first", "active"],
    ["second", "failed"],
  ]);
});

test("视频节点的要求备案选择能随画布保存读回，并计入撤销步", () => {
  const video: CanvasNode = {
    id: "video",
    type: "canvas",
    position: { x: 0, y: 0 },
    data: makeData({ kind: "video", label: "镜头", filedImageRefs: ["asset:12", "source:img"] }),
  };
  const viewport = { x: 0, y: 0, zoom: 1 };
  const saved = serializeGraph([video], [], viewport);
  const restored = deserializeGraph(saved).nodes[0];
  expect(restored?.type === "canvas" && restored.data.filedImageRefs).toEqual([
    "asset:12",
    "source:img",
  ]);
  const cleared = { ...video, data: { ...video.data, filedImageRefs: undefined } };
  expect(contentKey({ nodes: [video], edges: [] })).not.toBe(
    contentKey({ nodes: [cleared], edges: [] }),
  );
});

test("支持备案的视频模型来自清单标记，没选模型时按清单第一个算", () => {
  const spec = filingVideoModels([
    { key: "kling", supports_filing: undefined },
    { key: "seedance", supports_filing: true },
    { key: "veo", supports_filing: false },
  ]);
  expect([...spec.supported]).toEqual(["seedance"]);
  expect(spec.fallback).toBe("kling");
  expect(nodeUsesFilingModel("seedance", spec)).toBe(true);
  expect(nodeUsesFilingModel("kling", spec)).toBe(false);
  expect(nodeUsesFilingModel("下线的模型", spec)).toBe(false);
  expect(nodeUsesFilingModel(undefined, spec)).toBe(false);

  const defaultIsSeedance = filingVideoModels([{ key: "seedance", supports_filing: true }]);
  expect(nodeUsesFilingModel(undefined, defaultIsSeedance)).toBe(true);
  expect(nodeUsesFilingModel(undefined, filingVideoModels([]))).toBe(false);
});
