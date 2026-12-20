/**
 * 墨川 — 长文编辑器里的 AI 写作（提升写作 / 续写）
 *
 * 提升写作照 Notion 的 Improve writing：
 *   1. 选中一段文字（浮条 ✨ 提升写作），或在块菜单「技能 → 提升写作」；
 *   2. 块下方出现一条「正在工作…」的卡片，请求期间锁住编辑区，避免把半成品写进存档；
 *   3. 返回后在原文里直接显示词级 diff：删掉的划线、新增的蓝色底；卡片移到块上方，
 *      写「已优化所选内容的表达。」，右边两颗圆按钮：撤销、接受（⌘/Ctrl+Enter / Esc）；
 *   4. 接受 → 用改写后的文字替换选区，记一步撤销；撤销 → 原样放回，不记历史。
 *
 * 续写（Notion 现在没有这个入口了，按墨川自己的交互做）：
 *   1. 输入 / 选「AI 续写」，或从块菜单「技能 → 续写」，按当前光标位置续写；
 *   2. 请求时读光标前约 1800 字、后约 1000 字，让 AI 写一段能接住后文的文字；
 *   3. 生成结果先以淡蓝底插在光标处，卡片写「已续写 N 字。」，同样撤销 / 接受；
 *   4. 接受 → 换成普通文字并记一步撤销；撤销 → 原样放回，不记历史。
 *
 * 预览期间编辑区是锁着的，app.js 的 serializeRich / syncFromRich 也会跳过，
 * 免得把 diff 或预览里的重复文字存进文稿。接受或撤销后一切恢复。
 *
 * 配置和请求在 ai-config.js；Key 只在本机，备份不带。
 */

import {
  buildContinueMessages,
  buildImproveMessages,
  chatCompletion,
  cleanAIOutput,
  cleanContinueOutput,
  hasOriginPermission,
  isAIConfigured,
  loadAIConfig
} from "./ai-config.js";
import { textIndexIn, rangeAt } from "./block-ops.js";
import { registerBlockMenuEntry } from "./block-menu.js";

const MAX_CHARS = 2000;
const ZWSP_RE = /\u200b/g;

const ICON = {
  spark:
    '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 2.9 11.6 7.4 16.1 9l-4.5 1.6L10 15.1 8.4 10.6 3.9 9l4.5-1.6Z"/><path d="M15.3 2.9v2.2M14.2 4h2.2"/></svg>',
  undo:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5.2 5.2 2.8 7.6l2.4 2.4"/><path d="M2.8 7.6h6.4a4 4 0 0 1 0 8H7.4"/></svg>',
  check:
    '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m4.6 10.4 3.4 3.4 7.4-7.6"/></svg>',
  warn:
    '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 3.2 17 16H3Z"/><path d="M10 7.6v3.8"/><path d="M10 13.9v.1"/></svg>',
  continue:
    '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3.5 10h8.6"/><path d="m8.6 6.4 3.6 3.6-3.6 3.6"/><path d="M16 4.6v10.8"/></svg>'
};

/** 块菜单里的图标用 20×20（和 slash.js 的一致） */
export const AI_SPARK_ICON = ICON.spark;

const hooks = {
  root: null,
  blockOf: () => null,
  commitHistory: () => {},
  syncFromRich: () => {},
  toast: () => {},
  hideFloatingUi: () => {},
  openSettings: null
};

/** 当前这一轮：{ mode, block, start, end, text, originalHTML, state, card, controller, improved, ops } */
let session = null;
let listenersBound = false;

export function initAIWriter(opts = {}) {
  Object.keys(opts).forEach((key) => {
    if (opts[key] !== undefined) hooks[key] = opts[key];
  });
  bindGlobalListeners();
  registerBlockMenuEntry(makeBlockMenuEntries);
}

export function isAIPreviewActive() {
  return !!session;
}

/* ------------------------------------------------------------------ */
/* 从哪里开始                                                          */
/* ------------------------------------------------------------------ */

/** 浮条上的「提升写作」：按当前选区处理 */
export function improveSelection() {
  if (session) {
    hooks.toast("先处理上一处 AI 改写：接受或撤销");
    return false;
  }
  const source = captureSelection();
  if (!source) return false;
  if (source.error) {
    hooks.toast(source.error);
    return false;
  }
  start(source);
  return true;
}

/** 块菜单：「技能 → 提升写作 / 续写」；一次只处理一块 */
function makeBlockMenuEntries(units) {
  if (!isAIConfigured()) return [];
  const live = (units || []).filter((u) => u && u.isConnected);
  const single = live.length === 1 ? live[0] : null;
  const improve = {
    group: "ai",
    id: "ai-improve",
    label: "提升写作",
    icon: ICON.spark,
    hint: "AI",
    aliases: ["ai", "improve writing", "writing", "tishengxiezuo", "润色", "改写", "优化", "提升"],
    disabled: live.length !== 1,
    title: live.length !== 1 ? "一次只处理一块" : "用 AI 改写这一块",
    run: (list) => {
      const block = (list || []).find((u) => u && u.isConnected);
      if (!block) return;
      if (session) {
        hooks.toast("先处理上一处 AI 改写：接受或撤销");
        return;
      }
      const source = captureBlock(block);
      if (source.error) {
        hooks.toast(source.error);
        return;
      }
      start(source);
    }
  };
  const cont = {
    group: "ai",
    id: "ai-continue",
    label: "续写",
    icon: ICON.continue,
    hint: "AI",
    aliases: ["ai", "continue", "continue writing", "xuxie", "续写", "接着写", "往下写"],
    disabled: !single || !canContinueBlock(single),
    title: !single ? "一次只处理一块" : canContinueBlock(single) ? "顺着光标续写这一段" : "这个块不支持续写",
    run: (list) => {
      const block = (list || []).find((u) => u && u.isConnected);
      if (block) continueFromBlock(block);
    }
  };
  return [improve, cont];
}

/** 续写只处理普通段落 / 列表项；标题、代码、表格和带图的块都不合适 */
function canContinueBlock(block) {
  if (!block || !block.isConnected) return false;
  if (!/^(P|LI)$/.test(block.tagName)) return false;
  if (block.closest("table, pre")) return false;
  if (block.querySelector("img, hr, table, pre")) return false;
  return true;
}

function captureSelection() {
  const root = hooks.root;
  const sel = window.getSelection();
  if (!root || !sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const startBlock = hooks.blockOf(range.startContainer);
  const endBlock = hooks.blockOf(range.endContainer);
  if (!startBlock) return null;
  if (startBlock !== endBlock) {
    // 拖选常常停在下一块的第 0 个字：当作选到上一块末尾
    const atNextStart = endBlock && textIndexIn(endBlock, range.endContainer, range.endOffset) === 0;
    if (!atNextStart) return { error: "一次只能处理同一段里的文字" };
  }
  if (startBlock.tagName === "PRE" || startBlock.closest("pre, table")) {
    return { error: "代码块和表格里暂时不能提升写作" };
  }
  const frag = range.cloneContents();
  if (frag.querySelector("a, img, table, pre")) {
    return { error: "选区里有链接、图片或表格，先只选纯文字" };
  }
  const start = textIndexIn(startBlock, range.startContainer, range.startOffset);
  let end;
  if (startBlock === endBlock) {
    end = textIndexIn(startBlock, range.endContainer, range.endOffset);
  } else {
    const whole = document.createRange();
    whole.selectNodeContents(startBlock);
    end = textIndexIn(startBlock, whole.endContainer, whole.endOffset);
  }
  if (start < 0 || end <= start) return null;
  return finishSource(startBlock, start, end);
}

function captureBlock(block) {
  if (!block || !block.isConnected) return { error: "这一块已经不在编辑器里了" };
  if (block.tagName === "PRE" || block.closest("table, pre")) {
    return { error: "代码块和表格里暂时不能提升写作" };
  }
  if (block.querySelector("img, hr, table, pre")) {
    return { error: "带图片、表格或分隔线的块暂时不能提升写作" };
  }
  if (block.querySelector("a")) {
    return { error: "这一块里有链接，先选中要改的文字再试" };
  }
  const range = document.createRange();
  range.selectNodeContents(block);
  // 列表项里嵌着子列表时，别把子列表的文字一起改掉
  if (block.tagName === "LI") {
    const nested = [...block.children].find((el) => /^(UL|OL)$/.test(el.tagName));
    if (nested) range.setEndBefore(nested);
  }
  const start = textIndexIn(block, range.startContainer, range.startOffset);
  const end = textIndexIn(block, range.endContainer, range.endOffset);
  if (start < 0 || end <= start) return { error: "这一块没有可以改的文字" };
  return finishSource(block, start, end);
}

/** 去掉选区前后的空白，检查长度，留下原样快照 */
function finishSource(block, start, end) {
  const raw = rangeAt(block, start, end).toString().replace(ZWSP_RE, "");
  const leading = raw.length - raw.trimStart().length;
  const trailing = raw.length - raw.trimEnd().length;
  const text = raw.trim();
  if (!text) return { error: "先选中一段要改的文字" };
  if (text.length > MAX_CHARS) return { error: `一次最多处理 ${MAX_CHARS} 字，先少选一点` };
  return {
    block,
    start: start + leading,
    end: end - trailing,
    text,
    originalHTML: block.innerHTML
  };
}

/* ------------------------------------------------------------------ */
/* 续写：斜杠菜单 / 块菜单                                             */
/* ------------------------------------------------------------------ */

function continueFromBlock(block) {
  if (session) {
    hooks.toast("先处理上一处 AI 改写：接受或撤销");
    return;
  }
  if (!canContinueBlock(block)) {
    hooks.toast("这个块不支持续写");
    return;
  }
  const sel = window.getSelection();
  let caret = -1;
  if (sel && sel.rangeCount && sel.isCollapsed) {
    const range = sel.getRangeAt(0);
    if (block.contains(range.startContainer)) caret = textIndexIn(block, range.startContainer, range.startOffset);
  }
  if (caret < 0) caret = block.textContent.replace(ZWSP_RE, "").length;
  startContinue(block, caret);
}

function startContinue(block, caret) {
  if (session) {
    hooks.toast("先处理上一处 AI 改写：接受或撤销");
    return;
  }
  if (!canContinueBlock(block)) {
    hooks.toast("这个块不支持续写");
    return;
  }
  const text = block.textContent.replace(ZWSP_RE, "");
  const at = Math.max(0, Math.min(Number(caret) || 0, text.length));
  const ctx = contextAroundCaret(block, at);
  if (!ctx.before && !ctx.after) {
    hooks.toast("前面还没有内容，先写一句再续写");
    return;
  }
  hooks.hideFloatingUi();
  session = {
    mode: "continue",
    block,
    caret: at,
    before: ctx.before,
    after: ctx.after,
    originalHTML: block.innerHTML,
    state: "idle",
    card: null,
    controller: null,
    generated: "",
    previewNode: null
  };
  // 改 DOM 前先记一步，接受后能和原文合成一步撤销
  hooks.commitHistory();
  requestContinue(session);
}

/** 斜杠菜单「AI 续写」：按当前光标位置续写 */
export function continueAtCaret() {
  if (session) {
    hooks.toast("先处理上一处 AI 改写：接受或撤销");
    return false;
  }
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) {
    hooks.toast("把光标放在要续写的位置");
    return false;
  }
  const range = sel.getRangeAt(0);
  const block = hooks.blockOf(range.startContainer);
  if (!block || !canContinueBlock(block)) {
    hooks.toast("这个块不支持续写");
    return false;
  }
  const caret = textIndexIn(block, range.startContainer, range.startOffset);
  if (caret < 0) {
    hooks.toast("把光标放在要续写的位置");
    return false;
  }
  startContinue(block, caret);
  return true;
}

/** 光标前后的整篇文字，前文留 1800 字、后文留 1000 字 */
function contextAroundCaret(block, caret) {
  const root = hooks.root;
  if (!root) return { before: "", after: "" };
  let caretRange = null;
  const sel = window.getSelection();
  if (sel && sel.rangeCount && sel.isCollapsed && block.contains(sel.anchorNode)) {
    caretRange = sel.getRangeAt(0).cloneRange();
  }
  if (!caretRange) caretRange = rangeAt(block, caret, caret);
  try {
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(root);
    beforeRange.setEnd(caretRange.startContainer, caretRange.startOffset);
    const afterRange = document.createRange();
    afterRange.selectNodeContents(root);
    afterRange.setStart(caretRange.endContainer, caretRange.endOffset);
    return {
      before: beforeRange.toString().replace(ZWSP_RE, "").slice(-1800).trim(),
      after: afterRange.toString().replace(ZWSP_RE, "").slice(0, 1000).trim()
    };
  } catch (e) {
    return { before: "", after: "" };
  }
}

/* ------------------------------------------------------------------ */
/* 请求                                                                */
/* ------------------------------------------------------------------ */

function start(source) {
  // AI 卡片出现前先把选区浮条 / 链接条收起来，避免两个浮层叠在一起
  hooks.hideFloatingUi();
  session = {
    mode: "improve",
    ...source,
    state: "idle",
    card: null,
    controller: null,
    improved: "",
    ops: null
  };
  // 改 DOM 前先记一步，接受后能和原文合成一步撤销
  hooks.commitHistory();
  requestRewrite(session);
}

async function requestRewrite(run) {
  run.state = "loading";
  run.improved = "";
  run.ops = null;
  showLoading();
  const config = loadAIConfig();
  if (!isAIConfigured(config)) {
    showConfigNeeded();
    return;
  }
  if (!(await hasOriginPermission(config.baseUrl))) {
    if (run !== session) return;
    showError("还没允许墨川访问 AI 接口", `去设置里再保存一次，允许访问 ${originText(config.baseUrl)}。`, {
      config: true
    });
    return;
  }
  if (run !== session) return; // 等权限的时候被取消了

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 120000);
  run.controller = controller;
  try {
    const raw = await chatCompletion({
      config,
      messages: buildImproveMessages(run.text),
      maxTokens: Math.min(4096, Math.max(512, Math.ceil(run.text.length * 2))),
      signal: controller.signal
    });
    if (run !== session) return;
    const improved = cleanAIOutput(raw);
    if (!improved) {
      showError("AI 没有返回可用的文字", "换一个模型或再试一次。");
      return;
    }
    if (normalizeForCompare(improved) === normalizeForCompare(run.text)) {
      run.state = "nochange";
      showNoChange(run.text);
      return;
    }
    if (!run.block.isConnected) {
      cancel();
      return;
    }
    const ok = applyDiff(run, improved);
    if (!ok) {
      showError("这一块刚刚变过了", "请重新选中文字再试一次。");
      return;
    }
    run.state = "diff";
    run.improved = improved;
    showResult();
  } catch (e) {
    if (run !== session) return;
    if (e && e.name === "AbortError") {
      if (timedOut) showError("AI 响应超时", "网络慢或者模型排队，再试一次看看。");
      else cancel();
      return;
    }
    const detail = errorText(e);
    showError("这次没改成", detail, {
      config: /API Key|没有权限|接口地址不对/.test(detail)
    });
  } finally {
    clearTimeout(timer);
    if (run.controller === controller) run.controller = null;
  }
}

async function requestContinue(run) {
  run.state = "loading";
  run.generated = "";
  run.previewNode = null;
  showLoading("正在续写…");
  const config = loadAIConfig();
  if (!isAIConfigured(config)) {
    showConfigNeeded();
    return;
  }
  if (!(await hasOriginPermission(config.baseUrl))) {
    if (run !== session) return;
    showError("还没允许墨川访问 AI 接口", `去设置里再保存一次，允许访问 ${originText(config.baseUrl)}。`, {
      config: true
    });
    return;
  }
  if (run !== session) return;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 120000);
  run.controller = controller;
  try {
    const raw = await chatCompletion({
      config,
      messages: buildContinueMessages({ before: run.before, after: run.after }),
      maxTokens: 900,
      signal: controller.signal
    });
    if (run !== session) return;
    const generated = cleanContinueOutput(raw);
    if (!generated) {
      showError("AI 没有返回可用的续写", "换一个模型或再试一次。");
      return;
    }
    if (!run.block.isConnected) {
      cancel();
      return;
    }
    const ok = applyContinuePreview(run, generated);
    if (!ok) {
      showError("这一块刚刚变过了", "请把光标放回去再试一次。");
      return;
    }
    run.state = "continue";
    showContinueResult();
  } catch (e) {
    if (run !== session) return;
    if (e && e.name === "AbortError") {
      if (timedOut) showError("AI 响应超时", "网络慢或者模型排队，再试一次看看。");
      else cancel();
      return;
    }
    const detail = errorText(e);
    showError("这次没续上", detail, {
      config: /API Key|没有权限|接口地址不对/.test(detail)
    });
  } finally {
    clearTimeout(timer);
    if (run.controller === controller) run.controller = null;
  }
}

function originText(baseUrl) {
  try {
    return new URL(baseUrl).host;
  } catch (e) {
    return baseUrl;
  }
}

function errorText(e) {
  const msg = e && e.message ? String(e.message) : String(e || "");
  if (/^Failed to fetch|NetworkError|Load failed/i.test(msg)) {
    return "连不上接口。检查网络、接口地址，或到设置里重新保存一次以授权访问。";
  }
  return msg.slice(0, 300);
}

function normalizeForCompare(value) {
  return String(value || "")
    .replace(/\s+/g, "")
    .replace(/[“”"「」]/g, "")
    .trim();
}

/* ------------------------------------------------------------------ */
/* 词级 diff                                                           */
/* ------------------------------------------------------------------ */

/** 中文按字、英文按词、空白成组、标点单独 */
export function tokenizeForDiff(text) {
  const re = /([\u3400-\u9fff\uf900-\ufaff])|([A-Za-z0-9]+(?:[._'’\-][A-Za-z0-9]+)*)|(\s+)|([\s\S])/gu;
  const out = [];
  let m;
  while ((m = re.exec(text))) {
    if (m[0]) out.push(m[0]);
    else re.lastIndex += 1;
  }
  return out;
}

/**
 * LCS 词级 diff，返回按顺序的 [{ type: "equal"|"del"|"ins", text }]。
 * 两个不等片段之间把「删」排在「增」前面，和 Notion 看到的一样（先划掉旧的，再蓝底新的）。
 */
export function diffTokens(before, after) {
  const a = Array.isArray(before) ? before : tokenizeForDiff(before);
  const b = Array.isArray(after) ? after : tokenizeForDiff(after);

  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tailA = a.length;
  let tailB = b.length;
  while (tailA > head && tailB > head && a[tailA - 1] === b[tailB - 1]) {
    tailA -= 1;
    tailB -= 1;
  }

  const midA = a.slice(head, tailA);
  const midB = b.slice(head, tailB);
  const raw = [];
  // 太长时不做 LCS，直接整段替换；2000 字以内一般不会走到这里
  if (midA.length * midB.length > 9_000_000) {
    if (midA.length) raw.push({ type: "del", parts: midA });
    if (midB.length) raw.push({ type: "ins", parts: midB });
  } else {
    const n = midA.length;
    const m = midB.length;
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let i = 1; i <= n; i += 1) {
      for (let j = 1; j <= m; j += 1) {
        dp[i * width + j] =
          midA[i - 1] === midB[j - 1]
            ? dp[(i - 1) * width + (j - 1)] + 1
            : Math.max(dp[(i - 1) * width + j], dp[i * width + (j - 1)]);
      }
    }
    let i = n;
    let j = m;
    const back = [];
    while (i > 0 && j > 0) {
      if (midA[i - 1] === midB[j - 1]) {
        back.push({ type: "equal", text: midA[i - 1] });
        i -= 1;
        j -= 1;
      } else if (dp[(i - 1) * width + j] >= dp[i * width + (j - 1)]) {
        back.push({ type: "del", text: midA[i - 1] });
        i -= 1;
      } else {
        back.push({ type: "ins", text: midB[j - 1] });
        j -= 1;
      }
    }
    while (i > 0) {
      back.push({ type: "del", text: midA[i - 1] });
      i -= 1;
    }
    while (j > 0) {
      back.push({ type: "ins", text: midB[j - 1] });
      j -= 1;
    }
    back.reverse();
    raw.push(...back.map((op) => ({ type: op.type, parts: [op.text] })));
  }

  const ops = [];
  for (let k = 0; k < head; k += 1) ops.push({ type: "equal", text: a[k] });
  // 把连续的增删合成一段：先删后增
  for (let k = 0; k < raw.length; ) {
    if (raw[k].type === "equal") {
      ops.push({ type: "equal", text: raw[k].parts.join("") });
      k += 1;
      continue;
    }
    const dels = [];
    const inses = [];
    while (k < raw.length && raw[k].type !== "equal") {
      if (raw[k].type === "del") dels.push(...raw[k].parts);
      else inses.push(...raw[k].parts);
      k += 1;
    }
    if (dels.length) ops.push({ type: "del", text: dels.join("") });
    if (inses.length) ops.push({ type: "ins", text: inses.join("") });
  }
  for (let k = tailA; k < a.length; k += 1) ops.push({ type: "equal", text: a[k] });

  // 相邻同类型再并一次（前缀 / 后缀可能和中间同类挨着）
  const merged = [];
  ops.forEach((op) => {
    const last = merged[merged.length - 1];
    if (last && last.type === op.type) last.text += op.text;
    else merged.push({ ...op });
  });
  return merged;
}

function appendText(parent, text, wrapClass) {
  const value = String(text || "");
  if (!value) return null;
  if (wrapClass) {
    const span = document.createElement("span");
    span.className = wrapClass;
    span.textContent = value;
    parent.appendChild(span);
    return span;
  }
  const parts = value.split("\n");
  let last = null;
  parts.forEach((part, i) => {
    if (i > 0) {
      last = document.createElement("br");
      parent.appendChild(last);
    }
    if (part) {
      last = document.createTextNode(part);
      parent.appendChild(last);
    }
  });
  return last;
}

function applyDiff(run, improved) {
  if (!run.block.isConnected) return false;
  const range = rangeAt(run.block, run.start, run.end);
  if (!range || range.collapsed) return false;
  const ops = diffTokens(run.text, improved);
  const frag = document.createDocumentFragment();
  ops.forEach((op) => {
    if (op.type === "equal") appendText(frag, op.text, "");
    else if (op.type === "del") appendText(frag, op.text, "ai-diff-del");
    else appendText(frag, op.text, "ai-diff-ins");
  });
  run.ops = ops;
  range.deleteContents();
  range.insertNode(frag);
  run.block.normalize();
  return true;
}

/** 在光标处插入续写预览；中英文交界处补一个空格，别把英文单词粘在一起 */
function applyContinuePreview(run, generated) {
  const block = run.block;
  if (!block || !block.isConnected) return false;
  const blockText = block.textContent.replace(ZWSP_RE, "");
  let text = String(generated || "").trim();
  if (!text) return false;
  const beforeChar = blockText.slice(0, run.caret).slice(-1);
  const afterChar = blockText.slice(run.caret).slice(0, 1);
  if (/[A-Za-z0-9]$/.test(beforeChar) && /^[A-Za-z0-9]/.test(text)) text = ` ${text}`;
  if (/[A-Za-z0-9]$/.test(text) && /^[A-Za-z0-9]/.test(afterChar)) text = `${text} `;
  // 空段落里的占位 <br> 会在续写前面留出一个空行，先拿掉；撤销时再用 originalHTML 放回去
  if (!blockText.trim()) block.innerHTML = "";
  const range = rangeAt(block, run.caret, run.caret);
  if (!range) return false;
  const span = document.createElement("span");
  span.className = "ai-continue-ins";
  span.textContent = text;
  range.insertNode(span);
  run.previewNode = span;
  run.generated = text;
  return true;
}

/* ------------------------------------------------------------------ */
/* 卡片                                                                */
/* ------------------------------------------------------------------ */

function bindGlobalListeners() {
  if (listenersBound) return;
  listenersBound = true;
  // capture 能收到 .wysiwyg / 编辑卡自己的滚动，卡片跟着块走
  window.addEventListener("scroll", () => positionCard(), true);
  window.addEventListener("resize", () => positionCard());
  document.addEventListener("keydown", onDocumentKey, true);
  document.addEventListener("mousedown", onDocumentMouseDown, true);
}

function ensureCard(variant) {
  clearCard();
  const card = document.createElement("div");
  card.className = "ai-status-card" + (variant ? ` is-${variant}` : "");
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", "AI 改写");
  document.body.appendChild(card);
  if (!session) return card;
  session.card = card;
  return card;
}

function clearCard() {
  if (session && session.card) {
    session.card.remove();
    session.card = null;
  }
}

function textBlock(card, text, extraClass) {
  const el = document.createElement("div");
  el.className = "ai-status-text" + (extraClass ? ` ${extraClass}` : "");
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.textContent = text;
  card.appendChild(el);
  return el;
}

function iconSlot(card, name) {
  const slot = document.createElement("span");
  slot.className = "ai-status-icon";
  slot.setAttribute("aria-hidden", "true");
  slot.innerHTML = ICON[name] || ICON.spark;
  card.appendChild(slot);
  return slot;
}

function showLoading(label = "正在工作…") {
  const card = ensureCard("loading");
  if (!card) return;
  const spinner = document.createElement("span");
  spinner.className = "ai-spinner";
  spinner.setAttribute("aria-hidden", "true");
  card.appendChild(spinner);
  textBlock(card, label);
  positionCard(true);
}

function showNoChange(text) {
  const card = ensureCard("nochange");
  if (!card) return;
  iconSlot(card, "spark");
  const snippet = text.length > 26 ? `${text.slice(0, 26)}…` : text;
  textBlock(card, `“${snippet}”无需修改。`);
  positionCard(true);
}

/** 结果卡片右侧的撤销 / 接受；改写和续写共用 */
function addResultActions(card) {
  const actions = document.createElement("span");
  actions.className = "ai-status-actions";
  card.appendChild(actions);
  const undo = document.createElement("button");
  undo.type = "button";
  undo.className = "ai-status-btn";
  undo.title = "撤销（Esc）";
  undo.setAttribute("aria-label", "撤销");
  undo.innerHTML = ICON.undo;
  undo.addEventListener("mousedown", (e) => e.preventDefault());
  undo.addEventListener("click", () => cancel());
  actions.appendChild(undo);
  const acceptBtn = document.createElement("button");
  acceptBtn.type = "button";
  acceptBtn.className = "ai-status-btn is-accept";
  acceptBtn.title = "接受（⌘/Ctrl + Enter）";
  acceptBtn.setAttribute("aria-label", "接受");
  acceptBtn.innerHTML = ICON.check;
  acceptBtn.addEventListener("mousedown", (e) => e.preventDefault());
  acceptBtn.addEventListener("click", () => accept());
  actions.appendChild(acceptBtn);
}

function showResult() {
  const card = ensureCard("result");
  if (!card) return;
  iconSlot(card, "spark");
  textBlock(card, "已优化所选内容的表达。");
  addResultActions(card);
  positionCard(false);
}

function showContinueResult() {
  const card = ensureCard("result");
  if (!card) return;
  iconSlot(card, "spark");
  const n = session ? session.generated.replace(/\s/g, "").length : 0;
  textBlock(card, n ? `已续写 ${n} 字。` : "已续写好了。");
  addResultActions(card);
  // 续写结果挂在块下方，不挡住正在接续的前文
  positionCard(true);
}

function showError(title, detail, opts = {}) {
  const card = ensureCard("error");
  if (!card) return;
  iconSlot(card, "warn");
  const body = document.createElement("div");
  body.className = "ai-status-body";
  const head = document.createElement("div");
  head.className = "ai-status-title";
  head.textContent = title;
  body.appendChild(head);
  if (detail) {
    const sub = document.createElement("div");
    sub.className = "ai-status-sub";
    sub.textContent = detail;
    body.appendChild(sub);
  }
  card.appendChild(body);
  const actions = document.createElement("span");
  actions.className = "ai-status-actions";
  card.appendChild(actions);
  if (opts.config) {
    const go = document.createElement("button");
    go.type = "button";
    go.className = "ai-status-link";
    go.textContent = "去设置";
    go.addEventListener("mousedown", (e) => e.preventDefault());
    go.addEventListener("click", () => {
      cancel();
      if (typeof hooks.openSettings === "function") hooks.openSettings();
    });
    actions.appendChild(go);
  } else {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "ai-status-link";
    retry.textContent = "重试";
    retry.addEventListener("mousedown", (e) => e.preventDefault());
    retry.addEventListener("click", () => {
      if (session) requestRewrite(session);
    });
    actions.appendChild(retry);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "ai-status-btn";
  close.title = "关闭";
  close.setAttribute("aria-label", "关闭");
  close.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
  close.addEventListener("mousedown", (e) => e.preventDefault());
  close.addEventListener("click", () => cancel());
  actions.appendChild(close);
  positionCard(true);
}

function showConfigNeeded() {
  const card = ensureCard("error");
  if (!card) return;
  iconSlot(card, "spark");
  const body = document.createElement("div");
  body.className = "ai-status-body";
  const head = document.createElement("div");
  head.className = "ai-status-title";
  head.textContent = "还没配置 AI";
  const sub = document.createElement("div");
  sub.className = "ai-status-sub";
  sub.textContent = "到设置里填一个 AI 接口的 Key（OpenAI 兼容或 Anthropic Messages），就能用「提升写作」和「续写」。";
  body.append(head, sub);
  card.appendChild(body);
  const actions = document.createElement("span");
  actions.className = "ai-status-actions";
  card.appendChild(actions);
  const go = document.createElement("button");
  go.type = "button";
  go.className = "ai-status-link";
  go.textContent = "去设置";
  go.addEventListener("mousedown", (e) => e.preventDefault());
  go.addEventListener("click", () => {
    cancel();
    if (typeof hooks.openSettings === "function") hooks.openSettings();
  });
  actions.appendChild(go);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "ai-status-btn";
  close.title = "关闭";
  close.setAttribute("aria-label", "关闭");
  close.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
  close.addEventListener("mousedown", (e) => e.preventDefault());
  close.addEventListener("click", () => cancel());
  actions.appendChild(close);
  positionCard(true);
}

/* ------------------------------------------------------------------ */
/* 位置                                                                */
/* ------------------------------------------------------------------ */

function positionCard(below) {
  if (!session || !session.card) return;
  const block = session.block;
  const card = session.card;
  if (!block || !block.isConnected) {
    card.style.display = "none";
    return;
  }
  card.style.display = "";
  const rect = block.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 12;
  const width = Math.max(260, Math.min(rect.width || 420, vw - margin * 2));
  const height = card.offsetHeight || 40;
  let left = rect.left;
  if (left + width > vw - margin) left = vw - width - margin;
  left = Math.max(margin, Math.min(left, vw - width - margin));
  const preferBelow = below == null ? card.dataset.place === "below" : !!below;
  const belowTop = rect.bottom + 8;
  const aboveTop = rect.top - height - 8;
  let top;
  if (preferBelow) {
    top = belowTop + height <= vh - margin ? belowTop : aboveTop;
  } else {
    top = aboveTop >= margin ? aboveTop : belowTop;
  }
  top = Math.max(margin, Math.min(top, vh - height - margin));
  card.dataset.place = preferBelow ? "below" : "above";
  card.style.width = `${Math.round(width)}px`;
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
}

/* ------------------------------------------------------------------ */
/* 接受 / 撤销                                                         */
/* ------------------------------------------------------------------ */

function accept() {
  if (!session) return;
  if (session.mode === "continue") {
    acceptContinue();
    return;
  }
  if (session.state !== "diff") return;
  const run = session;
  const improved = run.improved;
  const block = run.block;
  if (!block || !block.isConnected) {
    cancel({ restore: false });
    return;
  }
  // 先拆掉卡片和会话，后面的 sync 才会真的把正文写进 state
  clearCard();
  session = null;
  block.innerHTML = run.originalHTML;
  const range = rangeAt(block, run.start, run.end);
  let last = null;
  if (range && !range.collapsed) {
    range.deleteContents();
    const frag = document.createDocumentFragment();
    last = appendText(frag, improved, "");
    range.insertNode(frag);
    block.normalize();
  }
  hooks.root.focus({ preventScroll: true });
  if (last) {
    const after = document.createRange();
    try {
      after.setStartAfter(last);
      after.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(after);
    } catch (e) {
      /* 光标放不过去就留在编辑区里 */
    }
  }
  hooks.syncFromRich();
  hooks.commitHistory();
}

/** 续写接受：把预览 span 换成普通文字，光标停在续写结尾 */
function acceptContinue() {
  const run = session;
  if (!run || run.state !== "continue") return;
  const block = run.block;
  const node = run.previewNode;
  if (!block || !block.isConnected || !node || !node.isConnected) {
    cancel({ restore: false });
    return;
  }
  const text = run.generated;
  clearCard();
  session = null;
  const textNode = document.createTextNode(text);
  node.replaceWith(textNode);
  hooks.root.focus({ preventScroll: true });
  const after = document.createRange();
  try {
    after.setStartAfter(textNode);
    after.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(after);
  } catch (e) {
    /* 光标放不过去就留在编辑区里 */
  }
  hooks.syncFromRich();
  hooks.commitHistory();
}

/**
 * 撤销 / 取消：把块恢复成开始前的 HTML，不记历史。
 * 如果光标还在这一块里，把原来的选区也放回去。
 */
export function cancelAIPreview({ restore = true } = {}) {
  cancel({ restore });
}

function cancel({ restore = true } = {}) {
  const run = session;
  if (!run) return;
  if (run.controller) {
    try {
      run.controller.abort();
    } catch (e) {
      /* 已经结束了 */
    }
  }
  const pending =
    (run.mode === "continue" && run.state === "continue") || (run.mode !== "continue" && run.state === "diff");
  if (pending && restore && run.block && run.block.isConnected) {
    const block = run.block;
    const sel = window.getSelection();
    const wasInBlock =
      document.activeElement === hooks.root &&
      sel &&
      sel.rangeCount &&
      (block.contains(sel.anchorNode) || block === sel.anchorNode);
    block.innerHTML = run.originalHTML;
    if (wasInBlock) {
      const range =
        run.mode === "continue" ? rangeAt(block, run.caret, run.caret) : rangeAt(block, run.start, run.end);
      if (range) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  }
  clearCard();
  session = null;
}

/* ------------------------------------------------------------------ */
/* 键盘 / 点外面                                                       */
/* ------------------------------------------------------------------ */

function onDocumentKey(e) {
  if (!session) return;
  if (document.body.classList.contains("modal-open")) return;
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    cancel();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && (session.state === "diff" || session.state === "continue")) {
    e.preventDefault();
    e.stopPropagation();
    accept();
  }
}

function onDocumentMouseDown(e) {
  if (!session || !session.card) return;
  if (session.card.contains(e.target)) return;
  // 成功结果要明确选接受或撤销；「无需修改」和配置提示点空白处就收
  if (session.state === "nochange") cancel();
}
