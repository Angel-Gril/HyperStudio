import { useCallback, useSyncExternalStore } from "react";

import type { PlayerHandle } from "../types";

// 片段边界取整到毫秒，容许最多半毫秒的取整误差，避免从浮点秒提取小数部分。
const frameIndex = (ms: number) => Math.floor(((Math.max(0, ms) + 0.5) * 30) / 1000);

function frameTimecode(frame: number) {
  const s = Math.floor(frame / 30);
  const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${pad(s / 60)}:${pad(s % 60)}.${pad(frame % 30)}`;
}

/** 毫秒写成 00:00.00（最后两位是帧，按 30fps） */
export const timecode = (ms: number): string => frameTimecode(frameIndex(ms));

/** 当前时间码：订阅播放器时钟，只有显示的帧变了才重渲染 */
export function Timecode({ player }: { player: PlayerHandle }) {
  const subscribe = useCallback(
    (onChange: () => void) => player.subscribe(() => onChange()),
    [player],
  );
  const frame = useSyncExternalStore(
    subscribe,
    () => frameIndex(player.time()),
    () => 0,
  );
  return <span className="font-mono text-[12.5px] tabular-nums">{frameTimecode(frame)}</span>;
}
