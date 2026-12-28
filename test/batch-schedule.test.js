import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { CONFIG_KEY, DAY_KEY, LOG_KEY, normalizeConfig, normalizeSchedule, today } from "../shared/batch-config.js";
import { initBatchSchedule } from "../shared/batch-schedule.js";

const at = (day, hour, minute = 0) => new Date(2026, 2, day, hour, minute).getTime();
const daily = { enabled: true, time: "10:00" };

async function setup(t, schedule = daily, { windows = [{ id: 3, focused: true }], start } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: at(7, 9) });
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const event = () => ({ addListener(fn) { this.emit = fn; } });
  const config = { schedule, platforms: { xhs: { daily: 2 }, x: { daily: 0 }, instagram: { daily: 0 } } };
  const local = { [CONFIG_KEY]: config };
  const session = {};
  const started = [];
  let alarm;
  globalThis.chrome = {
    storage: {
      onChanged: event(),
      local: {
        get: async (key) => ({ [key]: structuredClone(local[key]) }),
        set: async (data) => Object.assign(local, structuredClone(data))
      },
      session: {
        get: async (key) => ({ [key]: session[key] }),
        set: async (values) => { Object.assign(session, values); },
        async remove(keys) { for (const key of [keys].flat()) delete session[key]; }
      }
    },
    runtime: { getURL: (file) => "chrome-extension://test/" + file, onStartup: event(), onInstalled: event() },
    alarms: {
      onAlarm: event(),
      get: async () => alarm,
      async create(name, options) { alarm = { name, scheduledTime: options.when }; },
      async clear() { alarm = undefined; }
    },
    windows: { getAll: async () => windows },
    tabs: { create: async () => { throw new Error("定时任务不应打开页面"); } }
  };
  const startFn = start ?? (async (config, opts) => {
    started.push([config, opts]);
    return { ok: true, batchId: "run-" + started.length };
  });
  await initBatchSchedule(startFn);
  return {
    config, local, session, started, windows, startFn,
    get alarm() { return alarm; },
    async update(value) {
      config.schedule = value;
      globalThis.chrome.storage.onChanged.emit({ [CONFIG_KEY]: {} }, "local");
      await tick();
    },
    async fire(now) {
      t.mock.timers.setTime(now);
      const fired = alarm;
      alarm = undefined;
      globalThis.chrome.alarms.onAlarm.emit(fired);
      await tick();
    }
  };
}

test("旧版或无效的时间默认关闭，开关与改时会更新或取消闹钟", async (t) => {
  const s = await setup(t, null);
  assert.equal(s.alarm, undefined);
  for (const time of ["", "9:00", "24:00", "10:60", "10:00:00", null]) {
    const cfg = normalizeConfig({ schedule: { enabled: true, time } });
    assert.deepEqual(cfg.schedule, { enabled: false, time: "10:00" });
  }
  assert.deepEqual(normalizeSchedule({ enabled: true, time: "08:45" }), { enabled: true, time: "08:45" });
  await s.update(daily);
  assert.equal(s.alarm.scheduledTime, at(7, 10));
  await s.update({ ...daily, time: "08:45" });
  assert.equal(s.alarm.scheduledTime, at(8, 8, 45));
  await s.update({ ...daily, enabled: false });
  assert.equal(s.alarm, undefined);
  assert.deepEqual(s.session, {});
  assert.deepEqual(s.started, []);
});

test("每日按本地钟点直接在后台启动，不需要打开墨川页面，重复唤醒只启动一次", async (t) => {
  const s = await setup(t);
  const alarm = s.alarm;
  await s.fire(at(7, 10));
  assert.equal(s.started.length, 1);
  assert.equal(s.started[0][1].scheduled, true);
  assert.equal(s.alarm.scheduledTime, at(8, 10));
  globalThis.chrome.alarms.onAlarm.emit(alarm);
  await tick();
  await initBatchSchedule(s.startFn);
  assert.equal(s.started.length, 1);
  await s.fire(at(8, 10, 1));
  assert.equal(s.started.length, 2);
  assert.equal(s.alarm.scheduledTime, at(9, 10));
});

test("后台重启恢复丢失的闹钟，浏览器重开不补跑错过的一轮", async (t) => {
  const s = await setup(t);
  await globalThis.chrome.alarms.clear();
  await initBatchSchedule(s.startFn);
  assert.equal(s.alarm.scheduledTime, at(7, 10));
  for (const key of Object.keys(s.session)) delete s.session[key];
  t.mock.timers.setTime(at(7, 12));
  await globalThis.chrome.runtime.onStartup.emit();
  assert.equal(s.alarm.scheduledTime, at(8, 10));
  assert.equal(s.started.length, 0);
  await s.fire(at(8, 10));
  assert.equal(s.started.length, 1);
});

test("后台定时采集没有普通窗口时跳过并留记录，次日有普通窗口时照常运行", async (t) => {
  const s = await setup(t, daily, { windows: [] });
  s.local[LOG_KEY] = [{ status: "saved", title: "已入库" }];
  await s.fire(at(7, 10));
  assert.equal(s.alarm.scheduledTime, at(8, 10));
  assert.equal(s.local[LOG_KEY][0].status, "skipped");
  assert.match(s.local[LOG_KEY][0].reason, /普通浏览器窗口/);
  assert.equal(s.local[LOG_KEY][1].title, "已入库");
  assert.equal(s.started.length, 0);
  s.windows.push({ id: 2, incognito: true, focused: true });
  await s.fire(at(8, 10));
  assert.equal(s.started.length, 0);
  s.windows.push({ id: 3 });
  await s.fire(at(9, 10));
  assert.equal(s.started.length, 1);
});

test("用户明确关闭后台采集时即使没有普通窗口也按时在后台启动", async (t) => {
  const s = await setup(t, daily, { windows: [] });
  s.config.quiet = false;
  await s.fire(at(7, 10));
  assert.equal(s.started.length, 1);
  assert.equal(s.started[0][0].quiet, false);
});

test("当天已采够也按时另启一轮，没有启用平台时不启动", async (t) => {
  const s = await setup(t);
  s.local[DAY_KEY] = { date: today(), counts: { xhs: 2 } };
  await s.fire(at(7, 10));
  assert.equal(s.started.length, 1);
  s.config.platforms.xhs.enabled = false;
  await s.fire(at(8, 10));
  assert.equal(s.started.length, 1);
});

test("上一次采集还在跑时跳过本次定时任务并留记录", async (t) => {
  const s = await setup(t, daily, { start: async () => ({ ok: false, running: true, error: "已有任务" }) });
  await s.fire(at(7, 10));
  assert.equal(s.local[LOG_KEY][0].status, "skipped");
  assert.match(s.local[LOG_KEY][0].reason, /还在运行/);
});
