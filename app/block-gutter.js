/**
 * 墨川 — 块手柄（P0-6）、拖拽移动块（P0-8）、文件拖入的落点线（P1-10）、点页边放光标（E6）
 *
 * 结构：.editor-card 里、#wysiwyg 外面的 #block-gutter（editor.html 里有，没有就由这里补上）。
 * 手柄、落点线都画在这一层，不进 contenteditable，不会被序列化。拖拽时的半透明 ghost 挂在 body 下。
 *
 * 手柄
 *   - mousemove 用 rAF 节流，按鼠标的 y 找块（鼠标在左右留白里也算）；各块的上下边缓存成数组（内容坐标），二分查找
 *   - 和块第一行的垂直中线对齐；分隔线居中；图片段落对齐到图片顶部往下 8px；列表项放在项目符号左侧
 *   - 打字、输入法拼字、斜杠菜单 / 链接面板 / 浮条出现时隐藏，鼠标再移动才出现；源码模式不显示
 *   - 「+」：在下方插入一个空段落写上「/」并打开斜杠菜单（⌥+点击插到上方；当前块就是空段落时直接在里面打开）；
 *     菜单关掉时这一段只剩「/」就连段落一起删掉
 *   - 「⋮⋮」：单击或右键打开块菜单（block-menu.js）；按住移动超过 4px 开始拖拽
 *
 * 拖拽（Pointer 事件，不用 HTML5 DnD：避开 window 级的 drop 拦截和 contenteditable 自带的文字拖放）
 *   - ghost 半透明跟着鼠标，原块变淡（data-tmp-drag-src，序列化器不认，复制块时会被清掉）
 *   - 蓝线只画在块与块之间：列表项可以落在任何列表的项与项之间，也可以落在顶层块之间；顶层块只落在顶层块之间
 *   - 鼠标进入编辑区上下 48px 的边缘带自动滚动，离边越近越快
 *   - 按住 ⌥/Alt 松手是放一份副本；Esc 或在编辑区外松手是取消
 *   - 松手：commitHistory → 移动 DOM → 规范化（block-ops.placeUnits）→ syncFromRich → commitHistory，被移动的块闪一下
 *
 * 文件拖入（P1-10）：dragover 时如果带 Files，在编辑区里画同一条蓝线；import-files.js 的 onDrop 在读文件之前调用
 * takeFileDropTarget(e) 记下落点块的引用，insertImages 再用 insertAtDropTarget() 插到那里。
 *
 * 接入：app.js 在 initEditorEnhancements 里调用 initBlockGutter({ root, isRich, isBusy, slashMenu, openSlash,
 * applyTagStyle, commitHistory, syncFromRich, hideBubble, closeSlash })；编辑区 mousedown 先交给 handleMarginMouseDown(e)。
 */

import {
  blocksOf,
  flashBlock,
  isImageBlock,
  isListEl,
  nestUnits,
  placeCaretIn,
  placeCaretInUnit,
  placeUnits,
  selectedUnits,
  withBlockHistory
} from "./block-ops.js";
import { openBlockMenu, closeBlockMenu, isBlockMenuOpen } from "./block-menu.js";
// P2-2：标题旁的 ▸/▾ 折叠按钮；拖动已折叠的标题先问要不要整节一起走
import { canFold, isFoldedHead, toggleFold, withFoldedUnits } from "./fold.js";
import { platformKeysIn } from "./keys.js";
import { BLOCK_ACTION_LABEL } from "./block-labels.js";

const DRAG_THRESHOLD = 4;
const EDGE = 48;
const HANDLE_H = 24;
const PLUS_OFFSET = 52; // + 的左边在内容左侧 52px，⋮⋮ 在 28px
const LI_MARKER = 22; // 列表项的项目符号大约占的宽度
const FOLD_W = 20; // P2-2：H1–H3 的手柄多一个 ▸/▾，整组再往左让出这么宽
const NEST_X = 24; // P2-6：拖列表项时鼠标越过上一项内容起点这么远，就放进上一项成为子项
const CACHE_TTL = 1500;
const ZW_RE = /[\s\u200b\u00a0]/g;

const ICON_PLUS =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 3v10"/><path d="M3 8h10"/></svg>';
const ICON_FOLD =
  '<svg viewBox="0 0 16 16" fill="currentColor" stroke="none"><path d="M4.2 6.1h7.6L8 10.6z"/></svg>';
const ICON_GRIP =
  '<svg viewBox="0 0 10 16" fill="currentColor" stroke="none"><circle cx="2.5" cy="3" r="1.3"/><circle cx="7.5" cy="3" r="1.3"/><circle cx="2.5" cy="8" r="1.3"/><circle cx="7.5" cy="8" r="1.3"/><circle cx="2.5" cy="13" r="1.3"/><circle cx="7.5" cy="13" r="1.3"/></svg>';

const g = {
  root: null,
  card: null,
  layer: null,
  handle: null,
  plusBtn: null,
  gripBtn: null,
  line: null,
  hooks: {},
  unit: null, // 手柄现在对着的块
  visible: false,
  pinned: null, // 块菜单打开时手柄钉在这一块上
  suppressed: false, // 打字 / 拼字后先藏起来，鼠标真的动了再出现
  suppressAt: { x: 0, y: 0 },
  mouse: { x: -1, y: -1 },
  raf: 0,
  cache: null,
  cacheAt: 0,
  press: null, // ⋮⋮ 按下还没开始拖
  drag: null, // 拖拽中
  plus: null, // 「+」插进去的「/」段落：{ block, created, origin }
  fileRaf: 0,
  filePoint: null,
  fileTimer: 0,
  internalDrag: false,
  composing: false
};

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const hook = (name, ...args) => {
  const fn = g.hooks[name];
  return typeof fn === "function" ? fn(...args) : undefined;
};

function isRich() {
  if (!g.root || !g.root.isConnected || g.root.classList.contains("hidden")) return false;
  const fn = g.hooks.isRich;
  return typeof fn === "function" ? !!fn() : true;
}

function isBlank(el) {
  return !!el && !el.textContent.replace(ZW_RE, "") && !el.querySelector("img, hr, table, pre, ul, ol");
}

/** 编辑区内容列的左右边（屏幕坐标） */
function contentBox() {
  const root = g.root;
  const rb = root.getBoundingClientRect();
  const cs = getComputedStyle(root);
  const left = rb.left + root.clientLeft + (parseFloat(cs.paddingLeft) || 0);
  const right = rb.left + root.clientLeft + root.clientWidth - (parseFloat(cs.paddingRight) || 0);
  return { rb, left, right };
}

/** 屏幕坐标 → #block-gutter 里的坐标 */
function toLayer(x, y) {
  const cb = g.card.getBoundingClientRect();
  return { x: x - cb.left - g.card.clientLeft, y: y - cb.top - g.card.clientTop };
}

/* ------------------------------------------------------------------ */
/* 块的位置缓存与查找                                                  */
/* ------------------------------------------------------------------ */

function invalidate() {
  g.cache = null;
}

/** 文档顺序的块单位（列表展开到 LI）和它们的上下边（内容坐标：相对编辑区内容顶部，不受滚动影响） */
function unitList() {
  const now = performance.now();
  if (g.cache && now - g.cacheAt < CACHE_TTL) return g.cache;
  const root = g.root;
  const rb = root.getBoundingClientRect();
  const st = root.scrollTop;
  g.cache = blocksOf(root)
    .map((unit) => {
      const r = unit.getBoundingClientRect();
      return { unit, top: r.top - rb.top + st, bottom: r.bottom - rb.top + st };
    })
    .filter((it) => it.bottom > it.top || it.unit.tagName === "HR");
  g.cacheAt = now;
  return g.cache;
}

/** 屏幕 y 对应的块：落在块里就是它；落在两块之间的空隙按就近；最上面以上算第一块 */
function unitAtY(clientY) {
  const list = unitList();
  if (!list.length) return null;
  const root = g.root;
  const y = clientY - root.getBoundingClientRect().top + root.scrollTop;
  let lo = 0;
  let hi = list.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].top <= y) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) idx = 0;
  let it = list[idx];
  const next = list[idx + 1];
  if (next && y > it.bottom && next.top - y < y - it.bottom) it = next;
  if (!it.unit.isConnected || !root.contains(it.unit)) {
    invalidate();
    return null;
  }
  return it.unit;
}

/* ------------------------------------------------------------------ */
/* 手柄的位置                                                          */
/* ------------------------------------------------------------------ */

/** 块里第一个字所在那一行的框 */
function firstLineRect(unit) {
  const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (/[^\s\u200b]/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
  });
  const node = walker.nextNode();
  if (!node) return null;
  const i = node.nodeValue.search(/[^\s\u200b]/);
  const range = document.createRange();
  range.setStart(node, i);
  range.setEnd(node, Math.min(node.nodeValue.length, i + 1));
  return [...range.getClientRects()].find((r) => r.height > 0) || null;
}

/** 手柄垂直中线（屏幕坐标） */
function anchorY(unit) {
  if (unit.tagName === "HR") {
    const r = unit.getBoundingClientRect();
    return r.top + r.height / 2;
  }
  if (isImageBlock(unit)) {
    const img = unit.querySelector("img");
    const r = (img || unit).getBoundingClientRect();
    return r.top + 8 + HANDLE_H / 2;
  }
  const line = firstLineRect(unit);
  if (line) return line.top + line.height / 2;
  const r = unit.getBoundingClientRect();
  const cs = getComputedStyle(unit);
  const fs = parseFloat(cs.fontSize) || 15;
  const lh = parseFloat(cs.lineHeight) || fs * 1.7;
  return r.top + (parseFloat(cs.paddingTop) || 0) + lh / 2;
}

/** 手柄左边（屏幕坐标）：+ 在内容左侧 52px；列表项再往左让出项目符号 */
function anchorLeft(unit) {
  const r = unit.getBoundingClientRect();
  let x = r.left;
  if (unit.tagName === "LI") x -= LI_MARKER;
  const { rb } = contentBox();
  return Math.max(rb.left + 2, x - PLUS_OFFSET - (canFold(unit) ? FOLD_W : 0));
}

function placeHandle(unit) {
  if (!unit || !unit.isConnected) return false;
  const rb = g.root.getBoundingClientRect();
  const cy = anchorY(unit);
  if (cy < rb.top + HANDLE_H / 2 - 2 || cy > rb.bottom - HANDLE_H / 2 + 2) return false;
  const p = toLayer(anchorLeft(unit), cy - HANDLE_H / 2);
  g.handle.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
  return true;
}

function showHandle(unit) {
  if (!placeHandle(unit)) return hideHandle();
  g.unit = unit;
  syncFoldBtn(unit);
  if (!g.visible) {
    g.visible = true;
    g.handle.classList.add("is-on");
  }
}

/** P2-2：H1–H3（下面有内容）时显示 ▸/▾；折叠着是 ▸ */
function syncFoldBtn(unit) {
  if (!g.handle) return;
  const on = canFold(unit);
  g.handle.classList.toggle("has-fold", on);
  const folded = on && isFoldedHead(unit);
  g.handle.classList.toggle("is-folded", folded);
  if (g.foldBtn) {
    g.foldBtn.title = folded ? "展开这一节" : "折叠这一节（只在编辑区折叠，不影响保存和推送）";
    g.foldBtn.setAttribute("aria-label", folded ? "展开" : "折叠");
  }
}

function hideHandle() {
  if (g.pinned || g.drag) return;
  g.unit = null;
  if (!g.visible) return;
  g.visible = false;
  g.handle.classList.remove("is-on");
}

/** 打字、拼字：先藏起来，鼠标真的动了才再出现 */
function suppress() {
  g.suppressed = true;
  g.suppressAt = { ...g.mouse };
  hideHandle();
}

function canShow() {
  if (!isRich() || g.suppressed || g.drag || g.composing) return false;
  if (isBlockMenuOpen()) return false;
  if (hook("isBusy")) return false;
  return true;
}

function scheduleHover() {
  if (g.raf) return;
  g.raf = requestAnimationFrame(() => {
    g.raf = 0;
    updateHover();
  });
}

function updateHover() {
  if (g.pinned) {
    if (!placeHandle(g.pinned)) closeBlockMenu({ restore: false });
    return;
  }
  if (!canShow()) return hideHandle();
  const { x, y } = g.mouse;
  const rb = g.root.getBoundingClientRect();
  if (y < rb.top || y > rb.bottom || x < rb.left || x > rb.right) return hideHandle();
  const unit = unitAtY(y);
  if (!unit) return hideHandle();
  showHandle(unit);
}

function onMouseMove(e) {
  g.mouse = { x: e.clientX, y: e.clientY };
  if (g.drag || g.press) return;
  if (g.suppressed) {
    if (Math.abs(e.clientX - g.suppressAt.x) + Math.abs(e.clientY - g.suppressAt.y) < 3) return;
    g.suppressed = false;
  }
  scheduleHover();
}

/* ------------------------------------------------------------------ */
/* 「+」：在下方（⌥ 上方）插入新块并打开斜杠菜单                       */
/* ------------------------------------------------------------------ */

function onPlus(above) {
  const unit = g.unit;
  const root = g.root;
  if (!unit || !unit.isConnected || !isRich()) return;
  hook("closeSlash");
  hook("hideBubble");
  hook("commitHistory");
  let block = unit;
  let created = false;
  if (!((unit.tagName === "P" || unit.tagName === "LI") && isBlank(unit))) {
    if (unit.tagName === "LI") {
      // 列表项下面插的是同一个列表里的新项（插段落会落进列表、存不下来）；斜杠菜单里再转成别的
      block = document.createElement("li");
      if (unit.hasAttribute("data-checked")) block.setAttribute("data-checked", "false");
    } else {
      block = document.createElement("p");
    }
    hook("applyTagStyle", block);
    if (above) unit.before(block);
    else unit.after(block);
    created = true;
  }
  block.textContent = "/";
  root.focus({ preventScroll: true });
  placeCaretIn(block, { start: 1, end: 1 });
  hook("syncFromRich");
  g.plus = { block, created, origin: unit };
  hideHandleNow();
  hook("openSlash", block, 0);
}

/** 斜杠菜单关掉以后：「+」插的那一段只剩「/」就删掉（原来就是空段落的只清掉「/」） */
function cleanupPlus(p) {
  if (!p) return;
  if (g.plus === p) {
    // 菜单又为同一段打开了：等它下次关
    const menu = g.hooks.slashMenu;
    if (menu && !menu.classList.contains("hidden")) return;
    g.plus = null;
  }
  const b = p.block;
  if (!b || !b.isConnected) return;
  if (b.textContent.replace(/\u200b/g, "") !== "/") return;
  const sel = window.getSelection();
  const caretInside = !!(sel && sel.rangeCount && b.contains(sel.anchorNode));
  if (p.created) {
    b.remove();
    if (caretInside && p.origin && p.origin.isConnected) placeCaretInUnit(p.origin, "end");
  } else {
    b.innerHTML = "<br>";
    if (caretInside) placeCaretIn(b, { start: 0, end: 0 });
  }
  hook("syncFromRich");
}

function watchSlashMenu() {
  const menu = g.hooks.slashMenu;
  if (!menu || typeof MutationObserver === "undefined") return;
  new MutationObserver(() => {
    if (!g.plus || !menu.classList.contains("hidden")) return;
    const p = g.plus;
    setTimeout(() => cleanupPlus(p), 0);
  }).observe(menu, { attributes: true, attributeFilter: ["class"] });
}

function hideHandleNow() {
  g.pinned = null;
  g.visible = false;
  g.unit = null;
  g.handle.classList.remove("is-on");
}

/* ------------------------------------------------------------------ */
/* 「⋮⋮」：单击 / 右键开块菜单，按住拖动                                */
/* ------------------------------------------------------------------ */

function unitsFor(unit) {
  const picked = selectedUnits();
  if (picked.length && picked.includes(unit)) return { units: picked, selected: true };
  return { units: [unit], selected: false };
}

function openMenuFor(unit) {
  if (!unit || !unit.isConnected) return;
  if (isBlockMenuOpen() && g.pinned === unit) {
    closeBlockMenu({ restore: true });
    return;
  }
  const { units, selected } = unitsFor(unit);
  g.pinned = null;
  closeBlockMenu({ restore: false });
  g.pinned = unit;
  g.unit = unit;
  g.visible = true;
  g.handle.classList.add("is-on");
  const ok = openBlockMenu({
    units,
    selected,
    anchor: g.gripBtn,
    onClose: () => {
      g.pinned = null;
      hideHandle();
    }
  });
  if (!ok) {
    g.pinned = null;
    hideHandle();
  }
}

function onGripPointerDown(e) {
  if (e.button !== 0 || !g.unit) return;
  // 不在这里 preventDefault：要让 mousedown 照常派发，手柄上的 mousedown 处理会拦掉抢焦点和选文字
  g.press = { unit: g.unit, x: e.clientX, y: e.clientY, id: e.pointerId };
  try {
    g.gripBtn.setPointerCapture(e.pointerId);
  } catch (err) {
    /* 拿不到捕获也能用，只是移出按钮后收不到事件 */
  }
}

function onGripPointerMove(e) {
  if (g.drag) {
    dragMove(e);
    return;
  }
  const p = g.press;
  if (!p) return;
  if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > DRAG_THRESHOLD) beginDrag(e);
}

function releaseCapture(id) {
  try {
    if (id != null && g.gripBtn.hasPointerCapture(id)) g.gripBtn.releasePointerCapture(id);
  } catch (err) {
    /* 已经释放了 */
  }
}

function onGripPointerUp(e) {
  if (g.drag) {
    endDrag(e);
    return;
  }
  const p = g.press;
  g.press = null;
  releaseCapture(e.pointerId);
  if (p) openMenuFor(p.unit);
}

function onGripPointerCancel(e) {
  g.press = null;
  releaseCapture(e.pointerId);
  if (g.drag) cancelDrag();
}

/* ------------------------------------------------------------------ */
/* 落点：块与块之间的缝                                                 */
/* ------------------------------------------------------------------ */

/**
 * 屏幕坐标处的落点 { ref, where: "before" | "after" }；不在编辑区里返回 null。
 * items：被拖的是列表项（可以落在任何列表的项与项之间）；否则只落在顶层块之间（不进列表、引用、表格、代码块内部）。
 */
export function dropTargetAt(clientX, clientY, { items = false } = {}) {
  const root = g.root;
  if (!root || !isRich()) return null;
  const rb = root.getBoundingClientRect();
  if (clientX < rb.left || clientX > rb.right || clientY < rb.top || clientY > rb.bottom) return null;
  const list = (items ? blocksOf(root) : [...root.children])
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter((it) => it.r.height > 0 || it.el.tagName === "HR");
  if (!list.length) return null;
  let lo = 0;
  let hi = list.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].r.top <= clientY) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) idx = 0;
  let it = list[idx];
  const next = list[idx + 1];
  if (next && clientY > it.r.bottom && next.r.top - clientY < clientY - it.r.bottom) it = next;
  let ref = it.el;
  let top = it.r.top;
  let bottom = it.r.bottom;
  const sub = items && ref.tagName === "LI" ? [...ref.children].find(isListEl) : null;
  if (sub) bottom = Math.max(top + 1, sub.getBoundingClientRect().top); // 列表项只看自己那一行，不含子列表
  let where = clientY < (top + bottom) / 2 ? "before" : "after";
  if (where === "after" && sub) {
    // 带子列表的项「后面」：落到子列表的第一项前面（视觉上就在它和子项之间）
    const firstSub = [...sub.children].find((c) => c.tagName === "LI");
    if (firstSub) {
      ref = firstSub;
      where = "before";
    }
  }
  return { ref, where };
}

/** 落点线的位置（屏幕坐标）：前后两块之间缝的正中；宽度是内容列（列表项从项目符号处开始） */
/** 看得见的上一个 / 下一个兄弟（折叠起来的块 display:none，量出来是 0，跳过） */
function visibleSibling(el, dir) {
  let s = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
  while (s && !s.getClientRects().length) s = dir < 0 ? s.previousElementSibling : s.nextElementSibling;
  return s;
}

function lineGeometry(t) {
  const r = t.ref.getBoundingClientRect();
  let y;
  if (t.where === "before") {
    const prev = visibleSibling(t.ref, -1);
    const pr = prev ? prev.getBoundingClientRect() : null;
    y = pr && pr.bottom <= r.top ? (pr.bottom + r.top) / 2 : r.top - 2;
  } else {
    const next = visibleSibling(t.ref, 1);
    const nr = next ? next.getBoundingClientRect() : null;
    y = nr && nr.top >= r.bottom ? (r.bottom + nr.top) / 2 : r.bottom + 2;
  }
  const { rb, left, right } = contentBox();
  const x0 = t.ref.tagName === "LI" ? Math.max(rb.left + 2, r.left - LI_MARKER) : left;
  if (y < rb.top || y > rb.bottom) return null;
  return { x: x0, y, width: Math.max(24, right - x0) };
}

function showLine(t) {
  const geo = t && t.ref && t.ref.isConnected ? lineGeometry(t) : null;
  if (!geo) return hideLine();
  // P2-6：要放进上一项当子项时，蓝线从上一项内容起点再往右缩进一格
  if (t.nest && t.nest.isConnected) {
    const nx = t.nest.getBoundingClientRect().left + NEST_X;
    geo.width = Math.max(24, geo.x + geo.width - nx);
    geo.x = nx;
  }
  g.line.classList.toggle("is-nest", !!t.nest);
  const p = toLayer(geo.x, geo.y - 1);
  g.line.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
  g.line.style.width = `${Math.round(geo.width)}px`;
  g.line.classList.add("is-on");
}

function hideLine() {
  if (g.line) g.line.classList.remove("is-on");
}

/* ------------------------------------------------------------------ */
/* 拖拽                                                                */
/* ------------------------------------------------------------------ */

/** 半透明的影子：宽度和原块相同，大图换成灰色占位框 */
function buildGhost(units) {
  const root = g.root;
  const first = units[0];
  const r = first.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.className = "bg-ghost";
  const cs = getComputedStyle(root);
  ghost.style.fontFamily = cs.fontFamily;
  ghost.style.fontSize = cs.fontSize;
  ghost.style.lineHeight = cs.lineHeight;
  ghost.style.color = cs.color;
  ghost.style.width = `${Math.max(80, Math.round(r.width))}px`;
  let lastList = null;
  let lastSrc = null;
  units.forEach((u) => {
    const copy = u.cloneNode(true);
    copy.removeAttribute("data-tmp-drag-src");
    copy.removeAttribute("id");
    const imgs = u.querySelectorAll("img");
    copy.querySelectorAll("img").forEach((img, i) => {
      const src = imgs[i];
      const ir = src ? src.getBoundingClientRect() : { width: 120, height: 80 };
      const box = document.createElement("span");
      box.className = "bg-ghost-img";
      box.style.width = `${Math.max(24, Math.round(Math.min(ir.width, r.width)))}px`;
      box.style.height = `${Math.max(24, Math.round(Math.min(ir.height, 220)))}px`;
      img.replaceWith(box);
    });
    if (u.tagName === "LI" && u.parentElement && isListEl(u.parentElement)) {
      if (!lastList || lastSrc !== u.parentElement) {
        lastSrc = u.parentElement;
        lastList = lastSrc.cloneNode(false);
        lastList.removeAttribute("id");
        lastList.style.margin = "0";
        ghost.appendChild(lastList);
      }
      lastList.appendChild(copy);
    } else {
      lastList = null;
      lastSrc = null;
      if (copy.style) copy.style.marginTop = "0";
      ghost.appendChild(copy);
    }
  });
  return ghost;
}

function beginDrag(e) {
  const p = g.press;
  g.press = null;
  if (!p || !p.unit.isConnected) return;
  const { units } = unitsFor(p.unit);
  if (!units.length || !units.every((u) => u.isConnected)) return;
  closeBlockMenu({ restore: false });
  hook("closeSlash");
  hook("hideBubble");
  const r = units[0].getBoundingClientRect();
  const ghost = buildGhost(units);
  document.body.appendChild(ghost);
  units.forEach((u) => u.setAttribute("data-tmp-drag-src", ""));
  document.body.classList.add("bg-dragging");
  g.drag = {
    units,
    items: units.every((u) => u.tagName === "LI"),
    ghost,
    offX: Math.min(Math.max(0, p.x - r.left), 40),
    offY: Math.min(Math.max(0, p.y - r.top), 24),
    x: e.clientX,
    y: e.clientY,
    copy: !!e.altKey,
    target: null,
    pointerId: p.id,
    raf: 0,
    scrollRaf: 0
  };
  g.handle.classList.add("is-dragging");
  window.addEventListener("keydown", onDragKey, true);
  window.addEventListener("keyup", onDragKey, true);
  window.addEventListener("blur", cancelDrag);
  dragMove(e);
  g.drag.scrollRaf = requestAnimationFrame(autoScrollTick);
}

function setCopy(on) {
  const d = g.drag;
  if (!d) return;
  d.copy = !!on;
  document.body.classList.toggle("bg-drag-copy", d.copy);
}

function dragMove(e) {
  const d = g.drag;
  if (!d) return;
  d.x = e.clientX;
  d.y = e.clientY;
  setCopy(e.altKey);
  d.ghost.style.transform = `translate(${Math.round(d.x - d.offX)}px, ${Math.round(d.y - d.offY)}px)`;
  if (d.raf) return;
  d.raf = requestAnimationFrame(() => {
    if (!g.drag) return;
    g.drag.raf = 0;
    updateDragTarget();
  });
}

/**
 * P2-6：落点紧挨着的上一项（同一层的前一个列表项；落在顶层块前面时是前面那个列表的最后一项）。
 * 被拖的是列表项、鼠标越过它内容起点 NEST_X 以上时返回它（松手后放进它里面当子项）；否则 null。
 */
function nestTarget(t, d) {
  if (!t || !d || !d.items) return null;
  const ref = t.ref;
  let prev = null;
  if (ref.tagName === "LI") {
    prev = t.where === "after" ? ref : ref.previousElementSibling;
  } else if (t.where === "before" && ref.parentElement === g.root) {
    const ps = visibleSibling(ref, -1);
    if (ps && isListEl(ps)) prev = [...ps.children].filter((c) => c.tagName === "LI").pop() || null;
  }
  if (!prev || prev.tagName !== "LI" || !prev.getClientRects().length) return null;
  if (d.units.some((u) => u === prev || u.contains(prev))) return null;
  return d.x - prev.getBoundingClientRect().left > NEST_X ? prev : null;
}

/** 鼠标处的落点（带 P2-6 的 nest：要放进哪一项当子项）；放回原位、放进自己里面返回 null */
function computeTarget(d, copy) {
  const t = dropTargetAt(d.x, d.y, { items: d.items });
  if (!t) return null;
  const own = !copy && d.units.some((u) => u === t.ref || u.contains(t.ref));
  if (!own) {
    const nest = nestTarget(t, d);
    return nest ? { ...t, nest } : t;
  }
  // 拖着列表项在原地往右挪：落点就是自己的位置，换成「上一项后面」再看要不要放进上一项
  if (d.items && d.units.includes(t.ref)) {
    const prev = t.ref.previousElementSibling;
    if (prev && prev.tagName === "LI" && !d.units.includes(prev)) {
      const alt = { ref: prev, where: "after" };
      const nest = nestTarget(alt, d);
      if (nest) return { ...alt, nest };
    }
  }
  return null;
}

function updateDragTarget() {
  const d = g.drag;
  if (!d) return;
  const t = computeTarget(d, d.copy);
  d.target = t;
  if (t) showLine(t);
  else hideLine();
}

/** 边缘带自动滚动：离边越近越快 */
function autoScrollTick() {
  const d = g.drag;
  if (!d) return;
  const root = g.root;
  const rb = root.getBoundingClientRect();
  let dy = 0;
  if (d.y < rb.top + EDGE) dy = -speed((rb.top + EDGE - d.y) / EDGE);
  else if (d.y > rb.bottom - EDGE) dy = speed((d.y - (rb.bottom - EDGE)) / EDGE);
  if (dy) {
    const before = root.scrollTop;
    root.scrollTop = before + dy;
    if (root.scrollTop !== before) updateDragTarget();
  }
  d.scrollRaf = requestAnimationFrame(autoScrollTick);
}

function speed(f) {
  const k = Math.min(1, Math.max(0, f));
  return Math.round(2 + k * k * 26);
}

function onDragKey(e) {
  if (!g.drag) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "keydown") cancelDrag();
    return;
  }
  if (e.key === "Alt") setCopy(e.type === "keydown");
}

function teardownDrag() {
  const d = g.drag;
  if (!d) return null;
  g.drag = null;
  if (d.raf) cancelAnimationFrame(d.raf);
  if (d.scrollRaf) cancelAnimationFrame(d.scrollRaf);
  d.ghost.remove();
  d.units.forEach((u) => u.removeAttribute("data-tmp-drag-src"));
  document.body.classList.remove("bg-dragging", "bg-drag-copy");
  g.handle.classList.remove("is-dragging");
  window.removeEventListener("keydown", onDragKey, true);
  window.removeEventListener("keyup", onDragKey, true);
  window.removeEventListener("blur", cancelDrag);
  releaseCapture(d.pointerId);
  hideLine();
  hideHandleNow();
  invalidate();
  return d;
}

function cancelDrag() {
  teardownDrag();
}

function endDrag(e) {
  const d = g.drag;
  if (!d) return;
  d.x = e.clientX;
  d.y = e.clientY;
  const copy = d.copy || !!e.altKey;
  // 编辑区外松手算取消
  const rb = g.root.getBoundingClientRect();
  const inside = d.x >= rb.left && d.x <= rb.right && d.y >= rb.top && d.y <= rb.bottom;
  const target = inside ? computeTarget(d, copy) : null;
  const nest = target ? target.nest || null : null;
  teardownDrag();
  if (!target) return;
  g.suppressed = true;
  g.suppressAt = { x: d.x, y: d.y };
  const drop = (units) => {
    let placed = [];
    if (!units.length || !target.ref.isConnected) return;
    g.root.focus({ preventScroll: true });
    withBlockHistory(() => {
      // P2-6：越过上一项内容起点 → 放进上一项当子项；否则落在蓝线处
      placed = nest && nest.isConnected ? nestUnits(units, nest, { copy }) : placeUnits(units, target.ref, target.where, { copy });
      if (!placed.length) return false;
      placeCaretInUnit(placed[placed.length - 1], "end");
      return true;
    });
    placed.forEach((el) => flashBlock(el));
  };
  // P2-2：拖的是已折叠的标题，先问要不要连同折叠的内容一起移动（⌥ 拖动放副本时也一样；UI-53 叫「创建副本」）
  withFoldedUnits(d.units, copy ? BLOCK_ACTION_LABEL.duplicate : "移动", drop);
}

/* ------------------------------------------------------------------ */
/* 文件拖入（P1-10）                                                   */
/* ------------------------------------------------------------------ */

function hasFiles(dt) {
  if (!dt || !dt.types) return false;
  return [...dt.types].includes("Files");
}

function onWindowDragOver(e) {
  if (g.drag || !hasFiles(e.dataTransfer)) return;
  g.filePoint = { x: e.clientX, y: e.clientY };
  // 收不到 dragover 了（拖出窗口、松手到别处）就收起线
  clearTimeout(g.fileTimer);
  g.fileTimer = setTimeout(hideLine, 250);
  if (g.fileRaf) return;
  g.fileRaf = requestAnimationFrame(() => {
    g.fileRaf = 0;
    const pt = g.filePoint;
    const t = pt ? dropTargetAt(pt.x, pt.y, { items: false }) : null;
    if (t) showLine(t);
    else hideLine();
  });
}

/**
 * onDrop 一开始就调用（读文件夹是异步的，DOM 可能会变，所以记块的引用，不记坐标）：
 * 落点在编辑区里返回 { ref, where }，否则 null（保持原来的插入位置）。顺手收起落点线。
 */
export function takeFileDropTarget(e) {
  clearTimeout(g.fileTimer);
  if (g.fileRaf) cancelAnimationFrame(g.fileRaf);
  g.fileRaf = 0;
  hideLine();
  if (!e || !hasFiles(e.dataTransfer)) return null;
  const t = dropTargetAt(e.clientX, e.clientY, { items: false });
  return t && t.ref && t.ref.parentElement === g.root ? t : null;
}

/** 把整块节点（图片段落）插到 takeFileDropTarget 记下的落点；落点块已经不在了返回 false（调用方走原来的逻辑） */
export function insertAtDropTarget(nodes, t) {
  const root = g.root;
  if (!root || !t || !t.ref || !t.ref.isConnected || t.ref.parentElement !== root || !nodes || !nodes.length) return false;
  let anchor = t.ref;
  nodes.forEach((n, i) => {
    if (i === 0 && t.where === "before") anchor.before(n);
    else anchor.after(n);
    anchor = n;
  });
  return true;
}

/** E17：编辑区里拖动选中的文字放回编辑区，交给浏览器原生处理（随后的 input 事件会同步 Markdown） */
export function isInternalTextDrop(e) {
  return !!(
    g.internalDrag &&
    e &&
    !hasFiles(e.dataTransfer) &&
    g.root &&
    e.target &&
    e.target.nodeType === Node.ELEMENT_NODE &&
    g.root.contains(e.target) &&
    isRich()
  );
}

/* ------------------------------------------------------------------ */
/* 点页边（E6）                                                        */
/* ------------------------------------------------------------------ */

/**
 * 编辑区根节点上的 mousedown（点在留白、段间空隙、最后一块下面）。返回 true 表示已经处理：
 *   - 点在滚动条上：什么都不做，让滚动条照常工作
 *   - 点在左右留白或段间空隙：x 夹到内容列以内，用 caretRangeFromPoint 把光标放进同一行最近的块
 * 返回 false：点在最后一块的底边以下，调用方照旧 focusRichEnd()。
 */
export function handleMarginMouseDown(e) {
  const root = g.root;
  if (!root || !e) return false;
  const rb = root.getBoundingClientRect();
  if (e.clientX > rb.left + root.clientLeft + root.clientWidth || e.clientY > rb.top + root.clientTop + root.clientHeight) {
    return true; // 滚动条
  }
  const kids = [...root.children].filter((el) => el.getClientRects().length);
  if (!kids.length) return false;
  const last = kids[kids.length - 1].getBoundingClientRect();
  if (e.clientY > last.bottom) return false;
  e.preventDefault();
  invalidate();
  const unit = unitAtY(e.clientY);
  root.focus({ preventScroll: true });
  if (!unit) return true;
  const ur = unit.getBoundingClientRect();
  const { left, right } = contentBox();
  const lo = Math.max(left, ur.left) + 2;
  const hi = Math.min(right, ur.right) - 2;
  const x = hi > lo ? Math.min(Math.max(e.clientX, lo), hi) : lo;
  const line = firstLineRect(unit);
  const topY = line ? line.top + 1 : ur.top + 1;
  const y = Math.min(Math.max(e.clientY, topY), ur.bottom - 2);
  const range = typeof document.caretRangeFromPoint === "function" ? document.caretRangeFromPoint(x, y) : null;
  const sc = range && range.startContainer;
  const ok =
    sc &&
    sc !== root &&
    root.contains(sc) &&
    !(sc.nodeType === Node.ELEMENT_NODE && (sc.tagName === "HR" || sc.tagName === "IMG"));
  if (ok) {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } else {
    placeCaretInUnit(unit, e.clientY < (ur.top + ur.bottom) / 2 ? "start" : "end");
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

function buildLayer() {
  const card = g.card;
  let layer = document.getElementById("block-gutter");
  if (!layer || !card.contains(layer)) {
    layer = document.createElement("div");
    layer.id = "block-gutter";
    layer.className = "block-gutter";
    card.appendChild(layer);
  }
  layer.innerHTML = "";

  const handle = document.createElement("div");
  handle.className = "bg-handle";
  const plus = document.createElement("button");
  plus.type = "button";
  plus.className = "bg-btn bg-plus";
  plus.tabIndex = -1;
  // UI-52：修饰键按平台写（Mac ⌥，Windows Alt）
  plus.title = platformKeysIn("点击在下方插入新块；⌥+点击在上方插入");
  plus.setAttribute("aria-label", "插入新块");
  plus.innerHTML = ICON_PLUS;
  const grip = document.createElement("button");
  grip.type = "button";
  grip.className = "bg-btn bg-grip";
  grip.tabIndex = -1;
  // UI-53：按住 ⌥ 放下的是原地多一份，叫「创建副本」，和写剪贴板的「复制」分开
  grip.title = platformKeysIn("拖动可移动（按住 ⌥ 拖动是创建副本）\n点击打开块菜单");
  grip.setAttribute("aria-label", "块菜单");
  grip.innerHTML = ICON_GRIP;
  handle.appendChild(plus);
  handle.appendChild(grip);
  // P2-2：H1–H3 的 ▸/▾（只在编辑区折叠，不进存储）
  const fold = document.createElement("button");
  fold.type = "button";
  fold.className = "bg-btn bg-fold";
  fold.tabIndex = -1;
  fold.innerHTML = ICON_FOLD;
  handle.appendChild(fold);
  g.foldBtn = fold;
  fold.addEventListener("click", (e) => {
    e.preventDefault();
    const unit = g.unit;
    if (!unit || !unit.isConnected || !isRich()) return;
    toggleFold(unit);
    invalidate();
    if (unit.isConnected) {
      syncFoldBtn(unit);
      placeHandle(unit);
    }
  });
  layer.appendChild(handle);

  const line = document.createElement("div");
  line.className = "bg-drop-line";
  layer.appendChild(line);

  g.layer = layer;
  g.handle = handle;
  g.plusBtn = plus;
  g.gripBtn = grip;
  g.line = line;

  // 按下不抢编辑区焦点、不选中文字
  handle.addEventListener("mousedown", (e) => e.preventDefault());
  plus.addEventListener("click", (e) => {
    e.preventDefault();
    onPlus(e.altKey);
  });
  grip.addEventListener("pointerdown", onGripPointerDown);
  grip.addEventListener("pointermove", onGripPointerMove);
  grip.addEventListener("pointerup", onGripPointerUp);
  grip.addEventListener("pointercancel", onGripPointerCancel);
  grip.addEventListener("lostpointercapture", () => {
    if (g.drag) cancelDrag();
  });
  grip.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    g.press = null;
    openMenuFor(g.unit);
  });
}

/**
 * hooks：
 *   root            #wysiwyg
 *   isRich()        是否富文本模式
 *   isBusy()        斜杠菜单 / 链接面板 / 浮条开着（这时不显示手柄）
 *   slashMenu       #slash-menu（关掉时收拾「+」留下的「/」）
 *   openSlash(block, offset)   在 block 的第 offset 个字（「/」）处打开斜杠菜单
 *   applyTagStyle(el) / commitHistory() / syncFromRich() / hideBubble() / closeSlash()
 */
export function initBlockGutter(hooks = {}) {
  const root = hooks.root;
  if (!root || g.root) return;
  g.root = root;
  g.hooks = hooks;
  g.card = root.closest(".editor-card") || root.parentElement;
  buildLayer();

  g.card.addEventListener("mousemove", onMouseMove, { passive: true });
  g.card.addEventListener("mouseleave", () => {
    g.mouse = { x: -1, y: -1 };
    hideHandle();
  });
  root.addEventListener("keydown", (e) => {
    if (["Shift", "Meta", "Control", "Alt", "CapsLock"].includes(e.key)) return;
    suppress();
  });
  root.addEventListener("compositionstart", () => {
    g.composing = true;
    suppress();
  });
  root.addEventListener("compositionend", () => {
    g.composing = false;
  });
  root.addEventListener(
    "scroll",
    () => {
      if (g.drag) return;
      if (g.pinned || g.visible) scheduleHover();
    },
    { passive: true }
  );
  // 图片加载完、换主题、输入：块的位置变了，缓存作废
  root.addEventListener("load", invalidate, true);
  if (typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      invalidate();
      if (g.unit && !g.unit.isConnected) hideHandle();
      if (!isRich()) {
        hideHandleNow();
        hideLine();
      }
    }).observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
  }
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(invalidate).observe(root);
  window.addEventListener("resize", () => {
    invalidate();
    hideHandle();
  });
  window.addEventListener("blur", () => hideHandle());
  watchSlashMenu();

  // E17：编辑区里拖动选中的文字；图片别用原生拖动（会把图塞进别的段落），挪图片用 ⋮⋮
  root.addEventListener("dragstart", (e) => {
    const t = e.target;
    if (t && t.nodeType === Node.ELEMENT_NODE && t.tagName === "IMG") {
      e.preventDefault();
      return;
    }
    g.internalDrag = true;
  });
  document.addEventListener("dragend", () => {
    g.internalDrag = false;
  });
  // P1-10：文件拖进来时画落点线（window 级的 dragover 已经在 app.js 里 preventDefault）
  window.addEventListener("dragover", onWindowDragOver);
  window.addEventListener("drop", () => {
    clearTimeout(g.fileTimer);
    hideLine();
    setTimeout(() => {
      g.internalDrag = false;
    }, 0);
  });
}
