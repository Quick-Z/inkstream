/**
 * 墨川 — 长文拆卡 v0（#9）
 *
 * 长文 → 第一页封面 + 按内容分页的 360×480 卡片。
 *   - 遇到二级标题或 `---` 强制分页
 *   - 用 measureHtmlHeight 按块排版，放不下就移到下一页
 *   - 代码块 / 列表按行或按项续页
 *   - 段落、引用比一页还长时按句子续页（句子太长再按逗号、字数）；代码块 / 列表 / 表格按行、按项续页
 *   - 还拆不开的（单张图、标题等）：先排完、把超长的块都记下来，再用墨川自己的弹窗问一次「截断继续 / 取消拆卡」（UI-15）
 *   - 能调三样（UI-94，表单和出卡片同一套）：封面标题（默认取文稿标题，没有就取第一个一级标题）、署名、底色
 *   - 预览逐页做导流扫描：只在有命中的卡片下面提示，可以一键把本页网址替换成「（链接见原文）」；
 *     全部没问题时页脚汇总一句（UI-82）
 *   - 导出的纯文字页是 PNG，带图片的页是质量 0.9 的 JPEG
 *   - 采集来的稿子不允许拆卡
 *   - 外壳是 openModal（UI-17）；改过封面标题、署名或替换过网址还没导出时，点遮罩不关，Esc / × 先问一句（UI-13）
 *
 * openCardSplit(args) 现在返回 Promise（要先问「超长截断」）：→ { mask, close } | null
 */

import { buildSegments } from "./pipeline.js";
import { themeStyles } from "./themes.js";
import {
  renderHtmlToImage,
  measureHtmlHeight,
  blobToDataUrl,
  downloadBlob,
  CARD_FONT_STACK,
  CARD_SERIF_STACK
} from "./raster.js";
import { createPhotoDoc, openPhotoDoc, PHOTO_IMAGE_LIMIT, platformLimitsHtml } from "./photo-docs.js";
import { scanDrainage, scanSignature, LINK_PLACEHOLDER } from "../shared/drainage.js";
import { makeZip } from "../shared/zip.js";
import { safeFileName } from "./export.js";
import { pageToast } from "./delete-undo.js";
import { openModal } from "./push-dialog.js";
import { CARD_BACKGROUNDS, cardSegButtons } from "./card-dialog.js";
import { untitledLabel, escapeHtml } from "../shared/text.js";

const PAGE = { w: 360, h: 480, padX: 28, padTop: 30, padBottom: 36, footer: 18 };
const CONTENT_W = PAGE.w - PAGE.padX * 2;
const CONTENT_H = PAGE.h - PAGE.padTop - PAGE.padBottom - PAGE.footer;

/** 底色记在本机（和出卡片的比例、底色一样点了就存）；署名默认空、不记 */
const PREFS_KEY = "inkstream:split-prefs";

/** 长文页传进来的兜底标题（旧代码会把它当真标题印在封面上，UI-46） */
const UNTITLED_NAMES = new Set(["未命名文章", "未命名文稿", untitledLabel("article")]);

/** 超长块的叫法：问「截断继续」时说清是哪种内容 */
const BLOCK_NAME = {
  p: "段落",
  blockquote: "引用",
  pre: "代码块",
  ul: "列表",
  ol: "列表",
  table: "表格",
  img: "图片",
  h1: "标题",
  h2: "标题",
  h3: "标题",
  h4: "标题",
  h5: "标题",
  h6: "标题"
};

function readPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch (e) {
    return {};
  }
}

function writePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch (e) {
    /* 写不进去就下次用默认 */
  }
}

function bgColor(id) {
  return (CARD_BACKGROUNDS.find((b) => b.id === id) || CARD_BACKGROUNDS[0]).color;
}

function pad(n, width = 2) {
  return String(n).padStart(width, "0");
}

function parseBlock(html) {
  const doc = new DOMParser().parseFromString(`<div id="r">${html}</div>`, "text/html");
  const root = doc.getElementById("r");
  return root.firstElementChild;
}

function textOfHtml(html) {
  const doc = new DOMParser().parseFromString(`<div id="r">${html}</div>`, "text/html");
  const root = doc.getElementById("r");
  return (root.textContent || "").replace(/\s+/g, " ").trim();
}

/* ------------------------------------------------------------------ */
/* Markdown → 顶层块                                                   */
/* ------------------------------------------------------------------ */

function blocksFromMarkdown(markdown, images, themeId, theme) {
  const { segments } = buildSegments(markdown || "", images || [], themeId);
  const blocks = [];
  let pendingBreak = false;
  for (const seg of segments) {
    if (seg.type === "image") {
      const alt = escapeHtml(seg.alt || seg.image.filename || "");
      const w = Number(seg.image.width) || 0;
      const h = Number(seg.image.height) || 0;
      const sizeAttrs = w && h ? ` width="${w}" height="${h}"` : "";
      blocks.push({
        html: `<img src="${seg.image.dataUrl}" alt="${alt}"${sizeAttrs} style="${theme.img}">`,
        tag: "img",
        hasImage: true,
        forceBreak: pendingBreak
      });
      pendingBreak = false;
      continue;
    }
    const doc = new DOMParser().parseFromString(`<div id="r">${seg.html}</div>`, "text/html");
    const root = doc.getElementById("r");
    [...root.children].forEach((el) => {
      if (el.tagName === "HR") {
        pendingBreak = true;
        return;
      }
      const tag = el.tagName.toLowerCase();
      const forceBreak = pendingBreak || tag === "h2";
      pendingBreak = false;
      blocks.push({
        html: el.outerHTML,
        tag,
        hasImage: !!el.querySelector("img"),
        forceBreak
      });
    });
  }
  return blocks;
}

function measureContent(blocks, theme) {
  const html = `<div style="${theme.body}">${blocks.map((b) => b.html).join("\n")}</div>`;
  return measureHtmlHeight(html, CONTENT_W, "", {
    fontFamily: /serif/i.test(String(theme.body || "")) ? CARD_SERIF_STACK : CARD_FONT_STACK
  });
}

function fits(blocks, theme) {
  return measureContent(blocks, theme) <= CONTENT_H + 1;
}

/* ------------------------------------------------------------------ */
/* 超长块拆分                                                          */
/* ------------------------------------------------------------------ */

function preChunk(pre, lines) {
  const el = pre.cloneNode(true);
  const code = el.querySelector("code") || el;
  code.textContent = lines.join("\n");
  return el.outerHTML;
}

function listChunk(list, items, startIndex) {
  const el = list.cloneNode(false);
  if (el.tagName === "OL") {
    const base = Number(list.getAttribute("start")) || 1;
    if (startIndex > 0) el.setAttribute("start", String(base + startIndex));
  }
  items.forEach((item) => el.appendChild(item.cloneNode(true)));
  return el.outerHTML;
}

function tableChunk(table, rows, headHtml) {
  const el = table.cloneNode(false);
  if (headHtml) el.insertAdjacentHTML("beforeend", headHtml);
  const body = document.createElement("tbody");
  rows.forEach((row) => body.appendChild(row.cloneNode(true)));
  el.appendChild(body);
  return el.outerHTML;
}

/* 段落 / 引用：按句子续页 ------------------------------------------ */

/** 句末：。！？!?；; …… 和英文后面跟空格的句点，连同后面的右引号、右括号 */
const SENTENCE_END = /(?:[。！？!?；;…]+|\.(?=\s|$))[”’」』）)\]】"'》]*|\n+/g;
/** 句子还是太长时退一步：逗号、顿号、冒号 */
const CLAUSE_END = /[，,、：:]+[”’」』）)"']*/g;
/** 连逗号都没有的超长句：按这么多字一刀 */
const HARD_CHUNK = 24;

function cutsAfter(text, re, from, to) {
  const out = [];
  re.lastIndex = from;
  let m;
  while ((m = re.exec(text)) && m.index < to) {
    const end = m.index + m[0].length;
    if (end > from && end < to) out.push(end);
  }
  return out;
}

/** [from, to) 按切点切成小段 */
function spans(from, to, cuts) {
  const out = [];
  let a = from;
  for (const c of cuts) {
    if (c > a) out.push([a, c]);
    a = c;
  }
  if (to > a) out.push([a, to]);
  return out;
}

/** 文字偏移 → (文本节点, 节点内偏移) */
function textPoint(el, offset) {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = offset;
  let last = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const len = n.nodeValue.length;
    if (left <= len) return { node: n, offset: left };
    left -= len;
    last = n;
  }
  return last ? { node: last, offset: last.nodeValue.length } : { node: el, offset: el.childNodes.length };
}

/**
 * 段落里 [from, to) 这段文字连同它外面的加粗、链接等行内标签，包成和原块同样的标签。
 * Range.cloneContents 会把跨边界的行内标签补齐，所以 <strong> 切成两半也各自闭合。
 */
function textChunk(el, from, to) {
  const range = el.ownerDocument.createRange();
  const a = textPoint(el, from);
  const b = textPoint(el, to);
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const box = el.cloneNode(false);
  box.appendChild(range.cloneContents());
  return box.outerHTML;
}

/**
 * 把段落 / 引用的文字切成「一段放得进空白页」的小段：先按句子，句子太长再按逗号，最后按字数。
 * @returns {Array<[number, number]>}
 */
function textSpans(el, theme) {
  const text = el.textContent || "";
  const fitsAlone = ([a, b]) => fits([{ html: textChunk(el, a, b) }], theme);
  const out = [];
  for (const sentence of spans(0, text.length, cutsAfter(text, SENTENCE_END, 0, text.length))) {
    if (fitsAlone(sentence)) {
      out.push(sentence);
      continue;
    }
    for (const clause of spans(sentence[0], sentence[1], cutsAfter(text, CLAUSE_END, sentence[0], sentence[1]))) {
      if (fitsAlone(clause)) {
        out.push(clause);
        continue;
      }
      // 按字数切；英文尽量退到前面的空格，不把单词切成两半
      const hard = [];
      let at = clause[0];
      while (at + HARD_CHUNK < clause[1]) {
        let cut = at + HARD_CHUNK;
        const space = text.lastIndexOf(" ", cut);
        if (space > at + HARD_CHUNK / 2) cut = space + 1;
        hard.push(cut);
        at = cut;
      }
      out.push(...spans(clause[0], clause[1], hard));
    }
  }
  // 续页的开头别是空白
  return out
    .map(([a, b]) => {
      while (a < b && /\s/.test(text[a])) a += 1;
      return [a, b];
    })
    .filter(([a, b]) => b > a);
}

/**
 * 把一个放不进整页的块拆成若干块；拆不了且用户不同意截断时返回 null。
 * @param {{html:string, tag:string}} block
 * @param {(block)=>boolean} askTooLong
 */
function splitBlock(block, theme, askTooLong) {
  const el = parseBlock(block.html);
  if (!el) return [block];

  if (block.tag === "pre") {
    const code = el.querySelector("code") || el;
    const lines = String(code.textContent || "").replace(/\n$/, "").split("\n");
    if (lines.length <= 1) {
      return askTooLong(block) ? [block] : null;
    }
    const out = [];
    let start = 0;
    while (start < lines.length) {
      let end = start + 1;
      while (end <= lines.length) {
        const html = preChunk(el, lines.slice(start, end));
        if (fits([{ html }], theme)) end += 1;
        else break;
      }
      if (end === start + 1) {
        // 单行都放不下：剩下的全放这一页，交给 overflow 裁掉
        out.push({ html: preChunk(el, lines.slice(start)), tag: "pre", hasImage: false });
        break;
      }
      out.push({
        html: preChunk(el, lines.slice(start, end - 1)),
        tag: "pre",
        hasImage: false
      });
      start = end - 1;
    }
    return out;
  }

  if (block.tag === "ul" || block.tag === "ol") {
    const items = [...el.children].filter((n) => n.tagName === "LI");
    if (items.length <= 1) return askTooLong(block) ? [block] : null;
    const out = [];
    let start = 0;
    while (start < items.length) {
      let end = start + 1;
      while (end <= items.length) {
        const html = listChunk(el, items.slice(start, end), start);
        if (fits([{ html }], theme)) end += 1;
        else break;
      }
      if (end === start + 1) {
        out.push({
          html: listChunk(el, items.slice(start), start),
          tag: block.tag,
          hasImage: false
        });
        break;
      }
      out.push({
        html: listChunk(el, items.slice(start, end - 1), start),
        tag: block.tag,
        hasImage: false
      });
      start = end - 1;
    }
    return out;
  }

  if (block.tag === "table") {
    const head = el.querySelector("thead");
    const rows = [...el.querySelectorAll("tbody > tr")];
    if (!rows.length) return askTooLong(block) ? [block] : null;
    const out = [];
    const headHtml = head ? head.outerHTML : "";
    let start = 0;
    while (start < rows.length) {
      let end = start + 1;
      while (end <= rows.length) {
        const html = tableChunk(el, rows.slice(start, end), headHtml);
        if (fits([{ html }], theme)) end += 1;
        else break;
      }
      if (end === start + 1) {
        out.push({ html: tableChunk(el, rows.slice(start), headHtml), tag: "table", hasImage: false });
        break;
      }
      out.push({
        html: tableChunk(el, rows.slice(start, end - 1), headHtml),
        tag: "table",
        hasImage: false
      });
      start = end - 1;
    }
    return out;
  }

  return askTooLong(block) ? [block] : null;
}

/* ------------------------------------------------------------------ */
/* 分页                                                                */
/* ------------------------------------------------------------------ */

function paginate(blocks, theme, askTooLong) {
  const pages = [];
  let current = [];

  const flush = () => {
    if (!current.length) return;
    pages.push({
      kind: "content",
      blocks: current,
      text: current.map((b) => textOfHtml(b.html)).filter(Boolean).join("\n"),
      hasImage: current.some((b) => b.hasImage || b.tag === "img")
    });
    current = [];
  };

  const put = (part) => {
    if (fits([...current, part], theme)) current.push(part);
    else {
      flush();
      current.push(part);
    }
  };

  /**
   * 代码块 / 列表 / 表格：按行、按项、按行续页。
   * 当前页已经有一个二级标题时，先尽量把开头几行放在同一页，避免出现
   * 「一整页只有一个标题」的空白页。
   */
  const appendSplittable = (block) => {
    const el = parseBlock(block.html);
    if (!el) return false;
    let items;
    let makePart;
    if (block.tag === "pre") {
      const code = el.querySelector("code") || el;
      items = String(code.textContent || "").replace(/\n$/, "").split("\n");
      makePart = (slice) => preChunk(el, slice);
    } else if (block.tag === "ul" || block.tag === "ol") {
      items = [...el.children].filter((n) => n.tagName === "LI");
      makePart = (slice, start) => listChunk(el, slice, start);
    } else if (block.tag === "table") {
      const head = el.querySelector("thead");
      items = [...el.querySelectorAll("tbody > tr")];
      const headHtml = head ? head.outerHTML : "";
      makePart = (slice) => tableChunk(el, slice, headHtml);
    } else if (block.tag === "p" || block.tag === "blockquote") {
      // 长段落按句子续到下一页，不再整段截断（以前会弹「截断继续」）
      items = textSpans(el, theme);
      makePart = (slice) => textChunk(el, slice[0][0], slice[slice.length - 1][1]);
    } else {
      return false;
    }
    if (!items.length) return false;

    let start = 0;
    while (start < items.length) {
      let end = start + 1;
      while (end <= items.length) {
        const part = {
          html: makePart(items.slice(start, end), start),
          tag: block.tag,
          hasImage: false
        };
        if (fits([...current, part], theme)) end += 1;
        else break;
      }
      if (end === start + 1) {
        // 单个元素都放不下：当前页空着也放不下，只能放进一页交给 overflow 裁掉
        if (current.length) {
          flush();
          continue;
        }
        current.push({
          html: makePart(items.slice(start), start),
          tag: block.tag,
          hasImage: false
        });
        break;
      }
      put({
        html: makePart(items.slice(start, end - 1), start),
        tag: block.tag,
        hasImage: false
      });
      start = end - 1;
      if (start < items.length) flush();
    }
    return true;
  };

  const append = (block) => {
    if (fits([...current, block], theme)) {
      current.push(block);
      return true;
    }
    if (block.tag === "pre" || block.tag === "ul" || block.tag === "ol" || block.tag === "table") {
      if (appendSplittable(block)) return true;
    }
    // 段落 / 引用：整段能放进一张新卡片就照旧整段换页；连一整页都放不下才按句子续页
    if ((block.tag === "p" || block.tag === "blockquote") && !fits([block], theme)) {
      if (appendSplittable(block)) return true;
    }
    if (current.length) {
      flush();
      return append(block);
    }
    const parts = splitBlock(block, theme, askTooLong);
    if (!parts) return false;
    for (const part of parts) {
      if (fits([...current, part], theme)) current.push(part);
      else {
        flush();
        current.push(part);
      }
    }
    return true;
  };

  for (const block of blocks) {
    if (block.forceBreak && current.length) flush();
    if (!append(block)) return null;
  }
  flush();
  return pages;
}

/* ------------------------------------------------------------------ */
/* 页面 HTML                                                           */
/* ------------------------------------------------------------------ */

function pageChrome(theme) {
  const pal = {
    accent: theme.accent || "#2383e2",
    muted: "#b3b1ad"
  };
  return pal;
}

/**
 * 封面页。look = { title, signature, background }。
 * 左上角以前固定印英文「CARD NOTES」（UI-94）：现在印署名，没填就什么都不印；标题空着就不画标题。
 */
function coverHtml(look, total, theme) {
  const pal = pageChrome(theme);
  const text = String(look.title || "").trim();
  const sign = String(look.signature || "").trim();
  const size = text.length > 22 ? 25 : text.length > 14 ? 29 : text.length > 8 ? 34 : 39;
  const serif = /serif/i.test(String(theme.body || ""));
  return `<div style="box-sizing:border-box;width:${PAGE.w}px;height:${PAGE.h}px;padding:38px 34px 30px;background:${bgColor(
    look.background
  )};position:relative;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between;font-family:${
    serif ? CARD_SERIF_STACK : CARD_FONT_STACK
  };">
    <div style="min-height:14px;font-size:10px;letter-spacing:3px;color:${pal.accent};font-weight:600;">${escapeHtml(sign)}</div>
    <div>
      <div style="width:36px;height:3px;border-radius:2px;background:${pal.accent};margin-bottom:22px;"></div>
      ${
        text
          ? `<div style="font-size:${size}px;font-weight:800;line-height:1.28;letter-spacing:.2px;color:${
              theme.textColor || "#37352f"
            };">${escapeHtml(text)}</div>`
          : ""
      }
      <div style="margin-top:20px;font-size:12px;line-height:1.7;color:#9b9a97;">${total} 张卡片</div>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;font-size:9px;letter-spacing:1.8px;color:${pal.muted};">
      <span></span><span>01 / ${pad(total)}</span>
    </div>
  </div>`;
}

/** 正文页：页脚左边是署名（没填就空着），右边是页码 */
function contentPageHtml(page, index, total, theme, look) {
  const pal = pageChrome(theme);
  const serif = /serif/i.test(String(theme.body || ""));
  return `<div style="box-sizing:border-box;width:${PAGE.w}px;height:${PAGE.h}px;padding:${PAGE.padTop}px ${
    PAGE.padX
  }px ${PAGE.padBottom}px;background:${bgColor(look.background)};position:relative;overflow:hidden;font-family:${
    serif ? CARD_SERIF_STACK : CARD_FONT_STACK
  };">
    <div style="${theme.body}">${page.blocks.map((b) => b.html).join("\n")}</div>
    <div style="position:absolute;left:${PAGE.padX}px;right:${PAGE.padX}px;bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:9px;letter-spacing:1.6px;color:${
      pal.muted
    };">
      <span style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;">${escapeHtml(String(look.signature || "").trim())}</span><span style="flex:none;">${pad(index + 1)} / ${pad(total)}</span>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 导流处理                                                            */
/* ------------------------------------------------------------------ */

const URL_KINDS = new Set(["url", "domain"]);

function replaceUrlsInHtml(html) {
  const doc = new DOMParser().parseFromString(`<div id="r">${html}</div>`, "text/html");
  const root = doc.getElementById("r");
  // 卡片是图片，链接本身点不了；先把 a 外壳拆掉，只留文字，避免 href 还被当成可点链接
  root.querySelectorAll("a").forEach((a) => {
    const frag = doc.createDocumentFragment();
    while (a.firstChild) frag.appendChild(a.firstChild);
    a.replaceWith(frag);
  });
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let node;
  while ((node = walker.nextNode())) nodes.push(node);
  nodes.forEach((textNode) => {
    let text = textNode.nodeValue || "";
    const hits = scanDrainage(text).filter((h) => URL_KINDS.has(h.kind));
    for (let i = hits.length - 1; i >= 0; i -= 1) {
      const hit = hits[i];
      text = text.slice(0, hit.index) + LINK_PLACEHOLDER + text.slice(hit.index + hit.match.length);
    }
    if (text !== textNode.nodeValue) textNode.nodeValue = text;
  });
  return root.innerHTML;
}

function replacePageUrls(page) {
  page.blocks.forEach((block) => {
    block.html = replaceUrlsInHtml(block.html);
  });
  page.text = page.blocks.map((b) => textOfHtml(b.html)).filter(Boolean).join("\n");
}

/* ------------------------------------------------------------------ */
/* 预览弹窗                                                            */
/* ------------------------------------------------------------------ */

let openDialog = null;

/** 正文里第一个一级标题的文字（封面标题的第二候选） */
function firstHeading(blocks) {
  const h1 = blocks.find((b) => b.tag === "h1");
  return h1 ? textOfHtml(h1.html) : "";
}

/**
 * UI-15：超长块（截断显示）统一问一次，用墨川自己的弹窗，不再弹浏览器原生 confirm。
 * @returns {Promise<boolean>} true = 截断继续
 */
async function confirmTooLong(list) {
  const kinds = [...new Set(list.map((b) => BLOCK_NAME[b.tag] || "内容"))].join("、");
  const choice = await openModal({
    size: "s",
    title: list.length > 1 ? `有 ${list.length} 处内容比一张卡片还长` : "有一处内容比一张卡片还长",
    text: `${list.length > 1 ? `这 ${list.length} 处${kinds}` : `这一处${kinds}`}放不进一张卡片，继续的话超出的部分会被截掉。也可以先回到正文把它拆短一些再拆卡。`,
    buttons: [
      { id: "cancel", label: "取消拆卡" },
      { id: "go", label: "截断继续", kind: "primary" }
    ]
  });
  return choice === "go";
}

/**
 * @param {object} args
 * @param {string} args.title       文稿标题（空着或是「未命名…」兜底名时，封面标题改取第一个一级标题）
 * @param {string} args.markdown
 * @param {Array} args.images
 * @param {string} args.themeId
 * @param {object|null} [args.source] currentDocSource()；非空调出提示并禁用
 * @param {(text:string, opts?:object)=>void} [args.toast]
 * @returns {Promise<{mask:HTMLElement, close:()=>void}|null>}  取消（或没内容）时为 null
 */
export async function openCardSplit(args = {}) {
  if (openDialog) openDialog.close();

  const toast = typeof args.toast === "function" ? args.toast : pageToast;
  const source = args.source || null;
  const rawTitle = String(args.title || "").trim();
  const docTitle = UNTITLED_NAMES.has(rawTitle) ? "" : rawTitle;
  const markdown = String(args.markdown || "");
  const themeId = args.themeId || "ink";
  const theme = themeStyles(themeId);

  if (!markdown.trim()) {
    toast("先写点内容再拆卡");
    return null;
  }

  // 先整篇排一遍，把放不进一页的块都记下来（paginate 是同步的，没法在中途等用户回答）
  const tooLong = [];
  const blocks = blocksFromMarkdown(markdown, args.images || [], themeId, theme);
  const contentPages = paginate(blocks, theme, (block) => {
    tooLong.push(block);
    return true;
  });
  if (!contentPages) {
    toast("已取消拆卡");
    return null;
  }
  if (tooLong.length && !source) {
    const go = await confirmTooLong(tooLong);
    if (!go) {
      toast("已取消拆卡");
      return null;
    }
  }

  const pages = [{ kind: "cover", text: "", hasImage: false }, ...contentPages];
  const total = pages.length;
  pages.forEach((page) => {
    page.version = 0;
    page.renderedKey = "";
  });

  // UI-46：封面标题默认 = 文稿标题 → 第一个一级标题；都没有就空着（不印「未命名文章」），并把光标放进输入框
  const defaultTitle = docTitle || firstHeading(blocks);
  const prefs = readPrefs();
  const look = {
    title: defaultTitle,
    signature: "",
    background: CARD_BACKGROUNDS.some((b) => b.id === prefs.background) ? prefs.background : "white"
  };

  /* ---------- 正文：可调项（和出卡片同一套表单）+ 平台上限 + 每页预览 ---------- */
  const body = document.createElement("div");
  body.className = "split-body";
  body.innerHTML = `
    <div class="split-options">
      <label class="card-field">
        <span class="card-label">封面标题 <em>默认取文稿标题或第一个一级标题</em></span>
        <input class="card-input" data-field="cover-title" type="text" maxlength="40" placeholder="例如：Git 救命命令 8 条" />
      </label>
      <label class="card-field">
        <span class="card-label">署名 <em>默认空，留空就不画</em></span>
        <input class="card-input" data-field="signature" type="text" maxlength="30" placeholder="不填" />
      </label>
      <div class="card-field">
        <span class="card-label" id="split-bg-label">底色</span>
        <div class="seg" data-group="background" role="group" aria-labelledby="split-bg-label">
          ${cardSegButtons(CARD_BACKGROUNDS)}
        </div>
      </div>
      <span class="card-sign-warn split-sign-warn hidden"></span>
    </div>
    <div class="split-platforms">${platformLimitsHtml(total)}</div>
    <div class="split-pages"></div>
    <p class="split-hint">
      纯文字页导出 PNG，带图片的页导出质量 0.9 的 JPEG。卡片里不会出现作者信息或墨川标识；
      导流提示只标出来，不会自动拦截。
    </p>`;

  const $ = (sel) => body.querySelector(sel);
  const pagesBox = $(".split-pages");
  const titleInput = $('[data-field="cover-title"]');
  const signInput = $('[data-field="signature"]');
  const signWarn = $(".split-sign-warn");
  const bgSeg = $('.seg[data-group="background"]');
  const footNote = document.createElement("span");
  footNote.className = "split-foot-note";
  titleInput.value = look.title;

  const previewUrls = [];
  let btnDownload = null;
  let btnPhoto = null;
  let summaryEl = null;
  let ctl = null;
  let busy = false;
  let ready = false;
  let cancelled = false;
  let replaced = 0;
  let thumbGen = 0;
  let lookTimer = null;

  /* ---------- 有没有没导出的改动：封面标题、署名、替换过的网址（底色点了就存，不算） ---------- */
  const snap = () => JSON.stringify([titleInput.value, signInput.value, replaced]);
  let baseline = snap();
  const isDirty = () => !cancelled && !source && snap() !== baseline;

  openModal({
    title: "拆成卡片",
    text: summaryText(),
    body,
    footNote,
    size: "xl",
    className: "split-modal",
    maskClassName: "split-mask",
    buttons: [
      { id: "download", label: "打包下载", disabled: true, onClick: () => onDownload() },
      {
        id: "photo",
        label: "新建图文（本地）",
        kind: "primary",
        title: "在本地新建一篇图文，不会推送",
        disabled: true,
        onClick: () => onPhoto()
      }
    ],
    dirty: isDirty,
    discardText: "改过的封面标题、署名或替换过的网址还没导出，关掉就没了（原文不受影响）。",
    // 封面标题空着：光标直接放进去；否则落在主按钮上（预览排好前它是灰的，就落在 × 上）
    initialFocus: source ? undefined : defaultTitle ? undefined : titleInput,
    onOpen: (c) => {
      ctl = c;
      btnDownload = c.box.querySelector('.modal-actions [data-id="download"]');
      btnPhoto = c.box.querySelector('.modal-actions [data-id="photo"]');
      summaryEl = c.box.querySelector(".modal-head p");
    },
    onClose: cleanup
  });
  const mask = ctl ? ctl.mask : body.closest(".modal-mask");

  function summaryText() {
    const name = String(look.title || "").trim() || docTitle;
    return `${name ? `《${name}》· ` : ""}共 ${total} 页（第 1 页是封面）`;
  }

  /* ---------- 页面卡片 ---------- */
  pages.forEach((page, i) => {
    const card = document.createElement("article");
    card.className = "split-page" + (page.kind === "cover" ? " is-cover" : "");
    card.dataset.index = String(i);
    card.innerHTML = `
      <div class="split-page-imgwrap">
        <div class="split-page-loading">排版中…</div>
        <img class="split-page-img" alt="第 ${i + 1} 页预览" hidden />
      </div>
      <div class="split-page-meta">
        <span class="split-page-no">${page.kind === "cover" ? "封面" : `第 ${i + 1} 页`}</span>
        <span class="split-page-kind">${page.hasImage ? "图片页 · JPEG" : "文字页 · PNG"}</span>
      </div>
      <div class="split-page-drain"></div>`;
    pagesBox.appendChild(card);
    page.card = card;
  });

  /** UI-82：只在有命中的卡片下面写提示；没命中的什么都不写，汇总放页脚 */
  function updateDrain(page, i) {
    const box = page.card.querySelector(".split-page-drain");
    if (page.kind === "cover") {
      page.drainHits = 0;
      box.innerHTML = "";
      return;
    }
    const hits = scanDrainage(page.text || "");
    page.drainHits = hits.length;
    const urls = hits.filter((h) => URL_KINDS.has(h.kind));
    const others = hits.filter((h) => !URL_KINDS.has(h.kind));
    if (!hits.length) {
      box.innerHTML = "";
      return;
    }
    const words = [...new Set(hits.map((h) => h.match))].slice(0, 5).map((w) => `「${w}」`).join("");
    box.innerHTML = `
      <div class="split-drain-line">导流提示（${hits.length}）${escapeHtml(words)}</div>
      ${
        urls.length
          ? `<button type="button" class="link-btn" data-replace="${i}">把本页网址替换为${escapeHtml(
              LINK_PLACEHOLDER
            )}</button>`
          : ""
      }
      ${others.length ? `<span class="split-drain-other">另外还有 ${others.length} 处平台名 / 引导词</span>` : ""}`;
  }

  /** 页脚的一句汇总（UI-82） */
  function drainSummary() {
    const hit = pages.filter((p) => p.kind !== "cover" && p.drainHits > 0).length;
    return hit
      ? `导流自查：${hit} 页有提示，见对应卡片下方；只提示，不拦截。`
      : "导流自查：没发现网址、微信号、二维码这类导流字样。";
  }

  function readyNote() {
    return `${drainSummary()}下载或新建图文时会按 3 倍尺寸重新出图。`;
  }

  /** 这一页现在该长什么样：和上次画的一样就不重画 */
  function pageKey(page) {
    return page.kind === "cover"
      ? JSON.stringify(["c", look.title, look.signature, look.background])
      : JSON.stringify(["p", look.signature, look.background, page.version]);
  }

  async function renderThumb(page, i, gen) {
    const img = page.card.querySelector(".split-page-img");
    const loading = page.card.querySelector(".split-page-loading");
    const key = pageKey(page);
    try {
      const blob = await pageBlob(page, i, total, theme, 1);
      if (cancelled || gen !== thumbGen || !img.isConnected) return;
      const url = URL.createObjectURL(blob);
      previewUrls.push(url);
      img.src = url;
      img.hidden = false;
      loading.hidden = true;
      page.renderedKey = key;
    } catch (err) {
      if (gen !== thumbGen) return;
      loading.hidden = false;
      loading.textContent = "预览没出来：" + (err && err.message ? err.message : String(err));
    }
  }

  /** 按顺序把需要重画的页画一遍；中途又改了选项就从头来（旧的一轮作废） */
  async function renderAllThumbs() {
    const gen = ++thumbGen;
    const todo = pages.map((page, i) => i).filter((i) => pages[i].renderedKey !== pageKey(pages[i]));
    for (let k = 0; k < todo.length; k += 1) {
      if (cancelled || gen !== thumbGen) return;
      const i = todo[k];
      if (!ready) footNote.textContent = `正在生成预览 ${k + 1} / ${todo.length}…`;
      await renderThumb(pages[i], i, gen);
      if (pages[i].drainHits == null) updateDrain(pages[i], i);
    }
    if (cancelled || gen !== thumbGen) return;
    if (!ready) {
      ready = true;
      setReady();
    }
    if (!busy) footNote.textContent = source ? footNote.textContent : readyNote();
  }

  /** 预览第一次排好之前，导出按钮是灰的；采集来的稿子一直灰着。进行中由 openModal 标 aria-busy，不在这里 disable（免得焦点掉到 body） */
  function setReady() {
    [btnDownload, btnPhoto].forEach((b) => {
      if (b) b.disabled = !ready || !!source;
    });
  }

  async function pageBlob(page, index, count, th, scale) {
    const fontFamily = /serif/i.test(String(th.body || "")) ? CARD_SERIF_STACK : CARD_FONT_STACK;
    if (page.kind === "cover") {
      return renderHtmlToImage(coverHtml(look, count, th), {
        width: PAGE.w,
        height: PAGE.h,
        scale,
        format: "png",
        background: bgColor(look.background),
        fontFamily
      });
    }
    const format = page.hasImage ? "jpeg" : "png";
    return renderHtmlToImage(contentPageHtml(page, index, count, th, look), {
      width: PAGE.w,
      height: PAGE.h,
      scale,
      format,
      quality: 0.9,
      background: bgColor(look.background),
      fontFamily
    });
  }

  async function exportPages() {
    const out = [];
    for (let i = 0; i < pages.length; i += 1) {
      footNote.textContent = `正在出图 ${i + 1} / ${pages.length}…`;
      const page = pages[i];
      const blob = await pageBlob(page, i, total, theme, 3);
      out.push({ page, blob, ext: page.kind !== "cover" && page.hasImage ? "jpg" : "png" });
    }
    return out;
  }

  function fileBase() {
    return safeFileName(look.title || docTitle, "卡片");
  }

  /** 打包下载：弹窗留着（返回 false）；导出过的改动算「用掉了」，再关不问 */
  async function onDownload() {
    if (busy || source || !ready) return false;
    busy = true;
    try {
      const files = await exportPages();
      const base = fileBase();
      const entries = files.map((f, i) => ({
        name: `${base}/${pad(i + 1)}.${f.ext}`,
        blob: f.blob
      }));
      footNote.textContent = "正在打包…";
      const zip = await makeZip(entries);
      downloadBlob(zip, `${base}-卡片.zip`);
      baseline = snap();
      footNote.textContent = `已下载 ${files.length} 张卡片（${base}-卡片.zip）。`;
    } catch (err) {
      footNote.textContent = "打包失败：" + (err && err.message ? err.message : String(err));
    } finally {
      busy = false;
    }
    return false;
  }

  function h2Headings() {
    const out = [];
    const re = /^##\s+(.+?)\s*$/gm;
    let m;
    while ((m = re.exec(markdown))) {
      const text = m[1].replace(/[*_`~]/g, "").trim();
      if (text) out.push(text);
    }
    return out;
  }

  /** 新建图文：成功就关（返回 true）；超过 18 张先问一句（UI-15），失败留着并说明 */
  async function onPhoto() {
    if (busy || source || !ready) return false;
    if (total > PHOTO_IMAGE_LIMIT) {
      const pick = await openModal({
        size: "s",
        title: `一共 ${total} 张，图文最多放 ${PHOTO_IMAGE_LIMIT} 张`,
        text: `新建图文只会带上前 ${PHOTO_IMAGE_LIMIT} 张；想要全部 ${total} 张，可以改用打包下载。`,
        buttons: [
          { id: "download", label: "改用打包下载" },
          { id: "import", label: `只导入前 ${PHOTO_IMAGE_LIMIT} 张`, kind: "primary" }
        ]
      });
      if (pick === "download") return onDownload();
      if (pick !== "import") return false;
    }
    busy = true;
    try {
      const files = await exportPages();
      const images = [];
      const keep = Math.min(files.length, PHOTO_IMAGE_LIMIT);
      for (let i = 0; i < keep; i += 1) {
        const f = files[i];
        const dataUrl = await blobToDataUrl(f.blob);
        images.push({
          dataUrl,
          filename: `card-${pad(i + 1)}.${f.ext}`,
          width: 1080,
          height: 1440
        });
      }
      const headings = h2Headings();
      const photoBody = headings.length ? headings.map((h) => `- ${h}`).join("\n") : "";
      const id = await createPhotoDoc({ title: look.title || docTitle, body: photoBody, images });
      openPhotoDoc(id);
      baseline = snap();
      toast(`已在本地新建一篇图文（${keep} 张图），在新标签页里打开了`, { tone: "success" });
      return true;
    } catch (err) {
      footNote.textContent = "新建图文失败：" + (err && err.message ? err.message : String(err));
      return false;
    } finally {
      busy = false;
    }
  }

  /** openModal 关掉之后（×、Esc、遮罩、新建成功、被新开的拆卡弹窗顶掉）收尾 */
  function cleanup() {
    if (cancelled) return;
    cancelled = true;
    clearTimeout(lookTimer);
    previewUrls.forEach((url) => URL.revokeObjectURL(url));
    if (openDialog && openDialog.mask === mask) openDialog = null;
  }

  function close() {
    if (ctl) ctl.close(null);
    else cleanup();
  }

  /* ---------- 可调项：改了就重画受影响的页（封面标题只重画封面） ---------- */
  function syncSeg() {
    bgSeg.querySelectorAll("button[data-val]").forEach((b) => {
      const on = b.dataset.val === look.background;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function renderSignWarn() {
    const hits = scanSignature(look.signature);
    if (!hits.length) {
      signWarn.classList.add("hidden");
      signWarn.textContent = "";
      return;
    }
    const words = [...new Set(hits.map((h) => h.match))].slice(0, 4).map((w) => `「${w}」`).join("");
    signWarn.textContent = `署名里有 ${words}，小红书可能判为导流；建议只留名字。`;
    signWarn.classList.remove("hidden");
  }

  function scheduleLook(ms = 260) {
    clearTimeout(lookTimer);
    lookTimer = setTimeout(() => {
      if (summaryEl) summaryEl.textContent = summaryText();
      renderAllThumbs();
    }, ms);
  }

  titleInput.addEventListener("input", () => {
    look.title = titleInput.value.trim();
    scheduleLook();
  });
  signInput.addEventListener("input", () => {
    look.signature = signInput.value.trim();
    renderSignWarn();
    scheduleLook(400);
  });
  bgSeg.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn || source || btn.dataset.val === look.background) return;
    look.background = btn.dataset.val;
    writePrefs({ ...readPrefs(), background: look.background });
    syncSeg();
    scheduleLook(0);
  });

  pagesBox.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-replace]");
    if (!btn) return;
    const i = Number(btn.dataset.replace);
    const page = pages[i];
    if (!page) return;
    replacePageUrls(page);
    page.version += 1;
    replaced += 1;
    updateDrain(page, i);
    // 替换后重新生成这一页的缩略图（其它页没变，renderAllThumbs 会跳过）
    const loading = page.card.querySelector(".split-page-loading");
    if (loading) {
      loading.hidden = false;
      loading.textContent = "重新排版…";
    }
    await renderAllThumbs();
    footNote.textContent = `已替换本页网址（只改卡片，不改原文）。${drainSummary()}`;
  });

  /* ---------- 初始状态 ---------- */
  syncSeg();
  if (source) {
    pagesBox.classList.add("is-blocked");
    body.querySelectorAll(".split-options input, .split-options button").forEach((el) => {
      el.disabled = true;
    });
    footNote.textContent = "这篇来自采集，拆卡只用于你自己写的内容。";
    footNote.classList.add("is-blocked");
    setReady();
    // 仍然生成预览，方便看清楚为什么不能用；但下载和图文按钮保持禁用
    renderAllThumbs();
  } else {
    footNote.textContent = "正在生成预览…";
    setReady();
    renderAllThumbs();
  }

  openDialog = { mask, close };
  return openDialog;
}
