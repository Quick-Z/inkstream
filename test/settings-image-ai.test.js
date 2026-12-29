import test from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";

setupDom();
const config = await import("../app/image-ai-config.js");
const { mountImageAI, mountAITabs } = await import("../app/settings-image-ai.js");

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

test("AI 配置页用标签页切换写作 AI 和图片生成 AI，只展开当前一块", () => {
  localStorage.removeItem("inkstream:ai-tab");
  document.body.innerHTML = `
    <div class="ai-tabs">
      <button type="button" role="tab" data-ai-tab="writing" aria-selected="true">写作 AI</button>
      <button type="button" role="tab" data-ai-tab="image" aria-selected="false">图片生成 AI</button>
    </div>
    <div data-ai-pane="writing">写作表单</div>
    <div data-ai-pane="image" hidden>图片表单</div>`;
  mountAITabs();
  const tabs = [...document.querySelectorAll("[data-ai-tab]")];
  const panes = [...document.querySelectorAll("[data-ai-pane]")];
  assert.equal(panes[0].hidden, false);
  assert.equal(panes[1].hidden, true);
  tabs[1].click();
  assert.equal(panes[0].hidden, true);
  assert.equal(panes[1].hidden, false);
  assert.equal(tabs[1].getAttribute("aria-selected"), "true");
  assert.equal(localStorage.getItem("inkstream:ai-tab"), "image");
  tabs[1].dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  assert.equal(panes[0].hidden, false);
  assert.equal(document.activeElement, tabs[0]);
  localStorage.removeItem("inkstream:ai-tab");
});
