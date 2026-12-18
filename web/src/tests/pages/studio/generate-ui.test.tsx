import { expect, test, spyOn } from "bun:test";
import { installDom } from "@/tests/helpers/dom";
import { makeTask, succeeded } from "@/tests/utils/tasks/fixtures";
import { defaultCapabilities } from "@/utils/admin/model-template";

test("单镜补生成需要明确确认，生成后点采用才交给时间线", async () => {
  const env = await installDom();
  try {
    const { GenerateShot } = await import("@/pages/studio/generate");
    const { useModelsStore } = await import("@/store/models");
    const { useTasksStore } = await import("@/store/tasks");
    const { useCreditsStore } = await import("@/store/credits");
    const { default: service } = await import("@/utils/requests/service");
    const oldModels = useModelsStore.getState();
    const oldTasks = useTasksStore.getState();
    const oldCredits = useCreditsStore.getState();
    useCreditsStore.setState({ credits: { balance: 200, available: 200, frozen: 0 } });
    const demo = {
      kind: "video",
      key: "demo",
      label: "视频测试",
      capabilities: defaultCapabilities("video"),
      pricing: { billing: "per_second" as const, per_second: 3 },
    };
    useModelsStore.setState({
      byKind: { video: { status: "ready", loadedAt: Date.now(), models: [demo] } },
    });
    const id = 51215;
    const submit = spyOn(service, "post").mockResolvedValue({
      conversation_id: "a1",
      record: {
        id: "102",
        kind: "video",
        conversation_id: "a1",
        model_id: "demo",
        prompt: "日出",
        count: 1,
        tasks: [makeTask({ id, progress: 55 })],
      },
    });
    const get = spyOn(service, "get").mockImplementation(async (url: string) =>
      url === "/assets/77"
        ? { id: 77, kind: "video", duration_ms: 7000, url: "/files/a.mp4" }
        : { available: 200 },
    );
    const adopted: string[] = [];
    const btn = (label: string) =>
      Array.from(document.querySelectorAll("button")).find((e) => e.textContent?.includes(label));
    const view = await env.mount(
      <GenerateShot
        prompt="日出"
        ratio="9:16"
        durationMs={6000}
        disabled={false}
        onReady={(a) => adopted.push(a.id)}
      />,
    );
    try {
      expect(btn("生成历史")).toBeDefined();
      await env.click(btn("生成视频 · 18 积分"));
      expect(submit).not.toHaveBeenCalled();
      await env.flush(50);
      expect(btn("确认生成")).toBeDefined();
      await env.click(btn("确认生成"));
      await env.flush();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0]).toBe("/conversations/new/records");
      expect(view.container.textContent).toContain("55%");
      await env.act(async () => {
        useTasksStore.getState().upsert(succeeded({ id }));
      });
      expect(adopted).toEqual([]);
      await env.click(btn("采用这个镜头"));
      expect(adopted).toEqual(["77"]);
    } finally {
      await view.unmount();
      submit.mockRestore();
      get.mockRestore();
      useModelsStore.setState(oldModels);
      useTasksStore.setState(oldTasks);
      useCreditsStore.setState(oldCredits);
    }
  } finally {
    env.restore();
  }
}, 30000);
