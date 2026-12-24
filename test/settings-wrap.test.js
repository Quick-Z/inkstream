import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { setupDom } from "./helpers/dom.js";
import { BODY_WRAP_KEY, normalizeBodyWrap } from "../shared/body-wrap.js";

setupDom();
const { window } = globalThis;
const { hideToast } = await import("../app/delete-undo.js");
const $ = selector => document.querySelector(selector);

test("开头结尾只在确认后保存平台例外，失败保留输入，空白覆盖和跟随默认可切换", async t => {
  document.documentElement.innerHTML = readFileSync(new URL("../app/settings.html", import.meta.url), "utf8");
  const original = globalThis.chrome;
  const data = { [BODY_WRAP_KEY]: normalizeBodyWrap({ article: { all: { head: "早安" } } }) };
  const writes = [];
  let fail = false;
  let notify;
  globalThis.chrome = { storage: {
    onChanged: { addListener: fn => { notify = fn; } },
    local: {
      get: async () => structuredClone(data),
      set: async patch => {
        if (fail) throw Error("写入失败");
        writes.push(patch);
        Object.assign(data, structuredClone(patch));
        notify({ [BODY_WRAP_KEY]: { newValue: data[BODY_WRAP_KEY] } }, "local");
      }
    }
  } };
  t.after(() => { hideToast(); globalThis.chrome = original; window.close(); });
  const { mountBodyWrap } = await import("../app/settings-wrap.js");
  await mountBodyWrap();
  const edit = $('[aria-label="编辑稀土掘金开头结尾"]');
  const own = () => data[BODY_WRAP_KEY].article.own.juejin;
  const save = async () => { $('.push-dialog [data-id="save"]').click(); await setImmediate(); };
  assert.equal(document.querySelectorAll(".wrap-plat button").length, 12);
  edit.focus();
  edit.click();
  assert.equal(document.activeElement, $(".wrap-modal-fields textarea"));
  assert.equal(document.activeElement.value, "早安");
  $('.push-dialog [data-id="cancel"]').click();
  await setImmediate();
  assert.equal(document.activeElement, edit);
  assert.equal(writes.length, 0);
  edit.click();
  const first = $(".wrap-modal-fields textarea");
  first.value = "";
  first.dispatchEvent(new window.Event("input"));
  fail = true;
  await save();
  assert.ok(first.isConnected && !first.disabled);
  assert.equal(own(), undefined);
  assert.match(edit.closest("li").textContent, /跟随默认/);
  fail = false;
  await save();
  assert.deepEqual(own(), { head: "", foot: "" });
  assert.match(edit.closest("li").textContent, /单独设置 · 不添加/);
  edit.click();
  $(".wrap-follow input").click();
  assert.equal($(".wrap-modal-fields textarea").value, "早安");
  assert.equal(writes.length, 1);
  await save();
  assert.equal(own(), undefined);
  assert.equal(writes.length, 2);
  assert.equal(document.activeElement, edit);
  const tab = $('[data-wrap-tab="article"]');
  tab.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight" }));
  assert.equal($("#wrap-panel").getAttribute("aria-labelledby"), document.activeElement.id);
  assert.equal(document.activeElement.dataset.wrapTab, "photo");
});
