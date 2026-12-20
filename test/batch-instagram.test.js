import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { readInstagramWindow, advanceInstagramFeed } from "../shared/batch-instagram.js";
import { FEEDS } from "../shared/feed-scan.js";

function card(key, extra = {}) {
  return { key, url: `https://www.instagram.com/p/${key}/`, title: key, likes: 5, ...extra };
}

function fixture(t, scan, hidden = false) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; });
  const tab = { id: 18, windowId: 9, url: "about:blank", active: true, status: "complete" };
  const win = { id: 9, tabs: [tab], focused: false };
  const events = [];
  const controller = new AbortController();
  let scans = 0;
  globalThis.chrome = {
    windows: {
      create: async (options) => { events.push(options); return win; },
      get: async () => win
    },
    tabs: {
      get: async () => tab,
      update: async (_, patch) => {
        events.push(patch);
        if (patch.muted) tab.mutedInfo = { muted: true };
        if (patch.url) tab.url = patch.url;
      },
      remove: async (id) => { events.push(["remove", id]); }
    },
    scripting: {
      async executeScript({ target, func }) {
        assert.equal(target.tabId, tab.id);
        if (scans) assert.deepEqual(target.documentIds, ["feed"]);
        if (func === advanceInstagramFeed) {
          events.push("scroll");
          return [{ documentId: "feed", result: { hidden } }];
        }
        assert.equal(func, FEEDS.instagram.scan);
        return [{ documentId: "feed", result: await scan(++scans) }];
      }
    }
  };
  const read = (checkGroup = async () => true) => readInstagramWindow({
    bounds: { right: 1920, bottom: 1080 }, exclude: ["old"], needed: 2, budget: 25,
    rule: { skipAds: true, blockWords: ["推广"], minLikes: 1, media: "any" }
  }, controller.signal, checkGroup);
  return { read, controller, events, tab, win };
}

test("Instagram 只创建一个静音且不抢焦点的小窗，够用即关，不把旧帖、站外链接和广告计入目标", async (t) => {
  const { read, events } = fixture(t, (n) => ({
    cards: n === 1 ? [
      card("old"), card("wrong", { url: "https://example.org/p/wrong/" }), card("ad", { ad: true }),
      card("blocked", { title: "推广" }), card("first")
    ] : [card("first"), card("second"), card("extra")]
  }));
  const pending = read();
  await tick();
  t.mock.timers.tick(1800);
  const res = await pending;
  assert.deepEqual(res.cards.map((item) => item.key), ["ad", "blocked", "first", "second"]);
  assert.deepEqual(events, [
    { type: "popup", focused: false, url: "about:blank", width: 460, height: 680, left: 1460, top: 400 },
    { muted: true, autoDiscardable: false }, { url: FEEDS.instagram.homeUrl() }, "scroll", ["remove", 18]
  ]);
});

for (const mode of ["stop", "timeout"]) {
  test(`Instagram 小窗脚本不响应时能收尾（${mode}），迟到的响应不再滚动`, async (t) => {
    const stalled = Promise.withResolvers();
    const { read, controller, events } = fixture(t, () => stalled.promise);
    const pending = read();
    await tick();
    if (mode === "stop") controller.abort();
    else t.mock.timers.tick(45000);
    const result = await pending;
    if (mode === "stop") assert.equal(result.stopped, true);
    else assert.match(result.note, /时间上限/);
    stalled.resolve({ cards: [card("late")] });
    await tick();
    assert.deepEqual(events.at(-1), ["remove", 18]);
    assert.ok(!events.includes("scroll"));
    assert.ok(!result.cards?.length);
  });
}

test("Instagram 补采只在原组有效时启动，遇到登录提示不读取遮挡后的内容", async (t) => {
  const { read, events } = fixture(t, () => ({ loginWall: true, cards: [card("login")] }));
  assert.ok((await read(async () => false)).closed);
  assert.equal(events.length, 0);
  const result = await read();
  assert.ok(result.loginWall);
  assert.deepEqual(result.cards, []);
  assert.deepEqual(events.at(-1), ["remove", 18]);
});

test("小窗完全被遮挡且一直返回重复推荐时，说明原因并退出，不切换焦点", async (t) => {
  const { read, events } = fixture(t, () => ({ cards: [card("old")] }), true);
  const pending = read();
  for (let n = 0; n < 4; n++) {
    await tick();
    t.mock.timers.tick(1800);
  }
  const result = await pending;
  assert.match(result.note, /隐藏状态/);
  assert.equal(result.cards.length, 0);
  assert.deepEqual(events.at(-1), ["remove", 18]);
});

test("创建小窗前停止，迟到的标签组检查不能再次弹窗", async (t) => {
  const { read, events, controller } = fixture(t, () => ({ cards: [] }));
  const ready = Promise.withResolvers();
  const pending = read(() => ready.promise);
  controller.abort();
  assert.equal((await pending).stopped, true);
  ready.resolve(true);
  await tick();
  assert.deepEqual(events, []);
});

for (const action of ["move", "focus", "navigate"]) {
  test(`Instagram 用户接手小窗后不再滚动或关闭（${action}）`, async (t) => {
    const { read, events, win, tab } = fixture(t, () => ({ cards: [card("first")] }));
    const pending = read();
    await tick();
    if (action === "move") tab.windowId++;
    if (action === "focus") win.focused = true;
    if (action === "navigate") tab.url = "https://www.instagram.com/p/other/";
    t.mock.timers.tick(1800);
    const result = await pending;
    assert.match(result.note, /切换/);
    assert.equal(events.at(-1), "scroll");
    assert.equal(events.filter((op) => op === "scroll").length, 1);
  });
}
