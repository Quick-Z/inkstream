import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { hideToast } from "../app/delete-undo.js";
import { mountInlineButtons } from "../app/settings-inline.js";
import { mountAutoPublish } from "../app/settings-publish.js";
import { AUTO_PUBLISH_KEY } from "../shared/auto-publish.js";

const html = readFileSync(new URL("../app/settings.html", import.meta.url), "utf8");
const KEY = "inkstream:inline-platforms";
const names = { instagram: "Instagram", xhs: "小红书", x: "X", facebook: "Facebook", reddit: "Reddit", feishu: "飞书" };

async function mount(t, initial) {
  const { window } = new JSDOM(html);
  const data = { [KEY]: initial, [AUTO_PUBLISH_KEY]: { reddit: true } };
  const messages = [];
  const local = {
    get: async (key) => ({ [key]: structuredClone(data[key]) }),
    set: async (values) => Object.assign(data, structuredClone(values))
  };
  const chrome = { storage: { local }, runtime: { sendMessage: async (msg) => messages.push(msg.type) } };
  const previous = { document: globalThis.document, chrome: globalThis.chrome };
  Object.assign(globalThis, { document: window.document, chrome });
  t.after(() => {
    hideToast();
    window.close();
    Object.assign(globalThis, previous);
  });
  await mountInlineButtons();
  const list = document.getElementById("inline-platform-list");
  const all = document.getElementById("btn-inline-toggle-all");
  const card = (id) => [...list.children].find((node) => node.textContent.includes(names[id]));
  const toggle = (id) => card(id).querySelector('[role="switch"]');

  function check(...enabled) {
    assert.equal(list.childElementCount, 6);
    for (const [id, name] of Object.entries(names)) {
      const on = enabled.includes(id);
      assert.ok(toggle(id).getAttribute("aria-label")?.includes(name));
      assert.equal(toggle(id).checked, on);
      assert.equal(card(id).classList.contains("is-on"), on);
      const badge = card(id).querySelector(".option-badge");
      assert.equal(badge && !badge.hidden ? badge.textContent : "", on ? "已开启" : "");
      assert.equal(data[KEY][id] === true, on);
    }
    assert.equal(all.checked, enabled.length === 6);
    assert.equal(all.indeterminate, enabled.length > 0 && enabled.length < 6);
    assert.equal(all.closest("label").classList.contains("is-partial"), all.indeterminate);
    assert.deepEqual(data[AUTO_PUBLISH_KEY], { reddit: true });
  }
  return { check, toggle, all, local, messages };
}

async function click(input) {
  input.click();
  await new Promise((resolve) => setImmediate(resolve));
}

test("页面采集按钮按平台显示卡片，恢复开关，单独切换和全开全关都不影响自动发布", async (t) => {
  const { check, toggle, all, messages } = await mount(t, { instagram: true });
  check("instagram");
  await click(toggle("xhs"));
  check("instagram", "xhs");
  await click(toggle("instagram"));
  check("xhs");
  await click(all);
  check(...Object.keys(names));
  await click(all);
  check();
  assert.deepEqual(messages, Array(3).fill("inkstream:inline-refresh"));
});

test("页面采集开关保存失败时还原卡片和总开关，不通知后台刷新", async (t) => {
  const { check, toggle, all, local, messages } = await mount(t, {});
  local.set = async () => { throw new Error("保存失败"); };
  await click(toggle("feishu"));
  check();
  await click(all);
  check();
  assert.deepEqual(messages, []);
});

test("共用卡片用选中态表达自动发布，切换不会改动页面采集按钮", async (t) => {
  const { toggle, messages } = await mount(t, { instagram: true });
  await mountAutoPublish();
  const input = document.querySelector('#auto-publish-list [aria-label="Reddit 自动发布"]');
  const card = input.closest("li");
  assert.equal(input.checked, true);
  const badge = card.querySelector(".option-badge");
  assert.equal(badge.textContent, "已开启");
  assert.equal(badge.hidden, false);
  assert.equal(card.querySelector(".auto-pub-note"), null);
  assert.match(toggle("instagram").closest("li").querySelector(".auto-pub-desc").textContent, /首页、探索和帖子详情/);
  await click(input);
  assert.equal(card.classList.contains("is-on"), false);
  assert.equal(badge.hidden, true);
  assert.equal((await globalThis.chrome.storage.local.get(AUTO_PUBLISH_KEY))[AUTO_PUBLISH_KEY].reddit, undefined);
  assert.equal(toggle("instagram").checked, true);
  assert.deepEqual(messages, ["inkstream:inline-refresh"]);
});
