import { expect, test, spyOn } from "bun:test";
import { searchAssetShots } from "@/api/studio";
import service from "@/utils/requests/service";

test("配画检索只请求所选素材，空选区不向全库发请求", async () => {
  const get = spyOn(service, "get").mockResolvedValue({ items: [] });
  try {
    await searchAssetShots("飞鱼", 10, ["21", "22"]);
    expect(get.mock.calls[0]?.[1]).toEqual({ q: "飞鱼", limit: 10, asset_ids: "21,22" });
    expect(await searchAssetShots("飞鱼", 10, [])).toEqual({ items: [] });
    expect(get).toHaveBeenCalledTimes(1);
    await searchAssetShots("全库", 20);
    expect(get.mock.calls[1]?.[1]).toEqual({ q: "全库", limit: 20 });
  } finally {
    get.mockRestore();
  }
});