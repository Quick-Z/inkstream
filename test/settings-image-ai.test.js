import test from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";

setupDom();
const config = await import("../app/image-ai-config.js");
const { mountImageAI } = await import("../app/settings-image-ai.js");

test("设置页图片生成 AI：预设选项、切换服务商只替换没改过的地址和模型", async () => {
  config.clearImageAIConfig();
  document.body.innerHTML = `
    <div id="image-ai-form">
      <select id="image-ai-provider"></select>
      <p id="image-ai-hint"></p>
      <input id="image-ai-key" type="password" />
      <button id="image-ai-toggle-key" type="button">显示</button>
      <input id="image-ai-base" type="url" />
      <input id="image-ai-model" type="text" />
      <p id="image-ai-endpoint"></p>
      <button id="image-ai-test" type="button">测试连接</button>
      <button id="image-ai-save" type="button">保存</button>
      <button id="image-ai-clear" type="button">清除配置</button>
      <p id="image-ai-status"></p>
    </div>`;
  mountImageAI();
  const provider = document.getElementById("image-ai-provider");
  const base = document.getElementById("image-ai-base");
  const model = document.getElementById("image-ai-model");
  assert.deepEqual([...provider.options].map((o) => o.value), ["openai", "siliconflow", "zhipu", "custom"]);
  assert.equal(provider.value, "openai");
  assert.equal(base.value, "https://api.openai.com/v1");
  assert.equal(model.value, "gpt-image-1");
  assert.match(document.getElementById("image-ai-endpoint").textContent, /\/images\/generations/);
  provider.value = "zhipu";
  provider.dispatchEvent(new document.defaultView.Event("change", { bubbles: true }));
  assert.equal(base.value, "https://open.bigmodel.cn/api/paas/v4");
  assert.equal(model.value, "cogview-3-flash");
  assert.match(document.getElementById("image-ai-endpoint").textContent, /\/images\/edits/);
});

test("设置页 AI 配置使用两张并排的小卡片，补全使用场景标签并在商店版去除开发者版词条", async () => {
  const { readFileSync } = await import("node:fs");
  const { stripDevOnly } = await import("../store/edition.mjs");
  const html = readFileSync(new URL("../app/settings.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../app/settings-ai.css", import.meta.url), "utf8");
  assert.match(html, /class="ai-cards"/);
  assert.equal((html.match(/class="card settings-card ai-card"/g) || []).length, 2);
  assert.match(html, /id="ai-writing-title"[^>]*>写作 AI</);
  assert.match(html, /id="ai-image-title"[^>]*>图片生成 AI</);
  assert.doesNotMatch(html, /data-ai-tab|ai-tab-pane/);
  for (const tag of ["提升写作", "续写", "AI 起标题", "拟短标题", "一稿多写", "翻译", "AI 选题", "运营评论", "批量采集 AI 筛选"]) {
    assert.ok(html.includes(`<li>${tag}</li>`), `写作 AI 卡片缺少标签：${tag}`);
  }
  for (const tag of ["文生图", "图生图", "长文 AI 生成封面"]) {
    assert.ok(html.includes(`<li>${tag}</li>`), `图片生成 AI 卡片缺少标签：${tag}`);
  }
  const storeHtml = stripDevOnly(html, "app/settings.html");
  assert.doesNotMatch(storeHtml, /运营评论|批量采集 AI 筛选/);
  assert.match(storeHtml, /一稿多写.*翻译.*AI 选题/s);
  assert.match(css, /\.ai-card\s+\.ai-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
});

test("保存图片生成 AI 后提示同时说明图文生图和长文 AI 生成封面", async (t) => {
  config.clearImageAIConfig();
  const prevChrome = globalThis.chrome;
  globalThis.chrome = { permissions: { request: async () => true } };
  t.after(() => { globalThis.chrome = prevChrome; config.clearImageAIConfig(); });
  document.body.innerHTML = `
    <div id="image-ai-form">
      <select id="image-ai-provider"></select>
      <p id="image-ai-hint"></p>
      <input id="image-ai-key" type="password" />
      <button id="image-ai-toggle-key" type="button">显示</button>
      <input id="image-ai-base" type="url" />
      <input id="image-ai-model" type="text" />
      <p id="image-ai-endpoint"></p>
      <button id="image-ai-test" type="button">测试连接</button>
      <button id="image-ai-save" type="button">保存</button>
      <button id="image-ai-clear" type="button">清除配置</button>
      <p id="image-ai-status"></p>
    </div>`;
  mountImageAI();
  document.getElementById("image-ai-key").value = "sk-test";
  document.getElementById("image-ai-save").click();
  await new Promise((r) => setTimeout(r, 20));
  const status = document.getElementById("image-ai-status").textContent;
  assert.match(status, /文生图.*图生图/);
  assert.match(status, /AI 生成封面/);
});
