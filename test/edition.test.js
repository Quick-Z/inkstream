import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stripDevOnly, checkMarkers, storeManifest, STORE_FORBIDDEN } from "../store/edition.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function files(dir) {
  const out = [];
  for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name !== "vendor") out.push(...files(rel));
    } else if (/\.(m?js|html|css)$/.test(ent.name)) out.push(rel);
  }
  return out;
}

const SOURCES = ["background.js", ...files("app"), ...files("shared"), ...files("content")];

test("商店版：去掉 @dev-only 后，包里不再有 YouTube 下载的代码", () => {
  let blocks = 0;
  for (const rel of SOURCES) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    blocks += checkMarkers(text, rel);
    const out = stripDevOnly(text, rel);
    for (const word of STORE_FORBIDDEN) assert.ok(!out.includes(word), `${rel} 在商店版里还有「${word}」，要放进 @dev-only 标记里`);
  }
  assert.ok(blocks >= 5, "YouTube 下载的标记不见了");
});

test("标记写法：JS 和 HTML 两种都能删，没配对就报错", () => {
  assert.equal(stripDevOnly('a /* @dev-only */ "YouTube" /* @end-dev-only */ b'), "a  b");
  assert.equal(stripDevOnly("x<!-- @dev-only -->YouTube、<!-- @end-dev-only -->y"), "xy");
  assert.equal(stripDevOnly("f();\n  /* @dev-only：说明 */\n  g();\n  /* @end-dev-only */\nh();"), "f();\n\nh();");
  assert.throws(() => stripDevOnly("/* @dev-only */ 没有结束"));
});

test("商店版 manifest：不带 key，去掉 YouTube 下载权限，视频发布的权限保留", () => {
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const m = storeManifest({ ...src, key: "abc" });
  assert.ok(!("key" in m));
  const text = JSON.stringify(m);
  assert.ok(!/youtu\.be|googlevideo|ytimg/.test(text));
  assert.ok(m.host_permissions.includes("https://*.youtube.com/*"));
  const adapter = m.content_scripts.find((c) => c.js.includes("content/adapter.js"));
  assert.ok(adapter.matches.includes("https://studio.youtube.com/*"));
  const collector = m.content_scripts.find((c) => c.js.includes("content/collector.js"));
  assert.ok(!collector.matches.some((u) => /youtube/.test(u)));
});
