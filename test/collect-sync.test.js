import test, { after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { setupDom } from "./helpers/dom.js";

// 批量页、后台和素材库共用一份内存库。保留真实的采集、去重、通知和页面渲染逻辑。
const db = new URL("../shared/collect-db.js", import.meta.url);
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== db.href) return next(url, context);
    return { format: "module", shortCircuit: true, source: `
      export * from "./collect-db.js?keys";
      export const docs = new Map();
      export const getDoc = async key => structuredClone(docs.get(key));
      export const getDocsBatch = async keys => Promise.all(keys.map(getDoc));
      export const putDoc = async (key, value) => docs.set(key, structuredClone(value));
      export const delDoc = async key => docs.delete(key);
      export const updateDoc = async (key, mutate, related = []) => {
        const store = { put: (value, id) => putDoc(id, value), delete: delDoc };
        const next = mutate(await getDoc(key), store, ...related.map(id => docs.get(id)));
        if (next !== undefined) await putDoc(key, next);
        return getDoc(key);
      };
      export const readCollectIndex = async () => (await getDoc('collect-index')) || [];
      export const loadCollection = async id => ({record: await getDoc('collect:' + id), images: [], videos: []});
    ` };
  }
});
after(() => hooks.deregister());

const { docs, INDEX_KEY, recordKey, indexEntryOf } = await import(db);
const { runBatch } = await import("./batch-fixture.js");
setupDom();
const markdownit = globalThis.window.markdownit;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const $ = (sel) => document.querySelector(sel);
const titles = () => [...document.querySelectorAll(".shelf-title")].map((el) => el.textContent);

test("视频替换后平台稿独立，旧窗口不能误传新视频、改简介或清空新视频", async () => {
  const video = await import("../shared/video-draft.js");
  const { writePlatformEdit, readPlatformEdits } = await import("../shared/platform-edits.js");
  const old = await video.saveVideoDraftFile(new Blob(["first"]), "video.mp4");
  const first = old.file.editId;
  writePlatformEdit("video", first, "douyin_video", { title: "独立标题" });
  const changed = await video.saveVideoDraftFile(new Blob(["newer"]), "video.mp4", { body: "新简介" });
  assert.notEqual(first, changed.file.editId);
  assert.deepEqual(readPlatformEdits("video", first), {});
  await assert.rejects(video.loadVideoDraftFile(first), /视频已更换/);
  await assert.rejects(video.saveVideoDraftMeta({ body: "旧窗口" }, first), /视频已更换/);
  await assert.rejects(video.clearVideoDraft(first), /视频已更换/);
  assert.equal((await video.loadVideoDraft()).body, "新简介");
  assert.equal(await (await video.loadVideoDraftFile(changed.file.editId)).text(), "newer");
  await video.clearVideoDraft(changed.file.editId);
  assert.equal(await video.loadVideoDraft(), null);
});

async function openShelf(t, query = "", sendMessage = async () => null) {
  const { window } = new JSDOM(readFileSync(new URL("../app/collect.html", import.meta.url), "utf8"), {
    url: `http://localhost/app/collect.html${query}`
  });
  window.markdownit = markdownit;
  window.matchMedia = () => ({ matches: true });
  const notices = [];
  const channels = new Set();
  class Channel extends EventTarget {
    constructor(name) { super(); this.name = name; channels.add(this); }
    postMessage(msg) {
      notices.push(msg);
      for (const ch of channels) {
        if (ch !== this && ch.name === this.name) ch.dispatchEvent(new MessageEvent("message", { data: structuredClone(msg) }));
      }
    }
    close() { channels.delete(this); }
  }
  const globals = {
    window, document: window.document, Element: window.Element, Node: window.Node, localStorage: window.localStorage,
    location: window.location, MutationObserver: window.MutationObserver, BroadcastChannel: Channel,
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage } }
  };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  t.after(() => {
    window.close();
    Object.assign(globalThis, previous);
  });
  Object.defineProperty(document, "hidden", { value: false, writable: true, configurable: true });
  await import(`../app/collect.js?test=${encodeURIComponent(t.name)}`);
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await tick();
  return { notices, sender: new Channel("inkstream:sync") };
}

test("素材库按编号定位同名素材，离开详情后允许复用标签再次定位", async (t) => {
  const records = ["a", "b"].map((id) => ({ id, title: "同名", platform: "xhs", kind: "article", collectedAt: 1, markdown: id }));
  t.after(() => docs.clear());
  docs.set(INDEX_KEY, records.map(indexEntryOf));
  for (const item of records) docs.set(recordKey(item.id), item);
  await openShelf(t, "?id=b&from=popup", async () => ({ ok: true, job: { status: "done", recordId: "a" } }));
  assert.equal($(".shelf-item.active").dataset.id, "b");
  assert.equal($(".detail-body").textContent.trim(), "b");
  assert.ok($('[aria-controls="detail"][aria-pressed="true"]'));
  assert.ok($("#grab[hidden]"));
  $('[aria-controls="shelf-list"]').click();
  assert.equal(globalThis.location.search, "?from=popup");
});

test("已删除的素材深链给出提示，不跳到同名或首条素材", async (t) => {
  t.after(() => docs.clear());
  const record = { id: "other", title: "其他素材", platform: "xhs", kind: "article", collectedAt: 1 };
  docs.set(INDEX_KEY, [indexEntryOf(record)]);
  docs.set(recordKey(record.id), record);
  await openShelf(t, "?id=gone");
  assert.match($("#detail").textContent, /未找到这条素材/);
  assert.equal($(".shelf-item.active"), null);
});

test("外部链接只预填，确认入库后关闭弹窗并定位新素材，保留列表筛选", async (t) => {
  const old = { id: "old", title: "旧素材", platform: "instagram", kind: "article", collectedAt: 1 };
  docs.set(INDEX_KEY, [indexEntryOf(old)]);
  docs.set(recordKey(old.id), old);
  const url = "https://www.instagram.com/p/abc/";
  const sent = [];
  t.after(() => docs.clear());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await openShelf(t, `?url=${encodeURIComponent(url)}`, async (msg) => {
    sent.push(msg.type);
    if (msg.type !== "inkstream:collect-start") return null;
    const record = { id: "new", title: "新素材", platform: "instagram", kind: "article", collectedAt: 1, url };
    docs.set(INDEX_KEY, [indexEntryOf(record), indexEntryOf(old)]);
    docs.set(recordKey(record.id), record);
    return { ok: true, job: { status: "done", recordId: record.id } };
  });
  assert.deepEqual(sent, ["inkstream:collect-status"]);
  assert.equal($(".grab-dialog #url-input").value, url);
  assert.equal(globalThis.location.search, "");
  $(".modal-close").click();
  $('[aria-controls="shelf-list"]').click();
  $("#shelf-favorite").click();
  $("#grab-open").click();
  $("#btn-collect").click();
  await tick();
  assert.deepEqual(sent, ["inkstream:collect-status", "inkstream:collect-start"]);
  assert.ok($("#grab[hidden]"));
  assert.equal($(".detail-title").textContent, "新素材");
  assert.ok($('[aria-controls="detail"][aria-pressed="true"]'));
  assert.ok($('#shelf-favorite[aria-pressed="true"]'));
  assert.ok($(".shelf-empty"));
  assert.ok($("#shelf-layout:not([hidden]) #shelf-tools"));
  assert.ok($("#shelf-intro[hidden]"));
  assert.ok($(".detail-last-viewed:not([hidden])"));
  t.mock.timers.tick(9000);
});

test("空库预填需确认，首条入库后切换到详情", async (t) => {
  t.after(() => docs.clear());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const url = "https://www.instagram.com/p/abc/";
  const record = { id: "first", title: "首条", platform: "instagram", kind: "article", collectedAt: 1, url };
  await openShelf(t, `?url=${encodeURIComponent(url)}`, async (msg) => {
    if (msg.type !== "inkstream:collect-start") return null;
    docs.set(INDEX_KEY, [indexEntryOf(record)]);
    docs.set(recordKey(record.id), record);
    return { ok: true, job: { status: "done", recordId: record.id } };
  });
  assert.equal($(".collect-main > #grab:not([hidden]) #url-input").value, url);
  assert.equal($(".shelf-item"), null);
  $("#btn-collect").click();
  await tick();
  assert.equal($(".detail-title").textContent, "首条");
  assert.ok($("#grab[hidden]"));
  assert.ok($("#shelf-layout:not([hidden]) #shelf-trash[hidden]"));
  assert.equal($(".shelf-item.active").dataset.id, record.id);
  t.mock.timers.tick(9000);
});

test("批量页逐条保存，另一个窗口的素材库实时插入并保留正在看的详情", async (t) => {
  const { notices, sender } = await openShelf(t);
  const { window } = globalThis;
  assert.ok($("#shelf-layout[hidden] #shelf-tools"));
  assert.ok($("#shelf-intro:not([hidden])"));
  const listView = $('[aria-controls="shelf-list"]');
  const detailView = $('[aria-controls="detail"]');
  await t.test("空库直接输入和粘贴分享文案，复用校验、进度及取消操作", async (t) => {
    const sent = [];
    t.mock.method(globalThis.chrome.runtime, "sendMessage", async (msg) => {
      sent.push(msg);
      return { ok: true, job: { status: "running", ratio: 0.32, label: "读取帖子" } };
    });
    const url = "https://www.instagram.com/p/abc/";
    const paste = (el) => {
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { getData: () => `分享一条帖子 ${url} 看看` } });
      el.dispatchEvent(event);
    };
    assert.ok($("#grab-open[hidden]"));
    assert.equal($("[data-empty-action], [data-open-grab]"), null);
    assert.ok($(".collect-main > #grab:not([hidden]) #grab-import"));
    assert.ok($("#grab [data-store-only] #collect-media"));
    $("#url-input").value = "缺少链接";
    $("#url-input").dispatchEvent(new window.Event("input"));
    assert.ok($("#btn-collect").disabled);
    assert.equal($("#url-input").getAttribute("aria-invalid"), "true");
    assert.match($("#grab-note").textContent, /链接/);
    paste($("#url-input"));
    assert.equal($("#url-input").value, url);
    assert.equal($("#btn-collect").disabled, false);
    $("#collect-media").checked = true;
    paste(document.body);
    assert.equal(document.activeElement, $("#url-input"));
    assert.equal($(".grab-dialog"), null);
    assert.deepEqual(sent, []);
    $("#btn-collect").click();
    await tick();
    assert.equal(sent[0].type, "inkstream:collect-start");
    assert.equal(sent[0].url, url);
    assert.equal($("#collect-media").checked, false);
    assert.equal($("#grab-bar").getAttribute("aria-valuenow"), "32");
    assert.ok($(".collect-main > #grab-status:not(.hidden) #grab-cancel:not([hidden])"));
    $("#grab-cancel").click();
    await tick();
    assert.equal(sent[1].type, "inkstream:collect-cancel");
    assert.equal(document.activeElement, $("#url-input"));
    $("#grab-dismiss").click();
    assert.equal($("#url-input").value, url);
  });
  const html = [100, 101, 102, 103].map((id) => `<a href="/pin/${id}/"><img alt="照片"></a>`).join("");
  const { day } = await runBatch(t, html, {
    platforms: {
      xhs: { daily: 0 }, x: { daily: 0 }, instagram: { daily: 0 },
      pinterest: { enabled: true, daily: 2, blockWords: ["广告"] }
    },
    details: {
      100: { title: "池塘", text: "正文", videos: [] }, 101: { title: "广告" },
      102: { ok: false, error: "读取失败" }, 103: { title: "山林", videos: [] }
    }
  });
  assert.equal(day.counts.pinterest, 2);
  assert.equal(notices.length, 2);
  assert.deepEqual(notices.map((msg) => msg.entry).reverse(), docs.get(INDEX_KEY));
  assert.deepEqual(titles(), ["山林", "池塘"]);
  assert.equal($(".detail-title").textContent, "池塘");
  assert.ok($("#grab[hidden]"));
  assert.ok($('[data-act="article"]') && $('[data-act="photo"]') && $('[data-act="favorite"]'));
  const detail = $(".detail-scroll");
  const row = $(".shelf-item.active");
  assert.ok($("#shelf-layout:not([hidden])"));
  $("#grab-open").click();
  assert.equal($(".grab-dialog #url-input").value, "https://www.instagram.com/p/abc/");
  $(".grab-dialog .modal-close").click();
  $("[data-format=grid]").click();
  assert.ok($('#shelf-layout.is-grid [data-format=grid][aria-pressed="true"]'));
  assert.equal(localStorage.getItem("inkstream:collect-format"), "grid");
  assert.equal($(".shelf-item.active"), row);
  assert.equal($(".detail-scroll"), detail);
  $(".shelf-item").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  assert.equal(document.activeElement, row);
  const save = (id, title, url = id) => {
    const record = { id, title, platform: "xhs", kind: "article", collectedAt: Date.now(), url: `https://example.org/${url}` };
    const entry = indexEntryOf(record);
    docs.set(recordKey(id), record);
    docs.set(INDEX_KEY, [entry, ...docs.get(INDEX_KEY).filter((it) => it.url !== entry.url)]);
    sender.postMessage({ type: "collect", entry });
  };
  save("first", "白鹭");
  sender.postMessage({ type: "collect", entry: docs.get(INDEX_KEY)[0] });
  assert.deepEqual(titles(), ["白鹭", "山林", "池塘"]);
  assert.equal($(".detail-scroll"), detail);
  assert.equal($(".shelf-item.active"), row);
  listView.click();
  $("#shelf").scrollTop = 47;
  $(".shelf-item").focus();
  $(".shelf-title").click();
  await tick();
  assert.equal(document.activeElement, detailView);
  assert.equal(detailView.getAttribute("aria-pressed"), "true");
  $(".detail-scroll").scrollTop = 135;
  listView.click();
  assert.equal($("#shelf").scrollTop, 47);
  $(".shelf-item.active").click();
  assert.equal($(".detail-scroll").scrollTop, 135);
  $('[data-act="favorite"]').click();
  $("#shelf-select").click();
  $(".shelf-item.active .shelf-check").click();
  const checked = $(".shelf-item.active .shelf-check");
  $("[data-format=list]").click();
  assert.equal(localStorage.getItem("inkstream:collect-format"), "list");
  assert.equal($(".shelf-item.active .shelf-check"), checked);
  assert.ok(checked.checked);
  $("[data-format=grid]").click();
  save("second", "白鹭（更新）", "first");
  await tick();
  assert.equal($(".detail-title").textContent, "白鹭（更新）");
  assert.equal($(".shelf-item.active").dataset.id, "second");
  assert.equal($(".detail-scroll").scrollTop, 135);
  assert.equal($('[data-act="favorite"]').getAttribute("aria-pressed"), "true");
  assert.equal($(".shelf-item.active .shelf-check").checked, true);
  $("#shelf-select").click();
  assert.equal(titles().length, 3);

  $('[data-filter="xhs"]').click();
  const search = $("#shelf-search");
  search.value = "白鹭";
  search.dispatchEvent(new window.Event("input"));
  await tick();
  save("third", "麻雀");
  assert.deepEqual(titles(), ["白鹭（更新）"]);
  document.hidden = true;
  save("fourth", "海边的白鹭");
  document.hidden = false;
  document.dispatchEvent(new window.Event("visibilitychange"));
  await tick();
  assert.deepEqual(titles(), ["海边的白鹭", "白鹭（更新）"]);
  assert.equal($(".filter-trigger-label").textContent, "小红书");
  assert.equal($(".filter-trigger-count").textContent, "3");
  assert.equal($(".shelf-item.active").dataset.id, "second");

  // 已翻到第二页时，继续入库不应收回已经展开的素材。
  search.value = "";
  search.dispatchEvent(new window.Event("input"));
  await tick();
  document.hidden = true;
  for (let i = 0; i < 118; i++) save(`row${i}`, `照片 ${i}`);
  document.hidden = false;
  document.dispatchEvent(new window.Event("visibilitychange"));
  await tick();
  assert.equal(titles().length, 120);
  save("new", "新增");
  assert.equal(titles().length, 120);
  assert.match($("[data-shelf-more]").textContent, /还有 2 条/);
  $("[data-shelf-more]").click();
  save("last", "又一条");
  assert.equal(titles().length, 123);
  assert.equal($(".shelf-item.active").dataset.id, "second");
  assert.equal($("[data-shelf-more]"), null);

  await t.test("多选全选限于操作时已显示的素材，前后台新入库都不会被自动勾选", async () => {
    const detail = $(".detail-scroll");
    $("#shelf-select").click();
    $("#shelf-check-all").click();
    assert.equal($("#shelf-selected").textContent, "已选 123 条");
    save("incoming", "新入库");
    document.hidden = true;
    for (let i = 0; i < 120; i++) save(`extra${i}`, `后台 ${i}`);
    document.hidden = false;
    document.dispatchEvent(new window.Event("visibilitychange"));
    await tick();
    assert.equal($("#shelf-selected").textContent, "已选 123 条");
    assert.equal($("#shelf-check-all").indeterminate, true);
    assert.equal($('[data-id="incoming"] input').checked, false);
    assert.equal($('[data-id="extra1"] input').checked, false);
    assert.equal($('[data-id="second"] input').checked, true);
    assert.equal($(".detail-scroll"), detail);
    $("#shelf-select").click();
  });

  await t.test("新入库的素材复用首页三张插画，类型名称供悬停和读屏使用", () => {
    assert.ok($('link[rel="stylesheet"][href="entry-art.css"]'));
    for (const [kind, imageCount, videoCount, art, label] of [
      ["article", 3, 1, "long", "长文"],
      ["gallery", 4, 0, "photo", "图文"],
      ["video", 1, 1, "video", "视频"],
      ["post", 0, 0, "long", "帖子"],
      ["post", 1, 0, "photo", "图片帖"],
      ["post", 1, 2, "video", "视频帖"],
      [undefined, 1, 1, "video", "视频"]
    ]) {
      const id = `kind-${kind}-${art}`;
      const entry = { id, title: id, platform: "xhs", kind, imageCount, videoCount, collectedAt: Date.now() };
      sender.postMessage({ type: "collect", entry });
      const icon = $(".shelf-item:first-child .shelf-kind");
      assert.equal(icon.dataset.entry, art, id);
      assert.equal(icon.getAttribute("role"), "img");
      assert.equal(icon.getAttribute("aria-label"), label);
      assert.equal(icon.dataset.tip, label);
      assert.equal(icon.childNodes.length, 0);
      const meta = icon.nextElementSibling.textContent;
      if (art === "video") assert.doesNotMatch(meta, /1 张图/);
      else if (imageCount) assert.ok(meta.includes(`${imageCount} 张图`));
      if (videoCount > 1) assert.ok(meta.includes(`${videoCount} 个视频`));
    }
  });
});

const AI_TEST_CONFIG = { baseUrl: "https://ai.example.test/v1", apiKey: "test-key", model: "test-model" };
const aiEndpoint = "https://ai.example.test/v1/chat/completions";
const aiSources = { xhs: { enabled: false }, x: { enabled: false }, instagram: { enabled: false } };

test("只要图文：X 关键词搜索的纯文字结果不能进入长文同步", async t => {
  docs.clear();
  t.after(() => docs.clear());
  t.mock.method(globalThis, "fetch", async () => Response.json({ text: "纯文字" }));
  const { day, log } = await runBatch(t, '<article data-testid="tweet"><a href="/demo/status/100"><time></time></a></article>', {
    platforms: { ...aiSources, x: { enabled: true, keywords: ["旅行"], media: "image", after: "push", pushArticle: ["wechat"], perRun: 1 } },
    details: { 100: { title: "纯文字", text: "纯文字", images: [], videos: [] } }
  });
  assert.equal(day.skipped, 1);
  assert.ok(log.some(row => /只要图文：未读到图片/.test(row.reason)));
  assert.equal(docs.has(INDEX_KEY), false);
});

test("X 关键词搜索：补充接口只有文字时保留三图；详情漏图或下载失败不入库", async t => {
  docs.clear();
  t.after(() => docs.clear());
  const post = (id, count) => ({ title: "配文", text: "配文", videos: [],
    images: Array.from({ length: count }, (_, n) => ({ url: `https://media.example.test/${id}-${n}.jpg` })) });
  const html = [100, 101, 102].map(id => `<article data-testid="tweet"><a href="/demo/status/${id}"><time></time></a>
    ${'<div data-testid="tweetPhoto"></div>'.repeat(3)}</article>`).join("");
  t.mock.method(globalThis, "fetch", async url => {
    if (String(url).includes("syndication.twimg.com")) return Response.json({ text: "补充文字" });
    if (String(url).includes("101-1")) return new Response(null, { status: 503 });
    return new Response("image", { headers: { "content-type": "image/jpeg" } });
  });
  const { day, log } = await runBatch(t, html, {
    platforms: { ...aiSources, x: { enabled: true, keywords: ["旅行"], perRun: 1 } },
    details: { 100: post(100, 0), 101: post(101, 3), 102: post(102, 3) }
  });
  assert.equal(day.failed, 2);
  assert.ok(log.some(row => /0\/3/.test(row.reason)));
  assert.ok(log.some(row => /2\/3/.test(row.reason)));
  const entries = docs.get(INDEX_KEY);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].imageCount, 3);
  assert.deepEqual(docs.get(`collect-images:${entries[0].id}`).map(img => img.srcUrl), post(102, 3).images.map(img => img.url));
});

test("搜索结果按图片语义排除：标题不含排除词也跳过；提及排除词的正常正文可入库", async t => {
  docs.clear();
  const { createImageBitmap, OffscreenCanvas } = globalThis;
  t.after(() => { docs.clear(); Object.assign(globalThis, { createImageBitmap, OffscreenCanvas }); });
  globalThis.createImageBitmap = async () => ({ width: 900, height: 600, close() {} });
  globalThis.OffscreenCanvas = class {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext() { return { drawImage() {} }; }
    async convertToBlob() { return new Blob([`${this.width}x${this.height}`], { type: "image/jpeg" }); }
  };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    if (url !== aiEndpoint) return new Response("image", { headers: { "content-type": "image/jpeg" } });
    const content = JSON.parse(body).messages[1].content;
    requests.push(content);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ exclude: Array.isArray(content), category: "衣着暴露" }) } }] });
  });
  const html = [100, 101].map(id => `<a href="/pin/${id}/"><img alt="缩略图"></a>`).join("");
  const { day, log } = await runBatch(t, html, {
    platforms: { ...aiSources, pinterest: { enabled: true, keywords: ["旅行"], perRun: 1, aiExclude: "衣着暴露" } },
    details: {
      100: { title: "海边旅行", text: "晴天", author: "隐私作者", videos: [], images: [{ url: "https://media.example.test/1.jpg" }, { url: "https://media.example.test/2.jpg" }] },
      101: { title: "衣着暴露是什么意思？", text: "服装规范说明", videos: [] }
    }, loadAI: async () => AI_TEST_CONFIG
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(JSON.parse(requests[0][0].text), { exclude: ["衣着暴露"], title: "海边旅行", text: "晴天", imageCount: 2 });
  assert.equal(requests[0].length, 3);
  assert.equal(requests[0][2].image_url.url, `data:image/jpeg;base64,${btoa("768x512")}`);
  assert.doesNotMatch(JSON.stringify(requests), /隐私作者|media.example.test/);
  assert.equal(day.skipped, 1);
  assert.equal(day.counts.pinterest, 1);
  assert.equal(log.find(row => row.status === "skipped").reason, "AI 排除：衣着暴露");
  assert.deepEqual(docs.get(INDEX_KEY).map(row => row.title), ["衣着暴露是什么意思？"]);
});

test("视频封面通过 Anthropic 图片块审核，命中不下载视频，无封面不放行", async t => {
  docs.clear();
  const { createImageBitmap, OffscreenCanvas } = globalThis;
  t.after(() => { docs.clear(); Object.assign(globalThis, { createImageBitmap, OffscreenCanvas }); });
  globalThis.createImageBitmap = async () => ({ width: 120, height: 80, close() {} });
  globalThis.OffscreenCanvas = class {
    getContext() { return { drawImage() {} }; }
    async convertToBlob() { return new Blob(["preview"], { type: "image/jpeg" }); }
  };
  const poster = "https://media.example.test/cover.jpg";
  const url = "https://media.example.test/video.mp4";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (target, { body }) => {
    calls.push(target);
    if (target === poster) return new Response("poster", { headers: { "content-type": "image/jpeg" } });
    const parts = JSON.parse(body).messages[0].content;
    assert.deepEqual(parts[1], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: btoa("preview") } });
    return Response.json({ content: [{ type: "text", text: '{"exclude":true}' }] });
  });
  const html = [100, 101].map(id => `<a href="/pin/${id}/"><img alt="缩略图"></a>`).join("");
  const { day } = await runBatch(t, html, {
    platforms: { ...aiSources, pinterest: { enabled: true, aiExclude: "血腥画面" } },
    details: { 100: { videos: [{ url, poster }] }, 101: { videos: [{ url }] } },
    loadAI: async () => ({ ...AI_TEST_CONFIG, protocol: "anthropic" })
  });
  assert.deepEqual(calls, [poster, "https://ai.example.test/v1/messages"]);
  assert.equal(day.skipped, 2);
  assert.equal(docs.has(INDEX_KEY), false);
});

test("首页符合正向关键词仍需通过排除审核，模型返回异常不入库", async t => {
  docs.clear();
  t.after(() => docs.clear());
  const replies = ['{"match":true}', '{"exclude":true}', '{"match":true}', '{"exclude":"false"}'];
  t.mock.method(globalThis, "fetch", async () => Response.json({ choices: [{ message: { content: replies.shift() } }] }));
  const html = [100, 101].map(id => `<a href="/pin/${id}/"><img alt="缩略图"></a>`).join("");
  const { day, log } = await runBatch(t, html, {
    platforms: { ...aiSources, pinterest: { enabled: true, aiKeywords: "旅行", aiExclude: "引流广告" } },
    details: { 100: { title: "旅游攻略", text: "加我领券", videos: [] }, 101: { title: "攻略二", videos: [] } },
    loadAI: async () => AI_TEST_CONFIG
  });
  assert.equal(replies.length, 0);
  assert.equal(day.skipped, 1);
  assert.equal(day.failed, 1);
  assert.match(log[0].reason, /有效的排除结果/);
  assert.equal(docs.has(INDEX_KEY), false);
});

test("首页 AI 对每条详情按任一关键词筛选，命中后才下载入库，搜索仍用平台结果", async (t) => {
  docs.clear();
  t.after(() => docs.clear());
  const pinterest = [100, 101, 102, 103].map(id => `<a href="/pin/${id}/"><img alt="缩略图"></a>`).join("");
  const threads = '<article><a href="/@demo/post/Abc_9"><time>今天</time></a><span dir="auto">旅行</span></article>';
  const details = {
    100: { title: "抽奖", text: "送一个动画手办" },
    101: { title: "周末安排", text: "在家烤面包" },
    102: { title: "新番周边", text: "这套手办还原了经典动画角色" },
    103: { title: "港片放映", text: "花样年华重映" },
    Abc_9: { title: "旅行笔记", text: "海边步道", videos: [] }
  };
  for (const id of [100, 101, 102, 103]) {
    Object.assign(details[id], { author: "未发给 AI 的作者", images: [{ url: `https://media.example.test/${id}.png` }], videos: [] });
  }
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    if (url !== aiEndpoint) {
      requests.push(url);
      return new Response("image", { headers: { "content-type": "image/png" } });
    }
    const [system, user] = JSON.parse(body).messages;
    assert.match(system.content, /任意一个/);
    const input = JSON.parse(user.content);
    assert.deepEqual(Object.keys(input).sort(), ["keywords", "text", "title"]);
    assert.deepEqual(input.keywords, ["二次元", "梁朝伟"]);
    requests.push(input.text);
    return Response.json({ choices: [{ message: { content: input.text === "在家烤面包" ? '{"match":false}' : '```json\n{"match":true}\n```' } }] });
  });

  const { day, log, events } = await runBatch(t, { pinterest, threads }, {
    platforms: { ...aiSources,
      pinterest: { enabled: true, perRun: 2, aiKeywords: "二次元、梁朝伟", blockWords: ["抽奖"] },
      threads: { enabled: true, perRun: 1, keywords: ["旅行"], aiKeywords: ["二次元"] }
    },
    details, loadAI: async () => AI_TEST_CONFIG
  });
  assert.deepEqual(requests, ["在家烤面包", "这套手办还原了经典动画角色", "https://media.example.test/102.png", "花样年华重映", "https://media.example.test/103.png"]);
  assert.deepEqual(day.counts, { pinterest: 2, threads: 1 });
  assert.equal(day.skipped, 2);
  assert.deepEqual(log.filter(row => row.status === "skipped").map(row => row.reason), ["AI 判断与关键词均不相关", "标题含屏蔽词「抽奖」"]);
  assert.deepEqual(docs.get(INDEX_KEY).map(row => row.title), ["旅行笔记", "港片放映", "新番周边"]);
  assert.deepEqual(events.filter(([op]) => op === "open").map(([, url]) => url), [
    "https://www.pinterest.com/", "https://www.threads.com/search?q=%E6%97%85%E8%A1%8C"
  ]);
});

test("AI 接口失败时停止该来源，保留失败原因并继续其他平台", async (t) => {
  t.after(() => docs.clear());
  const pinterest = [100, 101].map(id => `<a href="/pin/${id}/"><img alt="缩略图"></a>`).join("");
  const threads = '<article><a href="/@demo/post/Abc_9"><time>今天</time></a><span dir="auto">旅行</span></article>';
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, aiEndpoint);
    return Response.json({ error: { message: "返回体中的敏感内容" } }, { status: 429 });
  });
  const { events, day, log } = await runBatch(t, { pinterest, threads }, {
    platforms: { ...aiSources,
      pinterest: { enabled: true, perRun: 2, aiKeywords: ["梁朝伟"] },
      threads: { enabled: true, perRun: 1 }
    },
    details: { 100: { title: "港片放映", text: "花样年华重映", videos: [] }, 101: { title: "另一条" } },
    loadAI: async () => AI_TEST_CONFIG
  });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(events.filter(([op]) => op === "collect").length, 2);
  assert.deepEqual(day.counts, { threads: 1 });
  assert.equal(day.failed, 1);
  assert.equal(log.find(row => row.platform === "pinterest").reason, "AI 筛选请求失败，请检查接口、模型和额度");
});

test("跨页勾选可反复搜索、切平台和全选，刷新只清理已离库的编号", async (t) => {
  t.after(() => docs.clear());
  const make = (id, title, platform = "xhs") => ({ id, title, platform, kind: "article", collectedAt: 1, markdown: title });
  const records = [
    make("a", "山路"), make("b", "海边", "instagram"), make("c", "林间"),
    ...Array.from({ length: 118 }, (_, i) => make(`filler${i}`, `填充 ${i}`, "x")),
    make("tail", "山顶")
  ];
  docs.set(INDEX_KEY, records.map(indexEntryOf));
  for (const item of records) docs.set(recordKey(item.id), item);
  const { sender } = await openShelf(t);
  const { window } = globalThis;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const search = $("#shelf-search");
  const checkAll = $("#shelf-check-all");
  const keep = $("#shelf-keep-visible");
  function assertSelection(total, hidden = 0) {
    assert.equal($("#shelf-selected").textContent, `已选 ${total} 条` + (hidden ? ` · 隐藏 ${hidden} 条` : ""));
    assert.equal($("#shelf-batch-scope").textContent, hidden ? `操作全部 ${total} 条` : "");
    assert.equal(keep.hidden, !hidden);
    assert.equal(document.querySelectorAll(".shelf-check:checked").length, total - hidden);
    assert.equal(document.querySelectorAll(".shelf-item.is-checked").length, total - hidden);
  }

  $("#shelf-select").click();
  $('[data-id="a"]').click();
  $('[data-id="b"]').click();
  $('[data-filter="xhs"]').click();
  assertSelection(2, 1);
  assert.ok(checkAll.indeterminate);
  checkAll.click();
  assertSelection(4, 1);
  assert.ok(checkAll.checked && !checkAll.indeterminate);
  checkAll.click();
  assertSelection(1, 1);
  assert.ok(!checkAll.checked && !checkAll.indeterminate);

  $('[data-id="a"]').click();
  $('[data-filter="all"]').click();
  $("[data-shelf-more]").click();
  $('[data-id="tail"]').click();
  assertSelection(3);
  search.value = "山";
  search.dispatchEvent(new window.Event("input"));
  t.mock.timers.tick(120);
  assert.deepEqual(titles(), ["山路", "山顶"]);
  assertSelection(3, 1);
  $('[data-id="a"] input').click();
  assertSelection(2, 1);
  $('[data-id="a"] input').click();
  sender.postMessage({ type: "saved" });
  await tick();
  assertSelection(3, 1);
  search.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal(search.value, "");
  assert.equal(titles().length, 120);
  assertSelection(3, 1);

  const incoming = make("incoming", "新入库", "x");
  sender.postMessage({ type: "collect", entry: indexEntryOf(incoming) });
  assertSelection(3, 1);
  assert.equal($('[data-id="incoming"] input').checked, false);
  checkAll.click();
  assertSelection(121, 1);
  checkAll.click();
  assertSelection(1, 1);
  $('[data-id="b"]').click();
  $("[data-shelf-more]").click();
  assert.equal($('[data-id="tail"] input').checked, true);
  assertSelection(2);
  $('[data-filter="instagram"]').click();
  assertSelection(2, 1);
  keep.focus();
  keep.click();
  assertSelection(1);
  assert.equal(document.activeElement, checkAll);
  $('[data-filter="xhs"]').click();
  assert.equal($('[data-id="tail"] input').checked, false);
  $('[data-id="a"]').click();
  assertSelection(2, 1);
  docs.set(INDEX_KEY, records.filter((item) => item.id !== "b").map(indexEntryOf));
  sender.postMessage({ type: "collect" });
  await tick();
  assertSelection(1);
  assert.ok($('[data-id="a"] input').checked);
  assert.ok($("#batch-compose").disabled);
});
