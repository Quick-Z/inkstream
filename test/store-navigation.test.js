import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { stripDevOnly } from "../store/edition.mjs";
import { setupDom } from "./helpers/dom.js";

// 只在本测试进程里按商店版加载模块。用内存代替 IndexedDB，页面脚本、备份格式和合并逻辑走实际实现。
const root = new URL("../", import.meta.url);
const app = new URL("app/", root).href;
const shared = new URL("shared/", root).href;
const hooks = registerHooks({
  load(url, context, next) {
    if (url === app + "store.js") {
      return { format: "module", shortCircuit: true, source: `
        export * from "./store.js?constants";
        export const docs = new Map();
        export const loadDoc = async key => docs.get(key);
        export const saveDoc = async (doc, key) => docs.set(key, doc);
        export const deleteDoc = async key => docs.delete(key);
        export const deleteDocs = async keys => keys.filter(key => docs.delete(key)).length;
        export const listKeys = async prefix => [...docs.keys()].filter(key => key.startsWith(prefix));
        export const forEachDoc = async visit => { for (const [key, val] of docs) await visit(key, val); };
        export { forEachDoc as forEachDocBatched };
        export const updateDocs = async (keys, fn) => {
          const result = fn(keys.map(key => docs.get(key)));
          result?.forEach((v, i) => { if (v !== undefined) docs.set(keys[i], v); });
          return keys.map(key => docs.get(key));
        };
        export const updateDoc = async (key, fn) => (await updateDocs([key], ([v]) => [fn(v)]))[0];
      ` };
    }
    const loaded = next(url, context);
    if (!url.startsWith(app) && !url.startsWith(shared)) return loaded;
    return { ...loaded, source: stripDevOnly(String(loaded.source), url) };
  }
});
setupDom();
const { window } = globalThis;
const { docs } = await import("../app/store.js");
const { hideToast } = await import("../app/delete-undo.js");
const storage = {};
const messages = [];
const listeners = [];
const inlineKey = "inkstream:inline-platforms";
const tick = () => new Promise((resolve) => setImmediate(resolve));
const $ = (sel) => document.querySelector(sel);
const source = (file) => stripDevOnly(readFileSync(new URL(file, root), "utf8"), file);
function page(file) {
  document.documentElement.innerHTML = source(`app/${file}`);
  window.history.replaceState(null, "", `/app/${file}`);
}
Object.assign(globalThis, {
  chrome: {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in storage).map((k) => [k, storage[k]])),
        set: async (values) => {
          Object.assign(storage, values);
          for (const [key, newValue] of Object.entries(values)) {
            listeners.forEach((notify) => notify({ [key]: { newValue } }, "local"));
          }
        }
      },
      onChanged: { addListener: (fn) => listeners.push(fn) }
    },
    runtime: { sendMessage: async (msg) => { messages.push(msg); return { ok: true, collect: true }; } }
  },
  location: window.location, history: window.history, MutationObserver: window.MutationObserver,
  HTMLSelectElement: window.HTMLSelectElement,
  requestAnimationFrame: (fn) => fn(), BroadcastChannel: undefined
});
after(() => {
  hooks.deregister();
  hideToast();
  window.close();
});

test("商店版首页、页面切换器、文稿来源条能定位素材，保留视频发布入口", async () => {
  page("index.html");
  docs.set("collect-index", [{ id: "post_1", title: "网页素材", platform: "xhs" }]);
  await import("../app/home.js");
  await import("../app/page-switch.js");
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await tick();
  assert.ok($('#entries a[href="collect.html"]'));
  assert.ok($('#entries a[href="video.html"]'));
  assert.ok($('.brand-switch-menu [data-page="collect.html"]'));
  assert.deepEqual([...$(".brand-switch-menu").children].map((el) => el.dataset.page || el.getAttribute("role")),
    ["index.html", "separator", "collect.html", "separator", "editor.html", "photo.html", "video.html"]);
  assert.ok($('#recent-list a[href="collect.html?id=post_1"] [data-src="collect"]'));
  assert.doesNotMatch(document.body.textContent, /批量采集|飞书|检查更新/);
  const { renderSourceBar } = await import("../app/source-bar.js");
  const bar = document.createElement("div");
  renderSourceBar(bar, { id: "post_1", url: "https://www.xiaohongshu.com/explore/post_1" });
  assert.ok(bar.querySelector('a[href="collect.html?id=post_1"]'));
  renderSourceBar(bar, { collectId: "video_1", platform: "xhs" });
  assert.ok(bar.querySelector('a[href="collect.html?id=video_1"]'));
  assert.doesNotMatch(source("app/photo.js"), /maybeAutoPush|batch-autopush|payload\.batch/);
  assert.match(source("app/video.html"), /素材库/);
});

test("商店版设置可切换到页面按钮、备份和清理，五个平台默认关，导出和恢复都尊重勾选", async (t) => {
  page("settings.html");
  // 初始化时会移除没有图标的平台占位符，先只取「支持采集的平台」这一栏。
  const ids = [...document.querySelectorAll('.about-plats [aria-label="支持采集的平台"] [data-plat-icon]')]
    .map((el) => el.dataset.platIcon);
  docs.clear();
  messages.length = 0;
  const live = { id: "live", title: "在用", platform: "xhs", url: "https://www.xiaohongshu.com/explore/live", collectedAt: 1 };
  const gone = { ...live, id: "gone", title: "最近删除的素材", collectedAt: 2 };
  docs.set("collect-index", [live]);
  docs.set("collect-trash", [{ ...gone, deletedAt: Date.now(), entry: gone }]);
  docs.set("collect:live", live);
  docs.set("collect:gone", gone);
  docs.set("collect-images:live", [{ blob: new Blob(["image"], { type: "image/png" }) }]);
  docs.set("collect-videos:gone", [{ blob: new Blob(["video"], { type: "video/mp4" }) }]);
  docs.set("article:a", { title: "独立文稿" });
  await import("../app/settings.js");
  await tick();
  const show = async (id) => {
    $(`.settings-nav-item[data-pane="${id}"]`).click();
    await tick();
    assert.ok(!$(`#${id}`).classList.contains("hidden"));
  };
  await show("appearance");
  assert.equal(window.location.hash, "#appearance");
  assert.ok($("#appearance #appearance-picker"));
  assert.equal($(".topbar #appearance-picker"), null);
  await show("inline");
  assert.equal($("#inline [data-store-only]").hidden, false);
  assert.doesNotMatch($("#inline").textContent, /下载|飞书/);
  assert.doesNotMatch($(".about-plats").textContent, /飞书|YouTube/);
  const { PLATFORM_LIST } = await import("../shared/platforms.js");
  assert.deepEqual(ids.sort(), PLATFORM_LIST.filter((p) => p.hosts.length).map((p) => p.id).sort());
  const { ACCOUNT_PLATFORMS, PUSH_USES } = await import("../shared/accounts.js");
  const accounts = [...document.querySelectorAll("#account-list [data-id]")].map((el) => el.dataset.id);
  assert.deepEqual(accounts, ACCOUNT_PLATFORMS.filter((p) => p.uses.some((u) => PUSH_USES.includes(u))).map((p) => p.id));
  assert.match($("#accounts .settings-note").textContent, /观猹只检查.*是否存在登录令牌/);
  assert.match($("#about").textContent, /观猹只检查.*是否存在登录令牌/);
  assert.equal($("#agent"), null);
  assert.equal($("#btn-check-update").hidden, true);
  assert.equal(document.querySelectorAll("#inline-platform-list input").length, 5);
  assert.equal($("#inline input:checked"), null);
  assert.deepEqual(messages, []);
  $("#btn-inline-toggle-all").click();
  await tick();
  const all = { instagram: true, xhs: true, x: true, facebook: true, reddit: true };
  assert.deepEqual(storage[inlineKey], all);
  assert.deepEqual(messages.map((m) => m.type), ["inkstream:inline-refresh"]);
  const { cleanCsValue } = await import("../app/backup-schema.js");
  assert.deepEqual(cleanCsValue(inlineKey, { ...all, feishu: true, youtube: true }), all);

  await show("backup");
  assert.match($("#backup-total").textContent, /素材 1 条.*最近删除 1 项/);
  const { createBackup, readBackup } = await import("../app/backup.js");
  const normal = await createBackup();
  assert.equal(normal.meta.counts.collect, 1);
  assert.equal(normal.meta.counts.files, 1);
  assert.equal($("#backup-include-videos").disabled, true);
  $("#backup-include-history").click();
  $("#backup-include-videos").click();
  let exported;
  t.mock.method(URL, "createObjectURL", (blob) => { exported = blob; return "blob:test"; });
  t.mock.method(window.HTMLAnchorElement.prototype, "click", () => {});
  const timeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    const timer = timeout(fn, ms, ...args);
    if (ms === 60000) timer.unref();
    return timer;
  });
  $("#btn-backup-export").click();
  await t.waitFor(() => assert.equal($("#btn-backup-export").disabled, false));
  const backup = await readBackup(exported);
  assert.equal(backup.meta.counts.videos, 1);
  assert.equal(backup.meta.counts.collect, 2);

  await show("cleanup");
  assert.match($("#cleanup-count-collect").textContent, /1 条.*最近删除 1 条/);
  $("#cleanup-btn-collect").click();
  $("#cleanup-confirm").click();
  await tick();
  assert.deepEqual([...docs.keys()], ["article:a"]);
  assert.deepEqual(messages.at(-1), { type: "inkstream:forget-jobs", push: false, collect: true });
  delete storage[inlineKey];
  listeners.forEach((notify) => notify({ [inlineKey]: {} }, "local"));
  assert.equal($("#btn-inline-toggle-all").checked, false);
  await show("backup");
  const file = new File([exported], "backup.zip");
  Object.defineProperty($("#backup-file"), "files", { value: [file] });
  $("#backup-file").dispatchEvent(new window.Event("change"));
  await t.waitFor(() => assert.equal($("#backup-modal").classList.contains("hidden"), false));
  assert.match($("#backup-modal-list").textContent, /素材2 条.*新增 2/);
  assert.equal($("#backup-modal-confirm").disabled, false);
  $("#backup-modal-confirm").click();
  await t.waitFor(() => assert.equal($("#backup-modal").classList.contains("hidden"), true));
  assert.equal($("#btn-inline-toggle-all").checked, true);
  assert.deepEqual(docs.get("collect-index").map((e) => e.id), ["live"]);
  assert.equal(docs.get("collect-trash")[0].entry.id, "gone");
  assert.equal(await docs.get("collect-videos:gone")[0].blob.text(), "video");
  assert.deepEqual(storage[inlineKey], all);
});
