import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";

import type { AssetDto } from "@/api/asset/type";
import { getAsset } from "@/api/asset";
import { ModelMenu } from "@/components/home/composer-model";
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
import { findTask, useTasksStore } from "@/store/tasks";
import { evaluateSend } from "@/utils/conversation/submission";
import { submitRecordTasks } from "@/utils/tasks/gateway";
import { firstOutput, isActiveStatus } from "@/utils/tasks/status";
import { defaultOp, generationParams, shotRequest } from "./generate-model";
import { lengthOf, type Shot } from "./project";

type BatchGenerateProps = {
  shots: Shot[];
  ratio: "9:16" | "16:9" | "1:1";
  styleNotes: string;
  disabled: boolean;
  onBind: (shotIndex: number, asset: AssetDto) => void;
};

/** 结合当前方法论风格，为时间线上所有未绑定素材的「补镜」镜头一键批量提交站内视频生成并自动回填。 */
export function BatchGenerateShots({
  shots,
  ratio,
  styleNotes,
  disabled,
  onBind,
}: BatchGenerateProps) {
  const [modelKey, setModelKey] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pendingTasks, setPendingTasks] = useState<Record<string, number>>({});
  const boundRef = useRef(new Set<string>());
  const onBindRef = useRef(onBind);
  useEffect(() => {
    onBindRef.current = onBind;
  }, [onBind]);

  const tasksMap = useTasksStore((s) => s.tasks);
  const available = useCreditsStore((s) => s.credits?.available ?? null);
  const { models: all, status } = useRemoteModels("video");
  const models = all.filter((m) => defaultOp(m, false));
  const model = models.find((m) => m.key === modelKey) ?? models[0];

  const missingIndices = shots
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => s.kind === "generate" && !s.asset_id && s.prompt.trim().length > 0);

  const activeCount = Object.keys(pendingTasks).filter((taskID) => {
    const task = findTask(tasksMap, taskID);
    return !task || isActiveStatus(task.status);
  }).length;

  // 监听已提交的补镜任务：完成后自动拉取资产并回填到对应镜头。
  useEffect(() => {
    const entries = Object.entries(pendingTasks);
    if (!entries.length) return;
    for (const [taskID, shotIndex] of entries) {
      if (boundRef.current.has(taskID)) continue;
      const task = findTask(tasksMap, taskID);
      if (!task || isActiveStatus(task.status)) continue;
      boundRef.current.add(taskID);
      if (task.status === "succeeded") {
        const out = firstOutput(task);
        if (out?.asset_id) {
          void getAsset(out.asset_id)
            .then((asset) => {
              if (asset.kind === "video") {
                onBindRef.current(shotIndex, asset);
                toast.success(`第 ${shotIndex + 1} 镜补镜生成完成并已自动回填`);
              }
            })
            .catch(() => {});
        }
      } else {
        toast.error(`第 ${shotIndex + 1} 镜补镜失败，可在首页对话查看详情`);
      }
    }
  }, [pendingTasks, tasksMap]);

  if (!missingIndices.length && activeCount === 0) return null;

  const styleHint = styleNotes.trim().slice(0, 180);

  async function submitAll() {
    if (!model || submitting) return;
    setConfirmOpen(false);
    setSubmitting(true);
    let ok = 0;
    const nextMap: Record<string, number> = {};
    try {
      for (const { s, i } of missingIndices) {
        const prompt = styleHint
          ? `${s.prompt.trim()}。画面风格与节奏要求：${styleHint}`
          : s.prompt.trim();
        const params = {
          ...generationParams(model, ratio, lengthOf(s)),
          op: defaultOp(model, false),
        };
        const send = evaluateSend({
          model,
          text: prompt,
          params,
          refs: [],
          available,
          sending: false,
        });
        const req = shotRequest(model, send);
        if (!req) continue;
        try {
          const { record } = await submitRecordTasks("new", req);
          const task = record.tasks[0];
          if (task) {
            nextMap[String(task.id)] = i;
            ok++;
          }
        } catch {
          // 单镜失败不阻断其余镜头的提交
        }
      }
      if (ok > 0) {
        setPendingTasks((prev) => ({ ...prev, ...nextMap }));
        toast.success(`已提交 ${ok} 条补镜生成任务，完成后自动回填`);
      } else {
        toast.error("未能提交补镜任务，请检查积分或视频模型配置");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {models.length > 0 && (
        <ModelMenu
          models={models}
          status={status}
          value={model}
          onChange={setModelKey}
          side="top"
        />
      )}
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled || submitting || !model || !missingIndices.length}
        onClick={() => setConfirmOpen(true)}
      >
        <Sparkles className="size-3.5" />
        {activeCount > 0
          ? `补镜生成中 (${activeCount})`
          : `一键批量补镜 (${missingIndices.length})`}
      </Button>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>批量生成 {missingIndices.length} 个缺镜画面？</AlertDialogTitle>
            <AlertDialogDescription>
              将使用站内视频模型「{model?.label || model?.key}」为当前未绑定素材的{" "}
              {missingIndices.length}{" "}
              个补镜镜头提交生成任务，自动融合当前方法论风格，完成后自动回填到对应镜头。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void submitAll()}>确认批量生成</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
