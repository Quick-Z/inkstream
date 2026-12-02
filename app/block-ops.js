/**
 * 墨川 — 块操作底座（P0-1 / P0-5）
 *
 * 所有「块」交互都从这里取工具：键盘移动 / 复制 / 转换（P0-5），以后的块手柄、块菜单、拖拽、块选择
 * （P0-6 / P0-7 / P0-8 / P1-1）也用同一套「什么算一块」和同一套历史约定，别在各自模块里另写一份。
 *
 * 块单位（unit）：
 *   - #wysiwyg 的直接子元素各算一块：P、H1–H6、图片段落、HR、PRE、TABLE、BLOCKQUOTE（以后的 Callout 也是）
 *   - 列表按 LI 计，嵌套的 LI 也各算一块；子列表在父 LI 里面，跟着父项走
 *   - 引用、表格、代码块整体算一块（里面的段落、单元格不单独算）
 *
 * 叶子块（leaf）：光标真正所在的那一层块（P、H、LI、TD/TH、PRE、引用里的 P、松散列表里的 P），
 * 只用来记 / 放光标；结构操作一律按 unit 来。
 *
 * 历史约定（P0-1）：一次操作只占一步撤销 —— 改 DOM 前 commitHistory()，改完 syncFromRich() 再 commitHistory()。
 * withBlockHistory(fn) 就是这个顺序；fn 里先把光标放好，提交的快照才会记下新位置。
 *
 * 接入：app.js 在 initEditorEnhancements 里调用 initBlockOps({ root, applyTagStyle, turnInto, commitHistory,
 * syncFromRich, toast })。别的模块直接 import 这里的函数（ES 模块单例，共用同一份上下文）。
 * 块选择（P1-1）上线时调用 setBlockSelectionProvider({ get, set })，键盘块操作就会改为作用于所选的块，
 * 撤销快照也会带上所选块。
 *
 * 编辑区里的临时属性一律用 data-tmp- 前缀（或登记进 TEMP_ATTRS），复制块时会被清掉，序列化器也不认它们。
 */

const ZWSP_RE = /\u200b/g;
const LIST_TAGS = new Set(["UL", "OL"]);
/** 光标所在的那一层块：和 app.js 的 BLOCK_TAGS 一致 */
const LEAF_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE", "PRE", "TD", "TH", "DIV", "FIGURE"]);
/** 没有字的时候序列化器会整块丢掉的标签（空段落、空标题、空引用） */
const DROPPABLE_TAGS = new Set(["P", "DIV", "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE"]);

/** 复制块时要清掉的临时属性；另外所有 data-tmp-* 和 is-* class 也会清掉 */
export const TEMP_ATTRS = ["data-ph"];
const TEMP_ATTR_PREFIX = "data-tmp-";

/** ⌘⌥0–9（Windows：Ctrl+Shift+0–9）对应的块类型，照搬 Notion；7 是引用（Notion 里是 Toggle），9 是 Callout */
export const TURN_BY_DIGIT = ["text", "h1", "h2", "h3", "todo", "ul", "ol", "quote", "code", "callout"];

/** 已经能转换的类型；Callout（P1-4）上线时调用 registerTurnKind("callout") 并在 turnInto 里实现 */
const TURN_KINDS = new Set(["text", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "todo", "quote", "code"]);

export const IS_MAC = /Mac|iPhone|iPad/.test(
  (typeof navigator !== "undefined" && (navigator.platform || navigator.userAgent)) || ""
);

/**
 * 悬停唤出的浮层统一节奏（UI-64，规范 docs/UI-SPEC.md §5.4）：停留约 300ms 才出现，离开约 200ms 收起。
 * 代码块工具条、表格手柄、图片工具条共用；已经出现时在同类目标之间移动不再等。
 */
export const HOVER_SHOW_MS = 300;
export const HOVER_HIDE_MS = 200;

/** 系统开了「减少动态效果」（UI-88）：JS 里的平滑滚动、闪烁、抖动都要跟着关 */
export function prefersReducedMotion() {
  return typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** scrollTo / scrollIntoView 的 behavior：减少动态效果时直接跳（"auto"），否则平滑 */
export function scrollBehavior() {
  return prefersReducedMotion() ? "auto" : "smooth";
}

const ctx = {
  root: null,
  applyTagStyle: () => {},
  /** (target: Element, key: string) => Element | null：把块转成 key 类型，返回转换后光标该在的元素；转不了返回 null */
  turnInto: null,
  commitHistory: () => {},
  syncFromRich: () => {},
  toast: () => {},
  /** 块选择（P1-1）：{ get(): Element[], set(units: Element[]): void } */
  blockSelection: null
};

export function initBlockOps(hooks = {}) {
  Object.keys(hooks).forEach((k) => {
    if (hooks[k] !== undefined) ctx[k] = hooks[k];
  });
}

export function setBlockSelectionProvider(provider) {
  ctx.blockSelection = provider || null;
}

export function registerTurnKind(key) {
  if (key) TURN_KINDS.add(String(key));
}

export function canTurnInto(key) {
  return TURN_KINDS.has(key) && typeof ctx.turnInto === "function";
}

export function editorRoot() {
  return ctx.root;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const isEl = (n) => !!n && n.nodeType === Node.ELEMENT_NODE;
export const isListEl = (el) => isEl(el) && LIST_TAGS.has(el.tagName);

function elementOf(node) {
  if (!node) return null;
  return isEl(node) ? node : node.parentElement;
}

function inRoot(node) {
  const root = ctx.root;
  return !!root && !!node && node !== root && root.contains(node);
}

/** 选区端点落在元素上时（比如光标在两个块之间），换成它指着的那个子节点 */
export function nodeAtPoint(container, offset) {
  if (!isEl(container) || !container.childNodes.length) return container;
  const kids = container.childNodes;
  return kids[Math.min(Math.max(0, offset), kids.length - 1)] || container;
}

function selectRange(range) {
  const sel = window.getSelection();
  if (!sel || !range) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

/** parent 的哪个直接子元素包着 node；没有返回 null */
function childContaining(parent, node) {
  let el = elementOf(node);
  while (el && el.parentElement !== parent) el = el.parentElement;
  return el || null;
}

/** 序列化器会整块丢掉的空块（空段落、空标题、只剩空行的引用） */
export function isDroppedBlock(el) {
  if (!isEl(el) || !DROPPABLE_TAGS.has(el.tagName)) return false;
  if (el.textContent.replace(/[\s\u200b\u00a0]/g, "")) return false;
  return !el.querySelector("img, hr, table, pre, ul, ol, li");
}

/** 只有图片没有字的段落 */
export function isImageBlock(el) {
  return isEl(el) && !!el.querySelector("img") && !el.textContent.replace(/[\s\u200b\u00a0]/g, "");
}

/* ------------------------------------------------------------------ */
/* 块单位                                                              */
/* ------------------------------------------------------------------ */

/** 节点在编辑区顶层的祖先 */
export function topBlockOf(node) {
  const root = ctx.root;
  if (!inRoot(node)) return null;
  let el = elementOf(node);
  while (el && el.parentElement !== root) el = el.parentElement;
  return el || null;
}

/** 节点所在的块单位：顶层块，或者（列表里）最内层包着它的 LI；不在编辑区返回 null */
export function unitOf(node) {
  const top = topBlockOf(node);
  if (!top || !isListEl(top)) return top;
  let list = top;
  let unit = null;
  while (list) {
    const li = childContaining(list, node);
    if (!li || li.tagName !== "LI") break;
    unit = li;
    const sub = childContaining(li, node);
    list = sub && isListEl(sub) ? sub : null;
  }
  return unit || top;
}

/** 光标所在的那一层块（叶子块）：P、H、LI、TD/TH、PRE、引用 / 列表项里的 P；找不到时退回顶层块 */
export function leafOf(node) {
  if (!inRoot(node)) return null;
  let el = elementOf(node);
  while (el && el !== ctx.root) {
    if (LEAF_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return topBlockOf(node);
}

/** 当前选区起点所在的块单位 */
export function caretUnit() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  return unitOf(nodeAtPoint(r.startContainer, r.startOffset));
}

/** 当前选区起点所在的叶子块 */
export function caretLeaf() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  return leafOf(nodeAtPoint(r.startContainer, r.startOffset));
}

/** 文档顺序的全部块单位：列表展开到每个 LI（含嵌套），其余是顶层块。块手柄、块选择按这个顺序走 */
export function blocksOf(root = ctx.root) {
  const out = [];
  if (!root) return out;
  const walkList = (list) => {
    for (const li of list.children) {
      if (li.tagName !== "LI") continue;
      out.push(li);
      for (const sub of li.children) if (isListEl(sub)) walkList(sub);
    }
  };
  for (const el of root.children) {
    if (isListEl(el)) walkList(el);
    else out.push(el);
  }
  return out;
}

/** 视觉上的上一块 / 下一块（按 blocksOf 的顺序） */
export function siblingUnit(unit, dir) {
  const all = blocksOf();
  const i = all.indexOf(unit);
  if (i < 0) return null;
  return all[i + (dir < 0 ? -1 : 1)] || null;
}

/** 列表嵌套深度：顶层块和顶层列表项是 0 */
export function unitDepth(unit) {
  let depth = 0;
  for (let el = unit && unit.parentElement; el && el !== ctx.root; el = el.parentElement) {
    if (el.tagName === "LI") depth += 1;
  }
  return depth;
}

/** 块的类型，和转换用的 key 同一套：text / h1–h6 / ul / ol / todo / quote / code / table / hr / image / other */
export function blockKind(el) {
  if (!isEl(el)) return "other";
  const tag = el.tagName;
  if (tag === "LI") {
    if (el.hasAttribute("data-checked")) return "todo";
    return el.parentElement && el.parentElement.tagName === "OL" ? "ol" : "ul";
  }
  if (/^H[1-6]$/.test(tag)) return tag.toLowerCase();
  if (tag === "BLOCKQUOTE") return el.hasAttribute("data-callout") ? "callout" : "quote";
  if (tag === "PRE") return "code";
  if (tag === "TABLE") return "table";
  if (tag === "HR") return "hr";
  if (tag === "UL" || tag === "OL") return tag.toLowerCase();
  if (tag === "P" || tag === "DIV" || tag === "FIGURE") return isImageBlock(el) ? "image" : "text";
  return "other";
}

/** 去掉嵌套、按文档顺序排好（选中了父项和它的子项时只留父项） */
export function orderUnits(units) {
  const list = [...new Set((units || []).filter((u) => u && u.isConnected))];
  list.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  return list.filter((u) => !list.some((o) => o !== u && o.contains(u)));
}

/* ------------------------------------------------------------------ */
/* 块里的文字位置（零宽空格不计）                                       */
/* ------------------------------------------------------------------ */

/** (container, offset) 在 el 文字里是第几个字；不在 el 里返回 -1 */
export function textIndexIn(el, container, offset) {
  if (!el || !container || !el.contains(container)) return -1;
  const r = document.createRange();
  r.selectNodeContents(el);
  try {
    r.setEnd(container, offset);
  } catch (e) {
    return -1;
  }
  return r.toString().replace(ZWSP_RE, "").length;
}

function offsetSkippingZwsp(value, n) {
  let count = 0;
  for (let i = 0; i < value.length; i++) {
    if (count === n && value[i] !== "\u200b") return i;
    if (value[i] !== "\u200b") count += 1;
  }
  return value.length;
}

/** el 里第 index 个字的位置；preferNext 时边界算到下一个文本节点开头 */
export function pointAtIndex(el, index, preferNext = false) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let rest = Math.max(0, index);
  let last = null;
  let node;
  while ((node = walker.nextNode())) {
    const v = node.nodeValue;
    const len = v.replace(ZWSP_RE, "").length;
    if (len > 0 && (rest < len || (rest === len && !preferNext))) {
      return { node, offset: offsetSkippingZwsp(v, rest) };
    }
    rest -= len;
    if (len > 0 || !last) last = node;
  }
  if (last) return { node: last, offset: last.nodeValue.length };
  return { node: el, offset: 0 };
}

/** el 里 [start, end) 这段文字的 Range */
export function rangeAt(el, start, end = start) {
  const a = pointAtIndex(el, start, end !== start);
  const r = document.createRange();
  r.setStart(a.node, a.offset);
  r.collapse(true);
  if (end !== start) {
    const b = pointAtIndex(el, end, false);
    const wide = r.cloneRange();
    try {
      wide.setEnd(b.node, b.offset);
    } catch (e) {
      return r;
    }
    if (!wide.collapsed) return wide;
  }
  return r;
}

/** 选区在 el 里的文字位置 { start, end }；选区不在 el 里返回 null */
export function caretIn(el) {
  const sel = window.getSelection();
  if (!el || !sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer)) return null;
  const start = textIndexIn(el, r.startContainer, r.startOffset);
  const end = r.collapsed || !el.contains(r.endContainer) ? start : textIndexIn(el, r.endContainer, r.endOffset);
  return { start: Math.max(0, start), end: Math.max(start, end) };
}

/** 把光标 / 选区放回 el 里的文字位置；pos 为空时放到末尾 */
export function placeCaretIn(el, pos) {
  if (!el || !el.isConnected) return false;
  const len = el.textContent.replace(ZWSP_RE, "").length;
  const s = Math.min(Math.max(0, pos ? pos.start : len), len);
  const e = Math.min(Math.max(s, pos ? pos.end : s), len);
  selectRange(rangeAt(el, s, e));
  return true;
}

/** 光标不在编辑区可视范围内时，把它滚进来（只滚最少的距离，相当于 scrollIntoView nearest） */
export function revealCaret(margin = 24) {
  const root = ctx.root;
  const sel = window.getSelection();
  if (!root || !sel || !sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer)) return;
  let rect = null;
  const rects = r.getClientRects();
  if (rects.length) rect = rects[0];
  if (!rect || (!rect.width && !rect.height)) {
    const el = leafOf(nodeAtPoint(r.startContainer, r.startOffset)) || elementOf(r.startContainer);
    rect = el && el !== root ? el.getBoundingClientRect() : null;
  }
  if (!rect) return;
  const box = root.getBoundingClientRect();
  const room = Math.min(margin, box.height / 4);
  if (rect.top < box.top + room) root.scrollTop -= box.top + room - rect.top;
  else if (rect.bottom > box.bottom - room) root.scrollTop += rect.bottom - (box.bottom - room);
}

/** 到头了、动不了：块轻轻抖一下（不改 DOM 属性，不会混进序列化结果） */
export function shakeBlock(el) {
  if (!el || typeof el.animate !== "function") return;
  if (prefersReducedMotion()) return;
  try {
    el.animate(
      [
        { transform: "translateX(0)" },
        { transform: "translateX(-4px)" },
        { transform: "translateX(4px)" },
        { transform: "translateX(-2px)" },
        { transform: "translateX(0)" }
      ],
      { duration: 240, easing: "ease-out" }
    );
  } catch (e) {
    /* 老浏览器没有 Web Animations：不抖也行 */
  }
}

/* ------------------------------------------------------------------ */
/* 光标路径：撤销 / 重做之后把光标和视口放回去（P0-1）                  */
/* ------------------------------------------------------------------ */
/*
 * 撤销是整篇重绘，元素都换了，只能按「路径」找回去：
 *   顶层序号（不数序列化时会丢掉的空块）→ 往下每层按「同标签的第几个」→ 叶子块里的第几个字。
 * 重绘会合并相邻的同类列表、删掉空段、紧凑 / 松散列表互换，所以只能近似：路径越界就落到最近的块上。
 */

function pathOf(el) {
  const root = ctx.root;
  if (!root || !el) return null;
  const chain = [];
  for (let cur = el; cur && cur !== root; cur = cur.parentElement) chain.unshift(cur);
  if (!chain.length || chain[0].parentElement !== root) return null;
  const top = chain[0];
  let i = 0;
  for (let s = top.previousElementSibling; s; s = s.previousElementSibling) if (!isDroppedBlock(s)) i += 1;
  const path = [{ i, tag: top.tagName, blank: isDroppedBlock(top) }];
  for (const node of chain.slice(1)) {
    let n = 0;
    for (let s = node.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === node.tagName) n += 1;
    path.push({ i: n, tag: node.tagName });
  }
  return path;
}

function resolvePath(path) {
  const root = ctx.root;
  if (!root || !path || !path.length) return null;
  const tops = [...root.children].filter((el) => !isDroppedBlock(el));
  if (!tops.length) return root.firstElementChild ? { el: root.firstElementChild, at: "start" } : null;
  const head = path[0];
  if (head.blank) {
    // 空段落存不进 Markdown，重绘后就没了：落到它前一块的末尾（文首的空段落落到第一块开头）
    return head.i > 0 ? { el: tops[Math.min(head.i, tops.length) - 1], at: "end" } : { el: tops[0], at: "start" };
  }
  if (head.i >= tops.length) return { el: tops[tops.length - 1], at: "end" };
  let el = tops[head.i];
  for (const step of path.slice(1)) {
    const kids = [...el.children].filter((c) => c.tagName === step.tag);
    if (!kids.length) break;
    el = kids[Math.min(step.i, kids.length - 1)];
  }
  return { el, at: null };
}

function pointPath(container, offset) {
  const leaf = leafOf(nodeAtPoint(container, offset));
  if (!leaf) return null;
  const path = pathOf(leaf);
  if (!path) return null;
  const idx = leaf.contains(container) ? textIndexIn(leaf, container, offset) : 0;
  return { path, offset: Math.max(0, idx) };
}

function resolvePoint(pt) {
  const hit = pt && resolvePath(pt.path);
  if (!hit || !hit.el) return null;
  const len = hit.el.textContent.replace(ZWSP_RE, "").length;
  const idx = hit.at === "end" ? len : hit.at === "start" ? 0 : Math.min(pt.offset, len);
  return pointAtIndex(hit.el, idx);
}

/**
 * 记下当前光标 / 选区、滚动位置和所选的块：
 * { scrollTop, start: { path, offset } | null, end: { path, offset } | null, blocks: path[] | null }
 * 选区不在编辑区里（标题框有焦点）时 start 为 null，只记滚动位置。
 */
export function captureCaret() {
  const root = ctx.root;
  if (!root) return null;
  const snap = { scrollTop: root.scrollTop, start: null, end: null, blocks: null };
  const sel = window.getSelection();
  if (sel && sel.rangeCount) {
    const r = sel.getRangeAt(0);
    if (root.contains(r.startContainer)) {
      snap.start = pointPath(r.startContainer, r.startOffset);
      if (!r.collapsed && root.contains(r.endContainer)) snap.end = pointPath(r.endContainer, r.endOffset);
    }
  }
  if (ctx.blockSelection && typeof ctx.blockSelection.get === "function") {
    const units = ctx.blockSelection.get() || [];
    if (units.length) snap.blocks = units.map(pathOf).filter(Boolean);
  }
  return snap;
}

/** 没有可用的光标记录：光标放到视口最上面那一块的开头，视口不动 */
function placeNearViewport() {
  const root = ctx.root;
  const kids = [...root.children];
  if (!kids.length) return false;
  const top = root.scrollTop;
  const target = kids.find((b) => b.offsetTop + b.offsetHeight > top) || kids[kids.length - 1];
  selectRange(rangeAt(target, 0));
  return true;
}

/**
 * 按 captureCaret() 的记录放回光标、滚动位置和所选的块；snap 为空时光标落在视口顶部那一块，视口不动。
 * 放好之后光标还不在可视区里，就最少滚动把它带进来。返回是否按记录放回了光标。
 */
export function restoreCaret(snap, { focus = true } = {}) {
  const root = ctx.root;
  if (!root) return false;
  if (focus && document.activeElement !== root) root.focus({ preventScroll: true });
  if (snap && typeof snap.scrollTop === "number") root.scrollTop = snap.scrollTop;
  let placed = false;
  const a = snap && snap.start ? resolvePoint(snap.start) : null;
  if (a) {
    let r = document.createRange();
    r.setStart(a.node, a.offset);
    r.collapse(true);
    const b = snap.end ? resolvePoint(snap.end) : null;
    if (b) {
      const wide = r.cloneRange();
      try {
        wide.setEnd(b.node, b.offset);
        if (!wide.collapsed) r = wide;
      } catch (e) {
        /* 终点在起点前面：只放光标 */
      }
    }
    selectRange(r);
    placed = true;
  } else {
    placeNearViewport();
  }
  if (snap && snap.blocks && ctx.blockSelection && typeof ctx.blockSelection.set === "function") {
    const units = snap.blocks
      .map((p) => {
        const hit = resolvePath(p);
        return hit && hit.el ? unitOf(hit.el) || hit.el : null;
      })
      .filter(Boolean);
    ctx.blockSelection.set(orderUnits(units));
  }
  revealCaret();
  return placed;
}

/* ------------------------------------------------------------------ */
/* 列表：拆开、合并、收拾                                               */
/* ------------------------------------------------------------------ */

function liIndex(li) {
  let n = 0;
  for (let s = li.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === "LI") n += 1;
  return n;
}

function listStart(list) {
  return list && list.tagName === "OL" ? parseInt(list.getAttribute("start"), 10) || 1 : 1;
}

function setListStart(list, n) {
  if (!list || list.tagName !== "OL") return;
  if (n > 1) list.setAttribute("start", String(n));
  else list.removeAttribute("start");
}

function liChildren(list) {
  return [...list.children].filter((c) => c.tagName === "LI");
}

/** 空列表（没有子元素也没有字）删掉 */
function dropIfEmpty(list) {
  if (list && list.isConnected && isListEl(list) && !list.children.length && !list.textContent.trim()) {
    list.remove();
    return true;
  }
  return false;
}

/** li 后面的兄弟挪进一个同类的新列表、接在原列表后面；有序列表的后半截接着原来的序号。没有可挪的返回 null */
function splitListAfter(list, li) {
  const rest = [];
  for (let n = li.nextSibling; n; n = n.nextSibling) rest.push(n);
  if (!rest.some((n) => isEl(n) || (n.nodeValue || "").trim())) return null;
  const tail = list.cloneNode(false);
  if (list.tagName === "OL") setListStart(tail, listStart(list) + liIndex(li) + 1);
  rest.forEach((n) => tail.appendChild(n));
  list.after(tail);
  return tail;
}

/**
 * 相邻的同类列表并成一个（makeList、块移动共用）：list 前后紧挨着同标签的列表就并进来，有序列表保留前一个的起始序号。
 * 返回合并之后的那个列表。
 */
export function mergeAdjacentLists(list) {
  if (!isListEl(list) || !list.isConnected) return list;
  let head = list;
  const prev = list.previousElementSibling;
  if (prev && prev.tagName === list.tagName) {
    while (list.firstChild) prev.appendChild(list.firstChild);
    list.remove();
    head = prev;
  }
  const next = head.nextElementSibling;
  if (next && next.tagName === head.tagName) {
    while (next.firstChild) head.appendChild(next.firstChild);
    next.remove();
  }
  return head;
}

/**
 * 移动 / 拖拽 / 删除之后收拾：touched 里变空的列表删掉；编辑区顶层相邻的同类列表并起来
 * （Markdown 里它们本来就是同一个列表，不并的话保存重开后块数会变）。
 */
export function normalizeAfterMove(touched = [], root = ctx.root) {
  touched.forEach((el) => {
    if (isListEl(el)) dropIfEmpty(el);
  });
  if (!root) return;
  let el = root.firstElementChild;
  while (el) {
    const next = el.nextElementSibling;
    if (isListEl(el)) {
      if (dropIfEmpty(el)) {
        el = next;
        continue;
      }
      if (next && next.tagName === el.tagName) {
        while (next.firstChild) el.appendChild(next.firstChild);
        next.remove();
        continue;
      }
    }
    el = next;
  }
}

/* ------------------------------------------------------------------ */
/* 移动 / 复制                                                          */
/* ------------------------------------------------------------------ */

function siblingEl(el, dir) {
  return dir < 0 ? el.previousElementSibling : el.nextElementSibling;
}

/**
 * node（顶层块或单项列表）跳过顶层的 neighbour：
 * neighbour 是列表时只跳过它靠这边的那一项（列表按项计），列表在这里断开。
 */
function placeAcross(node, neighbour, dir) {
  if (isListEl(neighbour)) {
    const items = liChildren(neighbour);
    if (items.length) {
      if (dir < 0) {
        // [… y, z] node → [… y] node [z]
        const tail = items.length > 1 ? splitListAfter(neighbour, items[items.length - 2]) : null;
        if (tail) tail.before(node);
        else neighbour.before(node);
      } else {
        // node [a, b …] → [a] node [b …]
        splitListAfter(neighbour, items[0]);
        neighbour.after(node);
      }
      return;
    }
  }
  if (dir < 0) neighbour.before(node);
  else neighbour.after(node);
}

/**
 * 把一个块单位往上（dir = -1）或往下（dir = 1）挪一格，DOM 里就地改（元素还是原来那个）。返回是否挪动了。
 *   - 列表项在列表内和兄弟项交换，子列表跟着走
 *   - 子列表的首项 / 末项：移出一层，放到父项的前面 / 后面
 *   - 顶层列表的首项 / 末项：移出列表，变成相邻块外侧的单项列表，再和相邻的同类列表合并
 *   - 顶层块：和相邻块交换；相邻的是列表时只跳过靠这边的那一项
 *   - 已经在文首 / 文尾：不动，返回 false（调用方抖一下）
 */
export function moveBlock(unit, dir) {
  const root = ctx.root;
  if (!unit || !inRoot(unit) || !dir) return false;
  const step = dir < 0 ? -1 : 1;

  if (unit.tagName === "LI") {
    const list = unit.parentElement;
    const sib = siblingEl(unit, step);
    if (sib) {
      if (step < 0) sib.before(unit);
      else sib.after(unit);
      return true;
    }
    const host = list.parentElement;
    if (host && host.tagName === "LI") {
      if (step < 0) host.before(unit);
      else host.after(unit);
      dropIfEmpty(list);
      return true;
    }
    if (host !== root) return false;
    const neighbour = siblingEl(list, step);
    if (!neighbour) return false;
    const carrier = list.cloneNode(false);
    if (list.tagName === "OL") {
      setListStart(carrier, listStart(list) + liIndex(unit));
      // 首项往上移出去：剩下的项保持原来的序号
      if (step < 0) setListStart(list, listStart(list) + 1);
    }
    carrier.appendChild(unit);
    placeAcross(carrier, neighbour, step);
    normalizeAfterMove([list]);
    return true;
  }

  if (unit.parentElement !== root) return false;
  const neighbour = siblingEl(unit, step);
  if (!neighbour) return false;
  placeAcross(unit, neighbour, step);
  normalizeAfterMove();
  return true;
}

/** 一组块一起挪（块选择）：往上从第一块开始挪，往下从最后一块开始挪；第一块就挪不动时整组不动 */
export function moveBlocks(units, dir) {
  const list = orderUnits(units);
  if (!list.length) return false;
  const seq = dir < 0 ? list : [...list].reverse();
  let moved = false;
  for (const u of seq) {
    if (!moveBlock(u, dir)) break;
    moved = true;
  }
  return moved;
}

/** 清掉临时属性（data-ph、data-tmp-*、is-* class、id） */
export function stripTemp(el) {
  if (!isEl(el)) return el;
  [el, ...el.querySelectorAll("*")].forEach((n) => {
    TEMP_ATTRS.forEach((a) => n.removeAttribute(a));
    [...n.attributes].forEach((a) => {
      if (a.name.startsWith(TEMP_ATTR_PREFIX) || a.name === "id") n.removeAttribute(a.name);
    });
    if (n.classList && n.classList.length) {
      [...n.classList].forEach((c) => {
        if (c.startsWith("is-")) n.classList.remove(c);
      });
      if (!n.classList.length) n.removeAttribute("class");
    }
  });
  return el;
}

/** 在块的正下方放一份副本（去掉临时属性；图片段落的副本和原图共用同一个 data-img-id，不复制图片数据）。返回副本 */
export function duplicateBlock(unit) {
  if (!unit || !inRoot(unit)) return null;
  const copy = stripTemp(unit.cloneNode(true));
  unit.after(copy);
  return copy;
}

/** 一组块各复制一份：同一个父节点下的放在最后一块后面（顺序不变），否则各自放在自己下面。返回副本数组 */
export function duplicateBlocks(units) {
  const list = orderUnits(units);
  if (!list.length) return [];
  const sameParent = list.every((u) => u.parentElement === list[0].parentElement);
  if (!sameParent) return list.map(duplicateBlock).filter(Boolean);
  let ref = list[list.length - 1];
  return list.map((u) => {
    const copy = stripTemp(u.cloneNode(true));
    ref.after(copy);
    ref = copy;
    return copy;
  });
}

/** 原块里的 node 在副本里对应的节点（按子节点序号一路找下去） */
function mirrorNode(from, to, node) {
  const idx = [];
  for (let cur = node; cur && cur !== from; cur = cur.parentNode) {
    const parent = cur.parentNode;
    if (!parent) return null;
    idx.unshift(Array.prototype.indexOf.call(parent.childNodes, cur));
  }
  let out = to;
  for (const i of idx) {
    out = out && out.childNodes[i];
  }
  return out || null;
}

/* ------------------------------------------------------------------ */
/* 命令：键盘、块菜单、块手柄都走这里                                    */
/* ------------------------------------------------------------------ */

/** 一次操作 = 一步撤销。mutate 返回 false 表示没改，不同步也不提交 */
export function withBlockHistory(mutate) {
  ctx.commitHistory();
  const out = mutate();
  if (out === false) return false;
  ctx.syncFromRich();
  ctx.commitHistory();
  return out;
}

/** 键盘 / 菜单要作用的块：块选择里有就用所选的块，否则用光标所在的块 */
export function targetUnits() {
  const picked =
    ctx.blockSelection && typeof ctx.blockSelection.get === "function" ? ctx.blockSelection.get() || [] : [];
  if (picked.length) return { units: orderUnits(picked), selected: true };
  const u = caretUnit();
  return { units: u ? [u] : [], selected: false };
}

/**
 * 按键 → 块命令；不是块操作返回 null。带 ⌥ 的组合按 e.code 判断（⌥ 会改写 e.key），输入法拼字时一律不响应。
 *   ⌘⇧↑ / ⌘⇧↓        → { type: "move", dir: -1 | 1 }
 *   ⌘D               → { type: "duplicate" }
 *   ⌘⌥0–9（Win：Ctrl+Shift+0–9）→ { type: "turn", key }
 * Mac 上只认 ⌘（Ctrl+D 在 Mac 上是向后删除，不能抢）。
 */
export function blockKeyAction(e) {
  if (!e || e.isComposing || e.keyCode === 229) return null;
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod) return null;
  if (e.shiftKey && !e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    return { type: "move", dir: e.key === "ArrowUp" ? -1 : 1 };
  }
  if (!e.shiftKey && !e.altKey && (e.code === "KeyD" || String(e.key).toLowerCase() === "d")) {
    return { type: "duplicate" };
  }
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(e.code || "");
  if (m && (IS_MAC ? e.altKey && !e.shiftKey : e.shiftKey && !e.altKey)) {
    return { type: "turn", key: TURN_BY_DIGIT[Number(m[1])] };
  }
  return null;
}

/**
 * 执行一条块命令（一步撤销），光标留在块里原来那个字后面，必要时把它滚进视口。
 * action：{ type: "move", dir } | { type: "duplicate" } | { type: "turn", key }
 * opts.units：指定要操作的块（块菜单、块手柄用）；不给就按 targetUnits() 取。opts.selected：这些块是块选择态。
 * 返回是否改动了文稿。
 */
export function runBlockCommand(action, opts = {}) {
  const root = ctx.root;
  if (!root || !action) return false;
  const picked = opts.units ? { units: orderUnits(opts.units), selected: !!opts.selected } : targetUnits();
  const { units, selected } = picked;
  if (!units.length) return false;

  // 光标所在的叶子块和文字位置：操作完放回同一个字后面
  const leaf = selected ? null : caretLeaf();
  const pos = leaf ? caretIn(leaf) : null;
  const keepSelection = (list) => {
    if (selected && ctx.blockSelection && typeof ctx.blockSelection.set === "function") ctx.blockSelection.set(list);
  };

  if (action.type === "move") {
    const done = withBlockHistory(() => {
      if (!moveBlocks(units, action.dir)) return false;
      if (leaf && leaf.isConnected) placeCaretIn(leaf, pos);
      keepSelection(units);
      return true;
    });
    if (done === false) {
      shakeBlock(units[action.dir < 0 ? 0 : units.length - 1]);
      return false;
    }
    if (selected) units[0].scrollIntoView({ block: "nearest" });
    else revealCaret();
    return true;
  }

  if (action.type === "duplicate") {
    let copies = [];
    withBlockHistory(() => {
      copies = duplicateBlocks(units);
      if (!copies.length) return false;
      if (leaf && pos) {
        const owner = units.find((u) => u.contains(leaf));
        const copy = owner ? copies[units.indexOf(owner)] : null;
        const twin = copy ? mirrorNode(owner, copy, leaf) : null;
        if (twin) placeCaretIn(twin, pos);
      }
      keepSelection(copies);
      return true;
    });
    if (!copies.length) return false;
    if (selected) copies[copies.length - 1].scrollIntoView({ block: "nearest" });
    else revealCaret();
    return true;
  }

  if (action.type === "turn") {
    if (!canTurnInto(action.key)) {
      shakeBlock(units[0]);
      return false;
    }
    let outs = [];
    const done = withBlockHistory(() => {
      const targets = selected ? units : [leaf || units[0]];
      outs = targets.map((t) => (t && t.isConnected ? ctx.turnInto(t, action.key) : null)).filter(Boolean);
      if (!outs.length) return false;
      if (!selected) placeCaretIn(outs[0], pos);
      keepSelection(orderUnits(outs.map((o) => unitOf(o) || o)));
      return true;
    });
    if (done === false) {
      shakeBlock(units[0]);
      return false;
    }
    if (!selected) revealCaret();
    return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 块手柄 / 块菜单 / 拖拽（P0-6 / P0-7 / P0-8）共用                      */
/* ------------------------------------------------------------------ */

/** 块选择（P1-1）里选中的块，按文档顺序；没有块选择时是空数组 */
export function selectedUnits() {
  const bs = ctx.blockSelection;
  const list = bs && typeof bs.get === "function" ? bs.get() || [] : [];
  return orderUnits(list);
}

/** 移动 / 放下之后闪一下浅蓝底（600ms，不改 DOM 属性） */
export function flashBlock(el) {
  if (!el || typeof el.animate !== "function" || !el.isConnected) return;
  if (prefersReducedMotion()) return;
  try {
    el.animate([{ backgroundColor: "rgba(35, 131, 226, 0.16)" }, { backgroundColor: "rgba(35, 131, 226, 0)" }], {
      duration: 600,
      easing: "ease-out"
    });
  } catch (e) {
    /* 没有 Web Animations 就不闪 */
  }
}

/**
 * 把光标放进块里：where = "end"（默认）放到这一块「自己那一行」的末尾（列表项不算子列表），"start" 放到开头。
 * 分隔线、只有图片的段落放不了光标，返回 false。
 */
export function placeCaretInUnit(unit, where = "end") {
  if (!unit || !unit.isConnected) return false;
  if (unit.tagName === "HR" || isImageBlock(unit)) return false;
  let el = unit;
  if (unit.tagName === "TABLE") {
    const cells = unit.querySelectorAll("td, th");
    el = (where === "start" ? cells[0] : cells[cells.length - 1]) || unit;
  } else if (unit.tagName === "BLOCKQUOTE") {
    el = (where === "start" ? unit.firstElementChild : unit.lastElementChild) || unit;
  } else if (unit.tagName === "LI") {
    const p = [...unit.children].find((c) => !isListEl(c) && LEAF_TAGS.has(c.tagName));
    if (p) el = p;
  }
  if (where === "start") return placeCaretIn(el, { start: 0, end: 0 });
  if (el.tagName === "LI") {
    const sub = [...el.children].find(isListEl);
    if (sub) {
      const n = Math.max(0, textIndexIn(el, el, Array.prototype.indexOf.call(el.childNodes, sub)));
      return placeCaretIn(el, { start: n, end: n });
    }
  }
  return placeCaretIn(el);
}

/**
 * 把一组块（拖拽、块菜单）放到 ref 的前面 / 后面；copy 时放副本、原块不动。DOM 里就地改，不管历史（外面包 withBlockHistory）。
 *   - ref 是列表项：被放的必须都是列表项，直接成为 ref 所在列表的兄弟项（无序项拖进有序列表就变成有序项）
 *   - ref 是顶层块：列表项包成同类型的单项列表放过去，再和相邻的同类列表合并；顶层块直接放
 *   - 不能放进自己里面；放回原位算没动
 * 返回放下去的块（列表项或顶层块）；没动返回空数组。
 */
export function placeUnits(units, ref, where, { copy = false } = {}) {
  const root = ctx.root;
  const list = orderUnits(units).filter((u) => inRoot(u));
  if (!root || !list.length || !ref || !inRoot(ref)) return [];
  const refIsItem = ref.tagName === "LI";
  if (refIsItem && list.some((u) => u.tagName !== "LI")) return [];
  if (!refIsItem && ref.parentElement !== root) return [];
  if (!copy) {
    if (list.some((u) => u === ref || u.contains(ref))) return [];
    if (list.length === 1) {
      const u = list[0];
      const same = u.parentElement === ref.parentElement;
      if (same && (where === "before" ? u.nextElementSibling === ref : u.previousElementSibling === ref)) return [];
    }
  }
  const touched = [];
  const out = [];
  let anchor = ref;
  let pos = where === "before" ? "before" : "after";
  for (const u of list) {
    const srcList = u.tagName === "LI" ? u.parentElement : null;
    const node = copy ? stripTemp(u.cloneNode(true)) : u;
    if (!copy && srcList) touched.push(srcList);
    let host = node;
    if (node.tagName === "LI" && !refIsItem) {
      host = stripTemp(srcList.cloneNode(false));
      host.removeAttribute("start");
      host.appendChild(node);
    }
    if (pos === "before") anchor.before(host);
    else anchor.after(host);
    anchor = host;
    pos = "after";
    out.push(node);
  }
  normalizeAfterMove(touched);
  return out.filter((n) => n.isConnected);
}

/**
 * 删掉一组块（块菜单「删除」）。删完编辑区空了就补一个空段落。
 * 返回 { target, where }：光标该去的块和位置（前一块的末尾，没有前一块就是后一块的开头）；没删返回 null。
 */
export function deleteBlocks(units) {
  const root = ctx.root;
  const list = orderUnits(units).filter((u) => inRoot(u));
  if (!root || !list.length) return null;
  const all = blocksOf();
  const gone = (el) => list.some((u) => u === el || u.contains(el));
  let prev = null;
  for (let i = all.indexOf(list[0]) - 1; i >= 0; i--) {
    if (!gone(all[i])) {
      prev = all[i];
      break;
    }
  }
  let next = null;
  for (let i = all.indexOf(list[list.length - 1]) + 1; i > 0 && i < all.length; i++) {
    if (!gone(all[i])) {
      next = all[i];
      break;
    }
  }
  const touched = list.map((u) => (u.tagName === "LI" ? u.parentElement : null)).filter(Boolean);
  list.forEach((u) => u.remove());
  normalizeAfterMove(touched);
  if (!root.firstElementChild) {
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    ctx.applyTagStyle(p);
    root.appendChild(p);
    return { target: p, where: "start" };
  }
  if (prev && prev.isConnected) return { target: prev, where: "end" };
  if (next && next.isConnected) return { target: next, where: "start" };
  return { target: root.firstElementChild, where: "start" };
}

/**
 * 代码块转正文（块菜单「转换成 → 文本」）：每行变成一段，空行不留。返回新段落（至少一个）。
 */
export function codeToParagraphs(pre) {
  if (!pre || pre.tagName !== "PRE" || !inRoot(pre)) return [];
  const text = (pre.querySelector("code") || pre).textContent.replace(ZWSP_RE, "").replace(/\n+$/, "");
  const kept = text.split("\n").filter((line) => line.trim());
  const lines = kept.length ? kept : [""];
  const paras = lines.map((line) => {
    const p = document.createElement("p");
    if (line) p.textContent = line;
    else p.innerHTML = "<br>";
    ctx.applyTagStyle(p);
    return p;
  });
  pre.replaceWith(...paras);
  return paras;
}

/**
 * 一组块的副本，装进一个 div，拿去序列化（复制为 Markdown、字数）：列表项包回同类列表，有序列表接着原来的序号。
 */
export function cloneUnitsForExport(units) {
  const box = document.createElement("div");
  let lastSrc = null;
  let lastList = null;
  for (const u of orderUnits(units)) {
    const copy = stripTemp(u.cloneNode(true));
    if (u.tagName === "LI" && u.parentElement && isListEl(u.parentElement)) {
      const src = u.parentElement;
      if (!lastList || lastSrc !== src) {
        lastList = stripTemp(src.cloneNode(false));
        if (src.tagName === "OL") setListStart(lastList, listStart(src) + liIndex(u));
        box.appendChild(lastList);
        lastSrc = src;
      }
      lastList.appendChild(copy);
    } else {
      box.appendChild(copy);
      lastList = null;
      lastSrc = null;
    }
  }
  return box;
}

/**
 * P2-6：把一组列表项放进 parentLi 里、成为它的子项（拖拽时横向越过上一项内容起点 24px）。
 * 和 Tab 缩进同一套规则：parentLi 最后一个子列表和被拖的项同类型就接在它后面，否则新起一个同类型的子列表。
 * copy 时放副本、原项不动。DOM 里就地改，不管历史（外面包 withBlockHistory）。返回放下去的项；没动返回空数组。
 */
export function nestUnits(units, parentLi, { copy = false } = {}) {
  const root = ctx.root;
  const all = orderUnits(units);
  const list = all.filter((u) => inRoot(u) && u.tagName === "LI");
  if (!root || !list.length || list.length !== all.length) return [];
  if (!parentLi || parentLi.tagName !== "LI" || !inRoot(parentLi)) return [];
  if (list.some((u) => u === parentLi || u.contains(parentLi))) return [];
  const srcTag = list[0].parentElement && isListEl(list[0].parentElement) ? list[0].parentElement.tagName : "UL";
  let sub = parentLi.lastElementChild;
  if (!sub || sub.tagName !== srcTag) {
    sub = document.createElement(srcTag);
    ctx.applyTagStyle(sub);
    parentLi.appendChild(sub);
  }
  const touched = [];
  const out = [];
  for (const u of list) {
    const src = u.parentElement;
    const node = copy ? stripTemp(u.cloneNode(true)) : u;
    if (!copy && src && src !== sub) touched.push(src);
    sub.appendChild(node);
    out.push(node);
  }
  normalizeAfterMove(touched);
  return out.filter((n) => n.isConnected);
}
