import { useState } from "react";
import { CalendarClock, Plus, Play, Trash2, Copy } from "lucide-react";
import { toast } from "sonner";
import { enqueue } from "@/api/workshops";
import type { Entry, Work } from "@/api/workshops/type";
import { Segmented } from "@/components/home/segmented";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/admin-ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { useLibrary, useAction, useQueue, useWork } from "./hooks";
import { batch, callCount, labels, makeJob, workIssue, type Schedule } from "./model";
import { SourceList, WorkEditor } from "./editor";
import { Tasks } from "./tasks";
import { Workspace, Alert, Load, box, caption, row, field, label } from "./shared";

export default function Production() {
  const library = useLibrary(),
    queue = useQueue(),
    { busy, run, error } = useAction();
  const { work, setWork, update } = useWork();
  const [selected, set] = useState("");
  const [works, replace] = useState<Work[]>([]);
  const [method, chooseMethod] = useState<Entry>();
  const [editing, edit] = useState(-1);
  const [options, configure] = useState<Schedule>({
    when: "now",
    runs: 7,
    at: "",
    budget: 0,
    feishu: false,
  });
  const patch = (next: Partial<Schedule>) => configure((prev) => ({ ...prev, ...next }));
  const methods = library.entries.filter(
    (item) => item.kind === "playbook" && item.data.body?.trim(),
  );
  const planning = works.filter((w) => w.action === "plan" || w.action === "produce").length;
  const jobs = works.map((w) => makeJob(w, w.action, method));
  const count = works.length * (options.when === "daily" ? options.runs : 1);
  const cost = callCount(jobs, options.when === "daily" ? options.runs : 1);
  const issue = workIssue(work);
  const submit = () =>
    run(async () => {
      const data = batch(jobs, options);
      if (
        (cost || data.feishu) &&
        !(await confirm({
          title: "确认提交 " + count + " 项生产任务？",
          description: [
            cost
              ? "最多调用模型 " + cost + " 次，将发送文字、素材预览及选中的参考原片，产生上游费用。"
              : "",
            data.feishu ? "生产结果将发往已配置的飞书。" : "",
          ].join(""),
          confirmLabel: "确认提交",
        }))
      )
        return;
      const tasks = await enqueue(data);
      queue.add(tasks);
      set(tasks[0]?.id ?? "");
      toast.success("已提交 " + tasks.length + " 项生产任务");
      replace([]);
      chooseMethod(undefined);
      edit(-1);
    });
  return (
    <Workspace title="自动化生产中心" icon={CalendarClock}>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(24rem,1fr)]">
        <section className={box}>
          <h2 className="font-semibold">
            {editing >= 0 ? "编辑第 " + (editing + 1) + " 项" : "新建任务"}
          </h2>
          <Load state={library.phase} retry={library.reload} />
          <SourceList production library={library} onChange={setWork} />
          <WorkEditor work={work} update={update} production />
          <div className={row}>
            <Button
              disabled={busy || !!issue || (editing < 0 && works.length >= 32)}
              onClick={() => {
                replace(
                  editing < 0 ? [...works, work] : works.map((x, i) => (i === editing ? work : x)),
                );
                edit(-1);
              }}
            >
              <Plus />
              {editing < 0 ? "加入批次" : "更新任务"}
            </Button>
            {editing >= 0 && (
              <Button variant="ghost" onClick={() => edit(-1)}>
                放弃更改
              </Button>
            )}
            <p className={caption}>{issue}</p>
          </div>
        </section>
        <div className="min-w-0 space-y-4">
          <section className={box}>
            <div className={row}>
              <h2 className="mr-auto font-semibold">当前批次 · {works.length} / 32</h2>
            </div>
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {works.map((w, i) => (
                <div key={i} className="flex items-center gap-1 rounded-xl bg-muted p-2">
                  <button
                    disabled={busy}
                    className="min-w-0 flex-1 truncate text-left text-sm hover:underline"
                    onClick={() => {
                      edit(i);
                      setWork(w);
                    }}
                  >
                    {i + 1}. {w.title}
                    <span className={cn(caption, "ml-2")}>{labels[w.action]}</span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="复制任务"
                    disabled={busy || works.length >= 32}
                    onClick={() => replace([...works, w])}
                  >
                    <Copy />
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label="移除任务"
                    size="icon-sm"
                    disabled={busy}
                    onClick={() => {
                      replace(works.filter((_, j) => i !== j));
                      edit(-1);
                    }}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
            {planning > 0 && methods.length > 0 && (
              <>
                <label className={label}>
                  本批剪法 · {planning} 项 AI 拆解和自动出片
                  <select
                    aria-label="本批剪法"
                    className={field}
                    value={method?.id ?? ""}
                    disabled={busy}
                    onChange={(e) =>
                      chooseMethod(methods.find((item) => item.id === e.target.value))
                    }
                  >
                    <option value="">各自规划</option>
                    {methods.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title} · v{item.revision}
                      </option>
                    ))}
                  </select>
                </label>
                {method && (
                  <p
                    className={cn(
                      caption,
                      "max-h-36 overflow-y-auto whitespace-pre-line break-words",
                    )}
                  >
                    {method.data.body}
                  </p>
                )}
              </>
            )}
            <Segmented
              variant="chrome"
              label="执行方式"
              value={options.when}
              onChange={(when) => patch({ when })}
              options={[
                { value: "now", label: "立即" },
                { value: "once", label: "定时" },
                { value: "daily", label: "每天" },
              ]}
            />
            {options.when !== "now" && (
              <label className={label}>
                首次运行时间 · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                <input
                  type="datetime-local"
                  aria-label="首次运行时间"
                  className={field}
                  value={options.at}
                  onChange={(e) => patch({ at: e.target.value })}
                />
              </label>
            )}
            <div className="grid grid-cols-2 gap-3">
              {options.when === "daily" && (
                <label className={label}>
                  运行轮数
                  <input
                    type="number"
                    className={field}
                    value={options.runs || ""}
                    min={2}
                    max={31}
                    aria-label="运行轮数"
                    onChange={(e) => patch({ runs: Number(e.target.value) })}
                  />
                </label>
              )}
              <label className={label}>
                模型调用上限
                <input
                  type="number"
                  className={field}
                  value={options.budget}
                  min={0}
                  max={200}
                  aria-label="模型调用上限"
                  onChange={(e) => patch({ budget: Number(e.target.value) })}
                />
              </label>
            </div>
            <label className={cn(row, "text-sm")}>
              <input
                type="checkbox"
                disabled={!queue.feishu}
                checked={options.feishu && queue.feishu}
                onChange={(e) => patch({ feishu: e.target.checked })}
              />
              飞书回写{!queue.feishu && <span className={caption}>未配置</span>}
            </label>
            <div className={row}>
              <span className="mr-auto text-sm">
                共 {count} 项 · 预计调用模型 {cost} 次
              </span>
              <Button
                disabled={
                  busy ||
                  !count ||
                  editing >= 0 ||
                  cost > options.budget ||
                  count > 500 ||
                  (options.feishu && !queue.feishu)
                }
                onClick={submit}
              >
                <Play />
                提交生产
              </Button>
            </div>
            {cost > options.budget && <Alert>本批至少需要 {cost} 次模型调用额度</Alert>}
            {count > 500 && <Alert>本批超过 500 项，请减少轮数或拆分批次</Alert>}
            <Alert>{error}</Alert>
          </section>
          <Tasks queue={queue} selected={selected} onSelect={set} />
        </div>
      </div>
    </Workspace>
  );
}