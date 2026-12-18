import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { CONFIG_KEY, DAY_KEY, LOG_KEY, today } from "../app/batch-run.js";

const html = readFileSync(new URL("../app/batch.html", import.meta.url), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function loadPage(t, data) {
  const { window } = new JSDOM(html, { url: "http://localhost/app/batch.html" });
  const chrome = { storage: {
    local: {
      get: async (key) => ({ [key]: structuredClone(data[key]) }),
      set: async (value) => Object.assign(data, structuredClone(value)),
      remove: async (key) => { delete data[key]; }
    },
    onChanged: { addListener(fn) { this.emit = fn; } }
  } };
  const globals = { window, document: window.document, Node: window.Node, chrome };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  t.after(() => {
    window.close();
    Object.assign(globalThis, previous);
  });
  // 每个页面单独跑一次入口模块，让事件绑定在对应的 DOM 上。
  await import(`../app/batch.js?test=${encodeURIComponent(t.name)}`);
  await tick();
  return (selector) => window.document.querySelector(selector);
}

test("原有计划升级后五个新增平台默认关闭，图标、开关和来源说明齐全", async (t) => {
  const data = { [CONFIG_KEY]: { platforms: { xhs: { enabled: false }, x: { daily: 0 }, instagram: { daily: 5 } } } };
  const find = await loadPage(t, data);
  assert.equal(find("#batch-rows").children.length, 8);
  assert.equal(find("#batch-summary").textContent, "0 / 5 条");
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
  assert.equal(find("#batch-warn").hidden, true, "高额度提示按单个平台判断");
});

test("批量页按平台显示进度，暂停后不挤占额度，采集设置独立保存", async (t) => {
  const data = {
    [CONFIG_KEY]: { platforms: { xhs: { daily: 0 }, x: { daily: 0 }, instagram: { daily: 5 } } },
    [DAY_KEY]: { date: today(), counts: { xhs: 9, instagram: 2 } }
  };
  const find = await loadPage(t, data);
  assert.equal(find("#batch-summary").textContent, "2 / 5 条");
  assert.equal(find("#batch-progress").getAttribute("aria-valuenow"), "2");
  const input = find('[data-id="instagram"] .batch-daily input');
  input.value = "0";
  input.dispatchEvent(new document.defaultView.Event("change"));
  await tick();
  assert.equal(find("#batch-start").disabled, true);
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
  assert.equal(instagram.daily, 0);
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
  const find = await loadPage(t, data);
  const ig = find('[data-id="instagram"] [role="switch"]');
  const daily = find('[data-id="instagram"] .batch-daily input');
  const xhs = find('[data-id="xhs"] [role="switch"]');
  assert.equal(xhs.checked, false);
  assert.equal(ig.checked, true);
  assert.equal(find("#batch-summary").textContent, "3 / 55 条");
  assert.equal(find("#batch-warn").hidden, false);
  ig.click();
  await tick();
  assert.equal(data[CONFIG_KEY].platforms.instagram.enabled, false);
  assert.equal(daily.disabled, true);
  assert.equal(daily.value, "55");
  assert.equal(find("#batch-summary").textContent, "0 / 0 条");
  assert.equal(find("#batch-warn").hidden, true);
  assert.equal(find("#batch-start").disabled, true);
  assert.match(find("#batch-live").textContent, /开启至少一个/);
  ig.click();
  await tick();
  const { instagram } = data[CONFIG_KEY].platforms;
  assert.equal(instagram.enabled, true);
  assert.equal(instagram.daily, 55);
  assert.equal(instagram.media, "image");
  assert.deepEqual(instagram.keywords, ["旅行"]);
  assert.equal(daily.disabled, false);
  assert.equal(find("#batch-summary").textContent, "3 / 55 条");
  assert.equal(find("#batch-start").disabled, false);
  assert.doesNotMatch(find("#batch-live").textContent, /开启至少一个/);
  xhs.click();
  await tick();
  assert.equal(data[CONFIG_KEY].platforms.xhs.daily, 10);
  assert.equal(find("#batch-summary").textContent, "3 / 65 条");
});

test("批量页筛选结果包含推送失败，清空前确认，不影响今日进度", async (t) => {
  const data = {
    [DAY_KEY]: { date: today(), counts: { x: 1 } },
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
  assert.equal(find("#batch-summary").textContent, "1 / 30 条");
});

test("切换开关后立即开始，即使设置还没写完也只运行当前选中的平台", async (t) => {
  const data = {
    [CONFIG_KEY]: { platforms: { xhs: { daily: 3 }, x: { enabled: false }, instagram: { daily: 5 } } }
  };
  const find = await loadPage(t, data);
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const locks = { request: (_name, _options, callback) => callback({}) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  });
  let finishSave;
  const saving = new Promise((resolve) => { finishSave = resolve; });
  const { chrome } = globalThis;
  const set = chrome.storage.local.set;
  chrome.storage.local.set = async (value) => {
    if (value[CONFIG_KEY]) await saving;
    return set(value);
  };
  const opened = [];
  chrome.runtime = { async sendMessage(msg) {
    if (msg.type === "inkstream:batch-open") opened.push(msg.platform);
    return { ok: true, cards: [] };
  } };
  find('[aria-label="小红书自动采集"]').click();
  find("#batch-start").click();
  assert.equal(find('[aria-label="Instagram自动采集"]').disabled, true);
  await tick();
  finishSave();
  await tick();
  assert.deepEqual(opened, ["instagram"]);
  assert.equal(find('[aria-label="Instagram自动采集"]').disabled, false);
  assert.equal(find('[aria-label="小红书每天采几条"]').disabled, true);
  assert.match(find("#batch-live").textContent, /还差 5 条/);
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
