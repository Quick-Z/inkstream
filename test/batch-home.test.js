import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { mountHomeDashboard } from "../app/home-dashboard.js";
import { BATCH_LOCK, CONFIG_KEY, DAY_KEY, normalizeConfig, runTargets, today } from "../shared/batch-config.js";

test("首页只有采集控制页持锁才显示采集中，释放锁即使没有新进度也能恢复上次采集", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date(2026, 11, 23, 12).getTime() });
  const { window } = new JSDOM('<div id="entries"></div><div id="home-tasks"></div>', {
    url: "http://localhost/app/index.html", pretendToBeVisual: true
  });
  const data = {
    [DAY_KEY]: { date: today(), counts: { xhs: 25 }, lastRun: {
      counts: { xhs: 10, x: 8 }, targets: runTargets(normalizeConfig().platforms)
    } }
  };
  const onChanged = { addListener(fn) { this.emit = fn; } };
  const local = { get: async key => ({ [key]: structuredClone(data[key]) }) };
  const locks = { query: async () => ({ held: [{ name: "other" }], pending: [{ name: BATCH_LOCK }] }) };
  const globals = {
    window, document: window.document, localStorage: window.localStorage, navigator: { locks }, chrome: { storage: { local, onChanged } }
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
  }
  t.after(() => window.close());
  mountHomeDashboard();
  await tick();
  const detail = document.querySelector('[data-entry="batch"] .task-detail');
  assert.equal(detail.textContent, "上次采集 18 / 30 条");
  assert.equal(detail.querySelector("i").style.width, "60%");

  const refresh = async () => { onChanged.emit({ [DAY_KEY]: {} }, "local"); await tick(); };
  data[DAY_KEY].lastRun.batchId = "current";
  data[DAY_KEY].lastRun.counts = {};
  locks.query = async () => ({ held: [{ name: BATCH_LOCK }] });
  await refresh();
  assert.equal(detail.textContent, "采集中 0 / 30 条");
  data[DAY_KEY].lastRun.counts.xhs = 2;
  await refresh();
  assert.equal(detail.textContent, "采集中 2 / 30 条");
  locks.query = async () => ({ held: [] });
  t.mock.timers.tick(2500);
  await tick();
  assert.equal(detail.textContent, "上次采集 2 / 30 条");

  const delayed = Promise.withResolvers();
  locks.query = () => delayed.promise;
  await refresh();
  locks.query = async () => { throw new Error("不可查询"); };
  await refresh();
  delayed.resolve({ held: [{ name: BATCH_LOCK }] });
  await tick();
  assert.equal(detail.textContent, "上次采集 2 / 30 条");
  delete locks.query;
  data[CONFIG_KEY] = { platforms: { xhs: { perRun: 5 } } };
  await refresh();
  assert.equal(detail.textContent, "每次采集 25 条");
});
