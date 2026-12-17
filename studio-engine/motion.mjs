import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { zipSync } from "fflate";
import { cli, run, here, boundedFile, failure, invalid, missing } from "./runtime.mjs";

const dimensions = new Map([
  ["9:16", [1080, 1920]],
  ["16:9", [1920, 1080]],
  ["1:1", [1080, 1080]],
]);
const keys = new Set([
  "title",
  "subtitle",
  "ratio",
  "duration_ms",
  "style",
  "accent",
  "request_id",
]);
const gsap = await readFile(here("./node_modules/gsap/dist/gsap.min.js"));
const license = gsap.subarray(0, gsap.indexOf("*/") + 2);

export function validateMotion(body) {
  if (!body || typeof body !== "object" || Object.keys(body).some((k) => !keys.has(k)))
    throw invalid();
  const {
    title,
    subtitle = "",
    ratio,
    duration_ms,
    style = "title",
    accent: rawAccent = "#5BE3C3",
    request_id = randomUUID(),
  } = body;
  const accent = rawAccent === "" ? "#5BE3C3" : rawAccent;
  if (
    typeof title !== "string" ||
    !title.trim() ||
    [...title].length > 60 ||
    typeof subtitle !== "string" ||
    [...subtitle].length > 120
  )
    throw invalid("标题需为 1–60 字，副标题最多 120 字");
  if (
    !dimensions.has(ratio) ||
    !Number.isInteger(duration_ms) ||
    duration_ms < 500 ||
    duration_ms > 60000
  )
    throw invalid("画幅或时长无效");
  if (
    !["title", "stats", "quote"].includes(style) ||
    typeof accent !== "string" ||
    !/^#[a-f0-9]{6}$/i.test(accent)
  )
    throw invalid("动效风格或颜色无效");
  if (typeof request_id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(request_id))
    throw invalid("请求编号无效");
  return { title, subtitle, ratio, duration_ms, style, accent, request_id };
}
function escapeHTML(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function projectFiles(spec) {
  const [width, height] = dimensions.get(spec.ratio);
  const duration = spec.duration_ms / 1000;
  const title = escapeHTML(spec.title.trim());
  const subtitle = escapeHTML(spec.subtitle.trim());
  const stats = spec.style === "stats",
    quote = spec.style === "quote";
  const motif = stats
    ? '<div class="rings"><i></i><i></i><i></i></div>'
    : quote
      ? '<div class="quote">“</div>'
      : '<div class="tick"></div>';
  const size = [...spec.title].length > 30 ? 72 : stats ? 160 : 110;
  const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><title>${title}</title>
<style>
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#0a1021;font-family:"Noto Sans CJK SC","Microsoft YaHei",sans-serif}
#stage{--accent:${spec.accent};position:relative;overflow:hidden;width:${width}px;height:${height}px;color:#fcfaff;background:linear-gradient(132deg,#10172c,#090f1b)}
#glow{position:absolute;width:1550px;height:1550px;right:-630px;top:-500px;background:radial-gradient(closest-side,var(--accent),transparent);opacity:.32}
#card{position:absolute;inset:11% 9% 15%;display:flex;flex-direction:column;justify-content:center;align-items:flex-start}
h1,p{overflow-wrap:anywhere;text-wrap:balance;margin:0;max-width:100%}
h1{font-size:${size}px;line-height:1.22;letter-spacing:-.025em;font-weight:900}
p{font-size:49px;line-height:1.45;font-weight:450;color:#d5e3f2;margin-top:36px}
.tick{width:112px;height:14px;background:var(--accent);margin-bottom:48px}
.quote{font:240px/.87 Georgia,serif;color:var(--accent);height:128px}
.rings{display:flex;align-items:center;height:65px;margin-bottom:40px}
.rings i{border:6px solid var(--accent);width:60px;height:60px;border-radius:50%;margin-right:-14px}
#rule{position:absolute;left:9%;right:9%;bottom:4%;height:4px;background:#ffffff24}
#progress{height:100%;background:var(--accent);transform-origin:left}
</style>
<script src="assets/gsap.min.js"></script></head><body>
<div id="stage" data-composition-id="studio" data-start="0" data-width="${width}" data-height="${height}" data-duration="${duration}">
<div id="glow"></div>
<div id="card" class="clip" data-track-index="0" data-start="0" data-duration="${duration}">
${motif}
<h1 id="headline">${title}</h1>
${subtitle ? '<p id="subtitle">' + subtitle + "</p>" : ""}
</div>
<div id="rule"><div id="progress"></div></div>
</div>
<script>
const card = document.getElementById("card")
const text = [...card.querySelectorAll("h1,p")]
for (let i=0; i<30 && card.scrollHeight>card.clientHeight; i++){
 for (const line of text) line.style.fontSize = parseFloat(getComputedStyle(line).fontSize)*.93+"px"
}
const timeline = gsap.timeline({paused:true})
timeline.from("#progress",{scaleX:0,duration:${duration},ease:"none"},0)
timeline.from("#glow",{x:-230,y:125,duration:${duration},ease:"sine.inOut"},0)
timeline.from("#card > :first-child",{opacity:0,x:-40,duration:${Math.min(0.45, duration * 0.24)},ease:"power2.out"},0)
timeline.from("#headline",{opacity:0,y:65,duration:${Math.min(0.65, duration * 0.32)},ease:"power3.out"},${Math.min(0.12, duration * 0.04)})
${subtitle ? 'timeline.from("#subtitle",{opacity:0,y:34,duration:' + Math.min(0.52, duration * 0.32) + ',ease:"power2.out"},' + Math.min(0.34, duration * 0.17) + ")" : ""}
window.__timelines = window.__timelines || {}
window.__timelines.studio = timeline
</script></body></html>`;
  return {
    "index.html": Buffer.from(html),
    "assets/gsap.min.js": gsap,
    "assets/LICENSE.txt": license,
  };
}

// 重试使用同一 requestId 时，OpenMotion 会校验压缩包是否一致。
export function archive(files) {
  return Buffer.from(zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) }));
}

export async function importProject(config, bytes, requestId, signal) {
  if (!config?.url || !config?.token) throw missing("OpenMotion");
  const url = new URL("/motion-api/project-archives/import", config.url);
  url.searchParams.set("requestId", requestId);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/zip", Authorization: "Bearer " + config.token },
      redirect: "error",
      body: bytes,
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw failure("OpenMotion");
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      if ((size += chunk.length) > 128 * 1024) throw failure("OpenMotion");
      chunks.push(chunk);
    }
    const result = JSON.parse(Buffer.concat(chunks).toString());
    const imported = (result.imported ?? result.data?.imported)?.[0];
    const project_id = imported?.projectId;
    if (typeof project_id !== "string" || !project_id) throw failure("OpenMotion");
    return { project_id };
  } catch {
    throw failure("OpenMotion");
  }
}

export async function render(files, job) {
  await mkdir(join(job.dir, "assets"));
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(job.dir, name), bytes);
  await run(
    process.execPath,
    [
      cli.hyperframes,
      "render",
      "--output",
      "render.mp4",
      "--fps",
      "30",
      "--workers",
      "1",
      "--no-browser-gpu",
    ],
    job,
    "HyperFrames",
  );
  return boundedFile(join(job.dir, "render.mp4"), 128 * 1024 * 1024, "HyperFrames");
}
