import test, { after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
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
      export const putDoc = async (key, value) => docs.set(key, structuredClone(value));
      export const delDoc = async key => docs.delete(key);
      export const updateDoc = async (key, mutate) => putDoc(key, mutate(await getDoc(key)));
      export const readCollectIndex = async () => (await getDoc('collect-index')) || [];
      export const loadCollection = async id => ({record: await getDoc('collect:' + id), images: [], videos: []});
    ` };
  }
});
after(() => hooks.deregister());

const { docs, INDEX_KEY, recordKey, indexEntryOf } = await import(db);
const { runBatch } = await import("./batch-fixture.js");
setupDom();
const { window } = globalThis;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const $ = (sel) => document.querySelector(sel);
const titles = () => [...document.querySelectorAll(".shelf-title")].map((el) => el.textContent);

async function openShelf(t) {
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
  Object.assign(globalThis, {
    location: window.location, MutationObserver: window.MutationObserver, BroadcastChannel: Channel,
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async () => null } }
  });
  Object.defineProperty(document, "hidden", { value: false, writable: true });
  document.documentElement.innerHTML = readFileSync(new URL("../app/collect.html", import.meta.url), "utf8");
  await import("../app/collect.js");
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await tick();
  t.after(() => window.close());
  return { notices, sender: new Channel("inkstream:sync") };
}

test("批量页逐条保存，另一个窗口的素材库实时插入并保留正在看的详情", async (t) => {
  const { notices, sender } = await openShelf(t);
  assert.ok($(".shelf-empty"));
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
  const detail = $(".detail-scroll");
  const row = $(".shelf-item.active");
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
  $(".shelf-title").click();
  await tick();
  save("second", "白鹭（更新）", "first");
  await tick();
  assert.equal($(".detail-title").textContent, "白鹭（更新）");
  assert.equal($(".shelf-item.active").dataset.id, "second");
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
});
