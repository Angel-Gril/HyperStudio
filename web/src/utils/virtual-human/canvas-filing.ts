import type { IncomingLink } from "@/utils/tasks/capabilities";
import type { VirtualHumanDto } from "@/api/virtual-human/type";
import type { FlowNode } from "@/types";

export type ImageFilingSummary = "pending" | "attention" | "active";

export const IMAGE_FILING_SUMMARY_LABELS = {
  active: "已备案",
  attention: "需处理",
  pending: "备案中",
} satisfies Record<ImageFilingSummary, string>;

const FILING_SUMMARY_PRIORITY = { pending: 0, attention: 1, active: 2 } as const;

export function canvasImageFilingSummaries(humans: VirtualHumanDto[]) {
  const summaries = new Map<string, ImageFilingSummary>();
  for (const human of humans) {
    for (const image of human.images) {
      if (!image.asset) continue;
      const assetId = image.asset.id;
      for (const filing of image.filings?.length ? image.filings : [image]) {
        const status =
          filing.status === "active"
            ? "active"
            : filing.status === "failed" || filing.phase === "paused" || filing.canRefresh
              ? "attention"
              : "pending";
        const previous = summaries.get(assetId);
        if (!previous || FILING_SUMMARY_PRIORITY[status] > FILING_SUMMARY_PRIORITY[previous]) {
          summaries.set(assetId, status);
        }
      }
    }
  }
  return summaries;
}

/** 视频模型里哪些会走备案引用，以及节点没选模型时实际用的默认模型。 */
export type FilingVideoModels = { supported: ReadonlySet<string>; fallback?: string };

/**
 * 从视频模型清单整理出备案相关的判断依据。
 * @param models 视频模型清单（顺序即节点的默认模型顺序）
 */
export function filingVideoModels(
  models: readonly { key: string; supports_filing?: boolean }[],
): FilingVideoModels {
  return {
    supported: new Set(models.filter((model) => model.supports_filing).map((model) => model.key)),
    fallback: models[0]?.key,
  };
}

/**
 * 视频节点实际使用的模型是否走备案引用：没选模型时按清单第一个算，和节点自己取默认模型的规则一致；
 * 已下线的模型不在清单里，按不支持处理。
 */
export function nodeUsesFilingModel(model: string | undefined, spec: FilingVideoModels) {
  const key = model ?? spec.fallback;
  return key !== undefined && spec.supported.has(key);
}

export function canvasFilingRows(nodes: FlowNode[], humans: VirtualHumanDto[]) {
  const locations = new Map<string, string>();
  for (const node of nodes) {
    if (node.type !== "canvas") continue;
    const { data } = node;
    const imageIds = [
      data.kind === "image" || data.kind === "character" ? data.assetId : undefined,
      ...(data.outputs ?? [])
        .filter((output) => output.mediaType === "image")
        .map((output) => output.assetId),
      ...(data.character?.extras ?? []).map((image) => image.assetId),
      ...(Array.isArray(data.params?.images) ? data.params.images.map(String) : []),
    ];
    for (const id of imageIds) if (id && !locations.has(id)) locations.set(id, node.id);
  }
  return humans.flatMap((human) =>
    human.images.flatMap((image) => {
      const nodeId = image.asset && locations.get(image.asset.id);
      return nodeId && image.asset
        ? [{ asset: image.asset, nodeId, human, filings: image.filings ?? [] }]
        : [];
    }),
  );
}

export type CanvasFilingRow = ReturnType<typeof canvasFilingRows>[number];

/** 用稳定的上游节点标识跟随图片版本，直接引用按素材标识。 */
export function canvasFilingImages(input: Record<string, unknown>, bindings: IncomingLink[]) {
  if (!Array.isArray(input.images)) return [];
  return input.images.map((asset) => {
    const id = String(asset);
    const sources = bindings.filter((item) => item.assetId === id);
    const binding = sources[0];
    const extra = binding?.fromCharacter?.part === "extra";
    const assetKey = `asset:${id}`;
    return {
      id,
      key: !extra && binding ? `source:${binding.sourceId}` : assetKey,
      keys: [
        ...new Set(
          sources
            .filter((source) => source.fromCharacter?.part !== "extra")
            .map((source) => `source:${source.sourceId}`),
        ),
        assetKey,
      ],
      label: extra
        ? `${binding.sourceLabel} · 补充图 ${binding.fromCharacter!.index + 1}`
        : binding?.sourceLabel,
    };
  });
}

export type CanvasFilingImage = ReturnType<typeof canvasFilingImages>[number];

export function isCanvasFilingRequired(image: CanvasFilingImage, refs: readonly string[] = []) {
  return image.keys.some((key) => refs.includes(key));
}
