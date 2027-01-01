"use strict";
const $ = (id) => document.getElementById(id);
const data = JSON.parse($("project").textContent);
const {
  groups,
  manifest: { segments, subtitles, targetDurationMs: length },
} = data;
const A = $("va"),
  B = $("vb");
const pad = (n) => String(n).padStart(2, "0");
const tc = (ms) => pad(Math.floor(ms / 60000)) + ":" + pad(Math.floor(ms / 1000) % 60);
const precise = (ms) => tc(ms) + "." + String(Math.round(ms) % 1000).padStart(3, "0");
const press = (el, b) => el.setAttribute("aria-pressed", String(!!b));
const make = (tag, text, parent, cls = "") => {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
};
const storeKey = "shot-review-v1/" + data.id;
const options = { A: "偏好 A", B: "偏好 B", tie: "差不多", neither: "都不合适" };
const reasons = ["叙事", "节奏", "声画关系", "情绪", "看不清主体"];
let mode = "B",
  looping = false,
  selected = 0,
  current = -1,
  currentCue = -2,
  marker = -1;
const opinions = Object.create(null);
try {
  const raw = JSON.parse(localStorage.getItem(storeKey) || "{}");
  for (const g of groups) {
    const v = raw?.[g.id];
    if (!v || typeof v !== "object") continue;
    opinions[g.id] = {
      choice: Object.hasOwn(options, v.choice) ? v.choice : "",
      note: typeof v.note === "string" ? v.note.slice(0, 500) : "",
      tags: Array.isArray(v.tags) ? reasons.filter((t) => v.tags.includes(t)) : [],
    };
  }
} catch {}
const opinion = () => (opinions[groups[selected].id] ??= { choice: "", tags: [], note: "" });
const notify = (text) => {
  $("notice").hidden = !text;
  $("notice").textContent = text;
};
// A 版缓冲时会临时暂停声音时钟，保留用户的播放选择。
let playing = false;
let animationFrame;
const jump = (ms) => {
  const t = Math.min(length - 1, Math.max(0, ms)) / 1000;
  if (A.readyState >= 1) A.currentTime = t;
  B.currentTime = t;
  align();
  render();
};
function pause() {
  playing = false;
  cancelAnimationFrame(animationFrame);
  A.pause();
  B.pause();
  $("play").textContent = "播放";
  $("center").hidden = false;
  render();
}
function unavailableA() {
  $("showA").disabled = true;
  if (mode === "A") variant("B");
  notify("A 版暂时无法读取。B 版仍然可以独立播放。");
}
function align() {
  const lag = B.currentTime - A.currentTime;
  const seek = Math.abs(lag) > (B.paused ? 0.022 : 0.09);
  if (mode === "A" && (seek || A.seeking || B.seeking || A.readyState < 3 || B.readyState < 3)) {
    // 让 A 追到固定的时间点。连续追逐播放中的 B 会在长 GOP 视频里反复触发解码。
    A.pause();
    B.pause();
    if (seek && !A.seeking && A.readyState >= 1) A.currentTime = B.currentTime;
    return;
  }
  if (!playing || B.ended) return;
  if (B.paused) {
    B.play().catch((e) => {
      if (e.name === "AbortError") return;
      pause();
      notify("播放失败，请检查 " + data.bFile);
    });
  }
  if ($("showA").disabled || A.seeking || A.ended) return;
  A.playbackRate = Math.abs(lag) < 0.021 ? 1 : lag < 0 ? 0.98 : 1.02;
  if (A.paused) {
    A.play().catch((e) => {
      if (e.name !== "AbortError") unavailableA();
    });
  }
}
function variant(next) {
  if (next === "A" && $("showA").disabled) return;
  mode = next;
  press($("showA"), next === "A");
  press($("showB"), next === "B");
  $("frame").dataset.active = next;
  $("badge").textContent = next === "A" ? "A　顺剪" : "B　重剪";
  align();
  current = -1;
  render();
}
function setLoop(v) {
  looping = v;
  $("marks").replaceChildren();
  press($("repeat"), v);
  if (v) {
    const g = groups[selected];
    const mark = make("i", "", $("marks"));
    mark.style.left = (g.start / length) * 100 + "%";
    mark.style.width = ((g.end - g.start) / length) * 100 + "%";
  }
}
function play() {
  if (B.ended) jump(looping ? groups[selected].start : 0);
  if (playing) return;
  playing = true;
  $("play").textContent = "暂停";
  $("center").hidden = true;
  advance();
}
function toggle() {
  if (playing) pause();
  else play();
}
function whole(ms, autoplay) {
  setLoop(false);
  jump(ms);
  if (autoplay) play();
}
function render() {
  const ms = Math.min(length - 1, Math.max(0, Math.floor(B.currentTime * 1000 + 0.5)));
  $("clock").textContent = tc(ms) + " / " + tc(length);
  $("scrub").value = String(ms);
  $("needle").style.left = (ms * 100) / length + "%";
  const i = segments.findIndex((s) => s.timelineStartMs <= ms && ms < s.timelineEndMs);
  if (i !== current && i >= 0) {
    current = i;
    const shot = segments[i];
    [...$("bars").children].forEach((n, j) => n.classList.toggle("now", i === j));
    const changed = groups.some((g) => g.shots.includes(shot.id));
    $("shotTitle").textContent =
      mode === "B" ? pad(i + 1) + " / " + segments.length + "　" + shot.purpose : "A　顺剪画面";
    $("source").textContent =
      mode === "B"
        ? (data.sourceLabel || "源片") +
          " " +
          precise(shot.sourceStartMs) +
          " – " +
          precise(shot.sourceEndMs)
        : "对应 B 版第 " + (i + 1) + " 段";
    $("reason").textContent =
      mode === "B"
        ? (shot.decision?.reason ?? "")
        : changed
          ? "此处可切到 B，比较同一句旁白下的选镜。"
          : "切换到 B 可对照此刻的画面。";
    $("previous").disabled = i === 0;
    $("next").disabled = i === segments.length - 1;
  }
  const c = subtitles.findIndex((k) => k.startMs <= ms && ms < k.endMs);
  if (currentCue !== c) {
    currentCue = c;
    $("cue").textContent = c < 0 ? "当前无字幕" : "“" + subtitles[c].text + "”";
  }
  const m = groups.findIndex((g) => ms >= g.start && ms < g.end);
  if (m >= 0 && m !== marker && !looping && document.activeElement !== $("note")) select(m, false);
  marker = m;
}
function advance() {
  if (!playing) return;
  if (looping && B.currentTime * 1000 >= groups[selected].end) jump(groups[selected].start);
  align();
  render();
  animationFrame = requestAnimationFrame(advance);
}
function refresh() {
  const v = opinion();
  const n = groups.filter((g) => opinions[g.id]?.choice).length;
  $("count").textContent = n + " / " + groups.length + " 已评价";
  $("export").disabled = !groups.some((g) => {
    const v = opinions[g.id];
    return v && (v.choice || v.tags.length || v.note.trim());
  });
  [...$("groups").children].forEach((el, i) => {
    press(el, i === selected);
    const item = opinions[groups[i].id];
    el.querySelector(".vote").textContent = item?.choice
      ? { A: "A", B: "B", tie: "≈", neither: "×" }[item.choice]
      : "";
  });
  [...$("choices").children].forEach((el) => press(el, v.choice === el.value));
  [...$("tags").children].forEach((el) => press(el, v.tags.includes(el.value)));
}
function save() {
  try {
    localStorage.setItem(storeKey, JSON.stringify(opinions));
    $("persist").textContent = "已保存在本机";
  } catch {
    $("persist").textContent = "仅本次打开有效，请导出";
  }
  refresh();
}
function select(index, start) {
  selected = index;
  const g = groups[index];
  $("question").textContent = g.prompt;
  $("whyA").textContent = g.a;
  $("whyB").textContent = g.b;
  $("limit").textContent = g.limit;
  $("payoff").hidden = g.reply == null;
  $("note").value = opinion().note;
  $("idea").open = false;
  refresh();
  if (start) {
    setLoop(true);
    jump(g.start);
    play();
  }
}
function exportData() {
  const votes = groups.flatMap((g) => {
    const v = opinions[g.id];
    if (!v || (!v.choice && !v.tags.length && !v.note.trim())) return [];
    return [
      {
        group: g.id,
        rangeMs: [g.start, g.end],
        question: g.prompt,
        shotIds: g.shots,
        alternatives: { A: g.a, B: g.b },
        conditionToTest: g.limit,
        choice: v.choice || null,
        tags: v.tags,
        note: v.note.trim(),
      },
    ];
  });
  return {
    schema: "reedit-review/1",
    project: data.id,
    work: data.title,
    canvas: data.canvas,
    media: { A: data.aFile, B: data.bFile },
    origin: data.credit,
    origins: data.origins,
    recordedAt: new Date().toISOString(),
    scope: "this-project",
    votes,
  };
}
function download() {
  const result = exportData();
  if (!result.votes.length) return;
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
  );
  link.href = url;
  link.download = data.title + "·审片反馈.json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
document.title = data.title + " · 双版审片";
$("title").textContent = data.title;
const studio = "http://127.0.0.1:5173";
function setLink(id, href) {
  const link = $(id);
  link.hidden = !href;
  if (href) link.href = href;
}
setLink("canvas", data.canvas && studio + "/canvas/" + encodeURIComponent(data.canvas));
setLink("old", data.oldCanvas && studio + "/canvas/" + encodeURIComponent(data.oldCanvas));
setLink("draft", data.draft && studio + "/studio?draft=" + encodeURIComponent(data.draft));
setLink("audit", data.auditFile);
setLink("final", data.finalFile);
if (data.finalFile) {
  $("final").textContent = (data.finalLabel || "打开成片") + " ↗";
  $("final").onclick = pause;
}
$("case").textContent = data.caseNote || "青色标记对应换镜。切换 A 和 B 可以在同一时刻比较画面。";
function addSource(label, source, id) {
  const row = $("originNote");
  row.append(label);
  if (source.kind === "unverified") {
    row.append("来源待核对");
    return;
  }
  const link = make("a", source.author + "《" + source.title + "》", row);
  link.id = id;
  link.href = source.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
}
if (data.credit) {
  addSource("画面和声音均来自 ", data.credit, "origin");
} else {
  addSource("画面 · ", data.origins.picture, "pictureOrigin");
  addSource("　声音 · ", data.origins.mix, "mixOrigin");
}
if (data.ending) {
  const ending = data.ending;
  const dialog = $("endingDialog");
  const player = $("endingPlayer");
  const seconds = Math.round((length - ending.startMs) / 1000);
  $("compareEnding").hidden = false;
  $("compareEnding").textContent = "对比片尾 · " + seconds + " 秒";
  $("endingHeading").textContent = "从 " + tc(ending.startMs) + " 对比结尾";
  $("playExcerpt").textContent = "单看新片尾 · " + seconds + " 秒";
  $("playExcerpt").href = ending.excerpt;
  $("playRevised").href = ending.revised;
  function playEnding(revised) {
    player.pause();
    press($("previousEnding"), !revised);
    press($("revisedEnding"), revised);
    $("endingNote").textContent = revised ? ending.revisedNote : ending.originalNote;
    player.src = revised ? ending.revised : data.bFile;
    player.currentTime = ending.startMs / 1000;
    player.play().catch((e) => {
      if (e.name !== "AbortError")
        $("endingNote").textContent = "暂时无法播放，请检查 " + player.getAttribute("src");
    });
  }
  $("compareEnding").onclick = () => {
    pause();
    dialog.showModal();
    playEnding(true);
  };
  $("previousEnding").onclick = () => playEnding(false);
  $("revisedEnding").onclick = () => playEnding(true);
  $("replayEnding").onclick = () => {
    player.currentTime = ending.startMs / 1000;
    player.play();
  };
  $("closeEnding").onclick = () => dialog.close();
  dialog.onclose = () => {
    player.pause();
    player.removeAttribute("src");
    player.load();
  };
  for (const link of [$("playRevised"), $("playExcerpt")]) link.onclick = () => player.pause();
}
for (const s of segments) {
  const el = make("i", "", $("bars"), groups.some((g) => g.shots.includes(s.id)) ? "changed" : "");
  el.style.width = ((s.timelineEndMs - s.timelineStartMs) * 100) / length + "%";
}
for (let i = 0; i <= 6; i++) make("span", tc((i * length) / 6), $("ticks"));
groups.forEach((g, i) => {
  const btn = make("button", "", $("groups"), "group");
  if (g.thumbnail) {
    const img = make("img", "", btn);
    img.alt = "";
    img.src = g.thumbnail;
  }
  const line = make("span", "", btn, "line");
  make("strong", g.title, line);
  make("span", tc(g.start) + " – " + tc(g.end), line, "tc");
  make("span", "", btn, "vote");
  btn.onclick = () => select(i, true);
});
for (const [key, text] of Object.entries(options)) {
  const b = make("button", text, $("choices"));
  b.value = key;
  b.onclick = () => {
    const v = opinion();
    v.choice = v.choice === key ? "" : key;
    save();
  };
}
for (const tag of reasons) {
  const b = make("button", tag, $("tags"));
  b.value = tag;
  b.onclick = () => {
    const v = opinion();
    v.tags = v.tags.includes(tag) ? v.tags.filter((t) => t !== tag) : [...v.tags, tag];
    save();
  };
}
$("scrub").max = String(length);
$("scrub").oninput = (e) => whole(Number(e.target.value), false);
$("play").onclick = toggle;
$("frame").onclick = toggle;
$("full").onclick = () => whole(0, true);
$("showA").onclick = () => variant("A");
$("showB").onclick = () => variant("B");
$("repeat").onclick = () => {
  setLoop(!looping);
  if (looping) {
    jump(groups[selected].start);
    play();
  }
};
$("previous").onclick = () => whole(segments[Math.max(0, current - 1)].timelineStartMs, false);
$("next").onclick = () =>
  whole(segments[Math.min(segments.length - 1, current + 1)].timelineStartMs, false);
$("ending").onclick = () =>
  whole(data.ending?.startMs ?? Math.max(0, (subtitles.at(-1)?.startMs ?? length) - 5200), true);
$("payoff").onclick = () => whole(groups[selected].reply, true);
$("note").oninput = (e) => {
  opinion().note = e.target.value;
  save();
};
$("reset").onclick = () => {
  delete opinions[groups[selected].id];
  $("note").value = "";
  save();
};
$("export").onclick = download;
document.addEventListener("keydown", (e) => {
  if (
    $("endingDialog").open ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.target.matches("input,textarea,[contenteditable]")
  )
    return;
  const key = e.key.toLowerCase();
  if (key === "a" || key === "b") variant(key.toUpperCase());
  else if (key === " " && !e.target.matches("button,summary,a")) {
    e.preventDefault();
    toggle();
  } else if (key === "arrowleft" || key === "arrowright") {
    e.preventDefault();
    whole(B.currentTime * 1000 + (key === "arrowleft" ? -2000 : 2000), false);
  }
});
B.onseeked = () => {
  align();
  render();
};
B.onended = () => {
  if (looping && playing) jump(groups[selected].start);
  else pause();
};
A.onwaiting = align;
A.onseeked = align;
A.oncanplay = align;
A.onerror = unavailableA;
B.onerror = () => {
  pause();
  notify("请检查 B 版文件 " + data.bFile);
};
A.muted = true;
A.src = data.aFile;
if (data.poster) B.poster = data.poster;
B.src = data.bFile;
$("cue").hidden = !subtitles.length;
select(0, false);
render();
