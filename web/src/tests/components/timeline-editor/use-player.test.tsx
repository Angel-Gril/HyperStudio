import { expect, test } from "bun:test";
import { useEffect } from "react";
import { emptyTimeline, mainTrack } from "@/components/timeline-editor/model";
import { usePlayer, type PlayerApi } from "@/components/timeline-editor/use-player";
import { installDom } from "@/tests/helpers/dom";
import { clip, resolve } from "./fixtures";

/** 手动推进浏览器时钟，让视频解码与配音的状态分别可控。 */
async function mountPlayer(withVideo = true) {
  const dom = await installDom();
  let nextFrame: FrameRequestCallback;
  let now = performance.now();
  globalThis.requestAnimationFrame = (callback) => {
    nextFrame = callback;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {};
  const playing = new Set<HTMLMediaElement>();
  const media = dom.win.HTMLMediaElement.prototype;
  Object.defineProperty(media, "paused", {
    get(this: HTMLMediaElement) {
      return !playing.has(this);
    },
  });
  media.load = () => {};
  media.pause = function () {
    playing.delete(this);
  };
  media.play = async function () {
    playing.add(this);
  };
  const timeline = emptyTimeline();
  if (withVideo) mainTrack(timeline).clips = [clip("picture")];
  timeline.tracks.find((t) => t.role === "voice")!.clips = [clip("voice", { type: "audio" })];
  let handle: PlayerApi["handle"];
  function Scene() {
    const api = usePlayer(timeline, resolve);
    useEffect(() => {
      handle = api.handle;
    }, [api.handle]);
    return (
      <>
        <video ref={api.bindVideo(0)} />
        <video ref={api.bindVideo(1)} />
        <audio ref={(element) => api.register("voice", element)} />
      </>
    );
  }
  const view = await dom.mount(<Scene />);
  const video = view.container.querySelector("video")!;
  const audio = view.container.querySelector("audio")!;
  const state = { readyState: 1, seeking: false, ended: false };
  Object.defineProperties(video, {
    readyState: { get: () => state.readyState },
    seeking: { get: () => state.seeking },
    ended: { get: () => state.ended },
  });
  return {
    player: handle!,
    video,
    audio,
    state,
    act: dom.act,
    tick: () => dom.act(() => nextFrame((now += 500))),
    async close() {
      await view.unmount();
      dom.restore();
    },
  };
}

test("主画面等待首帧、缓冲和跳转时暂停旁白，恢复后从同一时刻继续", async () => {
  const fixture = await mountPlayer();
  const { player, audio, video, state, tick, act } = fixture;
  try {
    await act(player.toggle);
    await tick();
    expect(audio.paused).toBe(true);
    expect(player.time()).toBe(0);
    state.readyState = 4;
    video.currentTime = 0.6;
    await tick();
    expect(player.time()).toBe(600);
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBeCloseTo(0.6);
    state.readyState = 2;
    await tick();
    expect(audio.paused).toBe(true);
    expect(player.time()).toBe(600);
    state.readyState = 4;
    state.seeking = true;
    await act(() => player.seek(2200));
    await tick();
    expect(audio.paused).toBe(true);
    expect(player.time()).toBe(2200);
    state.seeking = false;
    await tick();
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBeCloseTo(2.2);
    state.ended = true;
    state.readyState = 2;
    video.pause();
    await tick();
    expect(player.time()).toBeGreaterThan(2200);
  } finally {
    await fixture.close();
  }
});

test("纯音频工程可直接播放，不等待空的视频槽位", async () => {
  const fixture = await mountPlayer(false);
  try {
    await fixture.act(fixture.player.toggle);
    await fixture.tick();
    expect(fixture.audio.paused).toBe(false);
    expect(fixture.player.time()).toBeGreaterThan(0);
  } finally {
    await fixture.close();
  }
});

test("两次刷新之间遇到缓冲时就地暂停，不把已播出的旁白倒回上一帧", async () => {
  const fixture = await mountPlayer();
  const { player, audio, video, act, state, tick } = fixture;
  try {
    state.readyState = 4;
    await act(player.toggle);
    await tick();
    video.currentTime = 0.19;
    audio.currentTime = 0.18;
    state.readyState = 2;
    await act(() => {
      video.dispatchEvent(new Event("waiting"));
    });
    expect(audio.paused).toBe(true);
    await tick();
    expect(audio.currentTime).toBeCloseTo(0.18);
    state.readyState = 4;
    await act(() => {
      video.dispatchEvent(new Event("playing"));
    });
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBeCloseTo(0.18);
    await tick();
    expect(player.time()).toBe(190);
  } finally {
    await fixture.close();
  }
});

test("定位尚未完成时不连续写入音频时码，手动跳转仍能改到新位置", async () => {
  const fixture = await mountPlayer();
  const { player, audio, video, act, state, tick } = fixture;
  try {
    state.readyState = 4;
    await act(player.toggle);
    Object.defineProperty(audio, "seeking", { value: true });
    video.currentTime = 0.4;
    await tick();
    expect(audio.currentTime).toBe(0);
    await act(() => player.seek(1800));
    expect(audio.currentTime).toBeCloseTo(1.8);
  } finally {
    await fixture.close();
  }
});

test("重播后上一次请求的迟到失败只影响旧播放，当前播放失败则停住声音", async () => {
  const fixture = await mountPlayer();
  const { video, audio, player, act, state } = fixture;
  try {
    state.readyState = 4;
    const initialPlay = video.play.bind(video);
    const attempts: Array<() => void> = [];
    video.play = () => {
      void initialPlay();
      return new Promise<void>((_, reject) => attempts.push(() => reject(new Error("打断播放"))));
    };
    await act(player.toggle);
    await act(player.pause);
    await act(player.toggle);
    await act(async () => attempts[0]());
    expect(player.playing()).toBe(true);
    expect(audio.paused).toBe(false);
    await act(async () => attempts[1]());
    expect(player.playing()).toBe(false);
    expect(audio.paused).toBe(true);
  } finally {
    await fixture.close();
  }
});
