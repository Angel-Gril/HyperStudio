import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { toast } from "sonner";
import { capabilities, saveDraft, type Capabilities } from "@/api/studio";
import type { Entry, Queue, Work, Task } from "@/api/workshops/type";
import { library, storeEntry, deleteEntry, productions } from "@/api/workshops";
import { confirm } from "@/components/admin-ui/confirm-dialog";
import { ApiError } from "@/utils/requests/request";
import { blankWork, normalizeWork, toStudio } from "./model";

/** 一次用户动作只发起一次写入，不自动重试可能已开始计费的请求。 */
export function useAction() {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(fn: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
      if (!(e instanceof ApiError)) toast.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }
  return { busy, run, error, setError };
}

/** 从同一账号的个人库读取素材与模板，失败时可重新载入。 */
export function useLibrary() {
  const [entries, set] = useState<Entry[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [version, reload] = useState(0);
  const [caps, setCaps] = useState<Capabilities>();
  useEffect(() => {
    const ctrl = new AbortController();

    void library(ctrl.signal)
      .then((items) => {
        if (!ctrl.signal.aborted) {
          set(items.map((t) => ({ ...t, data: normalizeWork({ ...t.data, title: t.title }) })));
          setPhase("ready");
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setPhase("failed");
      });
    void capabilities()
      .then(setCaps)
      .catch(() => setCaps(undefined));
    return () => ctrl.abort();
  }, [version]);
  const save = useCallback(async (kind: Entry["kind"], w: Work, current?: Entry) => {
    if (!w.title.trim()) throw Error("请先填写名称");
    const entry = await storeEntry(kind, { ...w, title: w.title.trim() }, current);
    set((old) => [entry, ...old.filter((v) => v.id !== entry.id)]);
    return entry;
  }, []);
  const remove = (entry: Entry) =>
    confirm({
      title: "删除「" + entry.title + "」？",
      description: "仅移除个人记录，已入库的素材仍会保留。",
      destructive: true,
      confirmLabel: "删除",
      onConfirm: async () => {
        await deleteEntry(entry.id);
        set((old) => old.filter((x) => x.id !== entry.id));
      },
    });
  return {
    entries,
    phase,
    caps,
    save,
    remove,
    reload: () => {
      setPhase("loading");
      reload((v) => v + 1);
    },
  };
}

/** 只有队列里仍有待执行的记录时才轮询，提交后不等待下一轮即可看见新记录。 */
export function useQueue() {
  const [queue, set] = useState<Queue>({ items: [], feishu: false, pexels: false });
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [version, reload] = useState(0);
  const active = queue.items.some((t) => t.status === "pending" || t.status === "running");
  useEffect(() => {
    const ctrl = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        const state = await productions(ctrl.signal);
        if (ctrl.signal.aborted) return;
        set(state);
        setPhase("ready");
      } catch {
        if (!ctrl.signal.aborted) setPhase("failed");
      }
      if (!ctrl.signal.aborted && active) timer = window.setTimeout(poll, 5000);
    };
    if (active && version === 0 && phase === "ready") timer = window.setTimeout(poll, 3500);
    else void poll();
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [version, active, phase]);
  const add = (tasks: Task[]) => {
    const ids = new Set(tasks.map((t) => t.id));
    set((old) => ({ ...old, items: [...tasks, ...old.items.filter((x) => !ids.has(x.id))] }));
  };
  return { ...queue, phase, add, reload: () => reload((v) => v + 1) };
}
export type QueueState = ReturnType<typeof useQueue>;
export type LibraryState = ReturnType<typeof useLibrary>;

/** 只在页面进入时接收跨工作室传来的编辑副本，不在浏览器本地持久化。 */
export function useWork() {
  const { state } = useLocation();
  const [work, setWork] = useState<Work>(() =>
    state?.work ? normalizeWork(state.work) : blankWork(),
  );
  return { work, setWork, update: (patch: Partial<Work>) => setWork((w) => ({ ...w, ...patch })) };
}
/** 先把所选内容单独保存为工作室草稿，刷新后也能从项目列表找回。 */
export function useOpenStudio() {
  const navigate = useNavigate();
  return async (w: Work) => {
    const draft = await saveDraft(toStudio(w));
    void navigate("/studio?draft=" + encodeURIComponent(draft.id));
  };
}
