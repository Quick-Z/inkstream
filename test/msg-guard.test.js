import { test } from "node:test";
import assert from "node:assert/strict";

const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
globalThis.chrome = { runtime: { id: EXT_ID, getURL: (p = "") => `chrome-extension://${EXT_ID}/${p}` } };
const g = await import("../shared/msg-guard.js");

test("isFromExtensionPage：只认扩展自己的页面", () => {
  const base = `chrome-extension://${EXT_ID}/`;
  assert.equal(g.isFromExtensionPage({ id: EXT_ID, url: base + "app/editor.html", origin: `chrome-extension://${EXT_ID}` }), true);
  assert.equal(g.isFromExtensionPage({ id: EXT_ID, url: base + "app/editor.html" }), true);
  assert.equal(g.isFromExtensionPage({ id: "other", url: base + "app/editor.html" }), false);
  assert.equal(g.isFromExtensionPage({ id: EXT_ID, url: "https://juejin.cn/" }), false);
  assert.equal(g.isFromExtensionPage({ id: EXT_ID, url: base + "x", origin: "https://evil.com" }), false);
  assert.equal(g.isFromExtensionPage(null), false);
});

test("isFromContentScript：只认顶层框架的网页", () => {
  assert.equal(g.isFromContentScript({ id: EXT_ID, tab: { id: 3 }, frameId: 0, url: "https://juejin.cn/editor" }), true);
  assert.equal(g.isFromContentScript({ id: EXT_ID, tab: { id: 3 }, frameId: 2, url: "https://juejin.cn/editor" }), false);
  assert.equal(g.isFromContentScript({ id: EXT_ID, url: "https://juejin.cn/editor" }), false);
  assert.equal(g.isFromContentScript({ id: EXT_ID, tab: { id: 3 }, url: `chrome-extension://${EXT_ID}/x` }), false);
  assert.equal(g.isFromContentScript({ id: "other", tab: { id: 3 }, url: "https://juejin.cn/" }), false);
});

test("randomKey：32 位十六进制、每次不同", () => {
  const a = g.randomKey();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, g.randomKey());
});

test("safeNavigateUrl：只放行该平台自己的 https 域名", () => {
  assert.equal(g.safeNavigateUrl("x", "https://x.com/compose/post"), "https://x.com/compose/post");
  assert.equal(g.safeNavigateUrl("x", "https://mobile.twitter.com/a"), "https://mobile.twitter.com/a");
  assert.equal(g.safeNavigateUrl("x", "http://x.com/"), "");
  assert.equal(g.safeNavigateUrl("x", "https://x.com.evil.com/"), "");
  assert.equal(g.safeNavigateUrl("x", "https://evilx.com/"), "");
  assert.equal(g.safeNavigateUrl("x", "https://user:pw@x.com/"), "");
  assert.equal(g.safeNavigateUrl("x", "javascript:alert(1)"), "");
  assert.equal(g.safeNavigateUrl("unknown", "https://x.com/"), "");
  assert.equal(g.safeNavigateUrl("x", "not a url"), "");
});

test("clampWaitMs：默认 1.5 秒，封顶 15 秒", () => {
  assert.equal(g.clampWaitMs(undefined), 1500);
  assert.equal(g.clampWaitMs(-5), 1500);
  assert.equal(g.clampWaitMs("abc"), 1500);
  assert.equal(g.clampWaitMs(800.4), 800);
  assert.equal(g.clampWaitMs(999999), 15000);
});

test("cleanProgressInfo：只留已知字段、截短、去控制字符", () => {
  assert.equal(g.cleanProgressInfo(null), null);
  assert.deepEqual(
    g.cleanProgressInfo({ stage: "x".repeat(40), current: "2", total: 5, ratio: null, text: "a\nb" + "c".repeat(60), evil: 1 }),
    { stage: "x".repeat(24), current: 2, total: 5, text: "a b" + "c".repeat(37) }
  );
});
