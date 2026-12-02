/**
 * 墨川 — 块选择态（P1-1）与浮条上的「转换成」下拉（P1-3）
 *
 * 块选择（只在富文本模式）
 *   进入：编辑中没有浮层时按 Esc（有文字选区且浮条开着时，第一次 Esc 先收起浮条）；从左右留白按下拖动画框；
 *         ⌘⇧点击（Windows：Ctrl+Shift+点击）加选 / 减选；块选中态下 ⇧点击连选；标题块菜单里的「选中本节」。
 *   反馈：所选的块加 data-blocksel（登记进 block-ops 的 TEMP_ATTRS：复制块 / 导出时会被剥掉，序列化器也不认）；
 *         DOM 选区清空，焦点移到 .editor-card 里一个不可编辑的 focus sink，输入法不会往正文里写字；
 *         顶栏字数经 `inkstream:selection-words` 显示「已选 n 字」，块菜单底部显示「已选 n 块 · n 字」。
 *   按键（focus sink 上）：↑↓ 换块、⇧↑↓ 扩大 / 缩小、↩ 回到编辑（第一块末尾）、Esc 取消、⌫ / Delete 删除、
 *         ⌘C / ⌘X 复制剪切（Markdown + 带主题的 HTML，同 P1-2）、⌘V 粘到最后一块之后、⌘D 复制块、⌘⇧↑↓ 整组移动、
 *         ⌘⌥0–9 整组转换、⌘/ 块菜单、Tab / ⇧Tab 列表项整组缩进、⌘A 全选、⌘Z / ⇧⌘Z 撤销重做。
 *         打别的字：退出选中态，光标放到最后一块末尾（不删内容，这个字不写进去）；输入法拼字的按键直接吞掉。
 *   退出：点进正文、点编辑区以外、焦点去了别处（查找条、标题框、弹窗）、renderRich（撤销 / 换主题 / 跨窗口同步）。
 *         撤销快照里带着所选的块（block-ops 的 captureCaret），撤销批量操作后会重新选中原来那几块。
 *
 * 浮条「转换成」（P1-3）：buildBubble 里调 mountBubbleTurn(bar)，最左边放「正文 ▾」；
 *   下拉就是块菜单里「转换成」那一组（block-menu.js 的 turnMenuEntries），作用于选区覆盖到的所有顶层块和列表项，
 *   转完把文字选区放回去，浮条按新位置重新弹出。
 *   键盘（UI-39）：下拉开着时焦点留在编辑区（挪走焦点浮条就收了，文字选区也会丢），所以按「输入式菜单」处理：
 *   ↑↓ / Home / End 移动高亮并拦住默认行为（不再把选区弄丢），Enter / Tab 确认，Esc 关闭；
 *   编辑区上挂 aria-controls / aria-activedescendant 指向高亮行。别的键照旧先关下拉再交给编辑区。
 *   按钮名字和块菜单同一套（block-labels.js 的 KIND_LABEL，UI-53）。
 *
 * 接入：app.js 在 initEditorEnhancements 里调用 initBlockSelect({ root, isRich, undo, redo, indent, outdent,
 *   copyBlocks, images, applyTagStyle, bubbleBar, hideBubble, updateBubble, closeSlash, toast })；
 *   renderRich 开头调 resetBlockSelection()；onRichKeydown 的 Esc 交给 blockSelectEsc(e)；
 *   编辑区 mousedown 先交给 blockSelectMouseDown(e)；全局 ⌘/ 先问 openBlockSelectionMenu()。
 *
 * 对外事件：document 上的 `inkstream:block-selection`（detail: { count }，0 表示退出）。
 */

import { markdownFromEditor } from "./richtext.js";
import {
  TEMP_ATTRS,
  blockKeyAction,
  blockKind,
  blocksOf,
  canTurnInto,
  caretUnit,
  cloneUnitsForExport,
  deleteBlocks,
  isListEl,
  orderUnits,
  placeCaretIn,
  placeCaretInUnit,
  pointAtIndex,
  runBlockCommand,
  setBlockSelectionProvider,
  shakeBlock,
  textIndexIn,
  topBlockOf,
  unitOf,
  withBlockHistory
} from "./block-ops.js";
import {
  CHECK_SVG,
  closeBlockMenu,
  isBlockMenuOpen,
  openBlockMenu,
  registerBlockMenuEntry,
  turnMenuEntries
} from "./block-menu.js";
import { KIND_LABEL } from "./block-labels.js";
import { isMac, keyFor, keyLabel, platformKeysIn } from "./keys.js";
// P2-2：↑↓ / ⇧↑↓ 跳过折叠起来的块；删除已折叠的标题先问要不要连同折叠内容（和块菜单、拖动一致）
import { isFoldHidden, withFoldedUnits } from "./fold.js";

const SEL_ATTR = "data-blocksel";
const DRAG_THRESHOLD = 4;
const EDGE = 40;
const MODIFIER_KEYS = new Set(["Shift", "Meta", "Control", "Alt", "CapsLock", "Fn", "OS"]);

const ctx = {
  root: null,
  isRich: () => true,
  undo: () => {},
  redo: () => {},
  indent: null,
  outdent: null,
  copyBlocks: null,
  images: () => [],
  applyTagStyle: () => {},
  bubbleBar: null,
  hideBubble: () => {},
  updateBubble: () => {},
  closeSlash: () => {},
  toast: () => {}
};

const st = {
  units: [], // 所选的块（block-ops 的块单位，文档顺序，不含被父项包住的子项）
  anchor: null, // ⇧↑↓ 的起点
  head: null, // ⇧↑↓ 的活动端
  sink: null,
  capture: null, // P1-3：转换时把 block-ops 想设的块选择截下来，不进入块选择态
  wordsRaf: 0,
  swallowEscUp: false
};

let marquee = null;
let turnMenu = null;

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const isEl = (n) => !!n && n.nodeType === Node.ELEMENT_NODE;

function isRich() {
  const root = ctx.root;
  if (!root || !root.isConnected || root.classList.contains("hidden")) return false;
  return !!ctx.isRich();
}

function inRoot(el) {
  return !!ctx.root && !!el && el !== ctx.root && ctx.root.contains(el);
}

function sameList(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** 平台主键：Mac 是 ⌘，Windows / Linux 是 Ctrl */
function primaryMod(e) {
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

function normKind(kind) {
  return kind === "h5" || kind === "h6" ? "h4" : kind;
}

/** 块在编辑区内容坐标里「自己那一段」的上下边：列表项不含子列表 */
function ownExtent(unit, rb, scrollTop) {
  const r = unit.getBoundingClientRect();
  let bottom = r.bottom;
  if (unit.tagName === "LI") {
    const sub = [...unit.children].find(isListEl);
    if (sub) bottom = Math.max(r.top + 1, sub.getBoundingClientRect().top);
  }
  return { top: r.top - rb.top + scrollTop, bottom: bottom - rb.top + scrollTop };
}

/** 屏幕 y 处的块（和块手柄同一套找法：最后一个上边在 y 之上的块，空隙按就近） */
function unitAtClientY(clientY) {
  const root = ctx.root;
  const rb = root.getBoundingClientRect();
  const list = blocksOf(root)
    .map((unit) => ({ unit, r: unit.getBoundingClientRect() }))
    .filter((it) => it.r.height > 0 || it.unit.tagName === "HR");
  if (!list.length) return null;
  let idx = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].r.top <= clientY) idx = i;
    else break;
  }
  if (idx < 0) return list[0].unit;
  let it = list[idx];
  const next = list[idx + 1];
  if (next && clientY > it.r.bottom && next.r.top - clientY < clientY - it.r.bottom) it = next;
  return clientY > rb.bottom ? null : it.unit;
}

/** 鼠标事件对应的块：点在块里就是它，点在留白里按 y 找 */
function unitFromEvent(e) {
  const t = e.target;
  if (isEl(t) && inRoot(t)) return unitOf(t);
  return unitAtClientY(e.clientY);
}

/** 只滚编辑区、只滚最少的距离，把块带进视口 */
function reveal(unit) {
  const root = ctx.root;
  if (!root || !unit || !unit.isConnected) return;
  const rb = root.getBoundingClientRect();
  const r = unit.getBoundingClientRect();
  const m = Math.min(24, rb.height / 4);
  if (r.top < rb.top + m) root.scrollTop -= rb.top + m - r.top;
  else if (r.bottom > rb.bottom - m) root.scrollTop += Math.min(r.bottom - (rb.bottom - m), r.top - (rb.top + m));
}

/* ------------------------------------------------------------------ */
/* 选择状态                                                            */
/* ------------------------------------------------------------------ */

/** 现在所选的块（顺手剔掉已经不在编辑区里的） */
function liveUnits() {
  if (!st.units.length) return st.units;
  const kept = st.units.filter((u) => u.isConnected && inRoot(u));
  if (kept.length !== st.units.length) {
    st.units = kept;
    if (!kept.length) deactivate();
  }
  return st.units;
}

export function isBlockSelecting() {
  return liveUnits().length > 0;
}

export function blockSelectionUnits() {
  return [...liveUnits()];
}

function paintMarks(units) {
  const root = ctx.root;
  if (!root) return;
  const keep = new Set(units);
  root.querySelectorAll(`[${SEL_ATTR}]`).forEach((el) => {
    if (!keep.has(el)) el.removeAttribute(SEL_ATTR);
  });
  units.forEach((u) => {
    if (!u.hasAttribute(SEL_ATTR)) u.setAttribute(SEL_ATTR, "");
  });
}

function emit() {
  const count = st.units.length;
  document.dispatchEvent(new CustomEvent("inkstream:block-selection", { detail: { count } }));
  if (st.wordsRaf) cancelAnimationFrame(st.wordsRaf);
  st.wordsRaf = requestAnimationFrame(() => {
    st.wordsRaf = 0;
    let detail = null;
    const units = liveUnits();
    if (units.length) {
      try {
        detail = { markdown: markdownFromEditor(cloneUnitsForExport(units), ctx.images() || [], "internal") };
      } catch (e) {
        detail = null;
      }
    }
    document.dispatchEvent(new CustomEvent("inkstream:selection-words", { detail }));
  });
}

function focusSink() {
  const sink = st.sink;
  if (!sink) return;
  const sel = window.getSelection();
  if (sel && sel.rangeCount) sel.removeAllRanges();
  if (document.activeElement !== sink) sink.focus({ preventScroll: true });
}

/**
 * 选中一组块（进入 / 更新块选择态）。opts.anchor / opts.head：⇧↑↓ 的两端；opts.focus = false 时不动焦点（框选中途）。
 */
export function selectBlocks(units, opts = {}) {
  if (!isRich()) return false;
  const list = orderUnits((units || []).filter(inRoot));
  if (!list.length) {
    clearBlockSelection();
    return false;
  }
  const was = st.units.length;
  st.units = list;
  const inList = (el) => !!el && list.some((u) => u === el || u.contains(el));
  st.anchor = opts.anchor && inList(opts.anchor) ? opts.anchor : inList(st.anchor) ? st.anchor : list[0];
  st.head = opts.head && inList(opts.head) ? opts.head : inList(st.head) ? st.head : list[list.length - 1];
  paintMarks(list);
  if (!was) {
    ctx.hideBubble();
    ctx.closeSlash();
    closeTurnMenu();
  }
  if (opts.focus !== false) focusSink();
  emit();
  return true;
}

/** 清掉标记，不动焦点 */
function deactivate() {
  st.units = [];
  st.anchor = null;
  st.head = null;
  paintMarks([]);
  emit();
}

/**
 * 退出块选择态。opts.caret："first" / "last" 把光标放回第一 / 最后一块的末尾（焦点回编辑区）；
 * opts.blur：焦点从 focus sink 上拿走（第二次 Esc 之后谁都不聚焦，再按 Esc 才轮到专注模式等外层）。
 */
export function clearBlockSelection(opts = {}) {
  const units = st.units.filter((u) => u.isConnected);
  const had = st.units.length > 0;
  if (had) deactivate();
  if (opts.caret && units.length) {
    const order = opts.caret === "last" ? [...units].reverse() : units;
    ctx.root.focus({ preventScroll: true });
    if (!order.some((u) => placeCaretInUnit(u, "end"))) placeNear(order[0]);
  } else if (opts.blur && st.sink && document.activeElement === st.sink) {
    st.sink.blur();
  }
  return had;
}

/** 图片 / 分隔线放不了光标：放到后面（没有就前面）最近能放的块里 */
function placeNear(unit) {
  const all = blocksOf();
  const i = all.indexOf(unit);
  for (let j = i + 1; j < all.length; j++) if (placeCaretInUnit(all[j], "start")) return true;
  for (let j = i - 1; j >= 0; j--) if (placeCaretInUnit(all[j], "end")) return true;
  return false;
}

/** renderRich 之前调用：DOM 要整篇换掉，选择悄悄作废（撤销之后由 block-ops 按快照重新选中） */
export function resetBlockSelection() {
  if (!st.units.length) return;
  st.units = [];
  st.anchor = null;
  st.head = null;
  if (ctx.root) ctx.root.querySelectorAll(`[${SEL_ATTR}]`).forEach((el) => el.removeAttribute(SEL_ATTR));
  emit();
}

/* ------------------------------------------------------------------ */
/* 进入：Esc                                                           */
/* ------------------------------------------------------------------ */

/** 文字选区覆盖到的块单位（文档顺序）；选区终点刚好落在下一块开头时不算那一块 */
export function unitsInRange(range) {
  if (!range || !ctx.root) return [];
  const all = blocksOf();
  const sNode = isEl(range.startContainer) && range.startContainer.childNodes.length
    ? range.startContainer.childNodes[Math.min(range.startOffset, range.startContainer.childNodes.length - 1)]
    : range.startContainer;
  const eNode = isEl(range.endContainer) && range.endContainer.childNodes.length && range.endOffset > 0
    ? range.endContainer.childNodes[range.endOffset - 1]
    : range.endContainer;
  const s = unitOf(sNode);
  let e = unitOf(eNode);
  if (!s) return [];
  if (!e) e = s;
  let si = all.indexOf(s);
  let ei = all.indexOf(e);
  if (si < 0 || ei < 0) return [s];
  if (ei > si && !range.collapsed && e.contains(range.endContainer) && textIndexIn(e, range.endContainer, range.endOffset) === 0) {
    ei -= 1;
  }
  if (ei < si) [si, ei] = [ei, si];
  return orderUnits(all.slice(si, ei + 1));
}

/**
 * onRichKeydown 里没有斜杠菜单时的 Esc。处理了返回 true。
 *   - 浮条开着（有文字选区）：先收起浮条，文字选区留着
 *   - 否则选中光标所在的块；有跨块的文字选区时选中覆盖到的所有块
 */
export function blockSelectEsc(e) {
  if (!e || e.key !== "Escape" || e.isComposing || e.keyCode === 229) return false;
  if (!isRich() || isBlockMenuOpen()) return false;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  const sel = window.getSelection();
  const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  if (!range || !ctx.root.contains(range.startContainer)) return false;
  const bar = ctx.bubbleBar;
  if (!range.collapsed && bar && !bar.classList.contains("hidden")) {
    e.preventDefault();
    ctx.hideBubble();
    closeTurnMenu();
    st.swallowEscUp = true; // 编辑区 keyup 会按选区重新弹出浮条：这一下 keyup 吞掉
    return true;
  }
  const units = range.collapsed ? [caretUnit()].filter(Boolean) : unitsInRange(range);
  if (!units.length) return false;
  e.preventDefault();
  const head = units[units.length - 1];
  selectBlocks(units, { anchor: units[0], head });
  reveal(head);
  return true;
}

/* ------------------------------------------------------------------ */
/* 鼠标：⇧点击 / ⌘⇧点击 / 点进正文 / 页边框选                          */
/* ------------------------------------------------------------------ */

/** 编辑区内容列的左右边（屏幕坐标） */
function contentColumn() {
  const root = ctx.root;
  const rb = root.getBoundingClientRect();
  const cs = getComputedStyle(root);
  const left = rb.left + root.clientLeft + (parseFloat(cs.paddingLeft) || 0);
  const right = rb.left + root.clientLeft + root.clientWidth - (parseFloat(cs.paddingRight) || 0);
  return { rb, left, right };
}

/**
 * 编辑区 mousedown，app.js 在自己的处理之前先调这里。返回 true 表示已经处理（调用方直接 return）。
 */
export function blockSelectMouseDown(e) {
  if (!e || e.button !== 0 || !isRich()) return false;
  const root = ctx.root;
  const active = isBlockSelecting();

  // ⌘⇧点击：单独加选 / 减选
  if (e.shiftKey && primaryMod(e) && !e.altKey) {
    const unit = unitFromEvent(e);
    if (!unit) return false;
    e.preventDefault();
    const cur = active ? liveUnits() : [];
    const has = cur.includes(unit);
    const next = has ? cur.filter((u) => u !== unit) : [...cur, unit];
    if (!next.length) clearBlockSelection({ blur: true });
    else selectBlocks(next, { anchor: has ? null : unit, head: has ? null : unit });
    return true;
  }

  // 块选中态下 ⇧点击：从起点连选到这一块
  if (active && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const unit = unitFromEvent(e);
    if (!unit) return false;
    e.preventDefault();
    const all = blocksOf();
    const a = all.indexOf(st.anchor || st.units[0]);
    const b = all.indexOf(unit);
    if (a < 0 || b < 0) return true;
    selectBlocks(all.slice(Math.min(a, b), Math.max(a, b) + 1), { anchor: all[a], head: unit });
    return true;
  }

  // 点进正文：退出块选择，光标照常落下
  if (active) clearBlockSelection();

  // 左右留白按下：先照常放光标（E6），拖动超过 4px 才开始框选
  if (e.target === root && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const { rb, left, right } = contentColumn();
    const onScrollbar = e.clientX > rb.left + root.clientLeft + root.clientWidth;
    if (!onScrollbar && (e.clientX < left - 2 || e.clientX > right + 2)) armMarquee(e);
  }
  return false;
}

function armMarquee(e) {
  endMarquee();
  const root = ctx.root;
  const rb = root.getBoundingClientRect();
  marquee = {
    x0: e.clientX,
    y0: e.clientY - rb.top + root.scrollTop,
    sx: e.clientX,
    sy: e.clientY,
    x: e.clientX,
    y: e.clientY,
    started: false,
    el: null,
    raf: 0,
    scrollRaf: 0
  };
  document.addEventListener("mousemove", onMarqueeMove, true);
  document.addEventListener("mouseup", onMarqueeUp, true);
  window.addEventListener("keydown", onMarqueeKey, true);
  window.addEventListener("blur", cancelMarquee);
}

function onMarqueeMove(e) {
  const m = marquee;
  if (!m) return;
  m.x = e.clientX;
  m.y = e.clientY;
  if (!m.started) {
    if (Math.hypot(m.x - m.sx, m.y - m.sy) < DRAG_THRESHOLD) return;
    startMarquee();
  }
  e.preventDefault();
  scheduleMarquee();
}

function startMarquee() {
  const m = marquee;
  m.started = true;
  ctx.hideBubble();
  ctx.closeSlash();
  closeTurnMenu();
  if (isBlockMenuOpen()) closeBlockMenu({ restore: false });
  const el = document.createElement("div");
  el.className = "ink-blocksel-marquee";
  document.body.appendChild(el);
  m.el = el;
  document.body.classList.add("ink-blocksel-dragging");
  focusSink();
  m.scrollRaf = requestAnimationFrame(marqueeScrollTick);
}

function scheduleMarquee() {
  const m = marquee;
  if (!m || m.raf) return;
  m.raf = requestAnimationFrame(() => {
    if (!marquee) return;
    marquee.raf = 0;
    updateMarquee();
  });
}

function updateMarquee() {
  const m = marquee;
  if (!m || !m.started) return;
  const root = ctx.root;
  const rb = root.getBoundingClientRect();
  const st0 = root.scrollTop;
  const yNow = Math.min(Math.max(m.y, rb.top), rb.bottom) - rb.top + st0;
  const top = Math.min(m.y0, yNow);
  const bottom = Math.max(m.y0, yNow);
  // 画框（夹在编辑区以内）
  const vt = Math.max(rb.top, rb.top + top - st0);
  const vb = Math.min(rb.bottom, rb.top + bottom - st0);
  const left = Math.max(rb.left, Math.min(m.x0, m.x));
  const right = Math.min(rb.right, Math.max(m.x0, m.x));
  m.el.style.transform = `translate(${Math.round(left)}px, ${Math.round(vt)}px)`;
  m.el.style.width = `${Math.max(1, Math.round(right - left))}px`;
  m.el.style.height = `${Math.max(1, Math.round(vb - vt))}px`;
  // 框的上下范围碰到的块整块选中
  const hits = blocksOf(root).filter((u) => {
    const ex = ownExtent(u, rb, st0);
    return ex.bottom >= top && ex.top <= bottom && (ex.bottom > ex.top || u.tagName === "HR");
  });
  if (hits.length) {
    const ordered = orderUnits(hits);
    if (!sameList(ordered, st.units)) {
      const head = m.y >= m.sy ? hits[hits.length - 1] : hits[0];
      const anchor = m.y >= m.sy ? hits[0] : hits[hits.length - 1];
      selectBlocks(ordered, { anchor, head, focus: false });
    }
  } else if (st.units.length) {
    deactivate();
  }
}

function marqueeScrollTick() {
  const m = marquee;
  if (!m || !m.started) return;
  const root = ctx.root;
  const rb = root.getBoundingClientRect();
  let dy = 0;
  if (m.y < rb.top + EDGE) dy = -speed((rb.top + EDGE - m.y) / EDGE);
  else if (m.y > rb.bottom - EDGE) dy = speed((m.y - (rb.bottom - EDGE)) / EDGE);
  if (dy) {
    const before = root.scrollTop;
    root.scrollTop = before + dy;
    if (root.scrollTop !== before) updateMarquee();
  }
  m.scrollRaf = requestAnimationFrame(marqueeScrollTick);
}

function speed(f) {
  const k = Math.min(1, Math.max(0, f));
  return Math.round(2 + k * k * 24);
}

function onMarqueeKey(e) {
  if (!marquee || e.key !== "Escape") return;
  e.preventDefault();
  e.stopPropagation();
  cancelMarquee();
}

function onMarqueeUp(e) {
  const m = marquee;
  if (!m) return;
  if (m.started) {
    m.x = e.clientX;
    m.y = e.clientY;
    updateMarquee();
    e.preventDefault();
  }
  const started = m.started;
  endMarquee();
  if (!started) return;
  if (isBlockSelecting()) {
    focusSink();
    if (st.head) reveal(st.head);
  } else {
    ctx.root.focus({ preventScroll: true });
  }
}

function cancelMarquee() {
  const started = marquee && marquee.started;
  endMarquee();
  if (started) clearBlockSelection({ blur: true });
}

function endMarquee() {
  const m = marquee;
  if (!m) return;
  marquee = null;
  if (m.raf) cancelAnimationFrame(m.raf);
  if (m.scrollRaf) cancelAnimationFrame(m.scrollRaf);
  if (m.el) m.el.remove();
  document.body.classList.remove("ink-blocksel-dragging");
  document.removeEventListener("mousemove", onMarqueeMove, true);
  document.removeEventListener("mouseup", onMarqueeUp, true);
  window.removeEventListener("keydown", onMarqueeKey, true);
  window.removeEventListener("blur", cancelMarquee);
}

/** 编辑区外按下：块手柄（对着已选的块）和块菜单不算，其他地方都退出块选择 */
function onDocMouseDown(e) {
  if (!st.units.length || !isEl(e.target)) return;
  const t = e.target;
  if (st.sink && st.sink.contains(t)) return;
  if (ctx.root && ctx.root.contains(t)) return; // 编辑区里的由 blockSelectMouseDown 处理
  if (t.closest(".block-menu")) return;
  if (t.closest(".bg-grip")) {
    // ⋮⋮ 对着的是已选的块：块菜单 / 拖拽作用于整组，选择留着
    const r = t.closest(".bg-grip").getBoundingClientRect();
    const unit = unitAtClientY(r.top + r.height / 2);
    if (unit && liveUnits().includes(unit)) return;
  }
  // 焦点也从 sink 上拿走：点的地方能聚焦就聚焦到那里，不能就落到 body
  clearBlockSelection({ blur: true });
}

/* ------------------------------------------------------------------ */
/* 键盘（focus sink 上）                                               */
/* ------------------------------------------------------------------ */

function onSinkKeydown(e) {
  if (!isBlockSelecting()) {
    // 选择已经没了（比如块被别处删掉）：↩ / 打字把焦点还给编辑区
    if (!MODIFIER_KEYS.has(e.key) && !e.metaKey && !e.ctrlKey && ctx.root) {
      if (e.key === "Escape") return;
      e.preventDefault();
      ctx.root.focus({ preventScroll: true });
    }
    return;
  }
  if (MODIFIER_KEYS.has(e.key)) return;
  const handled = handleKey(e);
  if (handled) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/** 块选中态下的按键；处理了返回 true（调用方负责 preventDefault / stopPropagation） */
function handleKey(e) {
  const units = liveUnits();
  if (!units.length) return false;
  const mod = primaryMod(e);
  const key = e.key;

  // 输入法拼字：直接吞掉，不进入任何块
  if (e.isComposing || e.keyCode === 229 || key === "Process") return true;

  if (key === "Escape") {
    clearBlockSelection({ blur: true });
    return true;
  }

  // ⌘/：块菜单（其他时候 ⌘/ 仍是编辑 / 源码切换）
  if ((e.metaKey || e.ctrlKey) && !e.altKey && (key === "/" || e.code === "Slash")) {
    openBlockSelectionMenu();
    return true;
  }

  // ⌘⇧↑↓ 整组移动、⌘D 复制块、⌘⌥0–9 整组转换
  const act = blockKeyAction(e);
  if (act) {
    if (act.type === "turn") turnSelected(act.key, { toggle: true });
    else runBlockCommand(act, { units, selected: true });
    return true;
  }

  if (mod && !e.altKey) {
    const k = String(key).toLowerCase();
    if (k === "z" && !e.shiftKey) {
      ctx.undo();
      return true;
    }
    if ((k === "z" && e.shiftKey) || (k === "y" && !e.shiftKey)) {
      ctx.redo();
      return true;
    }
    if (k === "a" && !e.shiftKey) {
      selectBlocks(blocksOf(), { anchor: null, head: null });
      const all = liveUnits();
      st.anchor = all[0];
      st.head = all[all.length - 1];
      return true;
    }
    if (k === "c" && !e.shiftKey) {
      copySelected(false);
      return true;
    }
    if (k === "x" && !e.shiftKey) {
      copySelected(true);
      return true;
    }
    if (k === "v") {
      pasteAfter(e);
      return false; // 不拦：让浏览器把这次粘贴交给编辑区（光标已经放到最后一块后面的新段落里）
    }
    // 其他组合键（⌘S 保存、⌘F 查找、⌘↩ 推送…）照常往外传
    return false;
  }
  if (e.metaKey || e.ctrlKey) return false;

  if (key === "ArrowUp" || key === "ArrowDown") {
    const dir = key === "ArrowUp" ? -1 : 1;
    if (e.altKey) return true;
    if (e.shiftKey) extend(dir);
    else step(dir);
    return true;
  }
  if (key === "ArrowLeft" || key === "ArrowRight" || key === "Home" || key === "End" || key === "PageUp" || key === "PageDown") {
    return true;
  }
  if (key === "Enter") {
    clearBlockSelection({ caret: "first" });
    return true;
  }
  if (key === "Backspace" || key === "Delete") {
    removeSelected();
    return true;
  }
  if (key === "Tab") {
    indentSelected(e.shiftKey);
    return true;
  }
  if (key.length === 1 || key === "Unidentified") {
    // 打字：退出选中态，光标放到最后一块末尾；这个字不写进去（避免误输入）
    clearBlockSelection({ caret: "last" });
    return true;
  }
  // 其他功能键（F5 刷新等）照常
  return false;
}

/** 看得见的块（折叠区里藏起来的不算）：键盘换块 / 扩选只在这些块里走 */
function visibleBlocks() {
  return blocksOf().filter((u) => !isFoldHidden(topBlockOf(u) || u));
}

/** ↑ / ↓：选中上一块 / 下一块 */
function step(dir) {
  const units = liveUnits();
  const all = visibleBlocks();
  let target = null;
  if (dir < 0) {
    const i = all.indexOf(units[0]);
    target = i > 0 ? all[i - 1] : null;
  } else {
    const last = units[units.length - 1];
    let i = all.indexOf(last) + 1;
    while (i > 0 && i < all.length && last.contains(all[i])) i += 1;
    target = i > 0 && i < all.length ? all[i] : null;
  }
  if (!target) {
    shakeBlock(dir < 0 ? units[0] : units[units.length - 1]);
    return;
  }
  selectBlocks([target], { anchor: target, head: target });
  reveal(target);
}

/** ⇧↑ / ⇧↓：活动端挪一格（被已选父项包住的子项跳过），选区随之扩大或缩小 */
function extend(dir) {
  const units = liveUnits();
  const all = visibleBlocks();
  let ai = all.indexOf(st.anchor);
  let hi = all.indexOf(st.head);
  if (ai < 0 || hi < 0) {
    ai = all.indexOf(units[0]);
    hi = all.indexOf(units[units.length - 1]);
  }
  if (ai < 0 || hi < 0) return;
  const span = (a, b) => orderUnits(all.slice(Math.min(a, b), Math.max(a, b) + 1));
  const before = span(ai, hi);
  let ni = hi;
  for (;;) {
    ni += dir;
    if (ni < 0 || ni >= all.length) {
      shakeBlock(all[hi]);
      return;
    }
    if (!sameList(span(ai, ni), before)) break;
  }
  selectBlocks(span(ai, ni), { anchor: all[ai], head: all[ni] });
  reveal(all[ni]);
}

/** ⌫ / Delete：删除所选块（一步撤销；撤销后会重新选中它们） */
function removeSelected() {
  const units = liveUnits();
  if (!units.length) return;
  const root = ctx.root;
  withFoldedUnits(units, "删除", (list) => {
    if (!list.length) return;
    withBlockHistory(() => {
      const res = deleteBlocks(list);
      if (!res) return false;
      deactivate();
      root.focus({ preventScroll: true });
      if (!placeCaretInUnit(res.target, res.where)) placeNear(res.target);
      return true;
    });
  });
}

/** Tab / ⇧Tab：所选全是列表项时整组缩进 / 退回 */
function indentSelected(out) {
  const units = liveUnits();
  const fn = out ? ctx.outdent : ctx.indent;
  if (typeof fn !== "function" || !units.every((u) => u.tagName === "LI")) {
    shakeBlock(units[0]);
    return;
  }
  // 缩进从上往下；退回从下往上（后面的兄弟跟着退回的那一项走，倒着处理顺序才不乱）
  const seq = out ? [...units].reverse() : units;
  const done = withBlockHistory(() => {
    let changed = false;
    seq.forEach((li) => {
      if (li.isConnected && fn(li)) changed = true;
    });
    if (!changed) return false;
    selectBlocks(units);
    return true;
  });
  if (done === false) shakeBlock(units[0]);
  else selectBlocks(units);
}

/**
 * 整组转换：一部分已经是这个类型时只转其余的；全都已经是了 —— toggle（⌘⌥1 再按一次）回到正文，否则不动。
 * 转不了的块（表格、图片、分隔线）留在选择里。
 */
function turnSelected(key, { toggle = false } = {}) {
  const units = liveUnits();
  if (!units.length) return false;
  if (!canTurnInto(key)) {
    shakeBlock(units[0]);
    return false;
  }
  const kinds = units.map((u) => normKind(blockKind(u)));
  let targets = units.filter((u, i) => kinds[i] !== key);
  if (!targets.length) {
    if (!toggle || key === "text") return false;
    targets = units; // 全是这个类型：block-ops 的 turnInto 会把它们转回正文
  }
  const ok = runBlockCommand({ type: "turn", key }, { units: targets, selected: true });
  // 原来那几块里还在的（没转的、转不了的、就地改类型的列表项）加上转出来的新块
  if (ok) selectBlocks([...units.filter((u) => u.isConnected), ...liveUnits()]);
  return ok;
}

/* ------------------------------------------------------------------ */
/* 复制 / 剪切 / 粘贴                                                  */
/* ------------------------------------------------------------------ */

/** 复制要用的数据：text/plain 是 Markdown，text/html 带主题样式（paste.js 的 writeBlocks，P1-2） */
function clipboardPayload(units) {
  const data = {};
  const dt = {
    setData: (type, value) => {
      data[type] = String(value);
    },
    getData: (type) => data[type] || ""
  };
  // 标记属性别带进 HTML：写之前摘掉，写完放回
  units.forEach((u) => u.removeAttribute(SEL_ATTR));
  try {
    if (typeof ctx.copyBlocks === "function") ctx.copyBlocks(dt, units);
  } catch (e) {
    /* 退回纯 Markdown */
  } finally {
    paintMarks(st.units);
  }
  if (!data["text/plain"]) {
    try {
      data["text/plain"] = markdownFromEditor(cloneUnitsForExport(units), ctx.images() || [], "internal");
    } catch (e) {
      data["text/plain"] = units.map((u) => u.textContent).join("\n\n");
    }
  }
  return data;
}

/**
 * 写剪贴板：焦点在不可编辑的 sink 上、没有 DOM 选区时 ⌘C 不一定触发 copy 事件，
 * 所以临时选中 sink 里那个零宽字符，再 execCommand("copy")，在 copy 事件里换成我们的数据。
 * 事件没触发就退回 navigator.clipboard。
 */
function writeClipboard(data) {
  let fired = false;
  const onCopy = (ev) => {
    if (!ev.clipboardData) return;
    fired = true;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    Object.keys(data).forEach((type) => ev.clipboardData.setData(type, data[type]));
  };
  document.addEventListener("copy", onCopy, true);
  const sel = window.getSelection();
  try {
    if (st.sink && sel) {
      const r = document.createRange();
      r.selectNodeContents(st.sink);
      sel.removeAllRanges();
      sel.addRange(r);
    }
    document.execCommand("copy");
  } catch (e) {
    fired = false;
  } finally {
    document.removeEventListener("copy", onCopy, true);
    if (sel) sel.removeAllRanges();
  }
  if (fired) return Promise.resolve(true);
  const clip = navigator.clipboard;
  if (clip && typeof clip.write === "function" && typeof ClipboardItem !== "undefined") {
    const item = {};
    Object.keys(data).forEach((type) => {
      item[type] = new Blob([data[type]], { type });
    });
    return clip.write([new ClipboardItem(item)]).then(
      () => true,
      () => (clip.writeText ? clip.writeText(data["text/plain"] || "").then(() => true, () => false) : false)
    );
  }
  if (clip && typeof clip.writeText === "function") return clip.writeText(data["text/plain"] || "").then(() => true, () => false);
  return Promise.resolve(false);
}

function copySelected(cut) {
  const units = liveUnits();
  if (!units.length) return;
  const n = units.length;
  const data = clipboardPayload(units);
  if (!String(data["text/plain"] || "").trim() && !data["text/html"]) {
    ctx.toast("所选的块是空的，没有可复制的内容");
    return;
  }
  const pending = writeClipboard(data);
  if (cut) {
    removeSelected();
    pending.then((ok) => ctx.toast(ok ? `已剪切 ${n} 块` : platformKeysIn(`已删除 ${n} 块，但没能写进剪贴板（⌘Z 可恢复）`)));
  } else {
    focusSink();
    pending.then((ok) => ctx.toast(ok ? `已复制 ${n} 块` : "没能写进剪贴板"));
  }
}

/**
 * ⌘V：在最后一块后面起一个空段落、光标放进去、焦点交还编辑区，不拦按键 ——
 * 浏览器随后把粘贴交给编辑区（paste.js），内容就落在所选块的后面。
 */
function pasteAfter() {
  const units = liveUnits();
  const last = units[units.length - 1];
  const top = last ? topBlockOf(last) : null;
  if (!top) return;
  const p = document.createElement("p");
  p.innerHTML = "<br>";
  ctx.applyTagStyle(p);
  top.after(p);
  deactivate();
  ctx.root.focus({ preventScroll: true });
  placeCaretIn(p, { start: 0, end: 0 });
  reveal(p);
}

/* ------------------------------------------------------------------ */
/* ⌘/ 块菜单、「选中本节」                                              */
/* ------------------------------------------------------------------ */

/**
 * 全局 ⌘/：块选中态下打开块菜单（菜单开着就关掉），返回 true；不在块选中态返回 false（调用方照旧切换编辑 / 源码）。
 */
export function openBlockSelectionMenu() {
  if (!isRich() || !isBlockSelecting()) return false;
  if (isBlockMenuOpen()) {
    closeBlockMenu({ restore: true });
    return true;
  }
  const units = liveUnits();
  const first = units[0];
  // 不在这里滚动：块菜单一收到编辑区的 scroll 就会关掉；第一块在视口外时菜单位置会被夹回视口里
  const r = first.getBoundingClientRect();
  const x = first.tagName === "LI" ? r.left - 22 : r.left;
  // 贴在第一块的左上方往下一行，别把第一块整个盖住
  const y = Math.min(r.bottom, r.top + 28);
  openBlockMenu({
    units,
    selected: true,
    anchor: { left: x - 8, right: x - 8, top: y, bottom: y },
    onClose: () => {
      if (isBlockSelecting()) focusSink();
    }
  });
  return true;
}

/** 从这个标题一直选到下一个同级或更高级的标题之前（只看顶层标题；列表按项选） */
export function selectSection(heading) {
  const root = ctx.root;
  if (!root || !heading || heading.parentElement !== root || !/^H[1-6]$/.test(heading.tagName)) return false;
  const level = Number(heading.tagName[1]);
  const units = [heading];
  for (let el = heading.nextElementSibling; el; el = el.nextElementSibling) {
    if (/^H[1-6]$/.test(el.tagName) && Number(el.tagName[1]) <= level) break;
    if (isListEl(el)) units.push(...[...el.children].filter((li) => li.tagName === "LI"));
    else units.push(el);
  }
  const ok = selectBlocks(units, { anchor: heading, head: units[units.length - 1] });
  if (ok) reveal(heading);
  return ok;
}

const ICON_SECTION =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 4.75h11"/><path d="M6.5 8.5h9"/><path d="M6.5 11.75h9"/><path d="M6.5 15h6"/><path d="M3.25 7.75v8"/></svg>';

/* ------------------------------------------------------------------ */
/* P1-3：浮条上的「转换成」下拉                                         */
/* ------------------------------------------------------------------ */

let turnSeq = 0;
/** 下拉自己处理掉的那个键：它的 keyup 不能再落到编辑区（编辑区 keyup 会重建浮条，下拉跟着就关了） */
let turnKeyUp = null;

const CARET_SVG =
  '<svg class="bubble-turn-caret" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 4.75 3 3 3-3"/></svg>';

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function currentTextRange() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!ctx.root || !ctx.root.contains(range.commonAncestorContainer)) return null;
  return range;
}

/**
 * buildBubble(rich) 清空浮条之后调用：在最左边放「当前块类型 ▾」按钮。
 * 选区里有表格 / 图片 / 分隔线（转不了）时不放。
 */
export function mountBubbleTurn(bar) {
  closeTurnMenu();
  if (!bar || !isRich()) return;
  const range = currentTextRange();
  if (!range || range.collapsed) return;
  const units = unitsInRange(range);
  if (!units.length) return;
  const entries = turnMenuEntries(units);
  if (!entries.length) return;
  const startUnit = unitOf(range.startContainer) || units[0];
  const label = KIND_LABEL[blockKind(startUnit)] || "正文";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "bubble-btn bubble-turn";
  btn.title = `转换成…（${keyFor("⌘⌥0–9", "Ctrl+Shift+0–9")}）`;
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = `<span class="bubble-turn-label">${escapeHtml(label)}</span>${CARET_SVG}`;
  const toggle = () => {
    if (turnMenu && turnMenu.btn === btn) {
      closeTurnMenu();
      return;
    }
    const r = currentTextRange();
    const list = r && !r.collapsed ? unitsInRange(r) : units;
    openTurnMenu(btn, list);
  };
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    toggle();
  });
  // 焦点真的落在按钮上时（键盘），Enter / 空格 / ↓ 也能打开
  btn.addEventListener("keydown", (e) => {
    if (turnMenu || e.isComposing) return;
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      toggle();
    }
  });
  const sep = document.createElement("span");
  sep.className = "bubble-sep";
  sep.setAttribute("aria-hidden", "true");
  bar.prepend(btn, sep);
}

function openTurnMenu(btn, units) {
  closeTurnMenu();
  const entries = turnMenuEntries(units);
  if (!entries.length) return;
  const uid = `ink-turn-menu-${++turnSeq}`;
  const el = document.createElement("div");
  el.className = "slash-menu block-menu bubble-turn-menu";
  el.id = uid;
  el.setAttribute("role", "listbox");
  el.setAttribute("aria-label", "转换成");
  const list = document.createElement("div");
  list.className = "slash-list";
  const section = document.createElement("div");
  section.className = "slash-section";
  section.setAttribute("role", "group");
  const head = document.createElement("div");
  head.className = "slash-group";
  head.textContent = units.length > 1 ? `转换成（${units.length} 块）` : "转换成";
  head.id = `${uid}-head`;
  section.setAttribute("aria-labelledby", head.id);
  section.appendChild(head);
  entries.forEach((entry, i) => {
    const row = document.createElement("div");
    row.className = "slash-item block-menu-item";
    row.setAttribute("role", "option");
    row.id = `${uid}-o${i}`;
    row.dataset.index = String(i);
    if (entry.current) {
      row.classList.add("is-current");
      row.setAttribute("aria-label", `${entry.label}（当前）`);
    }
    // UI-67：当前项是右侧 14px 强调色 SVG 勾（和块菜单、代码语言、表格对齐同一个）
    row.innerHTML =
      `<span class="slash-icon">${entry.icon || ""}</span>` +
      `<span class="slash-label">${escapeHtml(entry.label)}</span>` +
      `<span class="block-menu-check" aria-hidden="true">${CHECK_SVG}</span>` +
      (entry.hint ? `<span class="slash-hint">${escapeHtml(entry.hint)}</span>` : "");
    section.appendChild(row);
  });
  list.appendChild(section);
  el.appendChild(list);
  el.addEventListener("mousedown", (e) => {
    // 不抢编辑区焦点，文字选区留着
    e.preventDefault();
    const row = e.target.closest(".slash-item");
    if (!row || !turnMenu) return;
    turnMenu.active = Number(row.dataset.index);
    chooseTurnActive();
  });
  el.addEventListener("mousemove", (e) => {
    const row = e.target.closest(".slash-item");
    if (row && turnMenu) setTurnActive(Number(row.dataset.index), false);
  });
  document.body.appendChild(el);
  // 读屏：焦点留在编辑区，编辑区指向下拉和高亮行；关下拉时还原（别的菜单可能也在用这两个属性）
  const root = ctx.root;
  const aria = root
    ? { controls: root.getAttribute("aria-controls"), active: root.getAttribute("aria-activedescendant") }
    : null;
  if (root) root.setAttribute("aria-controls", uid);
  turnMenu = { el, btn, units, entries, active: -1, aria };
  btn.setAttribute("aria-expanded", "true");
  btn.setAttribute("aria-controls", uid);
  btn.classList.add("is-on");
  // 打开时高亮当前类型（没有就第一项）
  const cur = entries.findIndex((entry) => entry.current);
  setTurnActive(cur < 0 ? 0 : cur, false);
  positionTurnMenu();
  document.addEventListener("mousedown", onTurnOutside, true);
  document.addEventListener("keydown", onTurnKey, true);
  window.addEventListener("resize", closeTurnMenu);
  if (ctx.root) ctx.root.addEventListener("scroll", closeTurnMenu, { passive: true });
}

function positionTurnMenu() {
  if (!turnMenu) return;
  const { el, btn } = turnMenu;
  const margin = 12;
  const br = btn.getBoundingClientRect();
  const bar = ctx.bubbleBar && !ctx.bubbleBar.classList.contains("hidden") ? ctx.bubbleBar.getBoundingClientRect() : br;
  const h = el.offsetHeight || 300;
  const w = el.offsetWidth || 240;
  let top = bar.bottom + 6;
  if (top + h > window.innerHeight - margin && bar.top - 6 - h >= margin) {
    top = bar.top - 6 - h;
    el.classList.add("is-above");
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - margin - h));
  const left = Math.min(Math.max(margin, br.left), window.innerWidth - w - margin);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

function onTurnOutside(e) {
  if (!turnMenu) return;
  if (turnMenu.el.contains(e.target) || turnMenu.btn.contains(e.target)) return;
  closeTurnMenu();
}

/** 高亮第 i 项（键盘 / 悬停共用），同步 aria-selected 和编辑区的 aria-activedescendant */
function setTurnActive(i, scroll = true) {
  const m = turnMenu;
  if (!m) return;
  const rows = [...m.el.querySelectorAll(".slash-item")];
  if (!rows.length) return;
  const n = rows.length;
  m.active = ((i % n) + n) % n;
  rows.forEach((row, idx) => {
    const on = idx === m.active;
    row.classList.toggle("active", on);
    row.setAttribute("aria-selected", on ? "true" : "false");
  });
  const row = rows[m.active];
  if (ctx.root) ctx.root.setAttribute("aria-activedescendant", row.id);
  if (scroll) row.scrollIntoView({ block: "nearest" });
}

function chooseTurnActive() {
  const m = turnMenu;
  if (!m) return;
  const entry = m.entries[m.active];
  const units = m.units;
  closeTurnMenu();
  if (entry) turnTextSelection(entry.key, units);
}

function onTurnKey(e) {
  if (!turnMenu) return;
  const key = e.key;
  if (key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeTurnMenu();
    return;
  }
  if (MODIFIER_KEYS.has(key)) return;
  // 输入法拼字、带修饰键的组合（⌘B、⌘⌥2…）：照旧先关下拉，按键交给编辑区
  if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) {
    closeTurnMenu();
    return;
  }
  // UI-39：↑↓ / Home / End 在下拉里移动，拦住默认行为，文字选区不会被方向键弄丢
  if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
    e.preventDefault();
    e.stopPropagation();
    turnKeyUp = key;
    const last = turnMenu.entries.length - 1;
    if (key === "Home") setTurnActive(0);
    else if (key === "End") setTurnActive(last);
    else setTurnActive(turnMenu.active + (key === "ArrowDown" ? 1 : -1));
    return;
  }
  // Enter / Tab 确认（和斜杠菜单、块菜单同一个约定）；⇧Tab 不当菜单键，只是拦住
  if (key === "Enter" || key === "Tab") {
    e.preventDefault();
    e.stopPropagation();
    turnKeyUp = key;
    if (key === "Enter" || !e.shiftKey) chooseTurnActive();
    return;
  }
  closeTurnMenu();
}

export function closeTurnMenu() {
  const m = turnMenu;
  if (!m) return;
  turnMenu = null;
  m.el.remove();
  const root = ctx.root;
  if (root && m.aria) {
    // 只还原自己设过的值，别动别的菜单后来写上的
    if (root.getAttribute("aria-controls") === m.el.id) {
      if (m.aria.controls != null) root.setAttribute("aria-controls", m.aria.controls);
      else root.removeAttribute("aria-controls");
    }
    const act = root.getAttribute("aria-activedescendant") || "";
    if (act.startsWith(`${m.el.id}-`)) {
      if (m.aria.active != null) root.setAttribute("aria-activedescendant", m.aria.active);
      else root.removeAttribute("aria-activedescendant");
    }
  }
  if (m.btn && m.btn.isConnected) {
    m.btn.setAttribute("aria-expanded", "false");
    m.btn.removeAttribute("aria-controls");
    m.btn.classList.remove("is-on");
  }
  document.removeEventListener("mousedown", onTurnOutside, true);
  document.removeEventListener("keydown", onTurnKey, true);
  window.removeEventListener("resize", closeTurnMenu);
  if (ctx.root) ctx.root.removeEventListener("scroll", closeTurnMenu);
}

/**
 * 把文字选区覆盖到的块转成 key（一步撤销），转完把文字选区放回去、浮条重新定位。
 * 已经是这个类型的块不动（不像 ⌘⌥1 那样再按一次回到正文）。
 */
function turnTextSelection(key, unitsHint) {
  const range = currentTextRange();
  const units = range && !range.collapsed ? unitsInRange(range) : unitsHint.filter((u) => u.isConnected);
  if (!units.length || !canTurnInto(key)) return;
  const kinds = units.map((u) => normKind(blockKind(u)));
  const targets = units.filter((u, i) => kinds[i] !== key);
  if (!targets.length) {
    setTimeout(() => ctx.updateBubble(), 20);
    return;
  }
  if (units.length === 1 || !range) {
    // 单块：block-ops 按光标所在的叶子块转，并把选区放回原来那几个字上
    runBlockCommand({ type: "turn", key }, { units: targets, selected: false });
    setTimeout(() => ctx.updateBubble(), 20);
    return;
  }
  const first = units[0];
  const last = units[units.length - 1];
  const startIdx = Math.max(0, first.contains(range.startContainer) ? textIndexIn(first, range.startContainer, range.startOffset) : 0);
  const endIdx = last.contains(range.endContainer)
    ? Math.max(0, textIndexIn(last, range.endContainer, range.endOffset))
    : last.textContent.replace(/\u200b/g, "").length;
  // 截下 block-ops 想设的块选择（转换后的新块），不进入块选择态
  st.capture = [];
  let captured = [];
  try {
    runBlockCommand({ type: "turn", key }, { units: targets, selected: true });
  } finally {
    captured = st.capture || [];
    st.capture = null;
  }
  const outs = orderUnits([...units.filter((u) => u.isConnected && inRoot(u)), ...captured.filter(inRoot)]);
  if (outs.length) {
    const a = outs[0];
    const b = outs[outs.length - 1];
    try {
      const pa = pointAtIndex(a, startIdx);
      const pb = pointAtIndex(b, endIdx);
      const r = document.createRange();
      r.setStart(pa.node, pa.offset);
      r.setEnd(pb.node, pb.offset);
      ctx.root.focus({ preventScroll: true });
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    } catch (e) {
      placeCaretInUnit(b, "end");
    }
  }
  setTimeout(() => ctx.updateBubble(), 20);
}

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

function buildSink() {
  const root = ctx.root;
  const host = root.closest(".editor-card") || document.body;
  const sink = document.createElement("div");
  sink.className = "ink-blocksel-sink";
  sink.tabIndex = -1;
  sink.setAttribute("aria-label", `已选中的块：↑↓ 换块，${keyLabel("⌫")} 删除，Enter 回到编辑，Esc 取消`);
  sink.textContent = "\u200b"; // 复制时临时选中它，保证 copy 事件能触发
  host.appendChild(sink);
  sink.addEventListener("keydown", onSinkKeydown);
  // 拼字开始了也别让它落到哪儿：sink 不可编辑，这里只是兜底
  sink.addEventListener("compositionstart", (e) => e.preventDefault());
  st.sink = sink;
}

/**
 * hooks：
 *   root                #wysiwyg
 *   isRich()            是否富文本模式
 *   undo() / redo()     撤销 / 重做（块选中态下焦点不在编辑区，⌘Z 由这里转过去）
 *   indent(li) / outdent(li)   列表项缩进 / 退回（返回是否改了）
 *   copyBlocks(dt, units)      把一组块写进 DataTransfer（paste.js 的 writeBlocks）
 *   images()            当前文稿的图片（数字数、退回纯 Markdown 时用）
 *   applyTagStyle(el)   新段落套主题样式
 *   bubbleBar           #bubble-bar
 *   hideBubble() / updateBubble() / closeSlash() / toast(msg)
 */
export function initBlockSelect(hooks = {}) {
  if (!hooks.root || ctx.root) return;
  Object.keys(hooks).forEach((k) => {
    if (hooks[k] !== undefined) ctx[k] = hooks[k];
  });
  const root = ctx.root;
  if (!TEMP_ATTRS.includes(SEL_ATTR)) TEMP_ATTRS.push(SEL_ATTR);
  buildSink();

  setBlockSelectionProvider({
    get: () => (st.capture ? [] : blockSelectionUnits()),
    set: (units) => {
      if (st.capture) {
        st.capture = [...(units || [])];
        return;
      }
      if (units && units.length) selectBlocks(units);
      else clearBlockSelection();
    }
  });

  registerBlockMenuEntry((units) => {
    if (units.length !== 1) return null;
    const h = units[0];
    if (!h || h.parentElement !== ctx.root || !/^H[1-6]$/.test(h.tagName)) return null;
    return {
      id: "select-section",
      label: "选中本节",
      icon: ICON_SECTION,
      aliases: ["select section", "section", "xuanzhongbenjie", "benjie", "本节", "整节", "选中"],
      run: (list) => selectSection(list[0])
    };
  });

  document.addEventListener("mousedown", onDocMouseDown, true);

  // 焦点：编辑区被别人聚焦（块菜单关掉时会这样）而块选择还在，就把焦点挪回 sink；去了别处（查找条、标题框、弹窗）就退出
  document.addEventListener("focusin", (e) => {
    if (!st.units.length) return;
    const t = e.target;
    if (t === st.sink) return;
    if (isEl(t) && t.closest(".block-menu")) return;
    if (t === root) {
      queueMicrotask(() => {
        if (isBlockSelecting() && document.activeElement === root) focusSink();
      });
      return;
    }
    clearBlockSelection();
  });

  // 浮条「转换成」下拉处理掉的方向键 / Enter：它的 keyup 吞掉，别让编辑区 keyup 重建浮条把下拉关了
  document.addEventListener(
    "keyup",
    (e) => {
      if (!turnKeyUp || e.key !== turnKeyUp) return;
      turnKeyUp = null;
      e.stopPropagation();
    },
    true
  );

  // Esc 收起浮条的那一下 keyup：别让编辑区的 keyup 再把浮条弹出来
  root.addEventListener(
    "keyup",
    (e) => {
      if (e.key === "Escape" && st.swallowEscUp) {
        st.swallowEscUp = false;
        e.stopImmediatePropagation();
      }
    },
    true
  );
  root.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") st.swallowEscUp = false;
  });

  // 所选的块被别处删掉了（块菜单删除、撤销重绘之外的整篇替换）：选择跟着收拾
  if (typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (!st.units.length) return;
      const sinkHad = document.activeElement === st.sink;
      liveUnits();
      if (!st.units.length && sinkHad && isRich()) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount && root.contains(sel.getRangeAt(0).startContainer)) root.focus({ preventScroll: true });
      }
    }).observe(root, { childList: true, subtree: true });
  }

  // 浮条收起时，下拉跟着收
  const bar = ctx.bubbleBar;
  if (bar && typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (turnMenu && bar.classList.contains("hidden")) closeTurnMenu();
    }).observe(bar, { attributes: true, attributeFilter: ["class"] });
  }

  window.addEventListener("resize", () => {
    if (marquee) cancelMarquee();
  });
}
