import { useState } from "react";
import { Link } from "react-router";
import {
  Archive,
  CalendarClock,
  RefreshCw,
  ChevronDown,
  CheckCircle2,
  Clock,
  AlertCircle,
  LoaderCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { Task } from "@/api/workshops/type";
import { archive, controlTask } from "@/api/workshops";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/admin-ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { labels, callCount } from "./model";
import { useAction, type QueueState } from "./hooks";
import { box, row, field, caption, Empty, Alert, Media, PlanView, Load } from "./shared";

const statuses = {
  pending: "待执行",
  running: "生产中",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
};
const icons = {
  pending: Clock,
  running: LoaderCircle,
  succeeded: CheckCircle2,
  failed: AlertCircle,
  cancelled: Clock,
};

function TaskDetail({ task, queue }: { task: Task; queue: QueueState }) {
  const { busy, run, error } = useAction();
  const { request, status, result } = task;
  const outputs = result?.asset ? [result.asset] : (result?.assets ?? []);
  const plan = result?.plan ?? (result?.analysis ? result : undefined);
  const count = callCount([request], 1);
  async function operate(op: "retry" | "cancel" | "stop") {
    const title =
      op === "stop"
        ? "取消同批所有待执行任务？"
        : op === "cancel"
          ? "取消此任务？"
          : "重新提交此任务？";
    const description =
      op === "retry" && count
        ? "将再次向模型发送原输入，最多调用 " + count + " 次。"
        : task.request.name;
    if (
      !(await confirm({
        title,
        description,
        destructive: op !== "retry",
        confirmLabel: op === "retry" ? "重新提交" : "确认取消",
      }))
    )
      return;
    await controlTask(task.id, op);
    queue.reload();
    toast.success(op === "retry" ? "已提交重试" : "已取消待执行任务");
  }
  async function download() {
    const zip = await archive(task.id);
    const url = URL.createObjectURL(zip);
    const link = document.createElement("a");
    link.href = url;
    link.download = request.name + ".zip";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return (
    <div className="space-y-3 px-3 pt-1 pb-4">
      {task.message && <p className="break-all text-sm">{task.message}</p>}
      {request.notes && (
        <details className="text-sm">
          <summary className="cursor-pointer">本次剪辑要求</summary>
          <p className="mt-1 whitespace-pre-wrap break-words">{request.notes}</p>
        </details>
      )}
      {task.feishu && <p className={caption}>飞书 · {task.sync || "等待同步"}</p>}
      {result?.warning && <Alert>{result.warning}</Alert>}
      {result?.report && (
        <section className="space-y-2 rounded-xl bg-muted p-3 text-sm">
          <strong>质检报告</strong>
          <p>{result.report.summary}</p>
          {!!result.report.samples?.length && (
            <details>
              <summary className="cursor-pointer">
                镜头对比 · {result.report.samples.length}
              </summary>
              <ol className="mt-2 max-h-52 space-y-2 overflow-auto">
                {result.report.samples.map((s, i) => (
                  <li key={i} className={row}>
                    <span className="w-16">{(s.at_ms / 1000).toFixed(1)} 秒</span>
                    <progress
                      className="min-w-0 flex-1 accent-primary"
                      value={s.similarity}
                      max={1}
                    />
                    <span>{Math.round(s.similarity * 100)}%</span>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </section>
      )}
      <div className={row}>
        {result?.archive && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(download)}>
            <Archive />
            工程 ZIP
          </Button>
        )}
        {result?.canvas && (
          <Link className="text-sm underline" to={"/canvas/" + result.canvas}>
            打开多轨画布
          </Link>
        )}
        {status === "pending" && (
          <Button
            disabled={busy}
            variant="outline"
            size="sm"
            onClick={() => run(() => operate("cancel"))}
          >
            取消任务
          </Button>
        )}
        {task.batch &&
          queue.items.some(
            (t) => t.batch === task.batch && t.id !== task.id && t.status === "pending",
          ) && (
            <Button
              disabled={busy}
              variant="outline"
              size="sm"
              onClick={() => run(() => operate("stop"))}
            >
              取消本批余项
            </Button>
          )}
        {status === "failed" && (
          <Button
            disabled={busy}
            variant="outline"
            size="sm"
            onClick={() => run(() => operate("retry"))}
          >
            重新提交
          </Button>
        )}
      </div>
      {(request.action === "remix" || request.action === "carousel" || result?.asset) && (
        <div className={cn("grid gap-3", outputs.length > 1 && "grid-cols-2")}>
          {outputs.map((a, i) => (
            <div className="min-w-0 space-y-1" key={a.id}>
              <Media asset={a} />
              <a href={a.url} target="_blank" rel="noreferrer" className="text-sm underline">
                {a.kind === "video" ? "查看成片" : "原图 " + (i + 1)} ↗
              </a>
            </div>
          ))}
        </div>
      )}
      {plan && <PlanView plan={plan} />}
      <Alert>{error}</Alert>
    </div>
  );
}
export function Tasks({
  queue,
  onlyRemix = false,
  selected,
  onSelect,
}: {
  queue: QueueState;
  onlyRemix?: boolean;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const [filter, set] = useState("");
  const [limit, show] = useState(20);
  const list = queue.items.filter(
    (t) =>
      (!onlyRemix || ["remix", "carousel"].includes(t.request.action)) &&
      (!filter || t.status === filter),
  );
  return (
    <section className={box}>
      <div className={row}>
        <h2 className="mr-auto font-semibold">
          {onlyRemix ? "复刻记录" : "生产记录"} · {list.length}
        </h2>
        <select
          className={cn(field, "w-auto")}
          value={filter}
          aria-label="筛选状态"
          onChange={(e) => set(e.target.value)}
        >
          <option value="">全部状态</option>
          {Object.entries(statuses).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
        <Button variant="ghost" size="icon-sm" aria-label="刷新记录" onClick={queue.reload}>
          <RefreshCw />
        </Button>
      </div>
      <Load state={queue.phase} retry={queue.reload} />
      {!list.length && queue.phase === "ready" && <Empty icon={CalendarClock} title="暂无记录" />}
      <ul className="divide-y divide-border">
        {list.slice(0, limit).map((t) => {
          const Icon = icons[t.status] ?? Clock;
          const open = selected === t.id;
          return (
            <li key={t.id}>
              <button
                className="flex w-full items-center gap-3 rounded-xl py-3 px-2 text-left hover:bg-muted"
                aria-expanded={open}
                onClick={() => onSelect(open ? "" : t.id)}
              >
                <Icon
                  className={cn(
                    "size-4 shrink-0",
                    t.status === "succeeded"
                      ? "text-status-success"
                      : t.status === "running"
                        ? "text-status-running animate-spin"
                        : t.status === "failed"
                          ? "text-destructive"
                          : "text-muted-foreground",
                  )}
                />
                <span className="min-w-0 flex-1">
                  <strong className="block truncate text-sm font-medium">{t.request.name}</strong>
                  <span className={caption}>
                    {labels[t.request.action]} ·{" "}
                    {new Date(t.at).toLocaleString("zh-CN", { hour12: false })}
                  </span>
                </span>
                <span className="text-xs">{statuses[t.status]}</span>
                <ChevronDown className={cn("size-4", open && "rotate-180")} />
              </button>
              {open && <TaskDetail queue={queue} task={t} />}
            </li>
          );
        })}
      </ul>
      {list.length > limit && (
        <Button size="sm" variant="outline" onClick={() => show(limit + 20)}>
          显示更多
        </Button>
      )}
    </section>
  );
}