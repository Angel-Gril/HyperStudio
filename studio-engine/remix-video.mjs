import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { analyze } from "./analysis.mjs";
import { popost, photo, clip, probe } from "./remix-media.mjs";
import { failure, invalid, run, boundedFile } from "./runtime.mjs";

// 每个素材只转码一次。镜头多于素材时依次回到相应片段的下一个入点。
async function fill(job, template, assets) {
  const paths = [];
  const frames = assets.map(() => 0);
  template.shots.forEach((s, i) => {
    frames[i % assets.length] += s.frames;
  });
  const starts = assets.map(() => 0);
  let corrected = false;
  for (const [i, asset] of assets.entries()) {
    if (!frames[i]) break;
    const file = "assets/shot-" + (i + 1) + (asset.ext === "mp4" ? ".mp4" : ".jpg");
    paths.push(file);
    const dest = "project/" + file;
    if (asset.ext === "mp4") {
      const loop = await clip(job, asset, dest, frames[i], template.canvas.fps);
      if (loop) corrected = true;
    } else await photo(job, asset, dest);
  }
  const shots = template.shots.map((s, i) => {
    const index = i % assets.length;
    const file = paths[index];
    if (assets[index].ext !== "mp4") return { picture: file };
    const start = starts[index];
    starts[index] += s.frames;
    return { footage: file, in: start, sound: "silent" };
  });
  return { shots, paths: paths.map((p) => "project/" + p), corrected };
}

export function reviewScores(compare) {
  if (!Number.isFinite(compare.composite) || !Array.isArray(compare.shots)) throw failure("Popost");
  const samples = compare.shots.map((s) => {
    const at = s.at?.reference ?? (s.reference?.from + s.reference?.to) / 2;
    if (!Number.isFinite(at) || !Number.isFinite(s.score)) throw failure("Popost");
    return { at_ms: Math.round(1000 * at), similarity: Math.max(0, Math.min(1, s.score)) };
  });
  return { samples, score: compare.composite };
}

// 按参考帧率统一尺寸。逐帧指标用于定位偏差，Popost 的逐镜分数单独保留。
async function frameReview(job, fps, frames) {
  const view = "fps=" + fps + ",scale=160:90,format=yuv420p";
  const filter =
    "[0:v]" + view + "[a];[1:v]" + view + "[b];[a][b]ssim=stats_file=frames.log:shortest=1";
  await run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-f",
      "mov",
      "-i",
      "input.mp4",
      "-protocol_whitelist",
      "file",
      "-f",
      "mov",
      "-i",
      "video.mp4",
      "-filter_complex",
      filter,
      "-an",
      "-f",
      "null",
      "-",
    ],
    job,
    "FFmpeg",
  );
  const bytes = await boundedFile(join(job.dir, "frames.log"), 2 * 1024 * 1024, "FFmpeg");
  const scores = Array.from(bytes.toString().matchAll(/All:([-0-9.]+)/g), (m) => Number(m[1]));
  if (
    !scores.length ||
    Math.abs(scores.length - frames) > Math.max(2, Math.ceil(fps * 0.1)) ||
    !scores.every(Number.isFinite)
  )
    throw failure("逐帧比较");
  return scores;
}

export async function remixVideo(job, spec, assets) {
  const source = { name: "input.mp4", ext: "mp4" };
  const meta = await probe(job, source);
  if (meta.duration > 300) throw invalid("单次复刻参考片最长 300 秒");
  const { template } = await analyze("popost", job);
  const fps = template.canvas.fps;
  if (template.shots.length > 80 || !(fps >= 1 && fps <= 60))
    throw invalid("请使用最多 80 镜、每秒 1 至 60 帧的参考片");
  await mkdir(join(job.dir, "project/assets"), { recursive: true });
  const { shots, paths, corrected } = await fill(job, template, assets);
  await writeFile(join(job.dir, "fill.json"), JSON.stringify({ shots, captions: [] }, null, 2));
  await popost(
    job,
    "video",
    "template",
    "fill",
    "template",
    "--fill",
    "fill.json",
    "--out",
    "project",
  );
  const render = await popost(
    job,
    "video",
    "render",
    "project",
    "--out",
    "video.mp4",
    "--pages",
    "1",
    "--cloud",
    "off",
  );
  const output = await probe(job, { name: "video.mp4", ext: "mp4" });
  if (
    output.width !== render.width ||
    output.height !== render.height ||
    Math.abs(output.duration - template.frames / fps) > Math.max(0.1, 2 / fps)
  )
    throw failure("成片时长或画幅校验");
  const { samples, score } = reviewScores(
    await popost(job, "video", "compare", "input.mp4", "video.mp4"),
  );
  const frameScores = await frameReview(job, fps, template.frames);
  const summary =
    shots.length +
    " 镜 · " +
    output.duration.toFixed(1) +
    " 秒 · 静音 · 对比 " +
    frameScores.length +
    " 帧 · 综合相似度 " +
    Math.round(score * 100) +
    "%" +
    (corrected ? " · 已循环短素材补齐时长" : "");
  const report = { summary, samples, corrected };
  await writeFile(
    join(job.dir, "review.json"),
    JSON.stringify({ title: spec.title, ...report, fps, frame_ssim: frameScores }, null, 2),
  );
  return {
    files: [{ name: "video.mp4", path: "video.mp4", mime: "video/mp4" }],
    paths: [
      ...paths,
      "fill.json",
      "project/video.json",
      "project/reference.facts.json",
      "project/reference.measure.json",
      "template/template.json",
      "template/slots.json",
      "template/TEMPLATE.md",
      "review.json",
    ],
    report,
  };
}
