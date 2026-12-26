import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/utils/requests/request";
import { getAsset } from "@/api/asset";
import { createCanvas } from "@/api/canvas";
import { exportCanvasCut, getCutExport } from "@/api/canvas/cut-export";
import {
  capabilities,
  getDraft,
  getJob,
  listAssetShots,
  listDrafts,
  saveDraft,
  submitJob,
  type AssetShot,
  type Capabilities,
  type Draft,
} from "@/api/studio";
import { library as listWorkshopLibrary, storeEntry } from "@/api/workshops";
import { playbookWork } from "@/api/workshops/convert";
import type { Entry as LibraryEntry } from "@/api/workshops/type";
import {
  applyResult,
  blankProject,
  buildEdit,
  fromTemplate,
  lengthOf,
  makeTemplate,
  mergeAssets,
  prepareReeditProject,
  type Action,
  type Plan,
  type Project,
} from "./project";
import {
  readReeditManifest,
  validateReeditManifest,
  type ReeditManifest,
} from "@/utils/canvas/reedit-manifest";

function downloadArchive(data: unknown) {
  const raw = atob((data as { zip: string }).zip);
  const url = URL.createObjectURL(
    new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], { type: "application/zip" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "motion-project.zip";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** 每次提交记录任务编号；重新打开草稿时恢复轮询，不重复提交。 */
export function useProject() {
  const [p, setProject] = useState(blankProject);
  const [draft, setDraft] = useState<Draft>();
  const [list, setList] = useState<Omit<Draft, "data">[]>([]);
  const [caps, setCaps] = useState<Capabilities>();
  const [shotCatalog, setShotCatalog] = useState<Record<string, AssetShot[]>>({});
  const [playbooks, setPlaybooks] = useState<LibraryEntry[]>([]);
  const [initial] = useState(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("draft"),
  );
  const [busy, setBusy] = useState(!!initial);
  const [error, setError] = useState("");
  const [settling, setSettling] = useState(false);
  const [retry, setRetry] = useState(0);
  const current = useRef<Draft | undefined>(undefined);
  const running = useRef(false);
  const pending = p.job || p.renders.find((v) => v.job && !v.asset && !v.error);
  const locked = busy || !!pending;
  const dirty = draft ? draft.data !== p : JSON.stringify(p) !== JSON.stringify(blankProject());
  const update = (patch: Partial<Project>) => {
    if (locked || running.current) return;
    setProject((v) => {
      if (!v.reeditManifest) return { ...v, ...patch };
      return patch.title === undefined ? v : { ...v, title: patch.title };
    });
  };
  const updateCaptionChecks = ({
    checkBurnedSubtitles,
    linkSubtitlesToAudio,
    audio,
  }: ReeditManifest) => {
    if (locked || running.current) return;
    setProject((v) => {
      if (!v.reeditManifest) return v;
      const reeditManifest = {
        ...v.reeditManifest,
        checkBurnedSubtitles,
        linkSubtitlesToAudio,
        audio: v.reeditManifest.audio && { ...v.reeditManifest.audio, mixed: audio?.mixed },
      };
      return validateReeditManifest(reeditManifest) ? v : { ...v, reeditManifest };
    });
  };
  const select = useCallback((d?: Draft) => {
    current.current = d;
    setDraft(d);
    setProject(d?.data ?? blankProject());
    setError("");
  }, []);
  const remember = useCallback((d: Draft) => {
    const { id, title, revision, updated_at } = d;
    setList((l) => [{ id, title, revision, updated_at }, ...l.filter((x) => x.id !== d.id)]);
  }, []);
  const save = useCallback(
    async (data: Project) => {
      const d = await saveDraft(data, current.current);
      remember(d);
      select(d);
      return d;
    },
    [remember, select],
  );
  useEffect(() => {
    if (initial) {
      let disposed = false;

      void getDraft(encodeURIComponent(initial))
        .then((d) => {
          if (disposed) return;
          if (
            d.data?.version !== 1 ||
            !Array.isArray(d.data.plan?.shots) ||
            !Array.isArray(d.data.assets) ||
            !Array.isArray(d.data.renders)
          )
            throw Error("此工程版本暂不兼容");
          select(d);
        })
        .catch(() => {
          if (!disposed) setError("导入草稿失败，请从草稿列表选择项目");
        })
        .finally(() => {
          if (!disposed) setBusy(false);
        });
      return () => {
        disposed = true;
      };
    }
  }, [select, initial]);
  useEffect(() => {
    void capabilities()
      .then(setCaps)
      .catch(() => setError("无法获取引擎状态，可继续手动编排"));
    void listDrafts()
      .then((v) => setList(v.items ?? []))
      .catch(() => setError("草稿列表读取失败"));
    void listWorkshopLibrary()
      .then((items) =>
        setPlaybooks(
          items.filter((e) => e.kind === "playbook" || e.data?.tags?.includes("方法论")),
        ),
      )
      .catch(() => {});
  }, []);
  const videoAssetKey = p.assets
    .filter((a) => a.kind === "video")
    .map((a) => a.id)
    .sort()
    .join(",");
  useEffect(() => {
    const ids = videoAssetKey ? videoAssetKey.split(",") : [];
    if (!ids.length) return;
    let disposed = false;
    void listAssetShots(ids)
      .then((res) => {
        if (!disposed) setShotCatalog(res.items ?? {});
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [videoAssetKey]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const run = async (fn: () => Promise<unknown>) => {
    if (busy || running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const importReeditManifest = (file: File) =>
    run(async () => {
      if (pending) return;
      if (file.size > 512 * 1024) throw Error("重剪方案文件不能超过 512 KB");
      let raw: unknown;
      try {
        raw = JSON.parse(await file.text());
      } catch {
        throw Error("重剪方案不是有效 JSON");
      }
      const manifest = readReeditManifest(raw);
      if (!manifest) throw Error(validateReeditManifest(raw) ?? "重剪方案格式无效");
      const ids = new Set([manifest.sourceAssetId]);
      if (manifest.audio) ids.add(manifest.audio.assetId);
      const assets = await Promise.all([...ids].map((id) => getAsset(id)));
      const base = {
        ...blankProject(),
        title:
          file.name
            .replace(/\.json$/i, "")
            .trim()
            .slice(0, 100) || blankProject().title,
      };
      const next = prepareReeditProject(base, manifest, assets);
      if (dirty) await save(p);
      const imported = await saveDraft(next);
      remember(imported);
      select(imported);
    });
  const switchTo = (id: string) =>
    run(async () => {
      if (dirty) await save(p);
      if (!id) {
        select();
        return;
      }
      const d = await getDraft(id);
      if (
        d.data.version !== 1 ||
        !Array.isArray(d.data.plan?.shots) ||
        !Array.isArray(d.data.assets) ||
        !Array.isArray(d.data.renders)
      )
        throw Error("此工程版本暂不兼容");
      select(d);
    });
  const template = () =>
    run(async () => {
      if (!p.plan.shots.length) throw Error("请先编排镜头");
      const data = fromTemplate(makeTemplate(p));
      data.title = ("模板 · " + p.title).slice(0, 120);
      remember(await saveDraft(data));
      toast.success("模板已存入个人草稿，打开后可另存为副本");
    });
  const duplicate = () =>
    run(async () => {
      const d = await saveDraft({
        ...p,
        title: (p.title + " · 副本").slice(0, 120),
        job: undefined,
        renders: [],
      });
      remember(d);
      select(d);
    });
  const savePlaybook = (title: string, notes: string) =>
    run(async () => {
      const cleanNotes = notes.trim();
      if (!cleanNotes) throw Error("请先总结或填写方法论内容再保存");
      const cleanTitle = (title.trim() || "未命名剪辑方法论").slice(0, 120);
      const entry = await storeEntry(
        "playbook",
        playbookWork(cleanTitle, cleanNotes, p.ratio, p.seconds),
      );
      setPlaybooks((prev) => [entry, ...prev.filter((x) => x.id !== entry.id)]);
      toast.success("已存为全局方法论配方，所有项目均可一键挂载");
    });
  const start = (
    action: Action,
    index = 0,
    voice = "alloy",
    extra?: { assetId?: string; assetIds?: string[]; useLibrary?: boolean },
  ) =>
    run(async () => {
      if (pending || p.reeditManifest) return;
      const shot = p.plan.shots[index];
      let body: Record<string, unknown> = { action };
      if (action === "plan" || action === "produce") {
        const assets = p.assets.filter((a) => a.kind !== "audio");
        if (assets.length > 24) throw Error("单次规划最多使用 24 份画面素材，请移除多余素材");
        body = {
          action,
          ...(action === "produce"
            ? {
                name: p.title,
                voice,
                voice_id: voice ? 0 : Number(p.voice),
                music_id: Number(p.music),
                mute: p.mute,
              }
            : {}),
          mode: p.mode,
          topic: p.topic,
          notes: p.notes,
          ratio: p.ratio,
          duration_ms: Math.round(p.seconds * 1000),
          asset_ids: assets.map((a) => Number(a.id)),
          use_library: !!extra?.useLibrary,
          reference_id: p.mode === "reference" ? Number(p.reference?.id ?? 0) : 0,
        };
      } else if (action === "speech") {
        const topic =
          p.plan.shots
            .map((s) => s.voiceover)
            .filter(Boolean)
            .join("。") || p.plan.script;
        if (!topic.trim() || [...topic].length > 2000)
          throw Error("配音需要 1 至 2000 字旁白或脚本");
        body = { action, topic, voice };
      } else if (action === "popost" || action === "firered") {
        body = { action, reference_id: Number(p.reference?.id) };
      } else if (action === "index_shots") {
        const target = Number(extra?.assetId ?? 0);
        if (!target) throw Error("请选择要拆镜的视频素材");
        body = { action, reference_id: target };
      } else if (action === "synthesize") {
        const ids = (extra?.assetIds ?? []).map(Number).filter((n) => n > 0);
        if (ids.length < 2 || ids.length > 5) throw Error("请选择 2 至 5 条 MP4 参考视频");
        body = { action, topic: p.topic, asset_ids: ids };
      } else {
        if (!shot.title.trim() || lengthOf(shot) < 500 || lengthOf(shot) > 60000)
          throw Error("请填写动效标题，单段需为 0.5 至 60 秒");
        body = {
          action,
          title: shot.title,
          subtitle: "",
          style: shot.style,
          accent: shot.accent,
          ratio: p.ratio,
          duration_ms: lengthOf(shot),
        };
      }
      await save(p);
      const { job_id } = await submitJob(body);
      const data = { ...p, job: { id: job_id, action, index } };
      setProject(data);
      await save(data);
    });
  const render = (exportNow: boolean) =>
    run(async () => {
      if (pending) return;
      const { graph, timeline } = buildEdit(p);
      await save(p);
      const canvas = await createCanvas({ title: p.title + " · 剪辑", graph });
      const next = { ...p, renders: [{ canvas: canvas.id }, ...p.renders].slice(0, 30) };
      setProject(next);
      await save(next);
      if (!exportNow) {
        toast.success("已创建多轨画布");
        return;
      }
      const job = await exportCanvasCut(canvas.id, "studio-cut", timeline);
      const data = { ...next, renders: [{ canvas: canvas.id, job }, ...p.renders].slice(0, 30) };
      setProject(data);
      await save(data);
    });
  useEffect(() => {
    if (!pending || busy) return;
    const ctl = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      try {
        let next: Project | undefined;
        let failure = "";
        if (p.job) {
          const state = await getJob(p.job.id, ctl.signal).catch((e) => {
            if (e instanceof ApiError && e.status === 404)
              return { status: "expired", message: "后台记录已到期", result: undefined };
            throw e;
          });
          if (ctl.signal.aborted) return;
          if (state.status === "succeeded") {
            if (p.job.action === "produce")
              failure = (state.result as { warning?: string }).warning ?? "";
            if (p.job.action === "archive") downloadArchive(state.result);
            if (p.job.action === "index_shots") {
              const res = state.result as { asset_id?: string; shots?: AssetShot[] };
              if (res?.asset_id && Array.isArray(res.shots)) {
                setShotCatalog((prev) => ({ ...prev, [res.asset_id!]: res.shots! }));
              }
            }
            next = applyResult(p, p.job, state.result);
            if (p.job.action === "plan") {
              const planRes = state.result as Plan;
              const known = new Set(next.assets.map((a) => a.id));
              const missingIds = [
                ...new Set(
                  (planRes?.shots ?? [])
                    .map((s) => (s.asset_id ? String(s.asset_id) : ""))
                    .filter((id) => id && !known.has(id)),
                ),
              ];
              if (missingIds.length) {
                const fetched = (
                  await Promise.all(missingIds.map((id) => getAsset(id).catch(() => null)))
                ).filter((x): x is NonNullable<typeof x> => !!x);
                if (fetched.length) {
                  next = { ...next, assets: mergeAssets(next.assets, fetched) };
                }
              }
            }
          } else if (state.status === "expired") {
            const record = p.completedProduction;
            const recovered =
              record?.resultId && p.job.id === record.job
                ? { ...record, asset: await getAsset(record.resultId) }
                : null;
            next = {
              ...p,
              job: undefined,
              completedProduction: undefined,
              renders: recovered ? [recovered, ...p.renders] : p.renders,
            };
            failure = recovered
              ? "已恢复自动制作的画布和成片，原规划记录已过期。"
              : "后台记录已过期，已保留原草稿。";
          } else if (state.status === "failed") {
            failure = state.message || "后台任务失败";
            next = { ...p, job: undefined };
          }
        } else {
          const r = p.renders.find((x) => x.job && !x.asset && !x.error);
          if (!r?.job) return;
          const state = r.resultId
            ? { status: "succeeded", asset_id: r.resultId }
            : await getCutExport(r.canvas, r.job, ctl.signal);
          if (state.status === "succeeded" && state.asset_id) {
            const asset = await getAsset(state.asset_id);
            next = { ...p, renders: p.renders.map((v) => (v === r ? { ...r, asset } : v)) };
          } else if (state.status === "failed") {
            failure = "合成失败，已保留可编辑画布";
            next = {
              ...p,
              renders: p.renders.map((v) => (v === r ? { ...r, error: failure } : v)),
            };
          }
        }
        if (ctl.signal.aborted) return;
        if (!next) {
          timer = window.setTimeout(poll, 2200);
          return;
        }
        setSettling(true);
        const saved = await saveDraft(next, current.current);
        if (ctl.signal.aborted) return;
        remember(saved);
        select(saved);
        if (failure) setError(failure);
        else toast.success("后台任务完成，结果已写入草稿");
      } catch (e) {
        if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : "查询失败，请重试");
      } finally {
        if (!ctl.signal.aborted) setSettling(false);
      }
    };
    timer = window.setTimeout(poll, 450);
    return () => {
      ctl.abort();
      window.clearTimeout(timer);
    };
  }, [p, pending, busy, retry, remember, select]);
  return {
    p,
    update,
    draft,
    list,
    locked,
    busy: busy || settling,
    dirty,
    error,
    setError,
    caps,
    shotCatalog: videoAssetKey ? shotCatalog : {},
    playbooks,
    savePlaybook,
    run,
    start,
    render,
    save: () => run(() => save(p)),
    switchTo,
    template,
    duplicate,
    retry: () => {
      setError("");
      setRetry((i) => i + 1);
    },
    importReeditManifest,
    updateCaptionChecks,
  };
}
