import { useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  FileImage,
  Film,
  FolderOpen,
  ImagePlus,
  LoaderCircle,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { AssetDto } from "@/api/asset/type";
import type { Work } from "@/api/workshops/type";
import type { Plan } from "@/pages/studio/project";
import { AssetPickerDialog } from "@/components/assets/asset-picker-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { mediaIssue } from "./model";

export const box = "rounded-2xl border border-border bg-card p-4 md:p-5 min-w-0 space-y-4";
export const field =
  "min-w-0 w-full border border-input bg-background text-sm px-3 py-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60";
export const caption = "text-muted-foreground text-xs leading-5";
export const row = "flex flex-wrap gap-2 items-center";
export const label = "block space-y-2 text-sm font-medium min-w-0";
export function Workspace({
  title,
  icon: Icon,
  children,
  actions,
}: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-400 space-y-5 px-4 pt-4 pb-20 tabular-nums md:px-7">
      <header className="flex flex-wrap items-center gap-3">
        <div className="bg-primary text-primary-foreground grid size-10 place-items-center rounded-xl">
          <Icon className="size-5" />
        </div>
        <h1 className="mr-auto text-xl font-semibold tracking-tight">{title}</h1>
        {actions}
      </header>
      {children}
    </div>
  );
}
export function Empty({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-9 text-sm text-muted-foreground">
      <Icon className="size-7 opacity-70" />
      {title}
      {children}
    </div>
  );
}
export function Alert({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="text-destructive break-all text-sm leading-6">
      {children}
    </p>
  ) : null;
}
export function Load({ state, retry }: { state: string; retry: () => void }) {
  return state === "loading" ? (
    <div className={cn(row, caption)} role="status">
      <LoaderCircle className="size-4 animate-spin" />
      读取中
    </div>
  ) : state === "failed" ? (
    <div className={row}>
      <Alert>读取失败</Alert>
      <Button size="sm" variant="outline" onClick={retry}>
        重试
      </Button>
    </div>
  ) : null;
}
export function Media({ asset, small = false }: { asset: AssetDto; small?: boolean }) {
  const cls = small
    ? "size-full rounded-lg object-cover"
    : "w-full max-h-72 rounded-xl object-contain bg-stage";
  return asset.kind === "video" ? (
    <video
      aria-label={asset.fileName ?? "视频预览"}
      src={asset.url}
      poster={asset.thumbnailUrl || undefined}
      controls={!small}
      playsInline
      muted={small}
      preload="metadata"
      className={cls}
    />
  ) : (
    <img
      src={(small && asset.thumbnailUrl) || asset.url}
      loading="lazy"
      alt={asset.fileName ?? "图片"}
      className={cls}
    />
  );
}
export function Pick({
  kind = "asset",
  limit = 1,
  exclude = [],
  onPick,
  children,
  disabled,
}: {
  kind?: "reference" | "asset" | "image";
  limit?: number;
  exclude?: string[];
  onPick: (a: AssetDto[]) => void;
  children?: ReactNode;
  disabled?: boolean;
}) {
  const [open, set] = useState(false);
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="outline"
        disabled={disabled || limit <= 0}
        onClick={() => set(true)}
      >
        {kind === "image" ? <ImagePlus /> : kind === "reference" ? <Film /> : <FolderOpen />}
        {children ?? "添加素材"}
      </Button>
      <AssetPickerDialog
        open={open}
        onOpenChange={set}
        onConfirm={onPick}
        kind={kind === "reference" ? "video" : kind === "image" ? "image" : undefined}
        limit={Math.max(limit, 1)}
        reasonOf={(a) => (exclude.includes(a.id) ? "已选择" : mediaIssue(a, kind))}
      />
    </>
  );
}
export function Move({
  index,
  count,
  swap,
  remove,
  disableDelete = false,
}: {
  index: number;
  count: number;
  swap: (a: number, b: number) => void;
  remove: () => void;
  disableDelete?: boolean;
}) {
  return (
    <div className="flex items-center">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="上移"
        disabled={!index}
        onClick={() => swap(index, index - 1)}
      >
        <ArrowUp />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="下移"
        disabled={index + 1 >= count}
        onClick={() => swap(index, index + 1)}
      >
        <ArrowDown />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="移除"
        disabled={disableDelete}
        onClick={remove}
      >
        <Trash2 />
      </Button>
    </div>
  );
}
export function move<T>(xs: T[], a: number, b: number) {
  const copy = [...xs];
  [copy[a], copy[b]] = [copy[b], copy[a]];
  return copy;
}
export type EditorProps = { work: Work; update: (patch: Partial<Work>) => void };
export function Materials({
  work,
  update,
  limit = 24,
  title = "关联素材",
}: EditorProps & { limit?: number; title?: string }) {
  const { assets, reference } = work;
  const [preview, set] = useState("");
  return (
    <section className="space-y-3">
      <div className={row}>
        <h3 className="mr-auto text-sm font-medium">
          {title}{" "}
          <span className={caption}>
            {assets.length} / {limit}
          </span>
        </h3>
        <Pick
          limit={limit - assets.length}
          exclude={[...assets.map((x) => x.id), reference?.id ?? ""]}
          onPick={(items) => update({ assets: [...assets, ...items] })}
        />
      </div>
      {!assets.length ? (
        <div className="flex items-center gap-2 rounded-xl border border-dashed p-4 text-xs text-muted-foreground">
          <FileImage className="size-4" />
          暂无{title}
        </div>
      ) : (
        <ol className="divide-y divide-border">
          {assets.map((a, i) => (
            <li key={a.id} className="py-2">
              <div className="flex items-center gap-1">
                <button
                  className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm hover:underline"
                  onClick={() => set(a.id === preview ? "" : a.id)}
                  aria-expanded={preview === a.id}
                >
                  <span className="size-10 shrink-0">
                    <Media small asset={a} />
                  </span>
                  <span className="truncate">{a.fileName || "素材 " + a.id}</span>
                </button>
                <Move
                  index={i}
                  count={assets.length}
                  swap={(a, b) => update({ assets: move(assets, a, b) })}
                  remove={() => update({ assets: assets.filter((x) => x.id !== a.id) })}
                />
              </div>
              {preview === a.id && <Media asset={a} />}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
export function Reference({ work, update }: EditorProps) {
  return (
    <section className="space-y-3">
      <div className={row}>
        <h3 className="mr-auto text-sm font-medium">参考片</h3>
        <Pick
          kind="reference"
          exclude={work.assets.map((a) => a.id)}
          onPick={([reference]) => update({ reference })}
        >
          {work.reference ? "更换" : "选择 MP4"}
        </Pick>
        {work.reference && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="移除参考片"
            onClick={() => update({ reference: undefined })}
          >
            <X />
          </Button>
        )}
      </div>
      {work.reference ? (
        <Media asset={work.reference} />
      ) : (
        <div className="bg-muted grid min-h-40 place-items-center rounded-xl">
          <Empty icon={Film} title="未选参考片" />
        </div>
      )}
    </section>
  );
}
export function PlanView({ plan }: { plan: Partial<Plan> }) {
  return (
    <div className="space-y-3">
      {[
        ["拆解", plan.analysis],
        ["脚本", plan.script],
        ["发布正文", plan.body],
      ].map(
        ([label, value]) =>
          value && (
            <section key={label}>
              <h4 className="font-semibold text-sm">{label}</h4>
              <p className="whitespace-pre-wrap break-words text-sm leading-6">{value}</p>
            </section>
          ),
      )}
      {!!plan.shots?.length && (
        <details>
          <summary className="cursor-pointer text-sm font-medium">
            分镜 · {plan.shots.length}
          </summary>
          {plan.shots.map((s, i) => (
            <div key={i} className="my-2 rounded-xl bg-muted p-3 text-sm">
              <strong>
                {i + 1}. {s.title || s.subtitle}
              </strong>
              <span className={cn(caption, "ml-2")}>{(s.out_ms - s.in_ms) / 1000} 秒</span>
              <p className="break-words">{s.voiceover || s.prompt}</p>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
