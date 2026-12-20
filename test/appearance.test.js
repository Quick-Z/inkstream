import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { cleanLsValue } from "../app/backup-schema.js";

const app = new URL("../app/", import.meta.url);
const source = (name) => readFileSync(new URL(name, app), "utf8");
const key = "inkstream:appearance";
const system = "(prefers-color-scheme: dark)";

async function open(t, file, stored) {
  const { window } = new JSDOM(source(file), { url: `http://localhost/app/${file}`, runScripts: "outside-only" });
  t.after(() => window.close());
  const { document, localStorage } = window;
  if (stored) localStorage.setItem(key, stored);
  const sheet = document.querySelector('link[href="dark.css"]');
  window.eval(source("appearance.js"));
  await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  const selected = () => document.querySelector('#appearance-picker :is(:checked, [aria-checked="true"])')?.value;
  return { window, document, localStorage, sheet, selected };
}

test("所有界面在首屏应用配色，只有首页右上角和设置的界面主题子页提供切换入口", () => {
  const locations = { "index.html": ".topbar .top-actions", "settings.html": ".settings-pane#appearance" };
  for (const file of readdirSync(app).filter((name) => name.endsWith(".html") && name !== "offscreen.html")) {
    const { document } = new JSDOM(source(file)).window;
    const sheet = document.head.querySelector('link[href="dark.css"]');
    assert.equal(sheet?.media, system, file);
    assert.equal(sheet.getAttribute("blocking"), "render", file);
    assert.ok(sheet.nextElementSibling.matches('script[src="appearance.js"]:not([async], [defer], [type="module"])'), file);
    const controls = [...document.querySelectorAll('input[name="appearance"], #appearance-picker [role="menuitemradio"]')];
    if (locations[file]) {
      assert.deepEqual(controls.map((input) => input.value), ["light", "dark", "system"]);
      assert.ok(controls.every((input) => input.closest(`${locations[file]} #appearance-picker`)), file);
    } else {
      assert.equal(controls.length, 0, file);
    }
    document.defaultView.close();
  }
});

test("首页自绘主题菜单同步图标、选择和配色，不改变默认排版主题", async (t) => {
  const { document, sheet, selected, localStorage, window } = await open(t, "index.html");
  const trigger = document.querySelector("#appearance-trigger");
  const menu = document.getElementById(trigger.getAttribute("aria-controls"));
  assert.equal(document.querySelector(".top-actions select, .top-actions input"), null);
  assert.equal(menu.getAttribute("role"), "menu");
  assert.ok(menu.classList.contains("hidden"));
  localStorage.setItem("inkstream:default-theme", "ink");
  assert.equal(selected(), "system");
  assert.equal(sheet.media, system);
  for (const [mode, media] of [["dark", "all"], ["light", "not all"], ["system", system]]) {
    const choice = menu.querySelector(`button[value="${mode}"]`);
    choice.querySelector("svg").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.equal(selected(), mode);
    assert.equal(menu.querySelectorAll('[aria-checked="true"]').length, 1);
    assert.equal(trigger.getAttribute("aria-label"), `界面主题 · ${choice.textContent.trim()}`);
    assert.ok(choice.querySelector("svg").isEqualNode(trigger.querySelector("svg")));
    assert.equal(sheet.media, media);
    assert.equal(localStorage.getItem(key), mode);
  }
  assert.equal(localStorage.getItem("inkstream:default-theme"), "ink");
  localStorage.setItem(key, "dark");
  window.dispatchEvent(new window.StorageEvent("storage", { key }));
  assert.equal(selected(), "dark");
  assert.equal(trigger.dataset.tip, "界面主题 · 深色");
  assert.equal(sheet.media, "all");
});

test("首页齿轮只显示图标，主题和页面菜单互斥，支持键盘导航、返回焦点和点外部关闭", async (t) => {
  const { window, document, selected } = await open(t, "index.html", "dark");
  Object.assign(globalThis, { window, document, location: window.location });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.location;
  });
  // jsdom 不计算布局，菜单键盘工具以客户区矩形判断可见性。
  t.mock.method(window.HTMLElement.prototype, "getClientRects", function () {
    return this.closest(".hidden") ? [] : [{}];
  });
  await import("../app/page-switch.js");
  const settings = document.getElementById("btn-settings");
  assert.equal(settings.textContent.trim(), "");
  assert.equal(settings.getAttribute("aria-label"), "设置");
  assert.ok(settings.querySelector("svg"));
  const trigger = document.getElementById("appearance-trigger");
  const menu = document.getElementById("appearance-picker");
  const pages = document.querySelector(".brand-mode");
  const press = key => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  trigger.focus();
  press("ArrowDown");
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement.value, "dark");
  press("ArrowUp");
  assert.equal(document.activeElement.value, "light");
  press("Escape");
  assert.equal(selected(), "dark");
  assert.equal(document.activeElement, trigger);
  assert.ok(menu.classList.contains("hidden"));
  trigger.click();
  press("End");
  document.activeElement.click();
  assert.equal(selected(), "system");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, trigger);
  pages.click();
  trigger.click();
  assert.equal(pages.getAttribute("aria-expanded"), "false");
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  pages.click();
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(pages.getAttribute("aria-expanded"), "true");
  document.body.click();
  assert.equal(pages.getAttribute("aria-expanded"), "false");
  trigger.click();
  document.body.click();
  assert.ok(menu.classList.contains("hidden"));
});

test("设置页恢复选择，响应其他页面切换、清空存储和当前页导入备份", async (t) => {
  const { window, document, sheet, selected, localStorage } = await open(t, "settings.html", "dark");
  assert.equal(selected(), "dark");
  assert.equal(sheet.media, "all");
  localStorage.setItem(key, "light");
  window.dispatchEvent(new window.StorageEvent("storage", { key, newValue: "light" }));
  assert.equal(selected(), "light");
  assert.equal(sheet.media, "not all");
  localStorage.clear();
  window.dispatchEvent(new window.StorageEvent("storage", { key: null }));
  assert.equal(selected(), "system");
  assert.equal(sheet.media, system);
  localStorage.setItem(key, "dark");
  document.dispatchEvent(new window.Event("inkstream:settings-restored"));
  assert.equal(selected(), "dark");
  assert.equal(sheet.media, "all");
});

test("备份只接受三种界面主题，弹窗遇到无效值时跟随系统", async (t) => {
  for (const mode of ["system", "light", "dark"]) assert.equal(cleanLsValue(key, mode), mode);
  assert.equal(cleanLsValue(key, "unknown"), null);
  const { sheet } = await open(t, "popup.html", "unknown");
  assert.equal(sheet.media, system);
});
