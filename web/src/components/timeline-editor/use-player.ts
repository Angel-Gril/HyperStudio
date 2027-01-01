import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { clipEnd, clipLength, gainAt, timelineEnd } from "./model";
import { applyGain, resumeAudio } from "./audio-gain";
import {
  activeKey,
  canPlayThrough,
  kindOf,
  mainIndexAt,
  mainItems,
  nextBufferedVideo,
  playbackOf,
  soundOf,
  windowMedia,
  type MainItem,
  type MountedMedia,
} from "./player-plan";
import type { ClipMedia, EditorClip, EditorTimeline, PlayerHandle } from "./types";

/** 双缓冲的两个 video */
export type Slot = 0 | 1;

/** 到段尾前多少毫秒就切下一段，抵消一帧的延迟 */
const EDGE_MS = 15;
/** 叠加画面和音频在进入前后多少毫秒就挂载元素、预先定位 */
const WINDOW_MS = 1500;
/** 附属媒体和时钟的偏差超过多少毫秒才重新定位 */
const DRIFT_MS = 250;

/** 播放器给预览用的状态与元素回调 */
export interface PlayerApi {
  /** 给时间线和预览用的句柄 */
  handle: PlayerHandle;
  /** 是否在播放（驱动播放按钮） */
  playing: boolean;
  /** 主轨当前画面是第几段；没有主轨画面为 -1 */
  mainIndex: number;
  /** 正在显示画面的主轨 video 槽位 */
  activeSlot: Slot;
  /** 主轨的播放项 */
  items: readonly MainItem[];
  /** 窗口内要挂载元素的叠加画面和音频，预览负责渲染 */
  mounted: readonly MountedMedia[];
  /** 画面上的内容变化（换段、字幕出现消失）时变化的版本号，预览据此重绘 */
  version: number;
  /** 最近一次画面内容变化发生在哪个时刻（毫秒），预览用它决定此刻显示哪些字幕 */
  at: number;
  /** 主轨两个 video 的 ref 回调 */
  bindVideo: (slot: Slot) => (el: HTMLVideoElement | null) => void;
  /** 主轨图片的 ref 回调（淡变要直接改它的不透明度） */
  bindImage: (el: HTMLImageElement | null) => void;
  /** 叠加画面和音频元素挂上 / 卸下时向播放器登记（el 为 null 表示卸下） */
  register: (id: string, el: HTMLMediaElement | HTMLImageElement | null) => void;
}

/** 元素是不是 img */
const isImage = (el: Element): el is HTMLImageElement => el.tagName === "IMG";

/** 当前帧和下一帧可用时才跟播。素材自然播完后，让时间线走完剩余的片尾。 */
const waitingForPicture = (video: HTMLVideoElement | null) =>
  video && !video.ended && (video.seeking || video.readyState < 3 || video.paused);

/** 从主画面素材内的位置换算时间线时码。 */
const pictureTime = (item: MainItem, video: HTMLVideoElement) =>
  item.clip.startMs + (video.currentTime * 1000 - item.clip.inMs);

/** 一个挂载元素的键：变了就要重新渲染（叠加位置会影响样式） */
const mountKey = (m: MountedMedia): string =>
  `${m.id}|${m.kind}|${m.url}|${m.clip.overlay?.x},${m.clip.overlay?.y},${m.clip.overlay?.scale}`;

/**
 * 多轨预览播放。
 * 主轨：两个 video 双缓冲，当前段在一个里播，下一段在另一个里预加载并定位到入点；同一视频拆开后首尾相接的两段直接接着播。
 * 附属轨：叠加视频、叠加图片和音频的片段在前后 1.5 秒窗口内挂载元素，到点定位到入点并播放；
 * 音量 = 音量百分比 × 淡入淡出，轨道和片段静音、隐藏的轨都不出声。
 * 时钟：主轨当前段是正在播放的视频时跟着视频走（视频卡住时间线也等），否则按真实时间走。
 * 注意：resolve 要在素材信息变化时才换引用（用 useCallback / useMemo），否则每次渲染都会重新定位。
 */
export function usePlayer(
  timeline: EditorTimeline,
  resolve: (clip: EditorClip) => ClipMedia,
): PlayerApi {
  const items = useMemo(() => mainItems(timeline, resolve), [timeline, resolve]);
  const total = useMemo(() => timelineEnd(timeline), [timeline]);
  const [playing, setPlaying] = useState(false);
  const [mainIndex, setMainIndex] = useState(-1);
  const [activeSlot, setActiveSlot] = useState<Slot>(0);
  const [mounted, setMounted] = useState<readonly MountedMedia[]>([]);
  const [view, setView] = useState({ version: 0, at: 0 });

  const timelineRef = useRef(timeline);
  const resolveRef = useRef(resolve);
  const itemsRef = useRef(items);
  const totalRef = useRef(total);
  const timeRef = useRef(0);
  const indexRef = useRef(-1);
  const activeRef = useRef<Slot>(0);
  const playingRef = useRef(false);
  const keyRef = useRef("");
  const mountedKeyRef = useRef("");
  const mountedRef = useRef(new Map<string, MountedMedia>());
  const videos = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const mainImage = useRef<HTMLImageElement | null>(null);
  const elements = useRef(new Map<string, HTMLMediaElement | HTMLImageElement>());
  /** 只复用当前播放列表的预载项目。A/B 换画或入点变化时，段 ID 可能仍然相同。 */
  const preparedFor = useRef<MainItem | undefined>(undefined);
  const activePlay = useRef<Promise<void> | undefined>(undefined);
  const listeners = useRef(new Set<(ms: number) => void>());

  const currentVideo = useCallback(() => {
    const item = itemsRef.current[indexRef.current];
    return item && kindOf(item) === "video" ? videos.current[activeRef.current] : null;
  }, []);

  const notify = useCallback(() => {
    const t = timeRef.current;
    listeners.current.forEach((listener) => listener(t));
  }, []);

  /** 把主轨某段装进槽位并定位到段内 offset；同一个地址不重复装，元数据没到就等它到了再定位 */
  const prepare = useCallback((slot: Slot, item: MainItem, offset: number) => {
    const video = videos.current[slot];
    const url = item.media.url;
    if (!video || !url) return;
    const at = (item.clip.inMs + offset) / 1000;
    video.onloadedmetadata = null;
    if (video.dataset.src !== url) {
      video.dataset.src = url;
      video.src = url;
      video.load();
    }
    if (video.readyState >= 1) video.currentTime = at;
    else
      video.onloadedmetadata = () => {
        video.onloadedmetadata = null;
        video.currentTime = at;
      };
  }, []);

  const pauseAttached = useCallback(() => {
    elements.current.forEach((el) => {
      if (!isImage(el) && !el.paused) el.pause();
    });
  }, []);

  const pause = useCallback(() => {
    activePlay.current = undefined;
    playingRef.current = false;
    setPlaying(false);
    videos.current.forEach((video) => video?.pause());
    pauseAttached();
  }, [pauseAttached]);

  /** 主轨当前段的音量、静音和画面淡变直接落到元素上 */
  const applyMain = useCallback((item: MainItem | undefined, t: number) => {
    const video = videos.current[activeRef.current];
    const fade = item ? gainAt(item.clip, t - item.clip.startMs) : 1;
    if (video && item && kindOf(item) === "video") {
      const sound = soundOf(item.clip, item.trackMuted, t - item.clip.startMs);
      video.muted = sound.muted;
      applyGain(video, sound.gain);
      video.style.opacity = String(fade);
    }
    if (mainImage.current) mainImage.current.style.opacity = String(fade);
  }, []);

  /** 显示主轨第 i 段的 offset 处：已在另一个槽位预备好就换过去，否则装进当前槽位；再预加载下一段 */
  const show = useCallback(
    (i: number, offset: number, autoplay: boolean) => {
      const list = itemsRef.current;
      const item = list[i];
      activePlay.current = undefined;
      indexRef.current = i;
      setMainIndex(i);
      if (!item) {
        preparedFor.current = undefined;
        videos.current.forEach((video) => video?.pause());
        return;
      }
      let slot = activeRef.current;
      if (kindOf(item) === "video") {
        const other = (1 - slot) as Slot;
        if (preparedFor.current === item && offset === 0) slot = other;
        else prepare(slot, item, offset);
        activeRef.current = slot;
        setActiveSlot(slot);
      }
      const other = (1 - slot) as Slot;
      videos.current[other]?.pause();
      const next = nextBufferedVideo(list, i);
      if (next && next !== preparedFor.current) prepare(other, next, 0);
      preparedFor.current = next;
      const video = videos.current[slot];
      if (video && kindOf(item) === "video" && autoplay) {
        const request = video.play();
        activePlay.current = request;
        void request.catch(() => {
          // A/B 换版或跳转会打断旧请求。只让当前请求的失败暂停整条时间线。
          if (activePlay.current === request) pause();
        });
      } else video?.pause();
    },
    [pause, prepare],
  );

  /** 重新算窗口内要挂载的媒体；集合变了才更新状态，每次都刷新片段数据（音量、淡变会变） */
  const refreshMounted = useCallback((t: number) => {
    const next = windowMedia(timelineRef.current, resolveRef.current, t, WINDOW_MS);
    mountedRef.current = new Map(next.map((m) => [m.id, m]));
    const key = next.map(mountKey).join(";");
    if (key === mountedKeyRef.current) return;
    mountedKeyRef.current = key;
    setMounted(next);
  }, []);

  /** 把附属轨的媒体对齐到时间 t：到点播放、不在范围内暂停并预定位，音量、静音、画面显隐和淡变 */
  const syncAttached = useCallback(
    (t: number, isPlaying: boolean, reposition = false) => {
      const advancing = isPlaying && !waitingForPicture(currentVideo());
      for (const [id, media] of mountedRef.current) {
        const el = elements.current.get(id);
        if (!el) continue;
        const pb = playbackOf(media, t);
        if (isImage(el)) {
          el.style.visibility = pb.visible ? "visible" : "hidden";
          el.style.opacity = String(pb.opacity);
          continue;
        }
        if (media.kind === "video") {
          el.style.visibility = pb.visible ? "visible" : "hidden";
          el.style.opacity = String(pb.opacity);
        }
        const follow = pb.active && advancing;
        const drift = Math.abs(el.currentTime * 1000 - pb.sourceMs);
        const tolerance = follow && !el.paused && !reposition ? DRIFT_MS : 80;
        // 用户跳转可覆盖旧请求。跟播时等本次定位完成，避免每帧打断解码。
        if (drift > tolerance && (reposition || !el.seeking)) el.currentTime = pb.sourceMs / 1000;
        el.muted = pb.muted;
        applyGain(el, pb.gain);
        if (follow && el.paused) void el.play().catch(() => undefined);
        if (!follow && !el.paused) el.pause();
      }
    },
    [currentVideo],
  );

  /** 时间走到 t 之后统一刷新：附属媒体、预览签名、订阅者 */
  const settle = useCallback(
    (t: number, isPlaying: boolean, reposition = false) => {
      timeRef.current = t;
      refreshMounted(t);
      syncAttached(t, isPlaying, reposition);
      applyMain(itemsRef.current[indexRef.current], t);
      const key = `${indexRef.current}|${activeKey(timelineRef.current, t)}`;
      if (key !== keyRef.current) {
        keyRef.current = key;
        setView((v) => ({ version: v.version + 1, at: t }));
      }
      notify();
    },
    [applyMain, notify, refreshMounted, syncAttached],
  );

  const seekTo = useCallback(
    (t: number, autoplay: boolean) => {
      const clamped = Math.max(0, Math.min(t, totalRef.current));
      const i = mainIndexAt(itemsRef.current, clamped, totalRef.current);
      const item = itemsRef.current[i];
      show(
        i,
        item ? Math.min(Math.max(0, clamped - item.clip.startMs), clipLength(item.clip)) : 0,
        autoplay,
      );
      settle(clamped, autoplay, true);
    },
    [settle, show],
  );

  const toggle = useCallback(() => {
    if (playingRef.current) return pause();
    if (totalRef.current === 0) return;
    if (timeRef.current >= totalRef.current - EDGE_MS) timeRef.current = 0;
    playingRef.current = true;
    setPlaying(true);
    resumeAudio();
    seekTo(timeRef.current, true);
  }, [pause, seekTo]);

  // 时间线或素材变了（剪辑、换版本、静音、音量）：按当前时间重新定位
  useEffect(() => {
    timelineRef.current = timeline;
    resolveRef.current = resolve;
    itemsRef.current = items;
    totalRef.current = total;
    if (total === 0) {
      pause();
      timeRef.current = 0;
      indexRef.current = -1;
      setMainIndex(-1);
      settle(0, false);
      return;
    }
    seekTo(timeRef.current, playingRef.current);
  }, [timeline, resolve, items, total, pause, seekTo, settle]);

  // 两次渲染之间也可能发生缓冲。只跟随当前槽位，预载槽的事件不能打断旁白。
  useEffect(() => {
    if (!playing) return;
    const slots = videos.current.slice();
    const onBuffer = (event: Event) => {
      const video = currentVideo();
      if (!playingRef.current || !video || event.target !== video) return;
      if (waitingForPicture(video)) pauseAttached();
      else if (!video.ended) {
        const item = itemsRef.current[indexRef.current];
        syncAttached(pictureTime(item, video), true);
      }
    };
    for (const video of slots) {
      video?.addEventListener("waiting", onBuffer);
      video?.addEventListener("playing", onBuffer);
    }
    return () => {
      for (const video of slots) {
        video?.removeEventListener("waiting", onBuffer);
        video?.removeEventListener("playing", onBuffer);
      }
    };
  }, [playing, currentVideo, pauseAttached, syncAttached]);

  // 播放时每帧推进时钟：主轨到段尾切下一段，附属轨跟着时钟走，到结尾停下
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = performance.now();
    const finish = () => {
      pause();
      seekTo(totalRef.current, false);
    };
    const loop = (now: number) => {
      if (!playingRef.current) return;
      const dt = now - last;
      last = now;
      const list = itemsRef.current;
      const i = indexRef.current;
      const item = list[i];
      const video = currentVideo();
      if (video?.error) return pause();
      if (waitingForPicture(video)) {
        pauseAttached();
        frame = requestAnimationFrame(loop);
        return;
      }
      const end = item ? clipEnd(item.clip) : 0;
      let t = item && video && !video.ended ? pictureTime(item, video) : timeRef.current + dt;
      if (item && t >= end - EDGE_MS) {
        const next = list[i + 1];
        if (!next) {
          // 主轨播完了：附属轨更长就接着按真实时间走，没有主轨画面
          t = Math.max(t, end);
          if (t >= totalRef.current) return finish();
          indexRef.current = -1;
          setMainIndex(-1);
          videos.current.forEach((v) => v?.pause());
        } else {
          if (canPlayThrough(item, next)) {
            indexRef.current = i + 1;
            setMainIndex(i + 1);
          } else show(i + 1, 0, true);
          t = next.clip.startMs;
        }
      }
      if (t >= totalRef.current) return finish();
      settle(item && indexRef.current >= 0 ? Math.max(item.clip.startMs, t) : t, true);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [playing, currentVideo, pause, pauseAttached, seekTo, settle, show]);

  // 离开页面时停止，避免后台继续出声
  useEffect(() => {
    const held = videos.current;
    const attached = elements.current;
    return () => {
      activePlay.current = undefined;
      held.forEach((video) => video?.pause());
      attached.forEach((el) => !isImage(el) && el.pause());
    };
  }, []);

  const handle = useMemo<PlayerHandle>(
    () => ({
      time: () => timeRef.current,
      playing: () => playingRef.current,
      duration: () => totalRef.current,
      seek: (ms) => seekTo(ms, playingRef.current),
      pause,
      toggle,
      subscribe: (listener) => {
        listeners.current.add(listener);
        return () => {
          listeners.current.delete(listener);
        };
      },
    }),
    [pause, seekTo, toggle],
  );

  const bindVideo = useCallback(
    (slot: Slot) => (el: HTMLVideoElement | null) => {
      videos.current[slot] = el;
    },
    [],
  );
  const bindImage = useCallback((el: HTMLImageElement | null) => {
    mainImage.current = el;
  }, []);
  const register = useCallback((id: string, el: HTMLMediaElement | HTMLImageElement | null) => {
    if (el) elements.current.set(id, el);
    else elements.current.delete(id);
  }, []);

  // 新挂载的元素刚进 DOM：立刻按当前时间对齐一次（定位、静音、显隐）
  useEffect(() => {
    syncAttached(timeRef.current, playingRef.current);
  }, [mounted, syncAttached]);

  return {
    handle,
    playing,
    mainIndex,
    activeSlot,
    items,
    mounted,
    version: view.version,
    at: view.at,
    bindVideo,
    bindImage,
    register,
  };
}
