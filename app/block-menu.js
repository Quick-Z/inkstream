/**
 * 墨川 — 块菜单（P0-7）
 *
 * 单击或右键块手柄 ⋮⋮（block-gutter.js）打开；块选中态（P1-1）下按 ⌘/ 也调 openBlockMenu({ units, selected: true })。
 * 菜单挂在 body 下（.card 有 backdrop-filter），样式沿用斜杠菜单（.slash-menu / .slash-item…），另加 .block-menu。
 *   - 顶部搜索框：中文、拼音、英文都能搜，打分和斜杠菜单同一套（slash.js 的 rankItems）
 *   - 分组：转换成（当前类型右侧打 14px 强调色勾；表格 / 图片 / 分隔线没有这一组）、操作（创建副本、上移、下移、
 *     复制为 Markdown、删除）、别的模块登记的分组（代码块的「代码」、表格的「表格」，UI-68 让键盘也能改语言、插列、对齐）、出卡片
 *   - 采集来的稿子「出卡片」置灰，悬停写明原因（红线）
 *   - 底部灰字：本块 n 字 / 已选 n 块 · n 字
 *   - 焦点在搜索框：↑↓ 移动，Enter / Tab 执行（UI-39：和斜杠菜单同一个约定，见 slash.js 顶部），Esc 关闭并把光标
 *     还给原来那一块；输入法拼字时不抢键。搜索框是 combobox，aria-activedescendant 指向高亮行，读屏能听到当前项
 *   - 名字统一（UI-53）：块类型取 block-labels.js 的 KIND_LABEL；原地多一份叫「创建副本」，「复制」只指写进剪贴板
 * 每个动作都经 block-ops.js（runBlockCommand / withBlockHistory），一次操作一步撤销。
 *
 * 接入：app.js 在 initEditorEnhancements 里调用 initBlockMenu({ root, images, imageRefMode, isCollected, openCard,
 * hideBubble, closeSlash, toast })。
 */

import { SLASH_ITEMS, rankItems, turnHint } from "./slash.js";
import { kindLabel, kindAliases, BLOCK_ACTION_LABEL } from "./block-labels.js";
import { platformKey } from "./keys.js";
// P2-2：删除 / 移动已折叠的标题时，先问要不要连同折叠的内容一起
import { withFoldedUnits, moveFoldedSection } from "./fold.js";
import { markdownFromEditor } from "./richtext.js";
import { markdownWords } from "./word-stats.js";
import {
  blockKind,
  canTurnInto,
  caretIn,
  caretLeaf,
  cloneUnitsForExport,
  codeToParagraphs,
  deleteBlocks,
  orderUnits,
  placeCaretIn,
  placeCaretInUnit,
  revealCaret,
  runBlockCommand,
  withBlockHistory
} from "./block-ops.js";

const svg = (body) =>
  `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const ICONS = {
  duplicate: svg('<rect x="6.75" y="6.75" width="9.5" height="9.5" rx="1.6"/><path d="M13.25 6.75V5.4a1.6 1.6 0 0 0-1.6-1.65H5.4a1.6 1.6 0 0 0-1.65 1.6v6.25a1.6 1.6 0 0 0 1.6 1.65h1.4"/>'),
  up: svg('<path d="M10 15.5v-11"/><path d="m5.5 9 4.5-4.5L14.5 9"/>'),
  down: svg('<path d="M10 4.5v11"/><path d="m5.5 11 4.5 4.5 4.5-4.5"/>'),
  markdown: svg('<rect x="2.75" y="5" width="14.5" height="10" rx="1.8"/><path d="M5.5 12.25v-4.5l1.9 2.3 1.9-2.3v4.5"/><path d="M13.5 7.75v4.5"/><path d="m11.75 10.6 1.75 1.65 1.75-1.65"/>'),
  delete: svg('<path d="M4 6h12"/><path d="M8 6V4.75h4V6"/><path d="M5.5 6l.7 9.1a1.4 1.4 0 0 0 1.4 1.3h4.8a1.4 1.4 0 0 0 1.4-1.3l.7-9.1"/><path d="M8.6 9v4.5"/><path d="M11.4 9v4.5"/>'),
  card: svg('<rect x="3.75" y="2.75" width="12.5" height="14.5" rx="2"/><path d="M6.5 6.5h7"/><path d="M6.5 9.5h7"/><path d="M6.5 12.5h4"/>'),
  callout: svg('<rect x="2.75" y="4.25" width="14.5" height="11.5" rx="2"/><path d="M6.25 8h.01"/><path d="M8.75 8h5"/><path d="M8.75 11.5h5"/>')
};

/** UI-67：当前项的勾 = 14px 线性 SVG（和代码语言、表格对齐菜单同一个），颜色由 CSS 给 accent；浮条「转换成」也用它 */
export const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

const SLASH_BY_KEY = new Map(SLASH_ITEMS.map((item) => [item.key, item]));

/** 「转换成」：顺序照 Notion；提示框（Callout）要等 P1-4 调 registerTurnKind("callout") 之后才出现 */
const TURN_KEYS = ["text", "h1", "h2", "h3", "h4", "todo", "ul", "ol", "quote", "code", "callout"];
const TURN_ALIASES = { callout: ["callout", "tip", "note", "tishikuang", "提示", "注意"] };
const TURNABLE_KINDS = new Set(["text", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "todo", "quote", "code", "callout"]);

/** 分组名；别的模块登记的条目可以带自己的 group（ai / code / table），没登记名字的组不显示组名 */
const GROUP_LABEL = { turn: "转换成", action: "操作", ai: "技能", code: "代码", table: "表格", card: "卡片", filtered: "搜索结果" };

let idSeq = 0;

const ctx = {
  root: null,
  images: () => [],
  imageRefMode: () => "internal",
  isCollected: () => false,
  openCard: null,
  hideBubble: () => {},
  closeSlash: () => {},
  toast: () => {}
};

/** 打开着的菜单：{ el, input, list, foot, units, selected, entries, shown, active, query, saved, onClose } */
let open = null;

export function initBlockMenu(hooks = {}) {
  Object.keys(hooks).forEach((k) => {
    if (hooks[k] !== undefined) ctx[k] = hooks[k];
  });
}

export function isBlockMenuOpen() {
  return !!open;
}

/* ------------------------------------------------------------------ */
/* 条目                                                                */
/* ------------------------------------------------------------------ */

/** 这组块的共同类型（都一样才算），用来给「转换成」打勾 */
function commonKind(units) {
  const kinds = [...new Set(units.map((u) => normalizeKind(blockKind(u))))];
  return kinds.length === 1 ? kinds[0] : null;
}

function normalizeKind(kind) {
  if (kind === "h5" || kind === "h6") return "h4";
  return kind;
}

function buildEntries(units, selected) {
  const entries = [];
  const kinds = units.map((u) => blockKind(u));
  const turnable = kinds.every((k) => TURNABLE_KINDS.has(k));
  const current = commonKind(units);
  if (turnable) {
    TURN_KEYS.forEach((key) => {
      if (!canTurnInto(key)) return;
      const slashItem = SLASH_BY_KEY.get(key);
      entries.push({
        group: "turn",
        id: `turn:${key}`,
        type: "turn",
        key,
        // UI-53：和浮条按钮、设置页同一个名字（以前这里沿用斜杠菜单的「文本」「代码」）
        label: kindLabel(key),
        icon: (slashItem && slashItem.icon) || ICONS[key] || "",
        hint: turnHint(key),
        aliases: [
          ...((slashItem && slashItem.aliases) || TURN_ALIASES[key] || []),
          ...kindAliases(key),
          "turn into",
          "zhuanhuan",
          "转换"
        ],
        current: current === key
      });
    });
  }
  const many = units.length > 1;
  entries.push(
    {
      group: "action",
      id: "duplicate",
      type: "duplicate",
      // UI-53：原地多一份叫「创建副本」；「复制」只指写进剪贴板（下面的「复制为 Markdown」）
      label: BLOCK_ACTION_LABEL.duplicate,
      icon: ICONS.duplicate,
      hint: platformKey("⌘D"),
      aliases: ["duplicate", "dup", "copy block", "chuangjianfuben", "fuben", "fuzhi", "副本", "复制块", "复制", "重复"]
    },
    {
      group: "action",
      id: "up",
      type: "move",
      dir: -1,
      label: BLOCK_ACTION_LABEL.moveUp,
      icon: ICONS.up,
      hint: platformKey("⌘⇧↑"),
      aliases: ["move up", "up", "shangyi", "向上", "移动"]
    },
    {
      group: "action",
      id: "down",
      type: "move",
      dir: 1,
      label: BLOCK_ACTION_LABEL.moveDown,
      icon: ICONS.down,
      hint: platformKey("⌘⇧↓"),
      aliases: ["move down", "down", "xiayi", "向下", "移动"]
    },
    {
      group: "action",
      id: "copy-md",
      type: "copy-md",
      label: BLOCK_ACTION_LABEL.copyMarkdown,
      icon: ICONS.markdown,
      hint: "",
      aliases: ["copy markdown", "markdown", "md", "copy", "fuzhi", "复制", "源码"]
    },
    {
      group: "action",
      id: "delete",
      type: "delete",
      label: BLOCK_ACTION_LABEL.delete,
      icon: ICONS.delete,
      hint: selected ? platformKey("⌫") : "",
      aliases: ["delete", "del", "remove", "shanchu", "删掉", "移除"],
      danger: true
    }
  );
  // 别的模块登记的条目：group 是 action（P1-1「选中本节」）的放在「删除」前面；
  // 别的组（UI-68 代码块的「代码」、表格的「表格」）各成一组，排在「操作」后面、「出卡片」前面
  const extras = [];
  const groups = [];
  extraEntries.forEach((make) => {
    try {
      const made = make(units, selected);
      (Array.isArray(made) ? made : [made]).forEach((extra) => {
        if (!extra) return;
        const entry = { group: "action", hint: "", aliases: [], ...extra, type: "custom" };
        (entry.group === "action" ? extras : groups).push(entry);
      });
    } catch (e) {
      /* 登记方出错不影响菜单 */
    }
  });
  if (extras.length) {
    const at = entries.findIndex((x) => x.id === "delete");
    entries.splice(at < 0 ? entries.length : at, 0, ...extras);
  }
  entries.push(...groups);
  const collected = !!(ctx.isCollected && ctx.isCollected());
  entries.push({
    group: "card",
    id: "card",
    type: "card",
    label: BLOCK_ACTION_LABEL.card,
    icon: ICONS.card,
    hint: "",
    aliases: ["card", "kapian", "image card", "卡片", "出图"],
    disabled: collected || typeof ctx.openCard !== "function",
    title: collected ? "这篇来自采集，卡片只用于你自己写的内容" : "把这一块出成一张卡片图"
  });
  return entries;
}

/**
 * 别的模块往菜单里加条目：make(units, selected) 返回 { id, label, icon, hint?, aliases?, group?, disabled?, title?,
 * run(units, selected) }、它们的数组，或 null。group 不写就是「操作」组；写 "code" / "table" 时单独成组（UI-68）。
 * run 在菜单关掉、光标放回之后才调用，可以放心打开别的浮层、移动焦点。
 */
const extraEntries = [];
export function registerBlockMenuEntry(make) {
  if (typeof make === "function") extraEntries.push(make);
}

/**
 * 「转换成」那一组（P1-3 浮条下拉复用）：[{ key, label, icon, hint, current }]；
 * 这组块里有表格 / 图片 / 分隔线时返回空数组。
 */
export function turnMenuEntries(units) {
  const list = orderUnits(units || []);
  if (!list.length) return [];
  return buildEntries(list, false).filter((entry) => entry.type === "turn");
}

/* ------------------------------------------------------------------ */
/* 打开 / 关闭                                                         */
/* ------------------------------------------------------------------ */

function rectOf(anchor) {
  if (!anchor) return null;
  if (typeof anchor.getBoundingClientRect === "function") return anchor.getBoundingClientRect();
  if (typeof anchor.left === "number" && typeof anchor.top === "number") {
    return {
      left: anchor.left,
      top: anchor.top,
      right: anchor.right != null ? anchor.right : anchor.left,
      bottom: anchor.bottom != null ? anchor.bottom : anchor.top
    };
  }
  return null;
}

/** 打开前记下光标：在这几块里就原样记下，否则关菜单时放到第一块的末尾 */
function saveCaret(units) {
  const leaf = caretLeaf();
  if (leaf && units.some((u) => u.contains(leaf))) return { leaf, pos: caretIn(leaf) };
  return { leaf: null, pos: null };
}

function restoreCaret() {
  if (!open) return;
  const { saved, units } = open;
  const root = ctx.root;
  if (root && document.activeElement !== root) root.focus({ preventScroll: true });
  // 块选择态（P1-1）：焦点还给编辑区就行，选中的块由块选择自己管
  if (open.selected) return;
  if (saved.leaf && saved.leaf.isConnected) placeCaretIn(saved.leaf, saved.pos);
  else if (units[0] && units[0].isConnected) placeCaretInUnit(units[0], "end");
}

/**
 * 打开块菜单。
 * opts.units：要操作的块（block-ops 的块单位）；opts.selected：是不是块选择态（P1-1）；
 * opts.anchor：贴着谁弹出（Element 或 DOMRect，一般是 ⋮⋮）；opts.onClose：关掉时回调。
 */
export function openBlockMenu(opts = {}) {
  const units = orderUnits(opts.units || []).filter((u) => ctx.root && ctx.root.contains(u));
  if (!units.length) return false;
  closeBlockMenu({ restore: false });
  ctx.closeSlash();
  ctx.hideBubble();

  const uid = `ink-block-menu-${++idSeq}`;
  const el = document.createElement("div");
  el.className = "slash-menu block-menu";
  // UI-39：焦点一直在搜索框里（输入式菜单）。框是 combobox，列表是 listbox，高亮行用 aria-activedescendant 报给读屏
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "块菜单");

  const search = document.createElement("div");
  search.className = "block-menu-search";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "block-menu-input";
  input.placeholder = "搜索操作…";
  input.setAttribute("aria-label", "搜索块操作");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", `${uid}-list`);
  input.spellcheck = false;
  search.appendChild(input);
  el.appendChild(search);

  const list = document.createElement("div");
  list.className = "slash-list";
  list.id = `${uid}-list`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "块操作");
  el.appendChild(list);

  const foot = document.createElement("div");
  foot.className = "block-menu-foot";
  el.appendChild(foot);

  open = {
    uid,
    el,
    input,
    list,
    foot,
    units,
    selected: !!opts.selected,
    entries: buildEntries(units, !!opts.selected),
    shown: [],
    active: 0,
    query: "",
    composing: false,
    saved: saveCaret(units),
    onClose: typeof opts.onClose === "function" ? opts.onClose : null,
    anchor: opts.anchor || null
  };

  render();
  footText();
  document.body.appendChild(el);
  position(rectOf(opts.anchor) || rectOf(units[0]));

  input.addEventListener("keydown", onKey);
  input.addEventListener("input", () => {
    if (!open || open.composing) return;
    setQuery(input.value);
  });
  input.addEventListener("compositionstart", () => {
    if (open) open.composing = true;
  });
  input.addEventListener("compositionend", () => {
    if (!open) return;
    open.composing = false;
    setQuery(input.value);
  });
  list.addEventListener("mousedown", (e) => {
    // 不抢搜索框的焦点；按下就执行（和斜杠菜单一致）
    e.preventDefault();
    const row = e.target.closest(".slash-item");
    if (!row || !open) return;
    const entry = open.shown[Number(row.dataset.index)];
    if (entry && !entry.disabled) run(entry);
  });
  list.addEventListener("scroll", syncFade, { passive: true });

  document.addEventListener("mousedown", onOutside, true);
  window.addEventListener("resize", onViewportChange);
  if (ctx.root) ctx.root.addEventListener("scroll", onViewportChange, { passive: true });
  input.focus({ preventScroll: true });
  return true;
}

/** 关菜单；restore 时把光标还给原来那一块 */
export function closeBlockMenu({ restore = true } = {}) {
  if (!open) return;
  const cur = open;
  if (restore) restoreCaret();
  document.removeEventListener("mousedown", onOutside, true);
  window.removeEventListener("resize", onViewportChange);
  if (ctx.root) ctx.root.removeEventListener("scroll", onViewportChange);
  cur.el.remove();
  open = null;
  if (cur.onClose) {
    try {
      cur.onClose();
    } catch (e) {
      /* 回调出错不影响关菜单 */
    }
  }
}

function onOutside(e) {
  if (!open) return;
  if (open.el.contains(e.target)) return;
  // 再点一次 ⋮⋮：由手柄自己决定是关掉还是换一块
  if (e.target && e.target.closest && e.target.closest(".bg-grip")) return;
  closeBlockMenu({ restore: false });
}

function onViewportChange() {
  closeBlockMenu({ restore: false });
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

function setQuery(q) {
  if (!open) return;
  const query = String(q || "");
  if (query === open.query) return;
  open.query = query;
  open.active = 0;
  render();
  open.list.scrollTop = 0;
}

function render() {
  const st = open;
  const list = st.list;
  list.innerHTML = "";
  const q = st.query.trim();
  let groups;
  if (q) {
    const hits = rankItems(st.entries, q);
    groups = hits.length ? [{ id: "filtered", items: hits }] : [];
  } else {
    groups = [];
    st.entries.forEach((entry) => {
      const last = groups[groups.length - 1];
      if (last && last.id === entry.group) last.items.push(entry);
      else groups.push({ id: entry.group, items: [entry] });
    });
  }
  st.shown = groups.flatMap((g) => g.items);
  if (st.active >= st.shown.length || (st.shown[st.active] && st.shown[st.active].disabled)) {
    st.active = Math.max(0, st.shown.findIndex((x) => !x.disabled));
  }

  if (!st.shown.length) {
    const empty = document.createElement("div");
    empty.className = "block-menu-empty";
    empty.textContent = "没有匹配的操作";
    list.appendChild(empty);
    st.input.removeAttribute("aria-activedescendant");
    return;
  }

  let index = 0;
  groups.forEach((g, gi) => {
    if (gi > 0) {
      const sep = document.createElement("div");
      sep.className = "slash-sep";
      list.appendChild(sep);
    }
    const section = document.createElement("div");
    section.className = "slash-section";
    section.setAttribute("role", "group");
    const head = document.createElement("div");
    head.className = "slash-group";
    head.textContent = GROUP_LABEL[g.id] || "";
    head.id = `${st.uid}-g${gi}`;
    section.setAttribute("aria-labelledby", head.id);
    section.appendChild(head);
    g.items.forEach((entry) => {
      const row = document.createElement("div");
      row.className = "slash-item block-menu-item";
      row.setAttribute("role", "option");
      row.id = `${st.uid}-o${index}`;
      row.dataset.index = String(index++);
      if (entry.disabled) {
        row.classList.add("is-disabled");
        row.setAttribute("aria-disabled", "true");
      }
      if (entry.current) row.classList.add("is-current");
      if (entry.danger) row.classList.add("is-danger");
      if (entry.title) row.title = entry.title;
      // 当前类型：读屏念「正文（当前）」；看得见的是右侧的勾
      if (entry.current) row.setAttribute("aria-label", `${entry.label}（当前）`);
      const check = entry.type === "turn" ? `<span class="block-menu-check" aria-hidden="true">${CHECK_SVG}</span>` : "";
      row.innerHTML =
        `<span class="slash-icon">${entry.icon || ""}</span>` +
        `<span class="slash-label">${escapeHtml(entry.label)}${
          q && entry.type === "turn" ? `<span class="slash-sub"> · 转换成</span>` : ""
        }</span>` +
        check +
        (entry.hint ? `<span class="slash-hint">${escapeHtml(entry.hint)}</span>` : "");
      section.appendChild(row);
    });
    list.appendChild(section);
  });
  syncActive(false);
  syncFade();
}

function syncFade() {
  if (!open) return;
  const list = open.list;
  list.classList.toggle("has-more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
}

function syncActive(scroll = true) {
  if (!open) return;
  const rows = open.list.querySelectorAll(".slash-item");
  rows.forEach((row) => {
    const on = Number(row.dataset.index) === open.active;
    row.classList.toggle("active", on);
    row.setAttribute("aria-selected", on ? "true" : "false");
  });
  const cur = rows[open.active];
  if (cur) open.input.setAttribute("aria-activedescendant", cur.id);
  else open.input.removeAttribute("aria-activedescendant");
  if (!scroll || !cur) return;
  const list = open.list;
  const top = cur.offsetTop;
  const bottom = top + cur.offsetHeight;
  if (top < list.scrollTop + 4) list.scrollTop = Math.max(0, top - 28);
  else if (bottom > list.scrollTop + list.clientHeight - 20) list.scrollTop = bottom - list.clientHeight + 20;
}

function moveActive(delta) {
  const n = open.shown.length;
  if (!n) return;
  let i = open.active;
  for (let step = 0; step < n; step++) {
    i = (i + delta + n) % n;
    if (!open.shown[i].disabled) break;
  }
  open.active = i;
  syncActive(true);
}

/** 底部灰字：本块 n 字 / 已选 n 块 · n 字 */
function footText() {
  if (!open) return;
  let words = 0;
  try {
    const md = markdownFromEditor(cloneUnitsForExport(open.units), ctx.images() || [], "internal");
    words = markdownWords(md);
  } catch (e) {
    words = 0;
  }
  const n = open.units.length;
  open.foot.textContent = n > 1 || open.selected ? `已选 ${n} 块 · ${words} 字` : `本块 ${words} 字`;
}

/** 贴着手柄右侧弹出，右边放不下翻到左边；上下放不下就往上挪 */
function position(anchor) {
  if (!open) return;
  const el = open.el;
  const margin = 12;
  const cap = Math.round(window.innerHeight * 0.6);
  el.style.maxHeight = `${Math.max(200, cap)}px`;
  const w = el.offsetWidth || 300;
  const h = el.offsetHeight || 300;
  const a = anchor || { left: margin, right: margin, top: margin, bottom: margin };
  let left = a.right + 6;
  if (left + w > window.innerWidth - margin) left = a.left - w - 6;
  left = Math.min(Math.max(margin, left), window.innerWidth - w - margin);
  let top = a.top - 4;
  if (top + h > window.innerHeight - margin) top = window.innerHeight - margin - h;
  top = Math.max(margin, top);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/* ------------------------------------------------------------------ */
/* 键盘                                                                */
/* ------------------------------------------------------------------ */

function onKey(e) {
  if (!open) return;
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    moveActive(1);
    return;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    moveActive(-1);
    return;
  }
  // UI-39：Tab 和 Enter 一样是确认（和斜杠菜单一致，约定见 slash.js 顶部）；⇧Tab 不当菜单键，只是别让焦点跑出搜索框
  if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
    e.preventDefault();
    const entry = open.shown[open.active];
    if (entry && !entry.disabled) run(entry);
    return;
  }
  if (e.key === "Tab") {
    e.preventDefault();
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeBlockMenu({ restore: true });
  }
}

/* ------------------------------------------------------------------ */
/* 动作                                                                */
/* ------------------------------------------------------------------ */

function run(entry) {
  if (!open || !entry || entry.disabled) return;
  const units = open.units.filter((u) => u.isConnected);
  const selected = open.selected;
  const current = commonKind(units);
  const root = ctx.root;
  // 先关菜单、把光标放回这一块：runBlockCommand 按光标所在的块找要操作的叶子块
  closeBlockMenu({ restore: true });
  if (!units.length || !root) return;

  if (entry.type === "custom") {
    if (typeof entry.run === "function") entry.run(units, selected);
    return;
  }

  switch (entry.type) {
    case "turn": {
      if (!selected && current === entry.key) return; // 已经是这个类型：不动（菜单里打勾的那项）
      if (!selected && units.length === 1 && current === "code" && entry.key === "text") {
        // 代码块转成文本：每行变成一段
        withBlockHistory(() => {
          const paras = codeToParagraphs(units[0]);
          if (!paras.length) return false;
          placeCaretIn(paras[paras.length - 1]);
          return true;
        });
        revealCaret();
        return;
      }
      runBlockCommand({ type: "turn", key: entry.key }, { units, selected });
      return;
    }
    case "duplicate":
      // P2-2：给已折叠的标题创建副本时，问要不要整节一起
      withFoldedUnits(units, BLOCK_ACTION_LABEL.duplicate, (list) => {
        if (list.length) runBlockCommand({ type: "duplicate" }, { units: list, selected });
      });
      return;
    case "move":
      if (!selected && moveFoldedSection(units, entry.dir)) return;
      runBlockCommand({ type: "move", dir: entry.dir }, { units, selected });
      return;
    case "copy-md":
      copyMarkdown(units);
      return;
    case "delete": {
      withFoldedUnits(units, "删除", (list) => {
        if (!list.length) return;
        withBlockHistory(() => {
          const res = deleteBlocks(list);
          if (!res) return false;
          if (!placeCaretInUnit(res.target, res.where)) root.focus({ preventScroll: true });
          return true;
        });
        revealCaret();
      });
      return;
    }
    case "card": {
      if (typeof ctx.openCard !== "function") return;
      const first = units[0];
      const last = units[units.length - 1];
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(last, last.childNodes.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      ctx.openCard();
      return;
    }
    default:
  }
}

function copyMarkdown(units) {
  let md = "";
  try {
    md = markdownFromEditor(cloneUnitsForExport(units), ctx.images() || [], ctx.imageRefMode ? ctx.imageRefMode() : "internal");
  } catch (e) {
    ctx.toast("没能生成 Markdown：" + (e && e.message ? e.message : String(e)));
    return;
  }
  const done = () => ctx.toast(units.length > 1 ? `已复制 ${units.length} 块的 Markdown` : "已复制这一块的 Markdown");
  const fallback = () => {
    const ta = document.createElement("textarea");
    ta.value = md;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    ta.remove();
    restoreCaretTo(units);
    if (ok) done();
    else ctx.toast("没能写进剪贴板");
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(md).then(done, fallback);
  } else {
    fallback();
  }
}

/** execCommand 复制会抢走焦点：复制完把光标放回块里 */
function restoreCaretTo(units) {
  const root = ctx.root;
  if (!root || !units[0] || !units[0].isConnected) return;
  root.focus({ preventScroll: true });
  placeCaretInUnit(units[0], "end");
}
