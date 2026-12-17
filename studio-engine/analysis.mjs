import { join } from "node:path";
import { cli, run, boundedFile, invalid, failure } from "./runtime.mjs";

export function readTemplate(template) {
  const fps = template.canvas?.fps;
  if (
    template.format !== "popost-video-template" ||
    !Array.isArray(template.shots) ||
    !template.shots.length ||
    !Number.isFinite(fps) ||
    fps <= 0
  )
    throw failure("Popost");
  let frame = 0;
  const shots = template.shots.map((s) => {
    if (!Number.isSafeInteger(s.frames) || s.frames <= 0) throw failure("Popost");
    const start_ms = Math.round((frame * 1000) / fps);
    frame += s.frames;
    const end_ms = Math.round((frame * 1000) / fps);
    return { start_ms, end_ms, description: s.note ?? s.source };
  });
  return {
    engine: "popost",
    shots,
    summary: `提取了 ${shots.length} 个镜头，共 ${(frame / fps).toFixed(1)} 秒`,
    template,
  };
}
export function readScenes(points) {
  if (!Array.isArray(points) || points.length < 2 || points[0] !== 0) throw failure("FireRed");
  const shots = points.slice(1).map((end_ms, index) => {
    const start_ms = points[index];
    if (!Number.isSafeInteger(end_ms) || end_ms <= start_ms) throw failure("FireRed");
    return { start_ms, end_ms };
  });
  return { engine: "firered", shots, summary: `TransNetV2 识别到 ${shots.length} 个镜头` };
}

async function videoDuration(job) {
  // 强制使用本地 MP4 解复用器，拒绝把伪装的清单或自定义 URL 交给分析器。
  const output = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-f",
      "mov",
      "-select_streams",
      "v:0",
      "-show_entries",
      "format=duration:stream=width,height",
      "-of",
      "json",
      "input.mp4",
    ],
    job,
    "FFprobe",
  ).catch(() => {
    throw invalid("无法读取 MP4 参考视频");
  });
  const { streams, format } = JSON.parse(output);
  const stream = streams?.[0];
  const duration = Math.round(Number(format?.duration) * 1000);
  if (
    !stream?.width ||
    !stream.height ||
    stream.width * stream.height > 4096 * 2160 ||
    !Number.isSafeInteger(duration) ||
    duration < 500 ||
    duration > 1800000
  )
    throw invalid("请选择 0.5 秒至 30 分钟且不超过 4K 的 MP4 参考片");
  return duration;
}

export async function analyze(engine, job, firered) {
  const duration = await videoDuration(job);
  if (engine === "firered") {
    const out = await run(
      firered.python,
      [cli.firered, firered.weights, String(duration)],
      job,
      "FireRed",
    );
    return readScenes(JSON.parse(out.trim().split("\n").at(-1)));
  }
  await run(
    process.execPath,
    [
      cli.popost,
      "video",
      "describe",
      "input.mp4",
      "--out",
      "ref",
      "--no-speech",
      "--no-sound-analysis",
    ],
    job,
    "Popost",
  );
  await run(
    process.execPath,
    [cli.popost, "video", "template", "save", "ref", "--out", "template", "--name", "reference"],
    job,
    "Popost",
  );
  const bytes = await boundedFile(
    join(job.dir, "template", "template.json"),
    2 * 1024 * 1024,
    "Popost",
  );
  return readTemplate(JSON.parse(bytes.toString()));
}
