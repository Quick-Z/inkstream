/**
 * 墨川 — 长文编辑器（所见即所得）：边打边变的 Markdown 快捷写法、富文本输入 / 按键 / 粘贴事件（从 app.js 拆出）
 */
import { editorHtmlFromMarkdown } from "./richtext.js";
import { createClipboard } from "./paste.js";
import { themeStyles } from "./themes.js";
import { toast } from "./delete-undo.js";
import { blockKeyAction, runBlockCommand } from "./block-ops.js";
import { setCallout, calloutMarkerType } from "./editor-syntax.js";
import { blockSelectEsc } from "./block-select.js";
import { codeTab, codeSelectAll } from "./code-tools.js";
import { tableEnter, tableTab, tableRowMoveKey } from "./table-tools.js";
import { IS_MAC_KEYS, ZWSP_RE, applyTagStyle, blockOf, els, insertionAnchor, isRich, listItemHostOf, markImagesDirty, placeBlocksAt, placeCaretEnd, placeCaretStart, serializeRich, state, syncFromRich } from "./app.js";
import { insertAtCursor } from "./import-files.js";
import { canonMarkdown, commitHistory, historyIndex, historyStates, historyTimer, redoEdit, setHistoryIndex, undoEdit, updateHistoryButtons } from "./edit-history.js";
import { chooseSlashActive, closeSlash, hideBubble, maybeOpenSlashRich, moveSlash, slash, updateSlashQueryRich, updateSlashToken } from "./slash-bubble.js";
import { applyToolRich, caretIndexIn, isBlankBlock, liftListItem, linkDialog, mergeBackward, openLinkDialog, replaceBlockTag, safeLinkHref, splitRichBlock, textPoint, textRange, turnInto } from "./rich-commands.js";

/* ------------------------------------------------------------------ */
/* Typora 式实时 Markdown：边打边变                                     */
/* ------------------------------------------------------------------ */
/*
 * 块级（段落开头）
 *   打空格时：# … ###### 标题、- * + 无序列表、1. / 1) 有序列表（保留起始序号）、
 *             [ ] / [x] / [] 待办、> 或 " 引用、```语言 代码块
 *   立即：    ---  分隔线（Notion 的习惯，菜单里灰字写的就是它）
 *   回车时：  ```语言 代码块、--- *** ___ 分隔线、| 列 | 列 | 表格（Typora 的习惯）
 *   列表项开头打 [ ] / [x]：变成待办
 * 行内（打出收尾符号的那一下）
 *   **粗体** __粗体__ *斜体* _斜体_ `代码` ~~删除线~~ [文字](链接) ![说明](图片地址)
 * 刚自动变完就按 ⌘Z：还原成刚才敲的字面文本（和 Typora / Notion 一样）。
 */

const SPACE_RULES = [
  { re: /^(#{1,6})\s$/, spec: (m) => ({ key: `h${m[1].length}` }) },
  { re: /^[-*+]\s$/, spec: () => ({ key: "ul" }) },
  { re: /^(\d{1,9})[.)]\s$/, spec: (m) => ({ key: "ol", start: Number(m[1]) }) },
  { re: /^\[([ xX]?)\]\s$/, spec: (m) => ({ key: "todo", checked: /x/i.test(m[1]) }) },
  { re: /^[>"“”]\s$/, spec: () => ({ key: "quote" }) },
  { re: /^```([\w+#.-]*)\s$/, spec: (m) => ({ key: "code", lang: m[1] }) }
];

const ENTER_RULES = [
  { re: /^```([\w+#.-]*)\s*$/, spec: (m) => ({ key: "code", lang: m[1] }) },
  { re: /^(?:-{3,}|\*{3,}|_{3,})\s*$/, spec: () => ({ key: "hr" }) },
  {
    re: /^\s*\|(.+)\|\s*$/,
    spec: (m) => ({ key: "table", headers: m[1].split("|").map((s) => s.trim()) })
  }
];

/* 行内规则：第一组是收尾符号前面那个字（防止 *** 之类误判），d 是两侧符号的长度 */
const INLINE_RULES = [
  { re: /!\[([^\]\n]*)\]\(([^()\s]+)\)$/, kind: "img" },
  { re: /(^|[^!\\])\[([^\]\n]+)\]\(([^()\s]+)\)$/, kind: "a" },
  // 内容首尾不能是空白，也不能是符号本身：*** / ___ 是分隔线，不是「斜体的 *」
  { re: /(^|[^*\\])\*\*(?=[^\s*])([^*\n]*?[^\s*])\*\*$/, kind: "strong", d: 2 },
  { re: /(^|[^\p{L}\p{N}_\\])__(?=[^\s_])([^_\n]*?[^\s_])__$/u, kind: "strong", d: 2 },
  { re: /(^|[^*\\])\*(?=[^\s*])([^*\n]*?[^\s*])\*$/, kind: "em", d: 1 },
  { re: /(^|[^\p{L}\p{N}_\\])_(?=[^\s_])([^_\n]*?[^\s_])_$/u, kind: "em", d: 1 },
  { re: /(^|[^~\\])~~(?=[^\s~])([^~\n]*?[^\s~])~~$/, kind: "del", d: 2 },
  // P1-5 高亮：两侧紧贴非空白，`a == b ==` 不会被误转
  { re: /(^|[^=\\])==(?=[^\s=])([^=\n]*?[^\s=])==$/, kind: "mark", d: 2 },
  { re: /(^|[^`\\])`([^`\n]+)`$/, kind: "code" }
];
const INLINE_CLOSERS = "*_`~)=";

/* 行内格式收尾后，光标后面垫一个零宽空格：否则 Chrome 会把接着打的字塞进 <strong> 里。
 * 一打字就把它删掉；序列化时也会滤掉。 */
const ZWSP = "\u200b";
export let zwspNode = null;
/** 别的模块不能直接给 import 进来的变量赋值，经这里改 */
export function setZwspNode(v) {
  zwspNode = v;
}

export function cleanZwsp() {
  const node = zwspNode;
  if (!node) return;
  if (!node.isConnected) {
    zwspNode = null;
    return;
  }
  const i = node.nodeValue.indexOf(ZWSP);
  if (i < 0) {
    zwspNode = null;
    return;
  }
  const sel = window.getSelection();
  const caretHere = sel && sel.rangeCount && sel.anchorNode === node;
  if (node.nodeValue.length > 1) {
    node.deleteData(i, 1); // 选区是活的，删字后光标自动跟着挪
    zwspNode = null;
  } else if (!caretHere) {
    node.remove();
    zwspNode = null;
  }
}

/* ---------------- 自动变换的撤销 ---------------- */

export let autoFormat = null;
/** 别的模块不能直接给 import 进来的变量赋值，经这里改 */
export function setAutoFormat(v) {
  autoFormat = v;
}

function rememberAutoFormat(rec) {
  autoFormat = rec;
}

function placeCaretAtIndex(block, index) {
  const p = textPoint(block, index);
  const r = document.createRange();
  r.setStart(p.node, p.offset);
  r.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

/** 刚自动变完就按 ⌘Z：退回字面文本。成功返回 true，否则交给普通撤销 */
function undoAutoFormat() {
  const rec = autoFormat;
  autoFormat = null;
  if (!rec || !rec.el || !rec.el.isConnected) return false;

  // 变换后的状态如果已经进了历史，先把它丢掉，免得再按一次 ⌘Z 又变回去
  clearTimeout(historyTimer);
  const cur = historyStates[historyIndex];
  if (historyIndex > 0 && cur && canonMarkdown(cur.value) === canonMarkdown(serializeRich())) {
    historyStates.splice(historyIndex);
    setHistoryIndex(historyIndex - 1);
    updateHistoryButtons();
  }

  if (rec.type === "inline") {
    const text = document.createTextNode(rec.literal);
    rec.el.replaceWith(text);
    if (rec.zwsp && rec.zwsp.isConnected && rec.zwsp.nodeValue === ZWSP) rec.zwsp.remove();
    const r = document.createRange();
    r.setStart(text, text.nodeValue.length);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    syncFromRich();
    return true;
  }

  const el = rec.el;
  let host = null;
  switch (rec.key) {
    case "todo-li":
      el.removeAttribute("data-checked");
      el.innerHTML = rec.clone.innerHTML;
      placeCaretAtIndex(el, rec.caret);
      syncFromRich();
      return true;
    case "ul":
    case "ol":
    case "todo":
      host = liftListItem(el);
      break;
    case "quote":
      host = el.parentElement && el.parentElement.tagName === "BLOCKQUOTE" ? el.parentElement : el;
      break;
    case "code":
      host = el.closest("pre") || el;
      break;
    case "table":
      host = el.closest("table") || el;
      break;
    case "hr": {
      const hr = el.previousElementSibling;
      if (hr && hr.tagName === "HR") hr.remove();
      host = el;
      break;
    }
    default:
      host = el;
  }
  host.replaceWith(rec.clone);
  placeCaretAtIndex(rec.clone, rec.caret);
  syncFromRich();
  return true;
}

/* ---------------- 块级 ---------------- */

/** 把段落开头的 [0, cut) 删掉，再把整块变成 spec.key 对应的类型 */
function convertBlock(block, cut, spec) {
  commitHistory();
  const clone = block.cloneNode(true);
  textRange(block, 0, cut).deleteContents();
  if (isBlankBlock(block)) block.innerHTML = "<br>";
  const el = turnInto(block, spec.key, spec);
  if (el && el.nodeType === Node.ELEMENT_NODE && !["hr", "code", "table"].includes(spec.key)) placeCaretStart(el);
  if (el) rememberAutoFormat({ type: "block", key: spec.key, el, clone, caret: cut });
  syncFromRich();
}

/** 空格 / 立即触发的块级写法 */
function applyBlockShortcut(e) {
  if (!e || e.inputType !== "insertText" || !e.data) return false;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const block = blockOf(sel.anchorNode);
  if (!block) return false;
  const caret = caretIndexIn(block);
  if (caret < 1 || caret > 24) return false;
  const text = block.textContent;
  const head = text.slice(0, caret);

  // 列表项开头打 [ ] / [x]：普通列表项变待办（"- [ ] " 就是这么来的）
  if (block.tagName === "LI") {
    const m = head.match(/^\[([ xX]?)\]\s$/);
    if (!m || block.parentElement.tagName !== "UL" || block.hasAttribute("data-checked")) return false;
    commitHistory();
    const clone = block.cloneNode(true);
    textRange(block, 0, caret).deleteContents();
    if (isBlankBlock(block)) block.innerHTML = "<br>";
    block.setAttribute("data-checked", /x/i.test(m[1]) ? "true" : "false");
    placeCaretStart(block);
    rememberAutoFormat({ type: "block", key: "todo-li", el: block, clone, caret });
    syncFromRich();
    return true;
  }

  // P1-4：引用的首段开头打 [!tip] 再按空格 → 提示框（Typora 的写法）；紧接着 ⌘Z 退回字面文字
  const quoteHost = block.parentElement;
  if (block.tagName === "P" && quoteHost && quoteHost.tagName === "BLOCKQUOTE") {
    const type =
      quoteHost.firstElementChild === block && !quoteHost.hasAttribute("data-callout") ? calloutMarkerType(head) : "";
    if (!type) {
      // 提示框 / 引用里打 `- `、`1. `、`[ ] ` 变列表，列表留在框里（框里写「两段加一个列表」）
      if (!/\s$/.test(head)) return false;
      for (const rule of SPACE_RULES) {
        const m = head.match(rule.re);
        if (!m) continue;
        const spec = rule.spec(m);
        if (!["ul", "ol", "todo"].includes(spec.key)) return false;
        convertBlock(block, caret, { ...spec, keepQuote: true });
        return true;
      }
      return false;
    }
    commitHistory();
    const clone = quoteHost.cloneNode(true);
    textRange(block, 0, caret).deleteContents();
    if (isBlankBlock(block)) block.innerHTML = "<br>";
    setCallout(quoteHost, type);
    placeCaretStart(block);
    rememberAutoFormat({ type: "block", key: "callout", el: quoteHost, clone, caret });
    syncFromRich();
    return true;
  }

  if (block.tagName !== "P" || block.parentElement !== els.wysiwyg) return false;
  let spec = null;
  if (/\s$/.test(head)) {
    for (const rule of SPACE_RULES) {
      const m = head.match(rule.re);
      if (m) {
        spec = rule.spec(m);
        break;
      }
    }
  } else if (head === "---" && text.length === caret) {
    spec = { key: "hr" };
  }
  if (!spec) return false;
  convertBlock(block, caret, spec);
  return true;
}

/** 回车触发的块级写法：整段就是 ```js / --- / | a | b | 时 */
function applyEnterShortcut() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const block = blockOf(sel.anchorNode);
  if (!block || block.tagName !== "P" || block.parentElement !== els.wysiwyg) return false;
  const raw = block.textContent;
  if (caretIndexIn(block) !== raw.length) return false;
  const text = raw.replace(/\u200b/g, "").replace(/\u00a0/g, " ");
  for (const rule of ENTER_RULES) {
    const m = text.match(rule.re);
    if (!m) continue;
    convertBlock(block, raw.length, rule.spec(m));
    return true;
  }
  return false;
}

/* ---------------- 行内 ---------------- */

function applyInlineShortcut(e) {
  if (!e || e.inputType !== "insertText" || !e.data) return false;
  if (!INLINE_CLOSERS.includes(e.data.slice(-1))) return false;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const node = sel.anchorNode;
  const holder = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
  if (!holder || holder.closest("pre, code, a")) return false;
  const block = blockOf(node);
  if (!block) return false;
  const caret = caretIndexIn(block);
  const before = block.textContent.slice(0, caret);

  for (const rule of INLINE_RULES) {
    const m = rule.re.exec(before);
    if (!m) continue;
    const start = m.index + (rule.kind === "img" ? 0 : m[1].length);
    // 开头和收尾得在同一层（比如都在段落里），跨了别的格式就不动
    if (textPoint(block, start, true).node.parentNode !== textPoint(block, caret).node.parentNode) return false;

    commitHistory();
    const literal = before.slice(start);
    let el;
    if (rule.d) {
      // 先删收尾、再删开头，位置不会互相影响；中间的内容（可能带别的格式）原样包起来
      textRange(block, caret - rule.d, caret).deleteContents();
      textRange(block, start, start + rule.d).deleteContents();
      const r = textRange(block, start, caret - 2 * rule.d);
      el = document.createElement(rule.kind);
      el.appendChild(r.extractContents());
      r.insertNode(el);
    } else {
      const r = textRange(block, start, caret);
      r.deleteContents();
      if (rule.kind === "code") {
        el = document.createElement("code");
        el.textContent = m[2];
      } else if (rule.kind === "a") {
        el = document.createElement("a");
        el.setAttribute("href", m[3]);
        el.textContent = m[2];
      } else {
        el = document.createElement("img");
        el.setAttribute("src", m[2]);
        el.setAttribute("alt", m[1]);
      }
      r.insertNode(el);
    }
    if (rule.kind === "img") el.setAttribute("style", themeStyles(state.theme).img);
    else applyTagStyle(el);

    const z = document.createTextNode(ZWSP);
    el.after(z);
    const c = document.createRange();
    c.setStart(z, 1);
    c.collapse(true);
    sel.removeAllRanges();
    sel.addRange(c);
    zwspNode = z;
    rememberAutoFormat({ type: "inline", el, zwsp: z, literal });
    syncFromRich();
    return true;
  }
  return false;
}

/* ---------------- 块首退格：先退回普通段落（Notion / Typora） ---------------- */

function revertBlockAtStart() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  const inner = blockOf(range.startContainer);
  // 松散列表项第一段的段首：按列表项处理（先降级成正文），不是并进上一项
  const block = listItemHostOf(inner);
  if (!block || block.closest("table")) return false;
  const before = document.createRange();
  before.setStart(inner, 0);
  before.setEnd(range.startContainer, range.startOffset);
  if (before.toString().replace(/\u200b/g, "") !== "" || before.cloneContents().querySelector("img")) return false;

  const tag = block.tagName;
  if (/^H[1-6]$/.test(tag)) {
    commitHistory();
    placeCaretStart(replaceBlockTag(block, "P"));
    return true;
  }
  if (tag === "LI") {
    commitHistory();
    const list = block.parentElement;
    if (list.parentElement && list.parentElement.tagName === "LI") outdentListItem(block);
    else placeCaretStart(liftListItem(block));
    return true;
  }
  if (tag === "PRE") {
    // 有代码时块首退格什么都不做，免得整段代码被并进上一段
    if (block.textContent.replace(/[\u200b\n]/g, "") !== "") return true;
    commitHistory();
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    applyTagStyle(p);
    block.replaceWith(p);
    placeCaretStart(p);
    return true;
  }
  const quote = block.parentElement;
  if (tag === "P" && quote && quote.tagName === "BLOCKQUOTE" && block === quote.firstElementChild) {
    commitHistory();
    quote.before(block);
    if (!quote.children.length) quote.remove();
    applyTagStyle(block);
    placeCaretStart(block);
    return true;
  }
  return false;
}

/* ---------------- 表格里的 Tab：下一格 / 上一格，最后一格再按就加一行（Typora） ---------------- */

function moveTableCell(cell, dir) {
  // P1-7：跳格和加行都在 table-tools.js（新行带上各列的对齐，一步撤销）
  tableTab(cell, dir);
}

/* ---------------- 列表缩进：Tab / Shift+Tab ---------------- */

export function indentListItem(li) {
  const prev = li.previousElementSibling;
  if (!prev || prev.tagName !== "LI") return false;
  const caret = caretIndexIn(li);
  const tag = li.parentElement.tagName;
  let sub = prev.lastElementChild;
  if (!sub || sub.tagName !== tag) {
    sub = document.createElement(tag);
    applyTagStyle(sub);
    prev.appendChild(sub);
  }
  sub.appendChild(li);
  placeCaretAtIndex(li, Math.max(0, caret));
  return true;
}

export function outdentListItem(li) {
  const list = li.parentElement;
  const parentLi = list && list.parentElement;
  if (!parentLi || parentLi.tagName !== "LI") return false;
  const caret = caretIndexIn(li);
  // 后面的兄弟跟着它，变成它的子项，顺序不乱
  const rest = [];
  for (let n = li.nextElementSibling; n; n = n.nextElementSibling) rest.push(n);
  if (rest.length) {
    const sub = list.cloneNode(false);
    rest.forEach((n) => sub.appendChild(n));
    li.appendChild(sub);
  }
  parentLi.after(li);
  if (!list.children.length) list.remove();
  placeCaretAtIndex(li, Math.max(0, caret));
  return true;
}

/* ---------------- 富文本事件 ---------------- */

export function onRichInput(e) {
  if (!e || !e.isComposing) cleanZwsp();
  syncFromRich();
  if (slash.open && slash.rich) {
    updateSlashQueryRich();
    return;
  }
  if (e && e.isComposing) return;
  if (applyBlockShortcut(e)) return;
  if (applyInlineShortcut(e)) return;
  if (e && e.inputType && !e.inputType.startsWith("insert")) return;
  maybeOpenSlashRich();
}

export function onRichCompositionStart() {
  if (slash.open && slash.rich) {
    slash.composing = true;
    updateSlashToken();
  }
}

export function onRichCompositionEnd() {
  cleanZwsp();
  if (slash.open && slash.rich) {
    slash.composing = false;
    updateSlashQueryRich();
    return;
  }
  maybeOpenSlashRich();
}

export function onRichKeydown(e) {
  const mod = e.metaKey || e.ctrlKey;
  const isUndo = mod && !e.shiftKey && e.key.toLowerCase() === "z";
  // 自动变换只在「紧接着」按 ⌘Z 时可以退回字面文本
  if (!isUndo && !["Shift", "Meta", "Control", "Alt", "CapsLock"].includes(e.key)) autoFormat = null;

  if (isUndo) {
    e.preventDefault();
    if (!undoAutoFormat()) undoEdit();
    return;
  }
  // 格式键只认平台主键（Mac ⌘ / Windows Ctrl），且不带 ⇧⌥：
  // Mac 上 Ctrl+B/K/Y 是编辑区自带的移动光标 / 删到行尾 / 粘回，Windows 上 Ctrl+Shift+I 是开发者工具、⌘⇧B 是书签栏
  const platformMod = IS_MAC_KEYS ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const lowerKey = String(e.key || "").toLowerCase();
  if ((!IS_MAC_KEYS && platformMod && !e.shiftKey && !e.altKey && lowerKey === "y") || (mod && e.shiftKey && lowerKey === "z")) {
    e.preventDefault();
    redoEdit();
    return;
  }
  if (platformMod && !e.shiftKey && !e.altKey && ["b", "i", "u", "k"].includes(lowerKey)) {
    e.preventDefault();
    if (lowerKey === "k") {
      hideBubble();
      openLinkDialog();
    } else {
      applyToolRich({ b: "bold", i: "italic", u: "underline" }[lowerKey]);
    }
    return;
  }
  // P0-4：⌘E 行内代码；⌘⇧S / ⌘⇧X 删除线（按 e.code 判断；Mac 上只认 ⌘，Ctrl+E 是编辑区自带的「到行尾」）
  if (platformMod && !e.altKey && !e.isComposing && e.keyCode !== 229) {
    if (!e.shiftKey && (e.code === "KeyE" || e.key.toLowerCase() === "e")) {
      e.preventDefault();
      applyToolRich("code");
      return;
    }
    if (e.shiftKey && (e.code === "KeyS" || e.code === "KeyX")) {
      e.preventDefault();
      e.stopPropagation(); // 别让全局的 ⌘S 顺手再存一次
      applyToolRich("strike");
      return;
    }
    // P1-5：⌘⇧H（Windows：Ctrl+Shift+H）主题高亮，再按一次取消
    if (e.shiftKey && e.code === "KeyH") {
      e.preventDefault();
      e.stopPropagation();
      applyToolRich("highlight");
      return;
    }
  }
  // P1-7：光标在表格单元格里时 ⌘⇧↑/↓ 移动的是整行（table-tools.js），表格外才是移动整块
  if (tableRowMoveKey(e)) {
    closeSlash();
    hideBubble();
    return;
  }
  // P0-5：⌘⇧↑/↓ 移动块、⌘D 复制块、⌘⌥0–9 转换块类型（block-ops.js）；放在斜杠菜单分支之前
  const blockAct = blockKeyAction(e);
  if (blockAct) {
    e.preventDefault();
    closeSlash();
    hideBubble();
    runBlockCommand(blockAct);
    return;
  }

  // 输入法正在拼字时，方向键和回车是给候选框用的
  if (slash.open && slash.rich && !e.isComposing && e.keyCode !== 229) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveSlash(1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      moveSlash(-1);
      return;
    }
    if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !mod) {
      if (slash.items.length) {
        e.preventDefault();
        chooseSlashActive();
        return;
      }
      // 没有结果时回车照常换行
      closeSlash();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeSlash();
      return;
    }
  }

  // P1-1：没有浮层时 Esc 选中光标所在的块（浮条开着时第一次 Esc 先收起浮条），block-select.js
  if (e.key === "Escape" && !(slash.open && slash.rich) && !linkDialog && blockSelectEsc(e)) return;

  const curBlock = (() => {
    const sel = window.getSelection();
    return sel && sel.anchorNode ? blockOf(sel.anchorNode) : null;
  })();

  // P1-6：⌘A 在代码块里第一次只选中这段代码，再按一次才全选全文（code-tools.js）
  if (curBlock && curBlock.tagName === "PRE" && codeSelectAll(e, curBlock)) return;

  // Tab / Shift+Tab：表格里跳格、列表项缩进、代码块里缩进 / 减少缩进（选中多行时整体处理）；别的地方不让焦点跳走
  if (e.key === "Tab" && !mod && !e.altKey && !e.isComposing) {
    e.preventDefault();
    const cell = curBlock && curBlock.closest("td, th");
    // 松散列表（li > p）里光标在段落上：缩进的是整个列表项（P0-2）
    const tabLi =
      curBlock && curBlock.tagName === "LI"
        ? curBlock
        : curBlock && /^(P|DIV)$/.test(curBlock.tagName) && curBlock.parentElement && curBlock.parentElement.tagName === "LI"
          ? curBlock.parentElement
          : null;
    if (cell) {
      moveTableCell(cell, e.shiftKey ? -1 : 1);
    } else if (tabLi) {
      commitHistory();
      if (e.shiftKey ? outdentListItem(tabLi) : indentListItem(tabLi)) {
        syncFromRich();
        commitHistory(); // 一次缩进算一步撤销（P0-1）
      }
    } else if (curBlock && curBlock.tagName === "PRE") {
      codeTab(curBlock, e.shiftKey);
    }
    return;
  }

  // 代码块是最后一块时，在代码末尾按 ↓ 跳出来，下面起一个新段落（⌘Enter 留给「推送」）
  if (e.key === "ArrowDown" && !mod && !e.shiftKey && !e.isComposing && curBlock && curBlock.tagName === "PRE" && !curBlock.nextElementSibling) {
    const sel = window.getSelection();
    if (sel.isCollapsed && caretIndexIn(curBlock) >= curBlock.textContent.replace(/\n+$/, "").length) {
      e.preventDefault();
      const p = document.createElement("p");
      p.innerHTML = "<br>";
      applyTagStyle(p);
      curBlock.after(p);
      placeCaretStart(p);
      syncFromRich();
      return;
    }
  }

  // P1-7：单元格里 ↩ 跳到下一行同一列（最后一行就加一行），⇧↩ 不换行只提示（E8：原来界面换行、存下来却是空格）
  if (e.key === "Enter" && !mod && !e.altKey && !e.isComposing && e.keyCode !== 229) {
    const cell = curBlock && curBlock.closest("td, th");
    if (cell) {
      e.preventDefault();
      tableEnter(cell, e.shiftKey);
      return;
    }
  }

  if (e.key === "Enter" && !e.shiftKey && !mod && !e.isComposing) {
    if (curBlock && curBlock.closest("table")) return;
    e.preventDefault();
    if (applyEnterShortcut()) return;
    splitRichBlock();
    return;
  }

  if (e.key === "Backspace" && !e.isComposing) {
    if (revertBlockAtStart() || mergeBackward()) {
      e.preventDefault();
      syncFromRich();
    }
  }
}

export function styleTree(root) {
  if (!root || root.nodeType !== Node.ELEMENT_NODE) return;
  applyTagStyle(root);
  root.querySelectorAll("*").forEach((el) => applyTagStyle(el));
}

export function insertMarkdownBlocks(text) {
  if (!isRich()) {
    insertAtCursor(text.endsWith("\n") ? text : text + "\n");
    return;
  }
  const html = editorHtmlFromMarkdown(text, state.images);
  const box = document.createElement("div");
  box.innerHTML = html;
  const nodes = [...box.childNodes].filter((n) => n.nodeType === Node.ELEMENT_NODE || (n.nodeType === Node.TEXT_NODE && n.nodeValue.trim()));
  if (!nodes.length) return;

  // 落点统一走 insertionAnchor：光标在列表项、表格、引用里时插到最外层容器后面，
  // 光标在标题框时用上次在编辑区里的位置（R15）
  const sel = window.getSelection();
  const spot = sel && sel.rangeCount ? insertionAnchor(sel.anchorNode, sel.anchorOffset) : insertionAnchor(null);
  commitHistory();
  placeBlocksAt(nodes, spot, { replaceBlank: true });

  nodes.forEach((n) => styleTree(n));
  const anchor = nodes[nodes.length - 1];
  if (anchor && anchor.nodeType === Node.ELEMENT_NODE) placeCaretEnd(anchor);
  syncFromRich();
}

/* P0-9 粘贴 / P1-2 复制剪切：判断与清洗都在 paste.js，这里只把编辑器的状态和工具递过去。
 * 懒创建（挂在函数上，不受 const 暂时性死区影响）。 */
export function clipboardApi() {
  if (!clipboardApi.api) {
    clipboardApi.api = createClipboard({
      root: () => els.wysiwyg,
      source: () => els.mdInput,
      isRich,
      images: () => state.images,
      addImages: (list) => {
        state.images.push(...list);
        markImagesDirty();
      },
      blockOf,
      applyTagStyle,
      styleTree,
      placeCaretEnd,
      safeLinkHref,
      syncFromRich,
      commitHistory,
      insertSource: (text) => insertAtCursor(text),
      toast
    });
  }
  return clipboardApi.api;
}

export function onRichPaste(e) {
  clipboardApi().onRichPaste(e);
}

/** 点空白处：在末尾续写（Notion 的行为） */
export function focusRichEnd() {
  const last = els.wysiwyg.lastElementChild;
  // 只有最后一块本来就是空段落 / 空标题时才复用它（分隔线、空列表不能放光标）
  if (last && /^(P|H[1-6])$/.test(last.tagName) && !last.textContent.replace(ZWSP_RE, "").trim() && !last.querySelector("img")) {
    els.wysiwyg.focus();
    placeCaretEnd(last);
    return;
  }
  const p = document.createElement("p");
  p.innerHTML = "<br>";
  applyTagStyle(p);
  els.wysiwyg.appendChild(p);
  els.wysiwyg.focus();
  placeCaretStart(p);
}
