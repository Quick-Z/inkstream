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

test("文生图弹窗：先在弹窗内预览生成结果，点击采用后才追加到图文", async (t) => {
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
  assert.equal(added.length, 0, "未点击采用前不能直接写入图文");
  assert.equal(document.querySelectorAll(".modal-mask").length, 1, "预览态弹窗应保持打开");
  const previewImg = document.querySelector(".ai-image-preview img");
  assert.ok(previewImg);
  assert.equal(previewImg.src, "data:image/png;base64,QUJD");
  document.querySelector('.modal-actions [data-id="apply"]').click();
  await sleep(20);
  assert.equal(added.length, 1);
  assert.equal(added[0].dataUrl, "data:image/png;base64,QUJD");
  assert.equal(document.querySelectorAll(".modal-mask").length, 0);
});

test("图生图弹窗：选参考图后走 /images/edits，支持预览后改词重生成再采用", async (t) => {
  resetBody();
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "img-edit-1" });
  const requests = [];
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; imageAI.clearImageAIConfig(); resetBody(); });
  globalThis.fetch = async (url, init) => {
    requests.push({ url, body: init.body });
    const b64 = requests.length === 1 ? "REVG" : "R0hJ";
    return new Response(JSON.stringify({ data: [{ b64_json: b64 }] }), { status: 200 });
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
  assert.equal(requests[0].url, "https://img.example/v1/images/edits");
  assert.ok(requests[0].body instanceof FormData);
  assert.equal(requests[0].body.get("prompt"), "换成夜景");
  assert.ok(requests[0].body.get("image") instanceof File);
  assert.equal(added.length, 0);
  assert.equal(prompt.value, "换成夜景", "预览后仍保留原提示词供微调");
  prompt.value = "换成雨夜霓虹";
  document.querySelector('.modal-actions [data-id="generate"]').click();
  await sleep(30);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.get("prompt"), "换成雨夜霓虹");
  document.querySelector('.modal-actions [data-id="apply"]').click();
  await sleep(20);
  assert.equal(added.length, 1);
  assert.equal(added[0].dataUrl, "data:image/png;base64,R0hJ");
});

test("文生图弹窗：生成中点击取消生成，中止请求、不写入且保留提示词", async (t) => {
  resetBody();
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "img-1" });
  const original = globalThis.fetch;
  let aborted = false;
  t.after(() => { globalThis.fetch = original; imageAI.clearImageAIConfig(); resetBody(); });
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => {
      aborted = true;
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    });
  });
  const added = [];
  openPhotoAIDialog({
    mode: "text", getImages: () => [],
    addImage: async (img) => { added.push(img); return 1; },
    toast: () => {}
  });
  await sleep(10);
  const prompt = document.querySelector(".ai-image-prompt");
  prompt.value = "傍晚灯塔";
  document.querySelector('.modal-actions [data-id="generate"]').click();
  await sleep(15);
  const stopBtn = document.querySelector('.modal-actions [data-id="stop"]');
  assert.ok(stopBtn && !stopBtn.hidden, "生成中必须展示可点击的取消生成按钮");
  stopBtn.click();
  await sleep(20);
  assert.equal(aborted, true);
  assert.equal(added.length, 0);
  assert.equal(prompt.value, "傍晚灯塔");
  assert.match(document.querySelector(".ai-image-status").textContent, /已取消/);
});

test("未配置图片生成 AI 时给出带去配置动作的提示，没有参考图时不打开弹窗", () => {
  resetBody();
  imageAI.clearImageAIConfig();
  const tips = [];
  let openedSettings = 0;
  openPhotoAIDialog({
    mode: "text", getImages: () => [], addImage: async () => 1,
    toast: (m, opts) => tips.push({ m, opts }),
    openSettings: () => { openedSettings += 1; }
  });
  assert.match(tips[0].m, /图片生成 AI/);
  assert.equal(tips[0].opts?.action?.label, "去配置");
  tips[0].opts.action.onClick();
  assert.equal(openedSettings, 1);
  assert.equal(document.querySelectorAll(".modal-mask").length, 0);
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "m" });
  openPhotoAIDialog({ mode: "image", getImages: () => [], addImage: async () => 1, toast: (m, opts) => tips.push({ m, opts }) });
  assert.match(tips.at(-1).m, /先往图文里加一张图片/);
  imageAI.clearImageAIConfig();
});
