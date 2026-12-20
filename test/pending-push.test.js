import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { historyEntry, MAX_ENTRIES, PUSH_HISTORY_KEY, unverifiedTargets } from "../shared/push-history.js";
import { formatWhen } from "../shared/text.js";
import { hideToast } from "../app/delete-undo.js";
import { pendingPushItems, PENDING_PUSH_HANDLED_KEY as MARKS } from "../app/pending-push.js";
import { openPushHistory } from "../app/push-history-ui.js";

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

// 在首页的实际容器上挂载，不加载其余模块。导航走 jsdom 的原生 hashchange。
async function home(t, history = [], marks, hash = "") {
  const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
  const { window } = new JSDOM(html, { url: `https://local.test/app/index.html${hash}`, pretendToBeVisual: true });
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
    async remove(keys) {
      for (const key of [keys].flat()) { writes.push(key); change(key); }
    }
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
    document.querySelector(".modal-close")?.click();
    hideToast();
    window.close();
    Object.assign(globalThis, old);
  });
  await import(`../app/pending-push.js?case=${encodeURIComponent(t.name)}`);
  await tick();
  const $ = (selector) => document.querySelector(selector);
  const go = async (hash, action = () => { window.location.hash = hash; }) => {
    const changed = hash && hash !== window.location.hash && new Promise((resolve) => window.addEventListener("hashchange", resolve, { once: true }));
    action();
    if (changed) await changed;
    await tick();
  };
  const click = async (selector) => {
    const node = $(selector);
    assert.ok(node, selector);
    node.focus();
    const hash = node.dataset.tab ? `#history?tab=${node.dataset.tab}` : node.hash;
    await go(hash, () => node.click());
  };
  return { $, click, go, change, local, values, writes, opened, messages, window };
}

test("摘要仅显示最优先的两项，平台、图标与状态准确，点第二行定位对应回执", async (t) => {
  const cover = { id: "wechat_photo", status: "done", saved: false, warning: "请补封面" };
  const share = { id: "instagram_video", status: "done", waiting: true };
  const history = [
    job("newest", [failure], { finishedAt: 900 }),
    job("share", [share], { finishedAt: 800, doc: { kind: "video", id: "video-draft", title: "" } }),
    job("cover&?冰", [cover], { finishedAt: 700, doc: { kind: "photo", id: "p1", title: " 山中相册 " } }),
    job("lost", [lost], { finishedAt: 600 })
  ];
  const { $, click, go, change, window, writes } = await home(t, history);
  const summary = () => [...document.querySelectorAll(".home-pending-row")].map((row) =>
    [...row.querySelectorAll("b, small, .tag")].map((node) => node.textContent));
  assert.equal($(".home-pending-compact").textContent, "待处理 4");
  assert.equal($(".home-pending-compact").hash, "#history");
  assert.equal($(".home-pending-more").hash, "#history");
  assert.equal(document.querySelectorAll(".home-pending-row .plat-ico").length, 2);
  assert.deepEqual(summary(), [[doc.title, "X", "待核实"], ["山中相册", "公众号贴图", "需补封面"]]);
  assert.ok($("#history-page").hidden);
  await click(".home-pending-row:nth-child(2)");
  assert.equal($("#history-page").hidden, false);
  assert.equal(document.activeElement, $(".pending-push-item:nth-child(2)"));
  assert.match(document.activeElement.getAttribute("aria-label"), /山中相册.*需补封面/);
  assert.ok(window.location.hash.includes("tab=pending"));
  await go("#plan");
  assert.ok($("#history-page").hidden);
  change(PUSH_HISTORY_KEY, history.slice(0, 2));
  await tick();
  assert.deepEqual(summary(), [["未命名视频", "Instagram Reels", "待分享"], [doc.title, "知乎", "失败"]]);
  await click(".home-pending-compact");
  assert.equal($("#history-page").hidden, false);
  assert.equal($("[aria-selected=true]").dataset.tab, "pending");
  assert.deepEqual(writes, []);
});

test("首页按需显示，多窗口标记、撤销、清空时同步刷新独立页，始终不改真实回执", async (t) => {
  const { $, click, change, values, writes, messages, opened, go } = await home(t);
  const entry = $("#home-pending-summary");
  assert.ok(entry.hidden);
  const entryData = job("recent", [lost], { finishedAt: Date.now() });
  change(PUSH_HISTORY_KEY, [entryData]);
  await tick();
  assert.equal(entry.hidden, false);
  assert.equal($(".home-pending-count").textContent, "1");
  await click(".home-pending-more");
  assert.equal($("[role=dialog]"), null);
  assert.equal($(".pending-push-item time").textContent, formatWhen(entryData.finishedAt, { time: "always" }));
  assert.match($("#history-page").textContent, /结果待核实.*避免重复投稿/);
  assert.doesNotMatch($("#history-page").textContent, /已发布|重推|重试/);
  await click(".pending-push-mark");
  await t.waitFor(() => assert.ok(entry.hidden));
  assert.equal($(".pending-push-item"), null);
  assert.equal(document.activeElement, $("#history-tab-pending"));
  assert.equal($("#ver-foot").childElementCount, 0);
  const marks = values[MARKS];
  assert.equal(marks.length, 1);
  assert.doesNotMatch(JSON.stringify(marks), /山中小记|未收到发布回执/);
  assert.deepEqual(unverifiedTargets(doc, ["x"], values[PUSH_HISTORY_KEY]), [{ id: "x", jobId: "recent" }]);
  await go("#home");
  assert.ok($("#history-page").hidden);
  await go("#history");
  assert.equal($("[aria-selected=true]").dataset.tab, "all");
  await click("#history-tab-handled");
  assert.equal($(".pending-push-mark").textContent, "撤销处理");
  await click(".pending-push-mark");
  await t.waitFor(() => assert.equal(entry.hidden, false));
  assert.equal(values[MARKS], undefined);
  await click("#history-tab-pending");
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
  assert.equal($("#ver-foot").childElementCount, 0);
  assert.match($(".history-status").textContent, /待处理 0 项/);
  await click(".pane-empty a");
  assert.match($(".push-history-empty").textContent, /还没有推送记录/);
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
  const { $, click, opened, messages } = await home(t, history, [], "#history?tab=pending");
  const docs = { "photo-index": [{ id }], "article-index": [{ id: doc.id }], "video-draft": { file: { editId: "file-1" } } };
  const request = (result) => {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  };
  const original = globalThis.indexedDB;
  globalThis.indexedDB = { open: () => request({ transaction: () => ({ objectStore: () => ({ get: (key) => request(docs[key]) }) }) }) };
  t.after(() => { globalThis.indexedDB = original; });
  assert.equal($(".pending-push-list img:not(.plat-ico), .pending-push-list script"), null);
  assert.equal($(".pending-push-item:nth-child(3) h2").textContent, "<script>bad()</script>");
  const links = [...document.querySelectorAll(".pending-push-list a")];
  assert.deepEqual(links.map((link) => link.hostname), ["i.cnblogs.com", "studio.youtube.com", "www.zhihu.com", "www.zhihu.com"]);
  assert.ok(links.every((link) => link.protocol === "https:" && link.rel.includes("noopener") && link.target === "_blank"));
  assert.equal($(".pending-push-item:nth-child(4) button:not(.pending-push-mark)"), null);
  assert.equal($(".pending-push-item:last-child button:not(.pending-push-mark)"), null);
  assert.deepEqual(opened, []);
  for (const i of [3, 1, 2]) await click(`.pending-push-item:nth-child(${i}) .pending-push-doc`);
  assert.deepEqual(opened.map((url) => url.pathname.split("/").at(-1)), ["photo.html", "editor.html", "video.html"]);
  assert.deepEqual(opened.map((url) => [...url.searchParams]), [[["doc", id]], [["doc", doc.id]], []]);
  docs["article-index"] = [{ id: "other" }];
  await click(".pending-push-item:nth-child(1) .pending-push-doc");
  assert.equal(opened.length, 3);
  assert.match($("#toast").textContent, /找不到这篇文稿/);
  docs["video-draft"].file.editId = "file-2";
  await click(".pending-push-item:nth-child(2) .pending-push-doc");
  assert.equal(opened.length, 3);
  assert.match($("#toast").textContent, /视频草稿已更换/);
  await click("#history-tab-all");
  assert.equal($(".push-history-list script, .push-history-list img"), null);
  assert.equal($(".push-history-item:last-child :is(button, a)"), null);
  assert.equal($(".push-history-item a").hostname, "www.zhihu.com");
  await click(".push-history-item .pending-push-doc");
  assert.deepEqual([...opened.at(-1).searchParams], [["doc", id]]);
  assert.equal(opened.length, 4);
  assert.deepEqual(messages, []);
});

test("已处理项目重开首页仍可恢复，两个平台同时标记不会互相覆盖，写入失败保留原状态", async (t) => {
  const history = [job("both", [failure, waiting])];
  const marks = pendingPushItems(history).map((item) => item.key);
  const { $, click, values, local } = await home(t, history, marks, "#history?tab=handled");
  assert.ok($("#home-pending-summary").hidden);
  assert.equal($("[aria-selected=true]").dataset.tab, "handled");
  for (const btn of document.querySelectorAll(".pending-push-mark")) btn.click();
  await t.waitFor(() => assert.equal(values[MARKS], undefined));
  await click("#history-tab-pending");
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
    assert.equal($(".home-pending-count").textContent, "1");
    assert.deepEqual(values[PUSH_HISTORY_KEY], next);
  }
  assert.deepEqual(writes, [MARKS, MARKS]);
  change(PUSH_HISTORY_KEY, [job("later", [lost, failure])]);
  await tick();
  assert.equal($(".home-pending-count").textContent, "2");
});

test("较慢的旧窗口读取不能盖住新回执，返回前台时对齐未收到通知的变更", async (t) => {
  const { $, change, local, values, window } = await home(t, [job("first", [waiting])], [], "#history");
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
  assert.equal($(".home-pending-count").textContent, "1");
  assert.equal($(".pending-push-item .tag").textContent, "结果待核实");
  values[PUSH_HISTORY_KEY] = [];
  window.dispatchEvent(new window.Event("focus"));
  await tick();
  assert.ok($("#home-pending-summary").hidden);
  assert.equal($(".pending-push-item"), null);
});

test("路由只匹配记录页，支持键盘切换、返回、无效标签和失效的待办链接", async (t) => {
  const { $, go, window } = await home(t, [job("a", [failure])], [], "#history-old");
  assert.ok($("#history-page").hidden);
  await go("#history?tab=constructor");
  assert.deepEqual([...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent), ["待处理", "已处理", "全部"]);
  const checkTab = (name) => {
    const selected = $("[role=tab][aria-selected=true]");
    assert.equal(selected.dataset.tab, name);
    assert.equal(selected.getAttribute("aria-controls"), $("[role=tabpanel]").id);
    assert.equal($("[role=tabpanel]").getAttribute("aria-labelledby"), selected.id);
    assert.equal(document.activeElement, selected);
    assert.deepEqual([...document.querySelectorAll('[role="tab"][tabindex="0"]')], [selected]);
  };
  checkTab("pending");
  for (const [key, tab] of [["ArrowLeft", "all"], ["ArrowRight", "pending"], ["ArrowRight", "handled"], ["End", "all"], ["Home", "pending"]]) {
    await go(`#history?tab=${tab}`, () => {
      const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      document.activeElement.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    });
    checkTab(tab);
  }
  await go("#history?tab=all", () => window.history.back());
  checkTab("all");
  await go("#history?tab=pending&item=missing");
  checkTab("pending");
  assert.match($("#toast").textContent, /待办已变化/);
  await go("#reviews");
  assert.ok($("#history-page").hidden);
});

test("全部保留原始任务、点击回执和展开状态，确认清空后才移除本机记录及标记", async (t) => {
  const history = [
    job("recent", [{ id: "zhihu", status: "done", saved: true, clicked: ["保存为草稿"] }, lost], { finishedAt: 300 }),
    job("old", [failure, waiting])
  ];
  const marks = [pendingPushItems(history)[0].key];
  const { $, click, values, writes, change, opened, messages } = await home(t, history, marks, "#history?tab=all");
  assert.equal($("[aria-selected=true]").dataset.tab, "all");
  assert.equal(document.querySelectorAll(".push-history-item").length, 2);
  assert.match($(".push-history-item").textContent, /已存草稿.*点了「保存为草稿」.*结果待核实.*去平台核对/);
  assert.match($(".push-history-item:last-child").textContent, /图片上传超时.*已填入，待保存/);
  assert.equal($(".pending-push-mark"), null);
  assert.ok($(".push-history-item").open);
  await click(".push-history-item summary");
  await click(".push-history-item:last-child summary");
  change(PUSH_HISTORY_KEY, history);
  await tick();
  assert.equal($(".push-history-item").open, false);
  assert.ok($(".push-history-item:last-child").open);
  assert.equal(document.activeElement, $(".push-history-item:last-child summary"));
  await click(".push-history-clear");
  assert.match($("[role=dialog]").textContent, /清空推送记录.*处理标记/);
  assert.equal(document.activeElement, $('[data-id="cancel"]'));
  await click('[data-id="cancel"]');
  assert.deepEqual(writes, []);
  assert.deepEqual(values[PUSH_HISTORY_KEY], history);
  await click(".push-history-clear");
  await click('[data-id="ok"]');
  assert.deepEqual(writes, [PUSH_HISTORY_KEY, MARKS]);
  assert.deepEqual(values, {});
  assert.ok($("#home-pending-summary").hidden);
  assert.equal($(".push-history-item"), null);
  assert.ok($(".push-history-clear").hidden);
  assert.ok($(".push-history-empty"));
  assert.equal(document.activeElement, $("#history-tab-all"));
  assert.deepEqual([opened, messages], [[], []]);
});

test("编辑器弹窗仍可只看这篇、切换全部并清空，删除失败保留回执和操作", async (t) => {
  const history = [job("one", [lost]), job("two", [failure], { doc: { ...doc, id: "a2", title: "第二篇" } })];
  const { $, click, values, local } = await home(t, history);
  const closed = openPushHistory({ docId: doc.id });
  await tick();
  assert.ok($(".push-history-filter input").checked);
  assert.equal(document.querySelectorAll(".push-history-item").length, 1);
  assert.match($(".push-history-item").textContent, /山中小记.*结果待核实/);
  await click(".push-history-filter input");
  assert.equal(document.querySelectorAll(".push-history-item").length, 2);
  const fail = t.mock.method(local, "remove", async () => { throw new Error("本机存储不可用"); });
  await click(".push-history-clear");
  await click('[data-id="ok"]');
  assert.match($("#toast").textContent, /本机存储不可用/);
  assert.deepEqual(values[PUSH_HISTORY_KEY], history);
  assert.equal($(".push-history-clear").disabled, false);
  assert.equal(document.querySelectorAll(".push-history-item").length, 2);
  // 重试前收起错误，避免成功提示排队到 jsdom 关闭后才显示。
  hideToast();
  fail.mock.restore();
  await click(".push-history-clear");
  await click('[data-id="ok"]');
  assert.equal($("#toast.is-success").textContent, "已清空推送记录");
  assert.ok($(".push-history-dialog .push-history-empty"));
  assert.equal($(".push-history-filter, .push-history-clear"), null);
  assert.ok($("#home-pending-summary").hidden);
  await click('[data-id="close"]');
  await closed;
  assert.equal($("[role=dialog]"), null);
});
