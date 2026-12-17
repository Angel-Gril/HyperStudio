import { useLayoutEffect, useRef, useState } from "react";
import { ImagePlus, History, Sparkles, X } from "lucide-react";

import type { AssetDto } from "@/api/asset/type";
import { getAsset } from "@/api/asset";
import type { TaskView } from "@/api/generation-task/type";
import { AssetPickerDialog } from "@/components/assets/asset-picker-dialog";
import { ModelMenu } from "@/components/home/composer-model";
import { ParamsPopover } from "@/components/home/composer-params";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useRemoteModels } from "@/hooks/use-models";
import { useCreditsStore } from "@/store/credits";
import { useTask } from "@/store/tasks";
import { type ComposerRef, evaluateSend } from "@/utils/conversation/submission";
import { paramSummary, refUploadError } from "@/utils/tasks/capabilities";
import { submitRecordTasks } from "@/utils/tasks/gateway";
import { deriveTaskStatus } from "@/utils/tasks/node-view";
import { firstOutput, isActiveStatus } from "@/utils/tasks/status";
import { defaultOp, generationParams, shotRequest } from "./generate-model";

/** 单镜补生成。用已有对话和生成历史保存产物，只有点「采用」才替换分镜。 */
type ShotProps = {
  /** 当前镜头已编辑的提示词 */
  prompt: string;
  /** 目标画幅 */
  ratio: "9:16" | "16:9" | "1:1";
  /** 剪辑段目标时长，毫秒 */
  durationMs: number;
  /** 将选中的视频交给工作台 */
  onReady: (asset: AssetDto) => void;
  /** 工作台正忙时禁止修改 */
  disabled: boolean;
};

function progressText(task: TaskView) {
  const state = deriveTaskStatus(task, Date.now());
  switch (state.phase) {
    case "queued":
      return "排队中";
    case "running":
      return state.progress === null ? "生成中" : "生成中 " + state.progress + "%";
    case "failed":
      return state.message;
    case "finalizing":
      return "正在保存视频";
  }
}

/** 使用站内已配置的视频模型和积分，引用图片时自动切换生成方式。 */
export function GenerateShot({ prompt, ratio, durationMs, onReady, disabled }: ShotProps) {
  const [key, setKey] = useState("");
  const [options, setOptions] = useState<Record<string, unknown>>({});
  const [image, setImage] = useState<AssetDto>();
  const [picker, setPicker] = useState<"video" | "image">();
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [taking, setTaking] = useState(false);
  const [failure, setFailure] = useState("");
  const [taskID, setTaskID] = useState<string>();
  const lock = useRef(false);
  /** 素材详情可能在用户切镜后才返回，两次渲染之间也不能覆盖新修改的脚本。 */
  const accept = useRef<ShotProps["onReady"] | undefined>(undefined);
  useLayoutEffect(() => {
    accept.current = disabled ? undefined : onReady;
    return () => {
      accept.current = undefined;
    };
  }, [disabled, onReady]);
  const task = useTask(taskID);
  const busy = disabled || sending || taking;
  const active = task && isActiveStatus(task.status);
  const output = task?.status === "succeeded" ? firstOutput(task) : undefined;
  const { models: all, status, reload } = useRemoteModels("video");
  const models = all.filter((m) => defaultOp(m, !!image));
  const model = models.find((m) => m.key === key) ?? models[0];
  const params = model
    ? { ...generationParams(model, ratio, durationMs), op: defaultOp(model, !!image), ...options }
    : {};
  const refs: ComposerRef[] = image
    ? [
        {
          kind: "image",
          id: image.id,
          assetId: image.id,
          name: image.fileName || "参考图",
          status: "done",
        },
      ]
    : [];
  const available = useCreditsStore((state) => state.credits?.available ?? null);
  const send = evaluateSend({ model, text: prompt, params, refs, available, sending });
  const problem =
    image && model
      ? refUploadError(model.capabilities.refs.image, "image", { size: image.byteSize }, 0)
      : null;
  const hint =
    problem || send.hint || (send.count !== 1 ? "每次补一个镜头，请把生成数量设为 1。" : null);
  const request = model && !problem ? shotRequest(model, send) : null;

  async function submit() {
    if (!request || lock.current || busy || active) return;
    lock.current = true;
    setSending(true);
    setFailure("");
    setConfirm(false);
    try {
      const { record } = await submitRecordTasks("new", request);
      const accepted = record.tasks[0];
      if (accepted) setTaskID(String(accepted.id));
      else setFailure(record.submitErrors[0]?.message || "任务提交失败");
    } catch {
      setFailure("请先在首页对话检查任务是否已创建，避免重复扣费。");
    } finally {
      setSending(false);
      lock.current = false;
    }
  }

  async function take() {
    if (!output?.asset_id || busy) return;
    setTaking(true);
    setFailure("");
    try {
      const asset = await getAsset(output.asset_id);
      if (asset.kind === "video" && (asset.durationMs ?? 0) >= 500) accept.current?.(asset);
      else setFailure("请从生成历史中选用至少 0.5 秒的视频。");
    } catch {
      setFailure("无法读取生成视频，请稍后重试或从生成历史中选用。");
    } finally {
      setTaking(false);
    }
  }

  function changeImage(asset?: AssetDto) {
    setImage(asset);
    setOptions({});
  }

  return (
    <section aria-label="单镜补生成" className="grid min-w-0 gap-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="font-medium">补生成镜头</span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={busy}
          onClick={() => setPicker("video")}
        >
          <History />
          生成历史
        </Button>
      </div>
      <fieldset disabled={busy || active} className="flex min-w-0 flex-wrap items-center gap-1">
        <ModelMenu
          models={models}
          status={status}
          value={model}
          onChange={(value) => {
            setKey(value);
            setOptions({});
          }}
          side="top"
        />
        {status === "error" && (
          <Button type="button" size="xs" variant="ghost" onClick={() => void reload()}>
            重新加载
          </Button>
        )}
        {model && (
          <ParamsPopover
            model={model}
            params={params}
            refs={refs}
            onChange={(name, value) => setOptions((prev) => ({ ...prev, [name]: value }))}
            side="top"
          />
        )}
        {image ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            onClick={() => changeImage()}
            aria-label="移除参考图"
          >
            <img
              src={image.thumbnailUrl || image.url}
              className="size-5 rounded object-cover"
              alt="参考图"
            />
            移除参考图
            <X />
          </Button>
        ) : (
          all.some((m) => defaultOp(m, true)) && (
            <Button type="button" variant="outline" size="xs" onClick={() => setPicker("image")}>
              <ImagePlus />
              参考图
            </Button>
          )
        )}
      </fieldset>
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      {failure && (
        <p className="text-destructive text-xs" role="alert">
          {failure}
        </p>
      )}
      {task && (
        <div className="grid gap-2" role="status">
          {output?.url && (
            <video
              className="max-h-48 w-full rounded-md bg-black"
              controls
              playsInline
              preload="metadata"
              src={output.url}
            />
          )}
          {output?.asset_id ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void take()}
            >
              采用这个镜头
            </Button>
          ) : (
            <p className="text-muted-foreground text-xs">
              {task.status === "succeeded" ? "视频已完成，请从生成历史选用。" : progressText(task)}
            </p>
          )}
        </div>
      )}
      <Button
        type="button"
        size="sm"
        disabled={!request || busy || active}
        onClick={() => setConfirm(true)}
      >
        <Sparkles />
        {sending
          ? "正在提交"
          : active
            ? "正在补镜"
            : !request
              ? "生成视频"
              : "生成视频 · " + send.creditsTotal + " 积分"}
      </Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>确认生成一个镜头？</AlertDialogTitle>
            <AlertDialogDescription>
              {model?.label} · {paramSummary(model?.capabilities, params)}。预计冻结{" "}
              {send.creditsTotal} 积分，以站内实际计费为准。生成完成后可从生成历史选用。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction disabled={!request || busy || active} onClick={() => void submit()}>
              确认生成
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AssetPickerDialog
        open={!!picker}
        onOpenChange={(open) => {
          if (!open) setPicker(undefined);
        }}
        kind={picker}
        limit={1}
        title={picker === "image" ? "选择参考图" : "选用视频"}
        confirmLabel="选用"
        reasonOf={(asset) =>
          asset.kind === "video" && (asset.durationMs ?? 0) < 500 ? "视频至少需要 0.5 秒" : null
        }
        onConfirm={(items) => {
          if (busy || !items[0]) return;
          if (items[0].kind === "image") changeImage(items[0]);
          else if (items[0].kind === "video") onReady(items[0]);
        }}
      />
    </section>
  );
}
