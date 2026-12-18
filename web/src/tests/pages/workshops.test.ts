import { describe, test, expect } from "bun:test";
import type { AssetDto } from "@/api/asset/type";
import { toRequest, fromRequest } from "@/api/workshops/convert";
import {
  blankWork,
  normalizeWork,
  makeJob,
  batch,
  workFromEntry,
  toStudio,
  splitTags,
  jobIssue,
  cleanURL,
  callCount,
  parseLocalDate,
} from "@/pages/workshops/model";
import { homePageTitle } from "@/utils/page-title";

const ref = {
  kind: "video",
  mimeType: "video/mp4",
  url: "/v.mp4",
  id: "7",
  byteSize: 3300,
} as AssetDto;
const photo = {
  kind: "image",
  mimeType: "image/png",
  url: "/i.png",
  id: "8",
  byteSize: 2000,
} as AssetDto;
const base = { ...blankWork(), title: "日光", assets: [ref, photo], body: "春日" };
const w = workFromEntry(base);

describe("工作室入口与共享素材", () => {
  test("三个页面在主页外壳具有独立名称", () => {
    for (const [path, title] of [
      ["inspirations", "灵感工作室"],
      ["remix", "爆款复刻工作室"],
      ["production", "自动化生产中心"],
    ])
      expect(homePageTitle("/" + path)).toContain(title);
  });
  test("标签去重、链接只允许网页，旧收藏缺少列表时仍可打开", () => {
    expect(splitTags("茶，夕阳 茶 #落日")).toEqual(["茶", "夕阳", "落日"]);
    expect(cleanURL("javascript:alert(1)")).toBe("");
    expect(cleanURL("https://p.example/post")).toBe("https://p.example/post");
    expect(normalizeWork({ title: "手记", assets: null }).assets).toEqual([]);
  });
  test("视频参考与替换素材分离，交给剪辑工作室时也不自动混入原片", () => {
    expect(w.reference?.id).toBe("7");
    expect(w.assets).toEqual([photo]);
    const draft = toStudio(w);
    expect(draft.reference?.id).toBe("7");
    expect(draft.assets).toEqual([photo]);
    expect(draft.mode).toBe("reference");
    const job = makeJob(w, "remix");
    expect(jobIssue(job)).toBe("");
    expect(toRequest(job)).toEqual({
      action: "remix",
      name: "日光",
      reference_id: 7,
      asset_ids: [8],
    });
    expect(fromRequest(toRequest(job))).toEqual(job);
    expect(jobIssue({ ...job, assetIds: [] })).not.toBe("");
    expect(jobIssue({ ...job, assetIds: ["7"] })).not.toBe("");
  });
  test("图文页序、独立配图与配色在任务中往返", () => {
    const job = makeJob(
      {
        ...w,
        pages: [
          { title: "封面", body: "介绍", asset: photo },
          { title: "页二", body: "内容" },
        ],
        ratio: "3:4",
      },
      "carousel",
    );
    expect(jobIssue(job)).toBe("");
    expect(toRequest(job).pages).toEqual([
      { title: "封面", body: "介绍", asset_id: 8 },
      { title: "页二", body: "内容" },
    ]);
    expect(fromRequest(toRequest(job))).toEqual(job);
    expect(jobIssue({ ...job, pages: [] })).not.toBe("");
  });
});
describe("生产排程", () => {
  const plan = makeJob(w, "plan");
  const video = makeJob({ ...w, voice: "nova" }, "produce");
  const remix = makeJob(w, "remix");
  test("自动出片按语音折算次数，所有轮次计入预算，免费批次预算可为零", () => {
    expect(callCount([plan, video, remix], 3)).toBe(9);
    expect(batch([remix], { when: "now", runs: 2, budget: 0, feishu: false })).toMatchObject({
      runs: 1,
      budget: 0,
      daily: false,
    });
    expect(() =>
      batch([plan, video], {
        when: "daily",
        at: "2099-01-01T12:00",
        runs: 3,
        budget: 8,
        feishu: false,
      }),
    ).toThrow(/预算/);
    expect(() => batch([], { when: "now", runs: 1, budget: 1, feishu: false })).toThrow();
    expect(() =>
      batch(Array(32).fill(remix), {
        when: "daily",
        at: "2099-01-01T12:00",
        runs: 16,
        budget: 0,
        feishu: false,
      }),
    ).toThrow(/500/);
  });
  test("定时任务转 UTC，拒绝过去或无效日期", () => {
    const options = {
      when: "once" as const,
      at: "2099-01-01T12:00",
      runs: 1,
      budget: 1,
      feishu: true,
    };
    expect(batch([plan], options).at).toBe(new Date(options.at).toISOString());
    expect(() => batch([plan], { ...options, at: "2020-01-01T01:00" })).toThrow();
    expect(() => parseLocalDate("2028-02-31T13:00")).toThrow();
  });
});
