/**
 * 墨川 — 观猹（猹馆）发布限制
 *
 * 观猹图文混排（长文）的发布要求：
 *   - 正文 500–20000 字。观猹的「字」按显示宽度算：中文 / 全角 / emoji 算 2，拉丁字符算 1，
 *     最后除以 2 向上取整（和站点前端 string-width / 2 的口径一致）。
 *     也就是 500 个汉字 ≈ 500 字；1000 个拉丁字母 ≈ 500 字。
 *   - 正文里至少 1 张图片，最多 30 张。
 *   - 标题必填，输入框按 32 字限（后端校验 64）；这里按 32 字控制。
 *
 * 普通模式（图文）没有 500 字门槛：标题 + 正文 + 附图（最多 18 张），可以单独发图或文字。
 */

export const WATCHA_MIXED_MIN_WORDS = 500;
export const WATCHA_MIXED_MAX_WORDS = 20000;
export const WATCHA_MIXED_MIN_IMAGES = 1;
export const WATCHA_MIXED_MAX_IMAGES = 30;
export const WATCHA_NORMAL_MAX_IMAGES = 18;
export const WATCHA_TITLE_MAX = 32;

/** 平台列表里的固定说明（不满足条件时会在后面接具体原因） */
export const WATCHA_MIXED_REQUIREMENT = "观猹图文混排需正文 500–20000 字、至少 1 张正文图（最多 30 张）";

const ANSI_RE =
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

const ZERO_WIDTH_RE = /^[\p{Mark}\p{Format}\p{Control}]$/u;
const EMOJI_RE =
  (() => {
    try {
      return new RegExp("^\\p{RGI_Emoji}$", "v");
    } catch (e) {
      return null;
    }
  })();
const PICTO_RE = /\p{Extended_Pictographic}/u;

let graphemeSegmenter = null;
try {
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
  }
} catch (e) {
  graphemeSegmenter = null;
}

function graphemes(text) {
  const s = String(text || "");
  if (!s) return [];
  if (graphemeSegmenter) {
    const out = [];
    for (const part of graphemeSegmenter.segment(s)) out.push(part.segment);
    return out;
  }
  return Array.from(s);
}

/** 东亚宽字符（CJK、假名、韩文、全角符号等）：按 2 宽算 */
function isWideCodePoint(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1b000 && cp <= 0x1b001) ||
    (cp >= 0x1f200 && cp <= 0x1f251) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** 与观猹前端一致：每个字素按显示宽度算（宽字符 / emoji 2，其余 1，组合符 / 控制符 0） */
export function watchaTextWidth(text) {
  const src = String(text == null ? "" : text).replace(ANSI_RE, "");
  let width = 0;
  for (const g of graphemes(src)) {
    if (!g) continue;
    if ((EMOJI_RE && EMOJI_RE.test(g)) || PICTO_RE.test(g)) {
      width += 2;
      continue;
    }
    if (ZERO_WIDTH_RE.test(g)) continue;
    const cp = g.codePointAt(0);
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

/** 观猹「字数」：显示宽度 ÷ 2 向上取整（500 个汉字 = 500 字；1000 个英文字母 = 500 字） */
export function watchaWordCount(text) {
  return Math.ceil(watchaTextWidth(text) / 2);
}

/**
 * 长文推到观猹图文混排前的前置检查。
 * @param {{text?: string, imageCount?: number}} input
 * @returns {{ok: boolean, words: number, images: number, reason: string}}
 */
export function watchaMixedGate({ text = "", imageCount = 0 } = {}) {
  const words = watchaWordCount(text);
  const images = Math.max(0, Math.floor(Number(imageCount) || 0));
  let reason = "";
  if (words < WATCHA_MIXED_MIN_WORDS) {
    reason = `正文不足 ${WATCHA_MIXED_MIN_WORDS} 字（当前 ${words} 字）`;
  } else if (words > WATCHA_MIXED_MAX_WORDS) {
    reason = `正文超过 ${WATCHA_MIXED_MAX_WORDS} 字（当前 ${words} 字）`;
  } else if (images < WATCHA_MIXED_MIN_IMAGES) {
    reason = "正文里至少要有 1 张图片";
  } else if (images > WATCHA_MIXED_MAX_IMAGES) {
    reason = `正文图片最多 ${WATCHA_MIXED_MAX_IMAGES} 张（当前 ${images} 张）`;
  }
  return { ok: !reason, words, images, reason };
}

/** 平台列表里的说明文案：满足条件报当前字数/图片数，不满足时报原因 */
export function watchaMixedListNote(gate) {
  const g = gate || watchaMixedGate({});
  const base = WATCHA_MIXED_REQUIREMENT;
  if (g.ok) return `${base}；当前 ${g.words} 字、${g.images} 张图`;
  return `${base}；${g.reason}，暂不能选择`;
}
