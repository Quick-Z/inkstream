import test from "node:test";
import assert from "node:assert/strict";

let workerId = 0;
const card = { key: "post", url: "https://www.xiaohongshu.com/explore/post" };

async function openBatch(t) {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  t.mock.method(globalThis, "setTimeout", (fn) => queueMicrotask(fn));
  const session = {};
  const events = [];
  const tabs = new Map();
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
    tabs: {
      async get(id) {
        if (!tabs.has(id)) throw new Error(`No tab with id: ${id}.`);
        return { ...tabs.get(id) };
      },
      update: async (id) => events.push(["navigate", id])
    },
    scripting: { async executeScript({ target }) {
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
    const msg = { type: `inkstream:batch-${action}`, runId, platform: "xhs" };
    return new Promise((resolve) => worker.handleBatchMessage(msg, resolve));
  }
  await restart();
  assert.equal((await send("open")).ok, true);
  return { send, restart, events, tabs };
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
