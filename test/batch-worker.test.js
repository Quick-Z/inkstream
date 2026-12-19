import test from "node:test";
import assert from "node:assert/strict";

let workerId = 0;
const card = { key: "post", url: "https://www.xiaohongshu.com/explore/post" };

async function openBatch(t, { quiet = false, failCollapse = false } = {}) {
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
  function send(action, runId = "current") {
    const msg = { type: `inkstream:batch-${action}`, runId, platform: "xhs", quiet, url: card.url };
    return new Promise((resolve) => worker.handleBatchMessage(msg, resolve, { windowId: 42 }));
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

test("无法折叠时清理空白标签，不加载任何平台页面", async (t) => {
  const { opened, tabs, events } = await openBatch(t, { quiet: true, failCollapse: true });
  assert.equal(opened.stopped, true);
  assert.match(opened.error, /不能折叠/);
  assert.equal(tabs.size, 0);
  assert.ok(events.every(([op]) => ["create", "mute", "remove"].includes(op)));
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
