/** 备份导入的清洗规则（app/backup-schema.js）：导入的是不可信文件，这些规则挡的是坏数据和注入 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";

setupDom();
const b = await import("../app/backup-schema.js");
const NOW = 1_800_000_000_000;

test("isSafeId / clampStamp", () => {
  assert.equal(b.isSafeId("abc_DEF-1"), true);
  assert.equal(b.isSafeId("../x"), false);
  assert.equal(b.isSafeId("a".repeat(65)), false);
  assert.equal(b.clampStamp("x", NOW), 0);
  assert.equal(b.clampStamp(NOW + 999, NOW), NOW);
  assert.equal(b.clampStamp(123, NOW), 123);
});

test("cover / 图片 dataUrl 只收 data:image", () => {
  assert.equal(b.isSafeCover("data:image/png;base64,AAAA"), true);
  assert.equal(b.isSafeCover("data:image/svg+xml;base64,AAAA"), false);
  assert.equal(b.isSafeCover("javascript:alert(1)"), false);
  assert.equal(b.isSafeImageDataUrl("data:image/svg+xml;base64,AAAA"), true);
  assert.equal(b.isSafeImageDataUrl("data:text/html;base64,AAAA"), false);
});

test("cleanFileName / cleanMime", () => {
  assert.equal(b.cleanFileName("../../etc/passwd"), "etcpasswd");
  assert.equal(b.cleanFileName("图 片 1.png"), "图片1.png");
  assert.equal(b.cleanFileName("", "fallback"), "fallback");
  assert.equal(b.cleanFileName("a..b.png"), "a.b.png");
});

test("cleanDoc", () => {
  assert.equal(b.cleanDoc("article", null, NOW), null);
  const d = b.cleanDoc("article", { title: 5, updatedAt: NOW * 2, cover: "http://x" }, NOW);
  assert.deepEqual(d, { title: "5", updatedAt: NOW, cover: null });
  const c = b.cleanDoc("collect", { url: "javascript:x", platform: "<b>", cover: "bad" }, NOW);
  assert.deepEqual(c, { url: "", platform: "generic", cover: "" });
});

test("cleanMediaList", () => {
  const out = b.cleanMediaList([
    { dataUrl: "data:text/html;base64,AA" },
    { dataUrl: "data:image/png;base64,AA", filename: "a b.png", url: "javascript:x" },
    "not an object"
  ]);
  assert.deepEqual(out, [{ dataUrl: "data:image/png;base64,AA", filename: "ab.png", url: "" }]);
  assert.deepEqual(b.cleanMediaList("x"), []);
});

test("cleanIndexEntry / cleanTrashList", () => {
  assert.equal(b.cleanIndexEntry({ id: "../x" }, NOW), null);
  assert.deepEqual(b.cleanIndexEntry({ id: "a1", title: "t", nested: { x: 1 }, "bad-key": 1, updatedAt: NOW * 2, url: "ftp://x" }, NOW), {
    id: "a1",
    title: "t",
    updatedAt: NOW,
    url: ""
  });
  const trash = b.cleanTrashList([{ id: "a" }, { id: "a" }, { id: "b", deletedAt: 5, pos: -3 }], NOW);
  assert.deepEqual(trash, [
    { id: "a", deletedAt: NOW },
    { id: "b", pos: 0, deletedAt: 5 }
  ]);
});
