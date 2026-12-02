/**
 * 墨川 — 编辑态折叠标题（P2-2），以及「整节」工具（P2-6 大纲拖动整节也用）
 *
 * 只在编辑区里折叠，不进存储、不影响推送：
 *   - 折叠状态只存在这里的 Set（标题元素）里，DOM 上只加临时标记：被折叠的块 `.is-folded`（CSS display:none），
 *     折叠起来的标题 `.is-fold-head` + `data-tmp-fold-n`（标题后面显示「已折叠 n 段」）。
 *     序列化器不认 class / data-tmp-*，复制块时 block-ops.stripTemp 会清掉，Markdown 和折叠前完全一样。
 *   - 一节 = 标题到下一个同级或更高级标题之前的所有顶层块（sectionOf）。只有 #wysiwyg 直接子元素里的 H1–H3 能折叠。
 *   - 整篇重绘（撤销、换主题、跨窗口同步、切换文稿、切模式）后折叠全部丢掉：app.js 的 renderRich 之后调用 resetFolds()。
 *   - 光标或查找结果落进折叠区：自动展开（selectionchange、applyFolds 的光标保护、find.js 调 unfoldAt）。
 *   - 删除 / 拖动 / 键盘移动一个已折叠的标题：先问「连同折叠的 n 段一起？」（withFoldedUnits）；
 *     ⌘⇧↑/↓ 移动已折叠的标题时整节一起走（moveFoldedSection）。
 *   - 选区跨过折叠区时，删除、回车、打字覆盖之前要确认（guardKeydown / beforeinput / paste / cut）。
 *   - ⌘⌥T（Windows：Ctrl+Alt+T）展开 / 收起全部（toggleAllFolds，app.js 的 onViewKeydown 调用）。
 *
 * 接入：app.js 在 initEditorEnhancements 里 initFold({ root, isRich, toast })；
 * block-gutter.js 用 canFold / isFoldedHead / toggleFold 画手柄旁的 ▸/▾，拖动时走 withFoldedUnits；
 * block-menu.js 的「删除」「上移 / 下移」走 withFoldedUnits / moveFoldedSection；outline.js 用 sectionUnits / unfoldAt。
 * 状态变化时在 document 上派发 `inkstream:fold-changed`（detail: { count }）。
 */

import {
  withBlockHistory,
  placeUnits,
  placeCaretIn,
  placeCaretInUnit,
  caretIn,
  caretLeaf,
  caretUnit,
  blockKeyAction,
  runBlockCommand,
  revealCaret,
  shakeBlock,
  selectedUnits
} from "./block-ops.js";
import { openPushDialog } from "./push-dialog.js";
import { platformKey } from "./keys.js";

const FOLD_TAGS = /^H[1-3]$/;
const HEAD_TAGS = /^H[1-6]$/;
const HIDDEN = "is-folded";
const HEAD = "is-fold-head";
const COUNT_ATTR = "data-tmp-fold-n";

const f = {
  root: null,
  isRich: () => true,
  toast: () => {},
  heads: new Set(),
  owner: new WeakMap(), // 被藏起来的块 → 藏它的那个标题
  busy: false // 确认弹窗开着
};

/* ------------------------------------------------------------------ */
/* 节                                                                  */
/* ------------------------------------------------------------------ */

const isEl = (n) => !!n && n.nodeType === Node.ELEMENT_NODE;

export function headingLevel(el) {
  return isEl(el) && HEAD_TAGS.test(el.tagName) ? Number(el.tagName[1]) : 0;
}

/** 标题这一节的内容（不含标题本身）：到下一个同级或更高级标题之前的顶层块 */
export function sectionOf(head) {
  const lv = headingLevel(head);
  const out = [];
  if (!lv || !head.parentElement || (f.root && head.parentElement !== f.root)) return out;
  for (let el = head.nextElementSibling; el; el = el.nextElementSibling) {
    const l = headingLevel(el);
    if (l && l <= lv) break;
    out.push(el);
  }
  return out;
}

/** 整节：标题 + 内容 */
export function sectionUnits(head) {
  return head ? [head, ...sectionOf(head)] : [];
}

function topOf(node) {
  const root = f.root;
  if (!root || !node || node === root || !root.contains(node)) return null;
  let el = isEl(node) ? node : node.parentElement;
  while (el && el.parentElement !== root) el = el.parentElement;
  return el || null;
}

export function isFoldHidden(el) {
  return isEl(el) && el.classList.contains(HIDDEN);
}

/** 能折叠：编辑区顶层的 H1–H3，下面有内容 */
export function canFold(el) {
  return !!el && !!f.root && el.parentElement === f.root && FOLD_TAGS.test(el.tagName) && sectionOf(el).length > 0;
}

export function isFoldedHead(el) {
  return !!el && f.heads.has(el) && el.isConnected;
}

export function hasFolds() {
  prune();
  return f.heads.size > 0;
}

/* ------------------------------------------------------------------ */
/* 画：按 Set 重新算一遍谁藏起来                                        */
/* ------------------------------------------------------------------ */

function prune() {
  [...f.heads].forEach((h) => {
    if (!h.isConnected || !f.root || h.parentElement !== f.root || !FOLD_TAGS.test(h.tagName)) f.heads.delete(h);
  });
}

function setHidden(el, on) {
  if (el.classList.contains(HIDDEN) === on) return;
  el.classList.toggle(HIDDEN, on);
  if (!on && !el.classList.length) el.removeAttribute("class");
}

function markHead(el, n) {
  if (n > 0) {
    if (!el.classList.contains(HEAD)) el.classList.add(HEAD);
    if (el.getAttribute(COUNT_ATTR) !== String(n)) el.setAttribute(COUNT_ATTR, String(n));
  } else {
    if (el.classList.contains(HEAD)) el.classList.remove(HEAD);
    if (el.hasAttribute(COUNT_ATTR)) el.removeAttribute(COUNT_ATTR);
  }
  if (el.classList && !el.classList.length && el.hasAttribute("class")) el.removeAttribute("class");
}

function editorFocused() {
  return !!f.root && document.activeElement === f.root;
}

function caretTop() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  return topOf(sel.anchorNode);
}

let lastCount = -1;
function notify() {
  const count = f.heads.size;
  if (count === lastCount) return;
  lastCount = count;
  document.dispatchEvent(new CustomEvent("inkstream:fold-changed", { detail: { count } }));
}

/**
 * 按当前的折叠标题重新标一遍。protect（默认 true）：编辑区有焦点、光标所在的块被藏起来时，展开藏它的标题。
 */
export function applyFolds({ protect = true } = {}) {
  const root = f.root;
  if (!root) return;
  prune();
  const owner = new WeakMap();
  let hideLevel = 0;
  let by = null;
  for (const el of root.children) {
    const lv = headingLevel(el);
    if (hideLevel && lv && lv <= hideLevel) {
      hideLevel = 0;
      by = null;
    }
    const hidden = !!hideLevel;
    setHidden(el, hidden);
    if (hidden) owner.set(el, by);
    if (f.heads.has(el)) {
      const n = sectionOf(el).length;
      if (!n) {
        f.heads.delete(el);
        markHead(el, 0);
        continue;
      }
      markHead(el, n);
      if (!hidden) {
        hideLevel = lv;
        by = el;
      }
    } else if (el.hasAttribute(COUNT_ATTR) || el.classList.contains(HEAD)) {
      markHead(el, 0);
    }
  }
  f.owner = owner;
  if (protect && editorFocused()) {
    const top = caretTop();
    if (top && isFoldHidden(top)) {
      unfoldAt(top);
      return;
    }
  }
  notify();
}

/** 整篇重绘之后：折叠全部丢掉（DOM 已经换了，旧元素上的标记跟着没了） */
export function resetFolds() {
  f.heads.clear();
  f.owner = new WeakMap();
  notify();
}

/* ------------------------------------------------------------------ */
/* 折叠 / 展开                                                         */
/* ------------------------------------------------------------------ */

/** 光标在要藏起来的地方：先挪到藏它的标题末尾 */
function moveCaretOutOfHidden() {
  const top = caretTop();
  if (!top || !isFoldHidden(top)) return;
  let head = f.owner.get(top);
  // 嵌套折叠：一直找到看得见的那个标题
  while (head && isFoldHidden(head)) head = f.owner.get(head);
  if (head && head.isConnected) placeCaretInUnit(head, "end");
}

export function foldHead(head) {
  if (!canFold(head)) {
    if (head && FOLD_TAGS.test(head.tagName)) f.toast("这个标题下面还没有内容，不用折叠");
    return false;
  }
  f.heads.add(head);
  applyFolds({ protect: false });
  moveCaretOutOfHidden();
  notify();
  return true;
}

export function unfoldHead(head) {
  if (!f.heads.delete(head)) return false;
  applyFolds({ protect: false });
  notify();
  return true;
}

export function toggleFold(head) {
  if (isFoldedHead(head)) return unfoldHead(head);
  return foldHead(head);
}

/** node 在折叠区里：把藏着它的标题（含嵌套的）都展开。返回是否展开了 */
export function unfoldAt(node) {
  if (!f.root || !f.heads.size) return false;
  let top = topOf(node);
  let changed = false;
  for (let guard = 0; top && isFoldHidden(top) && guard < 12; guard++) {
    const head = f.owner.get(top);
    if (!head || !f.heads.delete(head)) {
      // 标记过期了：重算一遍再看
      applyFolds({ protect: false });
      if (!isFoldHidden(top)) break;
      const again = f.owner.get(top);
      if (!again || !f.heads.delete(again)) break;
    }
    changed = true;
    applyFolds({ protect: false });
  }
  if (changed) notify();
  return changed;
}

/** ⌘⌥T：有折叠的就全部展开；一个都没有就把能折的标题全部折起来 */
export function toggleAllFolds() {
  const root = f.root;
  if (!root) return;
  if (!f.isRich()) {
    f.toast("折叠标题只在「编辑」模式下可用");
    return;
  }
  if (hasFolds()) {
    f.heads.clear();
    applyFolds({ protect: false });
    notify();
    f.toast("已展开全部标题");
    return;
  }
  const list = [...root.children].filter(canFold);
  if (!list.length) {
    f.toast("文中没有可以折叠的标题（H1–H3 且下面有内容）");
    return;
  }
  list.forEach((h) => f.heads.add(h));
  applyFolds({ protect: false });
  moveCaretOutOfHidden();
  notify();
  // 斜杠菜单「全部折叠 / 展开」也走这里（UI-66）：「再按一次」说清楚是哪个键
  f.toast(`已折叠 ${list.length} 个标题；再按 ${platformKey("⌘⌥T")} 全部展开`);
}

/* ------------------------------------------------------------------ */
/* 删除 / 移动一个已折叠的标题：先问                                    */
/* ------------------------------------------------------------------ */

/**
 * units 里有已折叠的标题：问「连同折叠的 n 段一起？」，选「一起」就把这些节的内容并进来再交给 run；
 * 选「只…标题」先展开再 run 原来的块；取消不 run。没有折叠的标题时同步直接 run(units)。
 * verb：「删除」「移动」「创建副本」（UI-53：原地多一份不叫「复制」）。
 */
export function withFoldedUnits(units, verb, run) {
  const list = (units || []).filter((u) => u && u.isConnected);
  const heads = list.filter(isFoldedHead);
  if (!heads.length) return run(list);
  const extra = [];
  heads.forEach((h) =>
    sectionOf(h).forEach((el) => {
      if (!list.includes(el) && !extra.includes(el) && !list.some((u) => u.contains(el))) extra.push(el);
    })
  );
  if (!extra.length) return run(list);
  const danger = verb === "删除";
  // 「只创建副本标题」不通顺：创建副本时按钮写「只给标题创建副本」
  const headLabel = verb === "创建副本" ? "只给标题创建副本" : `只${verb}标题`;
  f.busy = true;
  openPushDialog({
    size: "s", // UI-17：确认类弹窗用 s 档（440）
    title: `连同折叠的 ${extra.length} 段一起${verb}？`,
    text: danger ? "这个标题下面折叠着内容，删掉它们之前确认一下。" : `这个标题下面折叠着内容，可以整节一起${verb}。`,
    buttons: [
      { id: "cancel", label: "取消" },
      { id: "head", label: headLabel },
      { id: "all", label: `一起${verb}`, kind: danger ? "danger" : "primary", focus: !danger }
    ]
  }).then((choice) => {
    f.busy = false;
    if (choice === "all") {
      const all = [...list, ...extra].filter((u) => u.isConnected);
      run(all);
    } else if (choice === "head") {
      heads.forEach((h) => f.heads.delete(h));
      applyFolds({ protect: false });
      notify();
      run(list.filter((u) => u.isConnected));
    }
  });
  return undefined;
}

/**
 * ⌘⇧↑/↓、块菜单「上移 / 下移」：已折叠的标题整节一起走（往上越过上一节的标题，往下越过下一节的全部内容）；
 * 普通块往上碰到折叠区时，越过整个折叠区落到那个标题前面。别的情况返回 false，交给 block-ops 原来的移动。
 */
export function moveFoldedSection(units, dir) {
  const root = f.root;
  if (!root || !f.heads.size || !units || units.length !== 1 || !dir) return false;
  const u = units[0];
  if (!u || u.parentElement !== root) return false;
  const folded = isFoldedHead(u);
  const group = folded ? sectionUnits(u) : [u];
  const first = group[0];
  const last = group[group.length - 1];
  let ref = null;
  let where = "before";
  if (dir < 0) {
    const prev = first.previousElementSibling;
    if (folded) {
      const lv = headingLevel(u);
      let p = prev;
      while (p && !(headingLevel(p) && headingLevel(p) <= lv)) p = p.previousElementSibling;
      if (!p) {
        // 前面没有同级的节了（开头是导语）：整节挪上去会把导语吞进这一节，不动
        shakeBlock(u);
        return true;
      }
      ref = p;
    } else {
      if (!prev || !isFoldHidden(prev)) return false;
      let p = prev;
      while (p && isFoldHidden(p)) p = p.previousElementSibling;
      if (!p) return false;
      ref = p;
    }
    where = "before";
  } else {
    const next = last.nextElementSibling;
    if (folded) {
      if (!next) {
        shakeBlock(u);
        return true;
      }
      const sec = sectionUnits(next);
      ref = sec[sec.length - 1];
    } else {
      if (!next || !isFoldedHead(next)) return false;
      const lv = headingLevel(u);
      // 正文块往下越过折叠标题只会落进那一节（会自动展开），照旧交给原来的移动；同级或更高级的标题才整节越过
      if (!lv || lv > headingLevel(next)) return false;
      const sec = sectionUnits(next);
      ref = sec[sec.length - 1];
    }
    where = "after";
  }
  if (!ref) return false;
  const leaf = caretLeaf();
  const pos = leaf && u.contains(leaf) ? caretIn(leaf) : null;
  const done = withBlockHistory(() => {
    const placed = placeUnits(group, ref, where);
    if (!placed.length) return false;
    if (leaf && leaf.isConnected && pos) placeCaretIn(leaf, pos);
    else placeCaretInUnit(u, "end");
    return true;
  });
  if (done === false) {
    shakeBlock(u);
    return true;
  }
  applyFolds({ protect: false });
  revealCaret();
  return true;
}

/* ------------------------------------------------------------------ */
/* 选区跨过折叠区：删除 / 回车 / 打字覆盖之前确认                        */
/* ------------------------------------------------------------------ */

function hiddenInSelection() {
  const root = f.root;
  const sel = window.getSelection();
  if (!root || !sel || !sel.rangeCount || sel.isCollapsed || !f.heads.size) return [];
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== root) return [];
  return [...root.children].filter((el) => isFoldHidden(el) && range.intersectsNode(el));
}

/** 问一句；确认后展开相关的折叠、选区放回去，再执行 act */
function confirmCross(hidden, act) {
  const sel = window.getSelection();
  const saved = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  f.busy = true;
  openPushDialog({
    size: "s", // UI-17：确认类弹窗用 s 档（440）
    title: `选区里有 ${hidden.length} 段折叠起来的内容`,
    text: "删除或改写会连同这些看不见的内容一起改掉。展开后再继续？",
    buttons: [
      { id: "cancel", label: "取消" },
      { id: "go", label: "展开并继续", kind: "danger" }
    ]
  }).then((choice) => {
    f.busy = false;
    const root = f.root;
    if (!root) return;
    root.focus({ preventScroll: true });
    if (choice === "go") {
      hidden.forEach((el) => {
        const h = f.owner.get(el);
        if (h) f.heads.delete(h);
      });
      // 嵌套的也一起
      hidden.forEach((el) => unfoldAt(el));
      applyFolds({ protect: false });
      notify();
    }
    if (saved && root.contains(saved.startContainer)) {
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(saved);
    }
    if (choice === "go" && typeof act === "function") act();
  });
}

function isTypingKey(e) {
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === "Backspace" || e.key === "Delete") return true;
  if (e.key === "Enter") return !mod;
  if (mod && !e.shiftKey && !e.altKey && (e.code === "KeyX" || String(e.key).toLowerCase() === "x")) return true;
  return !mod && !e.altKey && typeof e.key === "string" && e.key.length === 1;
}

/** ⌘⇧↑/↓：光标在已折叠的标题上（或普通块碰到折叠区）时按整节移动；表格里是移动整行，不管 */
function moveKey(e) {
  if (!f.heads.size) return false;
  const act = blockKeyAction(e);
  if (!act || act.type !== "move" || blockSelectionActive()) return false;
  const leaf = caretLeaf();
  if (leaf && leaf.closest && leaf.closest("td, th")) return false;
  const u = caretUnit();
  if (!u || !moveFoldedSection([u], act.dir)) return false;
  e.preventDefault();
  e.stopImmediatePropagation();
  return true;
}

/** ⌘D：光标在已折叠的标题上时，问要不要整节一起创建副本 */
function duplicateKey(e) {
  if (!f.heads.size) return false;
  const act = blockKeyAction(e);
  if (!act || act.type !== "duplicate" || blockSelectionActive()) return false;
  const u = caretUnit();
  if (!isFoldedHead(u)) return false;
  e.preventDefault();
  e.stopImmediatePropagation();
  withFoldedUnits([u], "创建副本", (list) => {
    if (list.length) runBlockCommand({ type: "duplicate" }, { units: list });
  });
  return true;
}

function guardKeydown(e) {
  if (!f.isRich() || e.isComposing || e.keyCode === 229) return;
  if (moveKey(e) || duplicateKey(e)) return;
  if (!isTypingKey(e)) return;
  const hidden = hiddenInSelection();
  if (!hidden.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const key = e.key;
  const mod = e.metaKey || e.ctrlKey;
  confirmCross(hidden, () => {
    if (key === "Backspace") document.execCommand("delete");
    else if (key === "Delete") document.execCommand("forwardDelete");
    else if (key === "Enter") {
      f.root.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    } else if (mod) f.toast("已展开折叠的内容，请再剪切一次");
    else document.execCommand("insertText", false, key);
  });
}

function guardClipboard(e) {
  if (!f.isRich()) return;
  const hidden = hiddenInSelection();
  if (!hidden.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const what = e.type === "cut" ? "剪切" : "粘贴";
  confirmCross(hidden, () => f.toast(`已展开折叠的内容，请再${what}一次`));
}

function guardBeforeInput(e) {
  if (!f.isRich() || !e.cancelable) return;
  const t = String(e.inputType || "");
  if (!/^(delete|insert)/.test(t) || t === "insertCompositionText") return;
  const hidden = hiddenInSelection();
  if (!hidden.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  confirmCross(hidden, () => f.toast("已展开折叠的内容，请再操作一次"));
}

/* ------------------------------------------------------------------ */
/* 「已折叠 n 段」：点它展开                                            */
/* ------------------------------------------------------------------ */

function textRight(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  const rects = [...r.getClientRects()].filter((x) => x.width || x.height);
  return rects.length ? rects[rects.length - 1].right : el.getBoundingClientRect().left;
}

function onMouseDown(e) {
  if (e.button !== 0) return;
  const t = e.target;
  if (!isEl(t) || !t.classList.contains(HEAD) || t.parentElement !== f.root) return;
  const lastLine = (() => {
    const r = document.createRange();
    r.selectNodeContents(t);
    const rects = [...r.getClientRects()].filter((x) => x.width || x.height);
    return rects[rects.length - 1] || null;
  })();
  if (lastLine && (e.clientY < lastLine.top - 4 || e.clientY > lastLine.bottom + 8)) return;
  const right = textRight(t);
  // 「已折叠 n 段」那颗小药丸的范围（::after，量不到时按 96px 算）
  const pill = parseFloat(getComputedStyle(t, "::after").width) || 96;
  if (e.clientX <= right + 4 || e.clientX > right + 10 + pill + 8) return;
  e.preventDefault();
  unfoldHead(t);
  f.root.focus({ preventScroll: true });
  placeCaretInUnit(t, "end");
}

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

let applyTimer = 0;
function scheduleApply() {
  if (!f.heads.size) return;
  clearTimeout(applyTimer);
  applyTimer = setTimeout(() => applyFolds(), 30);
}

/**
 * @param {{ root: HTMLElement, isRich?: () => boolean, toast?: (t: string) => void }} hooks
 */
export function initFold(hooks = {}) {
  if (f.root || !hooks.root) return;
  f.root = hooks.root;
  if (typeof hooks.isRich === "function") f.isRich = hooks.isRich;
  if (typeof hooks.toast === "function") f.toast = hooks.toast;
  const root = f.root;

  // 内容变了（打字、移动、粘贴……）：重新算谁藏起来；光标落进折叠区就展开
  document.addEventListener("inkstream:doc-changed", scheduleApply);
  root.addEventListener("input", scheduleApply);
  document.addEventListener("selectionchange", () => {
    if (!f.heads.size || f.busy || !editorFocused()) return;
    const top = caretTop();
    if (top && isFoldHidden(top)) unfoldAt(top);
  });
  root.addEventListener("keydown", guardKeydown, true);
  root.addEventListener("beforeinput", guardBeforeInput, true);
  root.addEventListener("paste", guardClipboard, true);
  root.addEventListener("cut", guardClipboard, true);
  root.addEventListener("mousedown", onMouseDown, true);
}

/** 当前选中的块（P1-1 块选择）有的话，键盘移动交给块选择的规则 */
export function blockSelectionActive() {
  try {
    return selectedUnits().length > 0;
  } catch (e) {
    return false;
  }
}
