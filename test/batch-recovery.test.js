import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY_KEY, LOG_KEY, startRun } from "../app/batch-run.js";

const ok = { ok: true };
const cards = (...keys) => ({
  ok: true,
  cards: keys.map((key) => ({ key, title: key, url: `https://www.xiaohongshu.com/explore/${key}` }))
});

// 只模拟扩展消息和本地存储，重试、去重、计数都走真实运行器。
async function run(t, { daily = 1, alsoX = false, quiet, stopOnWait = false, open, scan, collect } = {}) {
  const platforms = {
    xhs: { daily, keywords: ["旅行"], skipCollected: false },
    x: { daily: 1, enabled: alsoX, skipCollected: false },
    instagram: { enabled: false }
  };
  const store = {};
  const calls = { open: [], scan: [], collect: [], show: [], stop: [], close: [] };
  let task;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (fn, ms) => queueMicrotask(() => {
    now += ms;
    if (stopOnWait) {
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
      return ok;
    } }
  };
  const summary = await new Promise((onEnd) => { task = startRun({ config: { platforms, quiet }, onEnd }); });
  return { calls, summary, counts: store[DAY_KEY]?.counts ?? {}, log: store[LOG_KEY] ?? [] };
}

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
