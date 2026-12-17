import { spawn } from "node:child_process";
import { access, stat, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

export class EngineError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const invalid = (message = "请检查镜头参数") =>
  new EngineError(400, "invalid_input", message);
export const missing = (name) =>
  new EngineError(503, "not_configured", name + " 未配置或缺少运行依赖");
export const failure = (name) =>
  new EngineError(502, "engine_failed", name + " 运行失败，请检查引擎配置与输入文件");
export const tooLarge = () => new EngineError(413, "too_large", "输入超出限制");
export const here = (path) => fileURLToPath(new URL(path, import.meta.url));
export const cli = {
  popost: here("./node_modules/popost/dist/cli.js"),
  hyperframes: here("./node_modules/hyperframes/bin/hyperframes.mjs"),
  firered: here("./firered.py"),
};
export async function present(path, mode = constants.F_OK) {
  if (!path) return false;
  try {
    await access(path, mode);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
export async function executable(name) {
  const file = process.platform === "win32" ? name + ".exe" : name;
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (dir && (await present(join(dir, file), constants.X_OK))) return join(dir, file);
  }
}
export async function boundedFile(path, limit, name) {
  const s = await stat(path).catch(() => null);
  if (!s?.isFile() || !s.size || s.size > limit) throw failure(name);
  return readFile(path);
}

// 只给本地命令必要的运行环境。隔离 HOME，避免读取管理员的 Popost 账号或其他任务的缓存。
export function run(command, args, { dir, signal }, name) {
  signal.throwIfAborted();
  const env = {
    HOME: dir,
    TMPDIR: dir,
    TEMP: dir,
    TMP: dir,
    USERPROFILE: dir,
    XDG_CACHE_HOME: dir,
    CI: "1",
    DO_NOT_TRACK: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    OMP_NUM_THREADS: "2",
  };
  for (const key of [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "LANG",
    "LC_ALL",
    "PUPPETEER_EXECUTABLE_PATH",
    "HYPERFRAMES_FFMPEG_PATH",
    "HYPERFRAMES_FFPROBE_PATH",
    "PRODUCER_HEADLESS_SHELL_PATH",
    "CONTAINER",
    "PYTHONPATH",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: dir,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "",
      overflow = false;
    // 转码工具可能会派生 FFmpeg 和 Chromium。在 Linux 整组终止，防止超时后继续占用资源。
    function kill() {
      if (!child.pid) return;
      try {
        if (process.platform === "win32") child.kill("SIGKILL");
        else process.kill(-child.pid, "SIGKILL");
      } catch {}
    }
    signal.addEventListener("abort", kill, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (s) => {
      if (stdout.length + s.length > 1024 * 1024) {
        overflow = true;
        kill();
      } else stdout += s;
    });
    child.on("error", () => reject(failure(name)));
    child.on("close", (code) => {
      signal.removeEventListener("abort", kill);
      if (code !== 0 || overflow || signal.aborted) reject(failure(name));
      else resolve(stdout);
    });
  });
}
