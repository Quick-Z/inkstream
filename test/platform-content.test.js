import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";
import { editKey, readPlatformEdits, writePlatformEdit, platformPayload } from "../shared/platform-edits.js";
import { platformPlan, savedPlan, mediaVariants } from "../app/platform-content.js";
import { composedText, photoClipPlan, xWeightedLength } from "../app/photo-clip.js";
import { clearLocalResidue, clearTitleOverrides } from "../app/local-residue.js";
import { startPushJob } from "../shared/push-client.js";
import { photoLimitSummary, platformLimitsHtml } from "../app/photo-docs.js";

setupDom();
const { editPlatform, confirmPlatformPlans } = await import("../app/platform-editor.js");
const { cleanLsValue } = await import("../app/backup-schema.js");
const { createPushOptions, buildPushVariants } = await import("../app/push-options.js");
const pipe = await import("../app/pipeline.js");
const images = Array.from({ length: 12 }, (_, i) => ({
  id: `image${i + 1}`, filename: `海边${i + 1}.jpg`, dataUrl: "data:image/jpeg;base64,AAAA"
}));
const source = { moduleKey: "photo", docId: "p1", images, title: "海边散步", body: "沿着海岸走。" };
const payload = { kind: "photo", title: source.title, body: source.body, images };
const sourceIds = images.map(img => img.id);
const imageIds = ["image1", "image5", "image8", "image12"];
const wrap = { foot: "更多路线见主页" };
const tick = () => new Promise(resolve => setImmediate(resolve));
const $ = selector => document.querySelector(selector);
const click = label => [...document.querySelectorAll(".platform-editor button")].find(b => b.textContent === label)?.click();
function input(selector, value) {
  const field = $(selector);
  field.value = value;
  field.dispatchEvent(new globalThis.window.Event("input", { bubbles: true }));
}

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
});

test("编辑区只提示当前目标的图片限制，按平台选图后消除无关警告，仍能查看原稿的全部上限", () => {
  assert.match(photoLimitSummary(images, [], {}), /尚未选择/);
  assert.equal(photoLimitSummary(images, ["xhs"], {}), "小红书可带上全部 12 张图");
  const summary = photoLimitSummary(images, ["xhs", "instagram", "x"], {});
  assert.match(summary, /Instagram只带前 10 张.*X只带前 4 张/);
  assert.doesNotMatch(summary, /小红书|沸点|Facebook/);
  assert.match(photoLimitSummary(images, ["reddit"], {}), /仅推送文字/);
  const edits = { x: { imageIds, sourceIds } };
  assert.doesNotMatch(photoLimitSummary(images, ["x"], edits), /is-over/);
  assert.match(photoLimitSummary(images.slice(1), ["x"], edits), /需复核选图/);
  assert.match(platformLimitsHtml(12), /小红书 ≤ 18.*掘金沸点 ≤ 9.*Instagram ≤ 10.*X ≤ 4/);
});

test("同一份图文推四站，各自选图且不复制图片或让平台读取其他版本", () => {
  const edit = { imageIds, sourceIds, title: "只改 X" };
  writePlatformEdit("photo", "p1", "x", edit);
  const plans = ["xhs", "instagram", "juejin_pin", "x", "reddit"].map(id => savedPlan(source, id, id === "x" ? wrap : null));
  const variants = mediaVariants(payload, { reddit: { subreddit: "travel" } }, plans);
  assert.deepEqual(plans.map(p => p.images.length), [12, 10, 9, 4, 0]);
  assert.deepEqual(plans.filter(p => p.issues.length).map(p => p.id), ["instagram", "juejin_pin"]);
  assert.doesNotMatch(JSON.stringify(variants), /data:image|dataUrl/);
  for (const p of plans) {
    const per = platformPayload({ ...payload, variants }, p.id);
    assert.equal(per.variants, undefined);
    assert.equal(per.imageIds, undefined);
    assert.deepEqual(per.images, p.images);
    assert.equal(per.title, p.finalTitle);
    assert.equal(per.body, p.finalBody);
    if (p.id === "reddit") assert.equal(per.subreddit, "travel");
  }
  assert.deepEqual(plans[3].images.map(i => i.id), imageIds);
  assert.equal(plans[3].previewText, "只改 X\n\n沿着海岸走。\n\n更多路线见主页");
  assert.equal(plans[0].finalTitle, source.title);
  assert.deepEqual(savedPlan({ ...source, body: "新段落" }, "x").finalBody, "新段落");
});

test("原稿删图、加图或换序必须复核，后台缺图或重复编号拒绝发送", () => {
  const edit = { imageIds, sourceIds };
  for (const next of [images.slice(1), images.slice(0, 10), [...images, { id: "added" }], images.toReversed()]) {
    const plan = platformPlan({ ...source, images: next }, "x", edit);
    assert.match(plan.blocks[0], /复核选图/);
    assert.throws(() => mediaVariants(payload, null, [plan]), /复核选图/);
  }
  for (const keys of [["lost"], ["image1", "image1"]]) {
    assert.throws(() => platformPayload({ ...payload, variants: { x: { imageIds: keys } } }, "x"), /重新选图/);
  }
  assert.match(platformPlan(source, "x", { imageIds: [], sourceIds }).blocks[0], /至少/);
});

test("X 按标题、正文、固定文案合并后的加权长度核对，截断不拆 emoji", () => {
  const doc = { ...source, body: "a".repeat(270) };
  const plan = platformPlan(doc, "x", {}, wrap);
  const full = composedText(doc.title, doc.body, "x", wrap);
  assert.equal(full.length, 285);
  assert.equal(plan.count, 296);
  assert.ok(plan.issues.some(s => s.includes("296 / 280")));
  assert.equal(xWeightedLength(plan.previewText), 280);
  const outgoing = platformPayload({ ...payload, variants: mediaVariants(payload, null, [plan]) }, "x");
  assert.equal(composedText(outgoing.title, outgoing.body), plan.previewText);
  assert.ok(photoClipPlan("x", { ...doc, wrap }).textOver);
  const emoji = platformPlan({ ...doc, title: "", body: "a".repeat(279) + "🌊" }, "x");
  assert.equal(emoji.previewText, "a".repeat(279));
  const video = platformPlan({ moduleKey: "video", title: "t", body: "字".repeat(120) }, "wechat_video", {}, wrap);
  assert.equal(video.count, 129);
  assert.equal(video.finalBody.length, 120);
  const ig = platformPlan({ moduleKey: "video", title: "t", body: "字".repeat(2198) }, "instagram_video");
  assert.equal(ig.previewText.length, 2200);
});

test("Reddit 长文按真正粘贴的文字计数，跳过段内图片和独立图片，保留末尾完整字符", () => {
  const body = "## 标题\n\n![](inkstream-img:image1)\n\n> 引用 ![](inkstream-img:image2)\n\n" + "🌊".repeat(40000);
  const plan = platformPlan({ moduleKey: "article", title: "帖子", body, buildArticle: text => pipe.buildSegments(text, images) }, "reddit");
  assert.equal(plan.article.skippedImages, 2);
  assert.ok(plan.count > 40000);
  assert.doesNotMatch(JSON.stringify(plan.article.segments), /data:image|<img\b/);
  assert.equal([...plan.article.segments.map(seg => seg.text).join("")].length, 40000);
  assert.ok(plan.article.segments.at(-1).text.endsWith("🌊"));
  assert.match(plan.issues[0], /40000/);
});

test("旧短文案仅在超限时生效，手动版本独立，恢复后继续跟随原稿和短标题规则", () => {
  const doc = { ...source, shortTitle: "短标题", shortText: "短文案" };
  assert.equal(platformPlan(doc, "xhs").title, doc.title);
  assert.equal(platformPlan(doc, "x").usingShortText, false);
  const long = { ...doc, title: "文".repeat(21), body: "看".repeat(180) };
  assert.equal(platformPlan(long, "x", { imageIds, sourceIds }, wrap).previewText, "短文案\n\n更多路线见主页");
  assert.equal(platformPlan(long, "x", { title: "", body: "新版" }).previewText, "新版");
  writePlatformEdit("photo", "p1", "xhs", { title: "我来写" });
  assert.equal(savedPlan(long, "xhs").title, "我来写");
  writePlatformEdit("photo", "p1", "xhs", {});
  assert.equal(savedPlan(long, "xhs").title, "短标题");
  assert.equal(localStorage.getItem(editKey("photo", "p1")), null);
  assert.equal(platformPlan({ ...doc, title: "", fallbackTitle: "未命名图文" }, "juejin_pin").previewText, doc.body);
});

test("无 AI 使用实际调整弹窗改正文、选图、调首图、保存与恢复，检查前可返回", async t => {
  const requests = t.mock.method(globalThis, "fetch", () => { throw Error("不应发起网络请求"); });
  const onChange = t.mock.fn();
  const open = () => editPlatform({ id: "x", name: "X", getSource: () => source, mode: "存草稿", onChange });
  const editing = open();
  await tick();
  assert.doesNotMatch($(".platform-editor").textContent, /生成 AI 建议|配置 AI|API Key/);
  input("textarea.pv-input", "单独写的配文");
  click("清空选择");
  for (const i of [5, 1, 8, 12]) $(`[aria-label="原稿图片 ${i}"]`).click();
  $('[aria-label="第 1 张后移"]').click();
  assert.deepEqual(readPlatformEdits("photo", "p1"), {});
  assert.equal($(".pv-copy").textContent, "海边散步\n\n单独写的配文");
  click("保存调整");
  await editing;
  assert.deepEqual(readPlatformEdits("photo", "p1").x, { body: "单独写的配文", imageIds, sourceIds });
  const restoring = open();
  await tick();
  click("恢复原稿");
  await restoring;
  assert.equal(onChange.mock.callCount(), 2);
  const check = confirmPlatformPlans([savedPlan(source, "x")], { x: "X" });
  assert.match($(".pv-issues").textContent, /前 4 张/);
  $('[data-id="cancel"]').click();
  assert.equal(await check, false);
  assert.deepEqual(readPlatformEdits("photo", "p1"), {});
  assert.equal(requests.mock.callCount(), 0);
});

test("另一窗口改过平台稿时，旧弹窗不能覆盖更新", async () => {
  const editing = editPlatform({ id: "x", name: "X", getSource: () => source, onChange: () => assert.fail() });
  await tick();
  writePlatformEdit("photo", "p1", "x", { title: "另一个窗口" });
  click("保存调整");
  await tick();
  assert.match($(".pv-error").textContent, /重新打开/);
  click("取消");
  await editing;
  assert.equal(readPlatformEdits("photo", "p1").x.title, "另一个窗口");
});

test("长文预览复用平台外链处理及语法降级，远程图不在预览中加载", async () => {
  const markdown = "正文";
  const article = { markdown, images, theme: "ink" };
  const list = document.createElement("ul");
  list.innerHTML = '<li data-id="toutiao" class="platform-item"><div class="platform-info"></div></li>';
  document.body.append(list);
  const options = createPushOptions({ listEl: list, wrapModule: "article", pipeline: pipe, names: { toutiao: "头条号" },
    getArticle: () => article, isSelected: () => true, getDocId: () => "a1", getTitle: () => "标题" });
  options.sync();
  $(".pv-control button").click();
  await tick();
  input("textarea.pv-input", "==重点==\n\n[说明](https://example.org/test)\n\n![](https://example.org/img.jpg)");
  assert.match($(".pv-article").textContent, /参考链接/);
  assert.equal($(".pv-article img"), null);
  assert.equal($(".pv-article a[href]"), null);
  click("保存调整");
  await tick();
  const [p] = options.plans(["toutiao"], { article: { all: { head: "编者按" } } });
  const variants = buildPushVariants({ selected: [p.id], title: p.title, docId: "a1",
    article: { ...article, markdown: p.finalBody, buildSegments: pipe.buildSegments } });
  const html = variants.toutiao.segments.map(s => s.html).join("");
  assert.match(html, /编者按/);
  assert.match(html, /<strong[^>]*>重点/);
  assert.match(html, /参考链接/);
  assert.equal(article.markdown, markdown);
  const missing = new Set();
  pipe.scanImages("![](inkstream-img:lost) ![](海边1.jpg) ![](不存在.jpg)", images, missing);
  assert.deepEqual([...missing], ["inkstream-img:lost", "不存在.jpg"]);
});

test("平台稿备份只接受差异字段和合法选图，按文稿类别清理，不带视频或发布权限", () => {
  const key = editKey("photo", "p1");
  const safe = { title: "", body: "调整", imageIds, sourceIds };
  const raw = JSON.stringify({ x: { ...safe, autoPublish: true, images, token: "secret" }, constructor: { title: "x" } });
  assert.deepEqual(JSON.parse(cleanLsValue(key, raw)), { x: safe });
  assert.equal(cleanLsValue(editKey("video", "v1"), raw), null);
  assert.equal(cleanLsValue(editKey("article", "../p1"), raw), null);
  assert.throws(() => writePlatformEdit("photo", "p1", "x", { imageIds: ["lost"], sourceIds }));
  writePlatformEdit("photo", "p1", "x", safe);
  writePlatformEdit("article", "p1", "wechat", { title: "长文" });
  clearTitleOverrides("p1", "article");
  assert.equal(readPlatformEdits("photo", "p1").x.body, safe.body);
  clearLocalResidue("photos", new Set(["p1"]));
  assert.equal(localStorage.getItem(key), null);
});

test("启动回执丢失后读到相同请求的完成结果，直接展示该次结果", async t => {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const job = { requestId: "r1", id: "j1", status: "done" };
  const sendMessage = t.mock.fn(async m => m.type === "inkstream:get-job" ? { ok: true, job } : null);
  globalThis.chrome = { runtime: { sendMessage } };
  const result = await startPushJob(["x"], payload, { doc: { requestId: "r1" } });
  assert.equal(result.job, job);
  assert.equal(sendMessage.mock.callCount(), 2);
});

test("平台稿损坏时阻止按原稿静默发送，变体不能替换媒体、任务或授权信息", () => {
  localStorage.setItem(editKey("photo", "p1"), "{");
  assert.throws(() => readPlatformEdits("photo", "p1", { strict: true }), /无法读取平台稿/);
  const patch = { title: "分享", autoPublish: true, batch: true, kind: "video", images: [] };
  assert.deepEqual(platformPayload({ ...payload, variants: { x: patch } }, "x"), { ...payload, title: "分享" });
});

test("标题 AI 入口随配置增删显示和隐藏，标题输入框始终可用", async () => {
  const { initTitleAI } = await import("../app/title-ai.js");
  const { saveAIConfig, clearAIConfig, AI_CONFIG_KEY } = await import("../app/ai-config.js");
  const button = document.createElement("button");
  const input = document.createElement("input");
  const { window } = globalThis;
  const sync = () => window.dispatchEvent(new window.StorageEvent("storage", { key: AI_CONFIG_KEY }));
  initTitleAI({ button, input });
  assert.equal(button.hidden, true);
  input.value = "我自己写标题";
  saveAIConfig({ apiKey: "fixture" });
  sync();
  assert.equal(button.hidden, false);
  clearAIConfig();
  sync();
  assert.equal(button.hidden, true);
  assert.equal(input.value, "我自己写标题");
  assert.equal(input.disabled, false);
});

test("合成长文的来源条按章节顺序列出每条素材并按纯文字显示作者", async () => {
  const { renderSourceBar } = await import("../app/source-bar.js");
  const el = document.createElement("div");
  renderSourceBar(el, { author: "素材库的 2 条素材", sources: [
    { id: "a", author: "<img src=x>" }, { id: "b", author: "作者" }
  ] });
  assert.equal(el.querySelector("img"), null);
  assert.deepEqual([...el.querySelectorAll("option")].map(o => o.value), ["", "a", "b"]);
});

test("单选平台不显示 Tab，多选平台支持弹窗内连续切换保存、脏改拦截和独立载荷", async (t) => {
  const { hideToast } = await import("../app/delete-undo.js");
  t.after(() => hideToast());
  const list = document.createElement("ul");
  list.innerHTML = [
    ["xhs", "小红书"],
    ["instagram", "Instagram"],
    ["x", "X"]
  ].map(([id, name]) => `<li data-id="${id}" class="platform-item"><div class="platform-info"><span class="platform-name">${name}</span></div></li>`).join("");
  document.body.append(list);

  let selected = new Set(["x"]);
  const options = createPushOptions({
    listEl: list,
    wrapModule: "photo",
    names: { xhs: "小红书", instagram: "Instagram", x: "X" },
    isSelected: (id) => selected.has(id),
    getDocId: () => "p1",
    getTitle: () => source.title,
    getRawTitle: () => source.title,
    getBody: () => source.body,
    getImages: () => images
  });
  options.sync();

  // 1. 仅勾选 1 个平台时不显示切换 Tab
  list.querySelector('[data-id="x"] .pv-control button').click();
  await tick();
  assert.equal($(".pv-tabs"), null);
  click("取消");
  await tick();

  // 2. 勾选 3 个平台后打开「单独调整」，顶部显示 3 个已选平台 Tab，含超限提醒标记
  selected = new Set(["xhs", "instagram", "x"]);
  options.sync();
  list.querySelector('[data-id="x"] .pv-control button').click();
  await tick();

  const tabs = () => [...document.querySelectorAll('.pv-tabs [role="tab"]')];
  assert.equal(tabs().length, 3);
  assert.deepEqual(tabs().map((el) => el.dataset.platformTab), ["xhs", "instagram", "x"]);
  assert.equal($('[data-platform-tab="x"]').getAttribute("aria-selected"), "true");
  assert.ok($('[data-platform-tab="x"] .pv-tab-dot.is-issue'));
  assert.ok($('[data-platform-tab="instagram"] .pv-tab-dot.is-issue'));
  assert.equal($('[data-platform-tab="xhs"] .pv-tab-dot.is-issue'), null);

  // 3. 在 X Tab 调整并保存后弹窗保持打开，切到 Instagram 编辑，脏改切 Tab 弹出三选一确认
  input("textarea.pv-input", "X 专属配文");
  click("保存调整");
  await tick();
  assert.ok($(".platform-editor"), "多平台模式下保存后保持弹窗打开以便继续调整其他平台");
  assert.ok($('[data-platform-tab="x"] .pv-tab-dot.is-edited'));

  // 无未保存改动时直接切换到 Instagram
  $('[data-platform-tab="instagram"]').click();
  await tick();
  assert.equal($('[data-platform-tab="instagram"]').getAttribute("aria-selected"), "true");
  assert.match($(".platform-editor .modal-head h2").textContent, /Instagram/);
  assert.equal($("textarea.pv-input").value, source.body);

  // 修改 Instagram 后不点保存直接按方向键切到小红书 -> 弹出拦截确认
  input("textarea.pv-input", "IG 专属配文");
  $('[data-platform-tab="instagram"]').focus();
  $('[data-platform-tab="instagram"]').dispatchEvent(new globalThis.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  await tick();
  assert.ok($(".pv-switch-confirm"));
  // 选择「留下继续编辑」保留当前修改不切换
  $('.pv-switch-confirm [data-id="cancel"]').click();
  await tick();
  assert.equal($('[data-platform-tab="instagram"]').getAttribute("aria-selected"), "true");
  assert.equal($("textarea.pv-input").value, "IG 专属配文");

  // 再次切到小红书并选择「保存并切换」
  $('[data-platform-tab="xhs"]').click();
  await tick();
  $('.pv-switch-confirm [data-id="save"]').click();
  await tick();
  assert.equal($('[data-platform-tab="xhs"]').getAttribute("aria-selected"), "true");
  assert.equal(readPlatformEdits("photo", "p1").instagram.body, "IG 专属配文");

  // 修改小红书后切到 X 选择「放弃修改并切换」
  input("textarea.pv-input", "临时放弃的改动");
  $('[data-platform-tab="x"]').click();
  await tick();
  $('.pv-switch-confirm [data-id="discard"]').click();
  await tick();
  assert.equal($('[data-platform-tab="x"]').getAttribute("aria-selected"), "true");
  assert.equal($("textarea.pv-input").value, "X 专属配文");
  assert.equal(readPlatformEdits("photo", "p1").xhs, undefined);

  // 关闭弹窗后，外层推送面板与载荷各自独立生效
  $('.platform-editor [data-id="cancel"]').click();
  await tick();
  assert.equal($(".platform-editor"), null);
  const plans = options.plans(["xhs", "instagram", "x"], {});
  const variants = mediaVariants(payload, null, plans);
  assert.equal(platformPayload({ ...payload, variants }, "x").body, "X 专属配文");
  assert.equal(platformPayload({ ...payload, variants }, "instagram").body, "IG 专属配文");
  assert.equal(platformPayload({ ...payload, variants }, "xhs").body, source.body);
  assert.match(list.querySelector('[data-id="instagram"] .pv-control').textContent, /已单独修改/);
});

test("AI 一稿多写进行中切换平台 Tab 会中止旧请求，迟到回复不会写入新平台", async (t) => {
  const { saveAIConfig, clearAIConfig } = await import("../app/ai-config.js");
  const { hideToast } = await import("../app/delete-undo.js");
  saveAIConfig({ provider: "custom", baseUrl: "https://ai.example.invalid/v1", model: "sample", apiKey: "secret-key" });
  const prevChrome = globalThis.chrome;
  globalThis.chrome = { permissions: { contains: async () => true, request: async () => true } };
  const pending = Promise.withResolvers();
  const signals = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    signals.push(init.signal);
    return pending.promise;
  });
  t.after(() => {
    clearAIConfig();
    hideToast();
    globalThis.chrome = prevChrome;
  });

  const editing = editPlatform({
    id: "x",
    name: "X",
    mode: "存草稿",
    getSource: () => source,
    onChange: () => {},
    getPeers: () => [
      { id: "xhs", name: "小红书", mode: "存草稿", getSource: () => source },
      { id: "x", name: "X", mode: "存草稿", getSource: () => source }
    ]
  });
  await tick();
  click("生成 AI 建议");
  await tick();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);

  // 切换到小红书 Tab：中止旧请求
  $('[data-platform-tab="xhs"]').click();
  await tick();
  assert.equal(signals[0].aborted, true);

  // 旧请求迟到返回，不得污染小红书表单或出现旧建议预览
  pending.resolve(Response.json({ choices: [{ message: { content: JSON.stringify({ title: "旧平台标题", body: "旧平台正文" }) } }] }));
  await tick();
  assert.equal($("input.pv-input").value, source.title);
  assert.equal($("textarea.pv-input").value, source.body);
  assert.equal($(".platform-rewrite-preview").textContent, "");

  $('.platform-editor [data-id="cancel"]').click();
  await editing;
});
