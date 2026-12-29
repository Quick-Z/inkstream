import test from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";
import { mountQuickSearch, searchIndex } from "../app/quick-search.js";
import { isMac } from "../app/keys.js";

test("快速搜索只读索引和视频元信息，按时间排序，单项失败仍能找到其他内容", async () => {
  const reads = [];
  const index = await searchIndex(async key => {
    reads.push(key);
    if (key === "article-index") return [{ id: "a?b", title: "长文", updatedAt: 12 }];
    if (key === "photo-index") throw new Error("读取失败");
    if (key === "video-draft") return { file: { name: "风景.mp4" }, updatedAt: 20 };
    return [{ id: "1", author: "视频作者", title: "落日", collectedAt: 16, cover: "大图" }];
  });
  assert.deepEqual(reads, ["article-index", "photo-index", "collect-index", "video-draft"]);
  assert.equal(index.partial, true);
  assert.deepEqual(index.rows.map(item => item.href), ["video.html", "collect.html?id=1", "editor.html?doc=a%3Fb"]);
  assert.match(index.rows[1].type, /视频作者/);
  assert.equal(index.rows[1].cover, undefined);
});

test("快捷键保留链接编辑，搜索不抢输入法回车、可键盘跳转且尊重弹窗", async () => {
  setupDom();
  const { window } = globalThis;
  document.body.innerHTML = '<header class="topbar"><div class="top-actions"></div></header><textarea></textarea><div class="modal-mask"></div>';
  const dialog = window.HTMLDialogElement.prototype;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; this.dispatchEvent(new window.Event("close")); };
  const text = document.querySelector("textarea");
  const visits = [];
  mountQuickSearch({ here: "editor.html", navigate: page => visits.push(page.key), pages: [
    { key: "plan", href: "index.html#plan", label: "内容计划" },
    { key: "history", href: "index.html#history", label: "推送记录" }
  ] });
  const press = (node, key, props) => node.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...props }));
  const mod = isMac ? { metaKey: true } : { ctrlKey: true };
  assert.ok(press(text, "k", { ...mod, shiftKey: true }));
  document.querySelector(".modal-mask").remove();
  assert.ok(press(text, "k", mod));
  assert.equal(document.querySelector("dialog"), null);
  assert.equal(press(text, "K", { ...mod, shiftKey: true }), false);
  const input = document.querySelector("dialog input");
  assert.equal(input, document.activeElement);
  press(input, "ArrowDown");
  press(input, "Enter", { isComposing: true });
  assert.deepEqual(visits, []);
  press(input, "Enter");
  assert.deepEqual(visits, ["history"]);
  assert.equal(document.querySelector("dialog").open, false);
  document.querySelector('.topbar button[aria-label="全局搜索"]').click();
  assert.equal(document.querySelector("dialog").open, true);
  assert.equal(document.querySelector('[role=option][aria-selected=true] span').textContent, "内容计划");
});
