import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ScanFace, X } from "lucide-react";
import { motion } from "motion/react";

import type { FilingBatch } from "@/api/virtual-human/filing-batch";
import { ChromeButton, ChromeTooltip } from "@/components/canvas/chrome/chrome";
import { AssetCover } from "@/components/assets/asset-card";
import { GLASS_POPUP } from "@/components/admin-ui/glass";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { filingChannelLabel } from "@/components/virtual-human/filing-channel-picker";
import { FilingRecordsBody } from "@/components/virtual-human/filing-records";
import { FilingStatus } from "@/components/virtual-human/filing-status";
import { HumanDetailDialog } from "@/components/virtual-human/human-detail-dialog";
import { useRemoteModels } from "@/hooks/use-models";
import { useVirtualHumans } from "@/hooks/use-virtual-humans";
import { SPRING } from "@/lib/motion";
import { cn } from "@/lib/utils";
import type { FlowNode } from "@/types";
import { filingUnconfigured } from "@/utils/virtual-human/virtual-human";
import {
  canvasFilingRows,
  canvasImageFilingSummaries,
  filingVideoModels,
  type CanvasFilingRow,
  type FilingVideoModels,
  type ImageFilingSummary,
} from "@/utils/virtual-human/canvas-filing";

import { CanvasFilingDialog, type CanvasFilingRequest } from "./canvas-filing-dialog";

type FilingView = "images" | "batches";
type FilingFilter = "all" | "inProgress" | "attention" | "active";

type CanvasFilingActions = {
  start: (request: CanvasFilingRequest) => void;
  show: (assetId?: string, filter?: FilingFilter) => void;
  imageSummaries: ReadonlyMap<string, ImageFilingSummary> | "unavailable" | null;
  /** 哪些视频模型走备案引用；清单还没加载好时为 null，图片节点据此判断「未备案」是否相关 */
  videoModels: FilingVideoModels | null;
};

const CanvasFilingContext = createContext<CanvasFilingActions | null>(null);

export function useCanvasFiling() {
  return useContext(CanvasFilingContext);
}

export function CanvasFilingEntry() {
  const filing = useCanvasFiling();
  if (!filing) return null;
  return (
    <ChromeTooltip label="人像备案" side="right">
      <ChromeButton
        size="lg"
        aria-label="人像备案"
        aria-haspopup="dialog"
        onClick={() => filing.show()}
      >
        <ScanFace />
      </ChromeButton>
    </ChromeTooltip>
  );
}

export function CanvasFilingProvider({
  children,
  nodes,
  locate,
}: {
  children: ReactNode;
  nodes: FlowNode[];
  locate: (nodeId: string) => boolean;
}) {
  const [request, setRequest] = useState<CanvasFilingRequest | null>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<FilingView>("images");
  const [filter, setFilter] = useState<FilingFilter>("all");
  const [focus, setFocus] = useState<string>();
  const [recentBatch, setRecentBatch] = useState<FilingBatch>();
  const [batchSeed, setBatchSeed] = useState<FilingBatch>();
  const [batchAsset, setBatchAsset] = useState<string>();
  const [detail, setDetail] = useState<{ id: string; replaceImageId?: string } | null>(null);
  const humans = useVirtualHumans();
  const drawerNodes = open ? nodes : null;
  const rows = useMemo(
    () => canvasFilingRows(drawerNodes ?? [], humans.humans ?? []),
    [drawerNodes, humans.humans],
  );
  const imageSummaries = useMemo<CanvasFilingActions["imageSummaries"]>(() => {
    if (humans.humans) return canvasImageFilingSummaries(humans.humans);
    return humans.error ? "unavailable" : null;
  }, [humans.humans, humans.error]);
  const remoteVideo = useRemoteModels("video");
  const videoModels = useMemo(
    () => (remoteVideo.status === "ready" ? filingVideoModels(remoteVideo.models) : null),
    [remoteVideo.status, remoteVideo.models],
  );
  const assetIds = useMemo(() => new Set(rows.map((row) => row.asset.id)), [rows]);
  const closeRequest = useCallback(() => setRequest(null), []);
  const { reload } = humans;
  const show = useCallback(
    (assetId?: string, nextFilter?: FilingFilter) => {
      setFocus(assetId);
      if (assetId || focus || batchAsset || nextFilter) {
        setView("images");
        setFilter(nextFilter ?? "all");
        setBatchAsset(undefined);
      }
      setOpen(true);
      reload();
    },
    [batchAsset, focus, reload],
  );
  /** 读到了真人库、但管理员还没配可用渠道：不出徽标、入口和按钮，免得点了只弹「没有可用渠道」 */
  const unconfigured = filingUnconfigured(humans);
  const context = useMemo<CanvasFilingActions | null>(
    () => (unconfigured ? null : { start: setRequest, show, imageSummaries, videoModels }),
    [unconfigured, show, imageSummaries, videoModels],
  );
  const showBatch = (batch?: FilingBatch, assetId?: string) => {
    setBatchSeed(batch);
    setBatchAsset(assetId);
    setView("batches");
    setOpen(true);
  };
  /** 关掉选图弹窗，转到抽屉里看这个批次 */
  const openProgress = (batch: FilingBatch) => {
    closeRequest();
    reload();
    setFocus(undefined);
    setRecentBatch(batch);
    showBatch(batch);
  };
  /** 有图片真正入队：通知发起方，再看进度 */
  const accept = (batch: FilingBatch) => {
    request?.onAccepted?.(batch);
    if (request?.keepResultOpen) {
      setRecentBatch(batch);
      reload();
    } else {
      openProgress(batch);
    }
  };
  const openHuman = (id: string, replaceImageId?: string) => setDetail({ id, replaceImageId });
  const historyAsset = batchAsset ?? focus;
  const scopedRows = focus ? rows.filter((row) => row.asset.id === focus) : rows;
  const visibleRows = filter === "all" ? scopedRows : scopedRows.filter(filingFilters[filter]);

  return (
    <CanvasFilingContext.Provider value={context}>
      {children}
      <Sheet
        open={open && !request}
        modal={false}
        disablePointerDismissal
        onOpenChange={(next) => !next && setOpen(false)}
      >
        <SheetContent
          side="left"
          showOverlay={false}
          className={cn(
            GLASS_POPUP,
            "border-chrome-border w-[min(26rem,calc(100vw-1rem))] gap-0 sm:max-w-[26rem]",
          )}
        >
          {view === "batches" ? (
            <SheetHeader className="flex-row items-center gap-1 pr-12 pl-2">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="返回图片列表"
                onClick={() => setView("images")}
              >
                <ChevronLeft />
              </Button>
              <SheetTitle className="flex-1">批次记录</SheetTitle>
            </SheetHeader>
          ) : (
            <SheetHeader className="pr-12">
              <SheetTitle>人像备案</SheetTitle>
            </SheetHeader>
          )}
          <SheetDescription className="sr-only">当前画布的人像备案状态</SheetDescription>
          {view === "batches" ? (
            <FilingRecordsBody
              key={batchSeed?.id ?? batchAsset ?? "history"}
              open={open}
              seed={batchSeed}
              onHuman={openHuman}
              assetIds={historyAsset ? new Set([historyAsset]) : assetIds}
              embedded
            />
          ) : (
            <>
              <FilingFilterBar
                value={filter}
                counts={{
                  all: scopedRows.length,
                  attention: filingCount(scopedRows, "attention"),
                  inProgress: filingCount(scopedRows, "inProgress"),
                  active: filingCount(scopedRows, "active"),
                }}
                onChange={setFilter}
              />
              {(focus || recentBatch) && (
                <div data-slot="filing-scope" className="flex flex-wrap gap-2 px-4 pb-3">
                  {focus && (
                    <span className="bg-chrome-hover ring-chrome-border inline-flex h-7 max-w-full items-center gap-1 rounded-full pr-1 pl-3 text-xs ring-1">
                      <span className="truncate">
                        仅看：{scopedRows[0]?.human.name ?? "所选图片"}
                      </span>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="size-5 rounded-full"
                        aria-label="查看整个画布"
                        onClick={() => setFocus(undefined)}
                      >
                        <X />
                      </Button>
                    </span>
                  )}
                  {recentBatch && (
                    <Button
                      size="xs"
                      variant="ghost"
                      className="bg-chrome-hover ring-chrome-border h-7 rounded-full px-3 ring-1"
                      onClick={() => showBatch(recentBatch)}
                    >
                      本次提交
                      <ChevronRight />
                    </Button>
                  )}
                </div>
              )}
              <div className="border-chrome-border min-h-0 flex-1 overflow-auto border-t px-4">
                {humans.loading && (
                  <p role="status" className="text-muted-foreground py-4 text-sm">
                    正在读取备案状态…
                  </p>
                )}
                {humans.error && (
                  <Button className="my-4" size="sm" variant="outline" onClick={reload}>
                    加载失败，重试
                  </Button>
                )}
                {humans.humans && (
                  <CanvasFilingList
                    rows={visibleRows}
                    filter={filter}
                    onHuman={openHuman}
                    onHandle={(assetId) =>
                      showBatch(
                        recentBatch?.items.some((item) => item.asset_id === assetId)
                          ? recentBatch
                          : undefined,
                        assetId,
                      )
                    }
                    onLocate={locate}
                  />
                )}
              </div>
              <div data-slot="filing-footer" className="border-chrome-border border-t">
                <button
                  type="button"
                  onClick={() => showBatch()}
                  className="hover:bg-chrome-hover focus-visible:ring-ring flex h-12 w-full items-center justify-between px-4 text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
                >
                  批次记录
                  <ChevronRight className="text-muted-foreground size-4" />
                </button>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
      <CanvasFilingDialog
        request={request}
        humans={humans}
        onClose={closeRequest}
        onAccepted={accept}
        onDone={openProgress}
      />
      <HumanDetailDialog
        human={humans.humans?.find((human) => human.id === detail?.id) ?? null}
        humans={humans.humans ?? []}
        filingReady={humans.filingReady}
        channels={humans.filingChannels}
        replaceImageId={detail?.replaceImageId}
        onClose={() => setDetail(null)}
        onChange={humans.upsert}
        onRemoved={(id) => {
          humans.drop(id);
          setDetail(null);
        }}
      />
    </CanvasFilingContext.Provider>
  );
}

/** 状态筛选：一个分段，四项带数量；需处理有数量时用警示色 */
function FilingFilterBar({
  value,
  counts,
  onChange,
}: {
  value: FilingFilter;
  counts: Record<FilingFilter, number>;
  onChange: (value: FilingFilter) => void;
}) {
  return (
    <div
      role="group"
      aria-label="备案状态"
      className="bg-chrome-hover ring-chrome-border mx-4 mb-3 grid grid-cols-4 rounded-full p-0.5 ring-1"
    >
      {FILTER_ITEMS.map(([key, label]) => {
        const active = key === value;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(key)}
            className={cn(
              "focus-visible:ring-ring relative flex h-7 items-center justify-center gap-1 rounded-full text-xs whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:outline-none",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {active && (
              <motion.span
                layoutId="canvas-filing-filter"
                transition={SPRING}
                className="bg-chrome-hover ring-chrome-border absolute inset-0 rounded-full ring-1"
              />
            )}
            <span className="relative">{label}</span>
            <span
              className={cn(
                "relative tabular-nums",
                key === "attention" && counts[key] > 0 && "text-destructive",
              )}
            >
              {counts[key]}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const FILTER_ITEMS = [
  ["all", "全部"],
  ["attention", "需处理"],
  ["inProgress", "进行中"],
  ["active", "已备案"],
] as const;

function CanvasFilingList({
  rows,
  filter,
  onHuman,
  onHandle,
  onLocate,
}: {
  rows: CanvasFilingRow[];
  filter: FilingFilter;
  onHuman: (id: string) => void;
  onHandle: (assetId: string) => void;
  onLocate: (id: string) => void;
}) {
  if (!rows.length)
    return (
      <div className="text-muted-foreground flex flex-col items-center gap-2 py-16 text-sm">
        <ScanFace className="size-7 opacity-70" />
        <p>
          {filter === "active"
            ? "当前没有已备案图片"
            : filter === "attention"
              ? "当前没有需要处理的图片"
              : filter === "inProgress"
                ? "当前没有进行中的备案"
                : "暂无备案记录"}
        </p>
      </div>
    );
  return (
    <ul className="divide-chrome-border divide-y">
      {rows.map(({ asset, nodeId, human, filings }) => (
        <li
          key={asset.id}
          data-slot="filing-row"
          className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 py-3.5"
        >
          <button
            type="button"
            aria-label={`定位 ${human.name} 的图片`}
            onClick={() => onLocate(nodeId)}
            className="bg-muted focus-visible:ring-ring relative size-14 shrink-0 overflow-hidden rounded-xl focus-visible:ring-2"
          >
            <AssetCover asset={asset} />
          </button>
          <div data-slot="filing-row-info" className="min-w-0">
            <p className="truncate text-sm leading-5 font-medium" title={human.name}>
              {human.name}
            </p>
            {filter === "active" ? (
              <p className="text-muted-foreground truncate text-xs" title={activeChannels(filings)}>
                {activeChannels(filings)}
              </p>
            ) : (
              filings.map((filing) => (
                <div key={filing.channel} className="mt-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-muted-foreground truncate text-xs"
                      title={filingChannelLabel(filing.site, filing.channel)}
                    >
                      {filingChannelLabel(filing.site, filing.channel)}
                    </span>
                    <FilingStatus status={filing.status} phase={filing.phase} />
                  </div>
                  {filing.status === "failed" && (
                    <p className="text-muted-foreground mt-0.5 line-clamp-2 text-xs break-words">
                      {filing.diagnostic?.message || filing.error || "打开详情查看可用操作"}
                    </p>
                  )}
                </div>
              ))
            )}
            <div className="mt-2.5 flex gap-2">
              {filter !== "active" && filings.some(isFilingAttention) && (
                <Button size="xs" variant="secondary" onClick={() => onHandle(asset.id)}>
                  处理
                </Button>
              )}
              <Button size="xs" variant="ghost" onClick={() => onHuman(human.id)}>
                详情
              </Button>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function activeChannels(filings: CanvasFilingRow["filings"]) {
  return filings
    .filter(({ status }) => status === "active")
    .map(({ site, channel }) => filingChannelLabel(site, channel))
    .join(" · ");
}

function isFilingAttention(filing: CanvasFilingRow["filings"][number]) {
  return filing.status === "failed" || filing.phase === "paused" || filing.canRefresh;
}

const filingFilters = {
  active: ({ filings }: CanvasFilingRow) => filings.some(({ status }) => status === "active"),
  attention: ({ filings }: CanvasFilingRow) => filings.some(isFilingAttention),
  inProgress: ({ filings }: CanvasFilingRow) =>
    filings.some((filing) => filing.status !== "active" && !isFilingAttention(filing)),
};

function filingCount(rows: CanvasFilingRow[], filter: Exclude<FilingFilter, "all">) {
  return new Set(rows.filter(filingFilters[filter]).map(({ asset }) => asset.id)).size;
}
