import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { photo, popost } from "./remix-media.mjs";
import { invalid, failure, executable, missing } from "./runtime.mjs";

function escape(s = "") {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// 每层单独可选，HTML 中无脚本，图片只引用本工程已重新编码的文件。
export function layout(spec, i, image) {
  const { width, height, accent, pages, title } = spec;
  const page = pages[i],
    id = "p" + (i + 1);
  const wide = width > height;
  const imageBox = wide
    ? "left:54%;right:5%;top:15%;height:76%"
    : "left:7%;right:7%;top:12%;height:37%";
  const copyBox = image
    ? wide
      ? "left:5%;right:50%;top:15%"
      : "left:7%;right:7%;top:53%"
    : "left:7%;right:7%;top:14%";
  const cur = String(i + 1).padStart(2, "0");
  const count = String(pages.length).padStart(2, "0");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
.post{position:relative;width:${width}px;height:${height}px;overflow:hidden;
background:linear-gradient(130deg,${accent}26,transparent 55%),#10141f;color:#f8fafc;
font-family:"Noto Sans CJK SC","Microsoft Yahei",sans-serif}
.brand,.number,.photo,.copy,.bar{position:absolute}
.brand,.number{top:5%;font-size:30px;font-weight:600;line-height:1.4}
.brand{left:${wide ? 5 : 7}%;max-width:68%;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.number{right:${wide ? 5 : 7}%;font-family:monospace}
.photo{${imageBox};border-radius:26px;overflow:hidden}
.photo img{width:100%;height:100%;object-fit:cover}
.copy{${copyBox};bottom:9%;display:flex;flex-direction:column;justify-content:center;
white-space:pre-wrap;overflow-wrap:anywhere}
h1,p{flex-shrink:0;width:100%}
h1{font-size:${image ? 90 : 116}px;line-height:1.2;font-weight:900;letter-spacing:-.035em;text-wrap:balance}
p{font-size:${image ? 42 : 50}px;line-height:1.5;margin-top:32px;color:#dce3ed}
.bar{left:${wide ? 5 : 7}%;right:${wide ? 5 : 7}%;bottom:5%;height:7px;background:#ffffff22}
.bar i{display:block;height:100%;width:${((i + 1) / pages.length) * 100}%;background:${accent}}
</style></head><body><div class="post" data-canvas-width="${width}" data-canvas-height="${height}">
<div data-layer-id="${id}.brand" class="brand"><span data-slot>${escape(title)}</span></div>
<div data-layer-id="${id}.index" class="number"><span data-slot>${cur} / ${count}</span></div>
${image ? `<div class="photo" data-layer-id="${id}.photo"><img src="../${image}" alt=""></div>` : ""}
<div class="copy"><h1 data-layer-id="${id}.title"><span data-slot>${escape(page.title)}</span></h1>
${page.body ? `<p data-layer-id="${id}.body"><span data-slot>${escape(page.body)}</span></p>` : ""}</div>
<div class="bar" data-layer-id="${id}.progress"><i></i></div>
</div></body></html>`;
}

// 居中排版的文本可能同时向上下两端溢出，用实际边界判断而非只看 scrollHeight。
function measure() {
  const copy = document.querySelector(".copy");
  const { top, bottom } = copy.getBoundingClientRect();
  const lines = [...copy.children];
  const overflow = () =>
    lines.some((el) => {
      const r = el.getBoundingClientRect();
      return r.top < top - 1 || r.bottom > bottom + 1 || el.scrollWidth > el.clientWidth + 1;
    });
  let adjusted = false;
  for (let step = 0; step < 40 && overflow(); step++) {
    adjusted = true;
    for (const el of lines) {
      const min = el.tagName === "H1" ? 34 : 24;
      el.style.fontSize = Math.max(min, parseFloat(getComputedStyle(el).fontSize) * 0.93) + "px";
    }
  }
  return {
    adjusted,
    overflow: overflow(),
    html: "<!doctype html>" + document.documentElement.outerHTML,
  };
}

async function checkPages(job, paths) {
  const executablePath =
    process.env.PUPPETEER_EXECUTABLE_PATH ||
    (await executable("chromium")) ||
    (await executable("google-chrome"));
  if (!executablePath) throw missing("Chromium");
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: process.env.CONTAINER ? ["--no-sandbox", "--disable-dev-shm-usage"] : [],
    env: { HOME: job.dir, PATH: process.env.PATH, LANG: "C.UTF-8", TMPDIR: job.dir },
  });
  const close = () => browser.close().catch(() => {});
  job.signal.addEventListener("abort", close, { once: true });
  let corrected = false;
  try {
    const tab = await browser.newPage({ javaScriptEnabled: false });
    await tab.route(/^https?:/, (r) => r.abort());
    for (const path of paths) {
      job.signal.throwIfAborted();
      const file = join(job.dir, path);
      await tab.goto(pathToFileURL(file).href);
      const result = await tab.evaluate(measure);
      if (result.overflow) throw invalid("本页文字过多，请拆成多页或减少换行");
      if (result.adjusted) {
        corrected = true;
        await writeFile(file, result.html);
      }
    }
  } finally {
    job.signal.removeEventListener("abort", close);
    await close();
  }
  return corrected;
}

export async function renderCarousel(job, spec, assets) {
  const { width, height, pages } = spec;
  await popost(
    job,
    "init",
    "--dir",
    "book",
    "--brief",
    "HyperStudio",
    "--width",
    String(width),
    "--height",
    String(height),
  );
  const manifestPath = join(job.dir, "book/social-studio-project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.brief = spec.title;
  const paths = [],
    images = [],
    files = [];
  await mkdir(join(job.dir, "book/assets"), { recursive: true });
  for (const [i, source] of assets.entries()) {
    const file = "assets/image-" + (i + 1) + ".jpg";
    await photo(job, source, "book/" + file);
    images.push(file);
  }
  manifest.pages = [];
  for (const [i, page] of pages.entries()) {
    const id = "p" + (i + 1);
    const htmlPath = "pages/" + id + ".html";
    const file = "book/" + htmlPath;
    paths.push(file);
    manifest.pages.push({ id, name: page.title, htmlPath, width, height });
    await writeFile(join(job.dir, file), layout(spec, i, images[page.asset]));
    files.push({
      name: "page-" + (i + 1) + ".png",
      path: "book/exports/" + id + ".png",
      mime: "image/png",
    });
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  const corrected = await checkPages(job, paths);
  await popost(job, "render", "--dir", "book");
  for (const file of files) {
    const bytes = await readFile(join(job.dir, file.path));
    if (bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height)
      throw failure("图文画幅校验");
  }
  const summary =
    pages.length +
    " 页 · " +
    width +
    " × " +
    height +
    " · 排版检查通过" +
    (corrected ? " · 已缩小溢出文字" : "");
  return {
    files,
    paths: [
      ...paths,
      ...images.map((s) => "book/" + s),
      "book/social-studio-project.json",
      "book/design.md",
    ],
    report: { summary, corrected, samples: [] },
  };
}
