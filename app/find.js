/**
 * 墨川 — 查找与替换（P1-11，⌘F / ⌘⌥F，Windows 上替换是 Ctrl+H）
 *
 * - 富文本：按块的 textContent 建索引（匹配可以跨越粗体、链接这些行内格式，但不跨块），
 *   用 CSS Custom Highlight API 高亮（CSS.highlights 的 ink-find / ink-find-current），不改 DOM，不会混进序列化结果。
 * - 源码：在 textarea 上做同样的事；textarea 不能高亮，只在当前那一处上面画一个框，计数照常。
 * - 替换：新文字写进匹配起点所在的文本节点，其余部分删掉，保留起点处的行内格式。
 *   「全部替换」从后往前替换，只占一步撤销。标题框不参与替换，只提示「标题里还有 n 处」。
 * - 编辑时（input / inkstream:doc-changed）200ms 后重算。
 * - 选项：Aa 区分大小写、词 整词、{} 包含代码（UI-65）。「包含代码」默认关 = 代码块和行内代码里的不算，
 *   打开才算（三个开关都是「打开 = 多一个条件」）。关着时代码里也有命中，计数下面提示「代码里还有 n 处（已跳过）」，
 *   全部命中都在代码里时不再只显示红色「无结果」。旧版存的 skipCode 自动换算过来。
 *
 * 所有 DOM 改动之后走 app.js 传进来的回调（commitHistory → 改 → syncFromRich + commitHistory），
 * 保证 Markdown、撤销、自动保存一致。
 */

import { textareaSpanRect } from "./ta-mirror.js";
// P2-2：当前那一处在折叠起来的标题下面时，先展开
import { unfoldAt } from "./fold.js";
import { platformKey, keyFor } from "./keys.js";
import { scrollBehavior } from "./block-ops.js";

const OPT_KEY = "inkstream:find-opts";
const HL = "ink-find";
const HL_CUR = "ink-find-current";
const BLOCK_TAGS = new Set([
  "P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "PRE", "TD", "TH", "BLOCKQUOTE",
  "FIGCAPTION", "FIGURE", "DIV", "SECTION", "ASIDE", "DT", "DD", "UL", "OL", "TABLE", "TR", "HR"
]);
const INLINE_TAGS = new Set(["STRONG", "B", "EM", "I", "U", "S", "DEL", "STRIKE", "CODE", "A", "SPAN", "MARK", "SUB", "SUP", "INS"]);

let ctx = null;
let bar = null;
let input = null;
let replaceInput = null;
let countEl = null;
let noteEl = null;
let mark = null; // 源码模式下「当前那一处」的框
const optBtns = {};

let opts = loadOpts();
let isOpen = false;
let replaceMode = false;
let matches = []; // 富文本：{range, seg, start, end}；源码：{start, end}
let current = -1;
let titleHits = 0;
let codeHits = 0; // 「包含代码」关着时，被跳过的代码里的命中数（UI-65）
let anchor = null; // 打开时的光标位置：富文本是 Range，源码是数字
let lastFocus = null; // 关掉时要回去的地方
let editTimer = null;
let flashNote = "";
let flashTimer = null;

/* ---------------- 选项 ---------------- */

function loadOpts() {
  const base = { caseSensitive: false, wholeWord: false, includeCode: false };
  try {
    const saved = JSON.parse(localStorage.getItem(OPT_KEY) || "{}") || {};
    // 旧版存的是 skipCode（默认 true）：关掉过「跳过代码」的人 = 打开了「包含代码」
    if (saved.includeCode == null && saved.skipCode != null) saved.includeCode = saved.skipCode === false;
    delete saved.skipCode;
    return { ...base, ...saved };
  } catch (_) {
    return base;
  }
}

/** 代码块和行内代码里的不算（「包含代码」关着） */
function skippingCode() {
  return !opts.includeCode;
}

function saveOpts() {
  try {
    localStorage.setItem(OPT_KEY, JSON.stringify(opts));
  } catch (_) {
    /* 只在本页生效 */
  }
}

/* ---------------- 匹配 ---------------- */

function buildRegex(query) {
  if (!query) return null;
  let src = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 整词只对英文有意义：前后不能紧挨着英文字母、数字或下划线
  if (opts.wholeWord) src = `(?<![A-Za-z0-9_])${src}(?![A-Za-z0-9_])`;
  try {
    return new RegExp(src, opts.caseSensitive ? "g" : "gi");
  } catch (_) {
    return null;
  }
}

function eachMatch(re, text, fn) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    if (!m[0].length) {
      re.lastIndex += 1;
      continue;
    }
    fn(m.index, m.index + m[0].length);
  }
}

function blockOf(node) {
  let el = node.parentElement;
  while (el && el !== ctx.rich && !BLOCK_TAGS.has(el.tagName)) el = el.parentElement;
  return el || ctx.rich;
}

/** 富文本按块切成段：{block, text, nodes:[{node, start, len}]}；跳过代码时，代码里的文字把段切开 */
function richSegments(skipCode = skippingCode()) {
  const segs = [];
  const walker = document.createTreeWalker(ctx.rich, NodeFilter.SHOW_TEXT);
  let cur = null;
  let n;
  while ((n = walker.nextNode())) {
    if (!n.data) continue;
    const parent = n.parentElement;
    if (!parent) continue;
    // 编辑区里不可编辑的小零件（如果有）不参与查找
    const fixed = parent.closest('[contenteditable="false"]');
    if (fixed && ctx.rich.contains(fixed)) {
      cur = null;
      continue;
    }
    if (skipCode && parent.closest("pre, code")) {
      cur = null;
      continue;
    }
    const block = blockOf(n);
    if (!cur || cur.block !== block) {
      cur = { block, text: "", nodes: [] };
      segs.push(cur);
    }
    cur.nodes.push({ node: n, start: cur.text.length, len: n.data.length });
    cur.text += n.data;
  }
  return segs;
}

function pointIn(seg, idx, isEnd) {
  const list = seg.nodes;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    const end = it.start + it.len;
    if (idx < end || (idx === end && (isEnd || i === list.length - 1))) return { node: it.node, offset: idx - it.start };
  }
  const last = list[list.length - 1];
  return { node: last.node, offset: last.len };
}

function richMatches(re) {
  const out = [];
  richSegments().forEach((seg) => {
    eachMatch(re, seg.text, (start, end) => {
      const a = pointIn(seg, start, false);
      const b = pointIn(seg, end, true);
      const range = document.createRange();
      try {
        range.setStart(a.node, a.offset);
        range.setEnd(b.node, b.offset);
      } catch (_) {
        return;
      }
      out.push({ range, seg, start, end });
    });
  });
  return out;
}

/** 源码里的代码区间：围栏代码块 + 行内代码 */
function sourceCodeSpans(value) {
  const spans = [];
  const fenceRe = /^ {0,3}(`{3,}|~{3,})/;
  let pos = 0;
  let fence = null;
  let fenceStart = 0;
  value.split("\n").forEach((line) => {
    const start = pos;
    pos += line.length + 1;
    const f = line.match(fenceRe);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.replace(fenceRe, "").trim()) {
        spans.push([fenceStart, start + line.length]);
        fence = null;
      }
      return;
    }
    if (f) {
      fence = f[1];
      fenceStart = start;
      return;
    }
    const inline = /(`+)(?:[^`]|[^`][\s\S]*?[^`])\1(?!`)/g;
    let m;
    while ((m = inline.exec(line))) spans.push([start + m.index, start + m.index + m[0].length]);
  });
  if (fence) spans.push([fenceStart, value.length]);
  return spans;
}

function sourceMatches(re) {
  const value = ctx.textarea.value;
  const spans = skippingCode() ? sourceCodeSpans(value) : [];
  const out = [];
  eachMatch(re, value, (start, end) => {
    if (spans.some(([s, e]) => start < e && end > s)) return;
    out.push({ start, end });
  });
  return out;
}

/** 「包含代码」关着时：算上代码一共有几处（只数，不建 Range），减去正文里的就是被跳过的 */
function countWithCode(re) {
  let n = 0;
  if (ctx.isRich()) {
    richSegments(false).forEach((seg) =>
      eachMatch(re, seg.text, () => {
        n += 1;
      })
    );
  } else {
    eachMatch(re, ctx.textarea.value, () => {
      n += 1;
    });
  }
  return n;
}

/* ---------------- 高亮与计数 ---------------- */

function highlightApi() {
  return typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";
}

function clearHighlights() {
  if (!highlightApi()) return;
  CSS.highlights.delete(HL);
  CSS.highlights.delete(HL_CUR);
}

function paintHighlights() {
  if (!highlightApi()) return;
  if (!isOpen || !ctx.isRich() || !matches.length) {
    clearHighlights();
    return;
  }
  CSS.highlights.set(HL, new Highlight(...matches.map((m) => m.range)));
  const cur = matches[current];
  if (cur) {
    const h = new Highlight(cur.range);
    h.priority = 1;
    CSS.highlights.set(HL_CUR, h);
  } else CSS.highlights.delete(HL_CUR);
}

function paintSourceMark() {
  if (!mark) return;
  const m = matches[current];
  const ta = ctx.textarea;
  if (!isOpen || ctx.isRich() || !m) {
    mark.hidden = true;
    return;
  }
  const r = textareaSpanRect(ta, m.start, m.end);
  if (!r) {
    mark.hidden = true;
    return;
  }
  const cardBox = ctx.card.getBoundingClientRect();
  const taBox = ta.getBoundingClientRect();
  const top = taBox.top - cardBox.top + r.top - ta.scrollTop;
  const left = taBox.left - cardBox.left + r.left - ta.scrollLeft;
  const inView = top + r.height > taBox.top - cardBox.top && top < taBox.bottom - cardBox.top;
  mark.hidden = !inView;
  mark.style.top = `${top}px`;
  mark.style.left = `${left - 1}px`;
  mark.style.width = `${Math.max(4, r.width + 2)}px`;
  mark.style.height = `${r.height}px`;
}

function paintCount() {
  const q = input.value;
  // 正文里没有、但代码里有：不是真的「无结果」，不标红，下面一行说清楚（UI-65）
  const onlyInCode = !!q && !matches.length && codeHits > 0;
  if (!q) countEl.textContent = "";
  else if (!matches.length) countEl.textContent = onlyInCode ? "正文无结果" : "无结果";
  else countEl.textContent = `${current + 1}/${matches.length}`;
  countEl.classList.toggle("is-empty", !!q && !matches.length && !onlyInCode);
  bar.querySelectorAll("[data-find-nav]").forEach((b) => {
    b.disabled = !matches.length;
  });
  bar.querySelectorAll("[data-find-replace]").forEach((b) => {
    b.disabled = !matches.length;
  });
  const notes = [];
  if (flashNote) notes.push(flashNote);
  if (titleHits) notes.push(`标题里还有 ${titleHits} 处${replaceMode ? "（标题不参与替换）" : ""}`);
  if (q && codeHits) notes.push(`代码里${matches.length ? "还" : ""}有 ${codeHits} 处（已跳过）`);
  noteEl.textContent = notes.join(" · ");
  // 有被跳过的代码命中时，顺手给一个「包含代码」的开关，不用去找上面的 {}
  if (q && codeHits) {
    const inc = document.createElement("button");
    inc.type = "button";
    inc.className = "ink-find-note-btn";
    inc.textContent = "包含代码";
    inc.title = "把代码块和行内代码里的也算进来";
    inc.addEventListener("mousedown", (e) => e.preventDefault());
    inc.addEventListener("click", () => setOpt("includeCode", true));
    noteEl.append(" · ", inc);
  }
  noteEl.hidden = !notes.length;
  syncBarHeight();
}

function paint() {
  paintHighlights();
  paintSourceMark();
  paintCount();
}

function countTitle(re) {
  if (!re || !ctx.title) return 0;
  let n = 0;
  eachMatch(re, ctx.title.value || "", () => {
    n += 1;
  });
  return n;
}

/**
 * 重新找一遍。
 * mode: "fresh"（查找词变了：从打开时的光标处往后找第一个）/ "keep"（正文变了：保持序号）/ number（指定序号）
 */
function search(mode = "keep") {
  if (!isOpen) return;
  const re = buildRegex(input.value);
  const prev = current;
  matches = re ? (ctx.isRich() ? richMatches(re) : sourceMatches(re)) : [];
  titleHits = countTitle(re);
  codeHits = re && skippingCode() ? Math.max(0, countWithCode(re) - matches.length) : 0;
  if (!matches.length) current = -1;
  else if (typeof mode === "number") current = Math.min(Math.max(0, mode), matches.length - 1);
  else if (mode === "fresh") current = firstAfterAnchor();
  else current = Math.min(Math.max(0, prev), matches.length - 1);
  paint();
  if (mode !== "keep" && current >= 0) reveal();
}

function firstAfterAnchor() {
  if (anchor == null) return 0;
  if (ctx.isRich()) {
    if (!(anchor instanceof Range) || !ctx.rich.contains(anchor.startContainer)) return 0;
    const i = matches.findIndex((m) => {
      try {
        return m.range.compareBoundaryPoints(Range.START_TO_START, anchor) >= 0;
      } catch (_) {
        return false;
      }
    });
    return i < 0 ? 0 : i;
  }
  const i = matches.findIndex((m) => m.start >= anchor);
  return i < 0 ? 0 : i;
}

/** 把当前那一处滚到可视区 */
function reveal() {
  const m = matches[current];
  if (!m) return;
  if (ctx.isRich()) {
    const rich = ctx.rich;
    unfoldAt(m.range.startContainer);
    const rect = m.range.getBoundingClientRect();
    const box = rich.getBoundingClientRect();
    const barBottom = bar.getBoundingClientRect().bottom;
    const topLimit = Math.max(box.top, barBottom) + 24;
    if (rect.top < topLimit || rect.bottom > box.bottom - 24) {
      // UI-88：系统开了「减少动态效果」就直接跳，不平滑滚动
      rich.scrollTo({ top: rich.scrollTop + rect.top - box.top - box.height * 0.38, behavior: scrollBehavior() });
    }
  } else {
    const ta = ctx.textarea;
    const r = textareaSpanRect(ta, m.start, m.end);
    if (r && (r.top < ta.scrollTop + 24 || r.top + r.height > ta.scrollTop + ta.clientHeight - 24)) {
      ta.scrollTop = Math.max(0, r.top - ta.clientHeight * 0.38);
    }
    paintSourceMark();
  }
}

function step(delta) {
  if (!matches.length) return;
  current = (current + delta + matches.length) % matches.length;
  paint();
  reveal();
}

/* ---------------- 替换 ---------------- */

/** 把富文本里的一处匹配换成 text：写进起点所在的文本节点，后面跨到的节点删掉对应部分 */
function replaceRich(m, text) {
  const s = m.start;
  const e = m.end;
  let wrote = false;
  const emptied = [];
  m.seg.nodes.forEach((it) => {
    const ns = it.start;
    const ne = it.start + it.len;
    if (ne <= s || ns >= e) return;
    const a = Math.max(s, ns) - ns;
    const b = Math.min(e, ne) - ns;
    const d = it.node.data;
    if (!wrote) {
      it.node.data = d.slice(0, a) + text + d.slice(b);
      wrote = true;
    } else {
      it.node.data = d.slice(0, a) + d.slice(b);
    }
    if (!it.node.data) emptied.push(it.node);
  });
  return emptied;
}

/** 删掉变空的文本节点和随之变空的行内格式；块被删空时补一个 <br> 保住光标位置 */
function tidy(nodes) {
  nodes.forEach((node) => {
    if (!node.isConnected || node.data) return;
    let parent = node.parentElement;
    node.remove();
    while (parent && parent !== ctx.rich && INLINE_TAGS.has(parent.tagName) && !parent.textContent && !parent.querySelector("img, br")) {
      const up = parent.parentElement;
      parent.remove();
      parent = up;
    }
    const block = parent && parent !== ctx.rich ? (BLOCK_TAGS.has(parent.tagName) ? parent : blockOf(parent)) : null;
    if (block && block !== ctx.rich && !block.textContent && !block.querySelector("img, br, hr, table, ul, ol")) {
      block.appendChild(document.createElement("br"));
    }
  });
}

function occurrences(text) {
  const re = buildRegex(input.value);
  if (!re) return 0;
  let n = 0;
  eachMatch(re, text, () => {
    n += 1;
  });
  return n;
}

/** 替换前按当前 DOM / 文本重新找一遍，避免拿着 200ms 前的旧位置去改 */
function freshen() {
  clearTimeout(editTimer);
  search("keep");
}

function replaceCurrent() {
  freshen();
  const m = matches[current];
  if (!m) return;
  const text = replaceInput.value;
  const idx = current;
  ctx.beforeChange();
  if (ctx.isRich()) {
    if (!ctx.rich.contains(m.range.startContainer)) return search("keep");
    tidy(replaceRich(m, text));
    ctx.afterRichChange();
  } else {
    const ta = ctx.textarea;
    const top = ta.scrollTop;
    ta.setRangeText(text, m.start, m.end, "end");
    ta.scrollTop = top;
    ctx.afterSourceChange();
  }
  // 替换进去的字本身也可能含查找词，跳过它们，落到原来的下一处
  search(idx + occurrences(text));
  if (!matches.length) flash("已全部替换完");
}

function replaceAll() {
  freshen();
  if (!matches.length) return;
  const text = replaceInput.value;
  const total = matches.length;
  document.dispatchEvent(new CustomEvent("inkstream:before-big-change", { detail: { reason: "replace-all", count: total } }));
  ctx.beforeChange();
  if (ctx.isRich()) {
    const emptied = [];
    for (let i = matches.length - 1; i >= 0; i--) emptied.push(...replaceRich(matches[i], text));
    tidy(emptied);
    ctx.afterRichChange();
  } else {
    const ta = ctx.textarea;
    const top = ta.scrollTop;
    let value = ta.value;
    for (let i = matches.length - 1; i >= 0; i--) {
      const m = matches[i];
      value = value.slice(0, m.start) + text + value.slice(m.end);
    }
    ta.value = value;
    ta.scrollTop = top;
    ctx.afterSourceChange();
  }
  search(0);
  flash(`已替换 ${total} 处`);
}

function flash(text) {
  flashNote = text;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    flashNote = "";
    if (isOpen) paintCount();
  }, 2600);
  paintCount();
}

/* ---------------- 打开 / 关闭 ---------------- */

const ICONS = {
  search:
    '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8.6" cy="8.6" r="5.1"/><path d="m12.4 12.4 4 4"/></svg>',
  up: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m5.5 12 4.5-4.5 4.5 4.5"/></svg>',
  down: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m5.5 8 4.5 4.5 4.5-4.5"/></svg>',
  close: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="m5.5 5.5 9 9"/><path d="m14.5 5.5-9 9"/></svg>',
  replace:
    '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5h10.5"/><path d="m11.8 4.6 2.9 2.9-2.9 2.9"/><path d="M16 12.5H5.5"/><path d="m8.2 9.6-2.9 2.9 2.9 2.9"/></svg>'
};

function iconBtn(cls, icon, title, attrs = {}) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `ink-find-btn ${cls}`.trim();
  b.innerHTML = icon;
  b.title = title;
  b.setAttribute("aria-label", title);
  Object.entries(attrs).forEach(([k, v]) => b.setAttribute(k, v));
  return b;
}

function setOpt(key, value) {
  opts[key] = !!value;
  saveOpts();
  syncOptBtns();
  search("fresh");
}

/** 开关按钮：name 是读屏名字（短），title 是悬停说明 */
function optBtn(key, label, name, title) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "ink-find-opt";
  b.textContent = label;
  b.title = title;
  b.setAttribute("aria-label", name);
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", () => setOpt(key, !opts[key]));
  optBtns[key] = b;
  return b;
}

function syncOptBtns() {
  Object.entries(optBtns).forEach(([key, b]) => {
    b.classList.toggle("is-on", !!opts[key]);
    b.setAttribute("aria-pressed", opts[key] ? "true" : "false");
  });
}

function syncBarHeight() {
  if (!bar || !ctx) return;
  ctx.card.style.setProperty("--ink-find-h", `${isOpen ? bar.offsetHeight + 10 : 0}px`);
}

function placeBar() {
  if (!bar) return;
  const sc = ctx.isRich() ? ctx.rich : ctx.textarea;
  const cardBox = ctx.card.getBoundingClientRect();
  const box = sc.getBoundingClientRect();
  bar.style.top = `${Math.max(0, box.top - cardBox.top) + 8}px`;
}

function setReplaceMode(on) {
  replaceMode = !!on;
  bar.classList.toggle("is-replace", replaceMode);
  bar.querySelector(".ink-find-toggle-replace").classList.toggle("is-on", replaceMode);
  paintCount();
}

function buildBar() {
  bar = document.createElement("div");
  bar.className = "ink-find";
  bar.hidden = true;
  bar.setAttribute("role", "search");

  const row = document.createElement("div");
  row.className = "ink-find-row";
  const field = document.createElement("label");
  field.className = "ink-find-field";
  field.innerHTML = ICONS.search;
  input = document.createElement("input");
  input.type = "text";
  input.className = "ink-find-input";
  input.placeholder = "查找";
  input.spellcheck = false;
  input.setAttribute("aria-label", "查找");
  countEl = document.createElement("span");
  countEl.className = "ink-find-count";
  field.append(input, countEl);

  // UI-52：键名统一写 Enter / Esc，修饰键按平台
  const prev = iconBtn("", ICONS.up, `上一个（${platformKey("⇧Enter")}）`, { "data-find-nav": "prev" });
  const next = iconBtn("", ICONS.down, "下一个（Enter）", { "data-find-nav": "next" });
  const opt = document.createElement("span");
  opt.className = "ink-find-opts";
  opt.append(
    optBtn("caseSensitive", "Aa", "区分大小写", "区分大小写"),
    optBtn("wholeWord", "词", "整词匹配", "整词匹配（英文）"),
    // UI-65：以前是默认开着的「</>」= 跳过代码，含义正好反了，还和浮条的「行内代码」撞了字形
    optBtn("includeCode", "{}", "包含代码", "包含代码：打开后代码块和行内代码里的也算（默认不算）")
  );
  const toggleReplace = iconBtn("ink-find-toggle-replace", ICONS.replace, `替换（${keyFor("⌘⌥F", "Ctrl+H")}）`);
  const close = iconBtn("", ICONS.close, "关闭（Esc）");
  row.append(field, prev, next, opt, toggleReplace, close);

  const row2 = document.createElement("div");
  row2.className = "ink-find-row ink-find-replace-row";
  const field2 = document.createElement("label");
  field2.className = "ink-find-field";
  replaceInput = document.createElement("input");
  replaceInput.type = "text";
  replaceInput.className = "ink-find-input";
  replaceInput.placeholder = "替换为";
  replaceInput.spellcheck = false;
  replaceInput.setAttribute("aria-label", "替换为");
  field2.append(replaceInput);
  const one = document.createElement("button");
  one.type = "button";
  one.className = "btn tiny ink-find-action";
  one.textContent = "替换";
  one.title = "替换当前这一处（在替换框里按 Enter）";
  one.dataset.findReplace = "one";
  const all = document.createElement("button");
  all.type = "button";
  all.className = "btn tiny ink-find-action";
  all.textContent = "全部替换";
  all.title = `全部替换（在替换框里按 ${platformKey("⌘Enter")}），只算一步撤销`;
  all.dataset.findReplace = "all";
  row2.append(field2, one, all);

  noteEl = document.createElement("div");
  noteEl.className = "ink-find-note";
  noteEl.hidden = true;

  bar.append(row, row2, noteEl);
  ctx.card.appendChild(bar);

  mark = document.createElement("div");
  mark.className = "ink-find-mark";
  mark.hidden = true;
  ctx.card.appendChild(mark);

  // 按钮不抢输入框的焦点
  [prev, next, toggleReplace, close, one, all].forEach((b) => b.addEventListener("mousedown", (e) => e.preventDefault()));
  prev.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  close.addEventListener("click", () => closeFind({ select: false }));
  toggleReplace.addEventListener("click", () => {
    setReplaceMode(!replaceMode);
    (replaceMode ? replaceInput : input).focus();
  });
  one.addEventListener("click", replaceCurrent);
  all.addEventListener("click", replaceAll);

  input.addEventListener("input", () => search("fresh"));
  input.addEventListener("keydown", onFieldKey);
  replaceInput.addEventListener("keydown", onFieldKey);
  syncOptBtns();
}

function onFieldKey(e) {
  if (e.isComposing || e.keyCode === 229) return;
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeFind({ select: true });
    return;
  }
  if (e.key !== "Enter") return;
  e.preventDefault();
  e.stopPropagation();
  if (e.target === replaceInput) {
    if (mod) replaceAll();
    else replaceCurrent();
    return;
  }
  step(e.shiftKey ? -1 : 1);
}

/** 打开时编辑区里的位置：下次从这里往后找；关掉后回到这里 */
function rememberFocus() {
  const active = document.activeElement;
  anchor = null;
  lastFocus = null;
  if (ctx.isRich() && ctx.rich.contains(active)) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      anchor = sel.getRangeAt(0).cloneRange();
      lastFocus = { type: "rich", range: anchor.cloneRange() };
    }
  } else if (active === ctx.textarea) {
    anchor = ctx.textarea.selectionStart;
    lastFocus = { type: "source", start: ctx.textarea.selectionStart, end: ctx.textarea.selectionEnd };
  } else if (active && active !== document.body && !bar.contains(active)) {
    lastFocus = { type: "el", el: active };
  }
}

/** 编辑区里选着一小段文字时，拿它当查找词（和 Notion / 浏览器一样） */
function selectedQuery() {
  if (ctx.isRich()) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return "";
    if (!ctx.rich.contains(sel.getRangeAt(0).commonAncestorContainer)) return "";
    const text = sel.toString();
    return text.length <= 120 && !/\n/.test(text) ? text : "";
  }
  const ta = ctx.textarea;
  if (document.activeElement !== ta || ta.selectionEnd <= ta.selectionStart) return "";
  const text = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  return text.length <= 120 && !/\n/.test(text) ? text : "";
}

function restoreFocus() {
  const f = lastFocus;
  lastFocus = null;
  if (!f) return;
  if (f.type === "rich" && ctx.isRich() && ctx.rich.contains(f.range.startContainer)) {
    ctx.rich.focus({ preventScroll: true });
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(f.range);
  } else if (f.type === "source" && !ctx.isRich()) {
    ctx.textarea.focus({ preventScroll: true });
    ctx.textarea.setSelectionRange(f.start, f.end);
  } else if (f.type === "el" && f.el.isConnected) {
    f.el.focus({ preventScroll: true });
  }
}

/**
 * 打开查找条
 * @param {{replace?:boolean}} [options]  replace=true 时同时展开替换框（⌘⌥F / Ctrl+H）
 */
export function openFind(options = {}) {
  if (!ctx) return;
  if (!bar) buildBar();
  const wantReplace = !!options.replace;
  if (!isOpen) {
    const preset = selectedQuery();
    rememberFocus();
    isOpen = true;
    bar.hidden = false;
    ctx.card.classList.add("has-find");
    if (preset) input.value = preset;
    setReplaceMode(wantReplace);
    placeBar();
    search("fresh");
  } else if (wantReplace && !replaceMode) {
    setReplaceMode(true);
  }
  const target = wantReplace ? (input.value ? replaceInput : input) : input;
  target.focus();
  target.select();
  syncBarHeight();
}

/**
 * 关掉查找条
 * @param {{select?:boolean}} [options]  select=true（Esc）：选中当前那一处；否则回到打开前的位置
 */
export function closeFind(options = {}) {
  if (!isOpen) return;
  const m = matches[current];
  isOpen = false;
  bar.hidden = true;
  if (mark) mark.hidden = true;
  ctx.card.classList.remove("has-find");
  clearHighlights();
  syncBarHeight();
  clearTimeout(editTimer);
  if (options.select && m) {
    if (ctx.isRich() && ctx.rich.contains(m.range.startContainer)) {
      ctx.rich.focus({ preventScroll: true });
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(m.range.cloneRange());
    } else if (!ctx.isRich()) {
      ctx.textarea.focus({ preventScroll: true });
      ctx.textarea.setSelectionRange(m.start, m.end);
    }
    lastFocus = null;
  } else {
    restoreFocus();
  }
  matches = [];
  current = -1;
}

export function isFindOpen() {
  return isOpen;
}

/** 正文变了（输入、撤销、换文稿、切模式）：200ms 后重算，保持当前序号 */
function scheduleResearch() {
  if (!isOpen) return;
  clearTimeout(editTimer);
  editTimer = setTimeout(() => {
    placeBar();
    search("keep");
  }, 200);
}

/**
 * @param {{
 *   card: HTMLElement, rich: HTMLElement, textarea: HTMLTextAreaElement, title?: HTMLInputElement,
 *   isRich: () => boolean,
 *   beforeChange: () => void,      // 改之前：把当前状态记进撤销历史
 *   afterRichChange: () => void,   // 富文本 DOM 改完：同步 Markdown + 记一步历史
 *   afterSourceChange: () => void  // 源码框改完：同步 Markdown + 记一步历史
 * }} options
 */
export function initFind(options) {
  if (ctx) return;
  ctx = options;
  ctx.rich.addEventListener("input", scheduleResearch);
  ctx.textarea.addEventListener("input", scheduleResearch);
  if (ctx.title) ctx.title.addEventListener("input", scheduleResearch);
  document.addEventListener("inkstream:doc-changed", scheduleResearch);
  ctx.textarea.addEventListener("scroll", () => {
    if (isOpen && !ctx.isRich()) paintSourceMark();
  }, { passive: true });
  window.addEventListener("resize", () => {
    if (!isOpen) return;
    placeBar();
    paintSourceMark();
    syncBarHeight();
  });
}
