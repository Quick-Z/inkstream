import { test } from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";

setupDom();
const ai = await import("../app/ai-config.js");

test("normalizeAIConfig：坏数据当没配过，字段裁成字符串", () => {
  const empty = ai.normalizeAIConfig(null);
  assert.equal(empty.provider, "openai");
  assert.equal(empty.protocol, "openai");
  assert.equal(empty.apiKey, "");
  assert.equal(empty.temperature, 0.4);
  assert.equal(ai.normalizeAIConfig({ protocol: "anthropic" }).provider, "custom-anthropic");
  assert.equal(ai.normalizeAIConfig({ temperature: 9 }).temperature, 1.5);
  assert.equal(ai.normalizeAIConfig({ temperature: -1 }).temperature, 0);
  assert.equal(ai.normalizeAIConfig({ apiKey: "  k  " }).apiKey, "k");
  assert.equal(ai.normalizeAIConfig({ apiKey: "k".repeat(1000) }).apiKey.length, 400);
});

test("normalizeAIConfig：已填的接口地址和模型优先于预设", () => {
  const c = ai.normalizeAIConfig({ provider: "openai", baseUrl: "https://my.proxy/v1", model: "m1" });
  assert.equal(c.baseUrl, "https://my.proxy/v1");
  assert.equal(c.model, "m1");
});

test("save / load / clear 走 localStorage", () => {
  ai.clearAIConfig();
  assert.equal(ai.isAIConfigured(), false);
  ai.saveAIConfig({ provider: "openai", apiKey: "sk", baseUrl: "https://a.b/v1", model: "m" });
  assert.equal(ai.loadAIConfig().apiKey, "sk");
  assert.equal(ai.isAIConfigured(), true);
  localStorage.setItem(ai.AI_CONFIG_KEY, "{bad json");
  assert.equal(ai.loadAIConfig().apiKey, "");
  ai.clearAIConfig();
});

test("validateAIConfig", () => {
  const ok = { baseUrl: "https://a.b", model: "m", apiKey: "k" };
  assert.equal(ai.validateAIConfig(ok), "");
  assert.notEqual(ai.validateAIConfig({ ...ok, baseUrl: "" }), "");
  assert.notEqual(ai.validateAIConfig({ ...ok, baseUrl: "ftp://a" }), "");
  assert.notEqual(ai.validateAIConfig({ ...ok, model: "" }), "");
  assert.notEqual(ai.validateAIConfig({ ...ok, apiKey: "" }), "");
  assert.equal(ai.validateAIConfig({ ...ok, apiKey: "" }, { requireKey: false }), "");
});

test("请求地址拼接", () => {
  assert.equal(ai.chatEndpoint("https://api.x.com/v1/"), "https://api.x.com/v1/chat/completions");
  assert.equal(ai.chatEndpoint("https://api.x.com/v1/chat/completions"), "https://api.x.com/v1/chat/completions");
  assert.equal(ai.chatEndpoint(""), "");
  assert.equal(ai.messagesEndpoint("https://api.anthropic.com"), "https://api.anthropic.com/v1/messages");
  assert.equal(ai.messagesEndpoint("https://api.anthropic.com/v1"), "https://api.anthropic.com/v1/messages");
  assert.equal(ai.messagesEndpoint("https://api.anthropic.com/v1/messages"), "https://api.anthropic.com/v1/messages");
  assert.equal(ai.requestEndpoint("https://a/v1", "anthropic"), "https://a/v1/messages");
  assert.equal(ai.requestEndpoint("https://a/v1"), "https://a/v1/chat/completions");
  assert.equal(ai.modelsEndpoint("https://a/v1/chat/completions"), "https://a/v1/models");
  assert.equal(ai.modelsEndpoint("https://a", "anthropic"), "https://a/v1/models");
  assert.equal(ai.modelsEndpoint("https://a/v1/models"), "https://a/v1/models");
});

test("extractModelList：兼容多种返回体、去重、去 models/ 前缀", () => {
  assert.deepEqual(ai.extractModelList({ data: [{ id: "a" }, { id: "a" }, { id: "b", display_name: "B 模型" }] }), [
    { id: "a", label: "" },
    { id: "b", label: "B 模型" }
  ]);
  assert.deepEqual(ai.extractModelList({ models: [{ name: "models/gemini-x" }] }), [{ id: "gemini-x", label: "" }]);
  assert.deepEqual(ai.extractModelList(["m1", "", null]), [{ id: "m1", label: "" }]);
  assert.deepEqual(ai.extractModelList(null), []);
});

test("originPatternFor", () => {
  assert.equal(ai.originPatternFor("https://api.x.com:8443/v1"), "https://api.x.com/*");
  assert.equal(ai.originPatternFor("ftp://a"), "");
  assert.equal(ai.originPatternFor("bad"), "");
});

test("cleanAIOutput / cleanContinueOutput", () => {
  assert.equal(ai.cleanAIOutput("```markdown\n正文\n```"), "正文");
  assert.equal(ai.cleanAIOutput("改写后：正文"), "正文");
  assert.equal(ai.cleanAIOutput("Improved version: text"), "text");
  assert.equal(ai.cleanAIOutput("“整段”"), "整段");
  assert.equal(ai.cleanAIOutput("“他说“好””"), "“他说“好””");
  assert.equal(ai.cleanAIOutput(""), "");
  assert.equal(ai.cleanContinueOutput("续写：第一段\n\n第二段"), "第一段 第二段");
});
