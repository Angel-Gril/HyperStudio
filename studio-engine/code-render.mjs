import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { EngineError, cli, run, here, boundedFile, invalid, tooLarge } from "./runtime.mjs";

const mib = 1024 * 1024;
const maxMultipartBytes = 48 * mib;
const maxJSONBytes = 512 * 1024;
const maxMediaSlots = 12;
const maxImageBytes = 10 * mib;
const maxVideoBytes = 16 * mib;

const dimensions = new Map([
  ["9:16", [1080, 1920]],
  ["16:9", [1920, 1080]],
  ["1:1", [1080, 1080]],
]);
const allowedKeys = new Set(["ratio", "duration_ms", "fps", "html", "css", "script", "title"]);
const slotPattern = /^[a-zA-Z0-9_-]{1,32}$/;
const gsap = await readFile(here("./node_modules/gsap/dist/gsap.min.js"));

function sniffMediaExt(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return { ext: ".png", kind: "image" };
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return { ext: ".jpg", kind: "image" };
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return { ext: ".webp", kind: "image" };
  if (bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp")
    return { ext: ".mp4", kind: "video" };
  return null;
}

export function validateCodeSpec(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("代码渲染参数无效");
  if (Object.keys(body).some((k) => !allowedKeys.has(k))) throw invalid("包含不支持的字段");
  const {
    ratio = "16:9",
    duration_ms,
    fps = 30,
    html,
    css = "",
    script = "",
    title = "HyperStudio Code Motion",
  } = body;
  if (!dimensions.has(ratio)) throw invalid("画幅仅支持 16:9、9:16 或 1:1");
  if (!Number.isInteger(duration_ms) || duration_ms < 1000 || duration_ms > 60000)
    throw invalid("代码渲染时长需为 1000 至 60000 毫秒");
  if (fps !== 24 && fps !== 30) throw invalid("帧率仅支持 24 或 30");
  if (typeof title !== "string" || title.includes("\0") || [...title].length > 120)
    throw invalid("标题无效");
  if (
    typeof html !== "string" ||
    !html.trim() ||
    html.includes("\0") ||
    Buffer.byteLength(html) > 131072
  )
    throw invalid("html 不能为空且不能超过 128 KiB");
  if (/<script\b|<\/head\b|<!doctype\b|<iframe\b|<object\b|<embed\b/i.test(html))
    throw invalid("html 不能包含 script、iframe、object 或文档头标签，请把动画逻辑放进 script 字段");
  if (typeof css !== "string" || css.includes("\0") || Buffer.byteLength(css) > 65536)
    throw invalid("css 不能超过 64 KiB");
  if (/<\/style\b|@import\b/i.test(css)) throw invalid("css 不能包含 </style> 或 @import");
  if (typeof script !== "string" || script.includes("\0") || Buffer.byteLength(script) > 65536)
    throw invalid("script 不能超过 64 KiB");
  if (/<\/script\b/i.test(script)) throw invalid("script 不能包含 </script>");
  return { ratio, duration_ms, fps, html, css, script, title };
}

function escapeTitle(s) {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** 构造带严格 CSP 沙盒与 GSAP 时间线兜底的 HyperFrames HTML 工程。 */
export function buildCodeProject(spec, mediaMap = {}) {
  const [width, height] = dimensions.get(spec.ratio);
  const duration = spec.duration_ms / 1000;
  const mediaJSON = JSON.stringify(mediaMap).replaceAll("<", "\\u003c");
  const stageJSON = JSON.stringify({ width, height, duration, fps: spec.fps });
  const csp =
    "default-src 'self' 'unsafe-inline' data: blob:; " +
    "img-src 'self' data: blob:; " +
    "media-src 'self' data: blob:; " +
    "style-src 'self' 'unsafe-inline'; " +
    "script-src 'self' 'unsafe-inline'; " +
    "connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none';";

  const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escapeTitle(spec.title)}</title>
<style>
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#000;overflow:hidden;font-family:"Noto Sans CJK SC","Microsoft YaHei",sans-serif}
#stage{position:relative;overflow:hidden;width:${width}px;height:${height}px}
${spec.css}
</style>
<script src="assets/gsap.min.js"></script>
</head><body>
<div id="stage" data-composition-id="studio" data-start="0" data-width="${width}" data-height="${height}" data-duration="${duration}">
${spec.html}
</div>
<script>
window.__MEDIA__ = Object.freeze(${mediaJSON});
window.__STAGE__ = Object.freeze(${stageJSON});
const timeline = gsap.timeline({ paused: true });
window.__timelines = window.__timelines || {};
window.__timelines.studio = timeline;
try {
${spec.script}
} catch (err) {
  console.error("[code-render]", err);
}
if (!window.__timelines.studio) {
  window.__timelines.studio = timeline;
}
if (typeof window.__timelines.studio.duration === "function" && window.__timelines.studio.duration() < ${duration}) {
  window.__timelines.studio.to({}, { duration: ${duration} }, 0);
}
</script>
</body></html>`;

  return {
    "index.html": Buffer.from(html, "utf8"),
    "assets/gsap.min.js": gsap,
  };
}

async function readBody(req, limit, signal) {
  if (Number(req.headers["content-length"]) > limit) throw tooLarge();
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted();
    if ((total += chunk.length) > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function parseCodeRequest(req, signal) {
  const ct = req.headers["content-type"] || "";
  if (/^application\/json\b/i.test(ct)) {
    const raw = await readBody(req, maxJSONBytes, signal);
    let parsed;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch {
      throw invalid("无法解析代码渲染 JSON");
    }
    return { spec: validateCodeSpec(parsed), media: [] };
  }
  if (!/^multipart\/form-data;/i.test(ct)) {
    throw new EngineError(415, "invalid_type", "请使用 JSON 或 multipart/form-data 提交代码渲染");
  }
  const raw = await readBody(req, maxMultipartBytes, signal);
  const form = await new Response(new Blob([raw]), { headers: { "content-type": ct } })
    .formData()
    .catch(() => {
      throw invalid("无法读取代码渲染表单");
    });
  const specRaw = form.get("spec");
  if (typeof specRaw !== "string" || Buffer.byteLength(specRaw) > maxJSONBytes)
    throw invalid("缺少有效的 spec JSON 字段");
  let parsed;
  try {
    parsed = JSON.parse(specRaw);
  } catch {
    throw invalid("spec 不是合法 JSON");
  }
  const spec = validateCodeSpec(parsed);
  const media = [];
  for (const [key, value] of form.entries()) {
    if (key === "spec") continue;
    if (!key.startsWith("media_")) throw invalid("不支持的表单字段：" + key);
    const slot = key.slice("media_".length);
    if (!slotPattern.test(slot)) throw invalid("素材槽位名不合法：" + slot);
    if (media.length >= maxMediaSlots) throw invalid("单次最多挂载 12 份媒体素材");
    if (!(value instanceof Blob)) throw invalid("媒体字段必须是文件");
    const bytes = Buffer.from(await value.arrayBuffer());
    const meta = sniffMediaExt(bytes);
    if (!meta) throw invalid("素材仅支持 PNG/JPG/WebP 图片或 MP4 视频");
    const cap = meta.kind === "video" ? maxVideoBytes : maxImageBytes;
    if (bytes.length === 0 || bytes.length > cap) throw tooLarge();
    media.push({ slot, ext: meta.ext, bytes });
  }
  return { spec, media };
}

export async function renderCode(req, job) {
  const { spec, media } = await parseCodeRequest(req, job.signal);
  await mkdir(join(job.dir, "assets", "media"), { recursive: true });
  const mediaMap = {};
  for (const item of media) {
    const rel = `assets/media/${item.slot}${item.ext}`;
    await writeFile(join(job.dir, rel), item.bytes, { signal: job.signal });
    mediaMap[item.slot] = rel;
  }
  const files = buildCodeProject(spec, mediaMap);
  for (const [name, bytes] of Object.entries(files)) {
    await writeFile(join(job.dir, name), bytes, { signal: job.signal });
  }
  await run(
    process.execPath,
    [
      cli.hyperframes,
      "render",
      "--output",
      "render.mp4",
      "--fps",
      String(spec.fps),
      "--workers",
      "1",
      "--no-browser-gpu",
    ],
    job,
    "HyperFrames",
  );
  return boundedFile(join(job.dir, "render.mp4"), 128 * mib, "HyperFrames");
}
