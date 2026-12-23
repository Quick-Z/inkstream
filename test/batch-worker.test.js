import test from "node:test";
import assert from "node:assert/strict";
import { advanceInstagramFeed } from "../shared/batch-instagram.js";
import { FEEDS, scrollFeed } from "../shared/feed-scan.js";

let workerId = 0;
const card = { key: "post", url: "https://www.xiaohongshu.com/explore/post" };

async function openBatch(t, { quiet = false, failCollapse = false, platform = "xhs" } = {}) {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  t.mock.method(globalThis, "setTimeout", (fn, ms) => { if (ms < 10000) queueMicrotask(fn); });
  const session = {};
  const events = [];
  const tabs = new Map();
  const group = { id: 7, windowId: 42, collapsed: false };
  let nextTab = 20;
  let nextWindow = 1;
  globalThis.chrome = {
    storage: { session: {
      get: async (key) => ({ [key]: structuredClone(session[key]) }),
      set: async (data) => Object.assign(session, structuredClone(data)),
      remove: async (key) => { delete session[key]; }
    } },
    windows: {
      async create({ url }) {
        const windowId = nextWindow++;
        const tab = { id: windowId + 10, windowId, status: "complete", url };
        tabs.set(tab.id, tab);
        events.push(["open", windowId]);
        return { id: windowId, tabs: [tab] };
      },
      update: async (id) => events.push(["show", id]),
      remove: async (id) => events.push(["close", id])
    },
    tabGroups: {
      get: async () => ({ ...group }),
      async update(id, props) {
        if (failCollapse) throw new Error("不能折叠");
        events.push(["collapse", id, props.collapsed]);
        Object.assign(group, props);
      }
    },
    tabs: {
      query: async ({ groupId }) => [...tabs.values()].filter((tab) => tab.groupId === groupId),
      async create(props) {
        const tab = { ...props, id: nextTab++, status: "complete" };
        tabs.set(tab.id, tab);
        events.push(["create", props.windowId, props.url, props.active]);
        return { ...tab };
      },
      async group({ tabIds }) {
        for (const id of tabIds) tabs.get(id).groupId = group.id;
        return group.id;
      },
      async get(id) {
        if (!tabs.has(id)) throw new Error(`No tab with id: ${id}.`);
        return { ...tabs.get(id) };
      },
      async update(id, props) {
        const tab = tabs.get(id);
        if (props.muted) {
          events.push(["mute", id]);
          tab.mutedInfo = { muted: true };
        }
        if (props.active) events.push(["activate", id]);
        if (props.url) events.push(["navigate", id, props.url]);
        return { ...Object.assign(tab, props) };
      },
      async remove(id) {
        tabs.delete(id);
        events.push(["remove", id]);
      },
      async sendMessage(id, msg) {
        if (msg.type === "inkstream:collect-ping") return { ok: true, bridge: 4 };
        events.push(["read", id]);
        return { ok: false, needLogin: true };
      }
    },
    scripting: { async executeScript({ target, args }) {
      if (args) return [{ result: args.length > 1 ? { ok: true } : 99 }];
      events.push(["scan", target.tabId]);
      return [{ result: { cards: [card] } }];
    } }
  };

  // 只重载后台模块，浏览器中的标签页和会话存储跨重启保留。
  let worker;
  async function restart() {
    worker = await import(`../shared/batch-worker.js?worker=${++workerId}`);
  }
  function send(action, runId = "current", extra = {}) {
    const msg = { type: `inkstream:batch-${action}`, runId, platform, quiet, url: card.url, ...extra };
    return new Promise((resolve) => {
      if (!worker.handleBatchMessage(msg, resolve, { windowId: 42 })) resolve(undefined);
    });
  }
  await restart();
  const opened = await send("open");
  assert.equal(opened.ok, !failCollapse);
  return { send, restart, events, tabs, group, opened, draft: (id) => worker.openBatchDraft(id, "https://example.org/draft") };
}

test("后台模式先静音折叠再导航，重启后复用两页，详情需要登录时也不抢焦点", async (t) => {
  const { send, restart, events, tabs, draft } = await openBatch(t, { quiet: true });
  assert.deepEqual(events, [
    ["create", 42, "about:blank", false], ["mute", 20],
    ["create", 42, "about:blank", false], ["mute", 21],
    ["collapse", 7, true], ["navigate", 20, "https://www.xiaohongshu.com/explore"]
  ]);
  await restart();
  assert.deepEqual((await send("scan")).cards, [card]);
  assert.equal((await send("collect")).needLogin, true);
  assert.equal((await send("show")).ok, false);
  assert.deepEqual(events.slice(6), [["scan", 20], ["navigate", 21, card.url], ["read", 21]]);
  assert.equal((await send("open")).ok, true);
  assert.equal(tabs.size, 2);
  const tab = await draft("current");
  assert.equal(tab.groupId, 7);
  assert.equal(tab.mutedInfo.muted, true);
  assert.equal(tab.active, false);
  await restart();
  await send("close", "previous");
  assert.equal(tabs.size, 3);
  await send("close");
  assert.deepEqual([...tabs.keys()], [tab.id]);
  await assert.rejects(draft("current"), /已结束/);
  assert.ok(events.every(([op]) => !["open", "show", "close", "activate"].includes(op)));
});

test("整轮同步复用现有标签组，超时清理后只建新的静音空白组", async (t) => {
  const { send, events, opened, tabs } = await openBatch(t, { quiet: true });
  assert.deepEqual((await send("sync-group")).group, opened.group);
  await send("close");
  const { group } = await send("sync-group", "new");
  assert.equal(group.runId, "new");
  assert.equal(tabs.size, 2);
  assert.equal(events.filter(([op]) => op === "navigate").length, 1);
  assert.ok([...tabs.values()].every((tab) => tab.url === "about:blank" && tab.mutedInfo.muted));
  await send("close", "new");
  assert.equal(tabs.size, 0);
});

test("无法折叠时清理空白标签，不加载任何平台页面", async (t) => {
  const { opened, tabs, events } = await openBatch(t, { quiet: true, failCollapse: true });
  assert.equal(opened.stopped, true);
  assert.match(opened.error, /不能折叠/);
  assert.equal(tabs.size, 0);
  assert.ok(events.every(([op]) => ["create", "mute", "remove"].includes(op)));
});

test("短暂冻结自行解除后继续读取，重启也不展开标签组", async (t) => {
  const { send, tabs, group, events, restart } = await openBatch(t, { quiet: true });
  tabs.get(20).frozen = true;
  const get = globalThis.chrome.tabs.get;
  globalThis.chrome.tabs.get = async id => {
    const tab = await get(id);
    if (id === 20) tabs.get(id).frozen = false;
    return tab;
  };
  assert.deepEqual((await send("scan")).cards, [card]);
  assert.equal(group.collapsed, true);
  await restart();
  assert.equal((await send("collect")).needLogin, true);
  assert.equal((await send("open")).ok, true);
  assert.deepEqual(events.filter(([op]) => op === "collapse"), [["collapse", 7, true]]);
  assert.ok(events.every(([op]) => !["activate", "show", "open"].includes(op)));
});

test("冻结持续时停止操作，标签组始终折叠，不另开窗口或同步页", async (t) => {
  const { send, tabs, group, events, draft } = await openBatch(t, { quiet: true });
  tabs.get(21).frozen = true;
  const before = events.length;
  tabs.set(57, { id: 57, groupId: group.id });
  assert.equal((await send("scan")).frozen, true);
  tabs.delete(57);
  for (const action of ["scan", "collect", "sync-group"]) assert.equal((await send(action)).frozen, true);
  await assert.rejects(draft("current"), /冻结/);
  assert.equal(group.collapsed, true);
  assert.equal(events.length, before);
  await send("close");
  assert.equal(tabs.size, 0);
});

test("Instagram 推荐不足只在原组翻页刷新，旧版补采消息无法再创建窗口", async (t) => {
  const { send, tabs, group, events, restart } = await openBatch(t, { quiet: true, platform: "instagram" });
  const calls = [];
  globalThis.chrome.scripting.executeScript = async ({ target, func }) => {
    calls.push([target.tabId, func]);
    return [{ result: { cards: [] } }];
  };
  await restart();
  assert.equal(await send("ig-more", "current", { exclude: [], needed: 1, budget: 2 }), undefined);
  for (const keyword of ["", "旅行"]) {
    assert.ok((await send("open", "current", { keyword })).ok);
    assert.ok((await send("scan", "current", { scroll: true })).ok);
  }
  assert.deepEqual(calls, [[20, advanceInstagramFeed], [20, FEEDS.instagram.scan], [20, scrollFeed], [20, FEEDS.instagram.scan]]);
  assert.equal(group.collapsed, true);
  assert.equal(tabs.size, 2);
  assert.ok(events.every(([op]) => !["open", "show", "activate"].includes(op)));
  assert.ok([...tabs.values()].every(tab => !tab.active && tab.mutedInfo.muted));
  await send("close");
  assert.equal(tabs.size, 0);
});

test("打开页面的回包迟到，旧批次清理不影响新批次的标签组和会话", async (t) => {
  const { send, tabs, restart } = await openBatch(t, { quiet: true });
  const navigate = globalThis.chrome.tabs.update;
  const pending = Promise.withResolvers();
  const reached = Promise.withResolvers();
  globalThis.chrome.tabs.update = async (id, props) => {
    if (id === 20 && props.url) {
      reached.resolve();
      return pending.promise;
    }
    return navigate(id, props);
  };
  const old = send("open");
  await reached.promise;
  await send("close");
  assert.equal((await send("open", "next")).ok, true);
  pending.resolve();
  assert.equal((await old).ok, false);
  await restart();
  assert.deepEqual((await send("scan", "next")).cards, [card]);
  assert.deepEqual([...tabs.keys()], [22, 23]);
});

for (const [label, change] of [
  ["展开", (_, group) => { group.collapsed = false; }],
  ["共享", (_, group) => { group.shared = true; }],
  ["关闭列表", (tabs) => tabs.delete(20)],
  ["移走详情", (tabs) => { tabs.get(21).groupId = -1; }],
  ["取消静音", (tabs) => { tabs.get(21).mutedInfo.muted = false; }]
]) {
  test(`后台标签组变动（${label}）后不再导航，不关闭移走的标签`, async (t) => {
    const { tabs, group, events, send } = await openBatch(t, { quiet: true });
    change(tabs, group);
    const before = events.length;
    for (const action of ["scan", "collect", "open"]) assert.equal((await send(action)).closed, true);
    assert.equal(events.length, before);
    await send("close");
    assert.deepEqual([...tabs.keys()], label === "移走详情" ? [21] : []);
  });
}

test("批量采集后台重启后能接着扫描原标签页，收尾时关闭原窗口", async (t) => {
  const { send, restart, events } = await openBatch(t);
  await restart();
  assert.deepEqual((await send("scan")).cards, [card]);
  await restart();
  await send("close");
  await restart();
  await send("close");
  assert.deepEqual(events, [["open", 1], ["scan", 11], ["close", 1]]);
});

test("扫描结果只接受所属平台且编号正确的帖子", async (t) => {
  const { send } = await openBatch(t);
  globalThis.chrome.scripting.executeScript = async () => [{ result: { cards: [
    { key: "post", url: "https://www.instagram.com/p/post/" },
    { key: "post", url: "https://example.org/?www.xiaohongshu.com/explore/post" },
    { ...card, key: "other" }, {}, null, card
  ] } }];
  assert.deepEqual((await send("scan")).cards, [card]);
});

test("普通登录提示消失后正常采集，明确的设备限制不反复重试", async (t) => {
  const { send } = await openBatch(t, { quiet: true });
  const states = [
    { loginWall: true, cards: [] }, { loginWall: false, cards: [card] },
    { loginWall: true, deviceLimit: true, cards: [] }
  ];
  globalThis.chrome.scripting.executeScript = async () => [{ result: states.shift() }];
  assert.deepEqual((await send("scan")).cards, [card]);
  const issue = await send("scan");
  assert.ok(issue.loginWall && issue.deviceLimit);
});

for (const moved of [false, true]) {
  test(`采集标签页${moved ? "移出原窗口" : "被关闭"}后停止，不重开、不误关`, async (t) => {
    const { send, restart, events, tabs } = await openBatch(t);
    if (moved) tabs.get(11).windowId = 99;
    else tabs.delete(11);
    await restart();
    assert.equal((await send("scan")).closed, true);
    await send("close");
    assert.deepEqual(events, [["open", 1]]);
  });
}

test("交给用户登录的窗口在后台重启后不会被重新接管", async (t) => {
  const { send, restart, events } = await openBatch(t);
  assert.equal((await send("show")).ok, true);
  await restart();
  assert.equal((await send("scan")).ok, false);
  await send("close");
  assert.deepEqual(events, [["open", 1], ["show", 1]]);
});

test("旧批次迟到的收尾请求不能关掉当前窗口或清除恢复信息", async (t) => {
  const { send, restart, events } = await openBatch(t);
  await send("close", "previous");
  assert.deepEqual(events, [["open", 1]]);
  await restart();
  await send("close", "previous");
  assert.equal((await send("scan")).ok, true);
  await send("close");
  assert.deepEqual(events, [["open", 1], ["scan", 11], ["close", 1]]);
});
