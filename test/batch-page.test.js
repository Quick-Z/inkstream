import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { FEEDS } from "../shared/feed-scan.js";
import { mountFields } from "../app/form-fields.js";
import { CONFIG_KEY, DAY_KEY, LIVE_KEY, LOG_KEY, normalizeConfig, runTargets, startRun, today } from "../app/batch-run.js";
import { AUTO_PUBLISH_KEY } from "../shared/auto-publish.js";
import { AI_CONFIG_KEY } from "../app/ai-config.js";

const html = readFileSync(new URL("../app/batch.html", import.meta.url), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function mockLocks(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const locks = { request: (_name, _options, callback) => callback({}) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  });
}

// 只提供素材库读取。记录读过的键，防止渲染列表时把原图、视频也全部读出来。
function mockLibrary(t, docs) {
  const original = globalThis.indexedDB;
  t.after(() => { globalThis.indexedDB = original; });
  const reads = [];
  const request = (result) => {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  };
  const store = { get(key) {
    reads.push(key);
    return request(docs[key]);
  } };
  globalThis.indexedDB = {
    open: () => request({ transaction: () => ({ objectStore: () => store }) })
  };
  return reads;
}

async function loadPage(t, data, { session = {}, sendMessage } = {}) {
  const { window } = new JSDOM(html, { url: "http://localhost/app/batch.html" });
  const onChanged = { addListener(fn) { this.emit = fn; } };
  const chrome = { storage: {
    session: {
      get: async (key) => ({ [key]: structuredClone(session[key]) }),
      set: async (value) => Object.assign(session, structuredClone(value)),
      remove: async (key) => { delete session[key]; }
    },
    local: {
      get: async (key) => ({ [key]: structuredClone(data[key]) }),
      async set(value) {
        const changed = {};
        for (const [k, v] of Object.entries(value || {})) {
          changed[k] = { oldValue: structuredClone(data[k]), newValue: structuredClone(v) };
          data[k] = structuredClone(v);
        }
        if (Object.keys(changed).length) onChanged.emit?.(changed, "local");
      },
      async remove(key) {
        const keys = [key].flat();
        const changed = {};
        for (const k of keys) {
          if (k in data) changed[k] = { oldValue: data[k] };
          delete data[k];
        }
        if (Object.keys(changed).length) onChanged.emit?.(changed, "local");
      }
    },
    onChanged
  } };
  chrome.tabs = { getCurrent: async () => ({ id: 42 }) };
  // 测试里用真实的 startRun 模拟后台隐藏页面：页面只通过存储观察运行状态。
  let task = null;
  let worker = sendMessage;
  const handleMessage = async (msg) => {
    if (msg.type === "inkstream:batch-start") {
      if (task) return { ok: false, running: true, error: "已有批量采集任务在运行" };
      const started = startRun({
        config: msg.config,
        scheduledRun: msg.scheduled === true,
        onEnd: () => { if (task === started) task = null; }
      });
      task = started;
      await started.ready;
      return { ok: true, batchId: started.batchId };
    }
    if (msg.type === "inkstream:batch-stop") {
      const current = task;
      if (current) current.stop();
      return { ok: true, stopped: !!current };
    }
    return worker ? worker(msg) : { ok: true };
  };
  chrome.runtime = { sendMessage: handleMessage };
  const globals = { window, document: window.document, localStorage: window.localStorage, Node: window.Node, chrome };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  t.after(async () => {
    if (task) task.close();
    await new Promise((resolve) => setImmediate(resolve));
    window.close();
    Object.assign(globalThis, previous);
  });
  // 每个页面单独跑一次入口模块，让事件绑定在对应的 DOM 上。
  await import(`../app/batch.js?test=${encodeURIComponent(t.name)}`);
  await tick();
  const find = (selector) => window.document.querySelector(selector);
  find.setWorker = (fn) => {
    worker = fn;
    globalThis.chrome.runtime = { sendMessage: handleMessage };
  };
  find.chrome = chrome;
  return find;
}

test("定时采集默认关闭，按分钟设置后自动保存，关闭再开启保留所选时间", async (t) => {
  const data = { [CONFIG_KEY]: { quiet: false, platforms: { xhs: { daily: 5 } } } };
  const find = await loadPage(t, data);
  const toggle = find(".batch-overview #batch-schedule");
  const time = find(".batch-overview #batch-time");
  mountFields(document);
  const clock = find(".batch-time .sel-trigger");
  assert.equal(clock.disabled, true);
  assert.equal(toggle.checked, false);
  assert.equal(time.disabled, true);
  assert.equal(time.value, "10:00");
  toggle.click();
  await tick();
  assert.equal(time.disabled, false);
  assert.equal(find("#batch-schedule-note").hidden, false);
  assert.deepEqual(data[CONFIG_KEY].schedule, { enabled: true, time: "10:00" });
  assert.equal(clock.disabled, false);
  clock.click();
  find('.picker-time [aria-label="小时"]').value = "00";
  find('.picker-time [aria-label="分钟"]').value = "05";
  find("[data-apply]").click();
  await tick();
  assert.equal(clock.textContent, "00:05");
  assert.equal(data[CONFIG_KEY].schedule.time, "00:05");
  assert.match(find("#batch-log-empty span").textContent, /每天 00:05 自动采集/);
  time.value = "";
  time.dispatchEvent(new document.defaultView.Event("change"));
  assert.equal(time.value, "00:05");
  toggle.click();
  await tick();
  assert.deepEqual(data[CONFIG_KEY].schedule, { enabled: false, time: "00:05" });
  toggle.click();
  await tick();
  assert.deepEqual(data[CONFIG_KEY].schedule, { enabled: true, time: "00:05" });
  assert.equal(data[CONFIG_KEY].quiet, false);
  assert.equal(data[CONFIG_KEY].platforms.xhs.perRun, 5);
});

test("旧版当天已经采满也能直接开始，跨天刷新累计统计", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 5, 1, 20).getTime() });
  const find = await loadPage(t, {
    [CONFIG_KEY]: { schedule: { enabled: true, time: "10:00" } },
    [DAY_KEY]: { date: today(), counts: { xhs: 10, x: 10, instagram: 10 } }
  });
  assert.equal(find("#batch-start-label").textContent, "开始采集");
  assert.equal(find("#batch-start").disabled, false);
  assert.equal(find("#batch-summary").textContent, "0 / 30 条");
  assert.match(find("#batch-stats").textContent, /今日累计 30 条/);
  t.mock.timers.setTime(new Date(2026, 5, 2, 8).getTime());
  document.defaultView.dispatchEvent(new document.defaultView.Event("focus"));
  await tick();
  assert.equal(find("#batch-stats").hidden, true);
  assert.equal(find("#batch-summary").textContent, "0 / 30 条");
  assert.equal(find("#batch-start").disabled, false);
  assert.equal(find("#batch-start-label").textContent, "开始采集");
});

test("页面打开时从后台状态接回正在运行的采集，显示定时任务和当前进度", async (t) => {
  mockLocks(t);
  const config = normalizeConfig({ platforms: {
    xhs: { perRun: 1, keywords: ["出游"], skipCollected: false }, x: { enabled: false }, instagram: { enabled: false }
  } });
  const live = {
    batchId: "bg-run", running: true, phase: "collect", platform: "xhs", status: "小红书：正在采第 1 / 1 条…",
    issues: [{ id: "x", reason: "测试提示", kind: "" }], scheduled: true, config, startedAt: Date.now(), updatedAt: Date.now()
  };
  const data = {
    [CONFIG_KEY]: config,
    [LIVE_KEY]: live,
    [DAY_KEY]: { date: today(), counts: {}, lastRun: { batchId: "bg-run", targets: runTargets(config.platforms), counts: { xhs: 0 } } }
  };
  const find = await loadPage(t, data);
  assert.equal(find("#batch-state").textContent, "运行中");
  assert.equal(find("#batch-start-label").textContent, "停止采集");
  assert.match(find("#batch-live").textContent, /定时采集.*正在采第 1 \/ 1 条/);
  assert.equal(find("#batch-activity").hidden, false);
  assert.equal(find(".is-collecting").dataset.id, "xhs");
  assert.match(find("#batch-issues").textContent, /X 已跳过.*测试提示/);
});

test("旧配置每次 2 条，同一天连续两轮各采 2 条，进度重新开始，保留结果和今日累计", async t => {
  mockLocks(t);
  const data = { [CONFIG_KEY]: { platforms: {
    xhs: { daily: 2, skipCollected: false }, x: { daily: 0 }, instagram: { daily: 0 }
  } } };
  const starts = [], collected = [];
  const find = await loadPage(t, data, { async sendMessage(msg) {
    if (msg.type === "inkstream:batch-open") starts.push(msg.runId);
    if (msg.type === "inkstream:batch-scan") return { ok: true, cards: [1, 2, 3].map(n => ({
      key: `${starts.length}-${n}`, url: `https://www.xiaohongshu.com/explore/${starts.length}-${n}`
    })) };
    if (msg.type === "inkstream:batch-collect") {
      collected.push(msg.url.split("/").at(-1));
      return { ok: true, recordId: collected.at(-1) };
    }
    return { ok: true };
  } });
  const input = find('[aria-label="小红书每次采几条"]');
  assert.equal(input?.value, "2");
  assert.match(input.parentElement.textContent, /^每次/);
  const { local, onChanged } = globalThis.chrome.storage;
  const write = local.set;
  local.set = async patch => {
    await write(patch);
    onChanged.emit(patch, "local");
  };
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  for (let round = 1; round <= 2; round++) {
    find("#batch-start").click();
    await tick();
    assert.equal(find("#batch-summary").textContent, "1 / 2 条");
    assert.equal(find("#batch-progress").getAttribute("aria-valuenow"), "1");
    assert.equal(find('[data-id="xhs"] .batch-amount').textContent, "1 / 2");
    assert.equal(data[DAY_KEY].lastRun.batchId, starts.at(-1));
    assert.equal(find('[data-round="current"] span').textContent, "1");
    assert.equal(find('[data-round="last"]').hidden, round === 1);
    const ids = () => [...find("#batch-log").querySelectorAll(".batch-material")].map(link => link.dataset.id);
    if (round === 2) {
      find('[data-round="last"]').click();
      await tick();
      assert.deepEqual(ids(), ["1-2", "1-1"]);
    }
    find('[data-round="current"]').focus();
    find('[data-round="current"] span').click();
    await tick();
    assert.deepEqual(ids(), [`${round}-1`]);
    t.mock.timers.tick(12500);
    await tick();
    assert.equal(find("#batch-summary").textContent, "2 / 2 条");
    assert.equal(find("#batch-start-label").textContent, "再采一次");
    assert.equal(find("#batch-start").disabled, false);
    assert.equal(input.value, "2");
    assert.equal(data[DAY_KEY].counts.xhs, round * 2);
    assert.equal(data[LOG_KEY].length, round * 2);
    assert.equal(find('[data-round="current"]').hidden, true);
    assert.equal(find('[data-round="last"]').getAttribute("aria-pressed"), "true");
    assert.equal(document.activeElement, find('[data-round="last"]'));
    assert.equal(find('[data-round="all"] span').textContent, String(round * 2));
    assert.deepEqual(ids(), [`${round}-2`, `${round}-1`]);
    find('[data-round="all"]').click();
    await tick();
    assert.equal(ids().length, round * 2);
    assert.match(find("#batch-stats").textContent, new RegExp(`今日累计 ${round * 2} 条`));
  }
  assert.equal(new Set(starts).size, 2);
  assert.deepEqual(data[LOG_KEY].map(row => row.batchId), [starts[1], starts[1], starts[0], starts[0]]);
  assert.deepEqual(collected, ["1-1", "1-2", "2-1", "2-2"]);
});

test("前一轮只采到 1 条，重新开始仍采 2 条，跨午夜只重置今日累计", async t => {
  mockLocks(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date(2026, 5, 1, 23, 59, 59).getTime() });
  const config = normalizeConfig({ platforms: {
    xhs: { perRun: 2, skipCollected: false }, x: { enabled: false }, instagram: { enabled: false }
  } });
  const data = { [CONFIG_KEY]: config, [DAY_KEY]: {
    date: today(), counts: { xhs: 1 }, lastRun: { targets: runTargets(config.platforms), counts: { xhs: 1 } }
  } };
  const urls = [];
  const find = await loadPage(t, data, { async sendMessage(msg) {
    if (msg.type === "inkstream:batch-scan") return { ok: true, cards: ["a", "b", "c"].map(key => ({
      key, url: `https://www.xiaohongshu.com/explore/${key}`
    })) };
    if (msg.type === "inkstream:batch-collect") urls.push(msg.url);
    return { ok: true, recordId: msg.url };
  } });
  assert.equal(find("#batch-summary").textContent, "1 / 2 条");
  find("#batch-start").click();
  await tick();
  assert.equal(data[DAY_KEY].counts.xhs, 2);
  t.mock.timers.tick(12500);
  await tick();
  assert.equal(urls.length, 2);
  assert.equal(data[DAY_KEY].date, "2026-06-02");
  assert.equal(data[DAY_KEY].counts.xhs, 1);
  assert.equal(data[DAY_KEY].lastRun.counts.xhs, 2);
  assert.equal(find("#batch-summary").textContent, "2 / 2 条");
  assert.equal(find("#batch-start-label").textContent, "再采一次");
});

test("关闭批量页不会停止后台采集，页面重新打开后显示停止按钮", async (t) => {
  mockLocks(t);
  const config = { platforms: {
    xhs: { skipCollected: false }, x: { daily: 0 }, instagram: { daily: 0 }
  } };
  const calls = [];
  const find = await loadPage(t, { [CONFIG_KEY]: config }, { async sendMessage(msg) {
    calls.push(msg.type);
    if (msg.type === "inkstream:batch-open") return new Promise(() => {});
    if (msg.type === "inkstream:batch-scan") return { ok: true, cards: [] };
    return { ok: true };
  } });
  find("#batch-start").click();
  await tick();
  assert.equal(calls.filter((type) => type === "inkstream:batch-open").length, 1);
  assert.equal(find("#batch-start-label").textContent, "停止采集");
  // 页面离开不会触发任何结束 / 关闭后台任务的指令。
  globalThis.window.dispatchEvent(new globalThis.window.Event("pagehide"));
  await tick();
  assert.ok(!calls.some((type) => ["inkstream:batch-close", "inkstream:batch-stop"].includes(type)));
  assert.equal(globalThis.chrome.storage.local.get === undefined, false);
  const live = (await globalThis.chrome.storage.local.get(LIVE_KEY))[LIVE_KEY];
  assert.equal(live.running, true);
});

test("八个平台的图标和名称在新标签页打开首页，关闭采集和关键词模式也可用", async (t) => {
  const data = { [CONFIG_KEY]: { platforms: { xhs: { enabled: false }, instagram: { keywords: ["旅行"] } } } };
  const find = await loadPage(t, data);
  const rows = find("#batch-rows");
  assert.equal(rows.querySelectorAll("a[href]").length, 8);
  for (const row of rows.children) {
    const feed = FEEDS[row.dataset.id];
    const link = row.querySelector(".inline-plat-icon").closest("a");
    assert.equal(row.querySelector(".inline-plat-title").closest("a"), link);
    assert.equal(link.href, feed.homeUrl());
    assert.equal(link.target, "_blank");
    assert.ok(link.relList.contains("noopener") && link.relList.contains("noreferrer"));
    assert.ok(link.getAttribute("aria-label").includes(feed.label));
    assert.equal(link.querySelector("input, button, label"), null);
  }
  assert.ok(find('[data-id="xhs"]').classList.contains("is-paused"));
  assert.equal(find('[data-id="instagram"] .batch-platform-link').href, "https://www.instagram.com/");
});

test("首页 AI 筛选按平台保存多个词，切到搜索时隐藏，清除 AI 配置后仍可清空关键词", async (t) => {
  const data = {};
  const find = await loadPage(t, data);
  const { window } = globalThis;
  const open = (id) => find(`[data-id="${id}"] .batch-gear`).click();
  const close = () => find('.modal-actions button[data-id="done"]').click();
  const change = (selector, value) => {
    const input = find(selector);
    input.value = value;
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  const configChanged = () => window.dispatchEvent(new window.StorageEvent("storage", { key: AI_CONFIG_KEY }));
  open("instagram");
  assert.ok(find("#f-ai-keywords").disabled);
  assert.ok(find("#f-block").disabled);
  assert.ok(find("#f-legacy-block").hidden);
  assert.equal(find("#f-ai-setup").hidden, false);
  window.localStorage.setItem(AI_CONFIG_KEY, JSON.stringify({ apiKey: "test-key" }));
  configChanged();
  assert.equal(find("#f-ai-keywords").disabled, false);
  assert.ok(find("#f-ai-setup").hidden);
  change("#f-ai-keywords", "二次元、 梁朝伟，二次元\n Wong Kar-wai");
  change("#f-block", "衣着暴露、血腥画面，衣着暴露");
  const rule = () => data[CONFIG_KEY].platforms.instagram;
  assert.deepEqual(rule().aiExclude, ["衣着暴露", "血腥画面"]);
  assert.deepEqual(rule().blockWords, []);
  assert.deepEqual(data[CONFIG_KEY].platforms.xhs.aiExclude, []);
  assert.deepEqual(rule().aiKeywords, ["二次元", "梁朝伟", "Wong Kar-wai"]);
  assert.deepEqual(rule().keywords, []);
  assert.deepEqual(data[CONFIG_KEY].platforms.xhs.aiKeywords, []);
  find('button[name="source"][value="search"]').click();
  assert.ok(find("#f-ai-filter").hidden);
  change("#f-keywords", "旅行");
  close();
  await tick();
  open("instagram");
  assert.ok(find("#f-ai-filter").hidden);
  assert.equal(find("#f-keywords").value, "旅行");
  assert.equal(find("#f-block").value, "衣着暴露、血腥画面");
  assert.equal(find("#f-block").closest("[hidden]"), null);
  find('button[name="source"][value="home"]').click();
  assert.equal(find("#f-ai-filter").hidden, false);
  assert.equal(find("#f-ai-keywords").value, "二次元、梁朝伟、Wong Kar-wai");
  window.localStorage.removeItem(AI_CONFIG_KEY);
  configChanged();
  assert.equal(find("#f-block").disabled, false);
  change("#f-block", "");
  assert.deepEqual(rule().aiExclude, []);
  assert.ok(find("#f-block").disabled);
  assert.equal(find("#f-ai-keywords").disabled, false);
  change("#f-ai-keywords", "");
  assert.deepEqual(rule().aiKeywords, []);
  assert.ok(find("#f-ai-keywords").disabled);
  close();
});

test("同步到平台可选整轮或逐条，图文和长文分别确认直接发布，取消勾选后恢复草稿", async (t) => {
  const data = { [AUTO_PUBLISH_KEY]: { xhs: true, watcha: true } };
  const find = await loadPage(t, data);
  const rule = () => data[CONFIG_KEY].platforms.instagram;
  find('[data-id="instagram"] .batch-gear').click();
  find('button[value="push"]').click();
  await tick();
  assert.equal(rule().syncWhen, "end");
  assert.match(find("#sync-when-note").textContent, /所有平台.*异常中断.*同步.*手动停止/);
  find('button[name="syncWhen"][value="each"]').click();
  await tick();
  assert.equal(rule().syncWhen, "each");
  const photo = find('#f-push-photo input[value="watcha"]');
  photo.click();
  find('#f-push-article input[value="watcha"]').click();
  find('#f-push-photo input[value="x"]').click();
  await tick();
  const mode = find('[aria-label="观猹图文同步方式"]');
  assert.equal(find("#f-push select"), null);
  assert.equal(mode.getAttribute("aria-haspopup"), "menu");
  assert.equal(find("#sync-photo-count").textContent, "已选 2 / 8");
  assert.equal(find("#sync-article-count").textContent, "已选 1 / 12");
  assert.equal(find("#f-push-article").querySelectorAll(".batch-target .plat-ico").length, 12);
  const menu = find("#f-sync-menu");
  const draft = menu.querySelector('button[value="draft"]');
  const publish = menu.querySelector('button[value="publish"]');
  assert.equal(mode.value, "draft");
  assert.equal(mode.hidden, false);
  const x = find('[aria-label="X图文同步方式"]');
  x.click();
  assert.equal(menu.hidden, false);
  assert.equal(publish.disabled, true);
  assert.equal(draft.getAttribute("aria-checked"), "true");
  photo.dispatchEvent(new document.defaultView.Event("pointerdown", { bubbles: true }));
  assert.equal(menu.hidden, true);
  assert.equal(x.getAttribute("aria-expanded"), "false");
  const choosePublish = () => {
    mode.click();
    assert.equal(mode.getAttribute("aria-expanded"), "true");
    assert.equal(publish.disabled, false);
    publish.click();
    assert.equal(menu.hidden, true);
    assert.equal(mode.value, "draft");
    assert.match(find(".confirm-dialog").textContent, /Instagram.*图文.*定时/);
  };
  choosePublish();
  find('.confirm-dialog [data-id="cancel"]').click();
  await tick();
  assert.equal(mode.value, "draft");
  assert.deepEqual(rule().publishPhoto, []);
  choosePublish();
  find('.confirm-dialog [data-id="ok"]').click();
  await tick();
  assert.equal(mode.value, "publish");
  assert.equal(mode.textContent, "直接发布");
  assert.equal(find('[aria-label="观猹长文同步方式"]').textContent, "存草稿");
  assert.deepEqual(rule().publishPhoto, ["watcha"]);
  assert.deepEqual(rule().publishArticle, []);
  assert.equal(find('[data-id="instagram"] .tag').textContent, "直接发布");
  assert.equal(find("#f-publish-warning").hidden, false);
  mode.click();
  assert.equal(publish.getAttribute("aria-checked"), "true");
  publish.click();
  assert.equal(find(".confirm-dialog"), null);
  mode.click();
  draft.click();
  await tick();
  assert.equal(mode.value, "draft");
  assert.deepEqual(rule().publishPhoto, []);
  assert.equal(photo.checked, true);
  choosePublish();
  find('.confirm-dialog [data-id="ok"]').click();
  await tick();
  globalThis.chrome.storage.onChanged.emit({ [AUTO_PUBLISH_KEY]: { newValue: {} } }, "local");
  await tick();
  assert.equal(mode.textContent, "发布已暂停");
  mode.click();
  assert.equal(publish.disabled, true);
  assert.equal(find("#f-publish-warning").hidden, true);
  assert.equal(find('[data-id="instagram"] .tag').textContent, "逐条同步");
  photo.click();
  await tick();
  assert.deepEqual(rule().publishPhoto, []);
  assert.equal(mode.hidden, true);
  assert.equal(mode.value, "draft");
  assert.equal(menu.hidden, true);
});

test("原有计划升级后五个新增平台默认关闭，图标、开关和来源说明齐全", async (t) => {
  const data = { [CONFIG_KEY]: { platforms: { xhs: { enabled: false }, x: { daily: 0 }, instagram: { daily: 5 } } } };
  const find = await loadPage(t, data);
  assert.equal(find("#batch-rows").children.length, 8);
  assert.ok(find(".topbar .top-actions #batch-start"));
  assert.equal(find(".batch-controls #batch-start"), null);
  assert.ok(find(".task-controls #batch-rows"));
  assert.ok(find(".task-results #batch-log"));
  assert.equal(find("#batch-enabled").textContent, "已开启 1 / 8");
  assert.equal(find("#batch-summary").textContent, "0 / 5 条");
  assert.match(find("#batch-meta").textContent, /1 个平台.*0 \/ 5 条/);
  for (const id of ["facebook", "pinterest", "threads", "douyin", "kuaishou"]) {
    const row = find(`[data-id="${id}"]`);
    assert.ok(row.querySelector(".inline-plat-icon :is(img, svg)"), id);
    const toggle = row.querySelector('[role="switch"]');
    assert.equal(toggle.checked, false);
    toggle.click();
    await tick();
    assert.equal(data[CONFIG_KEY].platforms[id].enabled, true);
    assert.equal(row.querySelector("input[type=number]").disabled, false);
    row.querySelector(".batch-gear").click();
    assert.ok(find("#source-note").textContent);
    find('.modal-actions button[data-id="done"]').click();
    await tick();
  }
  assert.equal(find("#batch-summary").textContent, "0 / 55 条");
  assert.equal(find("#batch-enabled").textContent, "已开启 6 / 8");
  assert.equal(find("#batch-warn").hidden, true, "高额度提示按单个平台判断");
});

test("旧版 Instagram 补采设置不再显示，未采满不列为单帖失败", async (t) => {
  const data = { [CONFIG_KEY]: { quiet: true, instagramAssist: true }, [LOG_KEY]: [
    { status: "partial", platform: "instagram", title: "首页推荐", reason: "今天还差 2 条", at: Date.now() },
    { status: "failed", platform: "instagram", title: "单帖失败", at: Date.now() }
  ] };
  const find = await loadPage(t, data);
  assert.equal(find(".batch-log .is-partial").textContent, "未采满");
  find('[data-filter="failed"]').click();
  await tick();
  assert.equal(find("#batch-log").childElementCount, 1);
  assert.match(find("#batch-log").textContent, /单帖失败/);
  assert.match(find("#batch-mode-note").textContent, /不另开窗口.*不切换/);
  find('[data-id="instagram"] .batch-gear').click();
  assert.equal(find("#f-ig-assist"), null);
  assert.match(find("#source-note").textContent, /原标签页.*保留进度/);
  find('button[value="search"]').click();
  assert.equal(find("#f-keywords").hidden, false);
  find('button[value="home"]').click();
  await tick();
  assert.equal(data[CONFIG_KEY].quiet, true);
  assert.equal(Object.hasOwn(data[CONFIG_KEY], "instagramAssist"), false);
});

test("原有计划默认后台采集，可切回独立窗口，修改平台时保留选择", async (t) => {
  const data = { [CONFIG_KEY]: { platforms: { xhs: { daily: 4 } } } };
  const find = await loadPage(t, data);
  const toggle = find("#batch-quiet");
  assert.equal(toggle.checked, true);
  assert.match(find("#batch-mode-note").textContent, /折叠/);
  find("#batch-schedule").click();
  await tick();
  assert.match(find("#batch-schedule-note").textContent, /普通浏览器窗口.*跳过/);
  toggle.click();
  await tick();
  assert.equal(data[CONFIG_KEY].quiet, false);
  assert.equal(data[CONFIG_KEY].platforms.xhs.perRun, 4);
  assert.match(find("#batch-mode-note").textContent, /前台/);
  assert.doesNotMatch(find("#batch-schedule-note").textContent, /跳过/);
  find('[aria-label="X自动采集"]').click();
  await tick();
  assert.equal(data[CONFIG_KEY].quiet, false);
  assert.equal(toggle.checked, false);
});

test("批量页按平台显示最近一轮进度，暂停后不挤占额度，采集设置独立保存", async (t) => {
  const data = {
    [CONFIG_KEY]: { platforms: { xhs: { daily: 0 }, x: { daily: 0 }, instagram: { daily: 5 } } },
    [DAY_KEY]: { date: today(), counts: { xhs: 9, instagram: 2 } }
  };
  data[DAY_KEY].lastRun = { counts: { instagram: 2 }, targets: runTargets(normalizeConfig(data[CONFIG_KEY]).platforms) };
  const find = await loadPage(t, data);
  assert.equal(find("#batch-summary").textContent, "2 / 5 条");
  assert.equal(find("#batch-progress").getAttribute("aria-valuenow"), "2");
  const progress = find('[data-id="instagram"] .batch-platform-progress');
  assert.equal(progress.hidden, false);
  assert.equal(progress.querySelector(".batch-amount").textContent, "2 / 5");
  assert.equal(progress.querySelector(".ink-bar > span").style.width, "40%");
  assert.equal(progress.querySelector(".ink-bar").getAttribute("aria-valuemax"), "5");
  assert.equal(find('[data-id="xhs"] .batch-platform-progress').hidden, true);
  const input = find('[data-id="instagram"] .batch-limit input');
  input.value = "0";
  input.dispatchEvent(new document.defaultView.Event("change"));
  await tick();
  assert.equal(find("#batch-start").disabled, true);
  assert.equal(progress.hidden, true);
  assert.equal(find("#batch-log-clear").hidden, true);
  find('[data-id="instagram"] .batch-gear').click();
  find('button[value="search"]').click();
  const keywords = find("#f-keywords");
  assert.equal(keywords.hidden, false);
  keywords.value = "旅行\n咖啡";
  keywords.dispatchEvent(new document.defaultView.Event("change"));
  find('button[value="push"]').click();
  find('#f-push-photo input[value="xhs"]').click();
  find('.modal-actions button[data-id="done"]').click();
  await tick();
  const { instagram, xhs } = data[CONFIG_KEY].platforms;
  assert.deepEqual(instagram.keywords, ["旅行", "咖啡"]);
  assert.deepEqual(instagram.pushPhoto, ["xhs"]);
  assert.equal(instagram.perRun, 0);
  assert.equal(instagram.enabled, false);
  assert.equal(xhs.after, "save");
  assert.equal(find(".modal"), null);
});

test("关闭平台保留设置，进度和高额度提示只看已开启的平台，全部关闭无法开始", async (t) => {
  const data = {
    [CONFIG_KEY]: { platforms: {
      xhs: { daily: 0 },
      x: { daily: 8, enabled: false },
      instagram: { daily: 55, keywords: ["旅行"], media: "image" }
    } },
    [DAY_KEY]: { date: today(), counts: { x: 6, instagram: 3 } }
  };
  data[DAY_KEY].lastRun = { counts: { instagram: 3 }, targets: runTargets(normalizeConfig(data[CONFIG_KEY]).platforms) };
  const find = await loadPage(t, data);
  const ig = find('[data-id="instagram"] [role="switch"]');
  const limit = find('[data-id="instagram"] .batch-limit input');
  const xhs = find('[data-id="xhs"] [role="switch"]');
  assert.equal(xhs.checked, false);
  assert.equal(ig.checked, true);
  assert.equal(find("#batch-summary").textContent, "3 / 55 条");
  assert.equal(find("#batch-warn").hidden, false);
  ig.click();
  await tick();
  assert.equal(data[CONFIG_KEY].platforms.instagram.enabled, false);
  assert.equal(limit.disabled, true);
  assert.equal(limit.value, "55");
  assert.equal(find("#batch-summary").textContent, "0 / 0 条");
  assert.equal(find("#batch-warn").hidden, true);
  assert.equal(find("#batch-start").disabled, true);
  assert.match(find("#batch-live").textContent, /开启至少一个/);
  ig.click();
  await tick();
  const { instagram } = data[CONFIG_KEY].platforms;
  assert.equal(instagram.enabled, true);
  assert.equal(instagram.perRun, 55);
  assert.equal(instagram.media, "image");
  assert.deepEqual(instagram.keywords, ["旅行"]);
  assert.equal(limit.disabled, false);
  assert.equal(find("#batch-summary").textContent, "3 / 55 条");
  assert.equal(find("#batch-start").disabled, false);
  assert.doesNotMatch(find("#batch-live").textContent, /开启至少一个/);
  xhs.click();
  await tick();
  assert.equal(data[CONFIG_KEY].platforms.xhs.perRun, 10);
  assert.equal(find("#batch-summary").textContent, "0 / 65 条");
  assert.match(find("#batch-stats").textContent, /今日累计 9 条/);
});

test("批量页待确认、需补信息和待核实都进待处理，混合回执也能按失败查看", async t => {
  const rows = ["published", "waiting", "needsInfo", "uncertain", "sync-partial"].map(status => ({
    status, platform: "x", at: Date.now(), attention: status === "sync-partial"
  }));
  const find = await loadPage(t, { [LOG_KEY]: rows });
  for (const [group, expected] of [["success", ["已发布"]], ["attention", ["待确认", "需补信息", "结果待核实", "部分失败"]], ["failed", ["部分失败"]]]) {
    find(`[data-filter="${group}"]`).click();
    await tick();
    assert.deepEqual([...find("#batch-log").querySelectorAll(".tag")].map(node => node.textContent), expected);
  }
});

test("旧进度没有轮次编号，只标全部记录，不按条数、时间或待同步字段拼出上次采集", async t => {
  const data = {
    [DAY_KEY]: { date: today(), counts: { xhs: 4 }, lastRun: { counts: { xhs: 2 }, targets: runTargets(normalizeConfig().platforms) } },
    [LOG_KEY]: Array.from({ length: 4 }, (_, i) => ({
      status: "pushed", platform: "xhs", title: `旧稿${i}`, at: Date.now(), pending: "old", reason: "已存草稿到知乎"
    }))
  };
  const find = await loadPage(t, data);
  assert.equal(find("#batch-title").textContent, "上次采集");
  assert.equal(find("#batch-range").hidden, false);
  assert.equal(find("#batch-log-total").textContent, "全部记录 4 条");
  assert.equal(find("#batch-log-total").hidden, false);
  assert.equal(find("#batch-rounds").hidden, true);
  assert.equal(find('[data-destination="zhihu"]').textContent, "4");
  assert.equal(find("#batch-log").childElementCount, 4);
  assert.ok(data[LOG_KEY].every(item => !Object.hasOwn(item, "batchId")));
});

test("轮次、状态和草稿去向始终取交集，空结果可分别撤销条件，收新日志时保留选项", async t => {
  const data = {
    [DAY_KEY]: { date: "2024-01-01", lastRun: { batchId: "latest" } },
    [LOG_KEY]: [
      { title: "未启动的定时采集", status: "skipped" },
      { title: "最近一轮草稿", batchId: "latest", status: "pushed", destinations: [{ id: "zhihu", outcome: "draft" }] },
      { title: "最近一轮失败", batchId: "latest", status: "sync-partial", destinations: [
        { id: "wechat", outcome: "draft" }, { id: "zhihu", outcome: "error" }
      ], reason: "已存草稿到微信公众号；知乎失败（未登录）" },
      { title: "其他去向", batchId: "latest", status: "saved" },
      { title: "前一轮失败", batchId: "older", status: "sync-partial", destinations: [{ id: "zhihu", outcome: "draft" }] },
      { title: "旧草稿", pending: "latest", status: "pushed", reason: "已存草稿到知乎" }
    ].map(row => ({ ...row, platform: "xhs", at: Date.now() }))
  };
  const find = await loadPage(t, data);
  const titles = () => [...find("#batch-log").querySelectorAll(".batch-log-title")].map(el => el.textContent);
  const click = async selector => { find(selector).click(); await tick(); };
  const zhihu = '[data-destination="zhihu"]';
  const last = '[data-round="last"]';
  const failed = '[data-filter="failed"]';
  const pressed = selector => find(selector).getAttribute("aria-pressed") === "true";
  assert.equal(find("#batch-summary").textContent, "0 / 30 条");
  assert.equal(find('[data-round="all"] span').textContent, "6");
  assert.equal(find(`${last} span`).textContent, "3");
  await click(zhihu);
  assert.equal(titles().length, 3);
  await click('[data-filter="success"]');
  assert.deepEqual(titles(), ["最近一轮草稿", "旧草稿"]);
  assert.equal(find(zhihu).getAttribute("aria-label"), "知乎草稿，2 条");
  await click(last);
  assert.deepEqual(titles(), ["最近一轮草稿"]);
  await click(failed);
  assert.deepEqual(titles(), []);
  assert.ok(pressed(last) && pressed(failed) && pressed(zhihu));
  assert.equal(find(zhihu).textContent, "0");
  assert.equal(find('[data-destination="wechat"]').textContent, "1");
  assert.equal(find("#batch-log-empty").hidden, false);
  assert.equal(find("#batch-reset-filters").hidden, false);
  assert.equal(find("#batch-reset-filters").querySelectorAll("button:not([hidden])").length, 3);
  await click('[data-reset-filter="round"]');
  assert.deepEqual(titles(), ["前一轮失败"]);
  assert.ok(pressed(zhihu) && pressed(failed));
  await click(last);
  await click('[data-reset-filter="status"]');
  assert.deepEqual(titles(), ["最近一轮草稿"]);
  assert.ok(pressed(zhihu) && pressed(last));
  await click(failed);
  await click('[data-reset-filter="destination"]');
  assert.deepEqual(titles(), ["最近一轮失败"]);
  assert.ok(pressed(last) && pressed(failed));
  assert.equal(find('[data-outcome="error"] .batch-detail-text').textContent, "未登录");
  assert.doesNotMatch(find("#batch-log").textContent, /知乎|微信公众号/);
  await click('[data-destination="wechat"]');
  await click('[data-filter="skipped"]');
  assert.deepEqual(titles(), []);
  assert.equal(find("#batch-destinations").hidden, false);
  assert.equal(find('[data-destination="wechat"]').textContent, "0");
  data[LOG_KEY].unshift({ platform: "xhs", status: "skipped", title: "上次跳过", batchId: "latest", at: Date.now() });
  globalThis.chrome.storage.onChanged.emit({ [LOG_KEY]: {} }, "local");
  await tick();
  assert.deepEqual(titles(), []);
  await click('[data-destination="wechat"]');
  assert.deepEqual(titles(), ["上次跳过"]);
  assert.equal(find("#batch-reset-filters").hidden, true);
});

test("采集结果分开显示来源、入库和草稿去向，按平台筛选兼容旧回执及混合结果", async t => {
  const rows = [
    { status: "pushed", reason: "已存草稿到知乎" },
    { status: "sync-partial", attention: true, inLibrary: true, destinations: [
      { id: "zhihu", outcome: "draft" }, { id: "wechat", outcome: "draft" }, { id: "wechat", outcome: "draft" },
      { id: "instagram", outcome: "waiting" }, { id: "facebook", outcome: "error" }, { id: "x", outcome: "uncertain" }
    ], reason: "已存草稿到知乎、微信公众号；Facebook失败（未登录）" },
    { status: "saved", reason: "视频仅存入素材库" },
    { status: "published", destinations: [{ id: "juejin", outcome: "published" }] },
    { status: "push-failed", reason: "同步未启动" },
    { status: "failed", reason: "登录失败" }, { status: "skipped", reason: "广告" }
  ].map((row, index) => ({...row, platform: "xhs", title: `第${index}条`, at: Date.now(), recordId: index < 5 ? `item${index}` : undefined}));
  const find = await loadPage(t, { [LOG_KEY]: rows });
  const log = find("#batch-log");
  const button = id => find(`#batch-destinations [data-destination="${id}"]`);
  const titles = () => [...log.querySelectorAll(".batch-log-title")].map(el => el.textContent);
  assert.equal(button("library").querySelector("b").textContent, "5");
  assert.equal(button("zhihu").querySelector("b").textContent, "2");
  assert.equal(button("wechat").querySelector("b").textContent, "1");
  assert.equal(find("#batch-destinations").querySelectorAll("button").length, 3);
  assert.equal(button("zhihu").getAttribute("aria-label"), "知乎草稿，2 条");
  assert.equal(button("zhihu").textContent.trim(), "2");
  assert.equal(button("library").textContent.trim(), "5");
  assert.ok(find("#task-results .pane-head #batch-destinations"));
  assert.ok(log.children[0].querySelector(".batch-badge .plat-ico"));
  assert.equal(log.children[0].querySelector(".batch-badge").getAttribute("aria-label"), "来自小红书");
  assert.ok(log.children[0].querySelector(".batch-in-library .batch-folder"));
  assert.ok(log.children[0].querySelector('a.batch-in-library.batch-material[href="collect.html?id=item0"]'));
  assert.equal(log.children[0].querySelector('[data-outcome="draft"] .batch-place-icon').dataset.tip, "知乎 · 已存草稿");
  assert.equal(log.children[0].querySelector('.batch-log-main [data-outcome="draft"]').textContent.trim(), "已存草稿");
  assert.doesNotMatch(log.children[0].textContent, /已存草稿到|小红书|知乎|查看素材|素材库/);
  assert.equal(log.children[1].querySelectorAll('[data-outcome="draft"] .plat-ico').length, 2);
  const mixed = log.children[1].querySelector(".batch-places");
  assert.equal(log.children[1].querySelector("details"), null);
  assert.doesNotMatch(mixed.textContent, /知乎|微信公众号|Facebook|Instagram|X/);
  assert.equal(mixed.querySelector('[data-outcome="uncertain"]').textContent.trim(), "结果待核实");
  assert.equal(mixed.querySelector('[data-outcome="waiting"]').textContent.trim(), "待确认");
  assert.equal(mixed.querySelector('[data-outcome="error"] .batch-detail-text').textContent, "未登录");
  assert.equal(mixed.querySelectorAll(".batch-place-icon").length, 5);
  assert.equal(log.children[2].querySelector(".batch-places .tag").textContent, "已入库");
  assert.equal(log.children[3].querySelector('[data-outcome="published"]').textContent.trim(), "已发布");
  assert.equal(log.children[3].querySelector('[data-outcome="published"] .batch-place-icon').getAttribute("aria-label"), "稀土掘金 · 已发布");
  assert.ok(log.children[4].querySelector(".batch-in-library"));
  assert.equal(log.children[5].querySelector(".batch-in-library"), null);
  assert.equal(log.children[6].querySelector(".batch-in-library"), null);
  button("zhihu").focus();
  button("zhihu").querySelector("svg").dispatchEvent(new document.defaultView.MouseEvent("click", {bubbles:true}));
  await tick();
  assert.deepEqual(titles(), ["第0条", "第1条"]);
  assert.equal(button("zhihu").getAttribute("aria-pressed"), "true");
  assert.equal(document.activeElement, button("zhihu"));
  button("wechat").click();
  await tick();
  assert.deepEqual(titles(), ["第1条"]);
  button("wechat").click();
  await tick();
  assert.equal(titles().length, 7);
  button("library").click();
  await tick();
  assert.equal(titles().length, 5);
  button("library").click();
  await tick();
  assert.equal(titles().length, 7);
  find('[data-filter="failed"]').click();
  await tick();
  assert.deepEqual(titles(), ["第1条", "第4条", "第5条"]);
  assert.equal(button("library").getAttribute("aria-pressed"), "false");
  assert.equal(button("library").querySelector("b").textContent, "2");
  find('[data-filter="skipped"]').click();
  await tick();
  assert.equal(find("#batch-destinations").hidden, true);
});

test("草稿和不同平台的失败原因直接同行显示，回执里的平台顺序不影响匹配", async t => {
  const find = await loadPage(t, { [LOG_KEY]: [{
    at: Date.now(), platform: "xhs", status: "sync-partial", inLibrary: true,
    destinations: [
      { id: "wechat", outcome: "draft" }, { id: "zhihu", outcome: "draft" },
      { id: "juejin", outcome: "error" }, { id: "csdn", outcome: "error" }
    ],
    reason: "已存草稿到微信公众号、知乎；CSDN失败（请补充标签）；稀土掘金失败（请先登录）"
  }] });
  const line = find(".batch-places");
  assert.equal(line.querySelectorAll(".plat-ico").length, 4);
  assert.equal(line.querySelectorAll('[data-outcome="draft"]').length, 1);
  const failed = [...line.querySelectorAll('[data-outcome="error"]')];
  assert.deepEqual(failed.map(group => group.querySelector(".batch-detail-text").textContent), ["请先登录", "请补充标签"]);
  assert.doesNotMatch(line.textContent, /微信公众号|知乎|稀土掘金|CSDN/);
  assert.equal(find("#batch-log details"), null);
});

test("旧日志只写了「已推到」时保留说明，不能算作已存草稿", async t => {
  const find = await loadPage(t, { [LOG_KEY]: [
    { platform: "xhs", at: Date.now(), status: "pushed", reason: "已推到 知乎、微信公众号" }
  ] });
  assert.equal(find(".batch-detail-text").textContent, "已推到 知乎、微信公众号");
  assert.equal(find(".batch-places .tag").textContent, "已入库");
  assert.equal(find("#batch-destinations").querySelectorAll("button").length, 1);
  assert.equal(find("#batch-destinations button").dataset.destination, "library");
});

test("同一品牌的长文和图文可从图标角标、气泡和读屏名称区分", async t => {
  const find = await loadPage(t, { [LOG_KEY]: ["wechat", "wechat_photo"].map(id => ({
    at: Date.now(), platform: "xhs", status: "pushed", destinations: [{ id, outcome: "draft" }]
  })) });
  assert.equal(find('[data-destination="wechat"] .batch-place-kind'), null);
  assert.ok(find('[data-destination="wechat_photo"] .batch-place-kind svg'));
  assert.equal(find('[data-destination="wechat_photo"]').getAttribute("aria-label"), "公众号贴图草稿，1 条");
  assert.equal(find('#batch-log li:nth-child(2) .batch-place-icon').dataset.tip, "公众号贴图 · 已存草稿");
  assert.doesNotMatch(find("#task-results").textContent, /公众号|小红书/);
});

test("跳过的视频结果用列表封面显示缩略图", async (t) => {
  const find = await loadPage(t, { [LOG_KEY]: [{
    platform: "instagram", status: "skipped", title: "视频帖子",
    url: "https://www.instagram.com/reel/video1/", reason: "是视频",
    video: true, cover: "https://cdninstagram.com/video1.jpg", at: Date.now()
  }] });
  await tick();
  const img = find(".batch-thumb > img");
  assert.equal(img?.src, "https://cdninstagram.com/video1.jpg");
  assert.equal(img?.alt, "视频封面");
  assert.equal(img?.referrerPolicy, "no-referrer");
  assert.ok(find(".batch-thumb.has-cover.is-video"));
});

test("批量页筛选结果包含推送失败，清空前确认，不影响单次进度和当日累计", async (t) => {
  const data = {
    [DAY_KEY]: { date: today(), counts: { x: 3 }, lastRun: { counts: { x: 1 }, targets: runTargets(normalizeConfig().platforms) } },
    [LOG_KEY]: ["saved", "pushed", "skipped", "failed", "push-failed"].map((status) => ({ status, platform: "x", at: Date.now() }))
  };
  const find = await loadPage(t, data);
  find('[data-filter="failed"]').click();
  await tick();
  assert.equal(find("#batch-log").childElementCount, 2);
  find("#batch-log-clear").click();
  find('.modal-actions button[data-id="cancel"]').click();
  await tick();
  assert.equal(data[LOG_KEY].length, 5);
  find("#batch-log-clear").click();
  find('.modal-actions button[data-id="ok"]').click();
  await tick();
  assert.equal(data[LOG_KEY], undefined);
  assert.equal(find("#batch-log-empty").hidden, false);
  assert.equal(find("#batch-destinations").hidden, true);
  assert.equal(find("#batch-summary").textContent, "1 / 30 条");
  assert.match(find("#batch-stats").textContent, /今日累计 3 条/);
});

test("采集时进度条跟随当前平台，达到目标后切换，停止后不保留运行标记", async (t) => {
  mockLocks(t);
  const data = { [CONFIG_KEY]: { platforms: {
    xhs: { daily: 1, skipCollected: false }, x: { enabled: false }, instagram: { daily: 3, skipCollected: false }
  } } };
  const find = await loadPage(t, data);
  let finish;
  find.setWorker(async (msg) => {
    if (msg.type === "inkstream:batch-open" && msg.platform === "instagram") {
      return new Promise((resolve) => { finish = resolve; });
    }
    if (msg.type === "inkstream:batch-scan") return { ok: true, cards: [{ key: "a", url: "https://www.xiaohongshu.com/explore/a" }] };
    if (msg.type === "inkstream:batch-collect") {
      assert.equal(find(".is-collecting").dataset.id, "xhs");
      return { ok: true, recordId: "a", record: { title: "首帖" } };
    }
    return { ok: true };
  });
  const config = find('[aria-controls="task-controls"]');
  const results = find('[aria-controls="task-results"]');
  assert.equal(config.getAttribute("aria-pressed"), "true");
  find("#task-controls").scrollTop = 132;
  find("#batch-start").click();
  await tick();
  assert.equal(find("#batch-start-label").textContent, "停止采集");
  assert.equal(results.getAttribute("aria-pressed"), "true");
  assert.ok(find("#task-controls.view-inactive"));
  assert.ok(find("#task-results #batch-live"));
  assert.equal(find("#batch-result-count").textContent, "本次 1 / 4 条");
  assert.equal(find("#batch-state").textContent, "运行中");
  config.click();
  assert.ok(find("#task-results.view-inactive"));
  assert.equal(find("#task-controls").scrollTop, 132);
  assert.ok(find(".topbar #batch-start:enabled"));
  assert.ok(find("#batch-start").classList.contains("danger"));
  assert.equal(find(".is-collecting").dataset.id, "instagram");
  assert.equal(find(".is-collecting .batch-amount").textContent, "0 / 3");
  assert.ok(find(".is-collecting .ink-bar > .is-live"));
  assert.equal(find('[data-id="xhs"] .is-complete .ink-bar > span').style.width, "100%");
  assert.equal(find('[data-id="x"] .batch-platform-progress').hidden, true);
  assert.equal(data[LOG_KEY][0].recordId, "a");
  find("#batch-start").click();
  finish({ ok: true });
  await tick();
  assert.equal(find(".is-collecting"), null);
  assert.equal(find("#batch-start-label").textContent, "开始采集");
  assert.equal(find("#batch-state").textContent, "未采满");
  assert.ok(find("#batch-start").classList.contains("primary"));
  assert.equal(find('[data-id="instagram"] .batch-platform-progress').hidden, true);
  assert.equal(find('[data-id="xhs"] .batch-amount').textContent, "1 / 1");
});

test("来源页意外关闭后批量页显示同步中，用户能在创建同步标签组前取消", async t => {
  mockLocks(t);
  const data = { [CONFIG_KEY]: { quiet: true, platforms: {
    xhs: { daily: 1, skipCollected: false, after: "push", syncWhen: "end", pushArticle: ["zhihu"] },
    x: { daily: 1, skipCollected: false }, instagram: { enabled: false }
  } } };
  const ready = Promise.withResolvers();
  const actions = [];
  const find = await loadPage(t, data, { async sendMessage(msg) {
    actions.push(msg.type);
    if (msg.platform === "x") return { ok: false, closed: true, error: "采集页已关闭" };
    if (msg.type === "inkstream:batch-scan") return { ok: true, cards: [{ key: "a", url: "https://www.xiaohongshu.com/explore/a" }] };
    if (msg.type === "inkstream:batch-collect") return { ok: true, recordId: "a", record: { title: "海边散步" } };
    if (msg.type === "inkstream:batch-sync-group") return ready.promise;
    return { ok: true };
  } });
  find("#batch-start").click();
  await tick();
  assert.equal(find("#batch-state").textContent, "同步中");
  assert.equal(find("#batch-start-label").textContent, "停止同步");
  assert.equal(find("#batch-start").dataset.tip, undefined);
  assert.match(find("#batch-live").textContent, /采集中断.*正在同步 1 \/ 1.*海边散步/);
  assert.match(find("#batch-issues").textContent, /X 已跳过.*采集页已关闭/);
  find("#batch-start").click();
  await tick();
  ready.resolve({ ok: false, closed: true });
  await tick();
  assert.match(find("#batch-live").textContent, /已停止/);
  assert.equal(find("#batch-start-label").textContent, "开始采集");
  assert.equal(actions.filter(action => action === "inkstream:batch-sync-group").length, 1);
  assert.equal(data[DAY_KEY].counts.xhs, 1);
});

test("采集结果按素材编号或旧链接显示首图和视频封面，缺图或损坏时保留平台图标", async (t) => {
  const cover = "data:image/jpeg;base64,QUJD";
  const poster = "data:image/png;base64,REVG";
  const reads = mockLibrary(t, {
    "collect:a": { id: "a", cover },
    "collect:b": { id: "b", kind: "video", cover: poster },
    "collect:c": { id: "c", cover: "https://example.org/remote.jpg" },
    "collect-index": [{ id: "old", videoCount: 1, platform: "instagram", url: "https://www.instagram.com/reel/old/" }],
    "collect-videos:old": [{ poster }]
  });
  const data = { [LOG_KEY]: [
    { status: "saved", recordId: "a" },
    { status: "pushed", recordId: "b" },
    { status: "push-failed", url: "https://www.instagram.com/p/old/?ref=feed" },
    { status: "saved", recordId: "c" },
    { status: "skipped", recordId: "a" }
  ].map((it) => ({ ...it, platform: "instagram", at: Date.now() })) };
  const find = await loadPage(t, data);
  const thumbs = () => [...find("#batch-log").querySelectorAll(".batch-thumb")];
  assert.deepEqual(thumbs().map((node) => node.querySelector(":scope > img")?.src), [cover, poster, poster, undefined, undefined]);
  assert.deepEqual(thumbs().map((node) => node.classList.contains("is-video")), [false, true, true, false, false]);
  assert.ok(thumbs().every((node) => node.querySelector(".batch-badge")));
  assert.deepEqual([...find("#batch-log").querySelectorAll(".batch-material")].map((node) => node.getAttribute("href")), [
    "collect.html?id=a", "collect.html?id=b", "collect.html?id=old", "collect.html?id=c"
  ]);
  assert.equal(find(".batch-log-title[href]").href, "https://www.instagram.com/p/old/?ref=feed");
  assert.equal(find(".batch-log .is-success").textContent, "已入库");
  const opened = [];
  globalThis.window.open = (url) => { opened.push(new URL(url)); return { focus() {} }; };
  find(".batch-material").click();
  assert.equal(opened[0].searchParams.get("id"), "a");
  assert.deepEqual(reads.sort(), ["collect-index", "collect-videos:old", "collect:a", "collect:b", "collect:c"]);
  find('[data-filter="failed"]').click();
  await tick();
  assert.equal(thumbs().length, 1);
  assert.equal(find(".batch-thumb > img").src, poster);
  assert.equal(reads.length, 5);
  find(".batch-thumb > img").dispatchEvent(new document.defaultView.Event("error"));
  assert.equal(find(".batch-thumb.has-cover"), null);
  assert.ok(find(".batch-thumb .batch-badge"));
});

test("切换开关后立即开始，即使设置还没写完也只运行当前选中的平台", async (t) => {
  const data = {
    [CONFIG_KEY]: { platforms: { xhs: { daily: 3 }, x: { enabled: false }, instagram: { daily: 5 } } }
  };
  const find = await loadPage(t, data);
  mockLocks(t);
  let finishSave;
  const saving = new Promise((resolve) => { finishSave = resolve; });
  const { chrome } = globalThis;
  const set = chrome.storage.local.set;
  chrome.storage.local.set = async (value) => {
    if (value[CONFIG_KEY]) await saving;
    return set(value);
  };
  const opened = [];
  find.setWorker(async (msg) => {
    if (msg.type === "inkstream:batch-open") opened.push(msg.platform);
    // 明确的末页才能立即结束；临时空列表会进入等待补载。
    return { ok: true, cards: [], exhausted: true };
  });
  find('[aria-label="小红书自动采集"]').click();
  find("#batch-start").click();
  assert.equal(find("#batch-quiet").disabled, true);
  assert.equal(find('[aria-label="Instagram自动采集"]').disabled, true);
  await tick();
  finishSave();
  await tick();
  assert.deepEqual(opened, ["instagram"]);
  assert.equal(find("#batch-quiet").disabled, false);
  assert.equal(find('[aria-label="Instagram自动采集"]').disabled, false);
  assert.equal(find('[aria-label="小红书每次采几条"]').disabled, true);
  assert.match(find("#batch-live").textContent, /还差 5 条/);
});

test("小红书超时时显示常驻提醒，Instagram 继续，未回包时也能直接停止并释放控制页", async (t) => {
  const data = { [CONFIG_KEY]: { platforms: { x: { enabled: false } } } };
  const find = await loadPage(t, data);
  mockLocks(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  find.setWorker(async (msg) => {
    calls.push(msg.type);
    if (msg.type === "inkstream:batch-scan") return new Promise(() => {});
    return { ok: true };
  });
  find("#batch-start").click();
  await tick();
  assert.match(find("#batch-live").textContent, /小红书.*读取.*帖子列表/);
  t.mock.timers.tick(15000);
  await tick();
  assert.match(find("#batch-issues").textContent, /小红书 已跳过.*读取帖子列表超时/);
  assert.equal(find("#batch-issues a").href, "https://www.xiaohongshu.com/explore");
  assert.match(find("#batch-live").textContent, /Instagram.*读取/);
  assert.equal(find("#batch-activity").hidden, false);
  assert.match(find("#batch-activity").textContent, /Instagram.*读取/);
  assert.doesNotMatch(find("#batch-live").textContent, /请保持本页打开/);
  assert.doesNotMatch(find("#batch-activity").textContent, /请保持本页打开/);
  assert.equal(find(".is-collecting").dataset.id, "instagram");
  find("#batch-start").click();
  await tick();
  assert.equal(find("#batch-start-label").textContent, "开始采集");
  assert.match(find("#batch-live").textContent, /已停止/);
  assert.equal(find("#batch-activity").hidden, true);
  assert.equal(calls.filter((type) => type === "inkstream:batch-open").length, 2);
  assert.equal(data[LOG_KEY].length, 1);
});

test("开始采集时左侧进度区和结果区都立即显示简短当前动作", async (t) => {
  const data = { [CONFIG_KEY]: { platforms: {
    xhs: { daily: 1, skipCollected: false }, x: { enabled: false }, instagram: { enabled: false }
  } } };
  const find = await loadPage(t, data);
  mockLocks(t);
  let resolveOpen;
  find.setWorker((msg) => {
    if (msg.type === "inkstream:batch-open") return new Promise((resolve) => { resolveOpen = resolve; });
    if (msg.type === "inkstream:batch-scan") return { ok: true, cards: [] };
    return { ok: true };
  });
  find("#batch-start").click();
  assert.equal(find("#batch-activity").hidden, false);
  assert.equal(find("#batch-live").textContent, "准备采集…");
  assert.equal(find("#batch-activity").textContent, "准备采集…");
  await tick();
  assert.match(find("#batch-live").textContent, /小红书.*打开首页推荐/);
  assert.equal(find("#batch-activity").textContent, find("#batch-live").textContent);
  assert.doesNotMatch(find("#batch-live").textContent, /请保持本页打开/);
  find("#batch-start").click();
  assert.equal(find("#batch-activity").textContent, "正在停下…");
  resolveOpen({ ok: true });
  await tick();
  assert.equal(find("#batch-activity").hidden, true);
});

test("另一标签页先前的设置读取延迟返回时，不覆盖本页刚关闭的平台", async (t) => {
  const data = {};
  const find = await loadPage(t, data);
  const { local, onChanged } = globalThis.chrome.storage;
  const get = local.get;
  let finishRead;
  local.get = (key) => key === CONFIG_KEY
    ? new Promise((resolve) => { finishRead = () => resolve({ [key]: { platforms: { x: { daily: 4 } } } }); })
    : get(key);
  onChanged.emit({ [CONFIG_KEY]: {} }, "local");
  local.get = get;
  const toggle = find('[aria-label="X自动采集"]');
  toggle.click();
  finishRead();
  await tick();
  assert.equal(toggle.checked, false);
  assert.equal(find("#batch-summary").textContent, "0 / 20 条");
  data[CONFIG_KEY].platforms.x.enabled = true;
  onChanged.emit({ [CONFIG_KEY]: {} }, "local");
  await tick();
  assert.equal(toggle.checked, true);
  assert.equal(find("#batch-summary").textContent, "0 / 30 条");
});

test("单平台设置弹窗按渐进式披露分为三组，折叠摘要实时更新，存在告警或校验错时自动展开并聚焦", async (t) => {
  const data = {
    [AUTO_PUBLISH_KEY]: { watcha: true },
    [CONFIG_KEY]: {
      platforms: {
        instagram: {
          keywords: [],
          aiExclude: ["衣着暴露", "引流广告"],
          aiKeywords: ["胶片"],
          after: "push",
          pushPhoto: ["xhs", "watcha"],
          pushArticle: ["zhihu"],
          publishPhoto: []
        }
      }
    }
  };
  const find = await loadPage(t, data);
  const { window } = globalThis;
  window.localStorage.setItem(AI_CONFIG_KEY, JSON.stringify({ provider: "openai", apiKey: "k", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" }));

  // 1. 正常已配置 AI 且无直发风险：默认仅展开「采集来源与基础筛选」，后两组默认收起且摘要准确反映当前配置
  find('[data-id="instagram"] .batch-gear').click();
  const secSource = find("#sec-source");
  const secAi = find("#sec-ai");
  const secSync = find("#sec-sync");
  assert.equal(secSource?.tagName, "DETAILS");
  assert.equal(secAi?.tagName, "DETAILS");
  assert.equal(secSync?.tagName, "DETAILS");
  assert.equal(secSource.open, true);
  assert.equal(secAi.open, false);
  assert.equal(secSync.open, false);
  assert.match(find("#sum-source").textContent, /首页推荐/);
  assert.match(find("#sum-ai").textContent, /2 项排除.*1 个关键词/);
  assert.match(find("#sum-sync").textContent, /2 个图文.*1 个长文/);

  // 2. 切换同步为只存素材库后，摘要实时更新为未开启
  find('button[name="after"][value="save"]').click();
  await tick();
  assert.match(find("#sum-sync").textContent, /未开启/);

  // 3. 基础筛选输入非法点赞数时自动展开来源与基础筛选区块、报错并聚焦
  secSource.open = false;
  const likes = find("#f-min-likes");
  likes.value = "-5";
  likes.dispatchEvent(new window.Event("change", { bubbles: true }));
  await tick();
  assert.equal(secSource.open, true);
  assert.equal(document.activeElement, likes);
  assert.equal(likes.getAttribute("aria-invalid"), "true");
  likes.value = "10";
  likes.dispatchEvent(new window.Event("change", { bubbles: true }));
  await tick();
  assert.equal(likes.getAttribute("aria-invalid"), null);

  // 4. 清除 AI 配置且存在已填 AI 筛选规则时，自动展开 AI 筛选区块并聚焦配置入口
  secAi.open = false;
  window.localStorage.removeItem(AI_CONFIG_KEY);
  window.dispatchEvent(new window.StorageEvent("storage", { key: AI_CONFIG_KEY }));
  await tick();
  assert.equal(secAi.open, true);
  assert.equal(document.activeElement, find("#f-ai-settings"));
  find('.modal-actions button[data-id="done"]').click();
  await tick();

  // 5. 开启了直接发布风险提示时，重开弹窗自动展开「采集后同步」区块且聚焦自动发布设置入口
  data[CONFIG_KEY].platforms.instagram.after = "push";
  data[CONFIG_KEY].platforms.instagram.publishPhoto = ["watcha"];
  globalThis.chrome.storage.onChanged.emit({ [CONFIG_KEY]: {} }, "local");
  await tick();
  window.localStorage.setItem(AI_CONFIG_KEY, JSON.stringify({ provider: "openai", apiKey: "k", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" }));
  find('[data-id="instagram"] .batch-gear').click();
  await tick();
  assert.equal(find("#sec-sync").open, true);
  assert.equal(find("#f-publish-warning").hidden, false);
  assert.equal(document.activeElement, find("#f-publish-settings"));
});
