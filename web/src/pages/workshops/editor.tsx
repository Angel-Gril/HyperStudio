import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import type { Work, Page, Action } from "@/api/workshops/type";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/home/segmented";
import { cn } from "@/lib/utils";
import { blankPage, labels, ratios, workFromEntry } from "./model";
import type { LibraryState } from "./hooks";
import {
  Materials,
  Reference,
  Pick,
  Move,
  move,
  field,
  caption,
  row,
  label,
  type EditorProps,
} from "./shared";

function PagePreview({ work: w, index }: { work: Work; index: number }) {
  const page = w.pages[index],
    wide = w.ratio === "16:9",
    count = w.pages.length;
  const digits = (n: number) => String(n).padStart(2, "0");
  return (
    <div className="mx-auto w-full max-w-80 [container-type:inline-size]">
      <div
        aria-label="图文草图"
        className="bg-stage text-on-stage relative overflow-hidden rounded-xl"
        style={{
          aspectRatio: w.ratio.replace(":", "/"),
          backgroundImage: "linear-gradient(130deg," + w.accent + "26, transparent 55%)",
        }}
      >
        <div
          className={cn(
            "absolute top-[5%] flex justify-between text-[2.75cqw] font-semibold",
            wide ? "inset-x-[5%] text-[1.6cqw]" : "inset-x-[7%]",
          )}
        >
          <span className="max-w-[70%] truncate">{w.title || "未命名图文"}</span>
          <span>
            {digits(index + 1)} / {digits(count)}
          </span>
        </div>
        {page.asset && (
          <img
            alt="本页配图"
            className={cn(
              "absolute rounded-lg object-cover",
              wide
                ? "left-[54%] top-[15%] w-[41%] h-[76%]"
                : "inset-x-[7%] w-[86%] top-[12%] h-[37%]",
            )}
            src={page.asset.url}
          />
        )}
        <div
          className={cn(
            "absolute bottom-[9%] flex flex-col justify-center overflow-hidden whitespace-pre-wrap [overflow-wrap:anywhere]",
            page.asset
              ? wide
                ? "left-[5%] right-[50%] top-[15%]"
                : "inset-x-[7%] top-[53%]"
              : "inset-x-[7%] top-[14%]",
          )}
        >
          <strong
            className={cn(
              "text-balance leading-tight",
              wide ? "text-[4.5cqw]" : page.asset ? "text-[7cqw]" : "text-[9cqw]",
            )}
          >
            {page.title || "本页标题"}
          </strong>
          {page.body && (
            <p className={cn("mt-[3%] opacity-90", wide ? "text-[2.2cqw]" : "text-[4cqw]")}>
              {page.body}
            </p>
          )}
        </div>
        <div className="absolute inset-x-[7%] bottom-[5%] h-0.5 bg-on-stage/20">
          <div
            className="h-full"
            style={{ background: w.accent, width: ((index + 1) * 100) / count + "%" }}
          />
        </div>
      </div>
    </div>
  );
}
function Pages({ work, update }: EditorProps) {
  const [active, set] = useState(0);
  const { pages } = work;
  const index = Math.min(active, pages.length - 1);
  const page = pages[index];
  const change = (patch: Partial<Page>) =>
    update({ pages: pages.map((p, i) => (i === index ? { ...p, ...patch } : p)) });
  return (
    <>
      <div className={row}>
        <label className={cn(label, "flex-1")}>
          画幅
          <select
            className={field}
            value={work.ratio}
            onChange={(e) => update({ ratio: e.target.value as Work["ratio"] })}
          >
            {ratios.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className={label}>
          强调色
          <input
            aria-label="强调色"
            className="block h-9 w-16 cursor-pointer"
            type="color"
            value={work.accent}
            onChange={(e) => update({ accent: e.target.value })}
          />
        </label>
      </div>
      <div className={row}>
        {pages.map((_, i) => (
          <Button
            size="icon-sm"
            key={i}
            aria-label={"第 " + (i + 1) + " 页"}
            onClick={() => set(i)}
            variant={i === index ? "default" : "secondary"}
          >
            {i + 1}
          </Button>
        ))}
        <Button
          size="sm"
          disabled={pages.length >= 9}
          variant="outline"
          onClick={() => {
            update({ pages: [...pages, blankPage()] });
            set(pages.length);
          }}
        >
          <Plus />
          加页
        </Button>
      </div>
      <div className="@container">
        <div className="grid items-center gap-4 @xl:grid-cols-2">
          <PagePreview work={work} index={index} />
          <div className="space-y-3">
            <div className={row}>
              <span className="mr-auto text-sm">第 {index + 1} 页</span>
              <Move
                index={index}
                count={pages.length}
                swap={(a, b) => {
                  update({ pages: move(pages, a, b) });
                  set(b);
                }}
                remove={() => {
                  update({ pages: pages.filter((_, i) => i !== index) });
                  set(Math.max(0, index - 1));
                }}
                disableDelete={pages.length === 1}
              />
            </div>
            <input
              aria-label="本页标题"
              className={field}
              value={page.title}
              maxLength={120}
              placeholder="本页标题"
              onChange={(e) => change({ title: e.target.value })}
            />
            <textarea
              aria-label="本页正文"
              rows={5}
              maxLength={1000}
              className={field}
              value={page.body}
              placeholder="本页正文"
              onChange={(e) => change({ body: e.target.value })}
            />
            <div className={row}>
              <Pick kind="image" onPick={([asset]) => change({ asset })}>
                {page.asset ? "更换图片" : "添加配图"}
              </Pick>
              {page.asset && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="移除配图"
                  onClick={() => change({ asset: undefined })}
                >
                  <X />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
      <p className={caption}>预览为排版草图，导出时将按文字长度自动适配字号。</p>
    </>
  );
}
export function WorkEditor({
  work,
  update,
  production = false,
}: { production?: boolean } & EditorProps) {
  const actions: Action[] = production
    ? ["remix", "carousel", "plan", "produce"]
    : ["remix", "carousel"];
  const onChange = (action: Action) =>
    update({
      action,
      ...(action === "carousel" && !work.pages[0]?.title && work.pages.length === 1 && work.title
        ? { pages: workFromEntry(work).pages }
        : {}),
    });
  return (
    <>
      {production ? (
        <select
          aria-label="生产方式"
          className={field}
          value={work.action}
          onChange={(e) => onChange(e.target.value as Action)}
        >
          {actions.map((a) => (
            <option key={a} value={a}>
              {labels[a]}
            </option>
          ))}
        </select>
      ) : (
        <Segmented
          variant="chrome"
          label="复刻类型"
          value={work.action}
          onChange={onChange}
          options={actions.map((value) => ({ value, label: labels[value] }))}
        />
      )}
      <input
        aria-label="项目名称"
        className={field}
        value={work.title}
        placeholder="项目名称"
        maxLength={120}
        onChange={(e) => update({ title: e.target.value })}
      />
      {work.action === "carousel" ? (
        <Pages work={work} update={update} />
      ) : work.action === "remix" ? (
        <>
          <Reference work={work} update={update} />
          <Materials work={work} update={update} limit={12} title="替换素材" />
          <p className={caption}>
            参考 MP4 最长 300 秒，单个文件最多 100 MiB。参考片、替换素材和表单合计最多 180
            MiB。输出静音视频，短素材可能循环补齐。
          </p>
        </>
      ) : (
        <>
          <textarea
            aria-label="主题与制作要求"
            value={work.body}
            onChange={(e) => update({ body: e.target.value })}
            className={field}
            maxLength={40000}
            rows={4}
            placeholder="主题与制作要求"
          />
          <div className="grid grid-cols-2 gap-3">
            <label className={label}>
              画幅
              <select
                className={field}
                value={work.ratio === "3:4" ? "9:16" : work.ratio}
                onChange={(e) => update({ ratio: e.target.value as Work["ratio"] })}
              >
                {ratios.slice(0, 3).map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className={label}>
              时长（秒）
              <input
                type="number"
                className={field}
                value={work.seconds || ""}
                min={1}
                max={180}
                onChange={(e) => update({ seconds: Number(e.target.value) })}
              />
            </label>
          </div>
          {work.action === "produce" && (
            <select
              className={field}
              aria-label="合成配音"
              value={work.voice}
              onChange={(e) => update({ voice: e.target.value })}
            >
              <option value="">不合成配音</option>
              {["alloy", "echo", "nova"].map((v) => (
                <option key={v} value={v}>
                  AI 配音 · {v}
                </option>
              ))}
            </select>
          )}
          <details open={!!work.reference}>
            <summary className="cursor-pointer text-sm">参考视频（选填）</summary>
            <Reference work={work} update={update} />
          </details>
          <Materials work={work} update={update} />
        </>
      )}
    </>
  );
}
export function SourceList({
  library,
  onChange,
  production = false,
}: {
  library: LibraryState;
  onChange: (work: Work) => void;
  production?: boolean;
}) {
  const [id, setId] = useState("");
  const selected = library.entries.find((e) => e.id === id);
  return (
    <div className={row}>
      <select
        className={cn(field, "flex-1")}
        aria-label="导入灵感或模板"
        value={id}
        onChange={(e) => {
          const entry = library.entries.find((t) => t.id === e.target.value);
          if (!entry) return;
          setId(entry.id);
          const w = entry.kind === "template" ? entry.data : workFromEntry(entry.data);
          onChange(
            production || w.action === "remix" || w.action === "carousel" ? w : workFromEntry(w),
          );
        }}
      >
        <option value="" disabled>
          导入灵感或模板
        </option>
        {library.entries
          .filter((e) => e.kind !== "playbook")
          .map((e) => (
            <option key={e.id} value={e.id}>
              {e.kind === "template" ? "模板" : "灵感"} · {e.title}
            </option>
          ))}
      </select>
      {selected?.kind === "template" && (
        <Button
          variant="outline"
          size="icon"
          aria-label="删除所选模板"
          onClick={async () => {
            if (await library.remove(selected)) setId("");
          }}
        >
          <Trash2 />
        </Button>
      )}
    </div>
  );
}