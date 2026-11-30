/**
 * 墨川 inkstream — 长文拆卡 v0（#9）
 *
 * 长文 → 第一页封面 + 按内容分页的 360×480 卡片。
 *   - 遇到二级标题或 `---` 强制分页
 *   - 用 measureHtmlHeight 按块排版，放不下就移到下一页
 *   - 代码块 / 列表按行或按项续页
 *   - 单段比一页还长时询问用户：继续（可能截断）或取消
 *   - 预览逐页做导流扫描，可以一键把本页网址替换成「（链接见原文）」
 *   - 导出的纯文字页是 PNG，带图片的页是质量 0.9 的 JPEG
 *   - 采集来的稿子不允许拆卡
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
import { createPhotoDoc, openPhotoDoc, PHOTO_IMAGE_LIMIT } from "./photo-docs.js";
import { scanDrainage, LINK_PLACEHOLDER } from "../shared/drainage.js";
import { makeZip } from "../shared/zip.js";
import { safeFileName } from "./export.js";

const PAGE = { w: 360, h: 480, padX: 28, padTop: 30, padBottom: 36, footer: 18 };
const CONTENT_W = PAGE.w - PAGE.padX * 2;
const CONTENT_H = PAGE.h - PAGE.padTop - PAGE.padBottom - PAGE.footer;

const PLATFORM_LIMITS = [
  { id: "xhs", name: "小红书", limit: 18 },
  { id: "wechat_photo", name: "公众号贴图", limit: 20 },
  { id: "instagram", name: "Instagram", limit: 10 },
  { id: "x", name: "X", limit: 4 },
  { id: "facebook", name: "Facebook", limit: 10 }
];

function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

function coverHtml(title, total, theme) {
  const pal = pageChrome(theme);
  const text = String(title || "").trim() || "未命名文章";
  const size = text.length > 22 ? 25 : text.length > 14 ? 29 : text.length > 8 ? 34 : 39;
  const serif = /serif/i.test(String(theme.body || ""));
  return `<div style="box-sizing:border-box;width:${PAGE.w}px;height:${PAGE.h}px;padding:38px 34px 30px;background:#ffffff;position:relative;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between;font-family:${
    serif ? CARD_SERIF_STACK : CARD_FONT_STACK
  };">
    <div style="font-size:10px;letter-spacing:3px;color:${pal.accent};font-weight:600;">CARD NOTES</div>
    <div>
      <div style="width:36px;height:3px;border-radius:2px;background:${pal.accent};margin-bottom:22px;"></div>
      <div style="font-size:${size}px;font-weight:800;line-height:1.28;letter-spacing:.2px;color:${
        theme.textColor || "#37352f"
      };">${escapeHtml(text)}</div>
      <div style="margin-top:20px;font-size:12px;line-height:1.7;color:#9b9a97;">${total} 张卡片</div>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;font-size:9px;letter-spacing:1.8px;color:${pal.muted};">
      <span>01</span><span>01 / ${pad(total)}</span>
    </div>
  </div>`;
}

function contentPageHtml(page, index, total, theme) {
  const pal = pageChrome(theme);
  const serif = /serif/i.test(String(theme.body || ""));
  return `<div style="box-sizing:border-box;width:${PAGE.w}px;height:${PAGE.h}px;padding:${PAGE.padTop}px ${
    PAGE.padX
  }px ${PAGE.padBottom}px;background:#ffffff;position:relative;overflow:hidden;font-family:${
    serif ? CARD_SERIF_STACK : CARD_FONT_STACK
  };">
    <div style="${theme.body}">${page.blocks.map((b) => b.html).join("\n")}</div>
    <div style="position:absolute;left:${PAGE.padX}px;right:${PAGE.padX}px;bottom:14px;display:flex;align-items:center;justify-content:space-between;font-size:9px;letter-spacing:1.6px;color:${
      pal.muted
    };">
      <span></span><span>${pad(index + 1)} / ${pad(total)}</span>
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

/**
 * @param {object} args
 * @param {string} args.title
 * @param {string} args.markdown
 * @param {Array} args.images
 * @param {string} args.themeId
 * @param {object|null} [args.source] currentDocSource()；非空调出提示并禁用
 * @param {(text:string)=>void} [args.toast]
 */
export function openCardSplit(args = {}) {
  if (openDialog) openDialog.close();

  const toast = typeof args.toast === "function" ? args.toast : (t) => window.alert(t);
  const source = args.source || null;
  const title = String(args.title || "").trim() || "未命名文章";
  const markdown = String(args.markdown || "");
  const themeId = args.themeId || "ink";
  const theme = themeStyles(themeId);

  if (!markdown.trim()) {
    toast("先写点内容再拆卡");
    return null;
  }

  let askedTooLong = false;
  const askTooLong = (block) => {
    if (source) return false;
    if (askedTooLong) return true;
    askedTooLong = true;
    return window.confirm(
      "有一段内容（" +
        (block.tag === "p" ? "段落" : block.tag === "blockquote" ? "引用" : "内容") +
        "）比一页还长。继续会截断显示，确定继续吗？"
    );
  };

  const blocks = blocksFromMarkdown(markdown, args.images || [], themeId, theme);
  const contentPages = paginate(blocks, theme, askTooLong);
  if (!contentPages) {
    toast("已取消拆卡");
    return null;
  }
  const pages = [
    { kind: "cover", text: title, hasImage: false },
    ...contentPages
  ];
  const total = pages.length;

  const mask = document.createElement("div");
  mask.className = "modal-mask split-mask";
  mask.innerHTML = `
    <div class="modal split-modal" role="dialog" aria-modal="true" aria-labelledby="split-title">
      <div class="modal-head">
        <div>
          <h2 id="split-title">拆成卡片</h2>
          <p id="split-summary"></p>
        </div>
        <button type="button" class="icon-btn" data-act="close" aria-label="关闭">×</button>
      </div>
      <div class="split-body">
        <div id="split-platforms" class="split-platforms"></div>
        <div id="split-pages" class="split-pages"></div>
        <p class="split-hint">
          纯文字页导出 PNG，带图片的页导出质量 0.9 的 JPEG。卡片里不会出现作者信息或墨川标识；
          导流提示只标出来，不会自动拦截。
        </p>
      </div>
      <div class="modal-foot split-foot">
        <div id="split-foot-note" class="split-foot-note"></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-act="download">打包下载</button>
          <button type="button" class="btn primary" data-act="photo">生成图文草稿</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const $ = (sel) => mask.querySelector(sel);
  const pagesBox = $("#split-pages");
  const platformsBox = $("#split-platforms");
  const footNote = $("#split-foot-note");
  const btnDownload = $('[data-act="download"]');
  const btnPhoto = $('[data-act="photo"]');
  const previewUrls = [];
  let busy = false;
  let cancelled = false;

  $("#split-summary").textContent = `${title} · 共 ${total} 页（第 1 页是封面）`;

  const limits = PLATFORM_LIMITS.map((p) => {
    const over = total > p.limit;
    return `<span class="split-limit${over ? " is-over" : ""}">${p.name} ≤ ${p.limit} · ${
      over ? `超出 ${total - p.limit} 张` : "够用"
    }</span>`;
  });
  platformsBox.innerHTML = `<span class="split-limits-label">各平台张数上限</span>${limits.join("")}`;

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

  function updateDrain(page, i) {
    if (page.kind === "cover") {
      page.card.querySelector(".split-page-drain").innerHTML = "";
      return;
    }
    const hits = scanDrainage(page.text || "");
    const urls = hits.filter((h) => URL_KINDS.has(h.kind));
    const others = hits.filter((h) => !URL_KINDS.has(h.kind));
    const box = page.card.querySelector(".split-page-drain");
    if (!hits.length) {
      box.innerHTML = `<span class="split-drain-ok">没发现导流字样</span>`;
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

  async function renderThumb(page, i) {
    if (cancelled) return;
    const img = page.card.querySelector(".split-page-img");
    const loading = page.card.querySelector(".split-page-loading");
    try {
      const blob = await pageBlob(page, i, total, theme, 1);
      if (cancelled || !img.isConnected) return;
      const url = URL.createObjectURL(blob);
      previewUrls.push(url);
      img.src = url;
      img.hidden = false;
      loading.hidden = true;
    } catch (err) {
      loading.textContent = "预览没出来：" + (err && err.message ? err.message : String(err));
    }
  }

  async function renderAllThumbs() {
    for (let i = 0; i < pages.length; i += 1) {
      if (cancelled) return;
      footNote.textContent = `正在生成预览 ${i + 1} / ${pages.length}…`;
      await renderThumb(pages[i], i);
      updateDrain(pages[i], i);
    }
    if (cancelled) return;
    footNote.textContent = "预览好了。下载或生成图文时才会按 3 倍尺寸重新出图。";
    setBusy(false);
  }

  function setBusy(on) {
    busy = on;
    btnDownload.disabled = on || !!source;
    btnPhoto.disabled = on || !!source;
  }

  async function pageBlob(page, index, count, th, scale) {
    if (page.kind === "cover") {
      return renderHtmlToImage(coverHtml(title, count, th), {
        width: PAGE.w,
        height: PAGE.h,
        scale,
        format: "png",
        background: "#ffffff",
        fontFamily: /serif/i.test(String(th.body || "")) ? CARD_SERIF_STACK : CARD_FONT_STACK
      });
    }
    const format = page.hasImage ? "jpeg" : "png";
    return renderHtmlToImage(contentPageHtml(page, index, count, th), {
      width: PAGE.w,
      height: PAGE.h,
      scale,
      format,
      quality: 0.9,
      background: "#ffffff",
      fontFamily: /serif/i.test(String(th.body || "")) ? CARD_SERIF_STACK : CARD_FONT_STACK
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

  async function onDownload() {
    if (busy || source) return;
    setBusy(true);
    try {
      const files = await exportPages();
      const base = safeFileName(title, "卡片");
      const entries = files.map((f, i) => ({
        name: `${base}/${pad(i + 1)}.${f.ext}`,
        blob: f.blob
      }));
      footNote.textContent = "正在打包…";
      const zip = await makeZip(entries);
      downloadBlob(zip, `${base}-卡片.zip`);
      footNote.textContent = `已下载 ${files.length} 张卡片（${base}-卡片.zip）。`;
    } catch (err) {
      footNote.textContent = "打包失败：" + (err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
    }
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

  async function onPhoto() {
    if (busy || source) return;
    if (total > PHOTO_IMAGE_LIMIT) {
      const ok = window.confirm(
        `一共 ${total} 张，图文页最多放 ${PHOTO_IMAGE_LIMIT} 张。继续只会导入前 ${PHOTO_IMAGE_LIMIT} 张，剩下的请用「打包下载」。`
      );
      if (!ok) return;
    }
    setBusy(true);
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
      const body = headings.length ? headings.map((h) => `- ${h}`).join("\n") : "";
      const id = await createPhotoDoc({ title, body, images });
      openPhotoDoc(id);
      toast(`已新建图文草稿（${keep} 张图，只在本地），在新标签页里打开了`);
      close();
    } catch (err) {
      footNote.textContent = "生成图文失败：" + (err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    cancelled = true;
    previewUrls.forEach((url) => URL.revokeObjectURL(url));
    document.removeEventListener("keydown", onKey, true);
    mask.remove();
    if (openDialog && openDialog.mask === mask) openDialog = null;
  }

  function onKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }

  mask.addEventListener("mousedown", (e) => {
    if (e.target === mask) close();
  });
  $('[data-act="close"]').addEventListener("click", close);
  btnDownload.addEventListener("click", onDownload);
  btnPhoto.addEventListener("click", onPhoto);
  pagesBox.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-replace]");
    if (!btn) return;
    const i = Number(btn.dataset.replace);
    const page = pages[i];
    if (!page) return;
    replacePageUrls(page);
    updateDrain(page, i);
    // 替换后重新生成这一页的缩略图
    const img = page.card.querySelector(".split-page-img");
    if (img) {
      img.hidden = true;
      const loading = page.card.querySelector(".split-page-loading");
      if (loading) {
        loading.hidden = false;
        loading.textContent = "重新排版…";
      }
    }
    await renderThumb(page, i);
    footNote.textContent = "已替换本页网址（只改卡片，不改原文）。";
  });

  document.addEventListener("keydown", onKey, true);

  if (source) {
    pagesBox.classList.add("is-blocked");
    footNote.textContent = "这篇来自采集，拆卡只用于你自己写的内容。";
    footNote.classList.add("is-blocked");
    setBusy(false);
    // 仍然生成预览，方便看清楚为什么不能用；但下载和图文按钮保持禁用
    renderAllThumbs();
  } else {
    setBusy(true);
    footNote.textContent = "正在生成预览…";
    renderAllThumbs();
  }

  openDialog = { mask, close };
  return openDialog;
}
