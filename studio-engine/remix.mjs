import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EngineError, invalid, tooLarge, boundedFile } from "./runtime.mjs";
import { archive } from "./motion.mjs";
import { remixVideo } from "./remix-video.mjs";
import { renderCarousel } from "./carousel.mjs";

const mib = 1024 * 1024;
const maxBytes = 180 * mib;
const sizes = new Map([
  ["3:4", [1080, 1440]],
  ["9:16", [1080, 1920]],
  ["16:9", [1920, 1080]],
  ["1:1", [1080, 1080]],
]);

const validText = (s, n) => typeof s === "string" && !s.includes("\0") && [...s].length <= n;
const validKeys = (obj, keys) =>
  obj &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).every((k) => keys.includes(k));

function parseSpec(value) {
  if (typeof value !== "string" || value.length > 32768) throw invalid();
  let spec;
  try {
    spec = JSON.parse(value);
  } catch {
    throw invalid();
  }
  if (
    !validKeys(spec, ["kind", "title", "ratio", "accent", "pages"]) ||
    !["video", "carousel"].includes(spec.kind) ||
    !validText(spec.title, 120) ||
    !spec.title.trim()
  )
    throw invalid("请检查复刻类型与项目名称");
  if (spec.kind === "video") return spec;
  const { pages, ratio = "3:4", accent = "#96FACB" } = spec;
  if (
    !Array.isArray(pages) ||
    pages.length < 1 ||
    pages.length > 9 ||
    !sizes.has(ratio) ||
    typeof accent !== "string" ||
    !/^#[a-f\d]{6}$/i.test(accent)
  )
    throw invalid("请提供 1 至 9 页图文并选择正确的画幅、颜色");
  for (const p of pages) {
    if (
      !validKeys(p, ["title", "body", "asset"]) ||
      !validText(p.title, 120) ||
      !p.title.trim() ||
      !validText(p.body ?? "", 1000) ||
      (p.asset != null && (!Number.isInteger(p.asset) || p.asset < 0))
    )
      throw invalid("请检查图文标题、正文和配图");
  }
  const [width, height] = sizes.get(ratio);
  return { ...spec, accent, width, height };
}

async function parseMultipart(req, signal) {
  const contentType = req.headers["content-type"];
  if (!/^multipart\/form-data;/i.test(contentType))
    throw new EngineError(415, "invalid_type", "复刻需上传多段表单");
  if (Number(req.headers["content-length"]) > maxBytes) throw tooLarge();
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted();
    if ((total += chunk.length) > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  const response = new Response(new Blob(chunks), { headers: { "content-type": contentType } });
  const form = await response.formData().catch(() => {
    throw invalid("无法读取复刻表单");
  });
  const keys = [...form.keys()];
  if (
    new Set(keys).size !== keys.length ||
    keys.some((k) => !/^(?:input|spec|asset(?:\d|1[01]))$/.test(k))
  )
    throw invalid("重复字段或超出素材限制");
  const spec = parseSpec(form.get("spec"));
  const files = keys.filter((k) => k.startsWith("asset")).map((_, i) => form.get("asset" + i));
  if (spec.kind === "video" && (!form.has("input") || !files.length))
    throw invalid("请添加 MP4 参考片和替换素材");
  if (
    spec.kind === "carousel" &&
    (form.has("input") ||
      files.length > spec.pages.length ||
      spec.pages.some((p) => p.asset != null && !files[p.asset]))
  )
    throw invalid("图文页的配图位置无效");
  return { spec, files, input: form.get("input") };
}

async function media(file, stem, job, videosAllowed) {
  if (!(file instanceof Blob) || file.size < 12) throw invalid("文件不完整");
  if (file.size > 100 * mib) throw tooLarge();
  const data = Buffer.from(await file.arrayBuffer());
  let ext;
  if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) ext = "png";
  else if (data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) ext = "jpg";
  else if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP")
    ext = "webp";
  else if (videosAllowed && data.toString("latin1", 4, 8) === "ftyp") ext = "mp4";
  if (!ext || (stem === "input" && ext !== "mp4"))
    throw invalid("请使用 MP4 视频或 PNG、JPEG、WebP 图片");
  const name = stem + "." + ext;
  await writeFile(join(job.dir, name), data, { signal: job.signal });
  return { name, ext };
}

async function pack(job, paths) {
  const files = {};
  let total = 0;
  for (const name of paths) {
    const bytes = await boundedFile(join(job.dir, name), 100 * mib, "Popost");
    if ((total += bytes.length) > 120 * mib) throw tooLarge();
    files[name] = bytes;
  }
  return archive(files);
}

export async function remix(req, job) {
  const { spec, files, input } = await parseMultipart(req, job.signal);
  if (input) await media(input, "input", job, true);
  await mkdir(join(job.dir, "source"));
  const assets = [];
  for (const [i, file] of files.entries())
    assets.push(await media(file, "source/item-" + i, job, spec.kind === "video"));
  const project =
    spec.kind === "video"
      ? await remixVideo(job, spec, assets)
      : await renderCarousel(job, spec, assets);
  const result = [];
  let total = 0;
  function add(name, mime, bytes) {
    if ((total += bytes.length) > 160 * mib) throw tooLarge();
    result.push({ name, mime, data: bytes.toString("base64") });
  }
  for (const item of project.files)
    add(item.name, item.mime, await boundedFile(join(job.dir, item.path), 100 * mib, "Popost"));
  add("project.zip", "application/zip", await pack(job, project.paths));
  return { files: result, report: project.report };
}
