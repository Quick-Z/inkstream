/**
 * 墨川 inkstream — Markdown 流水线
 *
 * 把一篇 Markdown 拆成「可以顺序粘贴的内容段」：
 *   [{ type: 'html', html }, { type: 'image', image }, ...]
 * 好处是富文本编辑器可以一段一段粘，图片逐张走平台自己的上传器。
 *
 * 同时也产出「把本地图片换成 inkstream-img:id 占位符」的 Markdown，
 * 交给 Markdown 类平台（掘金/思否/CSDN/博客园）在上传完图片后替换成真实地址。
 */

import { themeStyles, applyStyles, styleFor } from "./themes.js";

const md = window.markdownit({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false
});

const IMG_SCHEME = "inkstream-img:";

/* ------------------------------------------------------------------ */
/* 图片解析                                                            */
/* ------------------------------------------------------------------ */

/** 段落里夹着的本地图片（列表、引用里常见）没法单独成段，这里换成本地 dataURL 保证预览可见 */
function inlineLocalImages(html, index) {
  if (!html || html.indexOf("<img") === -1) return html;
  const box = document.createElement("div");
  box.innerHTML = html;
  box.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    const hit = resolveImage(src, index);
    if (hit) img.setAttribute("src", hit.dataUrl);
  });
  return box.innerHTML;
}

function normalizePath(p) {
  return String(p || "")
    .replace(/^\.\//, "")
    .replace(/\\/g, "/")
    .trim();
}

/**
 * 建立索引：完整相对路径 + 文件名（小写）都能命中
 */
function buildImageIndex(images) {
  const byPath = new Map();
  const byName = new Map();
  const byId = new Map();
  for (const img of images) {
    if (img.id) byId.set(img.id, img);
    const path = normalizePath(img.path || img.filename);
    byPath.set(path.toLowerCase(), img);
    const base = path.split("/").pop().toLowerCase();
    if (!byName.has(base)) byName.set(base, img);
  }
  return { byPath, byName, byId };
}

function resolveImage(src, index) {
  const raw = String(src || "");
  if (raw.startsWith(IMG_SCHEME)) {
    return index.byId.get(raw.slice(IMG_SCHEME.length)) || null;
  }
  const clean = normalizePath(decodeURIComponentSafe(src)).replace(/^\/+/, "");
  if (!clean) return null;
  if (/^(https?:|data:|blob:)/i.test(clean)) return null;
  const lower = clean.toLowerCase();
  if (index.byPath.has(lower)) return index.byPath.get(lower);
  const base = lower.split("/").pop();
  if (index.byName.has(base)) return index.byName.get(base);
  const suffixHit = [...index.byPath.keys()].find((k) => lower.endsWith(k) || k.endsWith(lower));
  if (suffixHit) return index.byPath.get(suffixHit);
  return null;
}

function decodeURIComponentSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return s;
  }
}

/* ------------------------------------------------------------------ */
/* 正文拆分                                                            */
/* ------------------------------------------------------------------ */

// markdown-it 的 Token 构造器（从解析结果里取，避免依赖内部导出）
const TokenCtor = md.parse("a", {})[0].constructor;

function inlineFragment(children) {
  const token = new TokenCtor("inline", "", 0);
  token.children = children;
  token.content = "";
  return md.renderer.render([token], md.options, {});
}

/**
 * 只扫图片：把正文里的本地图片引用换成 inkstream-img:占位符，
 * 并按出现顺序返回用到的图片（导出 zip 时按这个顺序编号 01、02…）
 * @returns {{markdown: string, usedImages: Array}}
 */
function scanImages(markdown, images) {
  const index = buildImageIndex(images || []);
  const used = new Map();
  const imageRe = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
  const resolved = String(markdown || "").replace(imageRe, (whole, alt, src) => {
    const hit = resolveImage(src, index);
    if (!hit) return whole;
    used.set(hit.id, hit);
    return `![${alt}](${IMG_SCHEME}${hit.id})`;
  });
  return { markdown: resolved, usedImages: [...used.values()] };
}

/**
 * @param {string} markdown
 * @param {Array} images  [{id, filename, dataUrl, path}]
 * @param {string} themeId
 * @returns {{segments: Array, resolvedMarkdown: string, title: string}}
 */
function buildSegments(markdown, images, themeId = "ink") {
  const index = buildImageIndex(images || []);
  const tokens = md.parse(markdown || "", {});
  const segments = [];

  // 先把 Markdown 里的本地图片引用统一换成占位符
  const scanned = scanImages(markdown, images);
  const resolved = scanned.markdown;
  const used = new Map(scanned.usedImages.map((img) => [img.id, img]));

  const pushHtml = (html) => {
    if (!html || !html.trim()) return;
    const styled = inlineLocalImages(applyStyles(html, themeId), index);
    segments.push({
      type: "html",
      html: styled,
      text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
    });
  };

  let buffer = [];
  const flushBuffer = () => {
    if (!buffer.length) return;
    pushHtml(md.renderer.render(buffer, md.options, {}));
    buffer = [];
  };

  let dropParagraphClose = false;

  for (const token of tokens) {
    if (dropParagraphClose && token.type === "paragraph_close" && token.level === 0) {
      dropParagraphClose = false;
      continue;
    }
    if (token.type !== "inline" || token.level !== 1) {
      buffer.push(token);
      continue;
    }
    const children = token.children || [];
    const hasImage = children.some((c) => c.type === "image" && resolveImage(c.attrGet("src") || "", index));
    if (!hasImage) {
      buffer.push(token);
      continue;
    }

    // 把图片所在的空段落壳子摘掉，避免留下空 <p>
    if (buffer.length && buffer[buffer.length - 1].type === "paragraph_open") buffer.pop();
    flushBuffer();
    dropParagraphClose = true;

    let inlineBuf = [];
    const flushInline = () => {
      if (!inlineBuf.length) return;
      const inner = inlineFragment(inlineBuf);
      pushHtml("<p>" + inner + "</p>");
      inlineBuf = [];
    };

    for (const child of children) {
      if (child.type !== "image") {
        inlineBuf.push(child);
        continue;
      }
      const src = child.attrGet("src") || "";
      const alt = child.content || "";
      const hit = resolveImage(src, index);
      if (!hit) {
        inlineBuf.push(child);
        continue;
      }
      flushInline();
      segments.push({ type: "image", image: hit, alt });
      used.set(hit.id, hit);
    }
    flushInline();
  }
  flushBuffer();

  return { segments, resolvedMarkdown: resolved, usedImages: [...used.values()] };
}

/** 图片引用格式：internal = inkstream-img:<id>，path = 原来的相对路径 */
function rewriteImageRefs(markdown, images, mode = "internal") {
  const index = buildImageIndex(images || []);
  const re = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
  let changed = 0;
  const out = String(markdown || "").replace(re, (whole, alt, src) => {
    const raw = String(src);
    if (mode === "path") {
      if (!raw.startsWith(IMG_SCHEME)) return whole;
      const hit = index.byId.get(raw.slice(IMG_SCHEME.length));
      if (!hit) return whole;
      const path = String(hit.path || hit.filename || "").replace(/ /g, "%20");
      if (!path) return whole;
      changed += 1;
      return `![${alt}](${path})`;
    }
    if (raw.startsWith(IMG_SCHEME)) return whole;
    const hit = resolveImage(raw, index);
    if (!hit) return whole;
    changed += 1;
    return `![${alt}](${IMG_SCHEME}${hit.id})`;
  });
  return { markdown: out, changed, matched: changed };
}

/** 预览用：把图片段替换成 dataUrl 的 <img> */
function previewHtml(segments, themeId) {
  const theme = themeStyles(themeId);
  return segments
    .map((seg) => {
      if (seg.type === "html") return seg.html;
      const alt = (seg.alt || seg.image.filename || "").replace(/"/g, "&quot;");
      return `<img src="${seg.image.dataUrl}" alt="${alt}" style="${theme.img}">`;
    })
    .join("\n");
}

export { buildSegments, previewHtml, applyStyles, styleFor, rewriteImageRefs, scanImages, IMG_SCHEME };
