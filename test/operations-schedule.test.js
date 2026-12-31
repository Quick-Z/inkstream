import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { dwellSeconds, operationRule } from "../app/operations-rules.js";
import { initOperationsSchedule, operationWindow, OPERATIONS_JOB, OPERATIONS_LOG, OPERATIONS_ALARM } from "../shared/operations-schedule.js";

const at = (day, hour, minute = 0) => new Date(2026, 5, day, hour, minute).getTime();
const morning = { keywords: "海边", workHours: true, workStart: "09:00", workEnd: "12:00" };

function setup(t, now, perform, loadAI) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; });
  const event = () => ({ addListener(fn) { this.emit = fn; } });
  const calls = [], data = {};
  let alarm;
  globalThis.chrome = {
    storage: { local: {
      get: async key => ({ [key]: structuredClone(data[key]) }),
      set: async patch => Object.assign(data, structuredClone(patch)),
      remove: async key => { delete data[key]; }
    } },
    runtime: { onStartup: event(), onInstalled: event(), sendMessage: async () => {} },
    alarms: {
      onAlarm: event(),
      create: async (name, { when }) => { assert.equal(name, OPERATIONS_ALARM); alarm = when; },
      clear: async () => { alarm = null; }
    }
  };
  async function run(options) {
    const rule = options.rules[0];
    calls.push({ platform: rule.platform, time: Date.now(), seen: [...options.seenKeys] });
    if (perform) return perform(options);
    const key = "post" + calls.length;
    if (rule.likeLimit) await options.beforeLike(key);
    options.onResult({ platform: rule.platform, status: rule.likeLimit ? "liked" : "browsed", key, title: "不保存的标题", browsed: !!rule.browseLimit });
    return 1;
  }
  let scheduler = initOperationsSchedule(run, loadAI);
  return {
    data, calls,
    get job() { return data[OPERATIONS_JOB]; },
    get alarm() { return alarm; },
    async start(defaults, platforms) { await scheduler.start({ defaults, platforms }); await flush(); },
    async restart(time) {
      t.mock.timers.setTime(time);
      alarm = null;
      scheduler = initOperationsSchedule(run, loadAI);
      await globalThis.chrome.runtime.onStartup.emit();
    },
    async fire(time) {
      t.mock.timers.setTime(time);
      alarm = null;
      await globalThis.chrome.alarms.onAlarm.emit({ name: OPERATIONS_ALARM });
    },
    stop: clear => scheduler.stop(clear),
    dismiss: id => scheduler.dismiss(id)
  };
}

test("每帖独立取停留区间内的整秒数，非法区间和无效工作时间不能启动", () => {
  const rule = operationRule({ ...morning, browseMin: "4", browseMax: "9" });
  assert.equal(dwellSeconds(rule, () => 0), 4);
  assert.equal(dwellSeconds(rule, () => .9999), 9);
  assert.throws(() => operationRule({ ...morning, browseMin: 6, browseMax: 5 }), { field: "browseMax" });
  for (const workEnd of ["", "24:00", "09:00", "01:62"]) assert.throws(() => operationRule({ ...morning, workEnd }));
  const night = { workStart: "23:00", workEnd: "02:00" };
  assert.deepEqual(operationWindow(night, at(2, 1)), { from: at(1, 23), until: at(2, 2) });
  assert.deepEqual(operationWindow(night, at(2, 2)), { from: at(2, 23), until: at(3, 2) });
});

test("默认一轮 24 小时，分批执行、跨重启恢复进度、完成后不重复", async t => {
  const s = setup(t, at(1, 13));
  await s.start({ keywords: "海边", browse: true, browseLimit: 3, like: true, likeLimit: 1 });
  assert.equal(s.job.tasks[0].until, at(2, 13));
  assert.equal(s.calls.length, 1);
  assert.equal(s.job.tasks[0].liked, 1);
  assert.ok(s.alarm > at(1, 13) && s.alarm < at(2, 13));
  assert.ok(!JSON.stringify(s.job).includes("不保存的标题"));
  const next = s.alarm;
  await s.restart(next - 1);
  assert.equal(s.alarm, next);
  assert.equal(s.calls.length, 1);
  await s.restart(next + 1000);
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.calls[1].seen, ["post1"]);
  await s.fire(s.alarm);
  assert.equal(s.calls.length, 3);
  assert.equal(s.job.status, "done");
  assert.equal(s.job.tasks[0].browsed, 3);
  assert.equal(s.job.tasks[0].liked, 1);
  assert.doesNotMatch(JSON.stringify(s.job), /post1|海边/);
  assert.equal(s.alarm, null);
  await s.restart(at(4, 17));
  assert.equal(s.calls.length, 3);
});

test("独立窗口只在规定时间内运行，任务过期不补跑，重复唤醒不重复提交", async t => {
  const s = setup(t, at(1, 8));
  await s.start({ ...morning, browseLimit: 3 }, { instagram: {
    enabled: true, useDefault: false, custom: { ...morning, workStart: "14:00", workEnd: "16:00", browseLimit: 1 }
  } });
  assert.equal(s.alarm, at(1, 9));
  assert.equal(s.calls.length, 0);
  await assert.rejects(s.start(morning), /已有/);
  await s.fire(at(1, 9));
  await s.fire(at(1, 9));
  assert.equal(s.calls.length, 1);
  assert.ok(s.alarm < at(1, 12));
  await s.restart(at(1, 12));
  assert.equal(s.alarm, at(1, 14));
  await s.fire(at(1, 14));
  assert.deepEqual(s.calls.map(c => c.platform), ["xhs", "instagram"]);
  assert.equal(s.job.status, "done");
  assert.match(s.job.message, /部分/);
});

test("每天重复按本地时间重置，手动停止后不再唤醒", async t => {
  const s = setup(t, at(1, 13));
  await s.start({ ...morning, browseLimit: 1, repeat: true });
  assert.equal(s.alarm, at(2, 9));
  await s.fire(at(2, 9));
  assert.equal(s.alarm, at(3, 9));
  await s.fire(at(3, 9));
  assert.equal(s.calls.length, 2);
  assert.equal(s.job.tasks[0].browsed, 1);
  await s.stop();
  assert.equal(s.job.status, "stopped");
  assert.equal(s.alarm, null);
  await s.restart(at(4, 9));
  assert.equal(s.calls.length, 2);
  await s.stop(true);
  assert.equal(s.job, undefined);
});

test("验证限制、上轮点赞回执不明均停止自动化，不重试", async t => {
  const s = setup(t, at(2, 9), async () => { throw new Error("需要验证"); });
  await s.start(morning);
  assert.equal(s.job.status, "error");
  assert.equal(s.alarm, null);
  await s.start({ ...morning, workStart: "10:00", like: true });
  s.job.status = "running";
  s.job.unconfirmed = "post1";
  await s.restart(at(2, 11));
  assert.equal(s.job.status, "error");
  assert.match(s.job.message, /未确认/);
  assert.equal(s.calls.length, 1);
});

const config = { apiKey: "private-key", baseUrl: "https://ai.example.com/v1", model: "model" };
const commentOnly = { ...morning, comment: true, commentLimit: 1, commentAvoid: "不提问" };

test("后台启动和实际执行前都检查 AI 配置，关闭后不会把帖子交给模型", async t => {
  let current;
  const s = setup(t, at(1, 8), undefined, async () => current);
  await assert.rejects(s.start(commentOnly), /AI 配置/);
  assert.equal(s.job, undefined);
  current = config;
  await s.start(commentOnly);
  assert.doesNotMatch(JSON.stringify(s.job), /private-key|ai.example.com/);
  current = null;
  await s.fire(at(1, 9));
  assert.equal(s.job.status, "error");
  assert.match(s.job.message, /AI 配置/);
  assert.equal(s.calls.length, 0);
});

test("评论额度分平台按本机日期累计，停止、重启和重复开任务不能重置，次日重新计算", async t => {
  const s = setup(t, at(1, 9), async ({ comments, rules, onResult }) => {
    assert.equal(rules[0].commentLimit, 1);
    assert.equal(comments.eligible("a"), true);
    assert.equal(await comments.reserve("a"), true);
    await comments.settle("a", "commented");
    assert.equal(comments.eligible("a"), false);
    const item = { platform: rules[0].platform, key: "a", status: "commented", commented: true, commentAttempted: true };
    onResult(item);
    return 1;
  }, async () => config);
  const platforms = { instagram: { enabled: true } };
  await s.start(commentOnly, platforms);
  assert.equal(s.job.status, "done");
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.job.tasks.map(task => task.commented), [1, 1]);
  assert.doesNotMatch(JSON.stringify(s.data), /private-key|ai.example.com|不提问/);
  await s.stop();
  await s.restart(at(1, 11));
  await s.start(commentOnly, platforms);
  assert.equal(s.calls.length, 2);
  assert.match(s.job.message, /今日评论已达上限/);
  await s.restart(at(2, 10));
  await s.start(commentOnly);
  assert.equal(s.calls.length, 3);
  await s.stop(true);
  assert.deepEqual(s.data, {});
});

test("回执丢失保留占用，不重试同一条评论，关闭评论时不依赖 AI", async t => {
  let requested = 0;
  const s = setup(t, at(1, 9), async ({ comments, rules }) => {
    if (!rules[0].commentLimit) return 0;
    assert.equal(await comments.reserve("unknown"), true);
    throw new Error("回执丢失");
  }, async () => { requested++; return config; });
  await s.start(commentOnly);
  assert.equal(s.job.status, "error");
  assert.match(s.job.message, /评论结果未确认/);
  await s.start(commentOnly);
  assert.equal(s.calls.length, 1);
  const before = requested;
  await s.start(morning);
  assert.equal(requested, before);
  assert.equal(s.calls.length, 2);
});

test("后台运营持久化结构化审计日志，按上限滚动保留、过滤危险链接且不含凭据", async t => {
  const secretComment = "浅烘的果香和这个水温很搭。";
  let batch = 0;
  const s = setup(t, at(1, 9), async ({ rules, onResult }) => {
    batch++;
    if (batch === 1) {
      onResult({
        platform: rules[0].platform,
        key: "p1",
        title: "咖啡手冲笔记",
        url: "https://www.xiaohongshu.com/explore/p1",
        author: "小王",
        keyword: "海边",
        status: "liked",
        browsed: true,
        commented: true,
        commentText: secretComment
      });
      onResult({
        platform: rules[0].platform,
        key: "p2",
        title: "危险链接帖",
        url: "javascript:alert(1)",
        status: "skipped",
        reason: "排除词"
      });
      return 2;
    }
    for (let i = 0; i < 205; i++) {
      onResult({
        platform: rules[0].platform,
        key: `bulk-${i}`,
        title: `帖子 ${i}`,
        url: `https://www.xiaohongshu.com/explore/bulk-${i}`,
        status: "browsed",
        browsed: true
      });
    }
    return 205;
  }, async () => config);

  await s.start({ ...morning, browse: true, browseLimit: 1, like: true, likeLimit: 1 });
  const log = s.data[OPERATIONS_LOG];
  assert.ok(Array.isArray(log));
  assert.equal(log.length, 2);
  assert.equal(log[0].title, "咖啡手冲笔记");
  assert.equal(log[0].url, "https://www.xiaohongshu.com/explore/p1");
  assert.equal(log[0].commentText, secretComment);
  assert.equal(log[0].commented, true);
  assert.equal(log[0].browsed, true);
  assert.equal(typeof log[0].at, "number");
  assert.equal(log[1].url, "");
  assert.doesNotMatch(JSON.stringify(log), /private-key|ai\.example\.com/);

  // 超过容量上限时滚动裁剪，保留最新记录
  await s.start({ ...morning, browse: true, browseLimit: 1 });
  assert.ok(s.data[OPERATIONS_LOG].length <= 200);
  assert.equal(s.data[OPERATIONS_LOG].at(-1).key, "bulk-204");

  // dismiss 同步清理持久化日志与任务摘要
  await s.dismiss(s.job.id);
  assert.equal(s.data[OPERATIONS_JOB], undefined);
  assert.equal(s.data[OPERATIONS_LOG], undefined);
});
