import test from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";

setupDom();
const imageAI = await import("../app/image-ai-config.js");
const { openPhotoAIDialog } = await import("../app/photo-ai.js");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resetBody() {
  document.body.innerHTML = "";
}

test("文生图弹窗：写提示词生成图片并追加到图文", async (t) => {
  resetBody();
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "img-1" });
  let request = null;
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; imageAI.clearImageAIConfig(); resetBody(); });
  globalThis.fetch = async (url, init) => {
    request = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ data: [{ b64_json: "QUJD" }] }), { status: 200 });
  };
  const added = [];
  openPhotoAIDialog({
    mode: "text", getImages: () => [],
    addImage: async (img) => { added.push(img); return 1; },
    toast: () => {}
  });
  await sleep(10);
  const prompt = document.querySelector(".ai-image-prompt");
  assert.ok(prompt);
  prompt.value = "一只橘猫";
  prompt.dispatchEvent(new document.defaultView.Event("input", { bubbles: true }));
  document.querySelector('.modal-actions [data-id="generate"]').click();
  await sleep(30);
  assert.equal(request.url, "https://img.example/v1/images/generations");
  assert.equal(request.body.prompt, "一只橘猫");
  assert.equal(added.length, 1);
  assert.equal(added[0].dataUrl, "data:image/png;base64,QUJD");
  assert.equal(document.querySelectorAll(".modal-mask").length, 0);
});

test("图生图弹窗：选参考图后走 /images/edits", async (t) => {
  resetBody();
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "img-edit-1" });
  let request = null;
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; imageAI.clearImageAIConfig(); resetBody(); });
  globalThis.fetch = async (url, init) => {
    request = { url, body: init.body };
    return new Response(JSON.stringify({ data: [{ b64_json: "REVG" }] }), { status: 200 });
  };
  const images = [
    { id: "a", dataUrl: "data:image/png;base64,QUJD", filename: "a.png" },
    { id: "b", dataUrl: "data:image/png;base64,QUJD", filename: "b.png" }
  ];
  const added = [];
  openPhotoAIDialog({
    mode: "image", getImages: () => images,
    addImage: async (img) => { added.push(img); return 2; },
    toast: () => {}
  });
  await sleep(10);
  const refs = document.querySelectorAll(".ai-ref");
  assert.equal(refs.length, 2);
  refs[1].click();
  assert.equal(refs[1].getAttribute("aria-checked"), "true");
  const prompt = document.querySelector(".ai-image-prompt");
  prompt.value = "换成夜景";
  prompt.dispatchEvent(new document.defaultView.Event("input", { bubbles: true }));
  document.querySelector('.modal-actions [data-id="generate"]').click();
  await sleep(30);
  assert.equal(request.url, "https://img.example/v1/images/edits");
  assert.ok(request.body instanceof FormData);
  assert.equal(request.body.get("prompt"), "换成夜景");
  assert.ok(request.body.get("image") instanceof File);
  assert.equal(added[0].dataUrl, "data:image/png;base64,REVG");
});

test("未配置图片生成 AI 或没有参考图时给出提示，不打开弹窗", () => {
  resetBody();
  imageAI.clearImageAIConfig();
  const tips = [];
  openPhotoAIDialog({ mode: "text", getImages: () => [], addImage: async () => 1, toast: (m) => tips.push(m) });
  assert.match(tips[0], /图片生成 AI/);
  assert.equal(document.querySelectorAll(".modal-mask").length, 0);
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "m" });
  openPhotoAIDialog({ mode: "image", getImages: () => [], addImage: async () => 1, toast: (m) => tips.push(m) });
  assert.match(tips.at(-1), /先往图文里加一张图片/);
  imageAI.clearImageAIConfig();
});
