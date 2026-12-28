import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { mountHomeDashboard } from "../app/home-dashboard.js";
import { CONFIG_KEY, DAY_KEY, LIVE_KEY, normalizeConfig, runTargets, today } from "../shared/batch-config.js";

test("首页按后台运行状态显示采集中，后台结束后即使没有新进度也能恢复上次采集", async t => {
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
  const globals = {
    window, document: window.document, localStorage: window.localStorage, chrome: { storage: { local, onChanged } }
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

  const refresh = async (key = DAY_KEY) => { onChanged.emit({ [key]: {} }, "local"); await tick(); };
  data[DAY_KEY].lastRun.batchId = "current";
  data[DAY_KEY].lastRun.counts = {};
  data[LIVE_KEY] = { running: true, batchId: "current" };
  await refresh(LIVE_KEY);
  assert.equal(detail.textContent, "采集中 0 / 30 条");
  data[DAY_KEY].lastRun.counts.xhs = 2;
  await refresh(DAY_KEY);
  assert.equal(detail.textContent, "采集中 2 / 30 条");
  data[LIVE_KEY] = { running: false, batchId: "current" };
  await refresh(LIVE_KEY);
  assert.equal(detail.textContent, "上次采集 2 / 30 条");

  const delayed = Promise.withResolvers();
  const get = local.get;
  local.get = (key) => key === LIVE_KEY ? delayed.promise : get(key);
  await refresh(LIVE_KEY);
  local.get = (key) => key === LIVE_KEY ? Promise.reject(new Error("不可查询")) : get(key);
  await refresh(LIVE_KEY);
  delayed.resolve({ [LIVE_KEY]: { running: true } });
  await tick();
  assert.equal(detail.textContent, "上次采集 2 / 30 条");
  local.get = get;
  data[CONFIG_KEY] = { platforms: { xhs: { perRun: 5 } } };
  await refresh(CONFIG_KEY);
  assert.equal(detail.textContent, "每次采集 25 条");
});
