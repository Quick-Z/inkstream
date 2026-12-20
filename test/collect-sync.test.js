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
const { window } = globalThis;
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
  $(".detail-scroll").scrollTop = 135;
  $('[data-act="favorite"]').click();
  $("#shelf-select").click();
  $(".shelf-item.active .shelf-check").click();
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
