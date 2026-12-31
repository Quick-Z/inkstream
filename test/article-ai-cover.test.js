import test from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";

setupDom();
const ai = await import("../app/ai-config.js");
const imageAI = await import("../app/image-ai-config.js");
const cover = await import("../app/article-ai-cover.js");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("文章封面风格：提供多个可选风格和对应画面提示词", () => {
  assert.ok(cover.COVER_STYLES.length >= 4);
  assert.equal(new Set(cover.COVER_STYLES.map((s) => s.id)).size, cover.COVER_STYLES.length);
  for (const style of cover.COVER_STYLES) {
    assert.ok(style.name && style.desc && style.prompt);
  }
});

test("从 Markdown 提取正文节选，去掉图片、代码和链接地址", () => {
  const text = cover.articleExcerpt("# 标题\n\n![图](https://x/a.png) [链接](https://x/b) 正文内容\n```code\nhidden\n```");
  assert.match(text, /标题.*链接 正文内容/);
  assert.doesNotMatch(text, /hidden|https:\/\/x/);
  assert.ok(cover.articleExcerpt("字".repeat(2000), 100).length <= 101);
});

test("按文章内容生成提示词：写作 AI 可用时先让 AI 构思画面", async (t) => {
  ai.clearAIConfig();
  imageAI.clearImageAIConfig();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; ai.clearAIConfig(); });
  ai.saveAIConfig({ provider: "openai", apiKey: "sk", baseUrl: "https://chat.example/v1", model: "m" });
  let request = null;
  globalThis.fetch = async (url, init) => {
    request = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ choices: [{ message: { content: "深蓝色的夜空和一座发光的灯塔" } }] }), { status: 200 });
  };
  const prompt = await cover.buildCoverPrompt({
    title: "夜晚的灯塔", markdown: "这是一篇关于夜晚与灯塔的文章。", style: cover.COVER_STYLES[0]
  });
  assert.match(request.url, /chat\/completions$/);
  assert.match(request.body.messages.at(-1).content, /夜晚的灯塔/);
  assert.match(prompt, /深蓝色的夜空和一座发光的灯塔/);
  assert.match(prompt, /不要出现任何文字/);
});

test("按文章内容生成提示词：没有写作 AI 时直接用标题、摘要和风格拼提示词", async () => {
  ai.clearAIConfig();
  const style = cover.COVER_STYLES.find((s) => s.id === "photo");
  const prompt = await cover.buildCoverPrompt({
    title: "海边的清晨", markdown: "# 海边\n\n清晨的潮水慢慢退去。", style
  });
  assert.match(prompt, new RegExp(style.prompt));
  assert.match(prompt, /海边的清晨/);
  assert.match(prompt, /清晨的潮水慢慢退去/);
});

test("AI 封面弹窗：默认按文章内容，先列出风格选项，未选风格时提示", async (t) => {
  document.body.innerHTML = "";
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "img-1" });
  t.after(() => { imageAI.clearImageAIConfig(); document.body.innerHTML = ""; });
  const saved = [];
  cover.openArticleAiCover({
    getDoc: () => ({ title: "长文标题", markdown: "正文内容" }),
    onSetCover: async (item) => { saved.push(item); return true; },
    toast: () => {}
  });
  await sleep(10);
  const styles = document.querySelectorAll(".ai-cover-style");
  assert.equal(styles.length, cover.COVER_STYLES.length);
  assert.equal([...styles].some((b) => b.getAttribute("aria-checked") === "true"), false);
  document.querySelector('.article-ai-cover-modal .modal-actions [data-id="generate"]').click();
  await sleep(10);
  assert.match(document.querySelector(".article-ai-cover-modal .ai-image-status").textContent, /先选一个封面风格/);
  assert.equal(saved.length, 0);
});

test("AI 封面弹窗：生成后先在弹窗内预览，只有点「设为封面」才保存，取消不覆盖", async (t) => {
  document.body.innerHTML = "";
  ai.clearAIConfig();
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "img-1" });
  const origFetch = globalThis.fetch;
  const origImage = globalThis.Image;
  const canvasProto = globalThis.window.HTMLCanvasElement.prototype;
  const origCtx = canvasProto.getContext;
  const origToDataUrl = canvasProto.toDataURL;
  t.after(() => {
    globalThis.fetch = origFetch;
    globalThis.Image = origImage;
    canvasProto.getContext = origCtx;
    canvasProto.toDataURL = origToDataUrl;
    imageAI.clearImageAIConfig();
    document.body.innerHTML = "";
  });
  globalThis.Image = class FakeImage {
    set src(v) {
      this._src = v;
      this.naturalWidth = 1024;
      this.naturalHeight = 1536;
      queueMicrotask(() => this.onload?.());
    }
    get src() { return this._src; }
  };
  canvasProto.getContext = () => ({ drawImage() {} });
  canvasProto.toDataURL = () => "data:image/jpeg;base64,Q09WRVI=";
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ b64_json: "QUJD" }] }), { status: 200 });

  const saved = [];
  cover.openArticleAiCover({
    getDoc: () => ({ title: "海边散步", markdown: "从旧码头到灯塔。" }),
    onSetCover: async (item) => { saved.push(item); return true; },
    toast: () => {}
  });
  await sleep(10);
  document.querySelector(".ai-cover-style").click();
  document.querySelector('.article-ai-cover-modal .modal-actions [data-id="generate"]').click();
  await sleep(40);
  assert.equal(saved.length, 0, "未点击设为封面前不应直接保存");
  const img = document.querySelector(".article-ai-cover-modal .ai-image-preview img");
  assert.ok(img);
  assert.equal(img.src, "data:image/jpeg;base64,Q09WRVI=");
  document.querySelector('.article-ai-cover-modal .modal-actions [data-id="apply"]').click();
  await sleep(20);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].dataUrl, "data:image/jpeg;base64,Q09WRVI=");
  assert.equal(document.querySelectorAll(".modal-mask").length, 0);
});

test("AI 封面弹窗：生成中可取消并保留所选风格，未配置时提示带去配置按钮", async (t) => {
  document.body.innerHTML = "";
  imageAI.clearImageAIConfig();
  const tips = [];
  let opened = 0;
  cover.openArticleAiCover({
    getDoc: () => ({ title: "标题", markdown: "正文" }),
    onSetCover: async () => true,
    toast: (m, opts) => tips.push({ m, opts }),
    openSettings: () => { opened += 1; }
  });
  assert.equal(tips[0].opts?.action?.label, "去配置");
  tips[0].opts.action.onClick();
  assert.equal(opened, 1);

  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "img-1" });
  const origFetch = globalThis.fetch;
  let aborted = false;
  t.after(() => { globalThis.fetch = origFetch; imageAI.clearImageAIConfig(); document.body.innerHTML = ""; });
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => {
      aborted = true;
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    });
  });
  const saved = [];
  cover.openArticleAiCover({
    getDoc: () => ({ title: "海边散步", markdown: "正文内容" }),
    onSetCover: async (item) => { saved.push(item); return true; },
    toast: () => {}
  });
  await sleep(10);
  const firstStyle = document.querySelector(".ai-cover-style");
  firstStyle.click();
  document.querySelector('.article-ai-cover-modal .modal-actions [data-id="generate"]').click();
  await sleep(15);
  const stopBtn = document.querySelector('.article-ai-cover-modal .modal-actions [data-id="stop"]');
  assert.ok(stopBtn && !stopBtn.hidden);
  stopBtn.click();
  await sleep(20);
  assert.equal(aborted, true);
  assert.equal(saved.length, 0);
  assert.equal(firstStyle.getAttribute("aria-checked"), "true");
  assert.match(document.querySelector(".article-ai-cover-modal .ai-image-status").textContent, /已取消/);
});
