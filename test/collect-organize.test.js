import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupDom } from "./helpers/dom.js";
import { saveCollection } from "../shared/collect-core.js";
import { indexEntryOf, moveCollectionToTrash, restoreCollectionFromTrash, purgeCollectTrash, saveSinglePost, reconcileCollectIndex } from "../shared/collect-db.js";
import { changeLibrary, readLibrary, readConverted, COLLECT_LIBRARY_KEY, CONVERTED_KEY, conversionLinks } from "../app/collect-library.js";
import { PUSH_HISTORY_KEY } from "../shared/push-history.js";

// 保留真实的 IndexedDB 调用、页面脚本和文稿创建逻辑。记录读键，事务中止时不提交写入。
function memoryDb(t, data = {}) {
  const before = globalThis.indexedDB;
  const docs = new Map(Object.entries(data));
  const reads = [];
  function request(result) {
    const req = { result: structuredClone(result) };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  function transaction() {
    let aborted = false;
    const writes = new Map();
    const store = {
      get(key) { reads.push(key); return request(docs.get(key)); },
      getAllKeys: () => request([...docs.keys()]),
      getAll: () => request([...docs.values()]),
      put: (value, key) => writes.set(key, structuredClone(value)),
      delete: (key) => writes.set(key, undefined)
    };
    const tx = { objectStore: () => store, abort() { aborted = true; } };
    queueMicrotask(() => queueMicrotask(() => {
      if (aborted) return tx.onabort?.();
      for (const [key, value] of writes) {
        if (value === undefined) docs.delete(key);
        else docs.set(key, value);
      }
      tx.oncomplete?.();
    }));
    return tx;
  }
  globalThis.indexedDB = { open() {
    const req = { result: { transaction } };
    queueMicrotask(() => req.onsuccess());
    return req;
  } };
  t.after(() => { globalThis.indexedDB = before; });
  return { docs, reads };
}

const post = (id, title, kind = "article", platform = "xhs") => ({
  id, title, kind, platform, author: "小池", collectedAt: Date.now(), url: `https://example.org/${id}`,
  text: `${title}正文`, markdown: `${title}正文`, imageCount: 0, videoCount: 0, notes: []
});

test("素材收藏和合集经实际备份、清理和恢复，排除未导出的素材，按同链接保留的编号找回文稿", async (t) => {
  setupDom();
  const original = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = undefined;
  t.after(() => { localStorage.clear(); globalThis.BroadcastChannel = original; });
  const { createBackup, readBackup, planRestore, applyRestore } = await import("../app/backup.js");
  const { clearLocalResidue } = await import("../app/local-residue.js");
  const { loadUsageData, usageByRecord } = await import("../app/collect-usage.js");
  const { createOutlineFromRecords } = await import("../app/collect-convert.js");
  const first = { ...post("first", "日出"), collectedAt: 1 };
  const second = post("second", "日落");
  const gone = post("gone", "最近删除");
  const { docs } = memoryDb(t, { "collect-index": [first, second], "collect:first": first, "collect:second": second,
    "collect:gone": gone, "collect-trash": [{ id: gone.id, entry: gone, deletedAt: Date.now() }] });
  const article = await createOutlineFromRecords([first.id, second.id], "一日");
  const ids = [first.id, second.id, gone.id];
  changeLibrary({ action: "favorite", ids });
  changeLibrary({ action: "create", ids, name: "一日" });
  const backup = await createBackup();
  const full = await createBackup({ includeTrash: true });
  clearLocalResidue("collect");
  assert.equal(localStorage.getItem(COLLECT_LIBRARY_KEY), null);
  assert.equal(localStorage.getItem(CONVERTED_KEY), null);
  docs.clear();
  const newer = { ...first, id: "new", collectedAt: 2 };
  docs.set("collect:new", newer);
  docs.set("collect-index", [newer]);
  changeLibrary({ action: "create", name: "另一合集" });
  const plan = await planRestore(await readBackup(backup.blob));
  assert.deepEqual(JSON.parse(plan.ls[COLLECT_LIBRARY_KEY]).favorites, ["first", "second"]);
  await applyRestore(plan);
  assert.deepEqual([...readLibrary().favorites], ["new", "second"]);
  assert.deepEqual(readLibrary().groups.map((g) => [g.name, ...g.ids]), [["另一合集"], ["一日", "new", "second"]]);
  const items = docs.get("collect-index");
  const usage = usageByRecord(items, await loadUsageData(items, { reset: true }));
  for (const id of ["new", "second"]) assert.equal(usage.get(id).docs[0].id, article);
  const withTrash = await planRestore(await readBackup(full.blob));
  assert.ok(JSON.parse(withTrash.ls[COLLECT_LIBRARY_KEY]).favorites.includes("gone"));
});

test("同链接重新采集保留编号，回收站中的旧版本不会覆盖新版，恢复冲突保留两份", async (t) => {
  const { docs } = memoryDb(t);
  const first = { ...post("c", "旧版"), videoCount: 1 };
  assert.equal(await saveCollection(first, [], [{ id: "v" }]), false);
  const second = { ...post("next", "新版"), url: first.url };
  assert.equal(await saveCollection(second, [], []), true);
  assert.equal(second.id, first.id);
  assert.equal(docs.get("collect:c").title, "新版");
  assert.deepEqual(docs.get("collect-index"), [indexEntryOf(second)]);
  assert.ok(!docs.has("collect:next") && !docs.has("collect-videos:c"));
  const store = await saveSinglePost({ ...second, id: "store" }, { images: [], videos: [] });
  assert.equal(store.record.id, "c");
  await moveCollectionToTrash("c");
  const another = { ...post("third", "重新入库"), url: first.url };
  assert.equal(await saveCollection(another, [], []), false);
  await assert.rejects(restoreCollectionFromTrash("c"), /同一链接/);
  assert.equal(docs.get("collect-trash")[0].id, "c");
  assert.equal(docs.get("collect-index")[0].id, "third");
  await moveCollectionToTrash("third");
  await restoreCollectionFromTrash("c");
  const dropped = [];
  const n = await purgeCollectTrash({ now: Date.now() + 31 * 86400000, onDrop: (ids) => dropped.push(...ids) });
  assert.equal(n, 1);
  assert.deepEqual(dropped, ["third"]);
  assert.ok(!docs.has("collect:third"));
  assert.ok(docs.has("collect:c"));
  assert.equal(docs.get("collect-index")[0].id, "c");
});

test("旧版索引对账将同链接旧编号和残留正文迁移到最新一条，不动回收站与保留的正文", async (t) => {
  const latest = post("kept", "新版");
  const older = { ...latest, id: "old", collectedAt: 1 };
  const gone = { ...older, id: "gone" };
  const { docs } = memoryDb(t, {
    "collect-index": [latest, latest, older], "collect-trash": [{ id: "gone", entry: gone, deletedAt: Date.now() }],
    "collect:kept": latest, "collect:old": older, "collect:extra": { ...older, id: "extra" }, "collect:gone": gone
  });
  let mapping;
  await reconcileCollectIndex({ onReplace: (replacements) => { mapping = replacements; } });
  assert.deepEqual(mapping, new Map([["old", "kept"], ["extra", "kept"]]));
  assert.deepEqual(docs.get("collect-index"), [latest]);
  assert.deepEqual(docs.get("collect:kept"), latest);
  assert.deepEqual(docs.get("collect:gone"), gone);
});

test("素材库在没有 Chrome API 时可全程本地整理、转稿、合成和恢复", async (t) => {
  setupDom();
  const { window } = globalThis;
  const original = { chrome: globalThis.chrome, BroadcastChannel: globalThis.BroadcastChannel,
    location: globalThis.location, MutationObserver: globalThis.MutationObserver };
  const sent = [];
  let channel;
  class Channel extends EventTarget {
    constructor() { super(); channel ??= this; }
    postMessage(msg) { sent.push(msg); }
    close() {}
  }
  Object.assign(globalThis, { chrome: undefined, BroadcastChannel: Channel,
    location: window.location, MutationObserver: window.MutationObserver });
  Object.defineProperty(document, "hidden", { value: false, writable: true });
  const opened = [];
  window.open = (url) => { opened.push(new URL(url)); return { focus() {} }; };
  const { hideToast } = await import("../app/delete-undo.js");
  t.after(() => {
    window.dispatchEvent(new window.Event("pagehide"));
    hideToast();
    window.close();
    Object.assign(globalThis, original);
  });
  const records = [post("a", "湖畔"), { ...post("b", "海边", "gallery"), imageCount: 1, text: "", markdown: "海边的风\n\n![](inkstream-img:private)" },
    post("c", "山中", "video", "instagram")];
  const { docs, reads } = memoryDb(t, {
    "collect-index": records.map(indexEntryOf), "collect:a": records[0], "collect:b": records[1], "collect:c": records[2],
    "collect-images:b": [{ id: "private", blob: new Blob(["媒体"]) }],
    "article-index": [{ id: "old1", title: "旧稿一" }, { id: "old2", title: "旧稿二" }],
    "article:old1": { source: { id: "a" } }, "article:old2": { source: { id: "a" } },
    "photo-index": [{ id: "old3", title: "旧图文" }], "photo:old3": { title: "无来源的旧图文" }
  });
  localStorage.setItem(CONVERTED_KEY, JSON.stringify({ a: { article: { id: "old2", at: 10 }, photo: { id: "old3", at: 11 } } }));
  document.documentElement.innerHTML = readFileSync(new URL("../app/collect.html", import.meta.url), "utf8");
  await import("../app/collect.js");
  await import("../app/a11y.js");
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const $ = (sel) => document.querySelector(sel);
  const all = (sel) => [...document.querySelectorAll(sel)];
  const ids = () => all("#shelf [data-id]").map((row) => row.dataset.id);
  const change = (sel, value) => {
    const el = $(sel);
    el.value = value;
    el.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  const key = (el, key) => el.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const button = (id) => all(`.modal [data-id="${id}"]`).at(-1);
  const save = async () => { button("save").click(); await tick(); };
  const emit = (data) => channel.dispatchEvent(new MessageEvent("message", { data }));
  await tick();
  const detail = $(".detail-scroll");
  assert.ok(detail);
  detail.scrollTop = 125;
  const assertPosition = () => {
    assert.equal($(".detail-scroll"), detail);
    assert.equal(detail.scrollTop, 125);
    assert.equal($(".detail-title").textContent, "湖畔");
  };

  await t.test("新旧来源合并为三篇，打开已转稿，筛选交集和收藏保留阅读位置", async () => {
    assert.deepEqual(ids(), ["a", "b", "c"]);
    assert.equal(all(".detail-converted [data-doc]").length, 3);
    assert.match($(".detail-converted").textContent, /已转稿 3 篇.*推送暂无记录/);
    $(".detail-converted summary").click();
    $('[data-doc="old1"]').click();
    assert.match(opened.at(-1).pathname, /editor\.html$/);
    assert.equal(opened.at(-1).searchParams.get("doc"), "old1");
    $('[data-doc="old3"]').click();
    assert.match(opened.at(-1).pathname, /photo\.html$/);
    $('[data-act="favorite"]').click();
    $('[data-id="b"] [data-star]').click();
    $("#shelf-favorite").click();
    assert.deepEqual(ids(), ["a", "b"]);
    change("#shelf-kind", "photo");
    assert.deepEqual(ids(), ["b"]);
    change("#shelf-usage", "converted");
    assert.deepEqual(ids(), []);
    change("#shelf-usage", "unused");
    assert.deepEqual(ids(), ["b"]);
    change("#shelf-kind", "");
    change("#shelf-usage", "");
    $("#shelf-favorite").click();
    assertPosition();
  });

  await t.test("无匹配时清除组合筛选和待生效的搜索，保留勾选及上次查看的正文", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const search = $("#shelf-search");
    function type(text) {
      search.value = text;
      search.dispatchEvent(new window.Event("input"));
    }
    $("#shelf-select").click();
    $("#shelf-check-all").click();
    type("海边");
    t.mock.timers.tick(120);
    assert.deepEqual(ids(), ["b"]);
    assert.equal($("#shelf-selected").textContent, "已选 3 条 · 隐藏 2 条");
    assert.equal($("#shelf-keep-visible").textContent, "只保留当前可见");
    $("#shelf-favorite").click();
    $('[data-filter="xhs"]').click();
    change("#shelf-kind", "photo");
    change("#shelf-usage", "converted");
    emit({ type: "saved" });
    await tick();
    assert.deepEqual(ids(), []);
    assert.equal($("#shelf-selected").textContent, "已选 3 条 · 隐藏 3 条");
    assert.equal($("#shelf-keep-visible").textContent, "取消全部勾选");
    assert.ok($("#shelf-check-all").disabled);
    assert.ok(!$("#shelf-check-all").checked && !$("#shelf-check-all").indeterminate);
    assert.match($(".detail-last-viewed:not([hidden])").textContent, /上次查看/);
    assert.ok($(".shelf-empty-last:not([hidden])"));
    assert.equal($("[data-empty-action]").textContent, "清除筛选");
    type("山中");
    $("[data-empty-action]").click();
    assert.equal(document.activeElement, search);
    assert.equal(search.value, "");
    assert.equal($(".filter-trigger-label").textContent, "全部");
    assert.equal($("#shelf-favorite").getAttribute("aria-pressed"), "false");
    assert.equal($("#shelf-kind").value, "");
    assert.equal($("#shelf-usage").value, "");
    assert.deepEqual(ids(), ["a", "b", "c"]);
    const first = $(".shelf-item");
    t.mock.timers.tick(120);
    assert.equal($(".shelf-item"), first);
    assert.ok($(".detail-last-viewed").hidden);
    assert.equal(all(".shelf-check:checked").length, 3);
    assertPosition();

    type("无匹配");
    t.mock.timers.tick(120);
    assert.equal($("[data-empty-action]").textContent, "清除搜索");
    $("[data-empty-action]").click();
    assert.equal($("#shelf-selected").textContent, "已选 3 条");
    $("#shelf-select").click();
  });

  await t.test("批量收藏按全部已选执行，只保留当前可见后只处理剩下的勾选", () => {
    $("#shelf-select").click();
    $("#shelf-check-all").click();
    $("#shelf-favorite").click();
    assert.deepEqual(ids(), ["a", "b"]);
    assert.equal($("#shelf-batch-scope").textContent, "操作全部 3 条");
    assert.equal($("#batch-favorite").textContent, "加入收藏");
    $("#batch-favorite").click();
    assert.equal($(".modal"), null);
    assert.deepEqual([...readLibrary().favorites], ["a", "b", "c"]);
    assert.equal($("#batch-favorite").textContent, "取消收藏");
    change("#shelf-kind", "photo");
    $("#batch-favorite").click();
    assert.equal(readLibrary().favorites.size, 0);
    assert.equal($("#shelf-selected").textContent, "已选 3 条 · 隐藏 3 条");
    $("[data-empty-action]").click();
    $('[data-filter="xhs"]').click();
    $("#shelf-keep-visible").click();
    $("#batch-favorite").click();
    assert.deepEqual([...readLibrary().favorites], ["a", "b"]);
    $('[data-filter="all"]').click();
    assert.equal($('[data-id="c"] input').checked, false);
    $("#shelf-select").click();
    assertPosition();
  });

  await t.test("新建、校验、键盘重命名合集，单条和多选加入、移动与移出", async () => {
    $("#shelf-manage").click();
    button("create").click();
    await save();
    assert.match($(".collect-error").textContent, /合集名称/);
    $(".collect-form input").value = "旧名称";
    await save();
    $("[data-rename]").click();
    const input = $(".collect-form input");
    input.value = "旅行";
    key(input, "Enter");
    await tick();
    assert.equal($(".group-list b").textContent, "旅行");
    button("close").click();
    const group = readLibrary().groups[0].id;
    $('[data-act="groups"]').click();
    await save();
    assert.deepEqual([...readLibrary().groups[0].ids], ["a"]);
    $("#shelf-select").click();
    key($('[data-id="a"]'), " ");
    $('[data-id="b"] input').click();
    assert.equal($("#shelf-selected").textContent, "已选 2 条");
    assert.ok($("#shelf-check-all").indeterminate);
    change("#shelf-group", group);
    assert.deepEqual(ids(), ["a"]);
    assert.equal($("#shelf-selected").textContent, "已选 2 条 · 隐藏 1 条");
    $("#batch-groups").click();
    assert.match($(".collect-dialog").textContent, /已选 2 条素材/);
    await save();
    assert.deepEqual(ids(), ["a", "b"]);
    assert.ok($("#shelf-check-all").checked);
    $("#batch-groups").click();
    $('[data-mode="move"]').click();
    $(".collect-form input").value = "旅行";
    await save();
    assert.match($(".collect-error").textContent, /同名合集/);
    assert.equal(all(".shelf-check:checked").length, 2);
    $(".collect-form input").value = "夏天";
    await save();
    const target = readLibrary().groups[1];
    assert.deepEqual([...target.ids], ["a", "b"]);
    assert.deepEqual(ids(), []);
    assert.equal($("#shelf-selected").textContent, "已选 0 条");
    assert.equal($("#batch-groups").disabled, true);
    assert.ok($("#batch-favorite").disabled && $("#batch-compose").disabled);
    assert.equal(document.activeElement, $("#shelf-select"));
    assert.equal($("[data-empty-action]").textContent, "清除筛选");
    $("[data-empty-action]").click();
    assert.equal($("#shelf-group").value, "");
    // 在全部素材中移动，列表成员没有变化，仍须同步清掉勾选和按钮状态。
    $('[data-id="a"]').click();
    $('[data-id="b"]').click();
    $("#batch-groups").click();
    $('[data-mode="move"]').click();
    await save();
    assert.deepEqual([...readLibrary().groups[0].ids], ["a", "b"]);
    assert.deepEqual(ids(), ["a", "b", "c"]);
    assert.equal(all(".shelf-item.is-checked, .shelf-check:checked").length, 0);
    assert.equal($("#shelf-selected").textContent, "已选 0 条");
    assert.ok($("#batch-groups").disabled && !$("#shelf-check-all").indeterminate);
    $('[data-id="c"]').click();
    change("#shelf-group", group);
    $("#shelf-check-all").click();
    assert.equal($("#shelf-selected").textContent, "已选 3 条 · 隐藏 1 条");
    $("#batch-groups").click();
    $('[data-mode="remove"]').click();
    await save();
    assert.deepEqual(ids(), []);
    assert.equal($("#shelf-selected").textContent, "已选 1 条 · 隐藏 1 条");
    change("#shelf-group", "");
    assert.deepEqual(ids(), ["a", "b", "c"]);
    assert.deepEqual(all(".shelf-item.is-checked").map((it) => it.dataset.id), ["c"]);
    assertPosition();
    key($("#shelf-select"), "Escape");
    assert.ok($("#shelf-batch").hidden);
    $("#shelf-manage").click();
    $("[data-remove]").click();
    button("ok").click();
    await tick();
    assert.equal(readLibrary().groups.length, 1);
    button("close").click();
    assert.deepEqual(ids(), ["a", "b", "c"]);
    assertPosition();
  });

  await t.test("跨筛选合成选中的两条，按列表顺序写文本和安全链接，不读媒体、不推送，刷新后仍能回查", async () => {
    $("#shelf-select").click();
    $('[data-id="b"]').click();
    assert.ok($("#batch-compose").disabled);
    change("#shelf-kind", "long");
    $('[data-id="a"]').click();
    assert.deepEqual(ids(), ["a"]);
    assert.equal($("#shelf-selected").textContent, "已选 2 条 · 隐藏 1 条");
    assert.ok(!$("#batch-compose").disabled);
    $("#batch-compose").click();
    assert.deepEqual(all(".compose-list li").map((el) => el.textContent), ["湖畔", "海边"]);
    $(".collect-form input").value = "两地札记";
    reads.length = 0;
    sent.length = 0;
    await save();
    const [entry] = docs.get("article-index");
    const doc = docs.get(`article:${entry.id}`);
    assert.equal(doc.title, "两地札记");
    assert.match(doc.markdown, /## 湖畔[\s\S]*湖畔正文[\s\S]*https:\/\/example\.org\/a[\s\S]*## 海边[\s\S]*海边的风[\s\S]*https:\/\/example\.org\/b/);
    assert.doesNotMatch(doc.markdown, /山中|private|inkstream-img/);
    assert.deepEqual(doc.sources.map((s) => s.id), ["a", "b"]);
    assert.ok(reads.every((k) => !/(images|videos):/.test(k) && k !== "collect:c"));
    assert.equal(docs.has(`article-images:${entry.id}`), false);
    assert.ok(sent.every((m) => m.type === "collect"));
    assert.equal(opened.at(-1).searchParams.get("doc"), entry.id);
    assert.equal($("#shelf-select").getAttribute("aria-pressed"), "false");
    assert.equal($("#shelf-selected").textContent, "已选 0 条");
    assert.equal($("#shelf-kind").value, "long");
    change("#shelf-kind", "");
    assertPosition();
    localStorage.removeItem(CONVERTED_KEY);
    emit({ type: "restored" });
    await tick();
    assert.ok($(`[data-doc="${entry.id}"]`));
    change("#shelf-usage", "converted");
    assert.deepEqual(ids(), ["a", "b"]);
    change("#shelf-usage", "");
    assertPosition();
  });

  await t.test("多次转稿全部可见，删除或恢复文稿同步打开入口，只把保留的推送记录计入去向", async () => {
    for (const action of ["article", "photo", "article"]) {
      $(`[data-act="${action}"]`).click();
      await tick();
      if (button("new")) { button("new").click(); await tick(); }
    }
    const links = conversionLinks(readConverted().a);
    assert.equal(links.length, 3);
    for (const link of links) assert.ok($(`[data-doc="${link.id}"]`));
    const first = docs.get("article-index").shift();
    docs.set("article-trash", [first]);
    emit({ type: "deleted", id: first.id });
    await tick();
    assert.equal($(`[data-doc="${first.id}"]`), null);
    assert.match($(".detail-converted").textContent, /最近删除/);
    docs.set("article-trash", []);
    docs.get("article-index").unshift(first);
    emit({ type: "created", id: first.id, restored: true });
    await tick();
    assert.ok($(`[data-doc="${first.id}"]`));
    const saved = [{ id: "push", doc: { kind: "article", id: first.id }, platforms: [
      { id: "x", status: "done", published: true }, { id: "instagram", status: "done", waiting: true }, { id: "zhihu", status: "done" }
    ] }];
    globalThis.chrome = { storage: { local: { get: async () => ({ [PUSH_HISTORY_KEY]: saved }) } } };
    document.dispatchEvent(new window.Event("visibilitychange"));
    await tick();
    assert.match($(".detail-converted summary").textContent, /已存草稿 1.*已发布 1.*待确认 1/);
    assert.match($(".detail-converted").textContent, /Instagram/);
    for (const outcome of ["draft", "published", "waiting"]) {
      change("#shelf-usage", outcome);
      assert.deepEqual(ids(), ["a"]);
    }
    saved.length = 0;
    document.dispatchEvent(new window.Event("visibilitychange"));
    await tick();
    assert.deepEqual(ids(), []);
    assert.match($(".detail-converted").textContent, /推送暂无记录/);
    assertPosition();
    change("#shelf-usage", "");
    globalThis.chrome = undefined;
  });

  await t.test("多选支持批量删除进入最近删除，支持一键撤销原位恢复并同步详情与计数", async () => {
    $("#shelf-select").click();
    assert.equal($("#batch-delete").disabled, true);
    $("#shelf-check-all").click();
    assert.equal($("#batch-delete").disabled, false);
    $('[data-filter="xhs"]').click();
    $("#shelf-keep-visible").click();
    assert.equal($("#shelf-selected").textContent, "已选 2 条");
    $("#batch-delete").click();
    await tick();
    $('[data-filter="all"]')?.click();
    assert.deepEqual(ids(), ["c"]);
    assert.equal($("#shelf-trash-count").textContent, "（2）");
    assert.equal(docs.has("collect:a"), true, "移入最近删除后正文应保留");
    assert.equal(docs.has("collect:b"), true, "移入最近删除后正文应保留");
    assert.match($(".undo-toast-text").textContent, /2 条素材/);
    $(".undo-toast-btn").click();
    await tick();
    assert.deepEqual(ids(), ["a", "b", "c"]);
    $("#shelf-select").click();
  });

  await t.test("撤销、最近删除恢复均保留整理与转稿信息，彻底删除才清理，文稿保留", async () => {
    $('[data-act="groups"]').click();
    await save();
    const docId = conversionLinks(readConverted().a)[0].id;
    $("#shelf-select").click();
    $("#shelf-check-all").click();
    change("#shelf-kind", "photo");
    assert.equal($("#shelf-selected").textContent, "已选 3 条 · 隐藏 2 条");
    $('[data-act="delete"]').click();
    await tick();
    assert.equal($("#shelf-selected").textContent, "已选 2 条 · 隐藏 1 条");
    change("#shelf-kind", "");
    assert.deepEqual(ids(), ["b", "c"]);
    $(".undo-toast-btn").click();
    await tick();
    assert.deepEqual(ids(), ["a", "b", "c"]);
    assert.deepEqual(all(".shelf-item.is-checked").map((it) => it.dataset.id), ["b", "c"]);
    $("#shelf-select").click();
    assert.equal($(".detail-title").textContent, "湖畔");
    for (const action of ["restore", "drop"]) {
      $('[data-id="a"] [data-del]').click();
      await tick();
      window.dispatchEvent(new window.Event("pagehide"));
      $("#shelf-trash").click();
      await tick();
      $(`[data-${action}="a"]`).click();
      if (action === "drop") button("ok").click();
      await tick();
      $("#trash-close").click();
      const retained = action === "restore";
      assert.equal(readLibrary().favorites.has("a"), retained);
      assert.equal(readLibrary().groups[0].ids.has("a"), retained);
      assert.equal(!!readConverted().a, retained);
      assert.equal(docs.has("collect:a"), retained);
        assert.ok(docs.has(`article:${docId}`));
    }
  });

  await t.test("删除最后一条后回到输入框，最近删除仍能恢复素材", async () => {
    for (const id of ids()) {
      const del = $(`[data-id="${id}"] [data-del]`);
      del.focus();
      del.click();
      await tick();
      window.dispatchEvent(new window.Event("pagehide"));
    }
    assert.ok($("#shelf-layout[hidden]"));
    assert.equal(document.activeElement, $("#url-input"));
    $(".collect-main > #shelf-trash:not([hidden])").click();
    await tick();
    $('[data-restore="b"]').click();
    await tick();
    assert.ok($("#shelf-layout:not([hidden]) #shelf-trash"));
    assert.equal($(".shelf-item.active").dataset.id, "b");
  });
});
