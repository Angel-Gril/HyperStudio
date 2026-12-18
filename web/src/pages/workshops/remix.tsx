import { useState } from "react";
import { Link } from "react-router";
import { CalendarClock, Layers, BookmarkPlus, Play, Scissors } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { enqueue } from "@/api/workshops";
import { useLibrary, useAction, useQueue, useWork, useOpenStudio } from "./hooks";
import { batch, makeJob, workIssue } from "./model";
import { SourceList, WorkEditor } from "./editor";
import { Tasks } from "./tasks";
import { Workspace, Alert, Load, box, caption, row } from "./shared";

export default function Remix() {
  const lib = useLibrary(),
    queue = useQueue(),
    { busy, run, error } = useAction();
  const { work, setWork, update } = useWork();
  const openStudio = useOpenStudio();
  const [selected, set] = useState("");
  const issue = workIssue(work);
  const start = () =>
    run(async () => {
      const job = makeJob(work, work.action);
      const tasks = await enqueue(batch([job], { when: "now", runs: 1, budget: 0, feishu: false }));
      queue.add(tasks);
      set(tasks[0]?.id ?? "");
      toast.success("复刻任务已提交");
    });
  return (
    <Workspace
      icon={Layers}
      title="爆款复刻工作室"
      actions={
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link to="/production" state={{ work }} />}
        >
          <CalendarClock />
          安排生产
        </Button>
      }
    >
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(22rem,1fr)]">
        <section className={box}>
          <Load state={lib.phase} retry={lib.reload} />
          <SourceList library={lib} onChange={setWork} />
          <WorkEditor work={work} update={update} />
          <div className={row}>
            <Button disabled={busy || !!issue || !lib.caps?.popost} onClick={start}>
              <Play />
              开始复刻
            </Button>
            <Button
              disabled={busy || !work.title.trim()}
              variant="outline"
              onClick={() =>
                run(async () => {
                  await lib.save("template", work);
                  toast.success("已存入个人模板");
                })
              }
            >
              <BookmarkPlus />
              存为模板
            </Button>
            {work.action === "remix" && (
              <Button variant="outline" disabled={busy} onClick={() => run(() => openStudio(work))}>
                <Scissors />
                转入剪辑
              </Button>
            )}
          </div>
          <p className={caption}>
            {lib.caps && !lib.caps.popost
              ? "Popost 未配置或当前账号未获授权"
              : issue || "使用本地引擎，不调用付费模型"}
          </p>
          <Alert>{error}</Alert>
        </section>
        <Tasks queue={queue} onlyRemix selected={selected} onSelect={set} />
      </div>
    </Workspace>
  );
}
