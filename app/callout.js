/**
 * 墨川 — 提示框 Callout（P1-4）
 *
 * 编辑区 DOM：blockquote[data-callout=tip][data-callout-title=…][data-callout-label="💡 提示"]
 *   - 底色、圆角来自主题（themes.js 的 calloutTip 等，applyTagStyle 认 data-callout）；
 *   - 图标和标题用 CSS ::before 显示（content: attr(data-callout-label)），不是 DOM 文字，不会被序列化；
 *   - Markdown 是 GitHub Alerts 的写法 `> [!TIP]`（可带自定义标题），解析 / 降级在 shared/md-syntax.js。
 *
 * 这里只管编辑区里的交互：
 *   makeCallout(block, type)   把一块包成提示框（引用里的段落：把整个引用变成提示框）
 *   setCallout / clearCallout  改类型、改标题 / 转回普通引用
 *   calloutMarkerType(head)    引用首段打 `[!tip] ` 时识别类型（app.js 的 applyBlockShortcut 调）
 *   initCallout(hooks)         点提示框的图标区，弹出类型选择器（5 种类型 + 自定义标题 + 转回普通引用）
 *
 * 只动 DOM；历史和同步走 hooks 里的 commitHistory / syncFromRich（一次改动 = 一步撤销）。
 */

import { CALLOUT_TYPES, calloutType, calloutInfo, calloutLabel } from "../shared/md-syntax.js";
import { registerTurnKind } from "./block-ops.js";

export { CALLOUT_TYPES };

const ctx = {
  root: null,
  commitHistory: () => {},
  syncFromRich: () => {},
  applyTagStyle: () => {},
  placeCaretEnd: null,
  toast: () => {}
};

/* ------------------------------------------------------------------ */
/* DOM 操作                                                            */
/* ------------------------------------------------------------------ */

/** 给引用打上提示框属性（类型、标题、显示用的标签），并按主题重新上样式 */
export function setCallout(quote, type, title) {
  if (!quote || quote.tagName !== "BLOCKQUOTE") return null;
  const id = calloutType(type) || calloutType(quote.getAttribute("data-callout")) || "tip";
  quote.setAttribute("data-callout", id);
  const t = title === undefined ? quote.getAttribute("data-callout-title") || "" : String(title || "");
  const clean = t.replace(/\s+/g, " ").trim().slice(0, 40);
  if (clean) quote.setAttribute("data-callout-title", clean);
  else quote.removeAttribute("data-callout-title");
  quote.setAttribute("data-callout-label", calloutLabel(id, clean));
  ctx.applyTagStyle(quote);
  return quote;
}

/** 提示框转回普通引用（内容不动） */
export function clearCallout(quote) {
  if (!quote || quote.tagName !== "BLOCKQUOTE") return null;
  quote.removeAttribute("data-callout");
  quote.removeAttribute("data-callout-title");
  quote.removeAttribute("data-callout-label");
  ctx.applyTagStyle(quote);
  return quote;
}

function placeEnd(el) {
  // 从选择器（焦点在输入框里）回到编辑区时先把焦点还回去
  if (ctx.root && document.activeElement !== ctx.root && ctx.root.contains(el)) ctx.root.focus({ preventScroll: true });
  if (typeof ctx.placeCaretEnd === "function") {
    ctx.placeCaretEnd(el);
    return;
  }
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

/**
 * 把一块变成提示框，返回光标该在的元素（块本身）。
 * - 块在引用里：整个引用变成提示框；
 * - 否则新建 blockquote 把它包起来。列表项要先由调用方提成段落（turnInto 会做）。
 */
export function makeCallout(block, type = "tip") {
  if (!block || !block.isConnected) return null;
  const parent = block.parentElement;
  if (parent && parent.tagName === "BLOCKQUOTE") {
    setCallout(parent, type);
    placeEnd(block);
    return block;
  }
  if (block.tagName === "BLOCKQUOTE") {
    setCallout(block, type);
    const first = block.firstElementChild || block;
    placeEnd(first);
    return first;
  }
  const quote = document.createElement("blockquote");
  block.replaceWith(quote);
  quote.appendChild(block);
  setCallout(quote, type);
  placeEnd(block);
  return block;
}

/** 引用首段开头打的 `[!tip] `（再按空格）→ 类型 id；不是返回 "" */
export function calloutMarkerType(head) {
  const m = /^\[!([a-z]+)\]\s$/i.exec(String(head || "").replace(/\u00a0/g, " "));
  return m ? calloutType(m[1]) : "";
}

/* ------------------------------------------------------------------ */
/* 类型选择器（点提示框的图标区弹出）                                    */
/* ------------------------------------------------------------------ */

let pick = null; // { el, quote, input }

function closePicker() {
  if (!pick) return;
  const { el, input, quote } = pick;
  // 关的时候标题框里还有没提交的改动：照样存下
  commitTitle(quote, input.value);
  el.remove();
  pick = null;
  document.removeEventListener("mousedown", onDocDown, true);
  document.removeEventListener("keydown", onDocKey, true);
  window.removeEventListener("resize", closePicker);
}

function onDocDown(e) {
  if (!pick || pick.el.contains(e.target)) return;
  // 再点同一个提示框的图标区：交给编辑区的捕获处理去关（这里先关掉的话，它会以为没开、又打开一次）
  if (labelHit(e) === pick.quote) return;
  closePicker();
}

function onDocKey(e) {
  if (!pick) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    pick.input.value = pick.quote.getAttribute("data-callout-title") || "";
    const quote = pick.quote;
    closePicker();
    const first = quote.isConnected ? quote.firstElementChild : null;
    if (first) placeEnd(first);
  }
}

/** 一次改动 = 一步撤销 */
function mutate(fn) {
  ctx.commitHistory();
  fn();
  ctx.syncFromRich();
  ctx.commitHistory();
}

function commitTitle(quote, value) {
  if (!quote || !quote.isConnected || !quote.hasAttribute("data-callout")) return;
  const next = String(value || "").replace(/\s+/g, " ").trim().slice(0, 40);
  const cur = quote.getAttribute("data-callout-title") || "";
  if (next === cur) return;
  mutate(() => setCallout(quote, undefined, next));
}

function renderTypes(box, quote) {
  const cur = calloutType(quote.getAttribute("data-callout")) || "tip";
  box.querySelectorAll("[data-type]").forEach((btn) => {
    const on = btn.dataset.type === cur;
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
  if (pick) pick.input.placeholder = calloutInfo(cur).label;
}

function openPicker(quote) {
  closePicker();
  const el = document.createElement("div");
  el.className = "callout-pick";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "提示框类型");
  const types = document.createElement("div");
  types.className = "callout-pick-types";
  CALLOUT_TYPES.forEach((t) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "callout-pick-type";
    btn.dataset.type = t.id;
    btn.innerHTML = `<span class="callout-pick-emoji" aria-hidden="true">${t.emoji}</span><span>${t.label}</span>`;
    btn.title = `${t.label}（[!${t.id.toUpperCase()}]）`;
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", () => {
      if (!quote.isConnected) return closePicker();
      if (quote.getAttribute("data-callout") === t.id) return;
      mutate(() => setCallout(quote, t.id));
      renderTypes(el, quote);
    });
    types.appendChild(btn);
  });
  el.appendChild(types);

  const field = document.createElement("label");
  field.className = "callout-pick-field";
  const cap = document.createElement("span");
  cap.textContent = "标题";
  const input = document.createElement("input");
  input.type = "text";
  input.maxLength = 40;
  input.spellcheck = false;
  input.value = quote.getAttribute("data-callout-title") || "";
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      commitTitle(quote, input.value);
      closePicker();
      const first = quote.isConnected ? quote.firstElementChild : null;
      if (first) placeEnd(first);
    }
  });
  input.addEventListener("change", () => commitTitle(quote, input.value));
  field.append(cap, input);
  el.appendChild(field);

  const foot = document.createElement("div");
  foot.className = "callout-pick-foot";
  const note = document.createElement("span");
  note.className = "callout-pick-note";
  note.textContent = "留空用默认标题";
  const plain = document.createElement("button");
  plain.type = "button";
  plain.className = "callout-pick-plain";
  plain.textContent = "转回普通引用";
  plain.addEventListener("mousedown", (e) => e.preventDefault());
  plain.addEventListener("click", () => {
    const q = quote;
    pick.input.value = q.getAttribute("data-callout-title") || ""; // 别把半截标题写回去
    closePicker();
    if (!q.isConnected) return;
    mutate(() => clearCallout(q));
    const first = q.firstElementChild;
    if (first) placeEnd(first);
  });
  foot.append(note, plain);
  el.appendChild(foot);

  document.body.appendChild(el);
  pick = { el, quote, input };
  renderTypes(el, quote);

  // 贴在提示框标签下面；放不下就翻到上面
  const r = quote.getBoundingClientRect();
  const w = el.offsetWidth || 300;
  const h = el.offsetHeight || 150;
  const left = Math.min(Math.max(12, r.left + 8), window.innerWidth - w - 12);
  let top = r.top + 36;
  if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;

  document.addEventListener("mousedown", onDocDown, true);
  document.addEventListener("keydown", onDocKey, true);
  window.addEventListener("resize", closePicker);
}

/** 点在提示框的图标 / 标题那一行（::before 在第一块上面，事件目标是 blockquote 本身） */
function labelHit(e) {
  const quote = e.target;
  if (!quote || quote.tagName !== "BLOCKQUOTE" || !quote.hasAttribute("data-callout")) return null;
  if (!ctx.root || !ctx.root.contains(quote)) return null;
  const first = quote.firstElementChild;
  const limit = first ? first.getBoundingClientRect().top : quote.getBoundingClientRect().top + 30;
  return e.clientY < limit ? quote : null;
}

/**
 * hooks：{ root, commitHistory, syncFromRich, applyTagStyle, placeCaretEnd, toast }
 * 编辑区 mousedown 走捕获阶段，抢在块手柄、块选择这些处理之前。
 */
export function initCallout(hooks = {}) {
  Object.keys(hooks).forEach((k) => {
    if (hooks[k] !== undefined) ctx[k] = hooks[k];
  });
  // ⌘⌥9、块菜单「转换成 → 提示框」从此可用（block-ops.js 的转换类型登记）
  registerTurnKind("callout");
  if (!ctx.root || ctx.root.__inkCallout) return;
  ctx.root.__inkCallout = true;
  ctx.root.addEventListener(
    "mousedown",
    (e) => {
      if (e.button !== 0) return;
      const quote = labelHit(e);
      if (!quote) return;
      e.preventDefault();
      e.stopPropagation();
      if (pick && pick.quote === quote) return closePicker();
      openPicker(quote);
    },
    true
  );
  ctx.root.addEventListener("scroll", closePicker, { passive: true });
}

export function closeCalloutPicker() {
  closePicker();
}
