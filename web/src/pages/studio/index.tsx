import { useRef, useState } from "react";
import { Link } from "react-router";
import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  ChevronRight,
  Clapperboard,
  Copy,
  Film,
  FolderOpen,
  Layers,
  Plus,
  Save,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AssetPickerDialog } from "@/components/assets/asset-picker-dialog";
import { getAsset } from "@/api/asset";
import type { AssetDto } from "@/api/asset/type";
import { searchAssetShots, type AssetShot } from "@/api/studio";
import { cn } from "@/lib/utils";
import { useProject } from "./use-project";
import { GenerateShot } from "./generate";
import { BatchGenerateShots } from "./batch-generate";
import {
  bindAsset,
  labelOf,
  lengthOf,
  mergeAssets,
  newShot,
  roughCut,
  totalOf,
  type Project,
  type Shot,
} from "./project";

const field =
  "border-input bg-background focus-visible:ring-ring/40 w-full min-w-0 rounded-lg border px-3 py-2 text-sm outline-none focus-visible:ring-2";
const box = "bg-card border-border min-w-0 space-y-4 rounded-2xl border p-4";
const caption = "text-muted-foreground text-xs leading-5";
const modes = [
  ["topic", "主题文案"],
  ["reference", "参考片"],
  ["novel", "小说剧本"],
] as const;
const kinds = { asset: "素材", motion: "动效", generate: "补镜" };
const seconds = (n: number) => Number((n / 1000).toFixed(3));
const titleOf = (shot: Shot) => shot.title || shot.subtitle || shot.prompt || "未命名镜头";

/** 已绑定的素材预览，视频定位到镜头入点，播放至出点暂停。 */
function Monitor({
  asset,
  shot,
  ratio,
}: {
  asset?: AssetDto;
  shot?: Shot;
  ratio: Project["ratio"];
}) {
  const from = shot ? shot.in_ms / 1000 : 0;
  return (
    <div className="bg-muted flex min-h-48 items-center justify-center overflow-hidden rounded-xl">
      {asset?.kind === "video" ? (
        <video
          key={asset.id + "-" + from}
          className="max-h-80 w-full object-contain"
          controls
          playsInline
          preload="metadata"
          src={asset.url}
          onLoadedMetadata={(e) => {
            e.currentTarget.currentTime = from;
          }}
          onPlay={(e) => {
            if (shot && e.currentTarget.currentTime >= shot.out_ms / 1000)
              e.currentTarget.currentTime = from;
          }}
          onTimeUpdate={(e) => {
            if (shot && e.currentTarget.currentTime >= shot.out_ms / 1000) e.currentTarget.pause();
          }}
        />
      ) : asset?.kind === "image" ? (
        <img alt={labelOf(asset)} src={asset.url} className="max-h-80 w-full object-contain" />
      ) : (
        <div
          className="bg-background m-4 flex h-48 max-w-full flex-col justify-center gap-2 overflow-hidden rounded-lg border p-3 shadow-sm"
          style={{ aspectRatio: ratio.replace(":", "/") }}
        >
          <span className="bg-primary h-1 w-6 rounded-full" />
          <strong className="line-clamp-3 text-sm break-all">{shot ? titleOf(shot) : ratio}</strong>
          <span className={caption}>{shot?.kind === "motion" ? "动效待渲染" : "等待画面"}</span>
        </div>
      )}
    </div>
  );
}

/** 个人工作室，所有可计费步骤保留显式操作。 */
export default function EditingStudio() {
  const {
    p,
    update,
    draft,
    list,
    locked,
    busy,
    dirty,
    error,
    setError,
    caps,
    shotCatalog,
    playbooks,
    savePlaybook,
    start,
    render,
    save,
    switchTo,
    template,
    duplicate,
    retry,
    importReeditManifest,
  } = useProject();
  const manifestInput = useRef<HTMLInputElement>(null);
  const [picker, setPicker] = useState<"reference" | "synthesize" | "assets" | "replace" | null>(
    null,
  );
  const [expandedAsset, setExpandedAsset] = useState<string>("");
  const [useLibrary, setUseLibrary] = useState(true);
  const [shotQuery, setShotQuery] = useState("");
  const [shotHits, setShotHits] = useState<AssetShot[]>([]);
  const [searchingShots, setSearchingShots] = useState(false);
  const [selected, setSelected] = useState(0);
  const [narrate, setNarrate] = useState(false);
  const [voice, setVoice] = useState("alloy");
  const { plan } = p;
  const { shots } = plan;
  const index = Math.min(selected, Math.max(0, shots.length - 1));
  const shot = shots[index];
  const visuals = p.assets.filter((a) => a.kind !== "audio");
  const audio = p.assets.filter((a) => a.kind === "audio");
  const asset = visuals.find((a) => a.id === String(shot?.asset_id));
  const duration = totalOf(shots);
  const missing = shots.filter((s) => !visuals.some((a) => a.id === String(s.asset_id))).length;
  const changePlan = (patch: Partial<Project["plan"]>) =>
    update({
      plan: { ...plan, ...patch },
    });
  const changeShot = (patch: Partial<Shot>) =>
    changePlan({ shots: shots.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  const swap = (at: number) => {
    const copy = [...shots];
    [copy[index], copy[at]] = [copy[at], copy[index]];
    changePlan({ shots: copy });
    setSelected(at);
  };
  const add = () => {
    changePlan({ shots: [...shots, newShot()] });
    setSelected(shots.length);
  };
  const attach = (a: AssetDto, generated = false) => update(bindAsset(p, index, a, generated));
  const runShotSearch = async () => {
    setSearchingShots(true);
    try {
      const res = await searchAssetShots(shotQuery, 20);
      setShotHits(res.items ?? []);
    } catch {
      setError("检索全库镜头失败，请重试");
    } finally {
      setSearchingShots(false);
    }
  };
  const insertIndexedShot = async (sh: AssetShot) => {
    try {
      let target = p.assets.find((x) => x.id === sh.asset_id);
      if (!target) {
        target = await getAsset(sh.asset_id);
      }
      const nextShot: Shot = {
        ...newShot(Math.max(500, sh.out_ms - sh.in_ms)),
        kind: "asset",
        asset_id: Number(target.id),
        in_ms: sh.in_ms,
        out_ms: sh.out_ms,
        title: (sh.subject || sh.shot_type || labelOf(target)).slice(0, 60),
      };
      update({
        assets: mergeAssets(p.assets, [target]),
        plan: { ...plan, shots: [...shots, nextShot] },
      });
      setSelected(shots.length);
    } catch {
      setError("无法读取该镜头所属视频，请确认素材未被删除");
    }
  };
  const pick = (items: AssetDto[]) => {
    if (!items.length) return;
    if (picker === "reference") update({ reference: items[0], scenes: [], notes: "" });
    else if (picker === "synthesize") {
      if (items.length < 2 || items.length > 5) {
        setError("请选择 2 至 5 条 MP4 参考视频进行共通点归纳");
        return;
      }
      void start("synthesize", 0, "", { assetIds: items.map((x) => x.id) });
    } else if (picker === "replace") attach(items[0]);
    else update({ assets: mergeAssets(p.assets, items) });
  };
  const planValid = p.mode === "reference" ? !!p.reference || !!p.notes.trim() : !!p.topic.trim();
  const rough = () => {
    try {
      update({ plan: roughCut(visuals, p.scenes) });
      setSelected(0);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const pending = p.job
    ? {
        produce: "自动出片",
        plan: "脚本规划",
        speech: "生成配音",
        hyperframes: "渲染动效",
        archive: "打包工程",
        openmotion: "导入工程",
        popost: "提取模板",
        firered: "识别切点",
        index_shots: "拆镜打标",
        synthesize: "多片归纳",
      }[p.job.action]
    : locked && !busy
      ? "视频导出"
      : "";
  const changedVoice = audio.find((a) => a.id === p.voice);
  return (
    <div className="mx-auto w-full max-w-400 space-y-5 px-4 pt-4 pb-20 md:px-7">
      <header className="flex flex-wrap items-center gap-3">
        <div className="mr-auto flex items-center gap-3">
          <div className="bg-primary text-primary-foreground grid size-10 place-items-center rounded-xl">
            <Scissors className="size-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">AI 剪辑工作室</h1>
            <p className={caption} aria-live="polite">
              {busy
                ? "正在处理…"
                : pending
                  ? "后台运行中 · " + pending
                  : dirty
                    ? "有未保存的修改"
                    : draft
                      ? "已保存 · 版本 " + draft.revision
                      : "新建项目"}
            </p>
          </div>
        </div>
        <select
          aria-label="打开草稿"
          className={cn(field, "max-w-44")}
          value={draft?.id ?? ""}
          disabled={busy}
          onChange={(e) => {
            setSelected(0);
            void switchTo(e.target.value);
          }}
        >
          <option value="">新建项目</option>
          {list.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setSelected(0);
            void switchTo("");
          }}
        >
          <Plus />
          新建
        </Button>
        <Button variant="outline" disabled={busy} onClick={duplicate}>
          <Copy />
          另存副本
        </Button>
        <Button variant="outline" disabled={locked} onClick={() => manifestInput.current?.click()}>
          <FolderOpen />
          导入重剪方案
        </Button>
        <input
          ref={manifestInput}
          className="sr-only"
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void importReeditManifest(file);
          }}
        />
        <Button disabled={locked} onClick={save}>
          <Save />
          保存草稿
        </Button>
      </header>
      {p.reeditManifest && (
        <div className="bg-muted rounded-lg px-3 py-2 text-sm" role="status">
          <p>
            已载入重剪方案 · {p.reeditManifest.segments.length} 镜 · {p.seconds} 秒 ·{" "}
            {p.reeditManifest.audio ? "独立声音轨" : "无声音"}
          </p>
          <p>创建多轨画布后，可调整镜头、声音和字幕，并从画布导出。</p>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="bg-destructive/10 text-destructive flex flex-wrap items-center gap-2 rounded-lg p-3 text-sm"
        >
          {error}
          {pending && (
            <Button variant="outline" onClick={retry}>
              重新查询
            </Button>
          )}
          <Button variant="ghost" size="icon" aria-label="关闭提示" onClick={() => setError("")}>
            <X />
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="项目名称"
          className={cn(field, "mr-auto max-w-72 font-medium")}
          maxLength={100}
          disabled={locked}
          value={p.title}
          onChange={(e) => update({ title: e.target.value })}
        />
        <span className={caption}>已配置</span>
        {caps && Object.values(caps).some(Boolean) ? (
          [
            ["Astra", caps.astra],
            ["HyperFrames", caps.hyperframes],
            ["OpenMotion", caps.openmotion],
            ["FireRed", caps.firered],
            ["Popost", caps.popost],
            ["工程包", caps.zip],
            ["语音转写", caps.asr],
            ["配音", caps.tts],
          ].map(
            ([name, ok]) =>
              ok && (
                <span key={String(name)} className="bg-muted rounded-full px-2 py-1 text-xs">
                  {name}
                </span>
              ),
          )
        ) : (
          <span className={caption}>{caps ? "站内剪辑可用，外部引擎待配置" : "正在检查引擎…"}</span>
        )}
      </div>
      <fieldset
        disabled={locked || !!p.reeditManifest}
        className={
          p.reeditManifest
            ? "hidden"
            : "grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(15rem,0.9fr)_minmax(18rem,1.15fr)] xl:grid-cols-[minmax(16rem,0.9fr)_minmax(20rem,1.15fr)_minmax(18rem,1fr)]"
        }
      >
        <section className={box}>
          <h2 className="flex items-center gap-2 font-semibold">
            <FolderOpen className="size-4" />
            创作输入
          </h2>
          <div className="bg-muted flex rounded-xl p-1">
            {modes.map(([id, label]) => (
              <button
                key={id}
                aria-pressed={p.mode === id}
                className={cn(
                  "flex-1 rounded-lg px-1 py-1.5 text-sm",
                  p.mode === id && "bg-background font-medium shadow-sm",
                )}
                onClick={() => update({ mode: id })}
              >
                {label}
              </button>
            ))}
          </div>
          <textarea
            aria-label="创作内容"
            rows={5}
            className={field}
            maxLength={40000}
            value={p.topic}
            onChange={(e) => update({ topic: e.target.value })}
            placeholder={
              p.mode === "novel"
                ? "粘贴小说、剧本或人物设定"
                : p.mode === "reference"
                  ? "描述新主题、想保留的节奏和要替换的内容"
                  : "例如，30 秒讲清一款新相机，先看样片，再对比参数。"
            }
          />
          {p.mode === "reference" && (
            <>
              <Button variant="outline" className="w-full" onClick={() => setPicker("reference")}>
                <Film />
                <span className="truncate">
                  {p.reference ? labelOf(p.reference) : "上传或选择参考 MP4"}
                </span>
              </Button>
              {p.reference && (
                <video
                  src={p.reference.url}
                  controls
                  preload="metadata"
                  className="max-h-48 w-full rounded-lg"
                />
              )}
              <div className="flex flex-wrap gap-2">
                {(["popost", "firered"] as const).map((a) => (
                  <Button
                    size="sm"
                    key={a}
                    disabled={!p.reference || !caps?.[a]}
                    variant="secondary"
                    onClick={() => start(a)}
                  >
                    {a === "popost" ? "Popost 提取模板" : "FireRed 拆镜"}
                  </Button>
                ))}
                <Button
                  size="sm"
                  disabled={!caps?.astra}
                  variant="outline"
                  onClick={() => setPicker("synthesize")}
                >
                  <Sparkles />
                  多片归纳共通点
                </Button>
              </div>
              <p className={caption}>
                参考 MP4 上限 100 MiB。
                {p.scenes.length ? "已识别 " + p.scenes.length + " 镜。" : ""}更换参考片将重置拆解。
              </p>
            </>
          )}
          <div className="flex items-center gap-2">
            <label className="flex-1 text-xs">
              输出画幅
              <select
                className={cn(field, "mt-1")}
                value={p.ratio}
                onChange={(e) => update({ ratio: e.target.value as Project["ratio"] })}
              >
                {["9:16", "16:9", "1:1"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label className="flex-1 text-xs">
              目标秒数
              <input
                type="number"
                min="1"
                max="1800"
                className={cn(field, "mt-1")}
                value={p.seconds}
                onChange={(e) => update({ seconds: Number(e.target.value) })}
              />
            </label>
          </div>
          <details open={!!p.notes || undefined}>
            <summary className="cursor-pointer text-sm">结构模板与剪辑要求</summary>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select
                aria-label="套用全局方法论"
                className={cn(field, "flex-1 py-1.5 text-xs")}
                value=""
                onChange={(e) => {
                  const chosen = playbooks.find((x) => x.id === e.target.value);
                  if (chosen) update({ notes: chosen.data.body || chosen.title });
                }}
              >
                <option value="">
                  {playbooks.length ? "一键挂载已存方法论…" : "暂无已存方法论"}
                </option>
                {playbooks.map((pb) => (
                  <option key={pb.id} value={pb.id}>
                    {pb.title}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="outline"
                disabled={!p.notes.trim()}
                onClick={() => void savePlaybook(p.title + " · 方法论", p.notes)}
              >
                <BookmarkPlus className="size-3.5" />
                存为方法论
              </Button>
            </div>
            <textarea
              aria-label="结构模板"
              className={cn(field, "mt-2")}
              rows={4}
              maxLength={24000}
              value={p.notes}
              onChange={(e) => update({ notes: e.target.value })}
            />
          </details>
          <div className="flex items-center justify-between gap-2 border-t pt-4">
            <strong className="text-sm">素材池 · {p.assets.length}</strong>
            <Button size="sm" variant="outline" onClick={() => setPicker("assets")}>
              <Plus />
              添加素材
            </Button>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={useLibrary}
              onChange={(e) => setUseLibrary(e.target.checked)}
            />
            自动从全库已拆镜镜头检索匹配素材
          </label>
          <div className="flex items-center gap-1.5">
            <input
              aria-label="检索全库镜头"
              className={cn(field, "py-1.5 text-xs")}
              placeholder="搜全库镜头：如 雪崩 / 猞猁 / 森林 / 航拍"
              value={shotQuery}
              onChange={(e) => setShotQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void runShotSearch();
                }
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={searchingShots}
              onClick={() => void runShotSearch()}
            >
              <Search className="size-3.5" />
            </Button>
          </div>
          {shotHits.length > 0 && (
            <div className="bg-muted/40 max-h-36 space-y-1 overflow-auto rounded-lg p-2 text-[11px]">
              <div className="flex items-center justify-between">
                <span className={caption}>全库命中 {shotHits.length} 个镜头</span>
                <button type="button" className={caption} onClick={() => setShotHits([])}>
                  收起
                </button>
              </div>
              {shotHits.map((sh) => (
                <div key={sh.id} className="flex items-center gap-2">
                  <span className="text-muted-foreground shrink-0 tabular-nums">
                    #{sh.asset_id} {seconds(sh.in_ms)}–{seconds(sh.out_ms)}s
                  </span>
                  <span className="flex-1 truncate">
                    {sh.shot_type ? `[${sh.shot_type}] ` : ""}
                    {sh.subject || sh.summary}
                  </span>
                  <button
                    type="button"
                    className="text-primary shrink-0 hover:underline"
                    onClick={() => void insertIndexedShot(sh)}
                  >
                    +插镜
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="max-h-52 space-y-1 overflow-auto">
            {!p.assets.length && (
              <button
                className="text-muted-foreground hover:bg-muted w-full rounded-lg border border-dashed px-2 py-6 text-sm"
                onClick={() => setPicker("assets")}
              >
                上传素材或从个人资产库选取
              </button>
            )}
            {p.assets.map((a) => {
              const indexed = shotCatalog[a.id] ?? [];
              const expanded = expandedAsset === a.id;
              return (
                <div key={a.id} className="space-y-1">
                  <div className="flex items-center gap-2 text-xs">
                    <span className={caption}>
                      {{ image: "图片", video: "视频", audio: "音频" }[a.kind]}
                    </span>
                    <span className="flex-1 truncate">{labelOf(a)}</span>
                    {a.kind === "video" && a.mimeType === "video/mp4" && (
                      <>
                        {indexed.length > 0 && (
                          <button
                            type="button"
                            className="bg-muted hover:bg-muted/80 rounded px-1.5 py-0.5 text-[11px] tabular-nums"
                            onClick={() => setExpandedAsset(expanded ? "" : a.id)}
                          >
                            {indexed.length} 镜
                          </button>
                        )}
                        <button
                          type="button"
                          className="text-primary hover:underline text-[11px]"
                          onClick={() => void start("index_shots", 0, "", { assetId: a.id })}
                        >
                          {indexed.length > 0 ? "重拆" : "拆镜打标"}
                        </button>
                      </>
                    )}
                    <button
                      aria-label={"移除" + labelOf(a)}
                      className="p-1"
                      onClick={() =>
                        update({
                          assets: p.assets.filter((x) => x.id !== a.id),
                          voice: p.voice === a.id ? "" : p.voice,
                          music: p.music === a.id ? "" : p.music,
                        })
                      }
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                  {expanded && indexed.length > 0 && (
                    <div className="bg-muted/40 max-h-36 space-y-1 overflow-auto rounded-lg p-2 text-[11px]">
                      {indexed.map((sh) => (
                        <div key={sh.id || sh.shot_index} className="flex gap-2">
                          <span className="text-muted-foreground shrink-0 tabular-nums">
                            {seconds(sh.in_ms)}–{seconds(sh.out_ms)}s
                          </span>
                          <span className="truncate">
                            {sh.shot_type ? `[${sh.shot_type}] ` : ""}
                            {sh.subject || sh.summary || "已切分镜头"}
                            {sh.subject && sh.summary ? " · " + sh.summary : ""}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <Button
            className="w-full"
            disabled={!caps?.astra || !planValid || p.seconds < 1 || p.seconds > 1800}
            onClick={() => {
              setSelected(0);
              void start("plan", 0, "alloy", { useLibrary });
            }}
          >
            <Sparkles />
            Astra 生成脚本与分镜
          </Button>
          <div className="bg-muted/60 space-y-2 rounded-xl p-3">
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={narrate}
                onChange={(e) => setNarrate(e.target.checked)}
              />
              自动出片时合成 AI 配音
            </label>
            <Button
              className="w-full"
              variant="outline"
              disabled={
                !caps?.astra || !caps.hyperframes || !planValid || p.seconds < 1 || p.seconds > 180
              }
              onClick={() => {
                setSelected(0);
                void start("produce", 0, narrate ? voice : "", { useLibrary });
              }}
            >
              <Clapperboard />
              自动出片
            </Button>
            <p className={caption}>
              最长 180 秒，使用素材池与代码动效。任务编号保存后可关闭网页，稍后打开草稿取片。
              {narrate ? "将使用 " + voice + " 合成配音并静音原片。" : ""}
            </p>
          </div>
          <Button className="w-full" variant="outline" onClick={rough} disabled={!visuals.length}>
            {p.scenes.length ? "按参考节奏排片" : "按素材顺序粗剪"}
          </Button>
          <p className={caption}>
            重新规划会替换当前分镜。Astra
            会收到本次文案、选中素材的抽帧和参考模式下的原片，可能产生模型费用。
          </p>
        </section>
        <section className={box}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold">
              <Layers className="size-4" />
              镜头编排
            </h2>
            <span className={cn(caption, "tabular-nums")}>
              {shots.length} 镜 · {seconds(duration)} 秒 · 待补 {missing}
            </span>
          </div>
          <Monitor asset={asset} shot={shot} ratio={p.ratio} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={shots.length >= 80} onClick={add}>
              <Plus />
              添加镜头
            </Button>
            <Button size="sm" variant="ghost" onClick={template} disabled={!shots.length}>
              <BookmarkPlus />
              存为模板
            </Button>
            <BatchGenerateShots
              shots={shots}
              ratio={p.ratio}
              styleNotes={p.notes}
              disabled={locked}
              onBind={(shotIndex, a) => update(bindAsset(p, shotIndex, a, true))}
            />
          </div>
          <div className="max-h-80 space-y-1 overflow-y-auto">
            {!shots.length && (
              <p className={cn(caption, "py-3")}>选择素材后粗剪，或添加一个动效镜头开始。</p>
            )}
            {shots.map((s, i) => (
              <button
                key={i}
                aria-pressed={i === index}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg border border-transparent px-2 py-3 text-left text-sm",
                  index === i ? "border-border bg-muted" : "hover:bg-muted",
                )}
                onClick={() => setSelected(i)}
              >
                <span className="text-muted-foreground text-xs tabular-nums">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span className="flex-1 truncate">{titleOf(s)}</span>
                <span className={caption}>
                  {kinds[s.kind]} · {seconds(lengthOf(s))}s
                </span>
                <ChevronRight className="size-4" />
              </button>
            ))}
          </div>
          <details>
            <summary className="cursor-pointer border-t pt-3 text-sm font-medium">
              拆解、脚本与发布正文
            </summary>
            {(["analysis", "script", "body"] as const).map((k) => (
              <label key={k} className="mt-3 block text-xs">
                {{ analysis: "参考拆解", script: "脚本", body: "发布正文" }[k]}
                <textarea
                  rows={4}
                  className={cn(field, "mt-1")}
                  value={plan[k]}
                  onChange={(e) => changePlan({ [k]: e.target.value })}
                />
              </label>
            ))}
          </details>
        </section>
        <div className="grid min-w-0 gap-4 lg:col-span-2 lg:grid-cols-2 xl:col-span-1 xl:grid-cols-1">
          <section className={box}>
            <div className="flex flex-wrap items-center gap-1">
              <h2 className="mr-auto font-semibold">{shot ? "镜头 " + (index + 1) : "镜头设置"}</h2>
              <Button
                variant="ghost"
                size="icon"
                aria-label="上移"
                disabled={index === 0}
                onClick={() => swap(index - 1)}
              >
                <ArrowUp />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="下移"
                disabled={index >= shots.length - 1}
                onClick={() => swap(index + 1)}
              >
                <ArrowDown />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="删除镜头"
                disabled={!shot}
                onClick={() => changePlan({ shots: shots.filter((_, i) => i !== index) })}
              >
                <Trash2 />
              </Button>
            </div>
            {shot ? (
              <>
                <div className="flex gap-2">
                  {(["asset", "motion", "generate"] as const).map((k) => (
                    <Button
                      size="sm"
                      key={k}
                      className="flex-1"
                      variant={shot.kind === k ? "secondary" : "outline"}
                      onClick={() => changeShot({ kind: k })}
                    >
                      {kinds[k]}
                    </Button>
                  ))}
                </div>
                <input
                  className={field}
                  aria-label="镜头标题"
                  placeholder="镜头标题"
                  maxLength={60}
                  value={shot.title}
                  onChange={(e) =>
                    changeShot({
                      title: e.target.value,
                      asset_id: shot.kind === "motion" ? 0 : shot.asset_id,
                    })
                  }
                />
                <select
                  aria-label="使用素材"
                  className={field}
                  value={asset?.id ?? ""}
                  onChange={(e) => {
                    const a = visuals.find((v) => v.id === e.target.value);
                    if (a) attach(a);
                    else setPicker("replace");
                  }}
                >
                  <option value="">{asset ? "从资产库替换…" : "从素材池选择画面"}</option>
                  {visuals.map((a) => (
                    <option key={a.id} value={a.id}>
                      {labelOf(a)}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  {(["in_ms", "out_ms"] as const).map((k) => (
                    <label key={k} className="min-w-0 flex-1 text-xs">
                      {k === "in_ms" ? "入点" : "出点"}（秒）
                      <input
                        className={cn(field, "mt-1")}
                        type="number"
                        step="0.1"
                        min="0"
                        disabled={k === "in_ms" && (asset?.kind === "image" || !asset)}
                        value={seconds(shot[k])}
                        onChange={(e) =>
                          changeShot({ [k]: Math.round(Number(e.target.value) * 1000) })
                        }
                      />
                    </label>
                  ))}
                </div>
                <input
                  aria-label="字幕"
                  className={field}
                  placeholder="字幕"
                  maxLength={120}
                  value={shot.subtitle}
                  onChange={(e) => changeShot({ subtitle: e.target.value })}
                />
                <textarea
                  aria-label="旁白"
                  className={field}
                  placeholder="本镜旁白"
                  rows={2}
                  value={shot.voiceover}
                  onChange={(e) => changeShot({ voiceover: e.target.value })}
                />
                {shot.kind === "motion" && (
                  <>
                    <div className="flex items-center gap-2">
                      <select
                        aria-label="动效版式"
                        className={field}
                        value={shot.style}
                        onChange={(e) =>
                          changeShot({ style: e.target.value as Shot["style"], asset_id: 0 })
                        }
                      >
                        <option value="title">片头标题</option>
                        <option value="stats">数据强调</option>
                        <option value="quote">引语</option>
                      </select>
                      <input
                        type="color"
                        aria-label="强调色"
                        className="size-9 shrink-0"
                        value={shot.accent}
                        onChange={(e) => changeShot({ accent: e.target.value, asset_id: 0 })}
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={!caps?.hyperframes}
                        onClick={() => start("hyperframes", index)}
                      >
                        渲染动效
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!caps?.zip}
                        onClick={() => start("archive", index)}
                      >
                        工程 ZIP
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!caps?.openmotion}
                        onClick={() => start("openmotion", index)}
                      >
                        导入 OpenMotion
                      </Button>
                    </div>
                    {p.motionProject && (
                      <p className={cn(caption, "break-all")}>OpenMotion 工程 {p.motionProject}</p>
                    )}
                  </>
                )}
                {shot.kind === "generate" && (
                  <>
                    <textarea
                      aria-label="补镜提示词"
                      className={field}
                      rows={3}
                      placeholder="描述需要生成的画面"
                      value={shot.prompt}
                      onChange={(e) => changeShot({ prompt: e.target.value })}
                    />
                    <GenerateShot
                      key={(draft?.id ?? "new") + ":" + index}
                      prompt={shot.prompt}
                      ratio={p.ratio}
                      durationMs={lengthOf(shot)}
                      onReady={(a) => attach(a, true)}
                      disabled={locked}
                    />
                  </>
                )}
              </>
            ) : (
              <p className={caption}>在这里替换素材、编辑字幕或生成缺失的镜头。</p>
            )}
          </section>
          <section className={box}>
            <h2 className="font-semibold">配音与混音</h2>
            {(["voice", "music"] as const).map((k) => (
              <select
                key={k}
                aria-label={k === "voice" ? "配音轨" : "音乐轨"}
                className={field}
                value={p[k]}
                onChange={(e) => update({ [k]: e.target.value })}
              >
                <option value="">{k === "voice" ? "选择配音" : "选择背景音乐"}</option>
                {audio.map((a) => (
                  <option key={a.id} value={a.id}>
                    {labelOf(a)}
                  </option>
                ))}
              </select>
            ))}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={p.mute}
                onChange={(e) => update({ mute: e.target.checked })}
              />
              静音原片
            </label>
            <div className="flex gap-2">
              <select
                aria-label="AI 音色"
                className={field}
                value={voice}
                onChange={(e) => setVoice(e.target.value)}
              >
                {["alloy", "nova", "echo"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <Button
                variant="secondary"
                onClick={() => start("speech", 0, voice)}
                disabled={!caps?.astra}
              >
                AI 合成配音
              </Button>
            </div>
            {changedVoice && <audio className="w-full" controls src={changedVoice.url} />}
            <p className={caption}>
              AI 合成语音会调用付费接口。优先朗读逐镜旁白，未写旁白时朗读脚本。
              {changedVoice && mediaLimitForVoice(changedVoice, duration)}
            </p>
          </section>
        </div>
      </fieldset>
      <section className={box}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto flex items-center gap-2 font-semibold">
            <Clapperboard className="size-4" />
            工程与成片
          </h2>
          <Button
            variant="outline"
            disabled={locked || !!missing || (!shots.length && !p.reeditManifest)}
            onClick={() => render(false)}
          >
            创建多轨画布
          </Button>
          <Button
            disabled={locked || !!missing || (!shots.length && !p.reeditManifest)}
            onClick={() => render(true)}
          >
            保存画布并导出 MP4
          </Button>
        </div>
        {p.renders.map((r, i) => (
          <div className="flex flex-wrap items-center gap-3 text-sm" key={r.canvas}>
            <Link className="underline underline-offset-4" to={"/canvas/" + r.canvas}>
              打开可编辑画布 · {p.renders.length - i}
            </Link>
            {r.asset ? (
              <a className="font-medium" target="_blank" rel="noreferrer" href={r.asset.url}>
                查看成片 ↗
              </a>
            ) : (
              (r.error ?? (r.job ? "后台渲染中" : ""))
            )}
          </div>
        ))}
      </section>
      <AssetPickerDialog
        open={!!picker}
        onOpenChange={(v) => {
          if (!v) setPicker(null);
        }}
        kind={picker === "reference" || picker === "synthesize" ? "video" : undefined}
        limit={picker === "assets" ? 24 : picker === "synthesize" ? 5 : 1}
        reasonOf={(a) =>
          (picker === "reference" || picker === "synthesize") && a.mimeType !== "video/mp4"
            ? "请选择 MP4"
            : picker === "replace" && a.kind === "audio"
              ? "请选择图片或视频"
              : null
        }
        onConfirm={pick}
      />
    </div>
  );
}

function mediaLimitForVoice(a: AssetDto, ms: number) {
  return (a.durationMs ?? 0) > ms ? "配音长于画面，导出时尾部将截断。" : "";
}
