import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY_KEY, LOG_KEY, startRun } from "../app/batch-run.js";

const ok = { ok: true };
const cards = (...keys) => ({
  ok: true,
  cards: keys.map((key) => ({ key, title: key, url: `https://www.xiaohongshu.com/explore/${key}` }))
});

// 只模拟扩展消息和本地存储，重试、去重、计数都走真实运行器。
async function run(t, { daily = 1, alsoX = false, instagramDaily = 0, quiet, stopOnWait = false, open, scan, collect, close,
  keywords = ["旅行"], instagramAssist, instagramKeywords = [], media } = {}) {
  const platforms = {
    xhs: { daily, keywords, skipCollected: false, ...(media ? { media } : {}) },
    x: { daily: 1, enabled: alsoX, skipCollected: false },
    instagram: { enabled: instagramDaily > 0, daily: instagramDaily, skipCollected: false, keywords: instagramKeywords }
  };
  const store = {};
  const calls = { open: [], scan: [], collect: [], show: [], stop: [], close: [], "ig-more": [] };
  let task;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  // 先让已完成的消息回包并清理超时器，只有挂起的消息才会到达截止时间。
  t.mock.method(globalThis, "clearTimeout", clearImmediate);
  t.mock.method(globalThis, "setTimeout", (fn, ms) => setImmediate(() => {
    now += ms;
    if (stopOnWait && ms === 300) {
      stopOnWait = false;
      task.stop();
    }
    fn();
  }));
  const previous = globalThis.chrome;
  t.after(() => { globalThis.chrome = previous; });
  globalThis.chrome = {
    storage: { local: {
      get: async (key) => ({ [key]: structuredClone(store[key]) }),
      set: async (data) => Object.assign(store, structuredClone(data))
    } },
    runtime: { async sendMessage(msg) {
      const op = msg.type.slice("inkstream:batch-".length);
      const n = calls[op].push({ ...msg, at: now });
      if (op === "open") return open?.(n, msg) ?? ok;
      if (op === "scan") return scan?.(n, msg) ?? cards("a");
      if (op === "collect") return collect?.(n, msg) ?? ok;
      if (op === "close") return close?.(n, msg) ?? ok;
      return ok;
    } }
  };
  const issues = [];
  const statuses = [];
  const summary = await new Promise((onEnd) => {
    task = startRun({
      config: { platforms, quiet, instagramAssist }, onEnd,
      onIssue: (id, reason) => issues.push({ id, reason }),
      onStatus: (text) => statuses.push(text)
    });
  });
  return { calls, summary, issues, statuses, counts: store[DAY_KEY]?.counts ?? {}, log: store[LOG_KEY] ?? [] };
}

const igPost = (key) => ({ key, title: key, url: `https://www.instagram.com/p/${key}/` });
const igPage = (keys, extra = {}) => ({ ok: true, cards: keys.map(igPost), ...extra });

test("Instagram 首页记下游标后按接口连续翻页，不必重新打开页面", async (t) => {
  const { calls, counts, statuses } = await run(t, {
    daily: 0, instagramDaily: 5,
    open: (_, msg) => ({ ok: true, group: { runId: msg.runId } }),
    scan: (n) => n === 1
      ? igPage(["1", "2", "3"], { fromTimeline: true, timelineCursor: "c1", timelineHasNext: true })
      : igPage(["4", "5"], { fromTimeline: true, apiPaged: true, exhausted: false })
  });
  assert.deepEqual(counts, { instagram: 5 });
  assert.equal(calls.open.length, 1);
  assert.equal(calls.open[0].quiet, true);
  assert.deepEqual(calls.scan.map((m) => m.scroll), [false, true]);
  assert.deepEqual(calls.collect.map((m) => m.url), ["1", "2", "3", "4", "5"].map((k) => `https://www.instagram.com/p/${k}/`));
  assert.ok(statuses.includes("Instagram：准备采集…"));
  assert.ok(statuses.includes("Instagram：打开首页推荐…"));
  assert.ok(statuses.includes("Instagram：读取首页推荐的帖子列表…"));
  assert.ok(statuses.includes("Instagram：正在采第 1 / 5 条…"));
  assert.ok(statuses.includes("Instagram：已采 3 / 5 条，稍后继续…"));
  assert.ok(statuses.includes("Instagram：翻页查找新帖（已看 3 条）…"));
});

test("Instagram 接口翻完就结束本轮来源，不再反复刷新首页", async (t) => {
  const { calls, counts, log } = await run(t, {
    daily: 0, instagramDaily: 10,
    open: (_, msg) => ({ ok: true, group: { runId: msg.runId } }),
    scan: (n) => n === 1
      ? igPage(["1", "2", "3"], { fromTimeline: true, timelineCursor: "c1", timelineHasNext: true })
      : igPage(["4"], { fromTimeline: true, apiPaged: true, exhausted: true })
  });
  assert.equal(calls.open.length, 1);
  assert.equal(calls.scan.length, 2);
  assert.equal(calls.collect.length, 4);
  assert.deepEqual(counts, { instagram: 4 });
  assert.equal(log[0].status, "partial");
  assert.match(log[0].reason, /首页推荐已翻完.*本轮已存 4 条.*本轮还差 6 条/);
});

test("Instagram 接口翻页返回空页时不重载首页，继续读取下一页", async (t) => {
  const { calls, counts } = await run(t, {
    daily: 0, instagramDaily: 2,
    open: (_, msg) => ({ ok: true, group: { runId: msg.runId } }),
    scan: (n) => n === 1
      ? igPage(["1"], { fromTimeline: true, timelineCursor: "c1", timelineHasNext: true })
      : n === 2
        ? igPage([], { fromTimeline: true, apiPaged: true, exhausted: false })
        : igPage(["2"], { fromTimeline: true, apiPaged: true, exhausted: true })
  });
  assert.equal(calls.open.length, 1);
  assert.equal(calls.scan.length, 3);
  assert.deepEqual(calls.scan.map((m) => m.scroll), [false, true, true]);
  assert.deepEqual(counts, { instagram: 2 });
});

test("小红书设备超限后继续 Instagram，滚动没有新帖子时补载下一批，跨批次只采一次", async (t) => {
  let batch = 0;
  const { issues, calls, counts, log } = await run(t, {
    keywords: [], instagramDaily: 4,
    open: (_, msg) => { if (msg.platform === "instagram") batch++; },
    scan(_, msg) {
      if (msg.platform === "xhs") return { ok: true, cards: [], loginWall: true, deviceLimit: true };
      const ids = batch === 1 ? ["aa", "bb", "cc"] : ["bb", "dd"];
      return { ok: true, fromTimeline: true, cards: ids.map((key) => ({ key, url: `https://www.instagram.com/p/${key}/` })) };
    }
  });
  assert.equal(issues.length, 1);
  assert.match(issues[0].reason, /电脑设备登录超限/);
  assert.match(log.at(-1).reason, /电脑设备登录超限/);
  assert.deepEqual(calls.open.map((m) => m.platform), ["xhs", "instagram", "instagram"]);
  assert.deepEqual(calls.collect.map((m) => m.url), ["aa", "bb", "cc", "dd"].map((key) => `https://www.instagram.com/p/${key}/`));
  assert.deepEqual(counts, { instagram: 4 });
});

test("Instagram 一直返回同一批首页推荐时按空轮上限结束，不无限重开页面", async (t) => {
  const { calls, counts } = await run(t, {
    daily: 0, instagramDaily: 2, scan: () => ({
      ok: true, fromTimeline: true, cards: [{ key: "demo", url: "https://www.instagram.com/p/demo/" }]
    })
  });
  assert.equal(calls.scan.length, 14);
  assert.equal(calls.open.length, 3);
  assert.deepEqual(calls.open.map(m => !!m.reuseOnly), [false, true, true]);
  assert.equal(calls.collect.length, 1);
  assert.deepEqual(counts, { instagram: 1 });
});

const igCards = (...ids) => ({
  ok: true, cards: ids.map((key) => ({ key, title: key, url: `https://www.instagram.com/p/${key}/` }))
});
const igRun = {
  daily: 0, instagramDaily: 10,
  open: (_, msg) => ({ ok: true, group: { runId: msg.runId } }),
  scan: () => igCards("1", "2", "3")
};

test("Instagram 首页延迟加载：等待两次后读到新推荐，无需刷新，按剩余额度入库", async (t) => {
  const { calls, counts, log } = await run(t, {
    ...igRun, instagramAssist: true,
    scan: n => n < 5 ? igRun.scan() : igCards("2", "3", "4", "5", "6", "7", "8", "9", "10", "11")
  });
  assert.equal(calls.open.length, 1);
  assert.deepEqual(calls.scan.map(m => m.scroll), [false, true, false, true, false]);
  assert.ok(calls.scan[2].at - calls.scan[1].at >= 3000);
  assert.ok(calls.scan[4].at - calls.scan[3].at >= 6000);
  assert.ok(calls.open.every(msg => msg.quiet && msg.runId === calls.open[0].runId));
  assert.equal(calls["ig-more"].length, 0);
  assert.equal(calls.show.length, 0);
  assert.deepEqual(counts, { instagram: 10 });
  assert.equal(calls.collect.length, 10);
  assert.equal(new Set(calls.collect.map((m) => m.url)).size, 10);
  assert.ok(log.every((entry) => entry.status === "saved"));
});

for (const quiet of [true, false]) {
  test(`Instagram ${quiet ? "后台" : "独立窗口"}搜索只加载 5 条，原词刷新后同一轮从 4 + 4 + 2 补满`, async t => {
    let page = 0;
    const groups = [["1", "2", "3", "4", "video"], ["1", "5", "6", "7", "8"], ["6", "9", "10", "11"]];
    const {calls, summary, statuses, log, counts} = await run(t, {
      ...igRun, quiet, instagramKeywords: ["Avengers"],
      open: n => { page = n - 1; return ok; },
      scan: () => igCards(...groups[page]),
      collect: (_, msg) => msg.url.endsWith("/video/") ? { skipped: true, reason: "是视频" } : ok
    });
    assert.equal(summary, "本次已采够");
    assert.deepEqual(counts, {instagram: 10});
    assert.deepEqual(calls.open.map(m => [m.keyword,m.quiet,!!m.reuseOnly]), [
      ["Avengers",quiet,false], ["Avengers",quiet,true], ["Avengers",quiet,true]
    ]);
    assert.ok(calls.scan.every(m => m.keyword === "Avengers"));
    assert.equal(new Set([...calls.open,...calls.scan,...calls.collect].map(m => m.runId)).size, 1);
    assert.equal(new Set(calls.collect.map(m => m.url)).size, 11);
    assert.equal(calls.collect.length, 11);
    assert.equal(log.filter(x => x.status === "saved").length, 10);
    assert.ok(statuses.some(s => s.includes("刷新搜索「Avengers」") && s.includes("还差 6 条")));
    assert.equal(calls.show.length, 0);
  });
}

test("Instagram 首屏为空会等待；停止后不再重读或刷新", async t => {
  const { calls, statuses, summary } = await run(t, { ...igRun, instagramKeywords: ["花"],
    scan: () => igCards(), stopOnWait: true });
  assert.ok(statuses.some(s => s.includes("暂未加载新帖")));
  assert.equal(calls.scan.length, 1);
  assert.equal(calls.open.length, 1);
  assert.equal(calls.collect.length, 0);
  assert.match(summary, /已停止/);
});

test("Instagram 空白首页重载后出现帖子，同一屏的重复链接只处理一次", async t => {
  let page = 0;
  const { calls, counts } = await run(t, { ...igRun, instagramDaily: 2,
    open: n => { page = n; return ok; }, scan: () => page === 1 ? igCards() : igCards("a", "a", "b") });
  assert.equal(calls.open.length, 2);
  assert.deepEqual(calls.collect.map(m => m.url), [igPost("a").url, igPost("b").url]);
  assert.equal(counts.instagram, 2);
});

test("Instagram 刷新前登录失效或用户关页，不能重开搜索", async t => {
  const { calls, issues } = await run(t, { ...igRun, instagramKeywords: ["Avengers"],
    scan: n => n < 3 ? igCards("a") : {ok:false,closed:true,error:"采集页已关闭"} });
  assert.equal(calls.open.length, 1);
  assert.equal(calls.collect.length, 1);
  assert.match(issues[0].reason, /采集页已关闭/);
});

test("Instagram 搜索连续两次刷新无新增，报告未采满而不是单帖失败", async t => {
  const { calls, log, summary } = await run(t, {...igRun, instagramKeywords:["Avengers"]});
  assert.equal(calls.open.length, 3);
  assert.equal(calls.collect.length, 3);
  assert.equal(log[0].status, "partial");
  assert.match(log[0].reason, /刷新 2 次.*已存 3 条.*还差 7 条/);
  assert.match(summary, /还差 7 条/);
});

test("Instagram 每次重载仅出现一条新帖也有刷新总上限", async t => {
  let page = 0;
  const { calls, log } = await run(t, { ...igRun, instagramKeywords:["Avengers"],
    open: n => { page = n; return ok; }, scan: () => igCards(String(page)) });
  assert.equal(calls.open.length, 9);
  assert.equal(calls.collect.length, 9);
  assert.match(log[0].reason, /刷新 8 次.*还差 1 条/);
});

test("Instagram 首页在第一次打开时已冻结，沿用原组恢复后从 0 采到 10 条", async t => {
  const posts = Array.from({ length: 10 }, (_, i) => String(i + 1));
  const { calls, counts, issues } = await run(t, { ...igRun,
    open: n => n === 1 ? { ok: false, frozen: true, error: "后台列表页冻结" } : ok,
    scan: () => igCards(...posts)
  });
  assert.deepEqual(counts, { instagram: 10 });
  assert.equal(issues.length, 0);
  assert.deepEqual(calls.open.map(m => [m.keyword, !!m.reuseOnly]), [["", false], ["", true]]);
  assert.equal(calls.open[1].runId, calls.open[0].runId);
  assert.equal(calls.show.length, 0);
});

test("Instagram 后台列表冻结后重载原来源，重合的推荐只采一次并续满 10 条", async t => {
  const { calls, counts, log, issues, summary } = await run(t, {
    ...igRun, instagramKeywords: ["海边"],
    scan: n => n === 1 ? igCards("1", "2", "3") : n === 2 ? { ok: false, frozen: true, error: "列表页冻结" } :
      igCards("2", "3", "4", "5", "6", "7", "8", "9", "10"),
    collect: n => n === 2 ? { ok: false, frozen: true, retryable: true, error: "详情页冻结" } : ok
  });
  assert.equal(counts.instagram, 10);
  assert.equal(summary, "本次已采够");
  assert.equal(issues.length, 0);
  assert.equal(log.length, 10);
  assert.equal(new Set(log.map(row => row.url)).size, 10);
  assert.ok(log.every(row => row.status === "saved"));
  assert.deepEqual(calls.scan.map(msg => msg.scroll), [false, true, false]);
  assert.deepEqual(calls.open.map(msg => [msg.keyword, msg.quiet, !!msg.reuseOnly]), [["海边", true, false], ["海边", true, true]]);
  assert.equal(new Set([...calls.scan, ...calls.open, ...calls.collect].map(msg => msg.runId)).size, 1);
  assert.equal(calls.collect.length, 11);
  assert.equal(calls.collect[1].url, calls.collect[2].url);
  assert.equal(calls.show.length, 0);
});

test("持续冻结只在原页恢复一次", async t => {
  const stalled = await run(t, { ...igRun, scan: () => ({ ok: false, frozen: true, error: "后台列表页仍冻结" }) });
  assert.equal(stalled.calls.open.length, 2);
  assert.equal(stalled.calls.scan.length, 2);
  assert.equal(stalled.calls.collect.length, 0);
  assert.equal(stalled.issues.length, 1);
});

test("详情可能已入库时即使浏览器报冻结也不重发", async t => {
  const ambiguous = await run(t, { ...igRun, collect: () => ({ ok: false, frozen: true, retryable: false, error: "详情页冻结" }) });
  assert.equal(ambiguous.calls.collect.length, 1);
  assert.equal(ambiguous.calls.open.length, 1);
  assert.deepEqual(ambiguous.counts, {});
});

test("Instagram 后台推荐不足时只记未采满，保留实际条数，不申请新窗口", async (t) => {
  const { calls, counts, log } = await run(t, igRun);
  assert.equal(calls["ig-more"].length, 0);
  assert.equal(calls.scan.length, 14);
  assert.equal(calls.show.length, 0);
  assert.equal(counts.instagram, 3);
  assert.equal(log[0].status, "partial");
  assert.match(log[0].reason, /已存 3 条.*还差 7 条/);
  assert.ok(!log.some((e) => e.status === "failed"));
});

for (const [reason, patch] of [
  ["旧配置关闭补采开关", { instagramAssist: false }],
  ["独立窗口模式", { quiet: false }],
  ["关键词搜索", { instagramKeywords: ["旅行"] }],
  ["首次已达标", { instagramDaily: 3 }],
  ["平台要求登录", { scan: () => ({ loginWall: true, cards: [], ok: true }) }],
  ["刷新后已达标", { instagramDaily: 4, scan: (n) => n < 3 ? igCards("1","2","3") : igCards("4") }]
]) {
  test(`Instagram ${reason}时不创建额外窗口`, async (t) => {
    const { calls } = await run(t, { ...igRun, ...patch });
    assert.equal(calls["ig-more"].length, 0);
  });
}

for (const [op, stage] of [["open", "打开平台页面"], ["scan", "读取帖子列表"], ["collect", "读取帖子或下载媒体"]]) {
  test(`批量采集：${stage}不回包，提示阶段、跳过剩余关键词，清理也卡住仍能接着采`, async (t) => {
    const pending = Promise.withResolvers();
    const { calls, counts, issues, log } = await run(t, {
      alsoX: true, keywords: ["海边", "旅行"],
      [op]: (n) => n === 1 ? pending.promise : undefined,
      close: () => new Promise(() => {})
    });
    assert.deepEqual(calls.open.map((m) => m.platform), ["xhs", "x"]);
    assert.equal(calls[op].filter((m) => m.platform === "xhs").length, 1);
    assert.equal(calls.close[0].runId, calls.open[0].runId);
    assert.notEqual(calls.open[0].runId, calls.open[1].runId);
    assert.equal(issues[0].id, "xhs");
    assert.match(issues[0].reason, new RegExp(stage + "超时"));
    assert.equal(log[1].reason, issues[0].reason);
    pending.resolve({ ok: true, recordId: "late" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(log.map((entry) => entry.status), ["saved", "failed"]);
    assert.deepEqual(counts, { x: 1 });
  });
}

test("同一平台已经读到过帖子，随后弹出安全验证也立即跳过该平台", async (t) => {
  const { counts, calls, issues } = await run(t, {
    alsoX: true, daily: 2,
    scan: (n) => n === 2 ? { ...cards("blocked"), loginWall: true, verification: true } : cards("a")
  });
  assert.equal(calls.collect.length, 2);
  assert.match(issues[0].reason, /安全验证/);
  assert.deepEqual(counts, { xhs: 1, x: 1 });
});

test("打开页面超时后等待并重试原平台和关键词", async (t) => {
  const { calls, counts } = await run(t, { open: (n) => n === 1 ? { ok: false, error: "页面加载超时" } : ok });
  assert.deepEqual(calls.open.map((m) => [m.platform, m.keyword]), [["xhs", "旅行"], ["xhs", "旅行"]]);
  assert.ok(calls.open[1].at > calls.open[0].at);
  assert.deepEqual(counts, { xhs: 1 });
});

test("扫描连续断连两次后退避恢复，同一轮不再采集已成功的卡片", async (t) => {
  const { calls, counts } = await run(t, {
    daily: 2,
    scan(n) {
      if (n === 1) return cards("a");
      if (n <= 3) throw new Error("后台连接断开");
      return cards("a", "b");
    }
  });
  assert.equal(calls.scan.length, 4);
  const [, first, second, third] = calls.scan;
  assert.ok(first.at < second.at && second.at < third.at);
  assert.deepEqual(calls.scan.map((m) => m.scroll), [false, true, false, false]);
  assert.ok(first.runId && calls.collect.every((m) => m.runId === first.runId));
  assert.deepEqual(calls.collect.map((m) => m.url), cards("a", "b").cards.map((c) => c.url));
  assert.deepEqual(counts, { xhs: 2 });
});

test("扫描持续失败只尝试三次，记录实际错误并继续下个平台", async (t) => {
  const { calls, log, counts } = await run(t, {
    alsoX: true,
    scan: (_, msg) => msg.platform === "xhs"
      ? { ok: false, error: "扫描脚本连接超时" }
      : { ok: true, cards: [{ key: "1", title: "帖子", url: "https://x.com/demo/status/1" }] }
  });
  assert.deepEqual(calls.scan.map((m) => m.platform), ["xhs", "xhs", "xhs", "x"]);
  assert.match(log.find((item) => item.platform === "xhs" && item.status === "failed")?.reason ?? "", /扫描脚本连接超时/);
  assert.deepEqual(counts, { x: 1 });
});

test("用户在退避期间停止，不再重试或打开下个平台", async (t) => {
  const { calls, summary } = await run(t, {
    stopOnWait: true, alsoX: true, scan: () => { throw new Error("后台断连"); }
  });
  assert.equal(calls.stop.length, 1);
  assert.equal(calls.open.length, 1);
  assert.equal(calls.scan.length, 1);
  assert.match(summary, /已停止/);
});

for (const [op, label] of [["scan", "扫描列表"], ["collect", "采集单帖"]]) {
  test(`${label}遇到明确关窗信号不重开窗口`, async (t) => {
    const { calls } = await run(t, { [op]: () => ({ ok: false, closed: true }) });
    assert.equal(calls.open.length, 1);
    assert.equal(calls[op].length, 1);
  });

  test(`独立窗口模式下${label}遇到登录或验证要求只展示一次窗口，不自动重试`, async (t) => {
    const response = op === "scan" ? { ok: true, loginWall: true, cards: [] } : { ok: false, needLogin: true };
    const { calls, counts } = await run(t, { quiet: false, [op]: () => response });
    assert.equal(calls.open.length, 1);
    assert.equal(calls[op].length, 1);
    assert.equal(calls.show.length, 1);
    assert.deepEqual(counts, {});
  });

  test(`默认后台${label}需要登录时只留链接，继续下一平台`, async (t) => {
    const response = op === "scan" ? { ok: true, loginWall: true, cards: [] } : { ok: false, needLogin: true };
    const { calls, counts, log } = await run(t, {
      alsoX: true,
      [op]: (_, msg) => msg.platform === "xhs" ? response : undefined
    });
    assert.deepEqual(calls.open.map((m) => [m.platform, m.quiet]), [["xhs", true], ["x", true]]);
    assert.equal(calls.show.length, 0);
    assert.equal(calls.close.length, 1);
    assert.deepEqual(counts, { x: 1 });
    const row = log.find((item) => item.platform === "xhs");
    assert.match(row.reason, /点击标题.*登录/);
    assert.match(row.url, /^https:\/\/www\.xiaohongshu\.com\//);
  });
}

test("折叠失败直接停止，显示实际原因，不能重试或退回独立窗口", async (t) => {
  const { calls, summary } = await run(t, {
    alsoX: true, open: () => ({ ok: false, stopped: true, error: "标签组未折叠" })
  });
  assert.equal(calls.open.length, 1);
  assert.equal(calls.scan.length, 0);
  assert.equal(calls.show.length, 0);
  assert.equal(summary, "标签组未折叠");
});

test("采集响应丢失，不重复发送同一条采集请求", async (t) => {
  const { calls, counts, log } = await run(t, {
    scan: () => cards("a", "b"),
    collect(n) {
      if (n === 1) throw new Error("回复前消息通道关闭");
      return ok;
    }
  });
  assert.deepEqual(calls.collect.map((m) => m.url), cards("a", "b").cards.map((c) => c.url));
  assert.deepEqual(counts, { xhs: 1 });
  assert.deepEqual(log.map((row) => row.status), ["saved", "failed"]);
});

test("单帖只在后台明确尚未开始时重试，最终只记一次成功", async (t) => {
  const { calls, counts, log } = await run(t, {
    collect: (n) => n === 1 ? { ok: false, retryable: true, error: "临时无法读取窗口" } : ok
  });
  assert.equal(calls.collect.length, 2);
  assert.equal(calls.collect[0].url, calls.collect[1].url);
  assert.deepEqual(counts, { xhs: 1 });
  assert.deepEqual(log.map((row) => row.status), ["saved"]);
});

test("关键词搜索中途断连会在原关键词上重新打开并继续，不跳过整个平台", async (t) => {
  const { calls, counts, issues, log, summary } = await run(t, {
    daily: 2, keywords: ["海边"],
    scan(n) {
      if (n === 1) return cards("a");
      if (n <= 4) throw new Error("后台连接断开");
      return cards("a", "b");
    }
  });
  assert.deepEqual(counts, { xhs: 2 });
  assert.equal(summary, "本次已采够");
  assert.equal(calls.open.length, 2);
  assert.deepEqual(calls.open.map((m) => m.keyword), ["海边", "海边"]);
  assert.notEqual(calls.open[0].runId, calls.open[1].runId);
  assert.equal(calls.scan.length, 5);
  assert.ok(!issues.some((it) => /连接中断/.test(it.reason)));
  assert.ok(log.filter((it) => it.status === "saved").length === 2);
  assert.ok(log.every((it) => it.status !== "failed"));
});

test("跳过的视频把列表封面写进结果，供批量页显示视频封面", async (t) => {
  const { log, counts } = await run(t, {
    keywords: [], media: "image",
    scan: () => ({ ok: true, cards: [{
      key: "reel1", title: "视频帖子", url: "https://www.instagram.com/reel/reel1/",
      media: "video", cover: "https://cdninstagram.com/reel1.jpg"
    }] })
  });
  assert.deepEqual(counts, {});
  const row = log.find((it) => it.status === "skipped" && it.title === "视频帖子");
  assert.equal(row.reason, "是视频");
  assert.equal(row.cover, "https://cdninstagram.com/reel1.jpg");
  assert.equal(row.video, true);
});
