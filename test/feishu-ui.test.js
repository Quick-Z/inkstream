/** 飞书页面采集按钮与图标 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { hasPlatformIcon, platformIcon } from "../shared/brand-icons.js";
import { ENTRIES } from "../app/entries.js";

const ROOT = new URL("../", import.meta.url);

test("飞书有官方图标资源，采集模块能渲染出来", () => {
  assert.ok(hasPlatformIcon("feishu"));
  assert.ok(existsSync(new URL("assets/plat/feishu.png", ROOT)));
  assert.match(platformIcon("feishu", 18), /assets\/plat\/feishu\.png/);
  const collect = ENTRIES.find((e) => e.key === "collect");
  assert.ok(collect && collect.plats.includes("feishu"));
});

test("飞书页面会注入页面采集按钮，脚本里也有飞书的定位和地址规则", () => {
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", ROOT), "utf8"));
  const inline = manifest.content_scripts.find((cs) => (cs.js || []).includes("content/inline-buttons.js"));
  assert.ok(inline, "manifest 里没有 inline-buttons 内容脚本");
  assert.ok(inline.matches.includes("https://*.feishu.cn/*"));
  const code = readFileSync(new URL("content/inline-buttons.js", ROOT), "utf8");
  assert.match(code, /return "feishu"/);
  assert.match(code, /feishuDocUrl/);
  assert.match(code, /fixed: true/);
});
