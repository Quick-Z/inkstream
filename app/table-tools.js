/**
 * 墨川 — 表格增强（P1-7）
 *
 *   - 悬停表格：当前行左侧、当前列顶部各浮出一个手柄（挂在 body 下，不进 contenteditable）
 *       行菜单：上方插入、下方插入、创建行副本、上移、下移、删除行
 *       列菜单：左侧插入、右侧插入、左对齐、居中、右对齐、左移、右移、删除列
 *     节奏和别的悬停浮层一致（UI-64）：停留 300ms 出现，离开 200ms 收起（block-ops.js 的 HOVER_SHOW_MS / HOVER_HIDE_MS）
 *   - 键盘（UI-68 / UI-39）：块菜单（Esc 选中表格后 ⌘/，或点 ⋮⋮）里有「表格」一组：「行操作…」「列操作…」，
 *     按光标最后所在的单元格打开同一份行 / 列菜单；菜单打开时焦点进菜单（menu-keys.js：↑↓ / Home / End / Enter，
 *     Esc 关掉并把光标放回原处）
 *   - 列对齐记在每个单元格的 data-align 上（主题样式会整个覆盖 style，所以不能只靠 style.textAlign）；
 *     richtext.js 的 serializeTable 按首行的 data-align 输出 :--- / :---: / ---:，编辑区靠 code-table.css 显示
 *   - 单元格里按回车：跳到下一行同一列，最后一行就新加一行；⇧回车：不换行，只提示
 *   - 光标在单元格里按 ⌘⇧↑ / ⌘⇧↓：移动整行（表格外按才是移动整个表格，那是 block-ops.js 的事）
 *   - Tab 跳格、最后一格 Tab 加一行（原来的 moveTableCell）也走这里，新行带上各列的对齐
 *
 * 首行固定是表头（GFM 一定有表头），不提供表头开关；结构改动后统一按「首行 th、其余 td」重建行组。
 * 每次改动一步撤销（block-ops.js 的 withBlockHistory）。
 *
 * 接入：app.js 在 initEditorEnhancements 里调用 initTableTools({ root, applyTagStyle, isRich, toast })；
 * onRichKeydown 在块操作之前调 tableRowMoveKey(e)，回车分支调 tableEnter(cell, shift)，moveTableCell 调 tableTab(cell, dir)。
 */

import {
  withBlockHistory,
  placeCaretIn,
  caretIn,
  blockKeyAction,
  targetUnits,
  shakeBlock,
  blockKind,
  HOVER_SHOW_MS,
  HOVER_HIDE_MS
} from "./block-ops.js";
import { registerBlockMenuEntry } from "./block-menu.js";
import { attachMenuKeys } from "./menu-keys.js";
import { platformKey } from "./keys.js";
import { BLOCK_ACTION_LABEL } from "./block-labels.js";

export const TABLE_ALIGNS = ["left", "center", "right"];

const ctx = {
  root: null,
  applyTagStyle: () => {},
  isRich: () => true,
  toast: () => {}
};

/* ------------------------------------------------------------------ */
/* 表格结构                                                            */
/* ------------------------------------------------------------------ */

const isCell = (el) => !!el && (el.tagName === "TD" || el.tagName === "TH");

function rowCells(tr) {
  return [...tr.children].filter(isCell);
}

/** 单元格的对齐：data-align 优先，其次 HTML 的 align 属性；没有返回 "" */
export function cellAlign(cell) {
  if (!cell) return "";
  const v = String(cell.getAttribute("data-align") || cell.getAttribute("align") || "").toLowerCase();
  return TABLE_ALIGNS.includes(v) ? v : "";
}

function setCellAlign(cell, align) {
  if (align) {
    cell.setAttribute("data-align", align);
    cell.style.textAlign = align;
  } else {
    // 不去动 style：主题给 th 的 text-align:left 要留着，删掉就成了浏览器默认的居中
    cell.removeAttribute("data-align");
  }
  cell.removeAttribute("align");
}

/** 表格的行、单元格矩阵、列数、各列对齐（按首行） */
function readGrid(table) {
  const rows = [...table.rows].filter((tr) => tr.closest("table") === table);
  const cells = rows.map(rowCells);
  const width = Math.max(1, ...cells.map((r) => r.length));
  const head = cells[0] || [];
  const align = Array.from({ length: width }, (_, c) => cellAlign(head[c]));
  return { rows, cells, width, align };
}

/** 单元格在表格里的位置 { table, r, c } */
function locate(cell) {
  const table = cell && cell.closest("table");
  if (!table || !ctx.root || !ctx.root.contains(table)) return null;
  const grid = readGrid(table);
  const r = grid.rows.indexOf(cell.parentElement);
  const c = r >= 0 ? grid.cells[r].indexOf(cell) : -1;
  if (r < 0 || c < 0) return null;
  return { table, r, c, grid };
}

/** 选区起点所在的单元格（不在编辑区的表格里返回 null） */
export function caretCell() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !ctx.root) return null;
  const n = sel.getRangeAt(0).startContainer;
  const el = n && (n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement);
  const cell = el && el.closest("td, th");
  return cell && ctx.root.contains(cell) ? cell : null;
}

function blankCellNeeded(el) {
  return !el.textContent.replace(/\u200b/g, "").trim() && !el.querySelector("img");
}

/**
 * 按矩阵重建行组：matrix[r][c] 是旧单元格（内容整体搬过来）或 null（空格子）。
 * 首行一律 th 放进 thead，其余 td 放进 tbody；每格套主题样式和列对齐。返回新单元格矩阵。
 */
function rebuild(table, matrix, align) {
  const width = align.length;
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  const out = matrix.map((row, r) => {
    const tr = document.createElement("tr");
    const cells = [];
    for (let c = 0; c < width; c++) {
      const el = document.createElement(r === 0 ? "th" : "td");
      const src = row[c];
      if (src) while (src.firstChild) el.appendChild(src.firstChild);
      if (blankCellNeeded(el)) el.innerHTML = "<br>";
      ctx.applyTagStyle(el);
      setCellAlign(el, align[c] || "");
      tr.appendChild(el);
      cells.push(el);
    }
    (r === 0 ? thead : tbody).appendChild(tr);
    return cells;
  });
  [...table.children].forEach((ch) => {
    if (/^(THEAD|TBODY|TFOOT|TR)$/.test(ch.tagName)) ch.remove();
  });
  table.appendChild(thead);
  if (tbody.children.length) table.appendChild(tbody);
  return out;
}

function focusRoot() {
  if (ctx.root && document.activeElement !== ctx.root) ctx.root.focus({ preventScroll: true });
}

function placeIn(cell, pos) {
  if (!cell) return;
  focusRoot();
  placeCaretIn(cell, pos || null);
}

/** 整张表删掉，原地留一个空段落 */
function removeTable(table) {
  withBlockHistory(() => {
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    ctx.applyTagStyle(p);
    table.replaceWith(p);
    focusRoot();
    placeCaretIn(p, { start: 0, end: 0 });
    return true;
  });
  return true;
}

/**
 * 对 cell 所在的行 / 列做一次操作（一步撤销）。返回是否改动了文稿。
 * op：row-above / row-below / row-dup / row-del / row-up / row-down / row-append
 *     col-left / col-right / col-del / col-move-left / col-move-right / align-left / align-center / align-right
 * opts.col：row-append 之后光标去哪一列（默认当前列）
 */
export function tableOp(cell, op, opts = {}) {
  const loc = locate(cell);
  if (!loc) return false;
  const { table, r, c, grid } = loc;
  const W = grid.width;
  const matrix = grid.cells.map((row) => Array.from({ length: W }, (_, j) => row[j] || null));
  const align = grid.align.slice();
  const H = matrix.length;
  const blankRow = () => Array.from({ length: W }, () => null);
  // 光标原来就在这一格：操作完放回同一个字后面
  const pos = caretCell() === cell ? caretIn(cell) : null;
  let tr = r;
  let tc = c;
  let caret = pos;

  const swap = (arr, i, j) => {
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  };

  switch (op) {
    case "row-above":
      matrix.splice(r, 0, blankRow());
      caret = { start: 0, end: 0 };
      break;
    case "row-below":
      matrix.splice(r + 1, 0, blankRow());
      tr = r + 1;
      caret = { start: 0, end: 0 };
      break;
    case "row-append":
      matrix.push(blankRow());
      tr = H;
      tc = Number.isInteger(opts.col) ? Math.min(Math.max(0, opts.col), W - 1) : c;
      caret = { start: 0, end: 0 };
      break;
    case "row-dup":
      matrix.splice(r + 1, 0, matrix[r].map((src) => (src ? src.cloneNode(true) : null)));
      tr = r + 1;
      break;
    case "row-del":
      if (H <= 1) return removeTable(table);
      matrix.splice(r, 1);
      tr = Math.min(r, matrix.length - 1);
      caret = null;
      break;
    case "row-up":
    case "row-down": {
      const to = op === "row-up" ? r - 1 : r + 1;
      if (to < 0 || to >= H) {
        shakeBlock(grid.rows[r]);
        return false;
      }
      swap(matrix, r, to);
      tr = to;
      break;
    }
    case "col-left":
      matrix.forEach((row) => row.splice(c, 0, null));
      align.splice(c, 0, "");
      caret = { start: 0, end: 0 };
      break;
    case "col-right":
      matrix.forEach((row) => row.splice(c + 1, 0, null));
      align.splice(c + 1, 0, "");
      tc = c + 1;
      caret = { start: 0, end: 0 };
      break;
    case "col-del":
      if (W <= 1) return removeTable(table);
      matrix.forEach((row) => row.splice(c, 1));
      align.splice(c, 1);
      tc = Math.min(c, W - 2);
      caret = null;
      break;
    case "col-move-left":
    case "col-move-right": {
      const to = op === "col-move-left" ? c - 1 : c + 1;
      if (to < 0 || to >= W) {
        shakeBlock(table);
        return false;
      }
      matrix.forEach((row) => swap(row, c, to));
      swap(align, c, to);
      tc = to;
      break;
    }
    case "align-left":
    case "align-center":
    case "align-right": {
      const v = op.slice("align-".length);
      // 再点一次当前的对齐方式：回到默认（分隔行写 ---）
      align[c] = align[c] === v ? "" : v;
      break;
    }
    default:
      return false;
  }

  const done = withBlockHistory(() => {
    const cells = rebuild(table, matrix, align);
    const row = cells[tr] || cells[cells.length - 1] || [];
    placeIn(row[tc] || row[row.length - 1], caret);
    return true;
  });
  hideHandles();
  return done !== false;
}

/* ------------------------------------------------------------------ */
/* 键盘                                                                */
/* ------------------------------------------------------------------ */

/** 单元格里的 ↩ / ⇧↩（调用方已经 preventDefault） */
export function tableEnter(cell, shift) {
  if (shift) {
    ctx.toast("表格单元格里不能换行");
    return true;
  }
  const loc = locate(cell);
  if (!loc) return false;
  const { r, c, grid } = loc;
  if (r < grid.rows.length - 1) {
    const next = grid.cells[r + 1];
    placeIn(next[c] || next[next.length - 1], null);
    return true;
  }
  return tableOp(cell, "row-append");
}

/** 单元格里的 Tab / ⇧Tab：下一格 / 上一格，最后一格再按就加一行（Typora） */
export function tableTab(cell, dir) {
  const table = cell && cell.closest("table");
  if (!table) return false;
  const cells = [...table.querySelectorAll("th, td")].filter((x) => x.closest("table") === table);
  const i = cells.indexOf(cell) + (dir < 0 ? -1 : 1);
  if (i < 0) return false;
  if (i >= cells.length) return tableOp(cell, "row-append", { col: 0 });
  placeIn(cells[i], null);
  return true;
}

/** ⌘⇧↑ / ⌘⇧↓ 且光标在单元格里（没有块选择）：移动整行。处理了返回 true */
export function tableRowMoveKey(e) {
  const act = blockKeyAction(e);
  if (!act || act.type !== "move") return false;
  const picked = targetUnits();
  if (picked.selected) return false;
  const cell = caretCell();
  if (!cell) return false;
  e.preventDefault();
  tableOp(cell, act.dir < 0 ? "row-up" : "row-down");
  return true;
}

/* ------------------------------------------------------------------ */
/* 悬停手柄 + 菜单                                                      */
/* ------------------------------------------------------------------ */

const ui = {
  rowBtn: null,
  colBtn: null,
  focus: null,
  menu: null,
  cell: null,
  menuCell: null,
  menuKind: "",
  hideTimer: 0,
  showTimer: 0,
  pendingCell: null,
  /** 光标最后待过的单元格：从块菜单（键盘）打开行 / 列菜单时按它定位 */
  lastCaretCell: null,
  /** 打开菜单前的选区：Esc 关菜单时放回去 */
  menuRange: null,
  detachKeys: null,
  raf: 0,
  lastTarget: null
};

const GRIP_ROW =
  '<svg viewBox="0 0 10 16" width="8" height="13" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="3" r="1.3"/><circle cx="7" cy="3" r="1.3"/><circle cx="3" cy="8" r="1.3"/><circle cx="7" cy="8" r="1.3"/><circle cx="3" cy="13" r="1.3"/><circle cx="7" cy="13" r="1.3"/></g></svg>';
const GRIP_COL =
  '<svg viewBox="0 0 16 10" width="13" height="8" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="3" r="1.3"/><circle cx="8" cy="3" r="1.3"/><circle cx="13" cy="3" r="1.3"/><circle cx="3" cy="7" r="1.3"/><circle cx="8" cy="7" r="1.3"/><circle cx="13" cy="7" r="1.3"/></g></svg>';
const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

const KEY_UP = platformKey("⌘⇧↑");
const KEY_DOWN = platformKey("⌘⇧↓");

/* 块菜单「表格」组的图标：20 网格、线宽 1.25，和块菜单其余图标一套 */
const svg20 = (body) =>
  `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICON_ROWS = svg20('<rect x="2.75" y="4.25" width="14.5" height="11.5" rx="2"/><path d="M2.75 8.1h14.5"/><path d="M2.75 11.9h14.5"/>');
const ICON_COLS = svg20('<rect x="2.75" y="4.25" width="14.5" height="11.5" rx="2"/><path d="M7.6 4.25v11.5"/><path d="M12.4 4.25v11.5"/>');

function makeHandle(kind) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ink-table-handle is-${kind}`;
  btn.hidden = true;
  btn.title = kind === "row" ? "行操作" : "列操作";
  btn.setAttribute("aria-label", btn.title);
  btn.innerHTML = kind === "row" ? GRIP_ROW : GRIP_COL;
  btn.addEventListener("mousedown", (e) => e.preventDefault());
  btn.addEventListener("mouseenter", () => {
    cancelHide();
    showFocus(kind);
  });
  btn.addEventListener("mouseleave", () => {
    if (!menuOpen()) hideFocus();
    scheduleHide();
  });
  btn.addEventListener("click", () => {
    if (menuOpen() && ui.menuKind === kind) closeMenu();
    else openMenu(kind);
  });
  document.body.appendChild(btn);
  return btn;
}

function buildUi() {
  ui.rowBtn = makeHandle("row");
  ui.colBtn = makeHandle("col");
  ui.focus = document.createElement("div");
  ui.focus.className = "ink-table-focus";
  ui.focus.hidden = true;
  document.body.appendChild(ui.focus);
}

function menuOpen() {
  return !!ui.menu && !ui.menu.hidden;
}

function cancelHide() {
  clearTimeout(ui.hideTimer);
  ui.hideTimer = 0;
}

function cancelShow() {
  clearTimeout(ui.showTimer);
  ui.showTimer = 0;
  ui.pendingCell = null;
}

function scheduleHide(delay = HOVER_HIDE_MS) {
  if (menuOpen() || ui.hideTimer) return;
  ui.hideTimer = setTimeout(() => {
    ui.hideTimer = 0;
    hideHandles();
  }, delay);
}

export function hideHandles() {
  cancelHide();
  cancelShow();
  if (ui.rowBtn) ui.rowBtn.hidden = true;
  if (ui.colBtn) ui.colBtn.hidden = true;
  hideFocus();
  closeMenu();
  ui.cell = null;
}

function rectsFor(cell) {
  const table = cell.closest("table");
  const tr = cell.parentElement;
  return {
    table: table.getBoundingClientRect(),
    row: tr.getBoundingClientRect(),
    cell: cell.getBoundingClientRect(),
    box: ctx.root.getBoundingClientRect()
  };
}

function positionHandles() {
  const cell = ui.cell;
  if (!cell || !ui.rowBtn) return;
  if (!cell.isConnected || !ctx.isRich()) {
    hideHandles();
    return;
  }
  const { table, row, cell: cr, box } = rectsFor(cell);
  const rowMid = row.top + row.height / 2;
  const rowVisible = rowMid > box.top && rowMid < box.bottom;
  ui.rowBtn.hidden = !rowVisible;
  if (rowVisible) {
    ui.rowBtn.style.left = `${Math.round(table.left - 8)}px`;
    ui.rowBtn.style.top = `${Math.round(rowMid - 11)}px`;
  }
  const colVisible = table.top > box.top - 4 && table.top < box.bottom;
  ui.colBtn.hidden = !colVisible;
  if (colVisible) {
    ui.colBtn.style.left = `${Math.round(cr.left + cr.width / 2 - 11)}px`;
    ui.colBtn.style.top = `${Math.round(table.top - 8)}px`;
  }
}

function showHandles(cell) {
  if (!ui.rowBtn) buildUi();
  cancelHide();
  ui.cell = cell;
  positionHandles();
}

/** 手柄 / 菜单对应的那一整行或整列描个边，免得点错 */
function showFocus(kind) {
  const cell = ui.menuCell || ui.cell;
  if (!cell || !cell.isConnected || !ui.focus) return;
  const { table, row, cell: cr } = rectsFor(cell);
  const r = kind === "row" ? { left: table.left, top: row.top, width: table.width, height: row.height } : { left: cr.left, top: table.top, width: cr.width, height: table.height };
  Object.assign(ui.focus.style, {
    left: `${Math.round(r.left)}px`,
    top: `${Math.round(r.top)}px`,
    width: `${Math.round(r.width)}px`,
    height: `${Math.round(r.height)}px`
  });
  ui.focus.hidden = false;
}

function hideFocus() {
  if (ui.focus) ui.focus.hidden = true;
}

function onPointerMove(e) {
  ui.lastTarget = e.target;
  if (ui.raf) return;
  ui.raf = requestAnimationFrame(() => {
    ui.raf = 0;
    if (menuOpen()) return;
    const t = ui.lastTarget;
    const el = t && (t.nodeType === Node.ELEMENT_NODE ? t : t.parentElement);
    if (!el) return;
    if ((ui.rowBtn && ui.rowBtn.contains(el)) || (ui.colBtn && ui.colBtn.contains(el))) {
      cancelHide();
      return;
    }
    const cell = ctx.isRich() && ctx.root && ctx.root.contains(el) ? el.closest("td, th") : null;
    if (cell && ctx.root.contains(cell)) {
      // 手柄已经出来了：跟着鼠标换格子，不再等；还没出来：停留 300ms 再出（UI-64），一路划过表格不闪
      if (ui.cell) {
        showHandles(cell);
        return;
      }
      cancelHide();
      ui.pendingCell = cell;
      if (!ui.showTimer) {
        ui.showTimer = setTimeout(() => {
          const target = ui.pendingCell;
          ui.showTimer = 0;
          ui.pendingCell = null;
          if (target && target.isConnected && ctx.isRich() && !menuOpen()) showHandles(target);
        }, HOVER_SHOW_MS);
      }
    } else {
      cancelShow();
      if (ui.cell) scheduleHide();
    }
  });
}

function menuItems(kind, loc) {
  const { r, c, grid } = loc;
  if (kind === "row") {
    return [
      { op: "row-above", label: "在上方插入" },
      { op: "row-below", label: "在下方插入" },
      // UI-53：原地多一行叫「创建行副本」，「复制」只指写进剪贴板
      { op: "row-dup", label: BLOCK_ACTION_LABEL.duplicateRow },
      { sep: true },
      { op: "row-up", label: "上移", hint: KEY_UP, disabled: r <= 0 },
      { op: "row-down", label: "下移", hint: KEY_DOWN, disabled: r >= grid.rows.length - 1 },
      { sep: true },
      { op: "row-del", label: grid.rows.length <= 1 ? "删除表格" : "删除行", danger: true }
    ];
  }
  const cur = grid.align[c] || "";
  return [
    { op: "col-left", label: "在左侧插入" },
    { op: "col-right", label: "在右侧插入" },
    { sep: true },
    { op: "align-left", label: "左对齐", checked: cur === "left" },
    { op: "align-center", label: "居中", checked: cur === "center" },
    { op: "align-right", label: "右对齐", checked: cur === "right" },
    { sep: true },
    { op: "col-move-left", label: "左移", disabled: c <= 0 },
    { op: "col-move-right", label: "右移", disabled: c >= grid.width - 1 },
    { sep: true },
    { op: "col-del", label: grid.width <= 1 ? "删除表格" : "删除列", danger: true }
  ];
}

function openMenu(kind) {
  const cell = ui.cell;
  const loc = cell && locate(cell);
  if (!loc) return;
  if (!ui.menu) {
    ui.menu = document.createElement("div");
    ui.menu.className = "ink-table-menu";
    ui.menu.setAttribute("role", "menu");
    ui.menu.hidden = true;
    ui.menu.addEventListener("mousedown", (e) => e.preventDefault());
    document.body.appendChild(ui.menu);
  }
  ui.menuCell = cell;
  ui.menuKind = kind;
  ui.menu.innerHTML = "";
  ui.menu.setAttribute("aria-label", kind === "row" ? "行操作" : "列操作");
  menuItems(kind, loc).forEach((it) => {
    if (it.sep) {
      const s = document.createElement("div");
      s.className = "ink-table-sep";
      ui.menu.appendChild(s);
      return;
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ink-table-item";
    const isAlign = it.op.startsWith("align-");
    b.setAttribute("role", isAlign ? "menuitemradio" : "menuitem");
    if (isAlign) b.setAttribute("aria-checked", it.checked ? "true" : "false");
    if (it.danger) b.classList.add("is-danger");
    if (it.checked) b.classList.add("is-checked");
    b.disabled = !!it.disabled;
    const label = document.createElement("span");
    label.className = "ink-table-item-label";
    label.textContent = it.label;
    b.appendChild(label);
    if (it.hint) {
      const h = document.createElement("kbd");
      h.className = "ink-table-item-hint";
      h.textContent = it.hint;
      b.appendChild(h);
    }
    if (it.checked) b.insertAdjacentHTML("beforeend", CHECK_SVG);
    b.addEventListener("click", () => {
      const target = ui.menuCell;
      // 先把选区放回打开前的位置：tableOp 按「光标原来在不在这一格」决定改完后光标放哪
      closeMenu();
      if (target && target.isConnected) tableOp(target, it.op);
    });
    ui.menu.appendChild(b);
  });
  ui.menu.hidden = false;
  const btn = kind === "row" ? ui.rowBtn : ui.colBtn;
  btn.classList.add("is-open");
  showFocus(kind);
  const b = btn.getBoundingClientRect();
  const w = ui.menu.offsetWidth || 200;
  const h = ui.menu.offsetHeight || 300;
  let left = kind === "row" ? b.right + 6 : b.left;
  let top = kind === "row" ? b.top : b.bottom + 6;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  if (top + h > window.innerHeight - 8) top = Math.max(8, (kind === "row" ? b.bottom : b.top - 6) - h);
  ui.menu.style.left = `${Math.round(left)}px`;
  ui.menu.style.top = `${Math.round(top)}px`;
  // UI-39：菜单打开时焦点进菜单（第一项），↑↓ / Home / End / Enter 可用；Esc 关菜单、选区放回打开前的位置
  const sel = window.getSelection();
  const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  ui.menuRange = range && ctx.root && ctx.root.contains(range.startContainer) ? range.cloneRange() : null;
  if (ui.detachKeys) ui.detachKeys();
  ui.detachKeys = attachMenuKeys(ui.menu, {
    itemSelector: ".ink-table-item",
    focusFirst: "first",
    onClose: () => closeMenu({ refocus: true })
  });
}

/**
 * 关菜单。refocus：键盘关掉（Esc / Tab）时把焦点和选区还给编辑区（打开前没在编辑区里就放进那一格）。
 * 点了菜单项的不用：tableOp 自己会把光标放到改完的位置。
 */
function closeMenu({ refocus = false } = {}) {
  if (!menuOpen()) return;
  const cell = ui.menuCell;
  const range = ui.menuRange;
  const hadFocus = ui.menu.contains(document.activeElement);
  if (ui.detachKeys) ui.detachKeys();
  ui.detachKeys = null;
  ui.menu.hidden = true;
  ui.menuCell = null;
  ui.menuKind = "";
  ui.menuRange = null;
  if (ui.rowBtn) ui.rowBtn.classList.remove("is-open");
  if (ui.colBtn) ui.colBtn.classList.remove("is-open");
  hideFocus();
  if (!(refocus || hadFocus) || !ctx.root) return;
  if (range && ctx.root.contains(range.startContainer)) {
    focusRoot();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } else if (cell && cell.isConnected) {
    placeIn(cell, null);
  }
}

/** 从块菜单（键盘）打开：按光标最后待过的那一格（不在这张表里就用第一行数据格）弹出行 / 列菜单 */
function openMenuFor(table, kind) {
  if (!table || !table.isConnected || !ctx.isRich()) return;
  let cell = ui.lastCaretCell;
  if (!cell || !cell.isConnected || cell.closest("table") !== table) {
    cell = table.querySelector("tbody td") || table.querySelector("td, th");
  }
  if (!cell) return;
  if (!ui.rowBtn) buildUi();
  cancelShow();
  cell.scrollIntoView({ block: "nearest" });
  showHandles(cell);
  openMenu(kind);
}

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

let inited = false;

export function initTableTools(hooks = {}) {
  Object.keys(hooks).forEach((k) => {
    if (hooks[k] !== undefined) ctx[k] = hooks[k];
  });
  if (inited || !ctx.root) return;
  inited = true;

  document.addEventListener("mousemove", onPointerMove, { passive: true });
  // 记下光标最后在哪一格：块菜单「行操作… / 列操作…」按它定位（块选中态下选区已清空，仍用上一次的）
  document.addEventListener("selectionchange", () => {
    const cell = caretCell();
    if (cell) ui.lastCaretCell = cell;
  });
  // UI-68：键盘入口。块菜单里给单个表格加一组「表格」
  registerBlockMenuEntry((units) => {
    if (!units || units.length !== 1 || blockKind(units[0]) !== "table" || !ctx.isRich()) return null;
    return [
      {
        group: "table",
        id: "table-rows",
        label: "行操作…",
        icon: ICON_ROWS,
        title: `在上方 / 下方插入、${BLOCK_ACTION_LABEL.duplicateRow}、上移、下移、删除（按光标所在的行）`,
        aliases: ["row", "rows", "insert row", "hang", "charuhang", "行", "插入行", "删除行", "加一行"],
        run: (list) => openMenuFor(list[0], "row")
      },
      {
        group: "table",
        id: "table-cols",
        label: "列操作…",
        icon: ICON_COLS,
        title: "在左侧 / 右侧插入、对齐、左移、右移、删除（按光标所在的列）",
        aliases: ["column", "col", "align", "insert column", "lie", "duiqi", "charulie", "列", "插入列", "删除列", "对齐", "居中", "左对齐", "右对齐"],
        run: (list) => openMenuFor(list[0], "col")
      }
    ];
  });
  ctx.root.addEventListener("scroll", () => hideHandles(), { passive: true });
  window.addEventListener("resize", () => hideHandles());
  // 打字会改变行高 / 列宽：手柄跟着挪
  ctx.root.addEventListener("input", () => {
    if (ui.cell && !menuOpen()) requestAnimationFrame(positionHandles);
  });
  document.addEventListener(
    "mousedown",
    (e) => {
      const t = e.target;
      const onUi =
        (ui.menu && ui.menu.contains(t)) || (ui.rowBtn && ui.rowBtn.contains(t)) || (ui.colBtn && ui.colBtn.contains(t));
      if (onUi) return;
      if (menuOpen()) closeMenu();
      if (ui.cell && !(ctx.root && ctx.root.contains(t))) hideHandles();
    },
    true
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (!menuOpen()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
      }
    },
    true
  );
}
