import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants } from "node:fs";
import { EngineError, invalid, missing, tooLarge, cli, present, executable } from "./runtime.mjs";
import { validateMotion, render, projectFiles, importProject, archive } from "./motion.mjs";
import { renderCode } from "./code-render.mjs";
import { analyze } from "./analysis.mjs";
import { remix } from "./remix.mjs";

const routes = new Map([
  ["/v1/popost/analyze", "popost"],
  ["/v1/popost/remix", "remix"],
  ["/v1/firered/analyze", "firered"],
  ["/v1/hyperframes/render", "hyperframes"],
  ["/v1/hyperframes/render-code", "hyperframes_code"],
  ["/v1/openmotion/archive", "zip"],
  ["/v1/openmotion/import", "openmotion"],
]);
async function capabilities({ openmotion, firered }) {
  const ffmpeg = !!(await executable("ffmpeg")) && !!(await executable("ffprobe"));
  const browser =
    process.env.PUPPETEER_EXECUTABLE_PATH ||
    process.env.PRODUCER_HEADLESS_SHELL_PATH ||
    (await executable("chromium")) ||
    (await executable("google-chrome"));
  return {
    zip: true,
    hyperframes:
      ffmpeg && (await present(browser, constants.X_OK)) && (await present(cli.hyperframes)),
    popost: ffmpeg && (await present(cli.popost)),
    firered:
      ffmpeg &&
      (await present(firered?.python, constants.X_OK)) &&
      (await present(firered?.weights)),
    openmotion: !!(openmotion?.url && openmotion?.token),
  };
}

function send(res, type, bytes, status = 200) {
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": bytes.length,
    "Cache-Control": "no-store",
  });
  res.end(bytes);
}
function json(res, data, status = 200) {
  send(res, "application/json; charset=utf-8", Buffer.from(JSON.stringify(data)), status);
}

async function receive(req, video) {
  const mime = req.headers["content-type"]?.split(";")[0];
  if (mime !== (video ? "video/mp4" : "application/json"))
    throw new EngineError(415, "invalid_type", "请求类型有误");
  const max = video ? 100 * 1024 * 1024 : 16384;
  if (Number(req.headers["content-length"]) > max) throw tooLarge();
  let size = 0;
  const data = [];
  for await (const b of req.iterator({ destroyOnReturn: false })) {
    if ((size += b.length) > max) throw tooLarge();
    data.push(b);
  }
  const bytes = Buffer.concat(data);
  if (video) {
    if (bytes.length < 12 || bytes.toString("ascii", 4, 8) !== "ftyp")
      throw invalid("参考片需要 MP4");
    return bytes;
  }
  try {
    return validateMotion(JSON.parse(bytes.toString()));
  } catch (e) {
    if (e instanceof EngineError) throw e;
    throw invalid();
  }
}

async function execute(req, res, name, config, signal) {
  const video = name === "popost" || name === "firered";
  const capName = name === "hyperframes_code" ? "hyperframes" : name;
  const input =
    name === "remix" || name === "hyperframes_code" ? null : await receive(req, video);
  if (name !== "remix" && !(await capabilities(config))[capName]) throw missing(capName);
  if (name === "zip" || name === "openmotion") {
    const bytes = archive(projectFiles(input));
    if (name === "zip") return send(res, "application/zip", bytes);
    return json(res, await importProject(config.openmotion, bytes, input.request_id, signal));
  }
  const dir = await mkdtemp(join(tmpdir(), "studio-"));
  try {
    const job = { dir, signal };
    if (name === "remix") return json(res, await remix(req, job));
    if (name === "hyperframes_code") return send(res, "video/mp4", await renderCode(req, job));
    if (video) {
      await writeFile(join(dir, "input.mp4"), input, { signal });
      return json(res, await analyze(name, job, config.firered));
    }
    send(res, "video/mp4", await render(projectFiles(input), job));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function createStudioServer(config) {
  const { token, limit = 2, timeoutMs = 14 * 60 * 1000 } = config;
  if (!token?.trim()) throw Error("必须配置 STUDIO_ENGINE_TOKEN");
  if (!Number.isInteger(limit) || limit < 1 || limit > 16)
    throw Error("STUDIO_ENGINE_CONCURRENCY 需为 1–16");
  if (config.openmotion?.url) {
    const url = new URL(config.openmotion.url);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw Error("OPENMOTION_URL 仅接受服务根地址");
  }
  const expected = Buffer.from("Bearer " + token);
  let active = 0;
  const jobs = new Set();
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") return json(res, { ok: true });
    const auth = Buffer.from(req.headers.authorization || "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return json(res, { code: "unauthorized", error: "未授权" }, 401);
    if (req.method === "GET" && req.url === "/v1/capabilities")
      return json(res, await capabilities(config));
    const route = routes.get(req.url);
    if (!route || req.method !== "POST")
      return json(res, { code: "not_found", error: "未知操作" }, 404);
    if (active >= limit) return json(res, { code: "busy", error: "剪辑引擎繁忙，请稍后再试" }, 429);
    active++;
    const abort = new AbortController();
    jobs.add(abort);
    res.once("close", () => {
      if (!res.writableFinished) abort.abort();
    });
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]);
    try {
      await execute(req, res, route, config, signal);
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      req.resume();
      if (signal.aborted) return json(res, { code: "timeout", error: "处理超时或已取消" }, 504);
      if (error instanceof EngineError)
        return json(res, { code: error.code, error: error.message }, error.status);
      json(res, { code: "engine_error", error: "剪辑任务执行失败" }, 500);
    } finally {
      jobs.delete(abort);
      active--;
    }
  });
  server.requestTimeout = 120000;
  server.stop = () => {
    server.close();
    for (const job of jobs) job.abort();
    server.closeAllConnections();
  };
  return server;
}

if (import.meta.main) {
  const env = process.env;
  const server = createStudioServer({
    token: env.STUDIO_ENGINE_TOKEN,
    limit: Number(env.STUDIO_ENGINE_CONCURRENCY || 2),
    openmotion: { url: env.OPENMOTION_URL, token: env.OPENMOTION_TOKEN },
    firered: { python: env.FIRERED_PYTHON, weights: env.FIRERED_WEIGHTS },
  });
  server.listen(Number(env.PORT || 8098), env.HOST || "127.0.0.1");
  process.once("SIGTERM", server.stop);
  process.once("SIGINT", server.stop);
}
