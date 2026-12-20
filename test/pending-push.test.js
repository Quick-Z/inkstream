import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { historyEntry, MAX_ENTRIES, PUSH_HISTORY_KEY, unverifiedTargets } from "../shared/push-history.js";
import { formatWhen } from "../shared/text.js";
import { hideToast } from "../app/delete-undo.js";
import { pendingPushItems, PENDING_PUSH_HANDLED_KEY as MARKS } from "../app/pending-push.js";

const doc = { kind: "article", id: "a1", title: "山中小记" };
const waiting = { id: "cnblogs", status: "done", waiting: true, waitingStage: "editor" };
const failure = { id: "zhihu", status: "error", message: "图片上传超时" };
const lost = { id: "x", status: "error", message: "未收到发布回执" };
const job = (id, platforms, extra = {}) => ({ id, doc, platforms, status: "done", finishedAt: 100, ...extra });

test("首页沿用新旧回执分类，只保留待确认、需补信息、结果待核实和失败", () => {
  const entry = historyEntry(job("one", [
    { id: "juejin_pin", status: "done", published: true, saved: false },
    { id: "juejin", status: "done", saved: true },
    { id: "csdn", status: "done", label: "已填入草稿" },
    { id: "reddit", status: "queued" }, { id: "watcha", status: "running" },
    { id: "toutiao", status: "error", label: "已取消", aborted: true },
    { id: "cto51", status: "error", label: "已停止" },
    { id: "xhs", status: "error", label: "已中断", message: "任务超时未继续" },
    waiting, { id: "instagram", status: "done", label: "已填好待分享" },
    { id: "wechat", status: "done", saved: false, warning: "请补封面" },
    { id: "wechat_photo", status: "error", needsInfo: true }, lost,
    { id: "facebook", status: "error", aborted: true, uncertain: true },
    { id: "smzdm", status: "error", interrupted: true }, failure
  ], { status: "stopped" }));
  const original = structuredClone(entry);
  const rows = pendingPushItems([entry, job("live", [failure], { status: "running" }), null, { id: "bad", platforms: {} }]);
  assert.deepEqual(rows.map(({ p, outcome }) => [p.id, outcome]), [
    ["cnblogs", "waiting"], ["instagram", "waiting"], ["wechat", "needsInfo"], ["wechat_photo", "needsInfo"],
    ["x", "uncertain"], ["facebook", "uncertain"], ["smzdm", "uncertain"], ["zhihu", "error"]
  ]);
  assert.deepEqual(entry, original);
});

test("同类文稿按平台取最近回执，排队不覆盖旧结果，同名、无编号和不同视频不相互覆盖", () => {
  const history = [
    job("old", [failure, lost, waiting]),
    job("recent", [{ ...failure, status: "done" }, { id: "x", status: "queued" }], { finishedAt: 300 }),
    job("photo", [failure], { doc: { ...doc, kind: "photo" }, finishedAt: 240 }),
    job("other", [failure], { doc: { ...doc, id: "a2" }, finishedAt: 250 }),
    job("legacy", [failure], { doc: null }), job("legacy2", [failure], { doc: {} }),
    ...[1, 2].map((n) => job(`v${n}`, [failure], { doc: { kind: "video", id: "video-draft", title: `视频 ${n}` } }))
  ];
  const rows = pendingPushItems(history);
  assert.deepEqual(rows.map(({ doc, p }) => [doc.title, p.id]), [
    [doc.title, "zhihu"], [doc.title, "zhihu"], [doc.title, "x"], [doc.title, "cnblogs"],
    [undefined, "zhihu"], [undefined, "zhihu"], ["视频 1", "zhihu"], ["视频 2", "zhihu"]
  ]);
  assert.deepEqual(rows.slice(0, 2).map((row) => row.at), [250, 240]);
  assert.equal(history[0].id, "old");
  const legacy = job("unknown-kind", [failure], { doc: { id: doc.id } });
  assert.deepEqual(pendingPushItems([legacy, history[1]]), []);
  assert.equal(pendingPushItems([legacy, history[1], history[2]]).length, 2);
  const many = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => job(`job${i}`, [failure], { doc: {}, finishedAt: i }));
  assert.equal(pendingPushItems(many).at(-1).at, 1);
});

test("部分重试只列一次沿用的回执，保留其处理标记，实际重推或结局变化会重新提醒", () => {
  const first = job("first", [lost, failure]);
  const marks = pendingPushItems([first]).map((row) => row.key);
  const later = job("third", [{ ...lost, carried: true, carriedFrom: first.id }], { retryOf: "next", finishedAt: 300 });
  assert.equal(pendingPushItems([later], marks)[0].handled, true);
  const retry = job("next", [{ ...lost, carried: true }, failure], { retryOf: first.id, finishedAt: 200 });
  for (const history of [[first, retry], [retry]]) {
    const items = pendingPushItems(history, marks);
    assert.deepEqual(items.map((row) => [row.p.id, row.handled]), [["x", true], ["zhihu", false]]);
  }
  assert.equal(pendingPushItems([job("first", [{ ...failure, uncertain: true }])], marks)[0].handled, false);
  assert.equal(pendingPushItems([job("again", [lost])], marks)[0].handled, false);
});

test("新视频回执按文件编号去重，同一个草稿位置换文件后不能消除之前的待核实结果", () => {
  const video = (id, videoId, finishedAt, status) => historyEntry(job(id, [{ id: "youtube_video", status, uncertain: status === "error" }], {
    finishedAt, doc: { kind: "video", id: "video-draft", videoId, title: "同一标题" }
  }));
  const old = video("v1", "a", 1, "error");
  const another = video("v2", "b", 2, "done");
  const latest = video("v3", "a", 3, "done");
  assert.equal(pendingPushItems([old, another])[0].doc.videoId, "a");
  assert.deepEqual(pendingPushItems([old, another, latest]), []);
});

// 仅模拟本机存储和导航，首页结构、回执归类、弹窗及链接生成均使用实际模块。
async function home(t, history = [], marks) {
  const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
  const { window } = new JSDOM(html, { url: "https://local.test/app/index.html", pretendToBeVisual: true });
  const values = { [PUSH_HISTORY_KEY]: history, [MARKS]: marks };
  const writes = [], listeners = [], opened = [], messages = [];
  const change = (key, value) => {
    const oldValue = values[key];
    if (value === undefined) delete values[key];
    else values[key] = structuredClone(value);
    for (const fn of listeners) fn({ [key]: { oldValue, newValue: value } }, "local");
  };
  const local = {
    get: async (key) => ({ [key]: structuredClone(values[key]) }),
    async set(patch) {
      for (const [key, value] of Object.entries(patch)) { writes.push(key); change(key, value); }
    },
    async remove(key) { writes.push(key); change(key); }
  };
  const chrome = {
    storage: { local, onChanged: { addListener: (fn) => listeners.push(fn) } },
    runtime: { sendMessage: (msg) => messages.push(msg) }
  };
  window.open = (url) => { opened.push(new URL(url)); return { focus() {} }; };
  const globals = { window, document: window.document, Node: window.Node, chrome };
  const old = Object.fromEntries(Object.keys(globals).map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  t.after(() => {
    document.querySelector(".pending-push-modal .modal-close")?.click();
    hideToast();
    window.close();
    Object.assign(globalThis, old);
  });
  await import(`../app/pending-push.js?case=${encodeURIComponent(t.name)}`);
  await tick();
  const $ = (selector) => document.querySelector(selector);
  const click = async (selector) => {
    const node = $(selector);
    assert.ok(node, selector);
    node.focus();
    node.click();
    if (node.getAttribute("aria-haspopup") === "dialog") await t.waitFor(() => assert.ok($(".pending-push-modal")));
    await tick();
  };
  return { $, click, change, local, values, writes, opened, messages, window };
}

test("入口按需显示，多窗口标记、撤销、清空记录时同步刷新弹窗，始终不改真实回执", async (t) => {
  const { $, click, change, values, writes, messages, opened } = await home(t);
  const entry = $(".recent-head #recent-more + #pending-push");
  assert.ok(entry.hidden);
  const entryData = job("recent", [lost], { finishedAt: Date.now() });
  change(PUSH_HISTORY_KEY, [entryData]);
  await tick();
  assert.equal(entry.hidden, false);
  assert.match(entry.textContent, /待处理.*1 项/);
  await click("#pending-push");
  assert.equal($(".pending-push-item time").textContent, formatWhen(entryData.finishedAt, { time: "always" }));
  assert.match($(".pending-push-modal").textContent, /结果待核实.*避免重复投稿/);
  assert.doesNotMatch($(".pending-push-modal").textContent, /已发布|重推|重试/);
  await click(".pending-push-mark");
  await t.waitFor(() => assert.ok(entry.hidden));
  assert.equal($(".pending-push-item"), null);
  const marks = values[MARKS];
  assert.equal(marks.length, 1);
  assert.doesNotMatch(JSON.stringify(marks), /山中小记|未收到发布回执/);
  assert.deepEqual(unverifiedTargets(doc, ["x"], values[PUSH_HISTORY_KEY]), [{ id: "x", jobId: "recent" }]);
  await click('.pending-push-modal [data-id="close"]');
  await click("#ver-foot .pending-push-archive");
  assert.equal($(".pending-push-mark").textContent, "取消标记");
  await click(".pending-push-mark");
  await t.waitFor(() => assert.equal(entry.hidden, false));
  assert.equal(values[MARKS], undefined);
  await click(".pending-push-modal .seg button");
  assert.ok($(".pending-push-item"));
  change(MARKS, marks);
  await tick();
  assert.ok(entry.hidden);
  assert.equal($(".pending-push-item"), null);
  assert.deepEqual(writes, [MARKS, MARKS]);
  assert.deepEqual(values[PUSH_HISTORY_KEY], [entryData]);
  assert.deepEqual([messages, opened], [[], []]);
  change(PUSH_HISTORY_KEY, undefined);
  await tick();
  assert.equal($("#ver-foot .pending-push-archive"), null);
  assert.match($(".pending-push-modal .seg").textContent, /待处理 0 项已处理 0 项/);
});

test("只从已知平台生成核对链接，文稿编号仅作查询参数，已删除文稿不误开另一篇", async (t) => {
  const id = "p1&new=1#片段";
  const history = [
    job("p", [{ ...failure, message: "<img onerror=bad()>", url: "javascript:bad()", tabId: 88 }], {
      doc: { kind: "photo", id, title: "<script>bad()</script>", href: "https://unknown.test" }
    }),
    job("a", [waiting]), job("v", [{ id: "youtube_video", status: "done", waiting: true, saved: true }], {
      doc: { kind: "video", id: "video-draft", videoId: "file-1" }
    }),
    job("old-video", [failure], { doc: { kind: "video", id: "video-draft" } }),
    job("u", [{ id: "__proto__", status: "error", url: "https://unknown.test" }], { doc: { kind: "__proto__", id } })
  ];
  const { $, click, opened, messages } = await home(t, history);
  const docs = { "photo-index": [{ id }], "article-index": [{ id: doc.id }], "video-draft": { file: { editId: "file-1" } } };
  const request = (result) => {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  };
  const original = globalThis.indexedDB;
  globalThis.indexedDB = { open: () => request({ transaction: () => ({ objectStore: () => ({ get: (key) => request(docs[key]) }) }) }) };
  t.after(() => { globalThis.indexedDB = original; });
  await click("#pending-push");
  assert.equal($(".pending-push-list img, .pending-push-list script"), null);
  assert.equal($(".pending-push-item h3").textContent, "<script>bad()</script>");
  const links = [...document.querySelectorAll(".pending-push-list a")];
  assert.deepEqual(links.map((link) => link.hostname), ["www.zhihu.com", "i.cnblogs.com", "studio.youtube.com", "www.zhihu.com"]);
  assert.ok(links.every((link) => link.protocol === "https:" && link.rel.includes("noopener") && link.target === "_blank"));
  assert.equal($(".pending-push-item:nth-child(4) button:not(.pending-push-mark)"), null);
  assert.equal($(".pending-push-item:last-child button:not(.pending-push-mark)"), null);
  assert.deepEqual(opened, []);
  for (const i of [1, 2, 3]) await click(`.pending-push-item:nth-child(${i}) button:not(.pending-push-mark)`);
  assert.deepEqual(opened.map((url) => url.pathname.split("/").at(-1)), ["photo.html", "editor.html", "video.html"]);
  assert.deepEqual(opened.map((url) => [...url.searchParams]), [[["doc", id]], [["doc", doc.id]], []]);
  docs["article-index"] = [{ id: "other" }];
  await click(".pending-push-item:nth-child(2) button:not(.pending-push-mark)");
  assert.equal(opened.length, 3);
  assert.match($("#toast").textContent, /找不到这篇文稿/);
  docs["video-draft"].file.editId = "file-2";
  await click(".pending-push-item:nth-child(3) button:not(.pending-push-mark)");
  assert.equal(opened.length, 3);
  assert.match($("#toast").textContent, /视频草稿已更换/);
  assert.deepEqual(messages, []);
});

test("已处理项目重开首页仍可恢复，两个平台同时标记不会互相覆盖，写入失败保留原状态", async (t) => {
  const history = [job("both", [failure, waiting])];
  const marks = pendingPushItems(history).map((item) => item.key);
  const { $, click, values, local } = await home(t, history, marks);
  assert.ok($("#pending-push").hidden);
  await click("#ver-foot .pending-push-archive");
  for (const btn of document.querySelectorAll(".pending-push-mark")) btn.click();
  await t.waitFor(() => assert.equal(values[MARKS], undefined));
  await click(".pending-push-modal .seg button");
  const fail = t.mock.method(local, "set", async () => { throw new Error("本机空间不足"); });
  await click(".pending-push-mark");
  await t.waitFor(() => assert.match($("#toast").textContent, /本机空间不足/));
  assert.equal(values[MARKS], undefined);
  assert.equal(document.querySelectorAll(".pending-push-mark").length, 2);
  fail.mock.restore();
  for (const btn of document.querySelectorAll(".pending-push-mark")) btn.click();
  await t.waitFor(() => assert.deepEqual(values[MARKS], marks));
});

test("连续部分重试替换旧任务时迁移已处理标记，下一次独立推送仍会提醒", async (t) => {
  const history = [job("original", [lost, failure])];
  const marks = [pendingPushItems(history)[0].key];
  const { $, change, values, writes } = await home(t, history, marks);
  for (const [id, retryOf] of [["retry1", "original"], ["retry2", "retry1"]]) {
    const next = [job(id, [{ ...lost, carried: true }, failure], { retryOf })];
    change(PUSH_HISTORY_KEY, next);
    await t.waitFor(() => assert.deepEqual(values[MARKS], [pendingPushItems(next)[0].key]));
    assert.equal($("#pending-push span").textContent, "1 项");
    assert.deepEqual(values[PUSH_HISTORY_KEY], next);
  }
  assert.deepEqual(writes, [MARKS, MARKS]);
  change(PUSH_HISTORY_KEY, [job("later", [lost, failure])]);
  await tick();
  assert.equal($("#pending-push span").textContent, "2 项");
});

test("较慢的旧窗口读取不能盖住新回执，返回前台时对齐未收到通知的变更", async (t) => {
  const { $, click, change, local, values, window } = await home(t, [job("first", [waiting])]);
  await click("#pending-push");
  const read = local.get;
  let resume;
  t.mock.method(local, "get", (key) => {
    const result = read(key);
    if (key === PUSH_HISTORY_KEY && !resume) return new Promise((resolve) => { resume = () => resolve(result); });
    return result;
  });
  change(PUSH_HISTORY_KEY, [job("slow", [failure, waiting])]);
  change(PUSH_HISTORY_KEY, [job("fast", [lost])]);
  await tick();
  resume();
  await tick();
  assert.equal($("#pending-push span").textContent, "1 项");
  assert.equal($(".pending-push-item .tag").textContent, "结果待核实");
  values[PUSH_HISTORY_KEY] = [];
  window.dispatchEvent(new window.Event("focus"));
  await tick();
  assert.ok($("#pending-push").hidden);
  assert.equal($(".pending-push-item"), null);
});
