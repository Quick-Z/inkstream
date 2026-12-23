import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountFields } from "../app/form-fields.js";
import { fieldTrigger } from "../app/field-popover.js";

function page(t, content) {
  const { window } = new JSDOM(`<form>${content}</form>`);
  t.after(() => window.close());
  const { document } = window;
  Object.assign(globalThis, { window, document });
  mountFields(document);
  return document;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test("筛选控件跟随异步选项、禁用和显示状态，键盘跳过禁用项，选择后原表单仅更新一次", async (t) => {
  const document = page(t, '<label>平台<select name="site" hidden></select></label>');
  const { defaultView: win } = document;
  win.HTMLElement.prototype.getClientRects = () => [{}];
  const select = document.querySelector("select");
  const button = fieldTrigger(select);
  assert.ok(button.closest("[hidden]"));
  select.hidden = false;
  select.innerHTML = '<option value="all">全部</option><optgroup label="暂不可用" disabled><option>未知</option></optgroup><option value="test">测试</option>';
  await tick();
  assert.equal(button.closest("[hidden]"), null);
  assert.equal(button.textContent, "全部");
  const events = [];
  for (const type of ["input", "change"]) select.form.addEventListener(type, e => events.push(e.type));
  const key = key => document.activeElement.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  button.focus();
  key("ArrowDown");
  key("ArrowDown");
  assert.equal(document.activeElement.textContent, "测试");
  document.activeElement.click();
  assert.deepEqual(events, ["input", "change"]);
  assert.equal(new win.FormData(select.form).get("site"), "test");
  assert.equal(document.activeElement, button);
  select.value = "all";
  assert.equal(button.textContent, "全部");
  button.click();
  select.disabled = true;
  await tick();
  assert.ok(button.disabled);
  assert.equal(document.querySelector('[role="listbox"]'), null);
  assert.deepEqual(events, ["input", "change"]);
});

test("选色时临时值与原值分离，取消保留原色，同一颜色可由滑块或色码输入", async (t) => {
  const document = page(t, '<label>强调色<input type="color" value="#334455"></label>');
  const field = document.querySelector("input");
  const button = fieldTrigger(field);
  document.querySelector("label").click();
  const hex = document.querySelector(".picker-color input");
  hex.value = "AABBCC";
  hex.dispatchEvent(new document.defaultView.Event("input"));
  assert.equal(document.querySelector(".picker-channel input").value, "170");
  document.querySelector("[data-cancel]").click();
  assert.equal(field.value, "#334455");
  button.click();
  const red = document.querySelector(".picker-channel input");
  red.value = "12";
  red.dispatchEvent(new document.defaultView.Event("input"));
  document.querySelector("[data-apply]").click();
  assert.equal(field.value, "#0c4455");
  assert.equal(document.activeElement, button);
});
