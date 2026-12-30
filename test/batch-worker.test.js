import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { advanceInstagramFeed, fetchInstagramFeedPage, readInstagramSearchGrid } from "../shared/batch-instagram.js";
import { FEEDS, scrollFeed } from "../shared/feed-scan.js";

let workerId = 0;
const card = { key: "post", url: "https://www.xiaohongshu.com/explore/post" };

async function openBatch(t, { quiet = false, failCollapse = false, freezeBlanks = false, platform = "xhs", loadAI } = {}) {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  t.mock.method(globalThis, "setTimeout", (fn, ms) => { if (ms < 10000) queueMicrotask(fn); });
  const session = {};
  const events = [];
  const updates = new Set();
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
    runtime: { id: "inkstream-test" },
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
        if (freezeBlanks && group.collapsed) {
          for (const tab of tabs.values()) if (tab.groupId === id && tab.url === "about:blank") tab.frozen = true;
        }
      }
    },
    tabs: {
      onUpdated: { addListener: fn => updates.add(fn), removeListener: fn => updates.delete(fn) },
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
        if (props.url) {
          events.push(["navigate", id, props.url]);
          if (freezeBlanks && tab.url === "about:blank") tab.frozen = false;
        }
        return { ...Object.assign(tab, props) };
      },
      async reload(id) {
        events.push(["reload", id]);
        tabs.get(id).frozen = false;
        tabs.get(id).discarded = false;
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
      if (!worker.handleBatchMessage(msg, resolve, { windowId: 42 }, loadAI)) resolve(undefined);
    });
  }
  await restart();
  const opened = await send("open");
  assert.equal(opened.ok, !failCollapse);
  return { send, restart, events, updates, tabs, group, opened, connect: port => worker.connectBatchWorkPage(port),
    draft: (id) => worker.openBatchDraft(id, "https://example.org/draft") };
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

test("停止批量采集会中断 AI 请求，迟到的匹配结果不再下载媒体", async (t) => {
  const { send } = await openBatch(t, {
    quiet: true,
    loadAI: async () => ({ baseUrl: "https://ai.example.test/v1", apiKey: "test-key", model: "test-model" })
  });
  globalThis.chrome.tabs.sendMessage = async (_, message) => message.type === "inkstream:collect-ping" ? { ok: true, bridge: 4 } : {
    ok: true, platform: "xhs", url: card.url, title: "画展", text: "作品展览", images: [{ url: "https://media.example.test/image.png" }]
  };
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", (url, { signal }) => {
    assert.equal(url, "https://ai.example.test/v1/chat/completions");
    started.resolve(signal);
    return late.promise;
  });
  const pending = send("collect", "current", { aiKeywords: ["二次元"] });
  const signal = await Promise.race([started.promise, pending]);
  assert.ok(signal instanceof AbortSignal);
  await send("stop");
  assert.ok(signal.aborted);
  late.resolve(Response.json({ choices: [{ message: { content: '{"match":true}' } }] }));
  assert.equal((await pending).stopped, true);
  assert.equal(fetch.mock.callCount(), 1);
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

test("折叠时两张空白页都被冻结，仍能进入 Instagram 首页并打开同组详情", async t => {
  const { send, tabs, events } = await openBatch(t, { quiet: true, platform: "instagram", freezeBlanks: true });
  const post = { key: "demo", url: "https://www.instagram.com/p/demo/" };
  globalThis.chrome.scripting.executeScript = async ({ target, args }) => args
    ? [{ result: args.length > 1 ? { ok: true } : 99 }]
    : [{ result: { cards: target.tabId === 20 && !tabs.get(20).frozen ? [post] : [] } }];
  assert.ok(tabs.get(21).frozen);
  assert.deepEqual((await send("scan")).cards, [post]);
  assert.ok((await send("collect", "current", { url: post.url })).needLogin);
  assert.ok(!tabs.get(21).frozen);
  assert.deepEqual(events.filter(([op]) => op === "navigate"), [["navigate", 20, "https://www.instagram.com/"], ["navigate", 21, post.url]]);
});

test("冻结恢复只重载本轮同站点标签，保留登录跳转，用户已离开站点时终止", async t => {
  const { tabs, events, send } = await openBatch(t, { quiet: true, platform: "instagram" });
  const feed = tabs.get(20);
  feed.url = "https://www.instagram.com/accounts/login/";
  feed.frozen = true;
  assert.ok((await send("open", "current", { reuseOnly: true })).ok);
  assert.deepEqual(events.at(-1), ["reload", 20]);
  assert.equal(feed.url, "https://www.instagram.com/accounts/login/");
  assert.equal(feed.frozen, false);
  feed.url = "https://example.org/";
  assert.ok((await send("open", "current", { reuseOnly: true })).closed);
  assert.equal(events.filter(([op]) => op === "reload").length, 1);
});

test("列表读取期间冻结即返回可恢复的错误，旧脚本的迟到结果不用于新列表", async t => {
  const { send, updates, tabs } = await openBatch(t, { quiet: true });
  const reading = Promise.withResolvers(), late = Promise.withResolvers();
  const exec = globalThis.chrome.scripting.executeScript;
  globalThis.chrome.scripting.executeScript = () => { reading.resolve(); return late.promise; };
  const pending = send("scan");
  await reading.promise;
  for (const fn of updates) fn(20, { frozen: true }, tabs.get(20));
  assert.ok((await pending).frozen);
  assert.equal(updates.size, 0);
  late.resolve([{ result: { cards: [] } }]);
  globalThis.chrome.scripting.executeScript = exec;
  assert.deepEqual((await send("scan")).cards, [card]);
});

test("后台空白详情页冻结不阻塞列表，反之也能读取详情，两页都冻结仍能准备同步", async t => {
  const { send, tabs, group, events, draft } = await openBatch(t, { quiet: true });
  tabs.get(21).frozen = true;
  assert.deepEqual((await send("scan")).cards, [card]);
  tabs.get(20).frozen = true;
  tabs.get(21).frozen = false;
  assert.equal((await send("scan")).frozen, true);
  assert.equal((await send("collect")).needLogin, true);
  tabs.get(21).frozen = true;
  const count = events.length;
  const result = await send("collect");
  assert.ok(result.frozen && result.retryable);
  assert.deepEqual(events.slice(count), [["navigate", 21, card.url]]);
  tabs.set(57, { id: 57, groupId: group.id });
  assert.ok((await send("sync-group")).ok);
  const editor = await draft("current");
  assert.ok(editor.mutedInfo.muted && !editor.active);
  assert.deepEqual(events.filter(([op]) => op === "collapse"), [["collapse", 7, true]]);
  assert.ok(events.every(([op]) => !["open", "show", "activate"].includes(op)));
  await send("close");
  assert.deepEqual([...tabs.keys()], [57, editor.id]);
  assert.ok((await send("open", "current", { reuseOnly: true })).closed);
  assert.equal(tabs.size, 2);
});

test("只接受原组工作页的顶层连接，换文档和停止时释放旧连接", async t => {
  const { connect, send, tabs } = await openBatch(t, { quiet: true });
  async function pagePort(id, frameId = 0, origin = "https://www.xiaohongshu.com") {
    let closed = false, hold = false, listener;
    const port = {
      name: "inkstream:batch-work-page", sender: { tab: { id }, id: "inkstream-test", frameId, origin },
      onDisconnect: { addListener(fn) { listener = fn; } }, postMessage(msg) { hold = msg.hold; },
      disconnect() { closed = true; listener?.(); }
    };
    await connect(port);
    return { hold, closed: () => closed };
  }
  assert.ok((await pagePort(35)).closed());
  assert.ok((await pagePort(20, 1)).closed());
  assert.ok((await pagePort(20, 0, "https://example.org")).closed());
  assert.ok((await pagePort(21)).closed()); // 尚未用到的空白页
  const first = await pagePort(20);
  assert.ok(first.hold);
  const next = await pagePort(20);
  assert.ok(first.closed());
  assert.equal(next.closed(), false);
  assert.ok((await send("collect")).needLogin);
  const detail = await pagePort(21);
  assert.ok(detail.hold);
  tabs.get(21).groupId = -1;
  assert.ok((await pagePort(21)).closed());
  await send("stop");
  assert.ok(next.closed() && detail.closed());
  assert.ok((await pagePort(20)).closed());
});

test("采集文档得到后台确认后才持锁，页面离开、用户切入或后台断开时释放", async t => {
  const script = readFileSync(new URL("../content/collect-bridge.js", import.meta.url), "utf8");
  for (const end of ["pagehide", "visibilitychange", "disconnect"]) {
    const { window: w } = new JSDOM("", { url: "https://www.instagram.com/", runScripts: "outside-only" });
    t.after(() => w.close());
    let hidden = true, running = false, grant, disconnect, done;
    const port = {
      name: "inkstream:batch-work-page", onMessage: { addListener(fn) { grant = fn; } },
      onDisconnect: { addListener(fn) { disconnect = fn; } }, disconnect() { disconnect(); }
    };
    Object.defineProperty(w.document, "hidden", { get: () => hidden });
    w.navigator.locks = { async request(name, options, fn) {
      assert.equal(name, port.name);
      assert.ok(options.ifAvailable && options.mode === "shared");
      running = true;
      await (done = fn({ name }));
      running = false;
    } };
    w.chrome = { runtime: { id: "test", connect: () => port, onMessage: { addListener() {} } } };
    w.eval(script);
    assert.equal(running, false);
    grant({ hold: true });
    assert.equal(running, true);
    if (end === "disconnect") disconnect();
    if (end === "pagehide") w.dispatchEvent(new w.Event(end));
    if (end === "visibilitychange") { hidden = false; w.document.dispatchEvent(new w.Event(end)); }
    await done;
    assert.equal(running, false);
  }
});

for (const quiet of [true, false]) {
  test(`Instagram ${quiet ? "折叠组" : "独立窗口"}补载只刷新原词原页，不把其他搜索或首页当结果`, async t => {
    const { send, tabs, events, restart } = await openBatch(t, { quiet, platform: "instagram" });
    const keyword = "A & B";
    await send("open", "current", { keyword });
    const page = tabs.get(quiet ? 20 : 11);
    assert.equal(page.url, FEEDS.instagram.searchUrl(keyword));
    await restart();
    const refresh = () => send("open", "current", { keyword, reuseOnly: true });
    const scan = () => send("scan", "current", { keyword, scroll: true });
    assert.ok((await refresh()).ok);
    assert.deepEqual(events.at(-1), ["reload", page.id]);
    for (const url of [FEEDS.instagram.homeUrl(), FEEDS.instagram.searchUrl("Other")]) {
      page.url = url;
      assert.ok((await refresh()).closed);
      assert.ok((await scan()).closed);
    }
    page.url = "https://www.instagram.com/challenge/";
    assert.ok((await refresh()).ok);
    assert.ok((await scan()).verification);
    assert.equal(events.filter(([op]) => op === "reload").length, 1);
    assert.equal(events.filter(([op]) => op === "open").length, quiet ? 0 : 1);
    assert.equal(events.filter(([op]) => op === "scan").length, 0);
  });
}

test("Instagram 搜索合并网格：保留可见卡片，补齐同页候选，组件异常时只取 DOM", async t => {
  const { send } = await openBatch(t, { quiet: true, platform: "instagram" });
  const keyword = "Avengers";
  await send("open", "current", {keyword});
  const first = { key: "one", url: "https://www.instagram.com/p/one/", title: "可见配文" };
  let grid = {items: [{code:"one"}, {code:"two", mediaType:8}, {code:"three", mediaType:2, ad:true},
    {code:"bad/link"}, {code:"two"}, {code:"four", url:"https://example.org/other"}]};
  const calls = [];
  globalThis.chrome.scripting.executeScript = async ({func, args, world}) => {
    if (func === FEEDS.instagram.scan) return [{result:{cards:[first]}}];
    if (func === readInstagramSearchGrid) {
      calls.push({args, world});
      if (!grid) throw new Error("站点改版");
      return [{result:grid}];
    }
    throw new Error("不应请求其他列表");
  };
  const scan = () => send("scan", "current", {keyword});
  const res = await scan();
  assert.deepEqual(calls, [{args:[keyword,["one"]],world:"MAIN"}]);
  assert.deepEqual(res.cards.map(c => c.key), ["one", "two", "three", "four"]);
  assert.deepEqual(res.cards[0], first);
  assert.equal(res.cards[1].media, "image");
  assert.ok(res.cards[2].ad && res.cards[2].media === "video");
  assert.equal(res.cards[3].url, "https://www.instagram.com/p/four/");
  grid = {items:[{code:"one"}],exhausted:true};
  assert.ok((await scan()).exhausted);
  grid = null;
  assert.deepEqual((await scan()).cards, [first]);
});

test("Instagram 首页首屏提示还有内容却没游标，不能误报翻完；等待后能接上游标", async t => {
  const { send } = await openBatch(t, { quiet: true, platform: "instagram" });
  let loaded = false;
  const calls = [];
  globalThis.chrome.scripting.executeScript = async ({func}) => {
    calls.push(func);
    if (func === FEEDS.instagram.scan) return [{result:{cards:[], timelineCursor: loaded ? "next" : "", timelineHasNext:true}}];
    if (func === fetchInstagramFeedPage) return [{result:{ok:true,cards:[],cursor:"",hasNext:false}}];
    return [{result:0}];
  };
  await send("scan");
  const res = await send("scan", "current", {scroll:true});
  assert.ok(!res.exhausted);
  assert.ok(calls.includes(advanceInstagramFeed));
  loaded = true;
  await send("scan");
  assert.ok((await send("scan", "current", {scroll:true})).exhausted);
  assert.equal(calls.at(-1), fetchInstagramFeedPage);
});

test("Instagram 首页用时间线游标读取下一页，末页或游标不前进时标记翻完", async t => {
  const { send } = await openBatch(t, { quiet: true, platform: "instagram" });
  const post = (key) => ({ key, url: `https://www.instagram.com/p/${key}/` });
  const calls = [];
  let root = 0;
  globalThis.chrome.scripting.executeScript = async ({ target, func, args, world }) => {
    calls.push({ tabId: target.tabId, func, args, world });
    if (func === FEEDS.instagram.scan) {
      root++;
      return [{ result: {
        cards: [post("one")], fromTimeline: true,
        timelineCursor: "c1", timelineHasNext: true
      } }];
    }
    if (func === fetchInstagramFeedPage) {
      if (args[0] === "c1") {
        return [{ result: {
          ok: true,
          cards: [post("two"), { key: "bad", url: "https://example.org/x" }],
          cursor: "c2", hasNext: true
        } }];
      }
      if (args[0] === "c2") {
        // 游标没有前进，即使接口说还有下一页也应按翻完处理。
        return [{ result: { ok: true, cards: [post("three")], cursor: "c2", hasNext: true } }];
      }
      return [{ result: { ok: true, cards: [], cursor: "", hasNext: false } }];
    }
    return [{ result: { ok: true } }];
  };
  const first = await send("scan");
  assert.deepEqual(first.cards, [post("one")]);
  assert.equal(first.apiPaged, undefined);

  const second = await send("scan", "current", { scroll: true });
  assert.deepEqual(second.cards, [post("two")]);
  assert.equal(second.apiPaged, true);
  assert.equal(second.exhausted, false);

  const third = await send("scan", "current", { scroll: true });
  assert.deepEqual(third.cards, [post("three")]);
  assert.equal(third.apiPaged, true);
  assert.equal(third.exhausted, true);

  const before = calls.length;
  const fourth = await send("scan", "current", { scroll: true });
  assert.deepEqual(fourth.cards, []);
  assert.equal(fourth.apiPaged, true);
  assert.equal(fourth.exhausted, true);
  assert.equal(calls.length, before);
  assert.deepEqual(calls.filter((c) => c.func === fetchInstagramFeedPage).map((c) => [c.args, c.world]), [
    [["c1"], "MAIN"], [["c2"], "MAIN"]
  ]);
  assert.ok(!calls.some((c) => c.func === advanceInstagramFeed || c.func === scrollFeed));
  assert.equal(root, 1);

  // 重新打开首页后游标重新获取。
  assert.ok((await send("open")).ok);
  await send("scan");
  await send("scan", "current", { scroll: true });
  assert.deepEqual(calls.filter((c) => c.func === fetchInstagramFeedPage).at(-1).args, ["c1"]);
});

test("Instagram 时间线接口失败时回退页面滚动，不再反复请求失败接口", async t => {
  const { send } = await openBatch(t, { quiet: true, platform: "instagram" });
  const post = (key) => ({ key, url: `https://www.instagram.com/p/${key}/` });
  const calls = [];
  globalThis.chrome.scripting.executeScript = async ({ func, args }) => {
    calls.push({ func, args });
    if (func === FEEDS.instagram.scan) {
      return [{ result: {
        cards: [post("one"), post("two")], fromTimeline: true,
        timelineCursor: "c1", timelineHasNext: true
      } }];
    }
    if (func === fetchInstagramFeedPage) return [{ result: { ok: false, error: "HTTP 500" } }];
    return [{ result: { ok: true } }];
  };
  await send("scan");
  const first = await send("scan", "current", { scroll: true });
  assert.deepEqual(first.cards.map((c) => c.key), ["one", "two"]);
  assert.equal(first.apiPaged, undefined);
  assert.deepEqual(calls.slice(1).map((c) => c.func), [fetchInstagramFeedPage, advanceInstagramFeed, FEEDS.instagram.scan]);

  await send("scan", "current", { scroll: false }); // 原位等待不能重新启用刚才失败的游标
  await send("scan", "current", { scroll: true });
  assert.equal(calls.filter((c) => c.func === fetchInstagramFeedPage).length, 1);
  assert.deepEqual(calls.slice(-2).map((c) => c.func), [advanceInstagramFeed, FEEDS.instagram.scan]);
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
  assert.deepEqual(calls, [[20, advanceInstagramFeed], [20, FEEDS.instagram.scan], [20, advanceInstagramFeed], [20, FEEDS.instagram.scan]]);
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
