/**
 * 墨川 — 单张卡片（金句卡 / 速查卡 / 代码卡）
 *
 * 入口：长文编辑器选中文字 → 浮条「出卡片」。
 * 取选区所在的整块（段落 / 引用 / 列表 / 代码块，跨块就取这些块），
 * 用当前主题的内联样式排成 360×480（3:4）或 360×360（1:1），3 倍出图。
 *
 * 规矩：
 *   - 卡片里不放任何作者信息或墨川标识；署名字段默认空。
 *   - 来自采集的稿子（currentDocSource() 非空）不做卡片化，按钮置灰并说明。
 *   - 导流扫描只提示不拦截；替换 / 删除只改卡片内容，不动原文。
 *   - 只到草稿：「新建图文草稿」只是在本地新建一篇图文，不推送。
 *   - 外壳是 openModal（UI-17）：比例、底色、字号点了就记住；卡片标题、署名、卡片内容改过还没出图时，
 *     点遮罩不关，Esc / × 先问「放弃这次修改？」；焦点在输入框里时第一次 Esc 只让它失焦（UI-13）。
 */

import { buildSegments } from "./pipeline.js";
import { markdownFromEditor } from "./richtext.js";
import { useInkstreamSyntax } from "../shared/md-syntax.js";
import { themeStyles } from "./themes.js";
import { safeFileName } from "./export.js";
import {
  renderHtmlToImage,
  measureHtmlHeight,
  blobToDataUrl,
  downloadBlob,
  CARD_FONT_STACK,
  CARD_SERIF_STACK,
  FONT_LICENSE_NOTE
} from "./raster.js";
import { createPhotoDoc, openPhotoDoc } from "./photo-docs.js";
import { scanDrainage, scanSignature, DRAINAGE_LABEL, LINK_PLACEHOLDER } from "../shared/drainage.js";
import { pageToast } from "./delete-undo.js";
import { openModal } from "./push-dialog.js";

const RATIOS = {
  "3:4": { w: 360, h: 480, label: "3:4", file: "3x4" },
  "1:1": { w: 360, h: 360, label: "1:1", file: "1x1" }
};

const BACKGROUNDS = [
  { id: "white", color: "#ffffff", label: "白" },
  { id: "cream", color: "#f8f5ee", label: "米" },
  { id: "gray", color: "#f3f3f1", label: "灰" }
];

/** 卡片底色：拆成卡片也用这三种（UI-94，和出卡片一致） */
export const CARD_BACKGROUNDS = BACKGROUNDS;

/**
 * 分段控件的按钮（app.css 的 .seg；色块是 .seg-swatch）。拆成卡片的「底色」也用它（UI-94）。
 * @param {Array<{id:string,label:string,color?:string}>} items
 */
export function cardSegButtons(items) {
  return items
    .map((it) => {
      const swatch = it.color ? `<span class="seg-swatch" style="background:${it.color}" aria-hidden="true"></span>` : "";
      const title = it.color ? ` title="${escapeHtml(it.label)}"` : "";
      return `<button type="button" data-val="${escapeHtml(it.id)}" aria-pressed="false"${title}>${swatch}${escapeHtml(it.label)}</button>`;
    })
    .join("");
}

const ZOOMS = [
  { id: "auto", label: "自动" },
  { id: "0.85", label: "85%" },
  { id: "1", label: "100%" },
  { id: "1.15", label: "115%" },
  { id: "1.3", label: "130%" },
  { id: "1.5", label: "150%" }
];

const PREFS_KEY = "inkstream:card-prefs";

const SOURCE_NOTE = "这篇来自采集，卡片只用于你自己写的内容。";

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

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

function styleValue(style, prop) {
  const m = new RegExp("(?:^|;)\\s*" + prop + "\\s*:\\s*([^;]+)", "i").exec(String(style || ""));
  return m ? m[1].trim() : "";
}

function getMd() {
  if (typeof window.markdownit !== "function") throw new Error("markdown-it 没有加载");
  if (!getMd.inst) {
    getMd.inst = window.markdownit({ html: false, linkify: true, breaks: false, typographer: false });
    useInkstreamSyntax(getMd.inst);
  }
  return getMd.inst;
}

/* ------------------------------------------------------------------ */
/* 选区 → 所在块的 Markdown                                            */
/* ------------------------------------------------------------------ */

function lineOf(text, pos) {
  let n = 0;
  for (let i = 0; i < pos && i < text.length; i += 1) if (text.charCodeAt(i) === 10) n += 1;
  return n;
}

/** 源码模式：按 markdown-it 的块范围（token.map）把选区扩到整块 */
function markdownFromSource(text, start, end) {
  const src = String(text || "");
  const s = Math.max(0, Math.min(start, end));
  let e = Math.max(start, end);
  if (e > s && src[e - 1] === "\n") e -= 1;
  const startLine = lineOf(src, s);
  const endLine = lineOf(src, e);
  let from = Infinity;
  let to = -1;
  for (const token of getMd().parse(src, {})) {
    if (token.level !== 0 || !token.map || token.nesting === -1) continue;
    const [a, b] = token.map;
    if (a <= endLine && b > startLine) {
      from = Math.min(from, a);
      to = Math.max(to, b);
    }
  }
  if (to < 0) return src.slice(s, e).trim();
  return src.split("\n").slice(from, to).join("\n").trim();
}

/** 所见即所得：取编辑区里和选区相交的顶层块，再序列化回 Markdown */
function markdownFromRich(root, range, images) {
  if (!root || !range) return "";
  const blocks = [...root.childNodes].filter((node) => {
    if (node.nodeType === Node.TEXT_NODE && !node.nodeValue.trim()) return false;
    try {
      return range.intersectsNode(node);
    } catch (e) {
      return false;
    }
  });
  // 三击选段时选区终点常落在下一块的开头，那一块不算
  if (blocks.length > 1) {
    const last = blocks[blocks.length - 1];
    const probe = document.createRange();
    probe.setStart(last, 0);
    try {
      probe.setEnd(range.endContainer, range.endOffset);
      if (!probe.toString().trim() && !last.contains(range.startContainer)) blocks.pop();
    } catch (e) {
      /* 比较失败就保留 */
    }
  }
  if (!blocks.length) return "";
  const box = document.createElement("div");
  blocks.forEach((node) => box.appendChild(node.cloneNode(true)));
  return markdownFromEditor(box, images || [], "internal");
}

/**
 * @param {{rich:boolean, root?:Element, range?:Range, text?:string, start?:number, end?:number}} selection
 * @param {Array} images
 */
export function cardMarkdownFromSelection(selection, images) {
  if (!selection) return "";
  if (selection.rich) return markdownFromRich(selection.root, selection.range, images);
  return markdownFromSource(selection.text, selection.start || 0, selection.end || 0);
}

/* ------------------------------------------------------------------ */
/* 卡片排版                                                            */
/* ------------------------------------------------------------------ */

/** 内容形态：code（全是代码块）/ list（含列表或表格）/ quote（全是引用）/ text */
function detectKind(markdown) {
  const tokens = getMd().parse(String(markdown || ""), {});
  const top = tokens.filter((t) => t.level === 0 && t.nesting !== -1 && t.type !== "inline");
  if (!top.length) return { kind: "text", lang: "" };
  if (top.every((t) => t.type === "fence" || t.type === "code_block")) {
    const fence = top.find((t) => t.type === "fence");
    return { kind: "code", lang: fence ? String(fence.info || "").trim().split(/\s+/)[0] : "" };
  }
  if (top.some((t) => /^(bullet_list|ordered_list|table)_open$/.test(t.type))) return { kind: "list", lang: "" };
  if (top.every((t) => t.type === "blockquote_open")) return { kind: "quote", lang: "" };
  return { kind: "text", lang: "" };
}

function cardPalette(themeId, kind) {
  const base = themeStyles(themeId);
  const serif = /Songti|Serif/i.test(styleValue(base.body, "font-family"));
  const heading = styleValue(base.h2, "color") || base.textColor || "#1d1d1b";
  const styles = { ...base };
  // 字体统一交给卡片字体栈（根节点上），主题只管字号、颜色和间距
  styles.body = String(base.body || "").replace(/font-family:[^;]*;?/gi, "");
  let codeBg = "";
  let codeFg = "";
  if (kind === "code") {
    codeBg = styleValue(base.pre, "background") || "#1e2126";
    codeFg = styleValue(base.preCode, "color") || styleValue(base.pre, "color") || "#e6edf3";
    styles.pre =
      String(base.pre || "")
        .replace(/(^|;)\s*margin:[^;]*/i, "$1margin:0")
        .replace(/(^|;)\s*padding:[^;]*/i, "$1padding:0")
        .replace(/(^|;)\s*background:[^;]*/i, "$1background:none")
        .replace(/(^|;)\s*border-radius:[^;]*/i, "$1border-radius:0")
        .replace(/overflow-x:auto;?/i, "") + "white-space:pre-wrap;";
  }
  return {
    styles,
    serif,
    heading,
    text: base.textColor || "#37352f",
    accent: base.accent || "#2383e2",
    codeBg,
    codeFg
  };
}

/** 主题样式套到片段上；首尾块的外边距归零，免得卡片上下空得不一样 */
function contentHtml(markdown, images, themeId, styles) {
  const { segments } = buildSegments(markdown, images || [], themeId);
  const html = segments
    .map((seg) => {
      if (seg.type === "html") return seg.html;
      const alt = escapeHtml(seg.alt || (seg.image && seg.image.filename) || "");
      return `<img src="${seg.image.dataUrl}" alt="${alt}" style="${styles.img}">`;
    })
    .join("\n");
  const doc = new DOMParser().parseFromString(`<div id="r">${html}</div>`, "text/html");
  const root = doc.getElementById("r");
  // 代码卡：把主题的 pre / code 覆盖成单色（不引入语法高亮）
  root.querySelectorAll("pre").forEach((pre) => {
    pre.setAttribute("style", (pre.getAttribute("style") || "") + ";" + styles.pre);
  });
  root.querySelectorAll("pre code").forEach((code) => {
    code.setAttribute("style", (code.getAttribute("style") || "") + ";" + styles.preCode);
  });
  const kids = [...root.children];
  if (kids.length) {
    const first = kids[0];
    const last = kids[kids.length - 1];
    first.setAttribute("style", (first.getAttribute("style") || "") + ";margin-top:0;");
    last.setAttribute("style", (last.getAttribute("style") || "") + ";margin-bottom:0;");
  }
  // 引用块、列表项里最后一段的下边距会把底色块撑高，一并去掉
  root.querySelectorAll("blockquote > :last-child, li > p:last-child").forEach((el) => {
    el.setAttribute("style", (el.getAttribute("style") || "") + ";margin-bottom:0;");
  });
  return root.innerHTML;
}

function zoomFor(opts) {
  if (opts.zoom && opts.zoom !== "auto") return Number(opts.zoom) || 1;
  return opts.autoZoom || 1;
}

/**
 * 整张卡片的 HTML（全部内联样式，交给 raster）
 * measure=true 时不限高，量内容是否放得下
 */
function buildCardHtml(model, opts, { measure = false, zoom } = {}) {
  const ratio = RATIOS[opts.ratio] || RATIOS["3:4"];
  const pal = model.palette;
  const isCode = model.kind === "code";
  const bg = cardBackground(model, opts);
  const ink = isCode ? pal.codeFg : pal.heading;
  const z = zoom != null ? zoom : zoomFor(opts);
  const center = !isCode && (model.kind === "quote" || model.kind === "text");
  const padX = isCode ? 26 : 30;
  const padY = isCode ? 26 : 32;

  const parts = [];
  parts.push(
    `<div style="box-sizing:border-box;width:${ratio.w}px;${measure ? "" : `height:${ratio.h}px;`}` +
      `padding:${padY}px ${padX}px;display:flex;flex-direction:column;background:${bg};overflow:hidden;">`
  );

  if (isCode) {
    const dot = `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${ink};opacity:.28;margin-right:6px;"></span>`;
    parts.push(
      `<div style="flex:none;display:flex;align-items:center;margin:0 0 16px;">${dot}${dot}${dot}` +
        (model.lang
          ? `<span style="margin-left:auto;font-family:'SFMono-Regular',Consolas,Menlo,monospace;font-size:11px;color:${ink};opacity:.5;letter-spacing:.5px;">${escapeHtml(model.lang)}</span>`
          : "") +
        `</div>`
    );
  } else {
    parts.push(
      `<div style="flex:none;width:26px;height:3px;border-radius:2px;background:${pal.accent};margin:0 0 18px;"></div>`
    );
  }

  const title = String(opts.title || "").trim();
  if (title) {
    parts.push(
      `<div style="flex:none;margin:0 0 14px;font-size:20px;font-weight:700;line-height:1.45;letter-spacing:.5px;color:${ink};">${escapeHtml(title)}</div>`
    );
  }

  parts.push(
    `<div style="${measure ? "flex:none;" : "flex:1 1 auto;min-height:0;"}display:flex;flex-direction:column;justify-content:${
      center ? "center" : "flex-start"
    };">` +
      `<div style="${pal.styles.body}${z !== 1 ? `zoom:${z};` : ""}">${model.html}</div>` +
      `</div>`
  );

  const sign = String(opts.signature || "").trim();
  if (sign) {
    parts.push(
      `<div style="flex:none;margin-top:14px;font-size:11px;line-height:1.4;letter-spacing:.5px;text-align:right;color:${
        isCode ? ink : pal.text
      };opacity:.55;">${escapeHtml(sign)}</div>`
    );
  }

  parts.push("</div>");
  return parts.join("");
}

function cardBackground(model, opts) {
  if (model.kind === "code") return model.palette.codeBg;
  return (BACKGROUNDS.find((b) => b.id === opts.background) || BACKGROUNDS[0]).color;
}

function fontFor(model) {
  return model.palette.serif ? CARD_SERIF_STACK : CARD_FONT_STACK;
}

function cardFits(model, opts, zoom) {
  const ratio = RATIOS[opts.ratio] || RATIOS["3:4"];
  const h = measureHtmlHeight(buildCardHtml(model, opts, { measure: true, zoom }), ratio.w, "", {
    fontFamily: fontFor(model)
  });
  return h <= ratio.h;
}

/** 自动字号：金句 / 段落尽量放大，列表和代码先保持主题字号，放不下再小一点 */
function pickAutoZoom(model, opts) {
  const steps = model.kind === "quote" || model.kind === "text" ? [1.5, 1.3, 1.15, 1, 0.92, 0.85] : [1, 0.92, 0.85];
  for (const z of steps) {
    if (cardFits(model, opts, z)) return z;
  }
  return steps[steps.length - 1];
}

/* ------------------------------------------------------------------ */
/* 导流处理（只改卡片内容）                                            */
/* ------------------------------------------------------------------ */

/** 命中位置所在的 Markdown 链接 / 图片 / 自动链接，整段一起处理 */
function linkSpanAt(text, index, length) {
  const re = /(!?)\[([^\]\n]*)\]\(\s*<?[^)\s>]*>?(?:\s+"[^"\n]*")?\s*\)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m.index <= index && index + length <= m.index + m[0].length) {
      return { start: m.index, end: m.index + m[0].length, label: m[2] };
    }
  }
  const auto = /<((?:https?|ftp):\/\/[^>\s]+)>/gi;
  while ((m = auto.exec(text))) {
    if (m.index <= index && index + length <= m.index + m[0].length) {
      return { start: m.index, end: m.index + m[0].length, label: "" };
    }
  }
  return null;
}

function applyDrainFix(text, item, mode) {
  const len = item.match.length;
  if (text.substr(item.index, len) !== item.match) return text;
  const linkish = item.kind === "url" || item.kind === "domain";
  const span = linkish ? linkSpanAt(text, item.index, len) : null;
  if (span) {
    const label = span.label && span.label.trim() !== item.match ? span.label : "";
    const rep = mode === "replace" ? label + LINK_PLACEHOLDER : label;
    return text.slice(0, span.start) + rep + text.slice(span.end);
  }
  const rep = mode === "replace" ? LINK_PLACEHOLDER : "";
  return text.slice(0, item.index) + rep + text.slice(item.index + len);
}

function replaceAllLinks(text) {
  let out = text;
  for (let guard = 0; guard < 200; guard += 1) {
    const hit = scanDrainage(out).find((h) => h.kind === "url" || h.kind === "domain");
    if (!hit) break;
    const next = applyDrainFix(out, hit, "replace");
    if (next === out) break;
    out = next;
  }
  return out;
}

function contextOf(text, item) {
  const before = text.slice(Math.max(0, item.index - 10), item.index).replace(/\s+/g, " ");
  const after = text.slice(item.index + item.match.length, item.index + item.match.length + 10).replace(/\s+/g, " ");
  return (
    (item.index > 10 ? "…" : "") +
    escapeHtml(before) +
    `<mark>${escapeHtml(item.match)}</mark>` +
    escapeHtml(after) +
    (item.index + item.match.length + 10 < text.length ? "…" : "")
  );
}

/* ------------------------------------------------------------------ */
/* 弹窗                                                                */
/* ------------------------------------------------------------------ */

let openDialog = null;

/**
 * @param {object} args
 * @param {object} [args.selection]  见 cardMarkdownFromSelection；也可以直接给 markdown
 * @param {string} [args.markdown]
 * @param {Array}  [args.images]     长文的图片数组（state.images）
 * @param {string} [args.themeId]
 * @param {string} [args.title]      文稿标题（只用来起文件名 / 图文标题，不画进卡片）
 * @param {object|null} [args.source] currentDocSource()；非空即采集来的稿子
 * @param {(text:string)=>void} [args.toast]
 */
export function openCardDialog(args = {}) {
  if (openDialog) openDialog.close();

  const images = args.images || [];
  const toast = typeof args.toast === "function" ? args.toast : pageToast;
  const blocked = !!args.source;
  const markdown = (args.markdown != null ? String(args.markdown) : cardMarkdownFromSelection(args.selection, images)).trim();

  if (!markdown) {
    toast("选区里没有能出卡片的内容");
    return null;
  }

  const prefs = readPrefs();
  const opts = {
    ratio: RATIOS[prefs.ratio] ? prefs.ratio : "3:4",
    background: BACKGROUNDS.some((b) => b.id === prefs.background) ? prefs.background : "white",
    zoom: ZOOMS.some((z) => z.id === prefs.zoom) ? prefs.zoom : "auto",
    title: "",
    signature: "",
    autoZoom: 1
  };
  const docTitle = String(args.title || "").trim();
  let cardMd = markdown;
  let model = null;
  let previewUrl = "";
  let renderTimer = null;
  let typingTimer = null;
  let renderSeq = 0;
  let busy = false;

  /* ---------- 正文（预览 + 表单）；外壳交给 openModal，挂在 body 下（.card 有 backdrop-filter，放里面 fixed 会被困住） ---------- */
  const body = document.createElement("div");
  body.className = "card-dlg-body";
  body.innerHTML = `
        <div class="card-stage-wrap">
          <div class="card-stage" data-ratio="3:4">
            <img class="card-stage-img hidden" alt="卡片预览" />
            <div class="card-stage-empty"></div>
          </div>
          <div class="card-stage-meta"></div>
          <p class="card-hint">${escapeHtml(FONT_LICENSE_NOTE)}</p>
        </div>
        <div class="card-form">
          <div class="card-field">
            <span class="card-label" id="card-ratio-label">比例</span>
            <div class="seg" data-group="ratio" role="group" aria-labelledby="card-ratio-label">
              ${cardSegButtons(Object.keys(RATIOS).map((id) => ({ id, label: RATIOS[id].label })))}
            </div>
          </div>
          <div class="card-field card-field-bg">
            <span class="card-label" id="card-bg-label">底色</span>
            <div class="seg" data-group="background" role="group" aria-labelledby="card-bg-label">
              ${cardSegButtons(BACKGROUNDS)}
            </div>
          </div>
          <div class="card-field">
            <span class="card-label" id="card-zoom-label">文字大小</span>
            <div class="seg is-wrap" data-group="zoom" role="group" aria-labelledby="card-zoom-label">
              ${cardSegButtons(ZOOMS)}
            </div>
          </div>
          <label class="card-field">
            <span class="card-label">卡片标题 <em>可留空</em></span>
            <input class="card-input" data-field="title" type="text" maxlength="40" placeholder="例如：Git 救命命令 8 条" />
          </label>
          <label class="card-field">
            <span class="card-label">署名 <em>默认空，留空就不画</em></span>
            <input class="card-input" data-field="signature" type="text" maxlength="30" placeholder="不填" />
            <span class="card-sign-warn hidden"></span>
          </label>
          <label class="card-field">
            <span class="card-label">卡片内容 <em>Markdown，只改卡片不改原文</em></span>
            <textarea class="card-input card-md" data-field="markdown" spellcheck="false" rows="6"></textarea>
          </label>
          <div class="card-drain">
            <div class="card-drain-head">
              <span class="card-label">导流自查 <em>只提示，不拦截</em></span>
              <button type="button" class="link-btn hidden" data-act="replace-all">网址全部替换为${escapeHtml(LINK_PLACEHOLDER)}</button>
            </div>
            <ul class="card-drain-list"></ul>
          </div>
        </div>`;

  const $ = (sel) => body.querySelector(sel);
  const stage = $(".card-stage");
  const stageImg = $(".card-stage-img");
  const stageEmpty = $(".card-stage-empty");
  const stageMeta = $(".card-stage-meta");
  const mdInput = $('[data-field="markdown"]');
  const titleInput = $('[data-field="title"]');
  const signInput = $('[data-field="signature"]');
  const signWarn = $(".card-sign-warn");
  const drainList = $(".card-drain-list");
  const replaceAllBtn = $('[data-act="replace-all"]');
  const footNote = document.createElement("span");
  footNote.className = "card-foot-note";
  let btnDownload = null;
  let btnPhoto = null;
  let ctl = null;
  let closed = false;

  mdInput.value = cardMd;

  /* ---------- 有没有没出图的改动：标题、署名、卡片内容（比例 / 底色 / 字号点了就存，不算） ---------- */
  const snap = () => JSON.stringify([titleInput.value, signInput.value, cardMd]);
  let baseline = JSON.stringify(["", "", markdown]);
  const isDirty = () => !closed && !blocked && snap() !== baseline;

  openModal({
    title: "出卡片",
    text: "把选中的段落、列表、引用或代码块，按当前主题排成一张图。只改卡片，不改原文。",
    body,
    footNote,
    size: "l",
    className: "card-modal",
    maskClassName: "card-mask",
    buttons: [
      { id: "download", label: "下载 PNG", disabled: blocked, onClick: () => onDownload() },
      {
        id: "photo",
        label: "新建图文（本地）",
        kind: "primary",
        title: "在本地新建一篇图文，不会推送",
        disabled: blocked,
        onClick: () => onPhoto()
      }
    ],
    dirty: isDirty,
    discardText: "卡片标题、署名和改过的卡片内容还没出图，关掉就没了（原文不受影响）。",
    initialFocus: blocked ? undefined : titleInput,
    onOpen: (c) => {
      ctl = c;
      btnDownload = c.box.querySelector('.modal-actions [data-id="download"]');
      btnPhoto = c.box.querySelector('.modal-actions [data-id="photo"]');
    },
    onClose: cleanup
  });
  const mask = ctl ? ctl.mask : body.closest(".modal-mask");

  function syncSegs() {
    body.querySelectorAll(".seg[data-group]").forEach((seg) => {
      const group = seg.dataset.group;
      seg.querySelectorAll("button").forEach((b) => {
        const on = b.dataset.val === opts[group];
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false"); // U11
      });
    });
    stage.dataset.ratio = opts.ratio;
    const bgField = $(".card-field-bg");
    if (bgField) bgField.classList.toggle("is-disabled", !!model && model.kind === "code");
  }

  /** 进行中由 openModal 标 aria-busy / aria-disabled（不用 disabled，免得焦点掉到 body）；这里只管采集来的稿子一直禁用 */
  function setBusy(on, label) {
    busy = on;
    [btnDownload, btnPhoto].forEach((b) => {
      if (b) b.disabled = blocked;
    });
    if (on && label) footNote.textContent = label;
  }

  function rebuildModel() {
    const info = detectKind(cardMd);
    const palette = cardPalette(args.themeId, info.kind);
    model = {
      kind: info.kind,
      lang: info.lang,
      palette,
      html: contentHtml(cardMd, images, args.themeId, palette.styles)
    };
    const remote = (model.html.match(/<img\b[^>]*\bsrc="(?!data:)/gi) || []).length;
    model.remoteImages = remote;
  }

  function kindLabel(kind) {
    return { code: "代码卡（单色）", list: "速查卡", quote: "金句卡", text: "金句卡" }[kind] || "卡片";
  }

  function renderMeta() {
    if (!model) return;
    const ratio = RATIOS[opts.ratio];
    const z = zoomFor(opts);
    const fits = cardFits(model, opts, z);
    const bits = [
      `${kindLabel(model.kind)} · ${ratio.w * 3}×${ratio.h * 3}`,
      opts.zoom === "auto" ? `自动 ${Math.round(z * 100)}%` : `${Math.round(z * 100)}%`
    ];
    stageMeta.innerHTML =
      escapeHtml(bits.join(" · ")) +
      (fits ? "" : `<span class="card-warn">内容比卡片高，超出部分会被裁掉：可以调小文字、换 3:4，或删掉一些内容。</span>`) +
      (model.remoteImages
        ? `<span class="card-warn">有 ${model.remoteImages} 张网络图片不会嵌进卡片，显示为占位块。</span>`
        : "");
  }

  function renderDrain() {
    const hits = scanDrainage(cardMd);
    replaceAllBtn.classList.toggle("hidden", blocked || !hits.some((h) => h.kind === "url" || h.kind === "domain"));
    if (!hits.length) {
      drainList.innerHTML = `<li class="card-drain-ok">没发现网址、微信号、二维码字样、平台名或引导词。</li>`;
      return;
    }
    drainList.innerHTML = hits
      .map((h, i) => {
        const linkish = h.kind === "url" || h.kind === "domain";
        return `<li class="card-drain-item">
          <span class="card-drain-kind">${escapeHtml(DRAINAGE_LABEL[h.kind] || h.kind)}</span>
          <span class="card-drain-ctx">${contextOf(cardMd, h)}</span>
          <span class="card-drain-acts">
            ${linkish ? `<button type="button" class="link-btn" data-fix="replace" data-i="${i}">替换为${escapeHtml(LINK_PLACEHOLDER)}</button>` : ""}
            <button type="button" class="link-btn" data-fix="delete" data-i="${i}">删除</button>
          </span>
        </li>`;
      })
      .join("");
    drainList.querySelectorAll("button").forEach((b) => (b.disabled = blocked));
    drainList._hits = hits;
  }

  function renderSignWarn() {
    const hits = scanSignature(opts.signature);
    if (!hits.length) {
      signWarn.classList.add("hidden");
      signWarn.textContent = "";
      return;
    }
    const words = [...new Set(hits.map((h) => h.match))].slice(0, 4).map((w) => `「${w}」`).join("");
    signWarn.textContent = `署名里有 ${words}，小红书可能判为导流；建议只留名字。`;
    signWarn.classList.remove("hidden");
  }

  async function renderPreview() {
    if (blocked || !model) return;
    const seq = ++renderSeq;
    const ratio = RATIOS[opts.ratio];
    try {
      const blob = await renderHtmlToImage(buildCardHtml(model, opts), {
        width: ratio.w,
        height: ratio.h,
        scale: 2,
        format: "png",
        background: cardBackground(model, opts),
        fontFamily: fontFor(model)
      });
      if (seq !== renderSeq || closed) return;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(blob);
      stageImg.src = previewUrl;
      stageImg.classList.remove("hidden");
      stageEmpty.classList.add("hidden");
    } catch (err) {
      if (seq !== renderSeq) return;
      stageImg.classList.add("hidden");
      stageEmpty.classList.remove("hidden");
      stageEmpty.textContent = "预览没出来：" + (err && err.message ? err.message : String(err));
    }
  }

  function refresh({ content = false } = {}) {
    if (blocked) return;
    if (content || !model) rebuildModel();
    opts.autoZoom = opts.zoom === "auto" ? pickAutoZoom(model, opts) : 1;
    syncSegs();
    renderMeta();
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderPreview, 140);
  }

  function savePrefs() {
    writePrefs({ ratio: opts.ratio, background: opts.background, zoom: opts.zoom });
  }

  function fileName() {
    const ratio = RATIOS[opts.ratio];
    const base = safeFileName(opts.title || docTitle, "卡片");
    return `${base}-卡片-${ratio.file}.png`;
  }

  async function exportBlob() {
    const ratio = RATIOS[opts.ratio];
    return renderHtmlToImage(buildCardHtml(model, opts), {
      width: ratio.w,
      height: ratio.h,
      scale: 3,
      format: "png",
      background: cardBackground(model, opts),
      fontFamily: fontFor(model)
    });
  }

  /** 下载后弹窗留着（返回 false 给 openModal：不关）；下载过的内容算「用掉了」，再关不问 */
  async function onDownload() {
    if (blocked || busy || !model) return false;
    setBusy(true, "正在出图…");
    try {
      const blob = await exportBlob();
      downloadBlob(blob, fileName());
      baseline = snap();
      footNote.textContent = "已下载，图片只存在你的电脑上。";
    } catch (err) {
      footNote.textContent = "出图失败：" + (err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
    }
    return false;
  }

  /** 新建成功就关（返回 true）；失败留着并说明（返回 false） */
  async function onPhoto() {
    if (blocked || busy || !model) return false;
    setBusy(true, "正在出图并新建图文…");
    try {
      const ratio = RATIOS[opts.ratio];
      const blob = await exportBlob();
      const dataUrl = await blobToDataUrl(blob);
      const id = await createPhotoDoc({
        title: opts.title || docTitle,
        body: "",
        images: [{ dataUrl, filename: `card-01-${ratio.file}.png`, width: ratio.w * 3, height: ratio.h * 3 }]
      });
      openPhotoDoc(id);
      baseline = snap();
      busy = false;
      toast("已在本地新建一篇图文，在新标签页里打开了", { tone: "success" });
      return true;
    } catch (err) {
      footNote.textContent = "新建图文失败：" + (err && err.message ? err.message : String(err));
      setBusy(false);
      return false;
    }
  }

  /** openModal 关掉之后（×、Esc、遮罩、新建成功、被新开的卡片弹窗顶掉）收尾 */
  function cleanup() {
    if (closed) return;
    closed = true;
    clearTimeout(renderTimer);
    clearTimeout(typingTimer);
    renderSeq += 1;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
    if (openDialog && openDialog.mask === mask) openDialog = null;
  }

  function close() {
    if (ctl) ctl.close(null);
    else cleanup();
  }

  /* ---------- 事件 ---------- */
  body.querySelectorAll(".seg[data-group]").forEach((seg) => {
    seg.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-val]");
      if (!btn || blocked) return;
      opts[seg.dataset.group] = btn.dataset.val;
      savePrefs();
      refresh();
    });
  });

  titleInput.addEventListener("input", () => {
    opts.title = titleInput.value;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => refresh(), 120);
  });
  signInput.addEventListener("input", () => {
    opts.signature = signInput.value;
    renderSignWarn();
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => refresh(), 120);
  });
  mdInput.addEventListener("input", () => {
    cardMd = mdInput.value;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      renderDrain();
      refresh({ content: true });
    }, 220);
  });

  drainList.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-fix]");
    if (!btn || blocked) return;
    const hit = (drainList._hits || [])[Number(btn.dataset.i)];
    if (!hit) return;
    cardMd = applyDrainFix(cardMd, hit, btn.dataset.fix);
    mdInput.value = cardMd;
    renderDrain();
    refresh({ content: true });
  });
  replaceAllBtn.addEventListener("click", () => {
    if (blocked) return;
    cardMd = replaceAllLinks(cardMd);
    mdInput.value = cardMd;
    renderDrain();
    refresh({ content: true });
  });

  /* ---------- 初始状态 ---------- */
  renderDrain();
  if (blocked) {
    // 采集来的他人内容：不渲染、不出图，只说明原因
    body.querySelectorAll(".card-form button, .card-form input, .card-form textarea").forEach((el) => {
      el.disabled = true;
    });
    stageEmpty.textContent = SOURCE_NOTE;
    stageEmpty.classList.add("is-blocked");
    footNote.textContent = SOURCE_NOTE;
    footNote.classList.add("is-blocked");
    setBusy(false);
    syncSegs();
  } else {
    stageEmpty.textContent = "正在排版…";
    footNote.textContent = "卡片里不会出现任何作者信息；新建图文只存在本地，不会推送。";
    setBusy(false);
    refresh({ content: true });
  }

  openDialog = { mask, close };
  return openDialog;
}
