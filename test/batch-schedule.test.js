import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { CONFIG_KEY, DAY_KEY, LOG_KEY, TRIGGER_KEY, normalizeConfig, today } from "../shared/batch-config.js";
import { initBatchSchedule } from "../shared/batch-schedule.js";

const url = "chrome-extension://test/app/batch.html";
const at = (day, hour, minute = 0) => new Date(2026, 2, day, hour, minute).getTime();
const daily = { enabled: true, time: "10:00" };

async function setup(t, schedule = daily) {
  t.mock.timers.enable({ apis: ["Date"], now: at(7, 9) });
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const event = () => ({ addListener(fn) { this.emit = fn; } });
  const config = { schedule, platforms: { xhs: { daily: 2 }, x: { daily: 0 }, instagram: { daily: 0 } } };
  const local = { [CONFIG_KEY]: config };
  const session = {};
  const tabs = [];
  const created = [];
  const requests = [];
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
        async set(values) {
          Object.assign(session, values);
          if (values[TRIGGER_KEY]) requests.push(values[TRIGGER_KEY]);
        },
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
    windows: { getAll: async () => [{ id: 2, incognito: true, focused: true }, { id: 3 }] },
    tabs: {
      query: async () => tabs,
      async create(options) {
        created.push(options);
        const tab = { id: 42, ...options };
        tabs.push(tab);
        return tab;
      }
    }
  };
  await initBatchSchedule();
  return {
    config, local, session, tabs, created, requests,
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
  await s.update(daily);
  assert.equal(s.alarm.scheduledTime, at(7, 10));
  await s.update({ ...daily, time: "08:45" });
  assert.equal(s.alarm.scheduledTime, at(8, 8, 45));
  await s.update({ ...daily, enabled: false });
  assert.equal(s.alarm, undefined);
  assert.deepEqual(s.session, {});
  assert.deepEqual(s.requests, []);
});

test("每日按本地钟点运行，首次在后台开页，次日复用，重复唤醒只启动一次", async (t) => {
  const s = await setup(t);
  const alarm = s.alarm;
  await s.fire(at(7, 10));
  assert.deepEqual(s.created, [{ url, active: false, windowId: 3 }]);
  assert.deepEqual(s.requests, [{ tabId: 42, time: "10:00", sentAt: at(7, 10) }]);
  assert.equal(s.alarm.scheduledTime, at(8, 10));
  globalThis.chrome.alarms.onAlarm.emit(alarm);
  await initBatchSchedule();
  assert.equal(s.requests.length, 1);
  await s.fire(at(8, 10, 1));
  assert.equal(s.requests.length, 2);
  assert.equal(s.created.length, 1);
  assert.equal(s.alarm.scheduledTime, at(9, 10));
});

test("后台重启恢复丢失的闹钟，浏览器重开不补跑错过的一轮", async (t) => {
  const s = await setup(t);
  await globalThis.chrome.alarms.clear();
  await initBatchSchedule();
  assert.equal(s.alarm.scheduledTime, at(7, 10));
  for (const key of Object.keys(s.session)) delete s.session[key];
  t.mock.timers.setTime(at(7, 12));
  await globalThis.chrome.runtime.onStartup.emit();
  assert.equal(s.alarm.scheduledTime, at(8, 10));
  assert.equal(s.requests.length, 0);
  await s.fire(at(8, 10));
  assert.equal(s.requests.length, 1);
});

test("后台定时采集没有普通窗口时跳过并留记录，次日有普通窗口时照常运行", async (t) => {
  const s = await setup(t);
  const windows = [];
  const create = t.mock.fn();
  globalThis.chrome.windows = { getAll: async () => windows, create };
  s.local[LOG_KEY] = [{ status: "saved", title: "已入库" }];
  await s.fire(at(7, 10));
  assert.equal(s.alarm.scheduledTime, at(8, 10));
  assert.equal(s.local[LOG_KEY][0].status, "skipped");
  assert.match(s.local[LOG_KEY][0].reason, /普通浏览器窗口/);
  assert.equal(s.local[LOG_KEY][1].title, "已入库");
  windows.push({ id: 2, incognito: true, focused: true });
  await s.fire(at(8, 10));
  assert.equal(create.mock.callCount(), 0);
  assert.deepEqual(s.created, []);
  assert.deepEqual(s.requests, []);
  assert.equal(s.session[TRIGGER_KEY], undefined);
  windows.push({ id: 3 });
  await s.fire(at(9, 10));
  assert.deepEqual(s.created, [{ url, active: false, windowId: 3 }]);
  assert.equal(s.requests.length, 1);
});

test("用户明确关闭后台采集时仍可按时打开控制窗口", async (t) => {
  const s = await setup(t);
  s.config.quiet = false;
  const create = t.mock.fn(async () => ({ tabs: [{ id: 99 }] }));
  globalThis.chrome.windows = { getAll: async () => [], create };
  await s.fire(at(7, 10));
  assert.equal(create.mock.callCount(), 1);
  assert.equal(s.requests[0].tabId, 99);
});

test("当天已采够也按时另启一轮，没有启用平台时不开页，忽略冻结和隐身标签页", async (t) => {
  const s = await setup(t);
  s.local[DAY_KEY] = { date: today(), counts: { xhs: 2 } };
  await s.fire(at(7, 10));
  assert.equal(s.requests.length, 1);
  assert.equal(s.created.length, 1);
  s.tabs.length = 0;
  s.config.platforms.xhs.enabled = false;
  await s.fire(at(8, 10));
  assert.equal(s.created.length, 1);
  assert.equal(s.requests.length, 1);
  s.config.platforms.xhs.enabled = true;
  s.tabs.push({ id: 1, url, incognito: true }, { id: 2, url, frozen: true }, { id: 3, url, discarded: true },
    { id: 4, url: url + "?from=popup" });
  await s.fire(at(9, 10));
  assert.equal(s.requests[1].tabId, 4);
  assert.equal(s.created.length, 1);
});
