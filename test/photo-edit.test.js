import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupDom } from "./helpers/dom.js";
import { photoPreview, initPhotoPreview } from "../app/photo-preview.js";
import { pickLibraryImages } from "../app/photo-library.js";

setupDom();
const source = { title: "题".repeat(21), body: "正文", images: Array.from({ length: 12 }, (_, i) => ({ id: String(i), dataUrl: "data:image/png;base64,QQ==" })) };

test("原稿预览复用平台截断规则，保留原始文字和选图", () => {
  for (const id of ["xhs", "wechat_photo"]) {
    const view = photoPreview(source, id);
    assert.equal(view.title.length, 20);
    assert.equal(view.titleOver, 1);
    assert.match(view.note, /预览已截断/);
  }
  assert.match(photoPreview(source, "watcha").titleCount, /21 \/ 32/);
  assert.match(photoPreview(source, "reddit").titleCount, /21 \/ 300/);
  assert.deepEqual(photoPreview(source, "reddit").images, []);
  for (const [id, limit] of Object.entries({ instagram: 10, facebook: 10, juejin_pin: 9, x: 4 })) {
    const view = photoPreview(source, id);
    assert.equal(view.title, "");
    assert.equal(view.text, `${source.title}\n\n正文`);
    assert.equal(view.images.length, limit);
  }
  const x = photoPreview({ ...source, title: "", body: "字".repeat(141) }, "x");
  assert.equal(x.bodyOver, 2);
  assert.equal(x.text.length, 140);
  assert.equal(source.images.length, 12);
  assert.equal(source.title.length, 21);
});

test("标题规则按需展开，切换预览更新计数、文字和图片", () => {
  document.body.innerHTML = readFileSync(new URL("../app/photo.html", import.meta.url), "utf8");
  const els = Object.fromEntries([...document.querySelectorAll("[id]")].map(el => [el.id.replace(/-(\w)/g, (_, c) => c.toUpperCase()), el]));
  const paint = initPhotoPreview(els, [{ id: "xhs", name: "小红书" }, { id: "reddit", name: "Reddit" }]);
  paint(source);
  assert.ok(els.titleNote.hidden);
  els.titleRules.click();
  assert.match(els.titleNote.textContent, /Reddit：最多 300 字/);
  assert.match(els.titleCount.textContent, /超出 1 字/);
  assert.ok(els.noteCover.querySelector("img"));
  els.previewSub.value = "reddit";
  paint(source);
  assert.ok(els.noteCover.hidden);
  assert.equal(els.noteTitle.textContent, source.title);
  assert.equal(els.titleCount.textContent, "Reddit · 21 / 300");
  document.body.replaceChildren();
});

test("主动打开素材库，过滤远程图片，按选择顺序返回并限制张数", async () => {
  const assets = [{ dataUrl: "https://example.org/a.jpg" }, ...source.images.slice(0, 3)];
  const result = pickLibraryImages(2, async key => key === "collect-index" ? [{ id: "a", imageCount: 4 }] : assets);
  await new Promise(resolve => setImmediate(resolve));
  const buttons = document.querySelectorAll(".photo-library-grid button");
  assert.equal(buttons.length, 3);
  buttons[2].click();
  buttons[0].click();
  assert.ok(buttons[1].disabled);
  document.querySelector('[data-id="add"]').click();
  assert.deepEqual(await result, [assets[3], assets[1]]);
  assert.equal(document.querySelector(".photo-library"), null);
});

test("切换素材忽略上次迟到的读取，取消不插图", async () => {
  let finish;
  const slow = new Promise(resolve => { finish = resolve; });
  const result = pickLibraryImages(1, async key => {
    if (key === "collect-index") return ["a", "b"].map(id => ({ id, imageCount: 1 }));
    return key === "collect-images:a" ? slow : [{ ...source.images[0], filename: "b.png" }];
  });
  await new Promise(resolve => setImmediate(resolve));
  const select = document.querySelector(".photo-library select");
  select.value = "b";
  select.dispatchEvent(new document.defaultView.Event("change"));
  finish([{ ...source.images[0], filename: "a.png" }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.querySelector(".photo-library-grid img").alt, "b.png");
  document.querySelector(".photo-library-grid button").click();
  document.querySelector('[data-id="cancel"]').click();
  assert.deepEqual(await result, []);
});
