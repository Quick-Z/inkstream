/**
 * 墨川 — 长文编辑器：斜杠菜单、选区工具条、源码模式的列表续行（从 app.js 拆出）
 */
import { editorHtmlFromMarkdown } from "./richtext.js";
import { searchSlash, rememberSlash } from "./slash.js";
import { previewSlashRow } from "./slash-preview.js";
import { runTocRich, runTocSource } from "./toc.js";
import { toast } from "./delete-undo.js";
import { escapeHtmlText as escapeHtml } from "../shared/text.js";
import { inlineStates } from "./inline-ops.js";
import { platformKey } from "./keys.js";
import { sourceListContinuation, highlightActive, HIGHLIGHT_ICON } from "./editor-syntax.js";
import { improveSelection, AI_SPARK_ICON, continueAtCaret } from "./ai-writer.js";
import { isAIConfigured } from "./ai-config.js";
import { mountBubbleTurn } from "./block-select.js";
import { EDITOR_COMMANDS, applyTool, autosave, blockOf, currentDocSource, els, isRich, listItemHostOf, placeCaretEnd, placeCaretStart, runEditorCommand, scheduleRender, setPendingImageBlock, state, syncFromRich } from "./app.js";
import { commitHistory } from "./edit-history.js";
import { caretIndexIn, hideLinkPill, insertEmptyBlockAfter, isBlankBlock, openLinkDialog, textRange, turnBlock, turnInto, turnKindOf } from "./rich-commands.js";
import { insertMarkdownBlocks, styleTree } from "./rich-markdown.js";

/* ---------------- 光标坐标（用于浮层定位） ---------------- */

function caretCoords(pos) {
  const ta = els.mdInput;
  const cs = getComputedStyle(ta);
  const div = document.createElement("div");
  [
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "boxSizing"
  ].forEach((prop) => {
    div.style[prop] = cs[prop];
  });
  div.style.position = "absolute";
  div.style.visibility = "hidden";
  div.style.whiteSpace = "pre-wrap";
  div.style.wordWrap = "break-word";
  div.style.top = "0";
  div.style.left = "-9999px";
  div.style.width = `${ta.clientWidth}px`;
  div.textContent = ta.value.slice(0, pos);
  const marker = document.createElement("span");
  marker.textContent = ta.value.slice(pos) || ".";
  div.appendChild(marker);
  document.body.appendChild(div);
  const rect = ta.getBoundingClientRect();
  const x = rect.left + marker.offsetLeft - ta.scrollLeft;
  const y = rect.top + marker.offsetTop - ta.scrollTop;
  const lh = parseFloat(cs.lineHeight) || 20;
  div.remove();
  return { x, y, lh };
}

/* ---------------- 斜杠菜单（对照 Notion 的 / 菜单） ---------------- */

export const slash = {
  open: false,
  rich: false,
  block: null, // 富文本：斜杠所在的块
  offset: 0, // 富文本：斜杠在块文字里的位置
  start: 0, // 源码：斜杠在 textarea 里的位置
  query: "",
  items: [],
  active: 0, // 键盘选中项；等于 items.length 时是底部的「关闭菜单」
  below: true,
  missFrom: -1, // 从第几个字起就没有结果了：再多打几个字还是没有，就收起菜单
  composing: false
};

const SLASH_MISS_LIMIT = 3;
const SLASH_GAP = 12; // 菜单和斜杠那一行之间的距离（Notion 实测）

export let slashToken = null; // 正文里 "/xxx" 底下那块浅色底 +「继续输入可筛选」
/** 别的模块不能直接给 import 进来的变量赋值，经这里改 */
export function setSlashToken(v) {
  slashToken = v;
}

function openSlash(opts) {
  Object.assign(slash, { open: true, query: "", active: 0, missFrom: -1, composing: false }, opts);
  renderSlashMenu();
  els.slashMenu.classList.remove("hidden");
  positionSlash();
}

function renderSlashMenu() {
  const menu = els.slashMenu;
  const aiAvailable = slash.rich && isAIConfigured();
  const groups = searchSlash(slash.query, { turnInto: slash.rich })
    .map((g) => {
      const items = g.items.filter(item => (slash.rich || !item.richOnly) && (item.action !== "ai-continue" || aiAvailable));
      return items.length ? { group: g.group, items } : null;
    })
    .filter(Boolean);
  slash.items = groups.flatMap((g) => g.items);
  slash.active = Math.min(slash.active, slash.items.length);
  menu.innerHTML = "";

  const list = document.createElement("div");
  list.className = "slash-list";
  let index = 0;
  groups.forEach(({ group, items }, gi) => {
    if (gi > 0) {
      const sep = document.createElement("div");
      sep.className = "slash-sep";
      list.appendChild(sep);
    }
    const section = document.createElement("div");
    section.className = "slash-section";
    const head = document.createElement("div");
    head.className = "slash-group";
    head.textContent = group.label;
    section.appendChild(head);
    items.forEach((item) => {
      const row = document.createElement("div");
      row.className = "slash-item";
      row.setAttribute("role", "option");
      row.dataset.index = String(index++);
      // P2-1：预览卡按 key 找条目说明和示例
      row.dataset.key = item.key;
      if (item.turn) row.dataset.turn = "1";
      row.innerHTML =
        `<span class="slash-icon">${item.icon}</span>` +
        `<span class="slash-label">${escapeHtml(item.label)}${
          item.sub ? `<span class="slash-sub"> · ${escapeHtml(item.sub)}</span>` : ""
        }</span>` +
        (item.hint ? `<span class="slash-hint">${escapeHtml(item.hint)}</span>` : "");
      section.appendChild(row);
    });
    list.appendChild(section);
  });
  list.addEventListener("scroll", () => syncSlashFade(list), { passive: true });
  menu.appendChild(list);

  const foot = document.createElement("div");
  foot.className = "slash-foot";
  const close = document.createElement("div");
  close.className = "slash-item slash-close";
  close.setAttribute("role", "option");
  close.dataset.index = String(index);
  close.innerHTML = `<span class="slash-label">关闭菜单</span><span class="slash-hint">Esc</span>`;
  foot.appendChild(close);
  menu.appendChild(foot);
  syncSlashActive(false);
}

/** 列表下面还有内容时底部渐隐（Notion 的 34px 遮罩） */
function syncSlashFade(list) {
  if (!list) return;
  list.classList.toggle("has-more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
}

/** 高亮键盘选中项；移动时把它滚进视野（组里第一项连同组名一起露出来） */
function syncSlashActive(scroll = true) {
  const menu = els.slashMenu;
  const rows = menu.querySelectorAll(".slash-item");
  rows.forEach((row) => {
    const on = Number(row.dataset.index) === slash.active;
    row.classList.toggle("active", on);
    row.setAttribute("aria-selected", on ? "true" : "false");
  });
  if (!scroll) return;
  const list = menu.querySelector(".slash-list");
  const cur = slash.active < slash.items.length ? rows[slash.active] : null;
  if (!list || !cur) return;
  const prev = cur.previousElementSibling;
  const top = prev && prev.classList.contains("slash-group") ? cur.parentElement.offsetTop : cur.offsetTop;
  const bottom = cur.offsetTop + cur.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight - 34) list.scrollTop = bottom - list.clientHeight + 34;
}

/** 上下键循环；底部的「关闭菜单」也在循环里（第一项再按上键会落到它） */
export function moveSlash(delta) {
  const n = slash.items.length + 1;
  slash.active = (slash.active + delta + n) % n;
  syncSlashActive(true);
  previewSlashRow(els.slashMenu.querySelector(`.slash-item[data-index="${slash.active}"]`));
}

export function chooseSlashActive() {
  if (slash.active >= slash.items.length) closeSlash();
  else chooseSlash(slash.items[slash.active]);
}

/**
 * 搜索词变了就从第一项重新选。空格可以出现在搜索词里（"/to do"）；
 * 一直没有结果、又多打了 3 个字，就收起（Notion 实测）。输入法拼字时不收，等上屏再算。
 */
function setSlashQuery(query) {
  if (/\n/.test(query) || query.length > 40) return closeSlash();
  if (query !== slash.query) {
    slash.query = query;
    slash.active = 0;
    renderSlashMenu();
    const list = els.slashMenu.querySelector(".slash-list");
    if (list) list.scrollTop = 0;
  }
  if (slash.items.length) {
    slash.missFrom = -1;
  } else if (!slash.composing) {
    if (slash.missFrom < 0) slash.missFrom = query.length;
    if (query.length - slash.missFrom >= SLASH_MISS_LIMIT) return closeSlash();
  }
  positionSlash();
}

/** 斜杠（富文本里是 "/xxx" 的第一行）在屏幕上的位置 */
export function slashAnchorRect() {
  if (slash.rich) {
    const block = slash.block;
    if (!block || !block.isConnected) return null;
    const range = textRange(block, slash.offset, slash.offset + 1);
    const rect = range.getClientRects()[0] || range.getBoundingClientRect();
    if (rect && (rect.width || rect.height)) return rect;
    return block.getBoundingClientRect();
  }
  const c = caretCoords(slash.start);
  return { left: c.x, right: c.x, top: c.y, bottom: c.y + c.lh, height: c.lh };
}

/** 贴着斜杠所在那一行弹出：下面放得下就在下面，否则翻到上面；最高是窗口的 40%（Notion 实测） */
export function positionSlash() {
  const menu = els.slashMenu;
  if (!slash.open) return;
  const rect = slashAnchorRect();
  if (!rect) return closeSlash();
  const margin = 12;
  const cap = Math.round(window.innerHeight * 0.4);
  menu.style.maxHeight = `${cap}px`;
  const natural = menu.offsetHeight;
  const below = window.innerHeight - rect.bottom - SLASH_GAP - margin;
  const above = rect.top - SLASH_GAP - margin;
  slash.below = natural <= below || below >= above;
  menu.style.maxHeight = `${Math.max(120, Math.min(cap, slash.below ? below : above))}px`;
  menu.classList.toggle("is-above", !slash.below);
  const height = menu.offsetHeight;
  const width = menu.offsetWidth;
  // 左边和斜杠底下那块浅色底对齐
  const left = Math.min(Math.max(margin, rect.left - 6), window.innerWidth - width - margin);
  const top = slash.below ? rect.bottom + SLASH_GAP : rect.top - SLASH_GAP - height;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(Math.max(margin, top))}px`;
  syncSlashFade(menu.querySelector(".slash-list"));
  updateSlashToken();
}

/**
 * 正文里的 "/xxx"：Notion 给它垫一块浅色底，没输入搜索词时后面跟一句灰色的「继续输入可筛选」。
 * 这里用编辑区外面的浮层画，不往可编辑区里塞节点（不影响光标、输入法和序列化）。
 */
export function updateSlashToken() {
  if (!slashToken) return;
  const hide = () => slashToken.classList.add("hidden");
  if (!slash.open || !slash.rich) return hide();
  const block = slash.block;
  if (!block || !block.isConnected) return hide();
  const end = slash.offset + 1 + slash.query.length;
  const rects = [...textRange(block, slash.offset, end).getClientRects()].filter((r) => r.width || r.height);
  if (!rects.length) return hide();
  const first = rects[0];
  const last = rects[rects.length - 1];
  // 搜索词折到下一行就不画了，免得一块底色横跨两行
  if (Math.abs(last.top - first.top) > first.height / 2) return hide();

  // 先显示出来再量「继续输入可筛选」的宽度，隐藏状态下量出来是 0
  slashToken.classList.remove("hidden");
  const hint = slashToken.firstElementChild;
  const showHint = !slash.query && !slash.composing && block.textContent.length === end;
  hint.classList.toggle("hidden", !showHint);
  const pad = 5.5;
  const textW = last.right - first.left;
  if (showHint) {
    const cs = getComputedStyle(block);
    hint.style.fontSize = cs.fontSize;
    hint.style.fontFamily = cs.fontFamily;
    hint.style.letterSpacing = cs.letterSpacing;
    hint.style.lineHeight = `${first.height}px`;
    hint.style.left = `${pad + textW}px`;
    hint.style.top = `${pad}px`;
  }
  const hintW = showHint ? hint.offsetWidth : 0;
  slashToken.style.left = `${first.left - pad}px`;
  slashToken.style.top = `${first.top - pad}px`;
  slashToken.style.width = `${textW + hintW + pad * 2}px`;
  slashToken.style.height = `${first.height + pad * 2}px`;
}

export function openSlashMenu(start) {
  if (!els.slashMenu) return;
  openSlash({ rich: false, block: null, start });
}

export function updateSlashQuery() {
  const ta = els.mdInput;
  const pos = ta.selectionStart;
  if (pos !== ta.selectionEnd || pos <= slash.start || ta.value[slash.start] !== "/") return closeSlash();
  setSlashQuery(ta.value.slice(slash.start + 1, pos));
}

export function closeSlash() {
  if (!slash.open) return;
  slash.open = false;
  slash.rich = false;
  slash.block = null;
  slash.composing = false;
  els.slashMenu.classList.add("hidden");
  if (slashToken) slashToken.classList.add("hidden");
}

export function chooseSlash(item) {
  if (!item) return;
  rememberSlash(item.key);
  if (slash.rich) return chooseSlashRich(item);

  const ta = els.mdInput;
  const start = slash.start;
  const end = Math.max(ta.selectionStart, start + 1);
  closeSlash();
  // P2-3：「/目录」按文中的标题生成静态目录（toc.js），已有目录时问要不要替换
  if (item.action === "toc") {
    runTocSource({ ta, start, end, commitHistory, afterChange: onSourceSlashChange, toast });
    return;
  }
  commitHistory();
  // 和 Notion 一样：选中后 "/xxx" 这段指令本身不留下
  const insert = item.action === "image" || EDITOR_COMMANDS.has(item.action) ? "" : item.md || "";
  ta.value = ta.value.slice(0, start) + insert + ta.value.slice(end);
  const caret = start + (item.caret != null ? item.caret : insert.length);
  ta.focus();
  ta.setSelectionRange(caret, caret);
  state.markdown = ta.value;
  scheduleRender();
  autosave();
  commitHistory();
  if (item.action === "image") els.imageInput.click();
  // 快捷键 / 查找 / 替换 / 专注模式 / 历史版本 / 全部折叠（C1 / UI-66，和「⋯ 更多」同一组命令）
  runEditorCommand(item.action);
}

/** 源码框被斜杠菜单（目录）改过之后：同步 Markdown + 记一步历史 */
function onSourceSlashChange() {
  state.markdown = els.mdInput.value;
  scheduleRender();
  autosave();
  commitHistory();
}

/* ---------------- 选区工具条 ---------------- */

let bubbleRange = null;
// AI 改写预览时编辑区是锁着的；连按按键只提示一次，别刷屏
export let aiLockToastAt = 0;
/** 别的模块不能直接给 import 进来的变量赋值，经这里改 */
export function setAiLockToastAt(v) {
  aiLockToastAt = v;
}

/* 按钮提示里的快捷键经 platformKey 输出：Mac 写 ⌘⇧，Windows 写 Ctrl+Shift+（UI-52） */
const BUBBLE_ITEMS = [
  { action: "bold", html: "<b>B</b>", label: "加粗", key: "⌘B" },
  { action: "italic", html: "<i>I</i>", label: "斜体", key: "⌘I" },
  { action: "underline", html: "<u>U</u>", label: "下划线", key: "⌘U" },
  { action: "strike", html: "<s>S</s>", label: "删除线", key: "⌘⇧S" },
  { action: "code", html: "&lt;/&gt;", label: "行内代码", key: "⌘E" },
  { action: "highlight", html: HIGHLIGHT_ICON, label: "高亮", key: "⌘⇧H" },
  {
    action: "link",
    html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2-2a5 5 0 0 0-7.07-7.07l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.07 0l-2 2a5 5 0 0 0 7.07 7.07l1.1-1.1"/></svg>',
    label: "超链接",
    key: "⌘K"
  }
];
// UI-63：只改格式的按钮点完浮条留着（亮起状态跟着刷新），可以连着加粗再高亮；超链接 / 出卡片会开新面板，照旧收起
const BUBBLE_KEEP = new Set(["bold", "italic", "underline", "strike", "code", "highlight"]);

function buildBubble(rich) {
  const bar = els.bubbleBar;
  bar.innerHTML = "";
  // P1-3：最左边「正文 ▾」块类型下拉（block-select.js）；源码模式不显示
  if (rich) mountBubbleTurn(bar);
  BUBBLE_ITEMS.forEach((it) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bubble-btn";
    btn.dataset.action = it.action;
    btn.innerHTML = it.html;
    btn.title = `${it.label}（${platformKey(it.key)}）`;
    btn.setAttribute("aria-label", it.label);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      // 源码模式：浮层抢焦点时选区会漂移，先恢复成展示时的范围
      if (!rich && bubbleRange) {
        els.mdInput.focus();
        els.mdInput.setSelectionRange(bubbleRange.start, bubbleRange.end);
      }
      applyTool(it.action);
      // UI-63：编辑模式下格式按钮不收浮条，原地刷新（不能重建：按下的按钮被换掉，document 的 mousedown 会当成点在外面）。
      // 源码模式是包一层标记、没有「再点取消」，连点会叠出 ****，照旧收起
      if (rich && BUBBLE_KEEP.has(it.action)) refreshBubbleRich();
      else hideBubble();
    });
    bar.appendChild(btn);
  });
  // AI 写作（Notion 的 Improve writing）：选中文字后直接点；结果在原文里显示词级 diff
  if (rich && isAIConfigured()) {
    const aiBtn = document.createElement("button");
    aiBtn.type = "button";
    aiBtn.className = "bubble-btn bubble-btn-ai";
    aiBtn.innerHTML = `${AI_SPARK_ICON}<span>提升写作</span>`;
    aiBtn.title = "用 AI 提升这段文字";
    aiBtn.setAttribute("aria-label", "提升写作（AI）");
    aiBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      hideBubble();
      improveSelection();
    });
    bar.appendChild(aiBtn);
  }
  // 出卡片（卡片线一期）：取选区所在的整块，弹窗在 card-dialog.js
  const cardBtn = document.createElement("button");
  cardBtn.type = "button";
  cardBtn.className = "bubble-btn bubble-btn-card";
  cardBtn.textContent = "出卡片";
  const blockedSource = typeof currentDocSource === "function" ? currentDocSource() : null;
  cardBtn.disabled = !!blockedSource;
  cardBtn.title = blockedSource
    ? "这篇来自采集，卡片只用于你自己写的内容"
    : "把选中的段落 / 列表 / 引用 / 代码块出成一张卡片图";
  cardBtn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (cardBtn.disabled) return;
    openCardFromBubble(rich);
    hideBubble();
  });
  bar.appendChild(cardBtn);
  bar.classList.remove("hidden");
}

/** 先同步记下选区（弹窗模块是按需加载的，await 之后选区可能已经变了） */
export function openCardFromBubble(rich) {
  const sel = window.getSelection();
  const selection = rich
    ? { rich: true, root: els.wysiwyg, range: sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null }
    : {
        rich: false,
        text: els.mdInput.value,
        start: bubbleRange ? bubbleRange.start : els.mdInput.selectionStart,
        end: bubbleRange ? bubbleRange.end : els.mdInput.selectionEnd
      };
  // currentDocSource() 由「文稿元数据」那组提供；还没接上时按自己写的处理
  const source = typeof currentDocSource === "function" ? currentDocSource() : null;
  import("./card-dialog.js")
    .then((mod) =>
      mod.openCardDialog({
        selection,
        images: state.images,
        themeId: state.theme,
        title: state.title,
        source,
        toast
      })
    )
    .catch((err) => toast("卡片面板没能打开：" + (err && err.message ? err.message : String(err))));
}

/**
 * UI-63：浮条以选区为中心（left = 中点 − 宽 / 2），再夹进视口；原来把中点当成左边缘，整条偏右。
 * 默认在选区上方，上方放不下才放到选区下面（原来硬夹在 12px，会盖住选中的字）。两种模式同一规则。
 * @param {{left:number,width:number,top:number,bottom:number}} rect 选区外框（视口坐标）
 */
function placeBubble(rect) {
  const bar = els.bubbleBar;
  const width = bar.offsetWidth || 150;
  const height = bar.offsetHeight || 34;
  const mid = rect.left + rect.width / 2;
  const left = Math.min(Math.max(12, mid - width / 2), window.innerWidth - width - 12);
  let top = rect.top - height - 8;
  if (top < 12) top = Math.min(rect.bottom + 8, window.innerHeight - height - 12);
  bar.style.left = `${Math.round(left)}px`;
  bar.style.top = `${Math.round(Math.max(12, top))}px`;
}

export function updateBubble() {
  if (isRich()) return updateBubbleRich();

  const ta = els.mdInput;
  const hasSel = ta.selectionStart !== ta.selectionEnd;
  if (!hasSel || document.activeElement !== ta) return hideBubble();
  bubbleRange = { start: ta.selectionStart, end: ta.selectionEnd };
  // 同一行：以首尾两点的中点为中心；跨行：以源码框为中心（和编辑模式里整行选区的外框一致）
  const a = caretCoords(ta.selectionStart);
  const b = caretCoords(ta.selectionEnd);
  const box = ta.getBoundingClientRect();
  const oneLine = Math.abs(a.y - b.y) < a.lh / 2;
  const rect = oneLine
    ? { left: a.x, width: Math.max(0, b.x - a.x), top: a.y, bottom: a.y + a.lh }
    : { left: box.left, width: box.width, top: a.y, bottom: b.y + b.lh };
  buildBubble(false);
  placeBubble(rect);
}

/** 选区能不能挂浮条：在编辑区里、没折叠、不在代码块里（P0-4：行内格式在代码里存不下）。能就返回 range */
function bubbleRangeRich() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!els.wysiwyg.contains(range.commonAncestorContainer)) return null;
  const common = range.commonAncestorContainer;
  const commonEl = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
  if (commonEl && commonEl.closest("pre")) return null;
  const rect = range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) return null;
  return range;
}

/** 已经生效的格式按钮亮起来，再点一下就取消 */
function paintBubbleStates(range) {
  const on = inlineStates(range, els.wysiwyg);
  on.highlight = highlightActive(range, els.wysiwyg);
  els.bubbleBar.querySelectorAll(".bubble-btn[data-action]").forEach((btn) => {
    const active = !!on[btn.dataset.action];
    btn.classList.toggle("is-on", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function updateBubbleRich() {
  const range = bubbleRangeRich();
  if (!range) return hideBubble();
  buildBubble(true);
  hideLinkPill(); // 链接条也在文字上方，两条别叠在一起
  paintBubbleStates(range);
  placeBubble(range.getBoundingClientRect());
}

/** UI-63：点过格式按钮后原地刷新：亮起状态和位置（加粗后选区宽度会变），按钮不重建 */
function refreshBubbleRich() {
  const range = bubbleRangeRich();
  if (!range || els.bubbleBar.classList.contains("hidden")) return hideBubble();
  paintBubbleStates(range);
  placeBubble(range.getBoundingClientRect());
}

export function hideBubble() {
  if (els.bubbleBar) els.bubbleBar.classList.add("hidden");
}

/* ---------------- 列表续行 ---------------- */

export function handleListEnter(e) {
  const ta = els.mdInput;
  const pos = ta.selectionStart;
  if (pos !== ta.selectionEnd) return;
  const lineStart = ta.value.lastIndexOf("\n", pos - 1) + 1;
  const line = ta.value.slice(lineStart, pos);
  // P1-8 / E22：待办续出「- [ ] 」、空项结束列表、`1)` 编号和引用 `>` 也续行（规则在 todo.js）
  const act = sourceListContinuation(line);
  if (!act) return;
  e.preventDefault();
  commitHistory();
  if (act.replace != null) ta.setRangeText(act.replace, lineStart, pos, "end");
  else ta.setRangeText(act.insert, pos, pos, "end");
  state.markdown = ta.value;
  scheduleRender();
  autosave();
  commitHistory();
}

/* ---------------- 富文本里的斜杠菜单 ---------------- */

export function openSlashMenuRich(block, offset) {
  if (!els.slashMenu) return;
  openSlash({ rich: true, block, offset });
}

/** 刚敲下的是不是斜杠：和 Notion 一样，只认块首或空格后面的 "/"（"abc/"、"你好/" 不弹） */
export function maybeOpenSlashRich() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const block = blockOf(sel.anchorNode);
  if (!block || block.closest("pre, table")) return false;
  const caret = caretIndexIn(block);
  if (caret < 1) return false;
  const text = block.textContent;
  if (text[caret - 1] !== "/") return false;
  if (caret > 1 && !/\s/.test(text[caret - 2])) return false;
  openSlashMenuRich(block, caret - 1);
  return true;
}

export function updateSlashQueryRich() {
  const block = slash.block;
  const sel = window.getSelection();
  if (!block || !block.isConnected || !sel || !sel.rangeCount || !sel.isCollapsed) return closeSlash();
  const caret = caretIndexIn(block);
  const text = block.textContent;
  if (caret <= slash.offset || text[slash.offset] !== "/") return closeSlash();
  setSlashQuery(text.slice(slash.offset + 1, caret));
}

/** 光标挪出 "/xxx" 这段（点到别处、左右键离开）就收起 */
export function checkSlashCaretRich() {
  if (!slash.open || !slash.rich || slash.composing) return;
  const block = slash.block;
  const sel = window.getSelection();
  if (!block || !block.isConnected || !sel || !sel.rangeCount || !sel.isCollapsed) return closeSlash();
  const caret = caretIndexIn(block);
  if (caret !== slash.offset + 1 + slash.query.length) closeSlash();
}

function insertLinkAtCaret() {
  openLinkDialog();
}

function chooseSlashRich(item) {
  const block = slash.block;
  const start = slash.offset;
  const typedEnd = start + 1 + slash.query.length;
  closeSlash();
  if (!block || !block.isConnected) return;

  // AI 续写："/xxx" 不留在正文里，也不单独占一步撤销；startContinue 会以清理后的正文为基线
  if (item.action === "ai-continue") {
    const caret = caretIndexIn(block);
    const cut = textRange(block, start, Math.max(caret > start ? caret : typedEnd, start + 1));
    cut.deleteContents();
    if (isBlankBlock(block)) {
      block.innerHTML = "<br>";
      placeCaretStart(block);
    } else {
      cut.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(cut);
    }
    els.wysiwyg.focus({ preventScroll: true });
    syncFromRich();
    continueAtCaret();
    return;
  }

  commitHistory();

  // 先删掉 "/xxx"，选完以后指令本身不留在正文里
  const caret = caretIndexIn(block);
  const cut = textRange(block, start, Math.max(caret > start ? caret : typedEnd, start + 1));
  cut.deleteContents();
  const empty = isBlankBlock(block);
  if (empty) {
    block.innerHTML = "<br>";
    placeCaretStart(block);
  } else {
    cut.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(cut);
  }

  if (item.key === "link") {
    insertLinkAtCaret();
    syncFromRich();
    return;
  }

  // P2-3「目录」：按文中的二、三级标题插入一段静态目录（已有目录时问「替换上一个目录」）
  if (item.action === "toc") {
    runTocRich({
      root: els.wysiwyg,
      block,
      insertMarkdown: insertMarkdownBlocks,
      htmlFromMarkdown: (md) => editorHtmlFromMarkdown(md, state.images),
      styleTree,
      commitHistory,
      syncFromRich,
      toast,
      placeCaretEnd
    });
    return;
  }

  // 「快捷键」「查找」「查找与替换」「专注模式」「历史版本」「全部折叠 / 展开」（C1 / UI-66）：
  // 只删掉 "/xxx"，执行命令（面板关掉后回到这里）；和「⋯ 更多」菜单同一组命令
  if (EDITOR_COMMANDS.has(item.action)) {
    syncFromRich();
    runEditorCommand(item.action);
    return;
  }

  // 「· 转换成」：整块转换，字留着。和 ⌘⌥0–9、块菜单同一条路（turnBlock）：松散列表项、提示框 ⇄ 引用都按块处理；
  // 已经是这个类型就不动（斜杠菜单里选「转换成标题 2」不该把标题 2 变回正文）
  if (item.turn) {
    if (turnKindOf(listItemHostOf(block)) !== item.key) turnBlock(block, item.key);
    syncFromRich();
    return;
  }

  // 空块直接变成目标类型；块里还有别的字，就在下面新起一块（Notion 实测）
  const target = empty ? block : insertEmptyBlockAfter(block);
  if (item.action === "image") {
    setPendingImageBlock(target);
    placeCaretStart(target);
    syncFromRich();
    els.imageInput.click();
    return;
  }
  turnInto(target, item.key);
  syncFromRich();
}
