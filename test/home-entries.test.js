import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { ENTRIES, HOME_VIEWS, homeView } from "../app/entries.js";
import { taskTotals } from "../app/home-dashboard.js";
import { FEEDS } from "../shared/feed-scan.js";
import { stripDevOnly } from "../store/edition.mjs";

const file = (name) => new URL("../app/" + name, import.meta.url);
const source = (name) => readFileSync(file(name), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function loadPage(t, name) {
  const { window } = new JSDOM(source(name + ".html"), { url: "http://localhost/app/" + name + ".html" });
  t.after(() => window.close());
  const { document } = window;
  const messages = [];
  Object.assign(globalThis, {
    window, document, location: window.location, localStorage: window.localStorage,
    BroadcastChannel: undefined, MutationObserver: window.MutationObserver,
    chrome: {
      tabs: { query: async () => [{ title: "测试页面", url: "https://example.com/" }] },
      action: { getUserSettings: async () => ({ isOnToolbar: true }) },
      runtime: { sendMessage: async () => null, onMessage: { addListener: (fn) => messages.push(fn) } },
      // 让页脚复用缓存，测试不向 GitHub 发请求。
      storage: { local: { get: async () => ({
        "inkstream:update-check:v1": { ok: true, local: "", checkedAt: Date.now() }
      }) } }
    }
  });
  window.localStorage.setItem("inkstream:operations", JSON.stringify({ defaults: { keywords: "海边、灯塔、海边" },
    platforms: { instagram: { enabled: true } } }));
  await import(file(name === "index" ? "home.js" : "popup.js"));
  if (name === "index") await import(file("page-switch.js"));
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await tick();
  return { document, messages };
}

test("首页和弹窗的入口使用同一组插画，运营与批量采集只进开发者版", async (t) => {
  const { document: home } = await loadPage(t, "index");
  assert.equal(home.querySelector(".home-heading, #home-date"), null);
  assert.ok(home.querySelector(".home-side #home-plan-summary #content-plan"));
  assert.ok(home.querySelector(".home-work.is-empty #onboard:not([hidden])"));
  assert.equal(home.querySelector(".recent-head #content-plan"), null);
  const platforms = home.querySelector('[data-entry="operations"] .entry-plat');
  assert.equal(platforms.textContent.trim(), "");
  assert.equal(platforms.querySelectorAll(".plat-ico").length, 2);
  assert.match(platforms.parentElement.textContent, /2 个平台 · 2 个关键词/);
  assert.match(home.querySelector('[data-entry="batch"] .task-detail').textContent, /每次采集 30 条/);
  const steps = home.querySelectorAll(".onboard-toggle");
  assert.equal(steps.length, 3);
  assert.equal(steps[0].getAttribute("aria-expanded"), "true");
  assert.deepEqual([...home.querySelectorAll('#step-first a')].map(a => a.getAttribute('href')),
    ["batch.html", "collect.html", "editor.html?new=1", "photo.html?new=1"]);
  steps[2].click();
  assert.equal(steps[0].nextElementSibling.hidden, true);
  assert.equal(steps[2].nextElementSibling.hidden, false);
  assert.equal(home.querySelectorAll('.onboard-toggle[aria-expanded="true"]').length, 1);
  // 经过记录页内的子标签后，返回入口仍指向之前看的日期。
  const window = home.defaultView;
  const back = home.querySelector("#view-back");
  const visit = async (change) => {
    const loaded = new Promise(resolve => window.addEventListener("hashchange", resolve, { once: true }));
    change();
    await loaded;
  };
  assert.ok(back.hidden);
  const day = "#plan?day=1798128000000";
  await visit(() => { window.location.hash = day; });
  assert.equal(home.querySelector('#plan-page a[href="#history"]'), null);
  await visit(() => home.querySelector('.brand-switch-menu [data-view="history"]').click());
  await visit(() => { window.location.hash = "#history?tab=handled"; });
  assert.equal(back.hash, day);
  await visit(() => back.click());
  assert.equal(window.location.hash, day);
  assert.equal(back.hash, "#home");
  await visit(() => back.click());
  assert.ok(back.hidden);
  const { document: popup, messages } = await loadPage(t, "popup");
  const art = source("entry-art.css");
  const keys = (root, selector) => [...root.querySelectorAll(selector)].map((el) => el.dataset.entry);
  assert.deepEqual(keys(home, "#home-tasks a"), ["batch", "operations"]);
  assert.deepEqual(keys(home, "#entries a"), ["collect", "long", "photo", "video"]);
  const pages = (selector) => [...home.querySelectorAll(selector)].map((item) => item.getAttribute("href"));
  assert.ok(home.querySelector('.topbar .top-actions .quick-launch'));
  assert.deepEqual([...home.querySelector(".brand-switch-menu").children].map((item) =>
    item.getAttribute("role") === "separator" ? "|" : item.dataset.page
  ), ["index.html", "|", ...pages("#home-tasks a"), "|", ...pages("#entries a"), "|", "topics.html", "index.html#plan", "index.html#history"]);
  const menu = home.querySelector(".brand-switch-menu");
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  assert.equal(menu.querySelector('[aria-current="page"] .menu-check')?.closest("button"), items[0]);
  for (const item of items) {
    const key = item.dataset.view;
    const img = item.querySelector("img.menu-ico");
    assert.equal(img.getAttribute("src"), `home-art/${key}.svg`);
    assert.equal(img.getAttribute("alt"), "");
    assert.ok(existsSync(file(img.getAttribute("src"))));
  }
  const groups = [...popup.querySelectorAll('#entry-actions [role="group"]')];
  assert.deepEqual(groups.map((group) => keys(group, "a")), [["batch", "operations"], ["collect", "long", "photo", "video"]]);
  assert.deepEqual(keys(popup, ".pop-shortcuts a"), ["batch", "operations", "collect", "long", "photo", "video"]);
  assert.ok(popup.querySelector(".pop-shortcuts + .pop-links"));
  assert.deepEqual([...popup.querySelectorAll(".pop-links a")].map(a => a.getAttribute("href")), HOME_VIEWS.map(item => item.href));
  assert.deepEqual(ENTRIES.find((entry) => entry.key === "batch").plats, Object.keys(FEEDS));
  for (const doc of [home, popup]) {
    assert.ok(doc.querySelector('link[rel="stylesheet"][href="entry-art.css"]'));
    for (const el of doc.querySelectorAll("a[data-entry]")) {
      const key = el.dataset.entry;
      const svg = "home-art/" + key + ".svg";
      assert.ok(art.split("\n").some((rule) => rule.includes(`[data-entry="${key}"]`) && rule.includes(svg)));
      assert.ok(existsSync(file(svg)));
    }
  }
  assert.doesNotMatch(stripDevOnly(art), /batch|operations/);
  for (const entry of ENTRIES) {
    const selector = 'a[data-entry="' + entry.key + '"]';
    assert.equal(home.querySelector(selector).getAttribute("href"), entry.href);
    assert.equal(popup.querySelector(selector).getAttribute("href"), entry.href + (entry.fresh ? "?new=1" : ""));
  }
  const hint = popup.getElementById("hint");
  assert.equal(popup.getElementById("btn-collect").disabled, true);
  assert.equal(hint.textContent, "");
  assert.equal(hint.classList.contains("hidden"), true);
  const input = popup.getElementById("url-input");
  input.value = "https://example.com/invalid";
  input.dispatchEvent(new popup.defaultView.Event("input"));
  assert.equal(popup.getElementById("paste-note").textContent, "暂不支持这个网站的链接");
  for (const notify of messages) {
    notify({ type: "inkstream:collect-job", job: { status: "error", error: "请重新登录", url: "https://example.com/" } });
  }
  assert.equal(hint.textContent, "请重新登录");
});

test("首页任务进度逐平台封顶，关闭的平台不计入目标", () => {
  const config = { platforms: { x: { enabled: true, perRun: 10 }, xhs: { enabled: true, perRun: 5 }, other: { enabled: false, perRun: 5 } } };
  assert.deepEqual(taskTotals(config, { x: 22, xhs: 2, other: 3 }), { done: 12, target: 15 });
});

test("新视图能直接打开，损坏的日历链接仍可回到首页", () => {
  assert.equal(homeView("#history?tab=all"), "history");
  assert.equal(homeView("#reviews?day=1797753600000"), "plan");
  assert.equal(homeView("#plan?day=bad"), "home");
  assert.equal(homeView("#home"), "home");
});

test("三个编辑器共用推送入口，面板说明各自的发布行为", () => {
  for (const page of ["editor", "photo", "video"]) {
    const doc = JSDOM.fragment(source(page + ".html"));
    assert.equal(doc.querySelector("#btn-push").textContent.trim(), "推送");
    assert.equal(doc.querySelector("#push-modal-title").textContent, "选择推送平台");
    const note = doc.querySelector("#push-modal .modal-head p").textContent;
    assert.match(note, /草稿/);
    assert.match(note, page === "video" ? /不会自动发布/ : /已开启自动发布的平台会直接发布/);
  }
});
