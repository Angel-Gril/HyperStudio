import { expect, test, spyOn } from "bun:test";
import { installDom } from "@/tests/helpers/dom";

test("灵感收藏、导入模板、复刻排队和提交定时生产经过实际页面", async () => {
  const env = await installDom();
  const { MemoryRouter } = await import("react-router");
  const { default: service } = await import("@/utils/requests/service");
  const { default: Inspirations } = await import("@/pages/workshops/inspirations");
  const { default: Remix } = await import("@/pages/workshops/remix");
  const { default: Production } = await import("@/pages/workshops/production");
  const { blankWork } = await import("@/pages/workshops/model");
  const work = {
    ...blankWork(),
    title: "示范项目",
    action: "carousel" as const,
    pages: [{ title: "第一张", body: "文字" }],
  };
  const template = { id: "a", kind: "template", revision: 1, title: work.title, data: work };
  const method = {
    id: "b",
    kind: "playbook",
    revision: 2,
    title: "句内换画",
    data: { ...work, body: "说到动作再切近景" },
  };
  const saved: Record<string, unknown>[] = [];
  const get = spyOn(service, "get").mockImplementation(async (url: string) =>
    url === "/studio/library"
      ? { items: [template, method] }
      : url === "/studio/capabilities"
        ? { astra: true, popost: true, hyperframes: true }
        : { items: [], feishu: false, pexels: true },
  );
  const post = spyOn(service, "post").mockImplementation(async (url: string, input: unknown) => {
    const data = input as { url?: string; items: unknown[] };
    if (url === "/studio/collect")
      return { url: data.url, title: "日出", body: "清晨", assets: [] };
    if (url === "/studio/library") return { ...data, id: "c", revision: 1 };
    if (url === "/studio/productions") {
      saved.push(data);
      return {
        items: [
          { id: "9", at: new Date().toISOString(), status: "pending", request: data.items[0] },
        ],
      };
    }
    throw Error(url);
  });
  const btn = (text: string) =>
    [...document.querySelectorAll("button")].find((e) => e.textContent === text);
  try {
    const a = await env.mount(
      <MemoryRouter>
        <Inspirations />
      </MemoryRouter>,
    );
    try {
      await env.flush();
      await env.type(a.container.querySelector('[aria-label="分享内容"]'), "https://example.org/1");
      await env.click(btn("解析并收藏"));
      await env.flush();
      expect(a.container.textContent).toContain("日出");
      expect(post.mock.calls.some(([url]) => url === "/studio/library")).toBe(true);
    } finally {
      await a.unmount();
    }
    const b = await env.mount(
      <MemoryRouter initialEntries={[{ pathname: "/remix", state: { work } }]}>
        <Remix />
      </MemoryRouter>,
    );
    try {
      await env.flush();
      expect(b.container.textContent).toContain("第一张");
      await env.click(btn("开始复刻"));
      await env.flush();
      expect(saved[0]).toMatchObject({
        items: [{ action: "carousel", pages: [{ title: "第一张", body: "文字" }] }],
        budget: 0,
        runs: 1,
      });
      expect(b.container.textContent).toContain("待执行");
    } finally {
      await b.unmount();
    }
    const c = await env.mount(
      <MemoryRouter initialEntries={[{ pathname: "/production", state: { work } }]}>
        <Production />
      </MemoryRouter>,
    );
    try {
      await env.flush();
      await env.click(btn("加入批次"));
      await env.click(btn("每天"));
      await env.type(c.container.querySelector('[aria-label="首次运行时间"]'), "2099-01-02T12:30");
      await env.type(c.container.querySelector('[aria-label="运行轮数"]'), "3");
      await env.click(btn("提交生产"));
      await env.flush();
      expect(saved[1]).toMatchObject({
        items: [{ action: "carousel" }],
        runs: 3,
        daily: true,
        budget: 0,
        at: new Date("2099-01-02T12:30").toISOString(),
      });
      expect(c.container.querySelector('[aria-label="导入灵感或模板"]')?.textContent).not.toContain(
        "句内换画",
      );
      const choose = async (label: string, value: string) =>
        env.act(async () => {
          const select = c.container.querySelector<HTMLSelectElement>(
            'select[aria-label="' + label + '"]',
          )!;
          select.value = value;
          select.dispatchEvent(new env.win.Event("change", { bubbles: true }));
        });
      await choose("生产方式", "plan");
      await env.click(btn("加入批次"));
      await choose("本批剪法", "b");
      expect(c.container.textContent).toContain("说到动作再切近景");
      expect(c.container.querySelector<HTMLInputElement>('[aria-label="项目名称"]')?.value).toBe(
        "示范项目",
      );
    } finally {
      await c.unmount();
    }
  } finally {
    post.mockRestore();
    get.mockRestore();
    await env.flush(60);
    env.restore();
  }
}, 30000);

test("工程下载拒绝浏览器返回的空白或非 ZIP 响应", async () => {
  const { default: service } = await import("@/utils/requests/service");
  const { archive } = await import("@/api/workshops");
  const get = spyOn(service, "get");
  try {
    for (const value of ["", "<html>"]) {
      get.mockResolvedValueOnce(new Blob([value]));
      await expect(archive("8")).rejects.toThrow("工程下载不完整");
    }
    const zip = new Blob(["PK\x03\x04test"]);
    get.mockResolvedValueOnce(zip);
    expect(await archive("8")).toBe(zip);
  } finally {
    get.mockRestore();
  }
});