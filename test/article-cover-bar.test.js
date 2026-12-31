import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupDom } from "./helpers/dom.js";

setupDom();
const {
  articleCoverPayload,
  renderArticleCoverBar,
  renderPushCoverPreview
} = await import("../app/article-cover-bar.js");

const SAMPLE_COVER = "data:image/jpeg;base64,Q09WRVI=";
const OTHER_COVER = "data:image/png;base64,T1RIRVI=";

test("长文封面条：未设封面时隐藏，设置封面后展示缩略图与预览/更换/清除操作", () => {
  document.body.innerHTML = '<div id="article-cover-bar" hidden></div>';
  const host = document.getElementById("article-cover-bar");

  renderArticleCoverBar(host, "");
  assert.equal(host.hidden, true);
  assert.equal(host.children.length, 0);

  let replaced = 0;
  let aiOpened = 0;
  let cleared = 0;
  renderArticleCoverBar(host, SAMPLE_COVER, {
    onReplace: () => { replaced += 1; },
    onAiCover: () => { aiOpened += 1; },
    onClear: () => { cleared += 1; }
  });
  assert.equal(host.hidden, false);
  const thumb = host.querySelector(".article-cover-thumb");
  assert.ok(thumb);
  assert.equal(thumb.src, SAMPLE_COVER);

  host.querySelector('[data-cover-act="preview"]').click();
  const modalImg = document.querySelector(".article-cover-preview-modal img");
  assert.ok(modalImg, "点击预览应弹出大图预览弹窗");
  assert.equal(modalImg.src, SAMPLE_COVER);
  document.querySelector('.article-cover-preview-modal [data-id="close"]').click();

  host.querySelector('[data-cover-act="replace"]').click();
  host.querySelector('[data-cover-act="ai"]').click();
  host.querySelector('[data-cover-act="clear"]').click();
  assert.equal(replaced, 1);
  assert.equal(aiOpened, 1);
  assert.equal(cleared, 1);
});

test("长文封面条：切换文稿或清除封面时不残留旧封面，推送载荷同步更新", () => {
  document.body.innerHTML = '<div id="article-cover-bar" hidden></div>';
  const host = document.getElementById("article-cover-bar");

  renderArticleCoverBar(host, SAMPLE_COVER);
  assert.equal(host.querySelector(".article-cover-thumb").src, SAMPLE_COVER);
  assert.deepEqual(articleCoverPayload({ cover: SAMPLE_COVER }), {
    filename: "article-cover.png",
    dataUrl: SAMPLE_COVER
  });

  renderArticleCoverBar(host, OTHER_COVER);
  assert.equal(host.querySelector(".article-cover-thumb").src, OTHER_COVER);

  renderArticleCoverBar(host, "");
  assert.equal(host.hidden, true);
  assert.equal(host.querySelector(".article-cover-thumb"), null);
  assert.equal(articleCoverPayload({ cover: "" }), null);
  assert.equal(articleCoverPayload({ cover: "https://evil.example/a.png" }), null);
});

test("推送面板封面预览条与长文页容器：有封面时展示缩略图，无封面时隐藏", () => {
  const html = readFileSync(new URL("../app/editor.html", import.meta.url), "utf8");
  assert.match(html, /id="article-cover-bar"/);

  document.body.innerHTML = '<div id="push-cover" hidden></div>';
  const host = document.getElementById("push-cover");
  renderPushCoverPreview(host, "");
  assert.equal(host.hidden, true);
  renderPushCoverPreview(host, SAMPLE_COVER);
  assert.equal(host.hidden, false);
  assert.equal(host.querySelector("img").src, SAMPLE_COVER);
  assert.match(host.textContent, /文章封面/);
});
