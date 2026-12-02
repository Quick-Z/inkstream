/**
 * 墨川 — 右侧浮动大纲（P1-12）
 *
 * 文中至少 2 个 H1–H4 时，在编辑卡右侧画一列短横线（层级越深越短），悬停展开成标题列表，点击跳转；
 * 当前阅读位置所在的标题加深。编辑卡比 1100px 窄时收成右上角的「目录」按钮，点开同一份列表。
 *
 * - 富文本：只收顶层标题（#wysiwyg 的直接子元素），引用、列表里的不算。
 * - 源码：按行解析，跳过代码围栏；点击后把选区放到 # 行末尾并滚过去。
 * - 订阅 document 的 `inkstream:doc-changed`（app.js 的 render 之后派发），节流 300ms 重算；滚动时 rAF 算高亮。
 * - 大纲只是界面浮层，不进 contenteditable，不影响序列化。设置里可以关掉（editor-prefs.js 的 outline）。
 */

import { getPref, onPrefChange } from "./editor-prefs.js";
import { textareaPositions } from "./ta-mirror.js";
// P2-2 折叠标题 / P2-6 在大纲里拖动整节
import { sectionUnits, unfoldAt } from "./fold.js";
// UI-88：scrollBehavior() 在系统开了「减少动态效果」时返回 auto（直接跳），否则 smooth
import { withBlockHistory, placeUnits, placeCaretInUnit, flashBlock, scrollBehavior } from "./block-ops.js";

const COMPACT_WIDTH = 1100;
const MAX_LABEL = 18;
const MIN_HEADINGS = 2;
const HEADING_TAGS = /^H[1-4]$/;
const ATX = /^ {0,3}(#{1,4})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const ATX_EMPTY = /^ {0,3}(#{1,4})[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

let ctx = null;
let root = null;
let rail = null;
let panel = null;
let list = null;
let toggleBtn = null;
let items = []; // [{level, text, el?, offset?, lineEnd?}]
let sourceTops = null; // 源码模式下各标题行的 y（相对 textarea 内容顶端）
let activeIndex = -1;
let compact = false;
let refreshTimer = null;
let lastRefresh = 0;
let scrollRaf = 0;

/* ---------------- 取标题 ---------------- */

function cleanText(s) {
  return String(s || "")
    .replace(/\u200b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function richHeadings() {
  const out = [];
  [...ctx.rich.children].forEach((el) => {
    if (!HEADING_TAGS.test(el.tagName)) return;
    const text = cleanText(el.textContent);
    if (!text) return;
    out.push({ level: Number(el.tagName[1]), text, el });
  });
  return out;
}

/** 去掉标题文字里的行内 Markdown 符号，只用来显示 */
function plainHeading(text) {
  return cleanText(
    String(text || "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|\+\+|==|~~)(.+?)\1/g, "$2")
      .replace(/(^|[^\\])[*_`]/g, "$1")
      .replace(/\\([\\`*_{}[\]()#+\-.!>~|=])/g, "$1")
  );
}

function sourceHeadings() {
  const value = ctx.textarea.value;
  const out = [];
  let fence = null;
  let pos = 0;
  value.split("\n").forEach((line) => {
    const start = pos;
    pos += line.length + 1;
    const f = line.match(FENCE);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.replace(FENCE, "").trim()) fence = null;
      return;
    }
    if (f) {
      fence = f[1];
      return;
    }
    if (ATX_EMPTY.test(line)) return;
    const m = line.match(ATX);
    if (!m) return;
    const text = plainHeading(m[2]);
    if (!text) return;
    out.push({ level: m[1].length, text, offset: start, lineEnd: start + line.length });
  });
  return out;
}

/* ---------------- 画 ---------------- */

function sameItems(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].level !== b[i].level || a[i].text !== b[i].text) return false;
  }
  return true;
}

function clip(text) {
  const chars = [...text];
  return chars.length > MAX_LABEL ? `${chars.slice(0, MAX_LABEL).join("")}…` : text;
}

function build() {
  rail.innerHTML = "";
  list.innerHTML = "";
  const minLevel = items.reduce((m, it) => Math.min(m, it.level), 6);
  const base = Math.max(2, minLevel);
  items.forEach((it, i) => {
    const dash = document.createElement("span");
    dash.className = "ink-outline-dash";
    dash.dataset.level = String(Math.max(1, it.level - minLevel + 1));
    rail.appendChild(dash);

    const row = document.createElement("button");
    row.type = "button";
    row.className = "ink-outline-item";
    row.dataset.index = String(i);
    row.style.paddingLeft = `${10 + Math.max(0, it.level - base) * 12}px`;
    row.textContent = clip(it.text);
    if (row.textContent !== it.text) row.title = it.text;
    list.appendChild(row);
  });
  paintActive();
}

function paintActive() {
  [...rail.children].forEach((d, i) => d.classList.toggle("is-active", i === activeIndex));
  [...list.children].forEach((r, i) => r.classList.toggle("is-active", i === activeIndex));
}

function scroller() {
  return ctx.isRich() ? ctx.rich : ctx.textarea;
}

/** 大纲贴着正文区的上沿（标题栏、来源条下面） */
function placeRoot() {
  const sc = scroller();
  if (!sc || !root) return;
  const cardBox = ctx.card.getBoundingClientRect();
  const box = sc.getBoundingClientRect();
  root.style.top = `${Math.max(0, box.top - cardBox.top) + 14}px`;
  root.style.maxHeight = `${Math.max(120, box.height - 28)}px`;
}

function updateVisibility() {
  const enabled = getPref("outline");
  const show = enabled && items.length >= MIN_HEADINGS;
  root.hidden = !show;
  root.classList.toggle("is-compact", compact);
  if (!show) closePanel();
}

/* ---------------- 重算 ---------------- */

function refresh() {
  clearTimeout(refreshTimer);
  refreshTimer = null;
  lastRefresh = Date.now();
  if (!ctx) return;
  const next = ctx.isRich() ? richHeadings() : sourceHeadings();
  const changed = !sameItems(items, next);
  items = next;
  sourceTops = null;
  if (changed) build();
  updateVisibility();
  placeRoot();
  computeActive();
}

/** 节流：300ms 内最多算一次，最后一次改动一定会算到 */
function scheduleRefresh() {
  if (refreshTimer) return;
  const wait = Math.max(0, 300 - (Date.now() - lastRefresh));
  refreshTimer = setTimeout(refresh, wait);
}

function headingTops() {
  if (ctx.isRich()) {
    const top = ctx.rich.getBoundingClientRect().top;
    // 折叠起来看不见的标题（P2-2）记 NaN，算当前位置时跳过
    return items.map((it) =>
      it.el && it.el.isConnected ? (it.el.getClientRects().length ? it.el.getBoundingClientRect().top - top : NaN) : Infinity
    );
  }
  if (!sourceTops) sourceTops = textareaPositions(ctx.textarea, items.map((it) => it.offset)).map((p) => p.top);
  return sourceTops.map((y) => y - ctx.textarea.scrollTop);
}

function computeActive() {
  scrollRaf = 0;
  if (!ctx || root.hidden || !items.length) return;
  const sc = scroller();
  const tops = headingTops();
  const line = Math.min(120, sc.clientHeight * 0.3);
  let idx = -1;
  for (let i = 0; i < tops.length; i++) {
    if (Number.isNaN(tops[i])) continue;
    if (tops[i] <= line) idx = i;
    else break;
  }
  // 滚到底了：最后一屏里最靠下的那个标题算当前
  if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) {
    for (let i = tops.length - 1; i > idx; i--) {
      if (tops[i] < sc.clientHeight) {
        idx = i;
        break;
      }
    }
  }
  if (idx === activeIndex) return;
  activeIndex = idx;
  paintActive();
}

function onScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(computeActive);
}

/* ---------------- 跳转 ---------------- */

function jumpTo(index) {
  const it = items[index];
  if (!it) return;
  if (ctx.isRich()) {
    const el = it.el;
    if (!el || !el.isConnected) return;
    const rich = ctx.rich;
    unfoldAt(el); // 标题在折叠区里：先展开再跳
    rich.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const delta = el.getBoundingClientRect().top - rich.getBoundingClientRect().top;
    rich.scrollTo({ top: rich.scrollTop + delta - 16, behavior: scrollBehavior() });
  } else {
    const ta = ctx.textarea;
    const [p] = textareaPositions(ta, [it.offset]);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(it.lineEnd, it.lineEnd);
    const top = Math.max(0, (p ? p.top : 0) - 16);
    ta.scrollTo({ top, behavior: scrollBehavior() });
  }
  activeIndex = index;
  paintActive();
  if (compact) closePanel();
}

/* ---------------- 展开 / 收起（窄屏按钮） ---------------- */

function openPanel() {
  root.classList.add("is-open");
  if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "true");
}

function closePanel() {
  if (!root) return;
  root.classList.remove("is-open");
  if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "false");
}

function measureCompact() {
  const next = ctx.card.getBoundingClientRect().width < COMPACT_WIDTH;
  if (next === compact) return;
  compact = next;
  closePanel();
  updateVisibility();
}

/* ---------------- P2-6：在大纲里拖动整节 ---------------- */

/*
 * 按住大纲里的某个标题拖动：落点线画在行与行之间（不能落进自己这一节），松手后把整节
 * （这个标题到下一个同级或更高级标题之前的所有块，折叠着的也一起）放到目标标题前面 / 文末，只占一步撤销。
 * 富文本走 block-ops 的 placeUnits；源码按行搬（需要 app.js 传 beforeChange / afterSourceChange）。
 */
const DRAG_THRESHOLD = 4;
let press = null; // { index, x, y, id }
let drag = null; // { from, end, to }
let dropLine = null;
let dragJustEnded = false;

/** items 里这一节占的行：[from, end) */
function sectionRange(index) {
  const lv = items[index].level;
  let end = index + 1;
  while (end < items.length && items[end].level > lv) end += 1;
  return end;
}

function rowAt(index) {
  return list.querySelector(`.ink-outline-item[data-index="${index}"]`);
}

/** 指针 y 对应的落点：第 k 行前面（k = items.length 表示最后）；落在自己这一节里返回 -1 */
function dropIndexAt(clientY) {
  const rows = [...list.querySelectorAll(".ink-outline-item")];
  let k = rows.length;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].getBoundingClientRect();
    if (clientY < r.top + r.height / 2) {
      k = i;
      break;
    }
  }
  if (!drag) return -1;
  if (k >= drag.from && k <= drag.end) return -1;
  return k;
}

function showDropLine(k) {
  if (!dropLine) {
    dropLine = document.createElement("div");
    dropLine.className = "ink-outline-drop";
    list.appendChild(dropLine);
  }
  if (k < 0) {
    dropLine.hidden = true;
    return;
  }
  const rows = list.querySelectorAll(".ink-outline-item");
  const ref = rows[Math.min(k, rows.length - 1)];
  if (!ref) {
    dropLine.hidden = true;
    return;
  }
  const y = k < rows.length ? ref.offsetTop - 1 : ref.offsetTop + ref.offsetHeight - 1;
  dropLine.style.top = `${Math.round(y)}px`;
  dropLine.style.left = ref.style.paddingLeft || "10px";
  dropLine.hidden = false;
}

function canDragNow() {
  if (!ctx) return false;
  if (ctx.isRich()) return true;
  return typeof ctx.afterSourceChange === "function";
}

function beginSectionDrag() {
  const from = press.index;
  drag = { from, end: sectionRange(from), to: -1 };
  root.classList.add("is-dragging");
  for (let i = drag.from; i < drag.end; i++) {
    const row = rowAt(i);
    if (row) row.classList.add("is-drag-src");
  }
}

function endSectionDrag(commit) {
  const d = drag;
  drag = null;
  press = null;
  root.classList.remove("is-dragging");
  list.querySelectorAll(".is-drag-src").forEach((r) => r.classList.remove("is-drag-src"));
  if (dropLine) dropLine.hidden = true;
  window.removeEventListener("keydown", onDragKeydown, true);
  if (!d) return;
  dragJustEnded = true;
  setTimeout(() => {
    dragJustEnded = false;
  }, 0);
  if (commit && d.to >= 0) moveSection(d.from, d.to);
}

function onDragKeydown(e) {
  if (e.key !== "Escape" || !drag) return;
  e.preventDefault();
  e.stopPropagation();
  endSectionDrag(false);
}

/** 把第 from 个标题那一节挪到第 to 个标题前面（to = items.length 是文末） */
function moveSection(from, to) {
  const it = items[from];
  if (!it) return;
  if (ctx.isRich()) {
    const head = it.el;
    if (!head || !head.isConnected) return;
    const units = sectionUnits(head);
    const rich = ctx.rich;
    let ref = null;
    let where = "before";
    if (to < items.length) {
      ref = items[to].el;
    } else {
      ref = rich.lastElementChild;
      where = "after";
    }
    if (!ref || !ref.isConnected || units.includes(ref)) return;
    rich.focus({ preventScroll: true });
    let moved = false;
    withBlockHistory(() => {
      const placed = placeUnits(units, ref, where);
      if (!placed.length) return false;
      placeCaretInUnit(head, "end");
      moved = true;
      return true;
    });
    if (!moved) return;
    flashBlock(head);
    const delta = head.getBoundingClientRect().top - rich.getBoundingClientRect().top;
    rich.scrollTo({ top: rich.scrollTop + delta - 16, behavior: scrollBehavior() });
    refresh();
    return;
  }
  // 源码：按行搬
  const ta = ctx.textarea;
  const value = ta.value;
  const endIdx = sectionRange(from);
  const start = it.offset;
  const end = endIdx < items.length ? items[endIdx].offset : value.length;
  if (to >= from && to <= endIdx) return;
  let sec = value.slice(start, end);
  if (!sec.endsWith("\n")) sec += "\n";
  if (!/\n\n$/.test(sec)) sec += "\n";
  const rest = value.slice(0, start) + value.slice(end);
  let pos;
  if (to < items.length) {
    const target = items[to].offset;
    pos = target > start ? target - (end - start) : target;
  } else {
    pos = rest.length;
  }
  let before = rest.slice(0, pos);
  const after = rest.slice(pos);
  if (before && !before.endsWith("\n")) before += "\n";
  if (before && !/\n\n$/.test(before)) before += "\n";
  const out = (before + sec + after).replace(/\n{3,}$/, "\n");
  if (typeof ctx.beforeChange === "function") ctx.beforeChange();
  ta.value = out;
  const headEnd = before.length + sec.indexOf("\n");
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(headEnd, headEnd);
  ctx.afterSourceChange();
  refresh();
  const [p] = textareaPositions(ta, [before.length]);
  ta.scrollTo({ top: Math.max(0, (p ? p.top : 0) - 16), behavior: scrollBehavior() });
}

function initSectionDrag() {
  list.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const row = e.target.closest(".ink-outline-item");
    if (!row || !canDragNow()) return;
    press = { index: Number(row.dataset.index), x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  list.addEventListener("pointermove", (e) => {
    if (!press) return;
    if (!drag) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= DRAG_THRESHOLD) return;
      try {
        list.setPointerCapture(press.id);
      } catch (err) {
        /* 拿不到捕获也能拖，只是移出列表后收不到事件 */
      }
      beginSectionDrag();
      window.addEventListener("keydown", onDragKeydown, true);
    }
    drag.to = dropIndexAt(e.clientY);
    showDropLine(drag.to);
  });
  const finish = (e, commit) => {
    if (!press && !drag) return;
    try {
      if (e && e.pointerId != null && list.hasPointerCapture(e.pointerId)) list.releasePointerCapture(e.pointerId);
    } catch (err) {
      /* 已经释放了 */
    }
    if (!drag) {
      press = null;
      return;
    }
    endSectionDrag(commit);
  };
  list.addEventListener("pointerup", (e) => finish(e, true));
  list.addEventListener("pointercancel", (e) => finish(e, false));
  list.addEventListener("lostpointercapture", (e) => {
    if (drag) finish(e, false);
  });
}

/* ---------------- 入口 ---------------- */

const TOC_ICON =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 5.5h12"/><path d="M7 10h9"/><path d="M7 14.5h9"/></svg>';

/**
 * @param {{card:HTMLElement, rich:HTMLElement, textarea:HTMLTextAreaElement, isRich:()=>boolean}} options
 */
export function initOutline(options) {
  if (ctx) return;
  ctx = options;
  if (!ctx.card || !ctx.rich || !ctx.textarea) return;

  root = document.createElement("nav");
  root.className = "ink-outline";
  root.hidden = true;
  root.setAttribute("aria-label", "文章大纲");

  toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "ink-outline-toggle";
  toggleBtn.title = "目录";
  toggleBtn.setAttribute("aria-expanded", "false");
  toggleBtn.innerHTML = `${TOC_ICON}<span>目录</span>`;

  rail = document.createElement("div");
  rail.className = "ink-outline-rail";
  rail.setAttribute("aria-hidden", "true");

  panel = document.createElement("div");
  panel.className = "ink-outline-panel";
  list = document.createElement("div");
  list.className = "ink-outline-list";
  panel.appendChild(list);

  root.append(toggleBtn, rail, panel);
  ctx.card.appendChild(root);

  // 按下就跳，不抢走编辑区里正在用的选区之外的东西
  list.addEventListener("mousedown", (e) => e.preventDefault());
  initSectionDrag();
  list.addEventListener("click", (e) => {
    if (dragJustEnded) {
      dragJustEnded = false;
      return;
    }
    const row = e.target.closest(".ink-outline-item");
    if (row) jumpTo(Number(row.dataset.index));
  });
  toggleBtn.addEventListener("click", () => {
    if (root.classList.contains("is-open")) closePanel();
    else openPanel();
  });
  document.addEventListener("mousedown", (e) => {
    if (compact && root.classList.contains("is-open") && !root.contains(e.target)) closePanel();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && root.classList.contains("is-open") && compact) closePanel();
  });

  ctx.rich.addEventListener("scroll", onScroll, { passive: true });
  ctx.textarea.addEventListener("scroll", onScroll, { passive: true });
  document.addEventListener("inkstream:doc-changed", scheduleRefresh);
  // 源码框里改了字，render 之前就先排上（render 本身有 120ms 防抖）
  ctx.textarea.addEventListener("input", scheduleRefresh);

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      measureCompact();
      sourceTops = null;
      placeRoot();
      onScroll();
    }).observe(ctx.card);
  } else {
    window.addEventListener("resize", () => {
      measureCompact();
      sourceTops = null;
      placeRoot();
    });
  }

  onPrefChange((name) => {
    if (name === "outline") updateVisibility();
  });

  measureCompact();
  refresh();
}

/** 立即重算（切换模式、打开文稿后想马上更新时用；平时靠 inkstream:doc-changed） */
export function refreshOutline() {
  if (ctx && root) refresh();
}
