/**
 * 墨川 — 顶栏字数、阅读时长、选区字数（P1-13）
 *
 * 口径：正文取 pipeline 的 inspectLinks(markdown).text（已经去掉 Markdown 符号和链接地址），
 * 图片整段先剔掉（alt 和 inkstream-img:id 都不算），再用 shared/text.js 的 wordStats 数：
 * 中文按字（含中文标点），英文单词和数字串按词。
 *
 * 选区：编辑区 / 源码框里有文字选区时，顶栏临时显示「已选 128 / 3,560 字」，selectionchange 用 rAF 节流。
 * 块选中态（P1-1）可以派发 document 事件 `inkstream:selection-words`，detail 给 {count} / {text} / {markdown}，
 * 传 null 或空 detail 表示取消，顶栏就显示同一个数字。
 */

import { inspectLinks } from "./pipeline.js";
import { wordStats, readingMinutes, formatCount, countWords } from "../shared/text.js";

const IMAGE_MD = /!\[[^\]]*\]\([^)]*\)/g;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

let ctx = null;
let docTotal = 0;
let docTitle = "";
let selectionWords = null; // 选区字数；null = 没有选区
let externalWords = null; // 块选中态传进来的字数
let raf = 0;

/** Markdown → 用来数字数的纯文本 */
export function plainTextOf(markdown) {
  const src = String(markdown || "").replace(IMAGE_MD, " ");
  try {
    return inspectLinks(src).text || "";
  } catch (_) {
    return src;
  }
}

/** 代码部分（围栏代码块 + 行内代码）的纯文本，只给悬停提示用 */
function codeTextOf(markdown) {
  const parts = [];
  let fence = null;
  String(markdown || "")
    .split("\n")
    .forEach((line) => {
      const m = line.match(FENCE);
      if (fence) {
        if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.replace(FENCE, "").trim()) fence = null;
        else parts.push(line);
        return;
      }
      if (m) {
        fence = m[1];
        return;
      }
      line.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, code) => {
        parts.push(code);
        return "";
      });
    });
  return parts.join("\n");
}

/** 整篇统计：{ words, cjk, latin, minutes, code } */
export function docStats(markdown) {
  const stats = wordStats(plainTextOf(markdown));
  return {
    words: stats.total,
    cjk: stats.cjk,
    latin: stats.latin,
    minutes: readingMinutes(stats),
    code: countWords(codeTextOf(markdown))
  };
}

/** 一段 Markdown（源码选区、块选中的内容）的字数 */
export function markdownWords(markdown) {
  return countWords(plainTextOf(markdown));
}

function paint() {
  if (!ctx || !ctx.wordsEl) return;
  const picked = externalWords != null ? externalWords : selectionWords;
  if (picked != null) {
    ctx.wordsEl.textContent = `已选 ${formatCount(picked)} / ${formatCount(docTotal)} 字`;
    ctx.wordsEl.classList.add("is-selection");
  } else {
    ctx.wordsEl.textContent = `${formatCount(docTotal)} 字`;
    ctx.wordsEl.classList.remove("is-selection");
  }
  ctx.wordsEl.title = docTitle;
}

/** render() 里调用：更新整篇字数和阅读时长 */
export function updateDocStats(markdown) {
  if (!ctx) return;
  const s = docStats(markdown);
  docTotal = s.words;
  docTitle = [
    `字数口径：中文按字（含中文标点），英文单词和数字按词；`,
    `不算 Markdown 符号、链接地址和图片。`,
    s.code ? `其中代码 ${formatCount(s.code)} 字。` : "",
    `\n阅读时长按中文 400 字/分钟、英文 200 词/分钟估算。`,
    `\n和公众号后台的字数口径不同，仅供参考。`
  ].join("");
  if (ctx.readEl) {
    ctx.readEl.textContent = s.minutes ? `约 ${s.minutes} 分钟` : "约 0 分钟";
    ctx.readEl.title = "阅读时长：中文 400 字/分钟、英文 200 词/分钟";
  }
  paint();
}

function measureSelection() {
  raf = 0;
  if (!ctx) return;
  let next = null;
  if (ctx.isRich()) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      if (ctx.rich.contains(range.commonAncestorContainer)) {
        const text = sel.toString();
        if (text.trim()) next = countWords(text);
      }
    }
  } else {
    const ta = ctx.textarea;
    if (ta && document.activeElement === ta && ta.selectionEnd > ta.selectionStart) {
      next = markdownWords(ta.value.slice(ta.selectionStart, ta.selectionEnd));
    }
  }
  if (next === selectionWords) return;
  selectionWords = next;
  paint();
}

function scheduleSelection() {
  if (raf) return;
  raf = requestAnimationFrame(measureSelection);
}

/**
 * @param {{wordsEl:HTMLElement, readEl?:HTMLElement, rich:HTMLElement, textarea:HTMLTextAreaElement, isRich:()=>boolean}} options
 */
export function initWordStats(options) {
  ctx = options;
  document.addEventListener("selectionchange", scheduleSelection);
  if (ctx.textarea) {
    ["select", "keyup", "mouseup", "blur", "input"].forEach((type) => ctx.textarea.addEventListener(type, scheduleSelection));
  }
  document.addEventListener("inkstream:selection-words", (e) => {
    const d = e.detail;
    if (!d) externalWords = null;
    else if (typeof d.count === "number") externalWords = d.count;
    else if (typeof d.markdown === "string") externalWords = markdownWords(d.markdown);
    else if (typeof d.text === "string") externalWords = countWords(d.text);
    else externalWords = null;
    paint();
  });
}
