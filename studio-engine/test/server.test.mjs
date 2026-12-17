import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { unzipSync, strFromU8 } from "fflate";
import { createStudioServer } from "../server.mjs";
import { readTemplate, readScenes } from "../analysis.mjs";

const token = "studio-integration-test";
const base = { title: "连镜", subtitle: "剪出这一刻", duration_ms: 3000, ratio: "9:16" };
async function start(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return "http://127.0.0.1:" + server.address().port;
}
async function client(t, options = {}) {
  const root = await start(t, createStudioServer({ token, ...options }));
  return (path, body, headers = {}) =>
    fetch(root + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...headers },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
}
test("鉴权和能力查询", async (t) => {
  assert.throws(() => createStudioServer({ token: "" }));
  const request = await client(t);
  assert.equal((await request("/health", undefined, { Authorization: "" })).status, 200);
  assert.equal((await request("/v1/capabilities", undefined, { Authorization: "" })).status, 401);
  const status = await (await request("/v1/capabilities")).json();
  assert.equal(status.zip, true);
  assert.equal(status.openmotion, false);
  assert.equal(status.firered, false);
  assert.equal((await request("/v1/openmotion/import", base)).status, 503);
});
test("OpenMotion 导出可编辑且字节稳定的本地工程，文案仅作为正文", async (t) => {
  const request = await client(t);
  const body = { ...base, title: "</title><script>malicious()</script>", style: "quote" };
  const archive = await request("/v1/openmotion/archive", body);
  assert.equal(archive.status, 200);
  assert.equal(archive.headers.get("content-type"), "application/zip");
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const again = new Uint8Array(await (await request("/v1/openmotion/archive", body)).arrayBuffer());
  assert.deepEqual(again, bytes);
  const files = unzipSync(bytes);
  const html = strFromU8(files["index.html"]);
  assert.ok(files["assets/gsap.min.js"] && files["assets/LICENSE.txt"]);
  assert.match(html, /data-width="1080".*data-height="1920"/);
  assert.match(html, /data-duration="3"/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>malicious|https?:\/\//);
});
test("拒绝越界参数及未授权代码", async (t) => {
  const request = await client(t);
  for (const bad of [
    { title: " " },
    { subtitle: "x".repeat(121) },
    { style: "bad" },
    { accent: "url(...)" },
    { ratio: "0:0" },
    { duration_ms: 499 },
    { html: "<script>" },
    { duration_ms: 61_000 },
    { request_id: "../path" },
  ]) {
    assert.equal((await request("/v1/openmotion/archive", { ...base, ...bad })).status, 400);
  }
  assert.equal(
    (await request("/v1/openmotion/archive", { ...base, subtitle: "x".repeat(65536) })).status,
    413,
  );
  assert.equal(
    (await request("/v1/popost/analyze", Buffer.from("no mp4"), { "Content-Type": "video/mp4" }))
      .status,
    400,
  );
  assert.equal((await request("/v1/popost/analyze", {})).status, 415);
});
test("云端通过 Bearer 和稳定请求 ID 上传 ZIP，不暴露上游异常", async (t) => {
  const got = [];
  const endpoint = await start(
    t,
    createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      got.push({ url: req.url, headers: req.headers, zip: Buffer.concat(chunks) });
      if (got.length > 1) {
        res.writeHead(403);
        res.end("private-error");
        return;
      }
      res.end(JSON.stringify({ imported: [{ projectId: "project-1", sessionId: "session-1" }] }));
    }),
  );
  const request = await client(t, { openmotion: { url: endpoint, token: "fake-pat" } });
  const result = await request("/v1/openmotion/import", { ...base, request_id: "test-123" });
  assert.equal((await result.json()).project_id, "project-1");
  assert.equal(got[0].headers.authorization, "Bearer fake-pat");
  assert.equal(got[0].url, "/motion-api/project-archives/import?requestId=test-123");
  assert.ok(unzipSync(got[0].zip)["index.html"]);
  const failure = await request("/v1/openmotion/import", base);
  assert.equal(failure.status, 502);
  assert.doesNotMatch(await failure.text(), /fake-pat|private-error/);
});
test("Popost 按帧数累计时间，FireRed 校验切点", () => {
  const data = readTemplate({
    format: "popost-video-template",
    canvas: { fps: 30 },
    shots: [{ frames: 40, note: "首镜" }, { frames: 50 }],
  });
  assert.equal(data.engine, "popost");
  assert.equal(data.shots[0].description, "首镜");
  assert.equal(data.shots[1].start_ms, 1333);
  assert.equal(data.shots[1].end_ms, 3000);
  assert.throws(() =>
    readTemplate({ format: "popost-video-template", canvas: { fps: 0 }, shots: [{ frames: 40 }] }),
  );
  assert.throws(() => readScenes([0, 100, 90]));
  assert.deepEqual(readScenes([0, 1200, 3000]).shots, [
    { start_ms: 0, end_ms: 1200 },
    { start_ms: 1200, end_ms: 3000 },
  ]);
});
test("拒绝超额并发，超时后释放名额", async (t) => {
  const first = Promise.withResolvers();
  const endpoint = await start(
    t,
    createServer((req) => {
      req.resume();
      first.resolve();
    }),
  );
  const request = await client(t, {
    openmotion: { url: endpoint, token: "test" },
    limit: 1,
    timeoutMs: 600,
  });
  const pending = request("/v1/openmotion/import", base);
  await first.promise;
  assert.equal((await request("/v1/openmotion/archive", base)).status, 429);
  assert.equal((await pending).status, 504);
  assert.equal((await request("/v1/openmotion/archive", base)).status, 200);
});

test(
  "HyperFrames 成片可送入本地 Popost 提取模板",
  { skip: !process.env.STUDIO_MEDIA_TEST },
  async (t) => {
    const request = await client(t);
    const clip = await request("/v1/hyperframes/render", { ...base, duration_ms: 1500 });
    assert.equal(clip.status, 200);
    const video = Buffer.from(await clip.arrayBuffer());
    assert.equal(video.toString("ascii", 4, 8), "ftyp");
    const result = await request("/v1/popost/analyze", video, { "Content-Type": "video/mp4" });
    assert.equal(result.status, 200);
    const { template, shots } = await result.json();
    assert.equal(template.format, "popost-video-template");
    assert.equal(template.canvas.width, 1080);
    assert.equal(template.canvas.height, 1920);
    assert.equal(shots.at(-1).end_ms, 1500);
  },
);

test(
  "FireRed 能在红蓝画面交接处检测到切点",
  { skip: !process.env.STUDIO_FIRERED_TEST },
  async (t) => {
    const request = await client(t, {
      firered: { python: process.env.FIRERED_PYTHON, weights: process.env.FIRERED_WEIGHTS },
    });
    const movie = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=red:s=320x240:d=2",
      "-f",
      "lavfi",
      "-i",
      "color=blue:s=320x240:d=2",
      "-filter_complex",
      "[0:v][1:v]concat=n=2:v=1:a=0",
      "-c:v",
      "libx264",
      "-f",
      "mp4",
      "-movflags",
      "frag_keyframe+empty_moov",
      "pipe:1",
    ]);
    const result = await request("/v1/firered/analyze", movie, { "Content-Type": "video/mp4" });
    assert.equal(result.status, 200);
    const { shots } = await result.json();
    assert.equal(shots.length, 2);
    assert.ok(Math.abs(shots[1].start_ms - 2000) <= 100);
  },
);
