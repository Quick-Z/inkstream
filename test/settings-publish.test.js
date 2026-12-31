import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { hideToast } from "../app/delete-undo.js";
import { mountAutoPublish } from "../app/settings-publish.js";
import { AUTO_PUBLISH_KEY as KEY, AUTO_PUBLISH_PLATFORMS as platforms } from "../shared/auto-publish.js";

const html = readFileSync(new URL("../app/settings.html", import.meta.url), "utf8");
const allOn = Object.fromEntries(platforms.map(({ id }) => [id, true]));
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function setup(t, initial) {
  const { window } = new JSDOM(html);
  const data = { [KEY]: structuredClone(initial) };
  const writes = [];
  const listeners = [];
  const local = {
    get: async (key) => ({ [key]: structuredClone(data[key]) }),
    set: async (patch) => {
      writes.push(structuredClone(patch[KEY]));
      Object.assign(data, structuredClone(patch));
    }
  };
  const onChanged = { addListener: (fn) => listeners.push(fn) };
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    chrome: globalThis.chrome
  };
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    chrome: { storage: { local, onChanged } }
  });
  t.after(async () => {
    // mountAutoPublish 的重试按钮和保存队列都可能在下一轮微任务中继续收尾。
    // 先让它们离开旧 document，再恢复测试进程的全局对象。
    await nextTurn();
    await nextTurn();
    hideToast({ clearQueue: true });
    Object.assign(globalThis, previous);
    window.close();
  });

  const all = document.getElementById("auto-publish-all");
  const list = document.getElementById("auto-publish-list");
  const card = (id) => list.children[platforms.findIndex((p) => p.id === id)];
  const input = (id) => card(id).querySelector("input");
  function update(map) {
    data[KEY] = structuredClone(map);
    for (const fn of listeners) fn({ [KEY]: { newValue: structuredClone(map) } }, "local");
  }
  function check(expected) {
    assert.deepEqual(data[KEY], expected);
    assert.equal(list.getAttribute("aria-busy"), "false");
    assert.equal(list.children.length, platforms.length);
    for (const { id, name } of platforms) {
      const on = expected[id] === true;
      assert.equal(input(id).getAttribute("aria-label"), `${name} 自动发布`);
      assert.equal(input(id).checked, on, name);
      assert.equal(input(id).getAttribute("aria-checked"), String(on));
      assert.equal(card(id).classList.contains("is-on"), on);
      assert.equal(card(id).getAttribute("aria-busy"), "false");
      const badge = card(id).querySelector(".option-badge");
      assert.equal(badge.hidden, !on);
      if (on) assert.equal(badge.textContent, "已开启");
    }
    const count = platforms.filter(({ id }) => expected[id] === true).length;
    assert.equal(all.checked, count === platforms.length);
    assert.equal(all.indeterminate, count > 0 && !all.checked);
    assert.equal(all.getAttribute("aria-checked"), all.indeterminate ? "mixed" : String(all.checked));
    assert.equal(all.closest("label").classList.contains("is-partial"), all.indeterminate);
  }
  const confirmAll = () => document.querySelector('.confirm-dialog [data-id="ok"]');
  const cancelAll = () => document.querySelector('.confirm-dialog [data-id="cancel"]');
  return { local, data, writes, update, input, all, list, card, check, confirmAll, cancelAll };
}

test("延迟读取时连关掘金两项，按序写入，保留其他已存平台", async (t) => {
  const { local, data, writes, input, all, check } = setup(t, { juejin: true, juejin_pin: true });
  await mountAutoPublish();
  data[KEY].reddit = true;
  const read = Promise.withResolvers();
  const get = local.get;
  local.get = async (key) => {
    const snapshot = await get(key);
    await read.promise;
    return snapshot;
  };
  input("juejin").click();
  input("juejin_pin").focus();
  input("juejin_pin").click();
  assert.equal(input("juejin").checked, false);
  assert.equal(input("juejin_pin").checked, false);
  assert.equal(all.indeterminate, false);
  assert.deepEqual(writes, []);
  read.resolve();
  await nextTurn();
  assert.deepEqual(writes, [{ juejin_pin: true, reddit: true }, { reddit: true }]);
  check({ reddit: true });
  assert.equal(document.activeElement, input("juejin_pin"));
});

test("总开关写入时连续切换同一项，较早的回执不覆盖新选择或移走焦点", async (t) => {
  const { local, input, all, card, check, confirmAll } = setup(t, { reddit: true });
  await mountAutoPublish();
  const gates = [];
  const set = local.set;
  local.set = async (patch) => {
    const gate = Promise.withResolvers();
    gates.push(gate);
    await gate.promise;
    await set(patch);
  };
  const target = input("xhs_article");
  const badge = card("xhs_article").querySelector(".option-badge");
  all.click();
  assert.ok(confirmAll(), "开启全部平台前应弹出确认框");
  confirmAll().click();
  await nextTurn();
  assert.equal(target.checked, true);
  target.focus();
  target.click();
  target.click();
  target.click();
  await nextTurn();
  for (let i = 0; i < 4; i++) {
    assert.equal(gates.length, i + 1, "同时只能有一次写入");
    assert.equal(target.checked, false);
    assert.equal(all.indeterminate, true);
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "保存中");
    assert.equal(document.activeElement, target);
    gates[i].resolve();
    await nextTurn();
  }
  const { xhs_article: _excluded, ...rest } = allOn;
  check(rest);
  assert.equal(document.activeElement, input("xhs_article"));
  assert.equal(card("xhs_article").querySelector(".option-badge"), badge);
});

test("最后一个单项打开后立即点总开关，以点击时的全开状态执行全关", async (t) => {
  const { reddit: _excluded, ...rest } = allOn;
  const { input, all, check, confirmAll } = setup(t, rest);
  await mountAutoPublish();
  input("reddit").click();
  assert.equal(all.checked, true);
  all.focus();
  all.click();
  assert.equal(confirmAll(), null, "关闭全部平台不需要二次确认");
  await nextTurn();
  check({});
  assert.equal(document.activeElement, all);
  all.click();
  confirmAll().click();
  await nextTurn();
  all.click();
  await nextTurn();
  check({});
});

test("单项写入失败只撤回该项，后续单项继续保存", async (t) => {
  const { local, input, check } = setup(t, { juejin: true, reddit: true });
  await mountAutoPublish();
  const set = local.set;
  local.set = async () => {
    local.set = set;
    throw new Error("写入失败");
  };
  input("juejin").click();
  input("reddit").click();
  await nextTurn();
  check({ juejin: true });
  assert.match(document.getElementById("toast").textContent, /稀土掘金.*没保存上/);
});

test("总开关写入失败后原位恢复全部卡片和部分选中状态", async (t) => {
  const { local, input, all, check, confirmAll } = setup(t, { juejin: true });
  await mountAutoPublish();
  local.set = async () => { throw new Error("写入失败"); };
  all.click();
  confirmAll().click();
  await nextTurn();
  input("reddit").focus();
  await nextTurn();
  check({ juejin: true });
  assert.equal(document.activeElement, input("reddit"));
  assert.match(document.getElementById("toast").textContent, /全部平台.*没保存上/);
});

test("首次读取延迟或失败时禁止全开，可重试读取原设置", async (t) => {
  const { local, all, list, writes, check } = setup(t, { juejin: true });
  const get = local.get;
  const read = Promise.withResolvers();
  local.get = () => read.promise;
  const loading = mountAutoPublish();
  assert.equal(all.disabled, true);
  all.click();
  read.reject(new Error("读取失败"));
  await loading;
  assert.equal(list.childElementCount, 0);
  assert.equal(all.disabled, true);
  assert.match(document.getElementById("toast").textContent, /读取失败/);
  local.get = get;
  document.querySelector("#toast .toast-action").click();
  await nextTurn();
  check({ juejin: true });
  assert.equal(all.disabled, false);
  assert.deepEqual(writes, []);
});

test("更新前读取出错，撤回待存操作，不拿空值覆盖已有设置", async (t) => {
  const { local, input, all, writes, check, confirmAll } = setup(t, { juejin: true });
  await mountAutoPublish();
  local.get = async () => { throw new Error("读取失败"); };
  input("reddit").click();
  all.click();
  confirmAll().click();
  await nextTurn();
  check({ juejin: true });
  assert.deepEqual(writes, []);
  assert.match(document.getElementById("toast").textContent, /读取失败/);
});

test("导入变更先于旧读取返回时保留新设置，平台说明只展示例外", async (t) => {
  const { local, input, card, update, check } = setup(t, {});
  await mountAutoPublish();
  assert.equal(card("zhihu").querySelector(".auto-pub-desc"), null);
  assert.match(card("juejin_pin").querySelector(".auto-pub-desc").textContent, /与掘金长文分开/);
  const read = Promise.withResolvers();
  local.get = () => read.promise;
  input("zhihu").click();
  update({ reddit: true });
  assert.equal(input("zhihu").checked, true);
  assert.equal(input("reddit").checked, true);
  read.resolve({ [KEY]: {} });
  await nextTurn();
  check({ reddit: true, zhihu: true });
  update({ xhs: true });
  check({ xhs: true });
});

test("总开关从关闭或半选开启前弹二次确认，取消不写入并归还焦点", async (t) => {
  const { writes, all, check, confirmAll, cancelAll } = setup(t, { juejin: true });
  await mountAutoPublish();
  all.focus();
  all.click();
  assert.ok(confirmAll(), "开启全部平台必须先弹确认弹窗");
  assert.deepEqual(writes, []);
  assert.equal(all.checked, false, "确认前总开关不能提前变为全开");
  assert.equal(all.indeterminate, true, "确认前应维持原有半选态");
  cancelAll().click();
  await nextTurn();
  check({ juejin: true });
  assert.deepEqual(writes, []);
  assert.equal(document.activeElement, all);
});

test("总开关确认开启后全开全部平台，再次关闭直接生效不弹确认", async (t) => {
  const { all, check, confirmAll } = setup(t, {});
  await mountAutoPublish();
  all.focus();
  all.click();
  const ok = confirmAll();
  assert.ok(ok);
  assert.match(document.querySelector(".confirm-dialog").textContent, /直接公开/);
  ok.click();
  await nextTurn();
  check(allOn);
  all.click();
  assert.equal(confirmAll(), null);
  await nextTurn();
  check({});
});
