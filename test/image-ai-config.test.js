import test from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";

setupDom();
const imageAI = await import("../app/image-ai-config.js");

test("图片生成 AI 配置：规范化、保存、读取、清除和校验", () => {
  imageAI.clearImageAIConfig();
  assert.equal(imageAI.isImageAIConfigured(), false);
  assert.equal(imageAI.normalizeImageAIConfig(null).provider, "openai");
  assert.equal(imageAI.normalizeImageAIConfig({ provider: "nope" }).provider, "openai");
  assert.equal(imageAI.normalizeImageAIConfig({ provider: "custom", apiKey: " k " }).apiKey, "k");
  imageAI.saveImageAIConfig({ provider: "custom", apiKey: "sk-test", baseUrl: "https://img.example/v1", model: "img-1" });
  const got = imageAI.loadImageAIConfig();
  assert.equal(got.apiKey, "sk-test");
  assert.equal(got.baseUrl, "https://img.example/v1");
  assert.equal(got.model, "img-1");
  assert.equal(imageAI.isImageAIConfigured(got), true);
  assert.equal(imageAI.validateImageAIConfig(got), "");
  assert.notEqual(imageAI.validateImageAIConfig({ ...got, apiKey: "" }), "");
  assert.notEqual(imageAI.validateImageAIConfig({ ...got, baseUrl: "" }), "");
  assert.notEqual(imageAI.validateImageAIConfig({ ...got, model: "" }), "");
  imageAI.clearImageAIConfig();
  assert.equal(imageAI.isImageAIConfigured(), false);
});

test("图片生成接口地址：自动补 /images/generations 和 /images/edits", () => {
  assert.equal(imageAI.imageGenerationEndpoint("https://api.openai.com/v1/"), "https://api.openai.com/v1/images/generations");
  assert.equal(imageAI.imageEditEndpoint("https://api.openai.com/v1"), "https://api.openai.com/v1/images/edits");
  assert.equal(imageAI.imageGenerationEndpoint("https://x.test/v1/images/edits"), "https://x.test/v1/images/generations");
  assert.equal(imageAI.imageEditEndpoint("https://x.test/v1/images/generations"), "https://x.test/v1/images/edits");
  assert.equal(imageAI.imageGenerationEndpoint(""), "");
});

test("文生图：发送提示词、画幅，解析 b64_json；gpt-image 不带 response_format", async (t) => {
  const calls = [];
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: [{ b64_json: "QUJD" }] }), { status: 200 });
  };
  const cfg = { provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "dall-e-3" };
  const out = await imageAI.generateImage({ config: cfg, prompt: "一只猫", size: "1024x1536" });
  assert.equal(out, "data:image/png;base64,QUJD");
  assert.equal(calls[0].url, "https://img.example/v1/images/generations");
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk");
  assert.deepEqual(calls[0].body, { model: "dall-e-3", prompt: "一只猫", n: 1, size: "1024x1792", response_format: "b64_json" });

  await imageAI.generateImage({
    config: { ...cfg, model: "gpt-image-1" }, prompt: "一朵花", size: "1024x1024"
  });
  assert.equal("response_format" in calls[1].body, false);
});

test("图生图：OpenAI Images 兼容接口走 multipart /images/edits，gpt-image 用 image[]", async (t) => {
  let captured = null;
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ data: [{ b64_json: "REVG" }] }), { status: 200 });
  };
  const cfg = { provider: "custom", apiKey: "sk", baseUrl: "https://img.example/v1", model: "gpt-image-1" };
  const out = await imageAI.editImage({
    config: cfg, prompt: "改成夜景", size: "1024x1024",
    image: { dataUrl: "data:image/png;base64,QUJD", filename: "ref.png" }
  });
  assert.equal(out, "data:image/png;base64,REVG");
  assert.equal(captured.url, "https://img.example/v1/images/edits");
  assert.equal(captured.init.headers.Authorization, "Bearer sk");
  assert.ok(captured.init.body instanceof FormData);
  assert.equal(captured.init.body.get("model"), "gpt-image-1");
  assert.equal(captured.init.body.get("prompt"), "改成夜景");
  assert.equal(captured.init.body.get("size"), "1024x1024");
  assert.ok(captured.init.body.get("image[]") instanceof File);
  assert.equal(captured.init.body.get("image"), null);
  assert.equal(captured.init.body.get("response_format"), null);
});

test("硅基流动使用 image_size / batch_size 参数；接口错误直接给出可读提示", async (t) => {
  const bodies = [];
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return new Response(JSON.stringify({ images: [{ url: "data:image/png;base64,VEVTVA==" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ message: "额度用完了" }), { status: 429 });
  };
  const cfg = { provider: "siliconflow", apiKey: "sk", baseUrl: "https://api.siliconflow.cn/v1", model: "Kwai-Kolors/Kolors" };
  const out = await imageAI.generateImage({ config: cfg, prompt: "海边", size: "1024x1024" });
  assert.equal(out, "data:image/png;base64,VEVTVA==");
  assert.equal(bodies[0].image_size, "1024x1024");
  assert.equal(bodies[0].batch_size, 1);
  await assert.rejects(imageAI.generateImage({ config: cfg, prompt: "海边" }), /请求太频繁或额度用完了.*额度用完了/);
});
