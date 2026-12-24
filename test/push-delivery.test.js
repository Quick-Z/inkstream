import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { setupDom } from "./helpers/dom.js";
import { AUTO_PUBLISH_KEY } from "../shared/auto-publish.js";

setupDom();
const { window } = globalThis;
const { createPushPanel } = await import("../app/push-panel.js");
const { createPushOptions } = await import("../app/push-options.js");
const $ = selector => document.querySelector(selector);

test("推送方式随设置变化，保留登录警告，手动确认单列，启动期间不会扩大公开范围", async t => {
  t.mock.method(globalThis, "setInterval", () => 0);
  const initial = Promise.withResolvers();
  const events = [];
  const before = { chrome: globalThis.chrome, MutationObserver: globalThis.MutationObserver, CustomEvent: globalThis.CustomEvent };
  Object.assign(globalThis, {
    MutationObserver: window.MutationObserver, CustomEvent: window.CustomEvent,
    chrome: {
      runtime: {}, cookies: { get: (_query, reply) => reply(null) },
      storage: { local: { get: async k => k === AUTO_PUBLISH_KEY ? initial.promise : {} }, onChanged: { addListener: fn => events.push(fn) } }
    }
  });
  t.after(() => { Object.assign(globalThis, before); window.close(); });
  const platforms = ["xhs", "instagram", "juejin_pin", "facebook", "wechat_photo"].map(id => ({ id, name: id }));
  document.body.innerHTML = `<ul>${platforms.map(p => `<li class="platform-item" data-id="${p.id}"><div class="platform-info"><div class="platform-desc">默认说明</div></div></li>`).join("")}</ul><div id="summary"></div><button id="start"></button>`;
  const els = { platformList: $("ul"), btnStartPush: $("#start"), pushSummary: $("#summary") };
  const chosen = new Set(platforms.map(p => p.id));
  const calls = [];
  const options = createPushOptions({
    listEl: els.platformList, wrapModule: "photo", isSelected: id => chosen.has(id),
    getTitle: () => "测试", getBody: () => "图文", getDocId: () => "a1",
    onDeliveryChange: () => panel.refreshSelection()
  });
  const panel = createPushPanel({
    els, platforms, page: "photo", state: {}, getDoc: () => ({ id:"a1", title:"测试" }),
    getSelected: () => [...chosen], getDelivery: options.delivery, runPush: opts => calls.push(opts), toast() {}
  });
  const notify = map => events.forEach(fn => fn({ [AUTO_PUBLISH_KEY]: { newValue: map } }, "local"));
  options.sync();
  panel.refreshSelection();
  assert.equal(els.btnStartPush.disabled, true);
  notify({ juejin_pin: true });
  initial.resolve({ [AUTO_PUBLISH_KEY]: { instagram: true } });
  await setImmediate();
  await setImmediate();
  assert.match($("#summary").textContent, /2 个存草稿.*1 个手动确认.*1 个草稿或手动确认/);
  assert.match($("#summary").textContent, /没检测到登录/);
  assert.equal($(".push-public-icon").getAttribute("aria-label"), "juejin_pin");
  assert.equal($("#start").textContent, "推送并发布");
  assert.equal($('[data-id="juejin_pin"] .platform-desc').textContent, "直接发布，内容会公开");
  assert.equal($('[data-id="juejin_pin"] .pv-control').dataset.mode, "直接发布");
  const starting = panel.primary();
  notify({ juejin_pin: true, xhs: true });
  await starting;
  assert.deepEqual(calls[0].publishScope, ["juejin_pin"]);
  assert.equal(document.querySelectorAll(".push-public-icon").length, 2);
  chosen.clear();
  chosen.add("xhs");
  options.sync();
  panel.refreshSelection();
  assert.equal($("#start").textContent, "确认发布");
  notify({});
  assert.equal($("#start").textContent, "开始推送");
  assert.equal($(".push-public"), null);
  assert.equal($('[data-id="juejin_pin"] .platform-desc').textContent, "默认说明");
});
