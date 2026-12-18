import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { createStudioServer } from "../server.mjs";
import { unzipSync, strFromU8 } from "fflate";
import { mkdir, mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { remix } from "../remix.mjs";
import { layout } from "../carousel.mjs";
import { reviewScores } from "../remix-video.mjs";
import { cli } from "../runtime.mjs";

const opts = { token: "studio-remix-tests" };

async function setup(t) {
  const server = createStudioServer(opts);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return (spec, fields = {}, auth = true) => {
    const body = new FormData();
    body.set("spec", JSON.stringify(spec));
    for (const [key, value] of Object.entries(fields)) body.set(key, new Blob([value]), "file");
    return fetch("http://127.0.0.1:" + server.address().port + "/v1/popost/remix", {
      method: "POST",
      body,
      headers: { Authorization: auth ? "Bearer " + opts.token : "" },
    });
  };
}
const carousel = {
  kind: "carousel",
  title: "光影",
  ratio: "3:4",
  pages: [
    { title: "晨光", body: "日出" },
    { title: "初夏", body: "湖面" },
  ],
};
const video = { kind: "video", title: "混剪" };

test("复刻表单超过 180 MiB 时拒收，恰好达到上限时仍读取请求体", async () => {
  const limit = 180 * 1024 * 1024;
  const job = { signal: new AbortController().signal };
  const req = {
    headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(limit) },
    async *iterator() {
      yield Buffer.from("invalid form");
    },
  };
  await assert.rejects(remix(req, job), { status: 400 });
  req.headers["content-length"] = String(limit + 1);
  await assert.rejects(remix(req, job), { status: 413 });
});

test("复刻要求服务令牌、参考片、有效页数和合法图片", async (t) => {
  const post = await setup(t);
  assert.equal((await post(video, {}, false)).status, 401);
  assert.equal((await post(video)).status, 400);
  assert.equal((await post({ ...carousel, pages: [] })).status, 400);
  assert.equal((await post({ ...carousel, accent: "red()" })).status, 400);
  assert.equal(
    (await post({ ...carousel, pages: [{ title: "a", body: "b", asset: 0 }] })).status,
    400,
  );
  assert.equal((await post(carousel, { asset0: "not an image" })).status, 400);
  assert.equal((await post(carousel, { extra: "bad" })).status, 400);
});

test("图文仅包含转义文案，画面分数不带临时路径", () => {
  const html = layout(
    { ...carousel, width: 1080, height: 1440, accent: "#123456", title: "<script>oops</script>" },
    0,
    "assets/a.jpg",
  );
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /data-layer-id="p1.title"/);
  assert.match(html, /src="\.\.\/assets\/a.jpg"/);
  const scores = reviewScores({
    composite: 0.9,
    shots: [
      { score: 0.4, at: { reference: 0.2 }, path: "secret" },
      { score: 1, reference: { from: 0.5, to: 1 } },
    ],
  });
  assert.deepEqual(scores, {
    score: 0.9,
    samples: [
      { at_ms: 200, similarity: 0.4 },
      { at_ms: 750, similarity: 1 },
    ],
  });
  assert.throws(() => reviewScores({ composite: 1, shots: [{ score: 0.4 }] }));
});

function ffmpeg(...args) {
  return execFileSync("ffmpeg", ["-v", "error", ...args, "pipe:1"], { maxBuffer: 8 * 1024 * 1024 });
}

async function unpack(t, archive) {
  assert.equal(archive.name, "project.zip");
  const dir = await mkdtemp(join(tmpdir(), "studio-remix-test-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const files = unzipSync(Buffer.from(archive.data, "base64"));
  for (const [path, data] of Object.entries(files)) {
    assert.match(path, /^[\w.-]+(?:\/[\w.-]+)*$/);
    assert.ok(!path.split("/").includes(".."));
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), data);
  }
  function render(...args) {
    execFileSync(process.execPath, [cli.popost, ...args], {
      cwd: dir,
      env: { ...process.env, HOME: dir, USERPROFILE: dir },
    });
  }
  return { files, dir, render };
}
const media = { skip: !process.env.STUDIO_MEDIA_TEST };
test("图文逐页导出，校正长文本，解压后可继续编辑并导出", media, async (t) => {
  const post = await setup(t);
  const launch = t.mock.method(chromium, "launch");
  const image = ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "testsrc=s=600x300",
    "-frames:v",
    "1",
    "-c:v",
    "png",
    "-f",
    "image2pipe",
  );
  const res = await post(
    {
      ...carousel,
      pages: [
        { ...carousel.pages[0], asset: 0 },
        { title: "长文", body: "山川日月星河".repeat(56) },
      ],
    },
    { asset0: image },
  );
  assert.equal(res.status, 200);
  const [options] = launch.mock.calls[0].arguments;
  assert.deepEqual(
    options.args,
    process.env.CONTAINER ? ["--no-sandbox", "--disable-dev-shm-usage"] : [],
  );
  assert.equal(options.env.HOME, options.env.TMPDIR);
  assert.deepEqual(Object.keys(options.env).sort(), ["HOME", "LANG", "PATH", "TMPDIR"]);
  const { files, report } = await res.json();
  assert.equal(report.corrected, true);
  assert.equal(files.length, 3);
  for (const [i, file] of files.slice(0, 2).entries()) {
    assert.equal(file.name, "page-" + (i + 1) + ".png");
    const png = Buffer.from(file.data, "base64");
    assert.equal(png.readUInt32BE(16), 1080);
    assert.equal(png.readUInt32BE(20), 1440);
  }
  const book = await unpack(t, files.at(-1));
  const path = "book/pages/p1.html";
  const html = strFromU8(book.files[path]);
  assert.match(html, /晨光/);
  assert.ok(book.files["book/assets/image-1.jpg"]);
  await writeFile(join(book.dir, path), html.replace("晨光", "余晖"));
  book.render("render", "--dir", "book");
  assert.ok((await stat(join(book.dir, "book/exports/p1.png"))).size > 2000);
});

test("复刻支持 300 秒参考片并逐帧质检，拒绝多出一帧的参考片", media, async (t) => {
  const post = await setup(t);
  const movie = (duration) =>
    ffmpeg(
      "-f",
      "lavfi",
      "-i",
      "color=blue:s=160x90:r=1:d=" + duration,
      "-c:v",
      "libx264",
      "-bf",
      "0",
      "-f",
      "mp4",
      "-movflags",
      "frag_keyframe+empty_moov",
    );
  const asset0 = movie(1);
  const invalid = await post(video, { input: movie(301), asset0 });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /300 秒/);
  const res = await post(video, { input: movie(300), asset0 });
  assert.equal(res.status, 200);
  const { files } = await res.json();
  const project = await unpack(t, files[1]);
  const review = JSON.parse(strFromU8(project.files["review.json"]));
  assert.equal(review.frame_ssim.length, 300 * review.fps);
  assert.ok(review.frame_ssim.every(Number.isFinite));
});

test("视频原生填充混合素材，循环短片并逐镜比较，ZIP 再渲染", media, async (t) => {
  const post = await setup(t);
  const mp4 = [
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-f",
    "mp4",
    "-movflags",
    "frag_keyframe+empty_moov",
  ];
  const input = ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "color=red:s=320x240:d=1",
    "-f",
    "lavfi",
    "-i",
    "color=blue:s=320x240:d=1",
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0",
    ...mp4,
  );
  const short = ffmpeg("-f", "lavfi", "-i", "testsrc=s=320x240:d=0.32", ...mp4);
  const image = ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "color=green:s=320x240:d=0.2",
    "-frames:v",
    "1",
    "-c:v",
    "png",
    "-f",
    "image2pipe",
  );
  const res = await post(video, { input, asset0: image, asset1: short });
  assert.equal(res.status, 200);
  const { files, report } = await res.json();
  assert.equal(report.corrected, true);
  assert.ok(report.samples.length >= 1);
  assert.equal(files.length, 2);
  assert.equal(files[0].name, "video.mp4");
  assert.equal(Buffer.from(files[0].data, "base64").toString("ascii", 4, 8), "ftyp");
  const project = await unpack(t, files[1]);
  assert.ok(!project.files["input.mp4"]);
  assert.equal(JSON.parse(strFromU8(project.files["review.json"])).frame_ssim.length, 50);
  const timeline = JSON.parse(strFromU8(project.files["project/video.json"]));
  assert.equal(timeline.segments.length, 2);
  assert.deepEqual(timeline.materials.map((m) => m.kind).sort(), ["image", "video"]);
  project.render(
    "video",
    "render",
    "project",
    "--out",
    "again.mp4",
    "--cloud",
    "off",
    "--pages",
    "1",
  );
  assert.ok((await stat(join(project.dir, "again.mp4"))).size > 3000);
});
