/**
 * 墨川 — 静态目录「/目录」（P2-3）
 *
 * 在光标处插入一段「目录」+ 一个普通的有序列表：按文中的二级标题列一级、三级标题作为子项（没有二级标题时
 * 用文中最高的那一级）。是静态文字、不带链接（公众号不支持页内锚点），Markdown 里就是普通段落和列表，不新增语法，
 * 推到任何平台都是普通列表。
 *
 * 更新：标题改了以后再执行一次「/目录」，文中已经有目录时会问「替换上一个目录」还是「在这里插入」。
 * 判断「上一个目录」：光标所在的列表前面紧挨着一段「目录」；光标就在「目录」那一段里；否则取文中第一份目录。
 *
 * 接入：slash-bubble.js 的 chooseSlashRich / chooseSlash 在 item.action === "toc" 时调用 runTocRich / runTocSource。
 */

import { openPushDialog } from "./push-dialog.js";

export const TOC_LABEL = "目录";
const LABEL_RE = /^(?:\*\*|__)?\s*目录\s*(?:\*\*|__)?[:：]?\s*$/;
const ATX = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_LINE = /^\s*(?:\d{1,9}[.)]|[-*+])\s/;
const TOAST = "已插入目录。标题改了以后，记得再执行一次 /目录 刷新";

/* ---------------- 纯函数：标题 → Markdown ---------------- */

function clean(s) {
  return String(s || "")
    .replace(/\u200b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 标题里的行内 Markdown 去掉，只留文字（目录是静态文字，不带链接） */
export function plainHeadingText(text) {
  return clean(
    String(text || "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|\+\+|==|~~)(.+?)\1/g, "$2")
      .replace(/(^|[^\\])[*_`]/g, "$1")
      .replace(/\\([\\`*_{}[\]()#+\-.!>~|=])/g, "$1")
  );
}

/** 文字写进列表项时要转义的符号：行内格式符号，和行首会被当成列表 / 标题 / 引用的写法 */
function escapeItem(text) {
  let s = String(text).replace(/([\\`*_[\]~=])/g, "\\$1");
  s = s.replace(/^(\d{1,9})([.)])(\s|$)/, "$1\\$2$3");
  s = s.replace(/^([-+#>])(\s|$)/, "\\$1$2");
  return s;
}

/**
 * [{ level, text }] → 目录 Markdown（「目录」段 + 有序列表，子项缩进到父项内容起点）。没有可用的标题返回 ""。
 * 有二级标题：H2 作一级、H3 作子项（H1 和 H4 以下不进目录）；没有二级标题：最高那一级作一级、下一级作子项。
 */
export function buildTocMarkdown(headings) {
  const list = (headings || []).filter((h) => h && h.level >= 1 && h.level <= 3 && clean(h.text));
  if (!list.length) return "";
  const top = list.some((h) => h.level === 2) ? 2 : Math.min(...list.map((h) => h.level));
  const sub = top + 1;
  const lines = [];
  let n = 0;
  let m = 0;
  let indent = 3;
  list.forEach((h) => {
    const text = escapeItem(clean(h.text));
    if (h.level === top || (h.level === sub && n === 0)) {
      // 第一个一级项之前就出现的子级标题：也当一级项
      n += 1;
      m = 0;
      indent = String(n).length + 2;
      lines.push(`${n}. ${text}`);
    } else if (h.level === sub) {
      m += 1;
      lines.push(`${" ".repeat(indent)}${m}. ${text}`);
    }
  });
  if (!lines.length) return "";
  return `${TOC_LABEL}\n\n${lines.join("\n")}\n`;
}

/** 源码里的 ATX 标题（跳过代码围栏） */
export function headingsFromMarkdown(value) {
  const out = [];
  let fence = null;
  String(value || "")
    .split("\n")
    .forEach((line) => {
      const f = line.match(FENCE);
      if (fence) {
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.replace(FENCE, "").trim()) fence = null;
        return;
      }
      if (f) {
        fence = f[1];
        return;
      }
      const mm = line.match(ATX);
      if (!mm) return;
      const text = plainHeadingText(mm[2]);
      if (text) out.push({ level: mm[1].length, text });
    });
  return out;
}

/** 富文本里的顶层标题 */
export function headingsFromRich(root) {
  const out = [];
  if (!root) return out;
  [...root.children].forEach((el) => {
    if (!/^H[1-6]$/.test(el.tagName)) return;
    const text = clean(el.textContent);
    if (text) out.push({ level: Number(el.tagName[1]), text });
  });
  return out;
}

/* ---------------- 找「上一个目录」 ---------------- */

function isLabelEl(el) {
  return !!el && /^(P|DIV)$/.test(el.tagName) && LABEL_RE.test(clean(el.textContent));
}

const isList = (el) => !!el && (el.tagName === "OL" || el.tagName === "UL");

/** 富文本里的目录：{ label, list }；node 是光标所在的节点（优先认它所在的那一份） */
export function findTocRich(root, node) {
  if (!root) return null;
  let top = node && node.nodeType === 1 ? node : node && node.parentElement;
  while (top && top.parentElement !== root) top = top.parentElement;
  if (top && top.parentElement === root) {
    if (isList(top) && isLabelEl(top.previousElementSibling)) return { label: top.previousElementSibling, list: top };
    if (isLabelEl(top) && isList(top.nextElementSibling)) return { label: top, list: top.nextElementSibling };
  }
  for (const el of root.children) {
    if (isLabelEl(el) && isList(el.nextElementSibling)) return { label: el, list: el.nextElementSibling };
  }
  return null;
}

/** 源码里的目录：{ start, end }（从「目录」那一行起到列表最后一行的行尾）；pos 是光标位置 */
export function findTocMarkdown(value, pos = -1) {
  const text = String(value || "");
  const lines = text.split("\n");
  const starts = [];
  let acc = 0;
  lines.forEach((l) => {
    starts.push(acc);
    acc += l.length + 1;
  });
  const found = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = line.match(FENCE);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.replace(FENCE, "").trim()) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    if (!LABEL_RE.test(line.trim())) continue;
    // 前一行要是空行（「目录」是独立的一段）
    if (i > 0 && lines[i - 1].trim()) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j += 1;
    if (j >= lines.length || !LIST_LINE.test(lines[j])) continue;
    let k = j;
    while (k + 1 < lines.length && lines[k + 1].trim() && (LIST_LINE.test(lines[k + 1]) || /^\s+\S/.test(lines[k + 1]))) k += 1;
    found.push({ start: starts[i], end: starts[k] + lines[k].length });
  }
  if (!found.length) return null;
  if (pos >= 0) {
    const hit = found.find((t) => pos >= t.start && pos <= t.end + 1);
    if (hit) return hit;
  }
  return found[0];
}

/* ---------------- 问一句：替换还是新插 ---------------- */

async function askReplace() {
  return openPushDialog({
    size: "s", // UI-17：确认类弹窗用 s 档（440）
    title: "文中已经有一份目录",
    text: "用新生成的目录替换它，还是在光标处再插一份？",
    buttons: [
      { id: "insert", label: "在这里插入" },
      { id: "replace", label: "替换上一个目录", kind: "primary", focus: true }
    ]
  });
}

/* ---------------- 富文本 ---------------- */

/**
 * 斜杠菜单「目录」（富文本）。调用时「/目录」已经从正文里删掉了。
 * @param {{
 *   root: HTMLElement, block?: HTMLElement,
 *   insertMarkdown: (md: string) => void,          // app.js 的 insertMarkdownBlocks（自己管历史和同步）
 *   htmlFromMarkdown: (md: string) => string,      // editorHtmlFromMarkdown
 *   styleTree: (el: Element) => void,
 *   commitHistory: () => void, syncFromRich: () => void, toast: (t: string) => void,
 *   placeCaretEnd?: (el: Element) => void
 * }} o
 */
export async function runTocRich(o) {
  const root = o.root;
  const md = buildTocMarkdown(headingsFromRich(root));
  if (!md) {
    o.syncFromRich();
    o.toast("文中还没有标题：先写几个二级标题，再插目录");
    return false;
  }
  const sel = window.getSelection();
  const saved = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  const old = findTocRich(root, (o.block && o.block.isConnected ? o.block : null) || (saved && saved.startContainer));
  let choice = "insert";
  if (old) {
    o.syncFromRich();
    choice = await askReplace();
    if (!choice) return false;
  }
  root.focus({ preventScroll: true });
  if (choice === "replace" && old.label.isConnected && old.list.isConnected) {
    o.commitHistory();
    const box = document.createElement("div");
    box.innerHTML = o.htmlFromMarkdown(md);
    const nodes = [...box.children];
    nodes.forEach((n) => o.styleTree(n));
    old.label.before(...nodes);
    old.label.remove();
    old.list.remove();
    const last = nodes[nodes.length - 1];
    const back = o.block && o.block.isConnected ? o.block : null;
    const target = back || (last && (last.querySelector("li:last-child") || last));
    if (target && typeof o.placeCaretEnd === "function") o.placeCaretEnd(target);
    o.syncFromRich();
    o.commitHistory();
    nodes[0].scrollIntoView({ block: "nearest" });
    o.toast("已替换上一个目录");
    return true;
  }
  const blank = o.block && o.block.isConnected && o.block.tagName === "LI" && !o.block.textContent.replace(/[\s\u200b]/g, "") && !o.block.querySelector("img, ul, ol");
  if (blank) {
    // 「/目录」是在空列表项里打的：这一项不留，目录插在整个列表后面
    let top = o.block;
    while (top.parentElement && top.parentElement !== root) top = top.parentElement;
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    o.styleTree(p);
    o.block.remove();
    if (top.isConnected && !top.querySelector("li")) top.replaceWith(p);
    else top.after(p);
    const r = document.createRange();
    r.setStart(p, 0);
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  } else if (saved && root.contains(saved.startContainer)) {
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(saved);
  }
  o.insertMarkdown(md);
  o.toast(TOAST);
  return true;
}

/* ---------------- 源码 ---------------- */

/**
 * 斜杠菜单「目录」（源码）。start / end：要删掉的「/目录」那一段。
 * @param {{ ta: HTMLTextAreaElement, start: number, end: number,
 *   commitHistory: () => void, afterChange: () => void, toast: (t: string) => void }} o
 */
export async function runTocSource(o) {
  const ta = o.ta;
  o.commitHistory();
  let value = ta.value.slice(0, o.start) + ta.value.slice(o.end);
  let pos = o.start;
  const md = buildTocMarkdown(headingsFromMarkdown(value));
  if (!md) {
    ta.value = value;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    o.afterChange();
    o.toast("文中还没有标题：先写几个二级标题，再插目录");
    return false;
  }
  const old = findTocMarkdown(value, pos);
  let choice = "insert";
  if (old) {
    // 先把「/目录」删掉，免得弹窗开着时还留在正文里
    ta.value = value;
    ta.setSelectionRange(pos, pos);
    o.afterChange();
    choice = await askReplace();
    if (!choice) return false;
    value = ta.value;
  }
  const block = md.replace(/\n+$/, "");
  if (choice === "replace" && old) {
    value = value.slice(0, old.start) + block + value.slice(old.end);
    pos = old.start + block.length;
    ta.value = value;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    o.afterChange();
    o.toast("已替换上一个目录");
    return true;
  }
  const before = value.slice(0, pos);
  const after = value.slice(pos);
  const lead = !before || /\n\n$/.test(before) ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const tail = !after ? "\n" : /^\n\n/.test(after) ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  const insert = lead + block + tail;
  ta.value = before + insert + after;
  pos = before.length + insert.length;
  ta.focus();
  ta.setSelectionRange(pos, pos);
  o.afterChange();
  o.toast(TOAST);
  return true;
}
