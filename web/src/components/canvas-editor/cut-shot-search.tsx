import { useRef, useState } from "react";
import { Search } from "lucide-react";
import { searchAssetShots, type AssetShot } from "@/api/studio";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CanvasMedia } from "@/pages/drama/workspace/final/host";
import { ApiError } from "@/utils/requests/request";
import { seconds } from "./cut-reference";
import type { useCutSource } from "./cut-source";

/** 查询词来自本段的内容要求，选择参考或更换节奏不会修改素材范围。 */
export function CutShotSearch({
  selection,
  media,
  duration,
}: {
  /** 当前剪辑可用的固定主轨素材和已连接素材。 */
  selection: ReturnType<typeof useCutSource>;
  /** 连接到当前节点的视频，按需检索已有索引。 */
  media: ReadonlyMap<string, CanvasMedia>;
  /** 画面所需的连续长度。 */
  duration: number;
}) {
  const [text, setText] = useState("");
  const [scope, setScope] = useState("");
  const [search, setSearch] = useState<{ key: string; items?: AssetShot[]; error?: string } | null>(
    null,
  );
  const request = useRef(0);
  const query = text.trim().toLowerCase();
  const { choices, choose } = selection;
  const local = query
    ? [...choices].filter(([, item]) => item.label.toLowerCase().includes(query))
    : [];
  const videos = [...media.values()].filter((m) => m.kind === "video" && choices.has(m.assetId));
  const ids = videos.filter((m) => !scope || m.assetId === scope).map((m) => m.assetId);
  const key = JSON.stringify([query, ids]);
  const current = search?.key === key ? search : null;
  const pending = !!current && !current.items && !current.error;
  async function find() {
    if (!query || !ids.length || ids.length > 24) return;
    const stamp = ++request.current;
    setSearch({ key });
    try {
      const { items } = await searchAssetShots(query, 60, ids);
      if (stamp === request.current)
        setSearch({ key, items: items.filter((item) => ids.includes(String(item.asset_id))) });
    } catch (error) {
      if (stamp === request.current)
        setSearch({
          key,
          error:
            error instanceof ApiError && error.status === 403
              ? "当前账号未开通工作室索引，可按素材名选镜"
              : "读取镜头索引失败，可重试",
        });
    }
  }
  return (
    <div className="grid gap-2">
      <label className="grid gap-1">
        配画内容
        <Input
          aria-label="配画内容"
          placeholder="输入本段要找的主体或动作"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {local.slice(0, 5).map(([id, item]) => {
        const available = item.clip && item.clip.outMs - item.clip.inMs >= duration;
        return (
          <Button
            key={id}
            variant="outline"
            size="xs"
            aria-label={"选用 " + item.label}
            onClick={() => void choose(id, available ? item.clip?.inMs : 0)}
          >
            <span className="truncate">{item.label}</span>
          </Button>
        );
      })}
      {query && local.length === 0 && <span className="text-muted-foreground">素材名没有匹配</span>}
      {query && videos.length > 0 && (
        <>
          <select
            className="bg-background border-input h-8 w-full rounded-lg border px-2"
            aria-label="检索范围"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="">已连接的 {videos.length} 条视频</option>
            {videos.map((m) => (
              <option key={m.assetId} value={m.assetId}>
                {m.label}
              </option>
            ))}
          </select>
          <Button
            size="xs"
            variant="outline"
            disabled={pending || !ids.length || ids.length > 24}
            onClick={() => void find()}
          >
            <Search />
            {pending ? "查找中…" : "查找已拆镜片段"}
          </Button>
          {ids.length > 24 && <span>超过 24 条，请选择一条素材检索</span>}
          {current?.error && <span role="alert">{current.error}</span>}
          {current?.items?.length === 0 && (
            <span role="status">选区内未命中，可更换关键词或先在工作室拆镜</span>
          )}
          {current?.items?.map((item) => {
            const length = item.out_ms - item.in_ms;
            const short = duration > length;
            return (
              <button
                key={item.id}
                type="button"
                className="bg-background hover:bg-chrome-hover rounded-lg p-2 text-left disabled:opacity-60"
                disabled={short}
                onClick={() => void choose(String(item.asset_id), item.in_ms)}
              >
                <span className="block break-words">
                  {item.subject} · {item.shot_type}
                </span>
                <span className="text-muted-foreground">{item.summary}</span>
                <span className="block">
                  {choices.get(String(item.asset_id))?.label} · {seconds(item.in_ms)} →{" "}
                  {seconds(item.out_ms)}
                  {short ? " · 缺 " + seconds(duration - length) : ""}
                </span>
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}