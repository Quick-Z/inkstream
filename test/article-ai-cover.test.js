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
