/** 墨川 — 文本清理 */

/**
 * 小红书网页版把话题渲染成 `#话题[话题]#`，直接发布时平台认不出这个标签。
 * 这里还原成标准的 `#话题`，并把连在一起的话题用空格分开。
 *
 * 只处理话题标记和多余空白，不动行尾的双空格（Markdown 的换行语法）。
 */
export function normalizeXhsTags(text) {
  let out = String(text || "");

  if (out.includes("[话题]")) {
    // #话题[话题]#  →  #话题
    out = out.replace(/#([^#\n]{1,60}?)\[话题\]#/g, (m, name) => `#${name.trim()} `);
    // 没带 # 的漏网标记（极少见）
    out = out.replace(/([^\s#])\[话题\]#/g, "$1 ");
  }

  out = out.replace(/[ \t]{2,}(?=\S)/g, " ");
  out = out.replace(/#[ \t]+#/g, "# #");
  // 小红书有时会在末尾多留一个孤零零的 #
  out = out.replace(/(^|\s)#[ \t]*$/gm, "$1");
  // 只清掉空行里的空白，不碰行尾
  out = out.replace(/\n[ \t]+\n/g, "\n\n");

  return out.replace(/[ \t]+$/, "").trim();
}

/* ------------------------------------------------------------------ */
/* 字数统计（P1-13）                                                    */
/* ------------------------------------------------------------------ */

// 按字计的文字：汉字、日文假名，以及中文标点（全角符号、书名号、引号、破折号、省略号）
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、-〿！-／：-＠［-｀｛-･︰-﹏]/gu;
// 只在含中文的文字里才算的标点：“”‘’—…·（英文里也常见，单独出现时不计）
const CJK_SOFT_PUNCT = /[—―‘’“”…·]/g;
// 英文单词与数字串：can't、e-mail、3.14、1,000 都算一个
const LATIN_WORD = /\d+(?:,\d{3})+(?:\.\d+)?|[\p{L}\p{N}]+(?:['’._-][\p{L}\p{N}]+)*/gu;

/**
 * 统计一段纯文本的字数：中文按字计（含中文标点），英文单词和数字串按词计。
 * 传进来的应该是已经去掉 Markdown 符号的正文（见 app/word-stats.js）。
 * @returns {{cjk:number, latin:number, total:number}}
 */
export function wordStats(text) {
  let s = String(text || "");
  if (!s) return { cjk: 0, latin: 0, total: 0 };
  let cjk = 0;
  s = s.replace(CJK_CHAR, () => {
    cjk += 1;
    return " ";
  });
  if (cjk > 0) {
    s = s.replace(CJK_SOFT_PUNCT, () => {
      cjk += 1;
      return " ";
    });
  }
  const latin = (s.match(LATIN_WORD) || []).length;
  return { cjk, latin, total: cjk + latin };
}

/** 字数（中文按字、英文按词） */
export function countWords(text) {
  return wordStats(text).total;
}

/** 阅读时长（分钟）：中文 400 字/分钟，英文 200 词/分钟；有字时至少 1 分钟 */
export function readingMinutes(stats) {
  const s = stats || { cjk: 0, latin: 0 };
  if (!s.cjk && !s.latin) return 0;
  return Math.max(1, Math.round(s.cjk / 400 + s.latin / 200));
}

/** 3560 → "3,560" */
export function formatCount(n) {
  return Number(n || 0).toLocaleString("en-US");
}

/* ------------------------------------------------------------------ */
/* 时间（UI-51，规范见 docs/UI-SPEC.md §4）                              */
/* ------------------------------------------------------------------ */

function toDate(ts) {
  if (ts == null || ts === "") return null;
  const d = ts instanceof Date ? new Date(ts.getTime()) : new Date(typeof ts === "string" && /^\d+$/.test(ts) ? Number(ts) : ts);
  return Number.isNaN(d.getTime()) ? null : d;
}

const pad2 = (n) => String(n).padStart(2, "0");

/** 13:05（24 小时制，补零） */
export function formatClock(ts) {
  const d = toDate(ts);
  return d ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : "";
}

/** 当天 0 点的时间戳 */
function dayStart(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * 界面上的时间统一写法（不用相对时间，也不用 ISO；诊断文本除外）：
 *   今天 13:35 · 昨天 13:35 · 11 月 29 日 · 2025 年 11 月 29 日
 * @param {number|string|Date} ts
 * @param {{ time?: boolean|"always", now?: number|Date }} [opts]
 *   time：true（默认）今天 / 昨天带时刻，更早的只写日期；"always" 更早的也带时刻（历史版本、推送记录）；
 *         false 一律不带时刻（「今天」「昨天」「11 月 29 日」）
 *   now：「现在」，测试用
 * @returns {string} 无效时间返回空字符串
 */
export function formatWhen(ts, { time = true, now = Date.now() } = {}) {
  const d = toDate(ts);
  if (!d) return "";
  const nowDate = toDate(now) || new Date();
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const today = dayStart(nowDate);
  const day = dayStart(d);
  // 用日历日比较，不按 24 小时算（夏令时那天也不会错）
  const yesterday = dayStart(new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1));
  if (day === today) return time ? `今天 ${clock}` : "今天";
  if (day === yesterday) return time ? `昨天 ${clock}` : "昨天";
  const date =
    d.getFullYear() === nowDate.getFullYear()
      ? `${d.getMonth() + 1} 月 ${d.getDate()} 日`
      : `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return time === "always" ? `${date} ${clock}` : date;
}

/* ------------------------------------------------------------------ */
/* 没起标题时的兜底名（UI-46，术语见 docs/UI-SPEC.md §5）                 */
/* ------------------------------------------------------------------ */

const UNTITLED = {
  article: "未命名文稿",
  photo: "未命名图文",
  collect: "未命名素材"
};

/**
 * 没起标题时显示的名字：长文「未命名文稿」、图文「未命名图文」、素材「未命名素材」。
 * 只用来显示（列表、标签页标题、文件名、推送记录），不要回写进标题输入框或推到平台。
 * @param {"article"|"photo"|"collect"|string} [kind]  也认 "doc" / "record" / "material" 这些别名；不认识的按长文
 */
export function untitledLabel(kind = "article") {
  const k = String(kind || "").toLowerCase();
  if (k === "photo" || k === "image" || k === "note") return UNTITLED.photo;
  if (k === "collect" || k === "record" || k === "material" || k === "clip") return UNTITLED.collect;
  return UNTITLED.article;
}

/**
 * 标题有字就用标题（去掉首尾空白），没有就用兜底名。
 * @param {string} title
 * @param {string} [kind] 同 untitledLabel
 */
export function titleOr(title, kind = "article") {
  const t = String(title == null ? "" : title).trim();
  return t || untitledLabel(kind);
}

/* ------------------------------------------------------------------ */
/* 中英文混排加空格（UI-60）                                             */
/* ------------------------------------------------------------------ */

// 汉字、假名（不含中文标点：标点和英文之间不加空格）
const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";
// 网址、行内代码、Markdown 链接地址：里面一个字都不动
const PROTECTED = new RegExp(
  [
    "`[^`\\n]*`", // `code`
    "\\]\\([^)\\s]*\\)", // ](url)
    `(?:https?:\\/\\/|www\\.)[^\\s<>"'\`${CJK}，。；：！？、）】」』》]+`, // 裸网址，遇到中文或中文标点就算结束
    "[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+" // 邮箱
  ].join("|"),
  "gu"
);
const CJK_THEN_LATIN = new RegExp(`([${CJK}])([A-Za-z0-9@#$])`, "gu");
const LATIN_THEN_CJK = new RegExp(`([A-Za-z0-9%])([${CJK}])`, "gu");
const CJK_ONE = new RegExp(`[${CJK}]`, "u");

function spaceSegment(s) {
  return s.replace(CJK_THEN_LATIN, "$1 $2").replace(LATIN_THEN_CJK, "$1 $2");
}

/**
 * 中文和英文字母、数字之间补一个空格：「推到X」→「推到 X」、「共3篇」→「共 3 篇」、「50%的」→「50% 的」。
 * 已经有空格的不重复加；网址、邮箱、`行内代码`、Markdown 链接地址里面不动（网址和中文挨着时在两边补空格）。
 * 中文标点和英文之间不加。只用于界面文案，不要拿去改用户正文。
 * @param {string} str
 * @returns {string}
 */
export function joinCjk(str) {
  const s = String(str == null ? "" : str);
  if (!s) return s;
  let out = "";
  let last = 0;
  PROTECTED.lastIndex = 0;
  for (let m = PROTECTED.exec(s); m; m = PROTECTED.exec(s)) {
    if (!m[0]) {
      PROTECTED.lastIndex += 1;
      continue;
    }
    out += spaceSegment(s.slice(last, m.index));
    // 受保护片段和两边的中文之间补空格（行内代码、链接地址除外：它们两边本来就是符号）
    const piece = m[0];
    const bare = !piece.startsWith("`") && !piece.startsWith("](");
    const before = Array.from(out.slice(-2)).pop() || "";
    if (bare && before && CJK_ONE.test(before)) out += " ";
    out += piece;
    last = m.index + piece.length;
    const after = Array.from(s.slice(last, last + 2))[0] || "";
    if (bare && after && CJK_ONE.test(after)) out += " ";
  }
  out += spaceSegment(s.slice(last));
  return out;
}

/* ------------------------------------------------------------------ */
/* HTML 转义（拼 innerHTML 用；以前散在各页面里各写一份）                 */
/* ------------------------------------------------------------------ */

/** 转义 & < > "：可以放进文本，也可以放进双引号属性。null / undefined 当空串 */
export function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 在 escapeHtml 的基础上再转单引号：单引号属性也安全 */
export function escapeAttr(text) {
  return escapeHtml(text).replace(/'/g, "&#39;");
}

/**
 * 只转 & < >：只能放进文本节点，不能放进属性。
 * 和原来各页面里的写法逐字一致（null 会变成字符串 "null"），所以没有并进 escapeHtml。
 */
export function escapeHtmlText(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
