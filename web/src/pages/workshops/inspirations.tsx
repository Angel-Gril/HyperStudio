import { useState, useEffect } from "react";
import { Link } from "react-router";
import {
  Bookmark,
  Link2,
  Search,
  Plus,
  Save,
  Trash2,
  Scissors,
  Sparkles,
  Layers,
  CalendarClock,
  FileText,
} from "lucide-react";
import { toast } from "sonner";
import type { Entry, Work } from "@/api/workshops/type";
import { collect, searchMedia } from "@/api/workshops";
import { toRequest } from "@/api/workshops/convert";
import { getJob, submitJob } from "@/api/studio";
import type { Plan } from "@/pages/studio/project";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/admin-ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { useLibrary, useAction, useOpenStudio } from "./hooks";
import { blankWork, cleanURL, makeJob, splitTags, workFromEntry } from "./model";
import {
  Workspace,
  Alert,
  Load,
  box,
  caption,
  field,
  row,
  Empty,
  Materials,
  Media,
  PlanView,
} from "./shared";

function Gallery({ onPick }: { onPick: (work: Work) => Promise<void> }) {
  const [term, set] = useState("");
  const [hits, show] = useState<Awaited<ReturnType<typeof searchMedia>>>();
  const { run, busy, error } = useAction();
  const search = () => run(async () => show(await searchMedia(term.trim())));
  return (
    <details className={box}>
      <summary className="cursor-pointer text-sm font-semibold">外部素材库 · Pexels</summary>
      <form
        className={row}
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          className={cn(field, "flex-1")}
          value={term}
          onChange={(e) => set(e.target.value)}
          aria-label="搜索外部素材"
          placeholder="图片与视频关键词"
        />
        <Button type="submit" disabled={busy || !term.trim()}>
          <Search />
          搜索
        </Button>
      </form>
      <Alert>{error}</Alert>
      {hits && !hits.length && <Empty icon={Search} title="没有匹配的素材" />}
      <div className="grid max-h-96 grid-cols-2 gap-3 overflow-auto">
        {hits?.map((hit) => (
          <div className="min-w-0 space-y-2" key={hit.url}>
            <img
              className="aspect-video w-full rounded-lg object-cover"
              referrerPolicy="no-referrer"
              loading="lazy"
              src={cleanURL(hit.preview)}
              alt={hit.author}
            />
            <a
              className="block truncate text-xs hover:underline"
              target="_blank"
              rel="noreferrer"
              href={cleanURL(hit.source)}
            >
              {hit.author} ↗
            </a>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const source = await collect(hit.url);
                  if (!source.assets.length) throw Error(source.warning || "没有取得可用素材");
                  await onPick({
                    ...blankWork(),
                    title: (term + " · " + hit.author).slice(0, 120),
                    body: hit.author,
                    url: cleanURL(hit.source),
                    tags: ["Pexels"],
                    assets: source.assets,
                  });
                })
              }
            >
              <Plus />
              收藏{hit.kind === "video" ? "视频" : "图片"}
            </Button>
          </div>
        ))}
      </div>
    </details>
  );
}

export default function Inspirations() {
  const { save, remove, phase, entries, reload, caps } = useLibrary();
  const openStudio = useOpenStudio();
  const { run, busy, error, setError } = useAction();
  const [entry, setEntry] = useState<Entry>();
  const [share, setShare] = useState("");
  const [query, search] = useState("");
  const [work, set] = useState(blankWork);
  const [tags, tag] = useState("");
  const update = (patch: Partial<Work>) => set((old) => ({ ...old, ...patch }));
  const [warning, warn] = useState("");
  const [retry, refresh] = useState(0);
  const copy = { ...work, title: work.title.trim(), tags: splitTags(tags) };
  const next = workFromEntry(copy);
  const filtered = entries.filter(
    (e) =>
      e.kind === "inspiration" &&
      [e.title, e.data.body, ...e.data.tags]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().replace(/^#/, "").toLowerCase()),
  );
  const open = (item?: Entry) => {
    setEntry(item);
    const w = item?.data ?? blankWork();
    set(w);
    tag(w.tags.join(" "));
    warn("");
    setError("");
  };
  const add = async (w: Work) => {
    const item = await save("inspiration", w);
    open(item);
    toast.success("已收藏");
  };
  const parse = () =>
    run(async () => {
      const source = await collect(share.trim());
      await add({
        ...blankWork(),
        title: (
          source.title ||
          source.body ||
          source.assets[0]?.fileName ||
          source.url ||
          "新灵感"
        ).slice(0, 120),
        url: source.url,
        body: source.body ?? "",
        assets: source.assets,
      });
      warn(source.warning ?? "");
      setShare("");
    });
  const analyze = () =>
    run(async () => {
      if (
        !(await confirm({
          title: "用 Astra 拆解这条灵感？",
          description: "将发送文案、素材预览及第一条参考 MP4，调用 1 次付费模型。",
          confirmLabel: "确认拆解",
        }))
      )
        return;
      const saved = await save("inspiration", copy, entry);
      open(saved);
      const job = await submitJob({ ...toRequest(makeJob(next, "plan")) });
      const waiting = { ...copy, analysisId: job.job_id };
      set(waiting);
      open(await save("inspiration", waiting, saved));
    });
  useEffect(() => {
    if (!work.analysisId || !entry) return;
    const ctrl = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        const task = await getJob(work.analysisId!, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (task.status === "succeeded" || task.status === "failed") {
          const data = {
            ...work,
            analysisId: undefined,
            plan: task.status === "succeeded" ? (task.result as Plan) : work.plan,
          };
          const updated = await save("inspiration", data, entry);
          if (!ctrl.signal.aborted) {
            setEntry(updated);
            set(data);
            setError(task.status === "failed" ? task.message || "拆解失败" : "");
          }
        } else timer = window.setTimeout(poll, 3000);
      } catch (e) {
        if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : "读取失败");
      }
    };
    void poll();
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [entry, work, retry, save, setError]);
  const pending = !!work.analysisId;
  return (
    <Workspace
      title="灵感工作室"
      icon={Bookmark}
      actions={
        <Button variant="outline" disabled={busy} onClick={() => open()}>
          <Plus />
          新建灵感
        </Button>
      }
    >
      <form
        className={cn(box, "flex flex-wrap items-center gap-3 space-y-0")}
        onSubmit={(e) => {
          e.preventDefault();
          void parse();
        }}
      >
        <Link2 className="text-muted-foreground size-5" />
        <input
          aria-label="分享内容"
          disabled={busy}
          value={share}
          placeholder="粘贴分享链接、分享文案或授权媒体直链"
          maxLength={4096}
          className={cn(field, "min-w-44 flex-1")}
          onChange={(e) => setShare(e.target.value)}
        />
        <Button type="submit" disabled={busy || !share.trim()}>
          解析并收藏
        </Button>
      </form>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(17rem,0.82fr)_minmax(0,1.18fr)]">
        <div className="min-w-0 space-y-4">
          <section className={box}>
            <div className={row}>
              <h2 className="mr-auto font-semibold">我的灵感 · {filtered.length}</h2>
              <Load state={phase} retry={reload} />
            </div>
            <input
              className={field}
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder="搜索标题、正文或标签"
              aria-label="搜索收藏"
            />
            {!filtered.length && phase === "ready" && (
              <Empty title={query ? "无匹配灵感" : "还没有收藏"} icon={Bookmark} />
            )}
            <div className="max-h-[60svh] overflow-y-auto space-y-1">
              {filtered.map((item) => (
                <button
                  key={item.id}
                  className={cn(
                    "flex items-center w-full gap-3 text-left p-2 rounded-xl hover:bg-muted",
                    entry?.id === item.id && "bg-muted",
                  )}
                  disabled={busy}
                  onClick={() => open(item)}
                >
                  <span className="grid size-14 shrink-0 place-items-center rounded-lg bg-chrome-hover text-muted-foreground">
                    {item.data.assets[0] ? (
                      <Media small asset={item.data.assets[0]} />
                    ) : (
                      <FileText className="size-5" />
                    )}
                  </span>
                  <span className="min-w-0 space-y-1">
                    <strong className="block truncate text-sm font-medium">{item.title}</strong>
                    <span className={cn(caption, "line-clamp-1")}>
                      {item.data.tags.length
                        ? item.data.tags.map((s) => "#" + s).join(" ")
                        : item.data.body || item.data.url || "手动收藏"}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
          <Gallery onPick={add} />
        </div>
        <section className={box}>
          <div className={row}>
            <h2 className="mr-auto font-semibold">{entry ? "灵感详情" : "新建灵感"}</h2>
            {entry && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="删除收藏"
                disabled={busy || pending}
                onClick={async () => {
                  if (await remove(entry)) open();
                }}
              >
                <Trash2 />
              </Button>
            )}
          </div>
          <fieldset className="min-w-0 space-y-3" disabled={busy || pending}>
            <input
              aria-label="灵感标题"
              maxLength={120}
              className={field}
              placeholder="标题"
              value={work.title}
              onChange={(e) => update({ title: e.target.value })}
            />
            <input
              aria-label="来源地址"
              className={field}
              maxLength={4096}
              placeholder="来源地址（可选）"
              value={work.url}
              onChange={(e) => update({ url: e.target.value })}
            />
            <textarea
              className={field}
              aria-label="正文"
              rows={5}
              value={work.body}
              maxLength={40000}
              placeholder="正文或灵感笔记"
              onChange={(e) => update({ body: e.target.value })}
            />
            <input
              className={field}
              aria-label="标签"
              value={tags}
              onChange={(e) => tag(e.target.value)}
              placeholder="添加标签，用逗号或空格分隔"
              maxLength={240}
            />
            <Materials work={work} update={update} />
          </fieldset>
          {warning && <p className="text-sm text-status-warning">{warning}</p>}
          <div className={row}>
            <Button
              disabled={busy || pending || !copy.title}
              onClick={() =>
                run(async () => {
                  open(await save("inspiration", copy, entry));
                  toast.success("已保存");
                })
              }
            >
              <Save />
              {entry ? "保存修改" : "收藏灵感"}
            </Button>
            <Button
              variant="outline"
              disabled={busy || pending || !copy.title || !caps?.astra}
              onClick={analyze}
            >
              <Sparkles />
              {pending ? "拆解中" : "AI 拆解"}
            </Button>
            {cleanURL(work.url) && (
              <a
                className="text-xs underline"
                href={cleanURL(work.url)}
                target="_blank"
                rel="noreferrer"
              >
                打开原帖 ↗
              </a>
            )}
          </div>
          <Alert>{error}</Alert>
          {pending && error && (
            <div className={row}>
              <Button size="sm" onClick={() => refresh((x) => x + 1)}>
                重新读取
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  run(async () =>
                    open(await save("inspiration", { ...work, analysisId: undefined }, entry)),
                  )
                }
              >
                停止跟踪
              </Button>
            </div>
          )}
          {work.plan && <PlanView plan={work.plan} />}
          <div className={cn(row, "border-t pt-4")}>
            <Button
              disabled={!copy.title || busy}
              variant="secondary"
              nativeButton={false}
              render={<Link to="/remix" state={{ work: next }} />}
            >
              <Layers />
              去复刻
            </Button>
            <Button
              disabled={!copy.title || busy}
              variant="secondary"
              onClick={() => run(() => openStudio(next))}
            >
              <Scissors />
              转入剪辑
            </Button>
            <Button
              disabled={!copy.title || busy}
              variant="secondary"
              nativeButton={false}
              render={<Link to="/production" state={{ work: next }} />}
            >
              <CalendarClock />
              安排生产
            </Button>
          </div>
        </section>
      </div>
    </Workspace>
  );
}
