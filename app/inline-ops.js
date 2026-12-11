/**
 * 墨川 — 行内格式的切换与激活态（P0-4）
 *
 * execCommand 管不好的两种行内格式在这里手动包 / 拆：
 *   - 行内代码（⌘E、浮条 </>）：选区在 code 里就去掉外壳，否则只在一个块里包 <code>；跨块时只包第一块那部分
 *   - 标题 / 表头里的加粗（⌘B）：主题已经是粗体，execCommand 会生成 font-weight:normal 的 span，
 *     序列化器不认识，界面去粗了 Markdown 却没变（E15）；这里直接包上或拆掉 <strong>
 * 另外给浮条算激活态（inlineStates）：哪些格式已经生效，按钮就亮。
 *
 * 只动 DOM 和选区，不管历史和同步：调用方（rich-commands.js 的 applyToolRich）负责 commitHistory / syncFromRich。
 */

import { textIndexIn, rangeAt } from "./block-ops.js";

const ZWSP = "\u200b";
const ZWSP_RE = /\u200b/g;

function elementOf(node) {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
}

/** node 往上（不超过 stop）第一个标签在 tags 里的祖先 */
export function closestTag(node, tags, stop) {
  const set = tags instanceof Set ? tags : new Set(tags);
  for (let el = elementOf(node); el && el !== stop; el = el.parentElement) {
    if (set.has(el.tagName)) return el;
    if (stop && !stop.contains(el)) return null;
  }
  return null;
}

function selectRange(range) {
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function caretAt(node, offset) {
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  selectRange(r);
}

/** 拆掉一层标签，里面的内容原样留下 */
function unwrap(el) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  el.remove();
}

/** 刚插进去的空格式标签：光标离开时还是空的就删掉，免得留下一个看得见的空底色块 */
function dropWhenLeftEmpty(el) {
  const check = () => {
    if (!el.isConnected) return stop();
    if (el.textContent.replace(ZWSP_RE, "")) return stop();
    const sel = window.getSelection();
    const inside = sel && sel.rangeCount && el.contains(sel.getRangeAt(0).startContainer);
    if (inside) return;
    el.remove();
    stop();
  };
  const stop = () => document.removeEventListener("selectionchange", check);
  document.addEventListener("selectionchange", check);
}

/** range 里每一段有字的文本是不是都在 match 标签里（整段已经是这个格式） */
function fullyInside(range, block, match) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let any = false;
  let node;
  while ((node = walker.nextNode())) {
    if (!range.intersectsNode(node)) continue;
    let text = node.nodeValue;
    if (node === range.startContainer) text = text.slice(range.startOffset);
    if (node === range.endContainer) text = text.slice(0, range.endOffset - (node === range.startContainer ? range.startOffset : 0));
    if (!text.replace(ZWSP_RE, "").trim()) continue;
    any = true;
    if (!closestTag(node, match, block)) return false;
  }
  return any;
}

/** 紧挨着的两个同类标签并成一个（`a``b` 在 Markdown 里会变成一串反引号） */
function mergeTwins(el, textOnly) {
  const same = (n) => n && n.nodeType === Node.ELEMENT_NODE && n.tagName === el.tagName;
  let cur = el;
  const prev = cur.previousSibling;
  if (same(prev)) {
    if (textOnly) prev.textContent = prev.textContent + cur.textContent;
    else while (cur.firstChild) prev.appendChild(cur.firstChild);
    cur.remove();
    cur = prev;
  }
  const next = cur.nextSibling;
  if (same(next)) {
    if (textOnly) cur.textContent = cur.textContent + next.textContent;
    else while (next.firstChild) cur.appendChild(next.firstChild);
    next.remove();
  }
  return cur;
}

/**
 * 在 block 里切换一种行内标签。
 * opts：
 *   block        选区起点所在的块（选区跨块时只处理这一块里的部分）
 *   tag          要包的标签（"code" / "strong"）
 *   match        算作「已经是这个格式」的标签（["CODE"] / ["STRONG", "B"]）
 *   textOnly     包的时候只留文字（行内代码里放不了别的格式）
 *   applyTagStyle 新建元素时套主题样式
 * 返回 { done, crossed, zwsp, error }：
 *   crossed  选区跨块，只处理了第一块
 *   zwsp     光标后面垫的零宽空格文本节点（交给 app.js 的 cleanZwsp 收拾）
 *   error    没做的原因（给 toast 用）
 */
export function toggleInlineTag({ block, tag, match, textOnly = false, applyTagStyle = () => {} }) {
  const sel = window.getSelection();
  if (!block || !sel || !sel.rangeCount) return { done: false };
  const range = sel.getRangeAt(0).cloneRange();
  if (!block.contains(range.startContainer)) return { done: false };
  const MATCH = new Set(match);
  const selector = match.map((t) => t.toLowerCase()).join(",");

  let crossed = false;
  if (!block.contains(range.endContainer)) {
    // 三击选中一段时终点落在下一块开头：后面那块没选到字，不算跨段
    const extra = document.createRange();
    extra.setStart(block, block.childNodes.length);
    extra.setEnd(range.endContainer, range.endOffset);
    crossed = !!extra.toString().replace(ZWSP_RE, "").trim();
    range.setEnd(block, block.childNodes.length);
  }
  // 块末尾垫的占位 <br> 不算选进来的内容
  const tailBr = block.lastChild;
  if (range.endContainer === block && range.endOffset === block.childNodes.length && tailBr && tailBr.nodeName === "BR") {
    range.setEndBefore(tailBr);
  }

  const host = closestTag(range.startContainer, MATCH, block);

  /* ---- 没有选区：在格式末尾就跳出去，在中间就拆掉，不在格式里就插一个空的 ---- */
  if (range.collapsed) {
    if (host) {
      const at = textIndexIn(host, range.startContainer, range.startOffset);
      const len = host.textContent.replace(ZWSP_RE, "").length;
      if (at >= len) {
        const z = document.createTextNode(ZWSP);
        host.after(z);
        caretAt(z, 1);
        return { done: true, zwsp: z };
      }
      const idx = textIndexIn(block, range.startContainer, range.startOffset);
      unwrap(host);
      block.normalize();
      selectRange(rangeAt(block, idx));
      return { done: true };
    }
    const el = document.createElement(tag);
    applyTagStyle(el);
    const z = document.createTextNode(ZWSP);
    el.appendChild(z);
    range.insertNode(el);
    caretAt(z, 1);
    dropWhenLeftEmpty(el);
    return { done: true, zwsp: z };
  }

  const start = textIndexIn(block, range.startContainer, range.startOffset);
  const end = textIndexIn(block, range.endContainer, range.endOffset);

  /* ---- 整段已经是这个格式：拆掉选区碰到的那几个 ---- */
  if (fullyInside(range, block, MATCH)) {
    const hits = [...block.querySelectorAll(selector)].filter((el) => range.intersectsNode(el));
    const outer = closestTag(range.endContainer, MATCH, block);
    [host, outer].forEach((el) => {
      if (el && !hits.includes(el)) hits.push(el);
    });
    // 由外往里拆：先拆外层，里层的节点还在原地
    hits.forEach((el) => {
      if (el.isConnected) unwrap(el);
    });
    block.normalize();
    selectRange(rangeAt(block, start, end));
    return { done: true, crossed };
  }

  /* ---- 包上：选区里原有的同类标签先拆掉，免得套两层 ---- */
  const probe = range.cloneContents();
  if (textOnly && probe.querySelector && probe.querySelector("img, br, table, pre, ul, ol")) {
    return { done: false, error: "行内代码里不能有图片或换行" };
  }
  const frag = range.extractContents();
  const el = document.createElement(tag);
  applyTagStyle(el);
  if (textOnly) {
    el.textContent = frag.textContent.replace(ZWSP_RE, "");
  } else {
    frag.querySelectorAll(selector).forEach((inner) => unwrap(inner));
    el.appendChild(frag);
  }
  range.insertNode(el);
  // 抽出来之后两头可能留下空壳（比如半截链接、半截加粗），顺手清掉
  [el.previousSibling, el.nextSibling].forEach((n) => {
    if (n && n.nodeType === Node.ELEMENT_NODE && !n.textContent && !n.querySelector("img, br")) n.remove();
  });
  mergeTwins(el, textOnly);
  block.normalize();
  selectRange(rangeAt(block, start, end));
  return { done: true, crossed };
}

/** 选区两头都在 tags 里才算「已经是这个格式」 */
function both(range, tags, stop) {
  return !!closestTag(range.startContainer, tags, stop) && !!closestTag(range.endContainer, tags, stop);
}

function commandState(cmd) {
  try {
    return document.queryCommandState(cmd);
  } catch (e) {
    return false;
  }
}

function underlined(node, stop) {
  for (let el = elementOf(node); el && el !== stop; el = el.parentElement) {
    if (el.tagName === "U") return true;
    if (el.tagName === "SPAN" && /text-decoration[^;]*underline/i.test(el.getAttribute("style") || "")) return true;
  }
  return false;
}

/**
 * 浮条按钮的激活态：{ bold, italic, underline, strike, code, link }。
 * 加粗、斜体用 queryCommandState（标题 / 表头本来就是粗体，那里改看有没有 <strong>）；
 * 下划线、删除线、行内代码、链接按序列化器认的标签判断，和存下来的 Markdown 一致。
 */
export function inlineStates(range, root) {
  const empty = { bold: false, italic: false, underline: false, strike: false, code: false, link: false };
  if (!range || !root || !root.contains(range.startContainer)) return empty;
  const themedBold = closestTag(range.startContainer, ["H1", "H2", "H3", "H4", "H5", "H6", "TH"], root);
  return {
    bold: themedBold ? both(range, ["STRONG", "B"], root) : commandState("bold") || both(range, ["STRONG", "B"], root),
    italic: commandState("italic") || both(range, ["EM", "I"], root),
    underline: underlined(range.startContainer, root) && underlined(range.endContainer, root),
    strike: both(range, ["S", "DEL", "STRIKE"], root) || commandState("strikeThrough"),
    code: both(range, ["CODE"], root) && !closestTag(range.startContainer, ["PRE"], root),
    link: !!closestTag(range.startContainer, ["A"], root) && !!closestTag(range.endContainer, ["A"], root)
  };
}
