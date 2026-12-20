import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { CONTENT_PLAN_KEY } from "../shared/content-plan.js";
import { PUSH_HISTORY_KEY } from "../shared/push-history.js";
import { hideToast } from "../app/delete-undo.js";
import { initEditorActions } from "../app/editor-actions.js";

const source = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const $ = (selector) => document.querySelector(selector);
const key = (name, options) => document.activeElement.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", {
  key: name, bubbles: true, cancelable: true, ...options
}));

// 保留编辑器原有的读写、自动建稿和计划表单，只模拟 IndexedDB 和扩展存储。
function memoryDb(docs) {
  function request(result) {
    const req = { result };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  function transaction() {
    const store = {
      get: (id) => request(structuredClone(docs[id])), getAllKeys: () => request(Object.keys(docs)),
      put: (value, id) => { docs[id] = structuredClone(value); }, delete: (id) => { delete docs[id]; }
    };
    const tx = { objectStore: () => store };
    queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
    return tx;
  }
  return { open: () => request({ transaction }) };
}

function page(t, name, docs = {}) {
  const { window } = new JSDOM(source(`${name}.html`), {
    url: `https://local.test/app/${name}.html`, pretendToBeVisual: true, runScripts: "outside-only"
  });
  const data = {};
  const opened = [];
  const chrome = { storage: { local: {
    get: async (id) => ({ [id]: data[id] }), set: async (values) => Object.assign(data, values)
  }, onChanged: { addListener() {} } } };
  window.open = (url) => { opened.push(new URL(url)); return { focus() {} }; };
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  window.HTMLElement.prototype.getClientRects = function () { return this.closest(".hidden,[hidden]") ? [] : [{}]; };
  window.HTMLMediaElement.prototype.load = () => {};
  const globals = { window, chrome, BroadcastChannel: undefined, indexedDB: memoryDb(docs) };
  for (const k of ["document", "history", "location", "localStorage", "Node", "NodeFilter", "MutationObserver", "Element",
    "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "DOMParser", "getComputedStyle", "requestAnimationFrame",
    "cancelAnimationFrame", "Event", "CustomEvent"]) {
    globals[k] = window[k];
  }
  const previous = Object.fromEntries(Object.keys(globals).map((name) => [name, globalThis[name]]));
  Object.assign(globalThis, globals);
  // 手动点击加入计划必须能赶在自动保存、历史快照与预览防抖之前完成。
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  t.after(() => { hideToast(); window.close(); Object.assign(globalThis, previous); });
  if (name === "editor") window.eval(source("vendor/markdown-it.min.js"));
  return { data, docs, opened };
}

async function boot(t, name, docs) {
  const model = page(t, name, docs);
  await import(`../app/${name === "editor" ? "app" : name}.js`);
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await tick();
  return model;
}

function input(selector, text) {
  $(selector).value = text;
  $(selector).dispatchEvent(new Event("input", { bubbles: true }));
}

async function addPlan() {
  $("#btn-add-plan").click();
  await tick();
  assert.ok($(".plan-form"), $("#toast").textContent);
  return $(".plan-form").elements;
}

test("三个编辑器顶栏顺序相同，更多菜单能用键盘打开、跳过禁用项、退出和访问推送记录", async (t) => {
  for (const name of ["editor", "photo", "video"]) await t.test(name, async (t) => {
    const { opened } = page(t, name);
    initEditorActions({ entry: name });
    assert.deepEqual([...document.querySelectorAll(".topbar .top-actions button")].map((el) => el.id),
      ["btn-add-plan", "btn-editor-tools", "btn-push", "btn-settings"]);
    assert.ok($('link[href="editor-actions.css"]') && $('link[href="content-plan.css"]'));
    const button = $("#btn-editor-tools");
    const menu = document.getElementById(button.getAttribute("aria-controls"));
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    items[1].disabled = true;
    button.focus();
    key("ArrowDown");
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(document.activeElement, items[0]);
    key("ArrowDown");
    assert.equal(document.activeElement, items[2]);
    key("Escape");
    assert.equal(document.activeElement, button);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    key("ArrowUp");
    assert.equal(document.activeElement.id, "btn-editor-history");
    document.activeElement.click();
    assert.equal(opened[0].hash, "#history");
    assert.equal(document.activeElement, button);
    assert.ok(menu.classList.contains("hidden"));
    button.click();
    key("Tab");
    assert.ok(menu.classList.contains("hidden"));
  });
});

test("长文首次输入后立即加入计划，关闭后富文本、原选区和导入入口保留", async (t) => {
  const { docs } = await boot(t, "editor");
  assert.ok($(".sidebar-head #btn-upload"));
  assert.equal(document.querySelectorAll("#editor-tools-menu [data-upload]").length, 2);
  const rich = $("#wysiwyg");
  input("#title-input", "海上日出");
  rich.focus();
  rich.innerHTML = "<p>刚写好的正文</p>";
  rich.dispatchEvent(new Event("input", { bubbles: true }));
  const selection = document.getSelection();
  const node = rich.firstChild.firstChild;
  selection.setBaseAndExtent(node, 4, node, 1);
  const fields = await addPlan();
  const id = docs["article-index"][0].id;
  assert.equal(new URL(document.URL).searchParams.get("doc"), id);
  assert.equal(fields.source.value, `article:${id}`);
  assert.equal(fields.title.value, "海上日出");
  assert.equal(docs[`article:${id}`].markdown.trim(), "刚写好的正文");
  selection.removeAllRanges();
  $('.plan-editor [data-id="cancel"]').click();
  await tick();
  assert.equal(document.activeElement, rich);
  assert.equal(selection.anchorOffset, 4);
  assert.equal(selection.focusOffset, 1);
  assert.equal(rich.firstChild.firstChild, node);
  $("#btn-push").click();
  await tick();
  assert.equal($("#push-modal").classList.contains("hidden"), false);
  $("#btn-close-modal").click();
  let picked = "";
  for (const name of ["folder", "file"]) $(`#${name}-input`).addEventListener("click", () => { picked = name; });
  $("#btn-editor-tools").click();
  $('#editor-tools-menu [data-upload="file"]').click();
  assert.equal(picked, "file");
  $("#btn-upload").click();
  $('#upload-menu [data-upload="folder"]').click();
  assert.equal(picked, "folder");
});

test("图文就近加图，计划保存关联当前图文，新建和切换后保留最后一次输入", async (t) => {
  const { docs, data } = await boot(t, "photo");
  let picks = 0;
  $("#image-input").addEventListener("click", () => picks++);
  $(".images-block #btn-add-image").click();
  assert.equal(picks, 1);
  input("#title-input", "蓝调时刻");
  input("#body-input", "刚输入的图文");
  const fields = await addPlan();
  const id = docs["photo-index"][0].id;
  assert.equal(fields.source.value, `photo:${id}`);
  assert.equal(fields.kind.value, "gallery");
  assert.equal(fields.title.value, "蓝调时刻");
  assert.equal(docs[`photo:${id}`].body, "刚输入的图文");
  fields.platform.value = "小红书";
  $('.plan-editor [data-id="save"]').click();
  await tick();
  assert.deepEqual(data[CONTENT_PLAN_KEY].schedules[0].source, { kind: "photo", id });
  assert.equal($("#body-input").value, "刚输入的图文");
  input("#body-input", "新建前的最后一次改动");
  $("#btn-new-photo").click();
  await tick();
  assert.notEqual(new URL(document.URL).searchParams.get("doc"), id);
  $(`#photo-list [data-id="${id}"]`).click();
  await tick();
  assert.equal(new URL(document.URL).searchParams.get("doc"), id);
  assert.equal($("#body-input").value, "新建前的最后一次改动");
});

test("旧视频只带文字，换片确认后按新文件编号关联日程和回执，清空可取消", async (t) => {
  const { data, docs } = await boot(t, "video", {
    "video-draft": { title: "海风", body: "简介", file: { name: "旧.mp4", type: "video/mp4", size: 8 } },
    "video-draft-file": new Blob(["old"])
  });
  const old = await addPlan();
  assert.equal(old.kind.value, "video");
  assert.equal(old.title.value, "海风");
  assert.equal(old.source.value, "");
  key("Enter", { ctrlKey: true });
  assert.ok($("#push-modal").classList.contains("hidden"));
  $('.plan-editor [data-id="cancel"]').click();
  await tick();
  const picker = $("#video-input");
  Object.defineProperty(picker, "files", { value: [new File(["new"], "新.mp4", { type: "video/mp4" })] });
  picker.dispatchEvent(new Event("change"));
  assert.equal(docs["video-draft"].file.name, "旧.mp4");
  $('.confirm-dialog [data-id="ok"]').click();
  await tick();
  const id = docs["video-draft"].file.editId;
  assert.ok(id);
  assert.equal(docs["video-draft"].body, "简介");
  data[PUSH_HISTORY_KEY] = [id, "old", undefined].map((videoId, i) => ({
    id: `job-${i}`, doc: { kind: "video", id: "video-draft", videoId },
    platforms: [{ id: ["douyin_video", "xhs_video", "wechat_video"][i] }], finishedAt: Date.now()
  }));
  input("#title-input", "海风 · 新片");
  const fields = await addPlan();
  assert.equal(fields.title.value, "海风 · 新片");
  assert.equal(fields.source.value, `video:${id}`);
  assert.equal(fields.source.querySelectorAll('[value^="history:"]').length, 1);
  fields.platform.value = "抖音";
  $('.plan-editor [data-id="save"]').click();
  await tick();
  assert.deepEqual(data[CONTENT_PLAN_KEY].schedules[0].source, { kind: "video", id });
  $("#btn-editor-tools").click();
  $("#btn-clear-draft").click();
  $('.confirm-dialog [data-id="cancel"]').click();
  await tick();
  assert.equal(docs["video-draft"].file.editId, id);
  $(".video-card #btn-clear-video").click();
  $('.confirm-dialog [data-id="ok"]').click();
  await tick();
  assert.equal(docs["video-draft"], undefined);
  assert.equal(docs["video-draft-file"], undefined);
  assert.equal(data[CONTENT_PLAN_KEY].schedules.length, 1);
  assert.equal($("#btn-pick-video-2").hidden, false);
});

test("加入计划等待写入时不重复开窗，不误关联切换后的稿件或写入失败的稿件", async (t) => {
  page(t, "photo");
  let id = "p1", dirty = false, count = 0;
  let complete;
  initEditorActions({ entry: "photo", readDraft: () => ({ id, title: "同名" }), pending: () => dirty,
    flush: () => { count++; return new Promise((resolve) => { complete = resolve; }); } });
  $("#btn-add-plan").click();
  $("#btn-add-plan").click();
  id = "p2";
  complete();
  await tick();
  assert.equal(count, 1);
  assert.equal($(".plan-form"), null);
  dirty = true;
  $("#btn-add-plan").click();
  complete();
  await tick();
  assert.equal(count, 2);
  assert.equal($(".plan-form"), null);
  assert.ok(!$("#btn-add-plan").hasAttribute("aria-busy"));
});
