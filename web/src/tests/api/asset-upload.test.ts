import { expect, test } from "bun:test";
import type { InternalAxiosRequestConfig } from "axios";
import { uploadAsset } from "@/api/asset";
import { installDom } from "@/tests/helpers/dom";
import instance from "@/utils/requests/request";

test("素材中转允许上传 10 分钟，申请上传方式仍使用 2 分钟超时", async () => {
  const env = await installDom();
  const previous = instance.defaults.adapter;
  const requests: InternalAxiosRequestConfig[] = [];
  instance.defaults.adapter = async (config) => {
    requests.push(config);
    const data =
      config.url === "/assets" ? { id: 7, kind: "video", url: "/v.mp4" } : { mode: "proxy" };
    return { data, status: 200, statusText: "OK", headers: {}, config };
  };
  try {
    const file = new File(["video"], "v.mp4", { type: "video/mp4" });
    const { signal } = new AbortController();
    expect((await uploadAsset(file, { signal })).id).toBe("7");
    expect(requests.map(({ url, timeout }) => [url, timeout])).toEqual([
      ["/assets/upload-intents", 120000],
      ["/assets", 600000],
    ]);
    expect(requests[1].data).toBeInstanceOf(FormData);
    expect(requests[1].signal).toBe(signal);
    expect(instance.defaults.timeout).toBe(120000);
  } finally {
    instance.defaults.adapter = previous;
    env.restore();
  }
});
