/**
 * 墨川 — 剪贴板：粘进来、复制出去（P0-9 / P1-2）
 *
 * 粘贴（富文本编辑区）按顺序判断，命中一个就不往下走：
 *   1. 光标在代码块里：只取纯文本，原样插进 code，不认 Markdown、不插 <br>
 *   2. 有选区（同一块内）且剪贴板是一个网址：选中的文字变成链接，文字不变
 *   3. 纯文本粘贴（⌥⇧⌘V / Ctrl+Shift+V）：一行一段，不认 Markdown，不读 HTML
 *   4. 有 text/html：墨川自己复制的直接用 text/plain 里的 Markdown（并补图）；
 *      别处来的按白名单清洗成和编辑区同构的 DOM → markdownFromEditor → 插入
 *   5. 纯文本像 Markdown：按 Markdown 插入
 *   6. TSV（Excel / Numbers）：生成表格；光标在单元格里时按位置填格
 *   7. 其他多行纯文本：每个非空行一段
 * 每次粘贴算一步撤销（前后各 commitHistory 一次）。
 *
 * 复制 / 剪切（富文本编辑区）：text/plain 是 Markdown，text/html 是带主题内联样式的克隆，
 * 根元素带 data-inkstream 标记；图片是 dataURL，粘到另一篇文稿时按 id 补回 images。
 *
 * 不请求任何第三方地址：网页图片一律不下载（DOMParser 解析出来的文档是惰性的，不会加载图片）。
 */

import { editorHtmlFromMarkdown, markdownFromEditor } from "./richtext.js";

const OWN_ATTR = "data-inkstream";

/* ------------------------------------------------------------------ */
/* 纯函数：网址、TSV、Markdown 识别                                     */
/* ------------------------------------------------------------------ */

function normalizeNewlines(text) {
  return String(text || "").replace(/\r\n?/g, "\n");
}

/** 剪贴板文字是不是「一个网址」：是就返回可用的 href，不是返回 "" */
export function singleUrl(text, validate) {
  const t = String(text || "").trim();
  if (!t || /\s/.test(t)) return "";
  if (!/^(https?:\/\/\S+|mailto:[^\s@]+@\S+|www\.[^\s.]+\.\S+)$/i.test(t)) return "";
  if (/^https?:\/\/$/i.test(t)) return "";
  const href = /^www\./i.test(t) ? "https://" + t : t;
  return typeof validate === "function" ? validate(href) || "" : href;
}

/**
 * 解析 TSV（Excel / Numbers 复制出来的格式）。不是表格返回 null。
 * Excel 会给含换行、制表符、引号的格子加双引号（里面的 " 写成 ""），这里一并处理。
 */
export function parseTsv(text, { minRows = 2 } = {}) {
  const t = normalizeNewlines(text).replace(/\n+$/, "");
  if (!t.includes("\t")) return null;
  const rows = splitTsv(t) || t.split("\n").map((line) => line.split("\t"));
  if (rows.length < minRows) return null;
  const width = rows[0].length;
  if (width < 2) return null;
  if (rows.some((r) => r.length !== width)) return null;
  return rows.map((r) => r.map((c) => c.replace(/\n+/g, " ").trim()));
}

function splitTsv(t) {
  const rows = [];
  let row = [];
  let cell = "";
  let i = 0;
  let quoted = false;
  let fresh = true;
  while (i < t.length) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        // 收尾引号后面只能是分隔符或结尾，否则不是 Excel 的引号格式，退回按行切
        if (i < t.length && t[i] !== "\t" && t[i] !== "\n") return null;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (fresh && ch === '"') {
      quoted = true;
      fresh = false;
      i += 1;
      continue;
    }
    fresh = false;
    if (ch === "\t") {
      row.push(cell);
      cell = "";
      fresh = true;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      fresh = true;
    } else {
      cell += ch;
    }
    i += 1;
  }
  if (quoted) return null;
  row.push(cell);
  rows.push(row);
  return rows;
}

/** TSV 行 → Markdown 表格（首行作表头）；走 markdownFromEditor，转义和编辑区完全一致 */
export function tsvToMarkdown(rows) {
  if (!rows || !rows.length) return "";
  const box = document.createElement("div");
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  rows.forEach((row, r) => {
    const tr = document.createElement("tr");
    row.forEach((value) => {
      const cell = document.createElement(r === 0 ? "th" : "td");
      cell.textContent = value;
      tr.appendChild(cell);
    });
    (r === 0 ? thead : tbody).appendChild(tr);
  });
  table.append(thead, tbody);
  box.appendChild(table);
  return markdownFromEditor(box, [], "internal");
}

const MD_HEAD = /^\s{0,3}#{1,6}\s+\S/;
const MD_BULLET = /^\s{0,3}[-*+]\s+\S/;
const MD_ORDERED = /^\s{0,3}\d{1,9}[.)]\s+\S/;
const MD_QUOTE = /^\s{0,3}>(\s|$)/;
const MD_TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const CODE_LINE = [
  /[;{}]\s*$/,
  /^\s*(import|export|from|def|class|function|const|let|var|return|if|elif|else|for|while|try|catch|public|private|protected|package|using|namespace|fn|func|struct|impl|echo|cd|npm|npx|yarn|pnpm|git|sudo|brew|pip3?|python3?|node|curl|docker|kubectl)\b/,
  /^\s*(\/\/|\/\*|\*\/|<!--|#include|#!\/|@\w+)/,
  /^\s*[\w.$[\]]+\s*(=|\+=|-=|:=)\s*\S/,
  /^\s*[\w.$]+\(.*\)\s*;?\s*$/,
  /=>/
];

/**
 * 粘进来的纯文本像不像 Markdown。
 * 单行不算（图片例外）；只有一行以 # 开头、没有别的标记也不算；
 * 看起来是代码（「# 注释」「x = 1」「import …」占多数）不算。
 */
export function looksLikeMarkdown(text) {
  const t = normalizeNewlines(text);
  if (/!\[[^\]\n]*\]\([^)\s]+[^)\n]*\)/.test(t)) return true;
  const lines = t.split("\n").filter((l) => l.trim());
  if (lines.length < 2) return false;
  if (/(^|\n)\s{0,3}(```|~~~)/.test(t)) return true;
  if (lines.some((l) => MD_TABLE_SEP.test(l) && l.includes("|")) && lines.some((l) => l.includes("|") && !MD_TABLE_SEP.test(l))) {
    return true;
  }
  let heads = 0;
  let bullets = 0;
  let ordered = 0;
  let quotes = 0;
  let codeLines = 0;
  let other = 0;
  for (const line of lines) {
    if (MD_HEAD.test(line)) heads += 1;
    else if (MD_BULLET.test(line)) bullets += 1;
    else if (MD_ORDERED.test(line)) ordered += 1;
    else if (MD_QUOTE.test(line)) quotes += 1;
    else {
      other += 1;
      if (CODE_LINE.some((re) => re.test(line))) codeLines += 1;
    }
  }
  // 代码：一半以上的普通行像代码，就别把「# 注释」「- x」当成标题和列表
  if (codeLines && codeLines * 2 >= other) return false;
  if (bullets >= 2 || ordered >= 2 || quotes >= 2 || heads >= 2) return true;
  const inlineMarks =
    (/\[[^\]\n]+\]\((?:https?:|mailto:)[^)\s]+\)/.test(t) ? 1 : 0) + (/(\*\*|__)(?=\S)[^\n]*?\S\1/.test(t) ? 1 : 0);
  return heads + bullets + ordered + quotes + inlineMarks >= 2;
}

/** 剪贴板里的文件该不该按「插图」处理：Excel / Numbers / Word 会同时放一张截图，有正文时按正文粘 */
export function clipboardWantsImages(dt) {
  if (!dt) return false;
  const files = [...(dt.files || [])].filter((f) => (f.type || "").startsWith("image/"));
  if (!files.length) return false;
  const html = dt.getData("text/html") || "";
  if (!html) {
    // 只有文件名之类的纯文本（访达里复制图片）也按图片
    const text = dt.getData("text/plain") || "";
    return !parseTsv(text);
  }
  if (/<table[\s>]/i.test(html)) return false;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const text = (doc.body ? doc.body.textContent : "").replace(/[\s\u00a0\u200b\ufeff]+/g, "");
  return !text;
}

/** 剪贴板 HTML 是不是墨川自己复制的 */
export function isOwnClipboard(html) {
  return new RegExp(`<[^>]+\\s${OWN_ATTR}(=|\\s|>)`, "i").test(String(html || ""));
}

/* ------------------------------------------------------------------ */
/* HTML 白名单清洗：别处复制来的 HTML → 和编辑区同构的 DOM               */
/* ------------------------------------------------------------------ */

const SKIP = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "IFRAME", "OBJECT", "EMBED", "TEMPLATE", "HEAD", "META", "LINK", "TITLE",
  "BUTTON", "INPUT", "SELECT", "TEXTAREA", "OPTION", "CANVAS", "VIDEO", "AUDIO", "SOURCE", "TRACK", "SVG",
  "MATH", "MAP", "AREA", "DIALOG", "RT", "RP"
]);

const BLOCKS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BODY", "CAPTION", "CENTER", "DD", "DETAILS", "DIV", "DL", "DT",
  "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HGROUP",
  "HR", "LEGEND", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "TBODY", "TD", "TFOOT",
  "TH", "THEAD", "TR", "UL"
]);

const ORDERED_MARK = /^\(?[0-9a-zA-Z一二三四五六七八九十]{1,4}[.)、．）]/;

function tagOf(el) {
  return String(el.tagName || "").toUpperCase();
}

function styleOf(el) {
  return el.getAttribute ? el.getAttribute("style") || "" : "";
}

function isHidden(el) {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
  return /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(styleOf(el));
}

function isWordIgnore(el) {
  return /mso-list\s*:\s*ignore/i.test(styleOf(el));
}

function isWordListPara(el) {
  const tag = tagOf(el);
  if (tag !== "P" && tag !== "DIV" && !/^H[1-6]$/.test(tag)) return false;
  return /MsoListParagraph/i.test(el.getAttribute("class") || "") || /mso-list\s*:\s*l\d+/i.test(styleOf(el));
}

function isPreLike(el) {
  // VS Code 等代码编辑器：外层 div 带 white-space: pre（Google Docs 的 pre-wrap 不算）
  return /white-space\s*:\s*pre\s*(;|$|!)/i.test(styleOf(el));
}

function hasText(el) {
  return !!(el.textContent || "").replace(/[\s\u00a0\u200b\ufeff]+/g, "") || !!(el.querySelector && el.querySelector("img"));
}

/** 哪些元素里面套着块（行内元素里包块的，按块容器拍平处理） */
function blockHolders(body) {
  const set = new Set();
  const all = body.querySelectorAll("*");
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const n = all[i];
    if ((set.has(n) || BLOCKS.has(tagOf(n))) && n.parentElement) set.add(n.parentElement);
  }
  return set;
}

/** 代码文字：保留空白；<br> 和块边界都算换行 */
function codeText(el) {
  let out = "";
  const walk = (node) => {
    for (const c of node.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) {
        out += c.nodeValue;
        continue;
      }
      if (c.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = tagOf(c);
      if (tag === "BR") {
        out += "\n";
        continue;
      }
      if (SKIP.has(tag) || isHidden(c)) continue;
      const block = BLOCKS.has(tag);
      if (block && out && !out.endsWith("\n")) out += "\n";
      walk(c);
      if (block && out && !out.endsWith("\n")) out += "\n";
    }
  };
  walk(el);
  return out.replace(/\u00a0/g, " ").replace(/[\u200b\ufeff]/g, "").replace(/\n+$/, "");
}

function codeLang(el) {
  const pick = (node) => {
    if (!node || !node.getAttribute) return "";
    const data = node.getAttribute("data-lang") || node.getAttribute("data-language") || node.getAttribute("lang") || "";
    if (/^[\w+#.-]{1,20}$/.test(data)) return data.toLowerCase();
    const m = (node.getAttribute("class") || "").match(/(?:^|\s)(?:language|lang)-([\w+#.-]{1,20})/i);
    return m ? m[1].toLowerCase() : "";
  };
  return pick(el) || pick(el.querySelector && el.querySelector("code"));
}

/** 外链地址：只认 http(s) / mailto / tel；相对地址拿不到来源页面，直接去掉链接 */
function linkHref(a, validate) {
  const raw = String(a.getAttribute("href") || "").trim();
  if (!/^(https?:\/\/|mailto:|tel:)/i.test(raw)) return "";
  if (typeof validate === "function") return validate(raw) || "";
  return /\s/.test(raw) ? "" : raw;
}

function newImageId(i) {
  return `img_${Date.now().toString(36)}_p${i}_${Math.random().toString(36).slice(2, 6)}`;
}

const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,/i;

/**
 * 清洗剪贴板 HTML。返回：
 *   root      和编辑区同构的 DOM（P / H1–H6 / UL / OL / LI / BLOCKQUOTE / PRE>CODE / TABLE / HR + 行内格式）
 *   dropped   没带过来的网页图片数（http 图床、file:// 等）
 *   images    剪贴板里自带的 dataURL 图片（已生成 id，调用方决定是否并入文稿）
 */
export function cleanHtml(html, { validateHref } = {}) {
  const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
  const body = doc.body;
  const out = document.createElement("div");
  const stats = { dropped: 0, images: [] };
  if (!body) return { root: out, ...stats };
  const holders = blockHolders(body);
  const mk = (tag) => document.createElement(tag);

  /* ---------- 行内 ---------- */

  function addSep(target) {
    const last = target.lastChild;
    if (!last || (last.nodeType === Node.ELEMENT_NODE && tagOf(last) === "BR")) return;
    if (!hasText(target)) return;
    target.appendChild(mk("br"));
  }

  function inlineImage(img, target) {
    const src = img.getAttribute("src") || "";
    // 懒加载图片（公众号的 data-src）src 只是占位图，算网页图片
    const lazy = img.getAttribute("data-src") || img.getAttribute("data-original");
    if (!lazy && DATA_IMAGE.test(src)) {
      // 几百字节的 dataURL 多半是表情、占位点，不当图片
      if (src.length < 400) return;
      const alt = String(img.getAttribute("alt") || "").replace(/[[\]\n]/g, " ").trim();
      const id = newImageId(stats.images.length);
      const filename = alt || `paste-${stats.images.length + 1}`;
      stats.images.push({ id, filename, path: filename, dataUrl: src });
      const el = mk("img");
      el.setAttribute("src", src);
      el.setAttribute("data-img-id", id);
      el.setAttribute("alt", alt);
      target.appendChild(el);
      return;
    }
    if (src || lazy) stats.dropped += 1;
  }

  function marksFor(el, tag, marks) {
    const style = styleOf(el);
    const want = [];
    const weightNormal = /font-weight\s*:\s*(normal|lighter|[1-5]00)\b/i.test(style);
    const bold =
      ((tag === "B" || tag === "STRONG") && !weightNormal) || /font-weight\s*:\s*(bold|bolder|[6-9]00)\b/i.test(style);
    const italic = tag === "EM" || tag === "I" || /font-style\s*:\s*(italic|oblique)/i.test(style);
    const strike = tag === "S" || tag === "DEL" || tag === "STRIKE" || /text-decoration[^;]*line-through/i.test(style);
    const under = tag === "U" || tag === "INS" || /text-decoration[^;]*underline/i.test(style);
    if (bold && !marks.bold && !marks.noBold) want.push(["strong", "bold"]);
    if (italic && !marks.italic) want.push(["em", "italic"]);
    if (strike && !marks.strike) want.push(["del", "strike"]);
    if (under && !marks.under && !marks.link) want.push(["u", "under"]);
    return want;
  }

  function inlineChildren(src, target, marks) {
    for (const c of [...src.childNodes]) inlineNode(c, target, marks);
  }

  function inlineNode(n, target, marks) {
    if (n.nodeType === Node.TEXT_NODE) {
      const text = n.nodeValue.replace(/[\u200b\ufeff]/g, "").replace(/[ \t\n\r\f]+/g, " ");
      if (text) target.appendChild(document.createTextNode(text));
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const tag = tagOf(n);
    if (SKIP.has(tag) || isHidden(n) || isWordIgnore(n)) return;
    if (tag === "BR") {
      target.appendChild(mk("br"));
      return;
    }
    if (tag === "IMG") {
      inlineImage(n, target);
      return;
    }
    if (tag === "A") {
      const href = marks.link ? "" : linkHref(n, validateHref);
      if (!href) {
        inlineChildren(n, target, marks);
        return;
      }
      const a = mk("a");
      a.setAttribute("href", href);
      target.appendChild(a);
      inlineChildren(n, a, { ...marks, link: true });
      return;
    }
    if ((tag === "CODE" || tag === "KBD" || tag === "SAMP" || tag === "TT") && !marks.code) {
      const text = (n.textContent || "").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ");
      if (!text.trim()) {
        if (text) target.appendChild(document.createTextNode(" "));
        return;
      }
      const code = mk("code");
      code.textContent = text;
      target.appendChild(code);
      return;
    }
    if (tag === "UL" || tag === "OL" || tag === "TABLE" || tag === "TR") {
      // 行内语境（标题、单元格、列表项正文）里碰到的列表 / 表格：拍成几行文字
      const rows = tag === "TABLE" ? [...n.querySelectorAll("tr")] : tag === "TR" ? [n] : [...n.children];
      rows.forEach((row) => {
        addSep(target);
        inlineChildren(row, target, marks);
      });
      return;
    }
    if (BLOCKS.has(tag)) {
      addSep(target);
      if (tag === "PRE" || isPreLike(n)) {
        const text = codeText(n);
        text.split("\n").forEach((line, i) => {
          if (i) target.appendChild(mk("br"));
          if (line) target.appendChild(document.createTextNode(line));
        });
      } else {
        inlineChildren(n, target, marks);
      }
      addSep(target);
      return;
    }
    let host = target;
    const next = { ...marks };
    for (const [wrapTag, key] of marksFor(n, tag, marks)) {
      const w = mk(wrapTag);
      host.appendChild(w);
      host = w;
      next[key] = true;
    }
    inlineChildren(n, host, next);
  }

  /* ---------- 块 ---------- */

  function freshState(container) {
    return { container, para: null, wordList: null };
  }

  function ensurePara(st) {
    if (!st.para) {
      st.para = mk("p");
      st.container.appendChild(st.para);
    }
    st.wordList = null;
    return st.para;
  }

  function flush(st) {
    st.para = null;
  }

  function startBlock(st) {
    flush(st);
    st.wordList = null;
  }

  function buildLi(src) {
    const li = mk("li");
    const box = [...src.querySelectorAll('input[type="checkbox" i]')].find((cb) => cb.closest("li") === src);
    if (box) li.setAttribute("data-checked", box.checked || box.hasAttribute("checked") ? "true" : "false");
    liChildren(src, li);
    return li;
  }

  function liChildren(src, li) {
    for (const c of [...src.childNodes]) {
      if (c.nodeType === Node.ELEMENT_NODE) {
        const tag = tagOf(c);
        if (SKIP.has(tag) || isHidden(c)) continue;
        if (tag === "UL" || tag === "OL") {
          const sub = buildList(c);
          if (sub.children.length) li.appendChild(sub);
          continue;
        }
        if (BLOCKS.has(tag) && tag !== "PRE" && tag !== "TABLE" && !isPreLike(c)) {
          addSep(li);
          liChildren(c, li);
          continue;
        }
      }
      inlineNode(c, li, {});
    }
  }

  function buildList(src) {
    const list = mk(tagOf(src) === "OL" ? "ol" : "ul");
    const start = parseInt(src.getAttribute("start"), 10);
    if (list.tagName === "OL" && start > 1) list.setAttribute("start", String(start));
    for (const c of [...src.childNodes]) {
      if (c.nodeType === Node.ELEMENT_NODE) {
        const tag = tagOf(c);
        if (SKIP.has(tag) || isHidden(c)) continue;
        if (tag === "LI") {
          list.appendChild(buildLi(c));
          continue;
        }
        if (tag === "UL" || tag === "OL") {
          // <ul><li>a</li><ul>…</ul></ul>：不规范但常见，挂到上一项下面
          let last = list.lastElementChild;
          if (!last) list.appendChild((last = mk("li")));
          const sub = buildList(c);
          if (sub.children.length) last.appendChild(sub);
          continue;
        }
      } else if (c.nodeType === Node.TEXT_NODE && !c.nodeValue.trim()) {
        continue;
      }
      let last = list.lastElementChild;
      if (!last) list.appendChild((last = mk("li")));
      inlineNode(c, last, {});
    }
    return list;
  }

  function buildTable(src, st) {
    const rows = [...(src.rows || [])].filter((tr) => tr.cells && tr.cells.length);
    const width = rows.reduce((m, tr) => Math.max(m, tr.cells.length), 0);
    // 排版用的表格（单列 / 单格，公众号、邮件常见）：当成普通容器拍平
    if (!rows.length || width < 2) {
      walkBlock(src, st);
      startBlock(st);
      return;
    }
    const table = mk("table");
    const thead = mk("thead");
    const tbody = mk("tbody");
    rows.forEach((tr, r) => {
      const row = mk("tr");
      [...tr.cells].forEach((cell) => {
        const c = mk(r === 0 ? "th" : "td");
        inlineChildren(cell, c, { noBold: r === 0 });
        row.appendChild(c);
      });
      (r === 0 ? thead : tbody).appendChild(row);
    });
    table.append(thead);
    if (tbody.children.length) table.append(tbody);
    st.container.appendChild(table);
  }

  function codeBlock(src, st) {
    const text = codeText(src);
    if (!text.trim()) return;
    const pre = mk("pre");
    const lang = codeLang(src);
    if (lang) pre.setAttribute("data-lang", lang);
    const code = mk("code");
    if (lang) code.className = `language-${lang}`;
    code.textContent = text;
    pre.appendChild(code);
    st.container.appendChild(pre);
  }

  function wordListItem(p, st) {
    flush(st);
    const style = styleOf(p);
    const level = Math.min(9, Math.max(1, parseInt((style.match(/level(\d+)/i) || [])[1], 10) || 1));
    const ignore = [...p.querySelectorAll("span")].find(isWordIgnore);
    const marker = ignore ? ignore.textContent.replace(/[\s\u00a0]+/g, "") : "";
    const want = ORDERED_MARK.test(marker) ? "OL" : "UL";
    const li = mk("li");
    inlineChildren(p, li, {});
    const wl = st.wordList || (st.wordList = { stack: [] });
    const stack = wl.stack;
    if (stack.length > level) stack.length = level;
    if (stack.length === level && stack[level - 1].tagName !== want) stack.length = level - 1;
    while (stack.length < level) {
      const list = mk(want.toLowerCase());
      if (!stack.length) {
        st.container.appendChild(list);
      } else {
        const parent = stack[stack.length - 1];
        let last = parent.lastElementChild;
        if (!last) parent.appendChild((last = mk("li")));
        last.appendChild(list);
      }
      stack.push(list);
    }
    stack[level - 1].appendChild(li);
  }

  function walkBlock(src, st) {
    for (const c of [...src.childNodes]) visit(c, st);
  }

  function visit(n, st) {
    if (n.nodeType === Node.TEXT_NODE) {
      if (!n.nodeValue.replace(/[\s\u200b\ufeff]+/g, "")) {
        if (st.para && n.nodeValue) st.para.appendChild(document.createTextNode(" "));
        return;
      }
      inlineNode(n, ensurePara(st), {});
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const tag = tagOf(n);
    if (SKIP.has(tag) || isHidden(n) || isWordIgnore(n)) return;

    if (tag === "BR") {
      const p = st.para;
      if (!p || !hasText(p)) return;
      const last = p.lastChild;
      // 连着两个 <br>：分段
      if (last && last.nodeType === Node.ELEMENT_NODE && tagOf(last) === "BR") {
        last.remove();
        flush(st);
      } else {
        p.appendChild(mk("br"));
      }
      return;
    }
    if (tag === "IMG") {
      inlineImage(n, ensurePara(st));
      return;
    }
    if (isWordListPara(n)) {
      wordListItem(n, st);
      return;
    }
    if (/^H[1-6]$/.test(tag)) {
      startBlock(st);
      const h = mk(tag.toLowerCase());
      inlineChildren(n, h, { noBold: true });
      if (hasText(h)) st.container.appendChild(h);
      return;
    }
    if (tag === "UL" || tag === "OL") {
      startBlock(st);
      const list = buildList(n);
      if (list.children.length) st.container.appendChild(list);
      return;
    }
    if (tag === "PRE" || (BLOCKS.has(tag) && isPreLike(n)) || (holders.has(n) && isPreLike(n))) {
      startBlock(st);
      codeBlock(n, st);
      return;
    }
    if (tag === "BLOCKQUOTE") {
      startBlock(st);
      const bq = mk("blockquote");
      const inner = freshState(bq);
      walkBlock(n, inner);
      if (hasText(bq)) st.container.appendChild(bq);
      return;
    }
    if (tag === "TABLE") {
      startBlock(st);
      buildTable(n, st);
      return;
    }
    if (tag === "HR") {
      startBlock(st);
      st.container.appendChild(mk("hr"));
      return;
    }
    if (BLOCKS.has(tag) || holders.has(n)) {
      // 普通块（p / div / section …）和包着块的行内元素：拍平，里面的行内内容各自成段
      startBlock(st);
      walkBlock(n, st);
      startBlock(st);
      return;
    }
    inlineNode(n, ensurePara(st), {});
  }

  walkBlock(body, freshState(out));
  tidy(out);
  return { root: out, ...stats };
}

/** 收尾：去掉空的格式壳、空列表项、空段落，相邻同类列表并成一个（否则存成松散列表） */
function tidy(root) {
  const all = [...root.querySelectorAll("strong, em, u, del, a, code")].reverse();
  for (const el of all) {
    if (!el.textContent && !el.querySelector("img")) el.remove();
  }
  [...root.querySelectorAll("li")].reverse().forEach((li) => {
    if (!hasText(li)) li.remove();
  });
  [...root.querySelectorAll("ul, ol")].reverse().forEach((list) => {
    if (!list.children.length) list.remove();
  });
  [...root.querySelectorAll("p")].forEach((p) => {
    if (!hasText(p)) p.remove();
  });
  mergeAdjacentLists(root);
}

function mergeAdjacentLists(scope) {
  const lists = [...scope.querySelectorAll("ul, ol")];
  const after = (el) => {
    let next = el.nextSibling;
    while (next && next.nodeType === Node.TEXT_NODE && !next.nodeValue.trim()) next = next.nextSibling;
    return next;
  };
  for (const list of lists) {
    if (!scope.contains(list)) continue;
    let next = after(list);
    while (next && next.nodeType === Node.ELEMENT_NODE && next.tagName === list.tagName) {
      list.append(...next.childNodes);
      next.remove();
      next = after(list);
    }
  }
}

/** 清洗结果有没有结构：只有段落和换行的，按纯文本的规则走 */
function isTrivial(root) {
  if (root.querySelector("img")) return false;
  return [...root.querySelectorAll("*")].every((el) => el.tagName === "P" || el.tagName === "BR");
}

/** HTML → Markdown（源码模式粘贴、调试用） */
export function htmlToMarkdown(html, { images = [], validateHref } = {}) {
  const res = cleanHtml(html, { validateHref });
  const markdown = markdownFromEditor(res.root, [...images, ...res.images], "internal");
  return { markdown, dropped: res.dropped, images: res.images, root: res.root };
}

/** 墨川复制出来的 HTML 里，按 id 找回图片数据（只认 dataURL） */
export function imagesFromOwnHtml(html, markdown, have) {
  const known = new Set((have || []).map((img) => img.id));
  const need = new Set();
  const re = /inkstream-img:([^)\s"'>]+)/g;
  let m;
  while ((m = re.exec(String(markdown || "")))) if (!known.has(m[1])) need.add(m[1]);
  if (!need.size) return [];
  const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
  const out = [];
  doc.querySelectorAll("img[data-img-id]").forEach((img) => {
    const id = img.getAttribute("data-img-id");
    if (!need.has(id)) return;
    const src = img.getAttribute("src") || "";
    if (!DATA_IMAGE.test(src)) return;
    need.delete(id);
    const name = img.getAttribute("data-img-name") || img.getAttribute("alt") || id;
    out.push({ id, filename: name, path: img.getAttribute("data-img-path") || name, dataUrl: src });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* 编辑区接入                                                          */
/* ------------------------------------------------------------------ */

const TEXT_BLOCK = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "TD", "TH", "DIV", "FIGURE"]);
const MERGE_INTO = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "DIV", "FIGURE"]);

function blankFrag(frag) {
  const text = (frag.textContent || "").replace(/[\s\u00a0\u200b\ufeff]+/g, "");
  return !text && !(frag.querySelector && frag.querySelector("img, hr, table, pre"));
}

/** 光标在块里的哪一侧是空的：before = 块开头到光标；否则光标到块末尾 */
function sideBlank(block, node, offset, before) {
  const r = document.createRange();
  try {
    if (before) {
      r.setStart(block, 0);
      r.setEnd(node, offset);
    } else {
      r.setStart(node, offset);
      r.setEnd(block, block.childNodes.length);
    }
  } catch (e) {
    return false;
  }
  return blankFrag(r.cloneContents());
}

function inlineKids(p) {
  const kids = [...p.childNodes];
  while (kids.length) {
    const last = kids[kids.length - 1];
    if (last.nodeType === Node.ELEMENT_NODE && last.tagName === "BR") kids.pop();
    else break;
  }
  return kids;
}

function isBlankEl(el) {
  return !(el.textContent || "").replace(/[\s\u00a0\u200b\ufeff]+/g, "") && !el.querySelector("img, hr, table, pre");
}

/**
 * 创建剪贴板控制器。ctx 由 app.js 递进来：
 *   root() / source()              富文本编辑区、源码 textarea
 *   isRich()                       当前是不是富文本模式
 *   images() / addImages(list)     当前文稿图片；补图时 push 进去并标 imagesDirty
 *   blockOf(node)                  光标所在的块（app.js 的同名函数）
 *   applyTagStyle(el) / styleTree(el)   套主题内联样式
 *   placeCaretEnd(el)
 *   safeLinkHref(raw)              链接校验
 *   syncFromRich() / commitHistory()
 *   insertSource(text)             源码模式在光标处插入（自带撤销记录）
 *   toast(text)
 *   selectedBlocks?()              可选：块选中态（P1-1）下选中的块，复制 / 剪切时优先用它
 *   afterCutBlocks?(blocks)        可选：块选中态剪切后的收尾（清掉选中态等）
 */
export function createClipboard(ctx) {
  let plainUntil = 0;

  const root = () => ctx.root();
  const images = () => ctx.images() || [];
  const validate = (raw) => (typeof ctx.safeLinkHref === "function" ? ctx.safeLinkHref(raw) : raw);

  function takePlain() {
    const on = Date.now() < plainUntil;
    plainUntil = 0;
    return on;
  }

  /** keydown（捕获阶段）：记下「接下来这次粘贴是纯文本」，300ms 内有效 */
  function onKeydown(e) {
    if (e.code !== "KeyV" && String(e.key || "").toLowerCase() !== "v") return;
    if (!e.shiftKey || !(e.metaKey || e.ctrlKey)) return;
    plainUntil = Date.now() + 300;
  }

  function currentRange() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    return root().contains(range.startContainer) && root().contains(range.endContainer) ? range : null;
  }

  function setCaret(target) {
    if (!target) return;
    const sel = window.getSelection();
    const r = document.createRange();
    if (target.after) {
      if (!target.after.isConnected) return;
      r.setStartAfter(target.after);
    } else {
      let host = target.endOf;
      if (!host || !host.isConnected) return;
      for (;;) {
        const tag = host.tagName;
        if (tag === "UL" || tag === "OL") {
          const li = host.lastElementChild;
          if (!li) break;
          host = li;
          const nested = [...li.children].reverse().find((c) => c.tagName === "UL" || c.tagName === "OL");
          if (nested) {
            host = nested;
            continue;
          }
          break;
        }
        if (tag === "BLOCKQUOTE" && host.lastElementChild) {
          host = host.lastElementChild;
          continue;
        }
        if (tag === "TABLE") {
          const cells = host.querySelectorAll("td, th");
          if (cells.length) host = cells[cells.length - 1];
          break;
        }
        if (tag === "PRE") {
          host = host.querySelector("code") || host;
          break;
        }
        break;
      }
      if (host.tagName === "HR") {
        // 分隔线收尾：后面补一个空段落接着写
        let next = host.nextElementSibling;
        if (!next) {
          next = document.createElement("p");
          next.innerHTML = "<br>";
          ctx.applyTagStyle(next);
          host.after(next);
        }
        host = next;
      }
      r.selectNodeContents(host);
      r.collapse(false);
    }
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    const el = target.after ? target.after.parentElement : target.endOf;
    if (el && el.isConnected && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
  }

  /** 先删掉选区：同一块内直接删，跨块交给浏览器（会把首尾两块并起来） */
  function clearSelection(range) {
    if (range.collapsed) return range;
    const a = ctx.blockOf(range.startContainer);
    const b = ctx.blockOf(range.endContainer);
    if (a && a === b) range.deleteContents();
    else document.execCommand("delete", false);
    return currentRange();
  }

  /* ---------- 插入块 ---------- */

  function placeInList(li, nodes) {
    const allPara = nodes.every((n) => n.tagName === "P" && !n.querySelector("img"));
    const single = nodes.length === 1 && (nodes[0].tagName === "UL" || nodes[0].tagName === "OL") ? nodes[0] : null;
    if (single || allPara) {
      const items = single
        ? [...single.children].filter((c) => c.tagName === "LI")
        : nodes.map((p) => {
            const item = document.createElement("li");
            item.append(...inlineKids(p));
            ctx.applyTagStyle(item);
            return item;
          });
      if (!items.length) return null;
      if (isBlankEl(li)) li.replaceWith(...items);
      else li.after(...items);
      return { caret: { endOf: items[items.length - 1] }, inserted: [] };
    }
    // 标题、段落、代码块等不能挂在 UL 下面：在列表项这里把列表断开，块插在中间
    let outer = li.parentElement;
    while (outer && outer.parentElement && outer.parentElement.tagName === "LI" && outer.parentElement.parentElement) {
      outer = outer.parentElement.parentElement;
    }
    const topLevel = outer === li.parentElement;
    const next = li.nextElementSibling;
    if (isBlankEl(li) && !li.querySelector("ul, ol")) li.remove();
    let rest = null;
    if (topLevel && next) {
      rest = outer.cloneNode(false);
      if (outer.tagName === "OL") {
        const start = (parseInt(outer.getAttribute("start"), 10) || 1) + [...outer.children].indexOf(next);
        if (start > 1) rest.setAttribute("start", String(start));
        else rest.removeAttribute("start");
      }
      const following = [];
      for (let s = next; s; s = s.nextElementSibling) following.push(s);
      rest.append(...following);
    }
    outer.after(...nodes, ...(rest ? [rest] : []));
    if (!outer.children.length) outer.remove();
    return { caret: { endOf: nodes[nodes.length - 1] }, inserted: nodes };
  }

  function placeAround(T, nodes, range) {
    const node = range.startContainer;
    const offset = range.startOffset;
    const headBlank = sideBlank(T, node, offset, true);
    const tailBlank = sideBlank(T, node, offset, false);
    const list = [...nodes];
    if (headBlank && tailBlank) {
      T.replaceWith(...list);
      return { caret: { endOf: list[list.length - 1] }, inserted: list };
    }
    let tail = null;
    if (!tailBlank) {
      const r = document.createRange();
      r.setStart(node, offset);
      r.setEnd(T, T.childNodes.length);
      const frag = r.extractContents();
      tail = T.cloneNode(false);
      tail.appendChild(frag);
    }
    let caret = null;
    if (!headBlank && list.length && list[0].tagName === "P" && MERGE_INTO.has(T.tagName) && !list[0].querySelector("img")) {
      const kids = inlineKids(list.shift());
      if (kids.length) {
        T.append(...kids);
        caret = { after: kids[kids.length - 1] };
      }
    }
    if (tail && list.length && list[list.length - 1].tagName === "P" && tail.tagName === "P" && !list[list.length - 1].querySelector("img")) {
      const kids = inlineKids(list.pop());
      if (kids.length) {
        tail.prepend(...kids);
        caret = { after: kids[kids.length - 1] };
      }
    }
    const after = [...list, ...(tail ? [tail] : [])];
    if (headBlank) T.replaceWith(...after);
    else if (after.length) T.after(...after);
    if (list.length && !(caret && caret.after && tail && tail.contains(caret.after))) {
      caret = { endOf: list[list.length - 1] };
    }
    return { caret: caret || { endOf: T }, inserted: list };
  }

  /** 把一组块插到光标处：空块直接替换；光标在中间就把块断开；列表项、单元格里另有规则 */
  function placeBlocks(nodes) {
    if (!nodes.length) return;
    const host = root();
    let range = currentRange();
    if (range) range = clearSelection(range);
    let T = range ? ctx.blockOf(range.startContainer) : null;
    if (T && !host.contains(T)) T = null;
    let result;
    if (!T) {
      if (range && range.startContainer === host) {
        const ref = host.childNodes[range.startOffset] || null;
        nodes.forEach((n) => host.insertBefore(n, ref));
      } else {
        host.append(...nodes);
      }
      result = { caret: { endOf: nodes[nodes.length - 1] }, inserted: nodes };
    } else if (T.closest("td, th") && host.contains(T.closest("table"))) {
      T.closest("table").after(...nodes);
      result = { caret: { endOf: nodes[nodes.length - 1] }, inserted: nodes };
    } else if (T.tagName === "LI") {
      result = placeInList(T, nodes);
    } else if (!MERGE_INTO.has(T.tagName)) {
      T.after(...nodes);
      result = { caret: { endOf: nodes[nodes.length - 1] }, inserted: nodes };
    } else {
      result = placeAround(T, nodes, range);
    }
    if (!result) return;
    const ins = result.inserted.filter((n) => n.isConnected);
    if (ins.length) {
      const first = ins[0];
      const prev = first.previousElementSibling;
      if (prev && (first.tagName === "UL" || first.tagName === "OL") && prev.tagName === first.tagName) {
        prev.append(...first.childNodes);
        first.remove();
        if (result.caret.endOf === first) result.caret = { endOf: prev };
      }
      const last = ins[ins.length - 1];
      const next = last.isConnected ? last.nextElementSibling : null;
      if (next && (last.tagName === "UL" || last.tagName === "OL") && next.tagName === last.tagName) {
        const tailItem = last.lastElementChild;
        last.append(...next.childNodes);
        next.remove();
        if (tailItem && result.caret.endOf === last) result.caret = { endOf: tailItem };
      }
    }
    setCaret(result.caret);
  }

  /** 单段内容：插在光标处（行内），保留里面的加粗、链接等 */
  function placeInline(kids) {
    let range = currentRange();
    if (!range) return false;
    range = clearSelection(range);
    if (!range) return false;
    const T = ctx.blockOf(range.startContainer);
    if (!T || !TEXT_BLOCK.has(T.tagName)) return false;
    if (isBlankEl(T)) {
      // 空块里的占位 <br> 先拿掉，否则粘进来的文字后面多一个换行
      [...T.childNodes].forEach((c) => {
        if (c.nodeType === Node.ELEMENT_NODE && c.tagName === "BR") c.remove();
      });
      range = document.createRange();
      range.selectNodeContents(T);
      range.collapse(false);
    }
    const frag = document.createDocumentFragment();
    frag.append(...kids);
    const last = kids[kids.length - 1];
    range.insertNode(frag);
    setCaret({ after: last });
    return true;
  }

  function nodesFromMarkdown(markdown) {
    const box = document.createElement("div");
    box.innerHTML = editorHtmlFromMarkdown(markdown, images());
    const nodes = [];
    for (const n of [...box.childNodes]) {
      if (n.nodeType === Node.ELEMENT_NODE) nodes.push(n);
      else if (n.nodeType === Node.TEXT_NODE && n.nodeValue.trim()) {
        const p = document.createElement("p");
        p.textContent = n.nodeValue.trim();
        nodes.push(p);
      }
    }
    nodes.forEach((n) => ctx.styleTree(n));
    return nodes;
  }

  /** Markdown → 编辑区块，插到光标处；只有一段文字时按行内插入 */
  function insertMarkdown(markdown) {
    const nodes = nodesFromMarkdown(markdown);
    if (!nodes.length) return false;
    if (nodes.length === 1 && nodes[0].tagName === "P" && !nodes[0].querySelector("img")) {
      const kids = inlineKids(nodes[0]);
      if (kids.length && placeInline(kids)) return true;
    }
    placeBlocks(nodes);
    return true;
  }

  function insertPlainLines(text) {
    const lines = normalizeNewlines(text)
      .split("\n")
      .map((l) => l.replace(/[\u200b\ufeff]/g, ""))
      .filter((l) => l.trim());
    if (!lines.length) return false;
    const range = currentRange();
    const T = range ? ctx.blockOf(range.startContainer) : null;
    if (lines.length === 1 || (T && (T.tagName === "TD" || T.tagName === "TH"))) {
      if (placeInline([document.createTextNode(lines.join(" "))])) return true;
    }
    const nodes = lines.map((line) => {
      const p = document.createElement("p");
      p.textContent = line;
      ctx.applyTagStyle(p);
      return p;
    });
    placeBlocks(nodes);
    return true;
  }

  function insertCode(range, text) {
    range.deleteContents();
    const node = document.createTextNode(normalizeNewlines(text));
    range.insertNode(node);
    // 代码末尾是换行时，浏览器要再垫一个换行才显示得出最后的空行
    const pre = node.parentElement && node.parentElement.closest("pre");
    const code = pre ? pre.querySelector("code") || pre : null;
    if (code && /\n$/.test(node.nodeValue) && code.lastChild === node) node.nodeValue += "\n";
    const r = document.createRange();
    r.setStart(node, /\n\n$/.test(node.nodeValue) && code && code.lastChild === node ? node.nodeValue.length - 1 : node.nodeValue.length);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function fillCells(cell, rows) {
    const table = cell.closest("table");
    if (!table) return;
    const allRows = [...table.rows];
    const r0 = allRows.indexOf(cell.parentElement);
    const c0 = [...cell.parentElement.cells].indexOf(cell);
    const width = allRows.reduce((m, tr) => Math.max(m, tr.cells.length), 0);
    let last = cell;
    rows.forEach((row, i) => {
      let tr = allRows[r0 + i];
      if (!tr) {
        // 行不够：在表尾补一行同宽的
        const body = table.tBodies[table.tBodies.length - 1] || table.appendChild(document.createElement("tbody"));
        tr = document.createElement("tr");
        for (let k = 0; k < width; k += 1) {
          const td = document.createElement("td");
          ctx.applyTagStyle(td);
          tr.appendChild(td);
        }
        ctx.applyTagStyle(tr);
        body.appendChild(tr);
        allRows.push(tr);
      }
      row.forEach((value, j) => {
        const td = tr.cells[c0 + j];
        if (!td) return;
        td.textContent = value;
        last = td;
      });
    });
    setCaret({ endOf: last });
  }

  function linkSelection(range, href) {
    const linkOf = (n) => {
      const el = n && n.nodeType === Node.TEXT_NODE ? n.parentElement : n;
      return el && el.closest ? el.closest("a") : null;
    };
    const a = linkOf(range.startContainer);
    if (a && root().contains(a) && a.contains(range.endContainer)) {
      a.setAttribute("href", href);
      ctx.applyTagStyle(a);
      return;
    }
    const block = ctx.blockOf(range.startContainer);
    document.execCommand("createLink", false, href);
    (block || root()).querySelectorAll("a[href]").forEach((el) => {
      if (el.getAttribute("href") === href) ctx.applyTagStyle(el);
    });
  }

  function addPastedImages(list) {
    const have = new Set(images().map((img) => img.id));
    const fresh = (list || []).filter((img) => img && img.id && !have.has(img.id));
    if (fresh.length) ctx.addImages(fresh);
  }

  function noteDropped(n) {
    if (n > 0) ctx.toast(`${n} 张网页图片没带过来，请另存后拖入`);
  }

  /** 一次粘贴 = 一步撤销 */
  function step(e, fn) {
    e.preventDefault();
    ctx.commitHistory();
    const changed = fn();
    if (changed === false) return;
    ctx.syncFromRich();
    ctx.commitHistory();
  }

  /* ---------- 富文本粘贴 ---------- */

  function onRichPaste(e) {
    const dt = e.clipboardData;
    if (!dt) return;
    const plain = takePlain();
    const range = currentRange();
    if (!range) return;
    const text = normalizeNewlines(dt.getData("text/plain") || "");
    const html = dt.getData("text/html") || "";

    // 1. 代码块里：原样插文字
    const startEl = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
    const endEl = range.endContainer.nodeType === Node.TEXT_NODE ? range.endContainer.parentElement : range.endContainer;
    const pre = startEl && startEl.closest ? startEl.closest("pre") : null;
    if (pre && root().contains(pre) && endEl && pre.contains(endEl)) {
      const code = text || (html ? codeText(new DOMParser().parseFromString(html, "text/html").body) : "");
      if (!code) return; // 只有图片：交给窗口级的粘贴图片
      step(e, () => insertCode(range, code));
      return;
    }

    // 剪贴板里是图片（截图、访达里复制的图片、网页上「复制图片」）：交给窗口级 onPaste 插图
    if (clipboardWantsImages(dt)) return;
    if (!text && !html) return;

    // 2. 选中文字 + 网址：变成链接
    if (!plain && !range.collapsed && ctx.blockOf(range.startContainer) === ctx.blockOf(range.endContainer)) {
      const href = singleUrl(text, validate);
      if (href && range.toString().trim()) {
        step(e, () => linkSelection(range, href));
        return;
      }
    }

    // 3. 纯文本粘贴
    if (plain) {
      // 墨川自己复制的，text/plain 是 Markdown 源码；纯文本粘贴要的是看到的文字
      const htmlText = () => codeText(new DOMParser().parseFromString(html, "text/html").body);
      const source = (html && (isOwnClipboard(html) || !text) ? htmlText() : "") || text;
      step(e, () => insertPlainLines(source));
      return;
    }

    // 光标在表格单元格里、剪贴板是一块表格：从当前格开始按位置填
    const cellBlock = ctx.blockOf(range.startContainer);
    const cell = cellBlock && cellBlock.closest ? cellBlock.closest("td, th") : null;
    if (cell && root().contains(cell)) {
      const rows = parseTsv(text, { minRows: 1 });
      if (rows) {
        step(e, () => {
          clearSelection(range);
          fillCells(cell, rows);
        });
        return;
      }
    }

    // 4. HTML
    if (html) {
      if (isOwnClipboard(html) && text.trim()) {
        step(e, () => {
          addPastedImages(imagesFromOwnHtml(html, text, images()));
          return insertMarkdown(text);
        });
        return;
      }
      const tsv = /<table[\s>]/i.test(html) ? parseTsv(text) : null;
      if (tsv) {
        step(e, () => insertMarkdown(tsvToMarkdown(tsv)));
        return;
      }
      const res = cleanHtml(html, { validateHref: validate });
      const empty = !hasText(res.root);
      if (empty && res.dropped && !text.trim()) {
        e.preventDefault();
        noteDropped(res.dropped);
        return;
      }
      const single = res.root.children.length === 1 ? res.root.firstElementChild : null;
      const markdownPre = single && single.tagName === "PRE" && !single.getAttribute("data-lang") && looksLikeMarkdown(text);
      const useHtml = !empty && !markdownPre && !(isTrivial(res.root) && text.trim());
      if (useHtml) {
        step(e, () => {
          addPastedImages(res.images);
          const markdown = markdownFromEditor(res.root, images(), "internal");
          return insertMarkdown(markdown);
        });
        noteDropped(res.dropped);
        return;
      }
      if (res.dropped) noteDropped(res.dropped);
    }

    if (!text) return;

    // 5. 像 Markdown
    if (looksLikeMarkdown(text)) {
      step(e, () => insertMarkdown(text));
      return;
    }

    // 6. TSV → 表格
    const rows = parseTsv(text);
    if (rows) {
      step(e, () => insertMarkdown(tsvToMarkdown(rows)));
      return;
    }

    // 7. 其他纯文本：一行一段
    step(e, () => insertPlainLines(text));
  }

  /* ---------- 源码模式粘贴 ---------- */

  function onSourcePaste(e) {
    const dt = e.clipboardData;
    if (!dt) return;
    takePlain();
    const html = dt.getData("text/html") || "";
    const text = normalizeNewlines(dt.getData("text/plain") || "");
    if (!html) return;
    if (isOwnClipboard(html)) {
      // 墨川复制的：text/plain 就是 Markdown，浏览器照常粘；只把另一篇文稿的图片补进来
      const found = imagesFromOwnHtml(html, text, images());
      if (found.length) addPastedImages(found);
      return;
    }
    if (clipboardWantsImages(dt)) return;
    const ta = ctx.source();
    const before = ta ? ta.value.slice(0, ta.selectionStart) : "";
    const blockGap = () => (!before || /\n\n$/.test(before) ? "" : before.endsWith("\n") ? "\n" : "\n\n");
    const tsv = /<table[\s>]/i.test(html) ? parseTsv(text) : null;
    if (tsv) {
      e.preventDefault();
      ctx.insertSource(blockGap() + tsvToMarkdown(tsv) + "\n\n");
      return;
    }
    const res = htmlToMarkdown(html, { images: images(), validateHref: validate });
    const single = res.root.children.length === 1 ? res.root.firstElementChild : null;
    // 没有结构的纯文字、整段代码：浏览器原样粘纯文本更好
    if (!res.markdown.trim() || (isTrivial(res.root) && text.trim()) || (single && single.tagName === "PRE")) {
      if (res.dropped) noteDropped(res.dropped);
      return;
    }
    e.preventDefault();
    addPastedImages(res.images);
    const inlineOnly = single && single.tagName === "P";
    ctx.insertSource(inlineOnly ? res.markdown : blockGap() + res.markdown + "\n\n");
    noteDropped(res.dropped);
  }

  /* ---------- 复制 / 剪切 ---------- */

  function closestIn(node, selector) {
    const el = node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const hit = el && el.closest ? el.closest(selector) : null;
    return hit && root().contains(hit) ? hit : null;
  }

  /** 选区 → 和编辑区同构的容器（补上列表外壳等），null 表示交给浏览器 */
  function boxFromRange(range) {
    const host = root();
    const r = range.cloneRange();
    const startCell = closestIn(r.startContainer, "td, th");
    const endCell = closestIn(r.endContainer, "td, th");
    if (!(startCell && startCell === endCell)) {
      // 半截表格：按整个表格处理
      const st = closestIn(r.startContainer, "table");
      const et = closestIn(r.endContainer, "table");
      if (st) r.setStartBefore(st);
      if (et) r.setEndAfter(et);
    }
    const ca = r.commonAncestorContainer;
    const caEl = ca.nodeType === Node.ELEMENT_NODE ? ca : ca.parentElement;
    if (!caEl || !host.contains(caEl)) return null;
    const box = document.createElement("div");
    let node = r.cloneContents();
    const block = caEl === host ? null : ctx.blockOf(caEl);
    const inline =
      block &&
      TEXT_BLOCK.has(block.tagName) &&
      (block.tagName === "TD" ||
        block.tagName === "TH" ||
        !(sideBlank(block, r.startContainer, r.startOffset, true) && sideBlank(block, r.endContainer, r.endOffset, false)));
    if (inline) {
      // 一块里的一部分：按行内内容处理，补上外面的加粗、链接等
      for (let a = caEl; a && a !== block; a = a.parentElement) {
        const w = a.cloneNode(false);
        w.appendChild(node);
        node = w;
      }
      const p = document.createElement("p");
      p.appendChild(node);
      box.appendChild(p);
    } else {
      for (let a = caEl; a && a !== host; a = a.parentElement) {
        // 只选中子列表里的几项：到上一层列表项为止，别生出一个空的父项
        if (a !== caEl && a.tagName === "LI") break;
        const w = a.cloneNode(false);
        w.appendChild(node);
        node = w;
      }
      box.appendChild(node);
    }
    [...box.querySelectorAll("li")].reverse().forEach((li) => {
      if (!hasText(li) && !li.querySelector("ul, ol")) li.remove();
    });
    [...box.querySelectorAll("ul, ol")].reverse().forEach((list) => {
      if (!list.children.length) list.remove();
    });
    return box;
  }

  function boxFromBlocks(blocks) {
    const box = document.createElement("div");
    const list = [...blocks].filter((b) => b && b.isConnected);
    // 文档顺序；列表项要补上外壳
    list.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    let shell = null;
    for (const b of list) {
      if (list.some((o) => o !== b && o.contains(b))) continue;
      if (b.tagName === "LI") {
        const parent = b.parentElement;
        if (!shell || shell.__src !== parent) {
          shell = parent.cloneNode(false);
          shell.__src = parent;
          box.appendChild(shell);
        }
        shell.appendChild(b.cloneNode(true));
        continue;
      }
      shell = null;
      box.appendChild(b.cloneNode(true));
    }
    return box;
  }

  function htmlForClipboard(box) {
    const wrap = document.createElement("div");
    wrap.setAttribute(OWN_ATTR, "1");
    const bodyStyle = root().getAttribute("style");
    if (bodyStyle) wrap.setAttribute("style", bodyStyle);
    const byId = new Map(images().map((img) => [img.id, img]));
    wrap.append(...[...box.childNodes].map((n) => n.cloneNode(true)));
    wrap.querySelectorAll("[data-ph]").forEach((el) => el.removeAttribute("data-ph"));
    wrap.querySelectorAll('a[title="双击编辑链接"]').forEach((el) => el.removeAttribute("title"));
    wrap.querySelectorAll("[contenteditable]").forEach((el) => el.removeAttribute("contenteditable"));
    wrap.querySelectorAll("img[data-img-id]").forEach((img) => {
      const hit = byId.get(img.getAttribute("data-img-id"));
      if (!hit) return;
      if (!img.getAttribute("src") && hit.dataUrl) img.setAttribute("src", hit.dataUrl);
      if (hit.filename) img.setAttribute("data-img-name", hit.filename);
      if (hit.path) img.setAttribute("data-img-path", hit.path);
    });
    return wrap.outerHTML;
  }

  /** 把一组块（或一个容器）写进剪贴板；块选中态（P1-1）也可以直接调用 */
  function writeBox(dt, box) {
    const markdown = markdownFromEditor(box, images(), "internal");
    if (!markdown.trim()) return false;
    dt.setData("text/plain", markdown);
    dt.setData("text/html", htmlForClipboard(box));
    return true;
  }

  function writeBlocks(dt, blocks) {
    return writeBox(dt, boxFromBlocks(blocks));
  }

  function handleCopy(e, cut) {
    if (!ctx.isRich() || !e.clipboardData) return;
    const host = root();
    const picked = typeof ctx.selectedBlocks === "function" ? ctx.selectedBlocks() || [] : [];
    if (picked.length) {
      if (!writeBlocks(e.clipboardData, picked)) return;
      e.preventDefault();
      if (cut) {
        ctx.commitHistory();
        picked.forEach((b) => b.isConnected && b.remove());
        host.querySelectorAll("ul, ol").forEach((l) => !l.children.length && l.remove());
        if (!host.firstElementChild) {
          host.innerHTML = "<p><br></p>";
          ctx.applyTagStyle(host.firstElementChild);
        }
        if (typeof ctx.afterCutBlocks === "function") ctx.afterCutBlocks(picked);
        ctx.syncFromRich();
        ctx.commitHistory();
      }
      return;
    }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return;
    // 代码块里的一段：浏览器原样复制就是代码本身
    const pre = closestIn(range.commonAncestorContainer, "pre");
    if (pre) return;
    const box = boxFromRange(range);
    if (!box || !writeBox(e.clipboardData, box)) return;
    e.preventDefault();
    if (cut) {
      ctx.commitHistory();
      clearSelection(range);
      if (!host.firstElementChild) {
        host.innerHTML = "<p><br></p>";
        ctx.applyTagStyle(host.firstElementChild);
        ctx.placeCaretEnd(host.firstElementChild);
      }
      ctx.syncFromRich();
      ctx.commitHistory();
    }
  }

  return {
    onRichPaste,
    onSourcePaste,
    onKeydown,
    onCopy: (e) => handleCopy(e, false),
    onCut: (e) => handleCopy(e, true),
    writeBlocks,
    insertMarkdown: (markdown) => {
      ctx.commitHistory();
      if (insertMarkdown(markdown)) {
        ctx.syncFromRich();
        ctx.commitHistory();
      }
    }
  };
}
