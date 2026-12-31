import test from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";
import { mountQuickSearch, registerQuickOpen, searchIndex } from "../app/quick-search.js";
import { isMac } from "../app/keys.js";

test("快速搜索只读索引和视频元信息，按时间排序，单项失败仍能找到其他内容", async () => {
  const reads = [];
  const index = await searchIndex(async key => {
    reads.push(key);
    if (key === "article-index") return [{ id: "a?b", title: "长文", updatedAt: 12 }];
    if (key === "photo-index") throw new Error("读取失败");
    if (key === "video-draft") return { file: { name: "风景.mp4" }, updatedAt: 20 };
    return [{ id: "1", author: "视频作者", title: "落日", collectedAt: 16, cover: "大图" }];
  });
  assert.deepEqual(reads, ["article-index", "photo-index", "collect-index", "video-draft"]);
  assert.equal(index.partial, true);
  assert.deepEqual(index.rows.map(item => item.href), ["video.html", "collect.html?id=1", "editor.html?doc=a%3Fb"]);
  assert.match(index.rows[1].type, /视频作者/);
  assert.equal(index.rows[1].cover, undefined);
});

test("快捷键保留链接编辑，搜索不抢输入法回车、可键盘跳转且尊重弹窗", async () => {
  setupDom();
  const { window } = globalThis;
  document.body.innerHTML = '<header class="topbar"><div class="top-actions"></div></header><textarea></textarea><div class="modal-mask"></div>';
  const dialog = window.HTMLDialogElement.prototype;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; this.dispatchEvent(new window.Event("close")); };
  const text = document.querySelector("textarea");
  const visits = [];
  mountQuickSearch({ here: "editor.html", navigate: page => visits.push(page.key), pages: [
    { key: "plan", href: "index.html#plan", label: "内容计划" },
    { key: "history", href: "index.html#history", label: "推送记录" }
  ] });
  const press = (node, key, props) => node.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...props }));
  const mod = isMac ? { metaKey: true } : { ctrlKey: true };
  assert.ok(press(text, "k", { ...mod, shiftKey: true }));
  document.querySelector(".modal-mask").remove();
  assert.ok(press(text, "k", mod));
  assert.equal(document.querySelector("dialog"), null);
  assert.equal(press(text, "K", { ...mod, shiftKey: true }), false);
  const input = document.querySelector("dialog input");
  assert.equal(input, document.activeElement);
  press(input, "ArrowDown");
  press(input, "Enter", { isComposing: true });
  assert.deepEqual(visits, []);
  press(input, "Enter");
  assert.deepEqual(visits, ["history"]);
  assert.equal(document.querySelector("dialog").open, false);
  document.querySelector('.topbar button[aria-label="全局搜索"]').click();
  assert.equal(document.querySelector("dialog").open, true);
  assert.equal(document.querySelector('[role=option][aria-selected=true] span').textContent, "内容计划");
});

function memoryIndex(t, data) {
  const prev = globalThis.indexedDB;
  function req(result) {
    const r = { result: structuredClone(result) };
    queueMicrotask(() => r.onsuccess?.());
    return r;
  }
  globalThis.indexedDB = {
    open() {
      const r = { result: { transaction: () => ({ objectStore: () => ({ get: (k) => req(data[k]) }) }) } };
      queueMicrotask(() => r.onsuccess());
      return r;
    }
  };
  t.after(() => { globalThis.indexedDB = prev; });
}

test("同类型页面用全局搜索切稿时原地切换且不新开标签，保存失败留在原稿，新建仍开新标签", async (t) => {
  setupDom();
  const { window } = globalThis;
  const dialog = window.HTMLDialogElement.prototype;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; this.dispatchEvent(new window.Event("close")); };
  document.body.innerHTML = '<header class="topbar"><div class="top-actions"></div></header>';
  memoryIndex(t, {
    "article-index": [
      { id: "a1", title: "当前长文", updatedAt: 200 },
      { id: "a2", title: "目标长文", updatedAt: 100 }
    ],
    "photo-index": [{ id: "p1", title: "另一篇图文", updatedAt: 50 }]
  });

  const openedTabs = [];
  const prevChrome = globalThis.chrome;
  const prevOpen = window.open;
  window.open = (url, name) => { openedTabs.push({ url: String(url), name }); return { focus() {} }; };
  globalThis.chrome = {
    tabs: {
      getCurrent: async () => ({ id: 1, windowId: 1, index: 0 }),
      query: async () => [],
      update: async () => {},
      create: async ({ url }) => { openedTabs.push({ url: String(url), via: "create" }); return { id: 9 }; }
    }
  };
  t.after(() => {
    globalThis.chrome = prevChrome;
    window.open = prevOpen;
  });

  let currentId = "a1";
  let saveOk = true;
  const switched = [];
  const unregister = registerQuickOpen(async ({ file, id }) => {
    assert.equal(file, "editor.html");
    if (id === currentId) return true;
    switched.push(id);
    if (!saveOk) return false;
    currentId = id;
    return true;
  });
  t.after(unregister);

  mountQuickSearch({
    here: "editor.html",
    navigate: () => {},
    pages: [{ key: "long", label: "长文", href: "editor.html", fresh: true }]
  });

  const tick = () => new Promise((r) => setImmediate(r));
  const openAndPick = async (label) => {
    document.querySelector(".quick-launch").click();
    await tick();
    const opt = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent.includes(label));
    assert.ok(opt, `应找到选项：${label}`);
    opt.click();
    await tick();
  };

  // 1. 选当前正在编辑的长文：直接关闭面板，不切稿也不新开标签
  await openAndPick("当前长文");
  assert.equal(document.querySelector("dialog").open, false);
  assert.deepEqual(switched, []);
  assert.deepEqual(openedTabs, []);

  // 2. 选另一篇长文，但当前稿保存失败：停留在原稿，不新开标签
  saveOk = false;
  await openAndPick("目标长文");
  assert.equal(currentId, "a1");
  assert.deepEqual(openedTabs, []);

  // 3. 保存恢复正常后再选目标长文：原地切换到 a2，不新开标签
  saveOk = true;
  await openAndPick("目标长文");
  assert.equal(currentId, "a2");
  assert.deepEqual(openedTabs, []);

  // 4. 选择「新建长文」(?new=1) 依然新开标签页，避免覆盖当前文稿
  await openAndPick("新建长文");
  assert.equal(openedTabs.length, 1);
  assert.match(openedTabs[0].url, /editor\.html\?new=1/);
  assert.equal(openedTabs[0].name, "_blank");
});

test("跨页用全局搜索打开具体文稿或素材时，优先复用打开同一篇的标签，不覆盖编辑其他文稿的标签", async (t) => {
  setupDom();
  const { window } = globalThis;
  const dialog = window.HTMLDialogElement.prototype;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; this.dispatchEvent(new window.Event("close")); };
  document.body.innerHTML = '<header class="topbar"><div class="top-actions"></div></header>';
  memoryIndex(t, {
    "article-index": [
      { id: "a1", title: "第一篇长文", updatedAt: 200 },
      { id: "a2", title: "第二篇长文", updatedAt: 150 }
    ],
    "collect-index": [{ id: "c9", title: "收藏素材", collectedAt: 100 }]
  });

  const base = new URL("../app/", import.meta.url).href;
  const tabs = [
    { id: 1, windowId: 1, index: 0, url: base + "index.html" },
    { id: 10, windowId: 1, index: 1, url: base + "editor.html?doc=a1" },
    { id: 20, windowId: 1, index: 2, url: base + "collect.html?id=c9" }
  ];
  const focused = [];
  const created = [];
  const prevChrome = globalThis.chrome;
  const prevOpen = window.open;
  window.open = (url, name) => { created.push({ url: String(url), name }); return { focus() {} }; };
  globalThis.chrome = {
    tabs: {
      getCurrent: async () => tabs[0],
      query: async () => tabs,
      update: async (id, patch) => { focused.push({ id, patch }); },
      create: async ({ url }) => { created.push({ url: String(url), via: "create" }); return { id: 99 }; }
    },
    windows: { update: async () => {} }
  };
  t.after(() => {
    globalThis.chrome = prevChrome;
    window.open = prevOpen;
  });

  mountQuickSearch({ here: "index.html", navigate: () => {}, pages: [] });
  const tick = () => new Promise((r) => setImmediate(r));
  const pick = async (label) => {
    document.querySelector(".quick-launch").click();
    await tick();
    const opt = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent.includes(label));
    assert.ok(opt, label);
    opt.click();
    await tick();
  };

  // 1. 第一篇长文已在 tab 10 打开 -> 直接聚焦 tab 10，不新开也不改 URL
  await pick("第一篇长文");
  assert.equal(focused.length, 1);
  assert.equal(focused[0].id, 10);
  assert.equal(created.length, 0);

  // 2. 收藏素材 c9 已在 tab 20 打开 -> 直接聚焦 tab 20
  await pick("收藏素材");
  assert.equal(focused.length, 2);
  assert.equal(focused[1].id, 20);
  assert.equal(created.length, 0);

  // 3. 第二篇长文尚未打开 -> 不覆盖正在编辑第一篇的 tab 10，而是以 _blank 新开标签
  await pick("第二篇长文");
  assert.equal(focused.length, 2);
  assert.equal(created.length, 1);
  assert.match(created[0].url, /editor\.html\?doc=a2/);
  assert.equal(created[0].name, "_blank");
});
