import { test } from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";
import { clearAIConfig, saveAIConfig } from "../app/ai-config.js";
import { mountPlatformRewrite } from "../app/platform-rewrite.js";

setupDom();
const tick = () => new Promise((resolve) => setImmediate(resolve));
const config = { provider: "custom", baseUrl: "https://ai.example.invalid/private/v1", model: "local-test", apiKey: "fake-secret-for-tests" };
const suggestion = { title: "新标题", body: "换个角度写配文" };

function reply(value = suggestion) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: text } }] }) };
}

// 所有请求都走替身。保留真的 ai-config.js 来核对协议、权限判断和发出的字段。
function setup(t, { configured = true, allowed = () => true, respond = () => reply(), ...options } = {}) {
  const previous = globalThis.chrome;
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const contains = t.mock.fn(allowed);
  const writeText = t.mock.fn(async () => {});
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const request = { url, body: JSON.parse(init.body), signal: init.signal };
    requests.push(request);
    return respond(request, requests.length);
  });
  globalThis.chrome = { permissions: { contains } };
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  clearAIConfig();
  if (configured) saveAIConfig(config);
  const container = document.createElement("div");
  document.body.append(container);
  const draft = { title: "当前标题", body: "手动修改的正文", source: { author: "私有署名" }, images: ["私有图片"] };
  const getDraft = t.mock.fn(() => draft);
  const applied = [];
  const cleanup = mountPlatformRewrite(container, {
    moduleKey: "photo", platformId: "xhs", platformName: "小红书", titleLimit: 20, bodyLimit: 1000,
    getDraft, onApply: (value) => applied.push(value), ...options
  });
  t.after(() => {
    cleanup();
    container.remove();
    clearAIConfig();
    if (previous === undefined) delete globalThis.chrome;
    else globalThis.chrome = previous;
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else delete navigator.clipboard;
  });
  const find = (name) => [...container.querySelectorAll("button")].find((btn) => btn.textContent === name);
  const click = (name) => find(name).click();
  const generate = async () => {
    click("生成 AI 建议");
    await tick();
  };
  const prompt = container.querySelector("textarea");
  const status = container.querySelector('[role="status"]');
  return { draft, getDraft, applied, find, click, generate, container, prompt, status, cleanup, requests, contains, writeText };
}

test("未配置时只提供本地提示词，编辑和复制不读稿、不查权限、不联网", async (t) => {
  const ui = setup(t, { configured: false });
  assert.equal(typeof ui.cleanup, "function");
  assert.doesNotMatch(ui.container.textContent, /配置|API Key|生成 AI 建议/);
  assert.ok([...ui.container.querySelectorAll("button")].every((b) => b.type === "button"));
  ui.click("编辑提示词");
  assert.equal(ui.prompt.hidden, false);
  assert.match(ui.prompt.value, /小红书.*图文/);
  assert.match(ui.prompt.value, /标题不超过 20 字/);
  assert.match(ui.prompt.value, /正文不超过 1000 字/);
  ui.prompt.value += "\n保留我的口头禅。";
  ui.click("复制提示词");
  await tick();
  assert.deepEqual(ui.writeText.mock.calls[0].arguments, [ui.prompt.value]);
  assert.doesNotMatch(ui.prompt.value, /手动修改|当前标题/);
  assert.equal(ui.getDraft.mock.callCount(), 0);
  assert.equal(ui.contains.mock.callCount(), 0);
  assert.deepEqual(ui.requests, []);
  assert.deepEqual(ui.applied, []);
  ui.cleanup();
  assert.equal(ui.container.childElementCount, 0);
});

test("有配置也须主动生成，剪贴板失败可手动复制，采用一次只返回本平台两项文字", async (t) => {
  const ui = setup(t);
  assert.match(ui.container.textContent, /当前平台.*图文配文.*ai\.example\.invalid/);
  assert.match(ui.container.textContent, /预览.*保存/);
  assert.doesNotMatch(ui.container.innerHTML, /fake-secret|private\/v1/);
  ui.writeText.mock.mockImplementation(async () => { throw new Error("blocked"); });
  ui.click("复制提示词");
  await tick();
  assert.equal(ui.prompt.selectionEnd, ui.prompt.value.length);
  assert.equal(ui.contains.mock.callCount(), 0);
  assert.equal(ui.requests.length, 0);
  ui.draft.body = "用户最后修改的文字";
  ui.click("生成 AI 建议");
  ui.click("生成 AI 建议");
  await tick();
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(ui.contains.mock.calls[0].arguments, [{ origins: ["https://ai.example.invalid/*"] }]);
  const { url, body } = ui.requests[0];
  assert.equal(url, `${config.baseUrl}/chat/completions`);
  assert.deepEqual(JSON.parse(body.messages[1].content), { title: ui.draft.title, body: ui.draft.body });
  assert.doesNotMatch(JSON.stringify(body), /fake-secret|私有署名|私有图片/);
  assert.match(ui.container.textContent, /当前平台稿.*用户最后修改的文字.*AI 建议.*新标题/);
  assert.deepEqual(ui.applied, []);
  const apply = ui.find("采用建议");
  apply.click();
  apply.click();
  assert.deepEqual(ui.applied, [suggestion]);
  assert.equal(ui.draft.body, "用户最后修改的文字");
  assert.equal(ui.find("采用建议"), undefined);
});

test("长文可接收带围栏的 JSON，Markdown 图片、代码、链接与来源只在本地还原", async (t) => {
  const ui = setup(t, {
    moduleKey: "article", platformId: "juejin", platformName: "稀土掘金", titleLimit: 100, bodyLimit: null,
    respond({ body }) {
      const text = JSON.parse(body.messages[1].content);
      return reply("```json\n" + JSON.stringify({ title: "实现要点", body: text.body.replace("旧段落", "新段落") }) + "\n```");
    }
  });
  ui.draft.body = [
    "## 旧段落", "", '![私有图注](inkstream-img:internal-id "含右括号 )")',
    "另见 ![第二张](./private-folder/(1).jpg)", "![参考][ref]", "[ref]: https://media.invalid/private", "",
    "```js", "const privateCode = true;", "```", "[手册](https://docs.invalid/private)",
    "---", "> 来源：公众号 @王先生 https://source.invalid/private", ""
  ].join("\n");
  await ui.generate();
  const { messages } = ui.requests[0].body;
  assert.match(messages[0].content, /稀土掘金.*Markdown/);
  assert.match(messages[0].content, /技术.*实现步骤/);
  assert.doesNotMatch(JSON.stringify(messages), /私有图注|inkstream-img|internal-id|private|王先生|https?:/);
  ui.click("采用建议");
  assert.deepEqual(ui.applied, [{ title: "实现要点", body: ui.draft.body.replace("旧段落", "新段落") }]);
});

test("多行图片路径、图注和引用定义完整留在本地，只有图片时不发起请求", async (t) => {
  const ui = setup(t, {
    moduleKey: "article", platformId: "wechat", platformName: "微信公众号", bodyLimit: null,
    respond: ({ body }) => reply({ title: "新标题", body: JSON.parse(body.messages[1].content).body.replace("旧段落", "新段落") })
  });
  ui.draft.title = "";
  ui.draft.body = [
    "![封面](", "sensitive-folder/a.png", '"私有图注")', "", "![原图][ref]", "",
    "[ref]:", "  sensitive-folder/b.png", '  "第二条图注"', "", "![内嵌](data:image/png;base64,secret)", ""
  ].join("\n");
  await ui.generate();
  assert.equal(ui.requests.length, 0);
  ui.draft.body += "\n旧段落";
  await ui.generate();
  assert.doesNotMatch(JSON.stringify(ui.requests[0].body), /sensitive|图注|base64|secret|原图/);
  ui.click("采用建议");
  assert.deepEqual(ui.applied, [{ title: "新标题", body: ui.draft.body.replace("旧段落", "新段落") }]);
});

test("不采纳丢失正文、遗漏或调换引用、重复或新增来源的回包", async (t) => {
  const bad = ["新正文", "⟦KEEP1⟧\n⟦KEEP2⟧", "新正文\n⟦KEEP1⟧\n⟦KEEP1⟧", "新正文\n⟦KEEP2⟧\n⟦KEEP1⟧", "新正文\n⟦KEEP1⟧\n⟦KEEP2⟧\n来源：虚构"];
  const ui = setup(t, {
    moduleKey: "article", platformId: "zhihu", platformName: "知乎",
    respond: (_, n) => reply({ title: "标题", body: bad[n - 1] })
  });
  ui.draft.body = "原段落\n![说明](local.png)\n原段落\n> 来源：原作者";
  for (let n = 0; n < bad.length; n++) {
    await ui.generate();
    assert.equal(ui.find("采用建议"), undefined);
    assert.match(ui.status.textContent, /来源/);
  }
  assert.equal(ui.requests.length, bad.length);
  assert.deepEqual(ui.applied, []);
});

test("视频走现有 Anthropic 协议，只发改写所需文字，超限可看不可填，放弃不触发回调", async (t) => {
  const ui = setup(t, {
    moduleKey: "video", platformId: "youtube_video", platformName: "YouTube", titleLimit: 5, bodyLimit: 10,
    respond: (_, n) => ({ ok: true, text: async () => JSON.stringify({ content: [
      { type: "text", text: JSON.stringify(n === 1 ? { title: "超长标题六个", body: "说明" } : { title: "标题", body: "字".repeat(11) }) }
    ] }) })
  });
  saveAIConfig({ ...config, provider: "custom-anthropic" });
  ui.draft.video = { name: "人物访谈.mp4", dataUrl: "data:video/mp4;base64,AA" };
  await ui.generate();
  const { url, body } = ui.requests[0];
  assert.equal(url, `${config.baseUrl}/messages`);
  assert.match(body.system, /YouTube.*视频简介/);
  assert.match(body.system, /时间戳/);
  assert.doesNotMatch(JSON.stringify(body), /mp4|人物访谈|fake-secret/);
  assert.equal(ui.find("采用建议").disabled, true);
  assert.match(ui.status.textContent, /标题超过 5 字/);
  ui.click("放弃建议");
  await ui.generate();
  assert.match(ui.status.textContent, /正文超过 10 字/);
  ui.click("采用建议");
  assert.deepEqual(ui.applied, []);
});

test("没有标题栏的平台按首行、两个换行和配文合计，与预览对 emoji 的计数一致", async (t) => {
  const ui = setup(t, {
    moduleKey: "video", platformId: "tiktok_video", platformName: "TikTok", titleLimit: 0, bodyLimit: 4,
    respond: (_, n) => reply({ title: n === 1 ? "短句" : "", body: "🌿🌿" })
  });
  ui.draft.title = "";
  assert.match(ui.prompt.value, /没有独立标题栏/);
  await ui.generate();
  assert.match(ui.status.textContent, /合计超过 4 字/);
  assert.equal(ui.find("采用建议").disabled, true);
  await ui.generate();
  ui.click("采用建议");
  assert.deepEqual(ui.applied, [{ title: "", body: "🌿🌿" }]);
});

test("X 给本地开头结尾和来源预留加权字数，接口及剪贴板都收不到这些内容", async (t) => {
  const ui = setup(t, {
    platformId: "x", platformName: "X", titleLimit: null, bodyLimit: 36,
    respond: ({ body }) => reply({ title: "来读", body: JSON.parse(body.messages[1].content).body })
  });
  globalThis.chrome.storage = { local: { get: async () => ({ "inkstream:body-wrap": { photo: { all: { head: "私有开头", foot: "私有结尾" } } } }) } };
  ui.draft.body = "正文\n来源：甲";
  ui.click("复制提示词");
  await ui.generate();
  assert.match(ui.requests[0].body.messages[0].content, /按 X 加权计数/);
  assert.match(ui.requests[0].body.messages[0].content, /固定文案和保留行占 29 字/);
  assert.doesNotMatch(JSON.stringify(ui.requests[0].body) + ui.writeText.mock.calls[0].arguments[0], /私有|来源：甲/);
  assert.equal(ui.find("采用建议").disabled, true);
  assert.match(ui.status.textContent, /合计超过 36 字/);
  ui.click("复制提示词");
  await tick();
  assert.match(ui.container.textContent, /已复制提示词/);
  assert.match(ui.status.textContent, /合计超过 36 字/);
});

test("没有访问权限时不请求、不弹授权，清除配置后可继续复制提示词", async (t) => {
  const ui = setup(t, { allowed: () => false });
  await ui.generate();
  assert.match(ui.status.textContent, /访问权限/);
  clearAIConfig();
  await ui.generate();
  assert.equal(ui.find("生成 AI 建议"), undefined);
  ui.click("复制提示词");
  await tick();
  assert.equal(ui.writeText.mock.callCount(), 1);
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.contains.mock.callCount(), 1);
  assert.deepEqual(ui.applied, []);
});

test("显示的接口变化或等待权限时配置失效，不把稿件发给未确认的接口", async (t) => {
  const gate = Promise.withResolvers();
  const ui = setup(t, { allowed: () => gate.promise });
  saveAIConfig({ ...config, baseUrl: "https://other.example.invalid/v1" });
  await ui.generate();
  assert.match(ui.container.textContent, /other.example.invalid/);
  assert.equal(ui.contains.mock.callCount(), 0);
  await ui.generate();
  clearAIConfig();
  gate.resolve(true);
  await tick();
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.find("生成 AI 建议"), undefined);
});

test("等待权限时的手改、停止或卸载均阻止发送", async (t) => {
  let gate;
  const ui = setup(t, { allowed: () => gate.promise });
  for (const act of [() => { ui.draft.title = "手改"; }, () => ui.click("停止生成"), ui.cleanup]) {
    gate = Promise.withResolvers();
    await ui.generate();
    act();
    gate.resolve(true);
    await tick();
  }
  assert.equal(ui.contains.mock.callCount(), 3);
  assert.equal(ui.requests.length, 0);
  assert.deepEqual(ui.applied, []);
});

test("改稿期间的迟到响应、看到建议后再改稿都不能覆盖手工输入", async (t) => {
  const pending = Promise.withResolvers();
  const ui = setup(t, { respond: (_, n) => n === 1 ? pending.promise : reply() });
  await ui.generate();
  ui.draft.body = "手工精修正文";
  pending.resolve(reply());
  await tick();
  assert.equal(ui.find("采用建议"), undefined);
  assert.match(ui.status.textContent, /已修改/);
  await ui.generate();
  ui.draft.title = "刚刚改过标题";
  ui.click("采用建议");
  assert.match(ui.status.textContent, /已修改/);
  assert.deepEqual(ui.applied, []);
  assert.equal(ui.draft.body, "手工精修正文");
  assert.equal(ui.draft.title, "刚刚改过标题");
});

test("编辑提示词会废弃旧建议，手动编辑时不抢焦点", async (t) => {
  const ui = setup(t);
  await ui.generate();
  const oldApply = ui.find("采用建议");
  ui.click("编辑提示词");
  ui.prompt.value += "\n少用形容词。";
  ui.prompt.dispatchEvent(new document.defaultView.Event("input", { bubbles: true }));
  assert.equal(document.activeElement, ui.prompt);
  assert.equal(ui.find("采用建议"), undefined);
  await ui.generate();
  assert.match(ui.requests[1].body.messages[0].content, /少用形容词/);
  oldApply.click();
  assert.deepEqual(ui.applied, []);
});

test("停止会中断请求，迟到的成功或失败都不能干扰下一次生成，卸载后无回调", async (t) => {
  const pending = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
  const ui = setup(t, { respond: (_, n) => pending[n - 1].promise });
  await ui.generate();
  ui.click("停止生成");
  assert.equal(ui.requests[0].signal.aborted, true);
  assert.match(ui.status.textContent, /已停止/);
  await ui.generate();
  ui.click("停止生成");
  await ui.generate();
  pending[0].resolve(reply());
  pending[1].reject(new Error(config.apiKey));
  await tick();
  assert.match(ui.status.textContent, /正在生成/);
  assert.equal(ui.find("采用建议"), undefined);
  const oldButton = ui.find("生成 AI 建议");
  ui.cleanup();
  assert.equal(ui.requests[2].signal.aborted, true);
  pending[2].resolve(reply());
  oldButton.click();
  await tick();
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.container.childElementCount, 0);
  assert.deepEqual(ui.applied, []);
});

test("超时中断后可重新生成，已超时的请求返回时不能取代新建议", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers();
  const ui = setup(t, { respond: (_, n) => n === 1 ? pending.promise : reply() });
  await ui.generate();
  t.mock.timers.tick(120000);
  assert.match(ui.status.textContent, /超时/);
  assert.equal(ui.requests[0].signal.aborted, true);
  await ui.generate();
  pending.resolve(reply({ title: "过期建议", body: "过期内容" }));
  await tick();
  assert.doesNotMatch(ui.container.textContent, /过期/);
  ui.click("采用建议");
  assert.deepEqual(ui.applied, [suggestion]);
});

test("接口报错、回显密钥或缺少有效字段时不回填，回复仅作为纯文字展示", async (t) => {
  const responses = [
    { ok: false, status: 401, text: async () => `错误 ${config.apiKey}` },
    reply({ title: "回显", body: `Bearer ${config.apiKey}` }),
    reply("无法解析的内容"), reply({ title: "标题", body: "" }), reply({ body: "缺标题" }),
    reply({ title: "跨行\n标题", body: "正文" }), reply({ title: "正常", body: "<script>bad()</script>" })
  ];
  const ui = setup(t, { respond: (_, n) => responses[n - 1] });
  for (let i = 0; i < responses.length - 1; i++) {
    await ui.generate();
    assert.equal(ui.status.dataset.tone, "error");
    assert.equal(ui.find("生成 AI 建议").disabled, false);
    assert.equal(ui.find("采用建议"), undefined);
    assert.doesNotMatch(ui.container.innerHTML, /fake-secret/);
  }
  await ui.generate();
  assert.equal(ui.container.querySelector("script"), null);
  assert.match(ui.container.textContent, /<script>bad\(\)<\/script>/);
  assert.deepEqual(ui.applied, []);
});
