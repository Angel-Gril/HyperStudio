import { run, cli, invalid, failure } from "./runtime.mjs";

export async function popost(job, ...args) {
  const stdout = await run(process.execPath, [cli.popost, ...args], job, "Popost");
  const result = JSON.parse(stdout);
  if (!result.ok) throw failure("Popost");
  return result;
}

// 输入只允许本地文件。显式指定解复用器，并将素材重编码后再交给浏览器。
function inputArgs({ name, ext }) {
  const formats = { mp4: "mov", jpg: "jpeg_pipe", png: "png_pipe", webp: "webp_pipe" };
  return ["-protocol_whitelist", "file", "-f", formats[ext], "-i", name];
}

export async function probe(job, source) {
  let data;
  try {
    data = JSON.parse(
      await run(
        "ffprobe",
        [
          "-v",
          "error",
          ...inputArgs(source),
          "-select_streams",
          "v:0",
          "-show_entries",
          "format=duration:stream=width,height,duration,avg_frame_rate",
          "-of",
          "json",
        ],
        job,
        "FFprobe",
      ),
    );
  } catch {
    throw invalid("无法解码上传的素材");
  }
  const stream = data.streams?.[0];
  if (!stream?.width || !stream.height || stream.width * stream.height > 4096 * 4096)
    throw invalid("请使用不超过 1600 万像素的素材");
  const duration = Number(stream.duration ?? data.format?.duration);
  if (source.ext === "mp4" && (!Number.isFinite(duration) || duration <= 0))
    throw invalid("视频缺少有效时长");
  return { width: stream.width, height: stream.height, duration };
}

export async function photo(job, source, path) {
  await probe(job, source);
  await run(
    "ffmpeg",
    [
      "-v",
      "error",
      ...inputArgs(source),
      "-map",
      "0:v:0",
      "-frames:v",
      "1",
      "-vf",
      "scale=min(1920\\,iw):min(1920\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-map_metadata",
      "-1",
      "-q:v",
      "2",
      path,
    ],
    job,
    "FFmpeg",
  );
}

export async function clip(job, source, path, frames, fps) {
  const { duration } = await probe(job, source);
  const loop = duration * fps < frames;
  await run(
    "ffmpeg",
    [
      "-v",
      "error",
      ...(loop ? ["-stream_loop", "-1"] : []),
      ...inputArgs(source),
      "-map",
      "0:v:0",
      "-an",
      "-map_metadata",
      "-1",
      "-vf",
      "fps=" +
        fps +
        ",scale=min(1920\\,iw):min(1920\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-frames:v",
      String(frames + 2),
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libx264",
      "-threads",
      "2",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-movflags",
      "+faststart",
      path,
    ],
    job,
    "FFmpeg",
  );
  return loop;
}
