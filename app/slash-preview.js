/**
 * 墨川 — 斜杠菜单的预览卡（P2-1）
 *
 * 鼠标悬停或键盘停在某一项超过 400ms，菜单旁边出现一张小卡片：用当前文稿的主题渲染的示例 + 一句说明
 * （素材在 slash.js 的 desc / demo，对齐设置页「编辑器语法」）。
 * - 卡片挂在 body 下（position: fixed），优先放在菜单右边，放不下放左边，两边都放不下（窄窗口）就不显示。
 * - 菜单关掉、重新渲染（搜索词变了）、窗口变化时收起。
 * - 菜单行由 slash-bubble.js 的 renderSlashMenu 画，行上带 data-key / data-turn，这里只读，不改菜单。
 *
 * 接入：app.js 初始化时 initSlashPreview({ menu, getTheme })；键盘上下移动后调用 previewSlashRow(row)。
 */

import { editorHtmlFromMarkdown } from "./richtext.js";
import { applyStyles, themeStyles } from "./themes.js";
import { slashItemByKey } from "./slash.js";

const DELAY = 400;
const CARD_W = 272;
const GAP = 8;
const MARGIN = 12;

let menu = null;
let getTheme = () => "ink";
let card = null;
let timer = 0;
let pendingRow = null;
let shownRow = null;

function ensureCard() {
  if (card && card.isConnected) return card;
  card = document.createElement("div");
  card.className = "slash-preview hidden";
  card.setAttribute("aria-hidden", "true");
  document.body.appendChild(card);
  return card;
}

export function hideSlashPreview() {
  clearTimeout(timer);
  timer = 0;
  pendingRow = null;
  shownRow = null;
  if (card) card.classList.add("hidden");
}

function itemOf(row) {
  if (!row || !row.dataset || !row.dataset.key) return null;
  return slashItemByKey(row.dataset.key, row.dataset.turn === "1") || slashItemByKey(row.dataset.key);
}

function fill(item) {
  const box = ensureCard();
  box.innerHTML = "";
  const theme = (typeof getTheme === "function" && getTheme()) || "ink";
  if (item.demo) {
    const demo = document.createElement("div");
    demo.className = "wysiwyg syntax-render slash-preview-demo";
    try {
      demo.setAttribute("style", themeStyles(theme).body);
      demo.innerHTML = applyStyles(editorHtmlFromMarkdown(item.demo, []), theme);
    } catch (e) {
      demo.textContent = item.demo;
    }
    box.appendChild(demo);
  }
  const text = document.createElement("div");
  text.className = "slash-preview-text";
  const name = document.createElement("div");
  name.className = "slash-preview-name";
  name.textContent = item.turn ? `转换成${item.label}` : item.label;
  text.appendChild(name);
  const desc = item.turn ? `把当前这一块就地转换成「${item.label}」，文字保留。` : item.desc || "";
  if (desc) {
    const p = document.createElement("div");
    p.className = "slash-preview-desc";
    p.textContent = desc;
    text.appendChild(p);
  }
  box.appendChild(text);
}

/** 放在菜单右边（放不下放左边）；两边都放不下返回 false */
function place(row) {
  const box = ensureCard();
  const mr = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left;
  if (mr.right + GAP + CARD_W <= vw - MARGIN) left = mr.right + GAP;
  else if (mr.left - GAP - CARD_W >= MARGIN) left = mr.left - GAP - CARD_W;
  else return false;
  box.style.width = `${CARD_W}px`;
  box.style.left = `${Math.round(left)}px`;
  box.style.top = "0px";
  box.classList.remove("hidden");
  const h = box.offsetHeight;
  const rr = row.getBoundingClientRect();
  // 和那一行顶部对齐，超出窗口就往上挪
  const top = Math.min(Math.max(MARGIN, rr.top - 6), vh - h - MARGIN);
  box.style.top = `${Math.round(Math.max(MARGIN, top))}px`;
  return true;
}

function show(row) {
  timer = 0;
  pendingRow = null;
  if (!menu || menu.classList.contains("hidden") || !row || !row.isConnected) return hideSlashPreview();
  const item = itemOf(row);
  if (!item || (!item.desc && !item.demo && !item.turn)) return hideSlashPreview();
  fill(item);
  if (!place(row)) {
    card.classList.add("hidden");
    shownRow = null;
    return;
  }
  shownRow = row;
}

function schedule(row) {
  if (row && (row === pendingRow || row === shownRow)) return;
  clearTimeout(timer);
  timer = 0;
  pendingRow = row;
  if (!row) {
    // 移出菜单 / 停在「关闭菜单」上：已经出来的卡片收起
    if (card) card.classList.add("hidden");
    shownRow = null;
    return;
  }
  // 已经有卡片了：换一项时直接跟过去，不再等 400ms
  if (shownRow && card && !card.classList.contains("hidden")) {
    show(row);
    return;
  }
  timer = setTimeout(() => show(row), DELAY);
}

/** 键盘上下移动后调用：停够 400ms 出卡片 */
export function previewSlashRow(row) {
  if (!menu) return;
  if (!row || row.classList.contains("slash-close")) return schedule(null);
  schedule(row);
}

/**
 * @param {{ menu: HTMLElement, getTheme?: () => string }} opts
 */
export function initSlashPreview(opts = {}) {
  if (menu || !opts.menu) return;
  menu = opts.menu;
  if (typeof opts.getTheme === "function") getTheme = opts.getTheme;
  menu.addEventListener("mouseover", (e) => {
    const row = e.target.closest && e.target.closest(".slash-item");
    if (!row || row.classList.contains("slash-close")) return schedule(null);
    schedule(row);
  });
  menu.addEventListener("mouseleave", () => schedule(null));
  if (typeof MutationObserver !== "undefined") {
    // 菜单关掉 → 收起；菜单挪了位置（滚动、翻到上方）→ 跟着挪
    new MutationObserver(() => {
      if (menu.classList.contains("hidden")) return hideSlashPreview();
      if (shownRow && shownRow.isConnected && card && !card.classList.contains("hidden")) {
        if (!place(shownRow)) hideSlashPreview();
      }
    }).observe(menu, { attributes: true, attributeFilter: ["class", "style"] });
    // 搜索词变了，菜单整个重画：旧行没了，收起
    new MutationObserver(() => {
      if (shownRow && !shownRow.isConnected) hideSlashPreview();
      else if (pendingRow && !pendingRow.isConnected) hideSlashPreview();
    }).observe(menu, { childList: true });
  }
  window.addEventListener("resize", hideSlashPreview);
}
