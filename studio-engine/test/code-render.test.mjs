import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCodeSpec, buildCodeProject } from "../code-render.mjs";

test("代码渲染参数校验与安全拦截", () => {
  const ok = validateCodeSpec({
    ratio: "16:9",
    duration_ms: 5000,
    html: '<div id="box">地球脉动</div>',
    css: "#box{color:#fff}",
    script: 'timeline.from("#box",{opacity:0,duration:1},0);',
  });
  assert.equal(ok.fps, 30);
  assert.equal(ok.duration_ms, 5000);

  for (const bad of [
    { duration_ms: 500, html: "<div>x</div>" },
    { duration_ms: 61000, html: "<div>x</div>" },
    { duration_ms: 3000, ratio: "4:3", html: "<div>x</div>" },
    { duration_ms: 3000, html: "" },
    { duration_ms: 3000, html: "<div></div><script>alert(1)</script>" },
    { duration_ms: 3000, html: "<iframe src='x'></iframe>" },
    { duration_ms: 3000, html: "<div>x</div>", css: "</style><script>x</script>" },
    { duration_ms: 3000, html: "<div>x</div>", css: "@import url('https://evil.test');" },
    { duration_ms: 3000, html: "<div>x</div>", script: "</script><script>x</script>" },
  ]) {
    assert.throws(() => validateCodeSpec(bad));
  }
});

test("buildCodeProject 注入严格 CSP、素材映射与时间线兜底", () => {
  const spec = validateCodeSpec({
    ratio: "16:9",
    duration_ms: 4000,
    html: '<img id="bg" src="assets/media/hero.jpg"><h1>极寒雪峰</h1>',
    css: "#bg{width:100%;height:100%;object-fit:cover}",
    script: 'timeline.from("h1",{y:40,opacity:0,duration:1},0);',
    title: "雪山开篇",
  });
  const files = buildCodeProject(spec, { hero: "assets/media/hero.jpg" });
  const html = files["index.html"].toString("utf8");
  assert.ok(files["assets/gsap.min.js"]?.length > 1000);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /data-width="1920" data-height="1080" data-duration="4"/);
  assert.match(html, /"hero":"assets\/media\/hero\.jpg"/);
  assert.match(html, /window\.__timelines\.studio/);
});
