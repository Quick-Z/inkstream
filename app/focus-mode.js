/**
 * 墨川 — 专注模式（P2-4，⌘⇧\ 进入 / 退出；专注模式下 Esc 也能退出）
 *
 * Esc（UI-69）：光标在正文里、没有选中文字、没有任何浮层 / 菜单 / 弹窗 / 块选择时，按一次就退出专注
 * （以前前两次 Esc 会先被块选择吃掉：选中当前块、再取消，第三次才退出）。专注模式下要进块选择用 ⇧↑↓ 或页边拖选。
 * 有浮层、选中了文字或块时照旧先交给它们（规范 §6：输入框失焦 → 关最上层浮层 → 退出块选择 → 退出专注）。
 *
 * 专注模式下隐藏文稿列表、预览和顶栏按钮，顶栏只留保存状态和字数，编辑卡居中；正文栏宽和字号不变（仍是主题效果）。
 * 文稿列表的显示 / 隐藏状态（workspace 的 no-sidebar 等 class）一律不碰，只靠 body.ink-focus 盖住，退出后自然复原。
 *
 * 两个可选项（editor-prefs.js，存 localStorage）：
 *   - 打字机滚动：当前行保持在视口 40% 的高度（输入法组字时不动，组完再滚，避免候选框跳）
 *   - 非当前段落变淡：只在「编辑」模式生效；用一段动态 <style> 按 nth-child 点亮当前块，不往编辑区 DOM 里加任何属性
 */

import { getPref, setPref, onPrefChange } from "./editor-prefs.js";
import { textareaPositions } from "./ta-mirror.js";
import { modalOpen } from "./push-dialog.js";
import { platformKeysIn } from "./keys.js";

const TYPEWRITER_AT = 0.4;

let ctx = null;
let on = false;
let dimStyle = null;
let bar = null;
let composing = false;
let dimRaf = 0;

export function isFocusMode() {
  return on;
}

function syncClasses() {
  document.body.classList.toggle("ink-focus", on);
  document.body.classList.toggle("ink-typewriter", on && getPref("typewriter"));
  document.body.classList.toggle("ink-dim", on && getPref("dim"));
  if (bar) {
    bar.querySelectorAll("[data-pref]").forEach((b) => {
      const v = getPref(b.dataset.pref);
      b.classList.toggle("is-on", v);
      b.setAttribute("aria-pressed", v ? "true" : "false");
    });
  }
  paintDim();
}

/* ---------------- 打字机滚动 ---------------- */

function caretRectRich() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0).cloneRange();
  if (!ctx.rich.contains(range.startContainer)) return null;
  range.collapse(false);
  const rects = range.getClientRects();
  if (rects.length && (rects[0].height || rects[0].width)) return rects[0];
  const node = range.startContainer;
  const el = node.nodeType === 1 ? node : node.parentElement;
  return el && el !== ctx.rich ? el.getBoundingClientRect() : null;
}

function typewriter() {
  if (!on || composing || !getPref("typewriter")) return;
  if (ctx.isRich()) {
    const rect = caretRectRich();
    if (!rect) return;
    const box = ctx.rich.getBoundingClientRect();
    const delta = rect.top - (box.top + box.height * TYPEWRITER_AT);
    if (Math.abs(delta) > 3) ctx.rich.scrollTop += delta;
  } else {
    const ta = ctx.textarea;
    if (document.activeElement !== ta) return;
    const [p] = textareaPositions(ta, [ta.selectionEnd]);
    if (!p) return;
    const top = Math.max(0, p.top - ta.clientHeight * TYPEWRITER_AT);
    if (Math.abs(top - ta.scrollTop) > 3) ta.scrollTop = top;
  }
}

function scheduleTypewriter() {
  if (!on || !getPref("typewriter")) return;
  requestAnimationFrame(typewriter);
}

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Enter", "Backspace", "Delete"]);

/* ---------------- 非当前段落变淡 ---------------- */

function currentBlockIndex() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return -1;
  let node = sel.getRangeAt(0).startContainer;
  if (!ctx.rich.contains(node) || node === ctx.rich) return -1;
  while (node && node.parentNode !== ctx.rich) node = node.parentNode;
  if (!node || node.nodeType !== 1) return -1;
  return Array.prototype.indexOf.call(ctx.rich.children, node);
}

function paintDim() {
  dimRaf = 0;
  if (!dimStyle) return;
  if (!on || !getPref("dim") || !ctx.isRich()) {
    dimStyle.textContent = "";
    return;
  }
  const idx = currentBlockIndex();
  dimStyle.textContent =
    idx < 0 ? "" : `body.ink-focus.ink-dim #${ctx.rich.id} > :not(:nth-child(${idx + 1})) { opacity: 0.3; }`;
}

function scheduleDim() {
  if (!on || dimRaf) return;
  dimRaf = requestAnimationFrame(paintDim);
}

/* ---------------- 开关 ---------------- */

export function enterFocusMode() {
  if (on || !ctx) return;
  on = true;
  syncClasses();
  document.dispatchEvent(new CustomEvent("inkstream:focus-mode", { detail: { on } }));
  scheduleTypewriter();
}

export function exitFocusMode() {
  if (!on) return;
  on = false;
  syncClasses();
  document.dispatchEvent(new CustomEvent("inkstream:focus-mode", { detail: { on } }));
}

export function toggleFocusMode() {
  if (on) exitFocusMode();
  else enterFocusMode();
}

/* 编辑器里会吃 Esc 的浮层：菜单、查找条、链接面板、图注框、提示框选择器、代码语言 / 表格菜单、块菜单、浮条… */
const ESC_OWNERS = [
  "#slash-menu",
  "#theme-menu",
  "#upload-menu",
  "#bubble-bar",
  ".ink-find",
  ".block-menu",
  ".link-pop",
  ".ink-img-caption-pop",
  ".ink-img-select-mask",
  ".callout-pick",
  ".ink-code-menu",
  ".ink-table-menu",
  "[data-menu-keys]"
].join(",");

function shown(el) {
  if (!el || el.hidden || el.classList.contains("hidden") || el.closest("[hidden], .hidden")) return false;
  return el.getClientRects().length > 0;
}

/** 有弹窗、菜单、查找条、面板开着时，Esc 留给它们 */
function overlayOpen() {
  if (modalOpen()) return true;
  return [...document.querySelectorAll(ESC_OWNERS)].some(shown);
}

/** 正文里有块被选中（块选择态，block-select.js 的 data-blocksel）：Esc 先退出块选择 */
function blockSelecting() {
  return !!(ctx && ctx.rich && ctx.rich.querySelector("[data-blocksel]"));
}

/** 光标折叠在正文（或源码框）里、没有选中文字 */
function caretCollapsedInEditor() {
  const active = document.activeElement;
  if (ctx.isRich()) {
    if (active !== ctx.rich) return false;
    const sel = window.getSelection();
    return !sel || !sel.rangeCount || sel.isCollapsed;
  }
  return active === ctx.textarea && ctx.textarea.selectionStart === ctx.textarea.selectionEnd;
}

/**
 * UI-69：捕获阶段先看一眼。光标在正文里、什么浮层都没开时，Esc 直接退出专注，不再落到块选择（它会先选中当前块）。
 */
function onEscCapture(e) {
  if (!on || e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (!caretCollapsedInEditor() || blockSelecting() || overlayOpen()) return;
  e.preventDefault();
  e.stopPropagation();
  exitFocusMode();
}

const ICONS = {
  typewriter:
    '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 8h12"/><path d="M4 12h8"/><path d="M15 10.5v3"/></svg>',
  dim: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 6h12" opacity=".4"/><path d="M4 10h12"/><path d="M4 14h12" opacity=".4"/></svg>'
};

function buildBar(topbar) {
  bar = document.createElement("div");
  bar.className = "ink-focus-bar";
  const pref = (name, label, title) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ink-focus-opt";
    b.dataset.pref = name;
    b.title = title;
    b.innerHTML = `${ICONS[name]}<span>${label}</span>`;
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => setPref(name, !getPref(name)));
    return b;
  };
  const exit = document.createElement("button");
  exit.type = "button";
  exit.className = "btn tiny ink-focus-exit";
  exit.textContent = "退出专注";
  // UI-52 / UI-69：快捷键按平台写；光标在正文里时按一次 Esc 就能退出
  exit.title = platformKeysIn("退出专注模式（Esc 或 ⌘⇧\\）");
  exit.addEventListener("click", exitFocusMode);
  bar.append(
    pref("typewriter", "打字机", "打字机滚动：正在写的那一行停在屏幕偏上的位置"),
    pref("dim", "变淡", "非当前段落变淡（只在「编辑」模式生效）"),
    exit
  );
  topbar.appendChild(bar);
}

/**
 * @param {{rich:HTMLElement, textarea:HTMLTextAreaElement, isRich:()=>boolean, topbar?:HTMLElement}} options
 */
export function initFocusMode(options) {
  if (ctx) return;
  ctx = options;
  if (!ctx.rich.id) ctx.rich.id = "wysiwyg";
  dimStyle = document.createElement("style");
  dimStyle.dataset.inkstream = "focus-dim";
  document.head.appendChild(dimStyle);
  const topbar = ctx.topbar || document.querySelector(".topbar");
  if (topbar) buildBar(topbar);

  [ctx.rich, ctx.textarea].forEach((el) => {
    el.addEventListener("compositionstart", () => {
      composing = true;
    });
    el.addEventListener("compositionend", () => {
      composing = false;
      scheduleTypewriter();
    });
    el.addEventListener("input", (e) => {
      if (!e.isComposing) scheduleTypewriter();
    });
    el.addEventListener("keyup", (e) => {
      if (NAV_KEYS.has(e.key)) scheduleTypewriter();
    });
  });
  document.addEventListener("selectionchange", scheduleDim);
  document.addEventListener("inkstream:doc-changed", scheduleDim);

  // 光标在正文里：捕获阶段一按就退（UI-69），见 onEscCapture
  document.addEventListener("keydown", onEscCapture, true);
  // 其余情况（焦点在页面空白处、块选择刚取消…）：冒泡阶段、且没被别人处理过（preventDefault）才退出，
  // 斜杠菜单、链接面板、块选择的 Esc 优先
  document.addEventListener("keydown", (e) => {
    if (!on || e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (overlayOpen()) return;
    e.preventDefault();
    exitFocusMode();
  });

  onPrefChange((name) => {
    if (name === "typewriter" || name === "dim") {
      syncClasses();
      scheduleTypewriter();
    }
  });
}
