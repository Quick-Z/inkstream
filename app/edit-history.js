/**
 * 墨川 — 长文编辑器：撤销 / 重做历史（从 app.js 拆出）
 */
import { captureCaret, restoreCaret } from "./block-ops.js";
import { isAIPreviewActive, cancelAIPreview } from "./ai-writer.js";
import { autosave, els, isRich, renderRich, scheduleRender, serializeRich, state } from "./app.js";
import { closeSlash, hideBubble } from "./slash-bubble.js";

/* ------------------------------------------------------------------ */
/* 编辑器增强：撤销历史 / 斜杠菜单 / 选区工具条 / 列表续行              */
/* ------------------------------------------------------------------ */

const HISTORY_LIMIT = 200;
export let historyStates = [];
export let historyIndex = -1;
export let historyTimer = null;
/* P0-1：每一步除了 Markdown 还记光标和滚动位置 { value, mode, caret, scrollTop, before }：
 *   caret  = 提交时的光标（重做回到这里）
 *   before = 这一步改动开始前的光标（撤销回到这里）
 * historyDirty：上次提交之后有没有改过；没改过时光标一动（selectionchange / beforeinput）就更新 historyBefore。 */
export let historyBefore = null;
export let historyDirty = false;
/** 别的模块不能直接给 import 进来的变量赋值，经这里改 */
export function setHistoryDirty(v) {
  historyDirty = v;
}
export function setHistoryBefore(v) {
  historyBefore = v;
}
export function setHistoryIndex(v) {
  historyIndex = v;
}

/** 当前光标 / 选区和滚动位置；富文本走 block-ops 的路径记录，源码记 selectionStart/End */
function captureHistoryCaret() {
  if (!els.wysiwyg || !els.mdInput) return null;
  if (isRich()) {
    const snap = captureCaret();
    return snap ? { ...snap, mode: "rich" } : null;
  }
  const ta = els.mdInput;
  return { mode: "source", selStart: ta.selectionStart, selEnd: ta.selectionEnd, scrollTop: ta.scrollTop };
}

/** 改动开始前记下光标：只在「上次提交后还没改过」时更新，开始打字之后就定住 */
function noteHistoryCaret() {
  if (!historyDirty) historyBefore = captureHistoryCaret();
}

export function initHistoryCaret() {
  const rich = els.wysiwyg;
  const ta = els.mdInput;
  rich.addEventListener("beforeinput", noteHistoryCaret, true);
  ta.addEventListener("beforeinput", noteHistoryCaret, true);
  ta.addEventListener("input", () => {
    historyDirty = true;
  });
  document.addEventListener("selectionchange", () => {
    if (isRich() && !historyDirty && document.activeElement === rich) noteHistoryCaret();
  });
}

export function currentDocMarkdown() {
  if (isRich()) return serializeRich();
  return els.mdInput.value;
}

export function canonMarkdown(value) {
  // 重渲染会规整空行，比较时先抹平，否则撤销后会被当成“又改了一次”
  return String(value || "").replace(/\n{3,}/g, "\n\n").trim();
}

export function commitHistory() {
  if (!els.mdInput) return;
  const value = currentDocMarkdown();
  const caret = captureHistoryCaret();
  const cur = historyStates[historyIndex];
  if (!cur || canonMarkdown(cur.value) !== canonMarkdown(value)) {
    historyStates = historyStates.slice(0, historyIndex + 1);
    historyStates.push({ value, mode: state.mode, caret, scrollTop: caret ? caret.scrollTop : 0, before: historyBefore });
    if (historyStates.length > HISTORY_LIMIT) historyStates.shift();
    historyIndex = historyStates.length - 1;
    updateHistoryButtons();
  }
  // 改 DOM 前的那次 commitHistory 也走到这里：此刻的光标就是下一步的「改动前」
  historyDirty = false;
  historyBefore = caret;
}

export function scheduleHistoryCommit() {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(commitHistory, 500);
}

export function resetHistory() {
  clearTimeout(historyTimer);
  historyStates = [{ value: state.markdown, mode: state.mode, caret: null, scrollTop: 0, before: null }];
  historyIndex = 0;
  historyDirty = false;
  historyBefore = null;
  updateHistoryButtons();
}

/** 套用一步历史，并把光标 / 视口放回 caret 记的位置（P0-1）；没有记录时光标落在视口顶部那一块，视口不跳 */
function applyHistory(snap, caret) {
  clearTimeout(historyTimer);
  state.markdown = snap.value;
  if (isRich()) {
    renderRich();
    restoreCaret(caret && caret.mode === "rich" ? caret : null);
  } else {
    const ta = els.mdInput;
    const keep = ta.selectionStart;
    const len = snap.value.length;
    ta.value = snap.value;
    ta.focus({ preventScroll: true });
    if (caret && caret.mode === "source") {
      ta.setSelectionRange(Math.min(caret.selStart, len), Math.min(caret.selEnd, len));
      ta.scrollTop = caret.scrollTop;
    } else {
      ta.setSelectionRange(Math.min(keep, len), Math.min(keep, len));
    }
  }
  scheduleRender();
  autosave();
  updateHistoryButtons();
  hideBubble();
  closeSlash();
  historyDirty = false;
  historyBefore = captureHistoryCaret();
}

export function undoEdit() {
  // AI 改写是一层临时预览：第一下撤销先把它放回原文（不占历史）
  if (isAIPreviewActive()) {
    cancelAIPreview();
    return;
  }
  commitHistory();
  if (historyIndex > 0) {
    // 撤销回到「这一步改动开始前」的光标；没记到就用上一步提交时的光标
    const from = historyStates[historyIndex];
    historyIndex -= 1;
    const to = historyStates[historyIndex];
    applyHistory(to, from.before || to.caret);
  }
}

export function redoEdit() {
  if (isAIPreviewActive()) {
    cancelAIPreview();
    return;
  }
  if (historyIndex < historyStates.length - 1) {
    historyIndex += 1;
    const to = historyStates[historyIndex];
    applyHistory(to, to.caret);
  }
}

export function updateHistoryButtons() {
  const u = document.querySelector('.tool[data-action="undo"]');
  const r = document.querySelector('.tool[data-action="redo"]');
  if (u) u.disabled = historyIndex <= 0;
  if (r) r.disabled = historyIndex >= historyStates.length - 1;
}
