/**
 * 墨川 — Markdown 流水线
 *
 * 把一篇 Markdown 拆成「可以顺序粘贴的内容段」：
 *   [{ type: 'html', html }, { type: 'image', image }, ...]
 * 好处是富文本编辑器可以一段一段粘，图片逐张走平台自己的上传器。
 *
 * 同时也产出「把本地图片换成 inkstream-img:id 占位符」的 Markdown，
 * 交给 Markdown 类平台（掘金/思否/CSDN/博客园）在上传完图片后替换成真实地址。
 */

import { themeStyles, applyStyles, styleFor } from "./themes.js";
import { useInkstreamSyntax, portableMarkdown as portableWith, syntaxUsage, calloutLabel } from "../shared/md-syntax.js";

const md = window.markdownit({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false
});
// 墨川私有语法（下划线等）统一在 shared/md-syntax.js 注册，别再单独 use 某个插件
useInkstreamSyntax(md);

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

/* ------------------------------------------------------------------ */
/* 外链改写（公众号：保留 / 转文末引用 / 只留文字）                      */
/* ------------------------------------------------------------------ */

const LINK_MODES = ["keep", "footnote", "text"];

/** 默认视为平台站内链接的域名（公众号） */
const DEFAULT_INTERNAL_HOSTS = ["mp.weixin.qq.com", "weixin.qq.com"];

/** 平台站内链接原样保留；hosts 由调用方按平台传入 */
function isInternalHref(href, hosts = DEFAULT_INTERNAL_HOSTS) {
  try {
    const host = new URL(String(href || "")).hostname.toLowerCase();
    return (hosts || DEFAULT_INTERNAL_HOSTS).some((h) => host === h || host.endsWith("." + h));
  } catch (e) {
    return false;
  }
}

/** 比较「链接文字是不是就是网址本身」时忽略协议、www 和末尾斜杠 */
function looseUrl(s) {
  return String(s || "")
    .trim()
    .replace(/^mailto:/i, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function plainOfChildren(children) {
  return children
    .map((c) => {
      if (c.type === "text" || c.type === "code_inline") return c.content || "";
      if (c.type === "image") return c.content || "";
      if (c.type === "softbreak" || c.type === "hardbreak") return " ";
      return "";
    })
    .join("");
}

/** 找到和 children[i]（link_open）配对的 link_close 下标；找不到返回 -1 */
function matchLinkClose(children, i) {
  let depth = 0;
  for (let j = i; j < children.length; j++) {
    if (children[j].type === "link_open") depth += 1;
    else if (children[j].type === "link_close") {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/**
 * 在 md.parse 的结果上改写链接（原地改 inline token 的 children）
 * - footnote：外链去掉，文字后补上标 [n]，返回文末要列出的引用；
 *   linkify 出来的裸网址（文字就是网址）只变成纯文本，不编号；同一网址共用编号
 * - text：外链去掉，只留文字
 * mp.weixin.qq.com 的链接两种模式都原样保留
 * @returns {Array<{n:number, text:string, href:string}>}
 */
function rewriteLinkTokens(tokens, mode, supStyle, internalHosts = DEFAULT_INTERNAL_HOSTS) {
  const refs = [];
  if (mode !== "footnote" && mode !== "text") return refs;
  const byHref = new Map();

  const rewrite = (children) => {
    const out = [];
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      if (c.type !== "link_open") {
        out.push(c);
        continue;
      }
      const end = matchLinkClose(children, i);
      if (end < 0) {
        out.push(c);
        continue;
      }
      const href = c.attrGet("href") || "";
      const inner = children.slice(i + 1, end);
      if (isInternalHref(href, internalHosts)) {
        out.push(...children.slice(i, end + 1));
        i = end;
        continue;
      }
      // 去掉 <a> 外壳，只留里面的文字（以及链接里的图片）
      out.push(...inner);
      i = end;
      if (mode !== "footnote") continue;
      if (!/^https?:\/\//i.test(href)) continue;
      const text = plainOfChildren(inner).replace(/\s+/g, " ").trim();
      const bare =
        c.markup === "linkify" || c.markup === "autolink" || !text || looseUrl(text) === looseUrl(href);
      if (bare) continue;
      let n = byHref.get(href);
      if (!n) {
        n = refs.length + 1;
        byHref.set(href, n);
        refs.push({ n, text, href });
      }
      const sup = new TokenCtor("html_inline", "", 0);
      sup.content = `<sup style="${supStyle}">[${n}]</sup>`;
      out.push(sup);
    }
    return out;
  };

  for (const token of tokens) {
    if (token.type === "inline" && token.children && token.children.length) {
      token.children = rewrite(token.children);
    }
  }
  return refs;
}

/** 文末「参考链接」：纯文本，不可点 */
function referencesHtml(refs, theme) {
  const esc = md.utils.escapeHtml;
  const size = bodyFontSize(theme);
  const small = Math.max(12, Math.round(size * 0.86));
  const lines = refs
    .map(
      (r) =>
        `<p style="margin:4px 0;font-size:${small}px;line-height:1.7;color:#888888;word-break:break-all;">[${r.n}] ${esc(
          r.text
        )}：${esc(md.normalizeLinkText(r.href))}</p>`
    )
    .join("");
  return `<p style="margin-top:2em;"><strong>参考链接</strong></p>${lines}`;
}

function bodyFontSize(theme) {
  const m = /font-size:\s*([\d.]+)px/.exec((theme && theme.body) || "");
  return m ? Number(m[1]) : 15;
}

function supStyleFor(theme) {
  const size = bodyFontSize(theme);
  const accent = (theme && theme.accent) || "#2383e2";
  return `color:${accent};font-size:${Math.max(10, Math.round(size * 0.72))}px;line-height:0;vertical-align:super;margin:0 1px;`;
}

/**
 * 推送面板的导流自查用：正文里可点的外链（不含 mp.weixin.qq.com）和正文纯文本
 * @returns {{links: Array<{href:string,text:string,bare:boolean}>, text: string}}
 */
function inspectLinks(markdown, options = {}) {
  const internalHosts = Array.isArray(options.internalHosts) ? options.internalHosts : DEFAULT_INTERNAL_HOSTS;
  const tokens = md.parse(markdown || "", {});
  const links = [];
  const parts = [];
  for (const token of tokens) {
    if (token.type === "fence" || token.type === "code_block") {
      parts.push(token.content || "");
      continue;
    }
    if (token.type !== "inline" || !token.children) continue;
    const children = token.children;
    parts.push(plainOfChildren(children));
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      if (c.type !== "link_open") continue;
      const href = c.attrGet("href") || "";
      if (!/^https?:\/\//i.test(href) || isInternalHref(href, internalHosts)) continue;
      const end = matchLinkClose(children, i);
      const text = plainOfChildren(children.slice(i + 1, end < 0 ? children.length : end)).trim();
      links.push({
        href,
        text,
        bare: c.markup === "linkify" || c.markup === "autolink" || !text || looseUrl(text) === looseUrl(href)
      });
    }
  }
  return { links, text: parts.join("\n") };
}

/* ------------------------------------------------------------------ */
/* 墨川私有语法 → 平台能显示的 HTML（编辑区不走这里，只有预览、卡片、推送）   */
/* ------------------------------------------------------------------ */

/**
 * 在套好主题样式的 HTML 上做最后一步：
 *   - 提示框（P1-4）：开头插一段加粗的「💡 提示」（真实文字，平台清掉样式也看得出来）；
 *     degrade.callout === "quote" 时底色换回普通引用样式（知乎）
 *   - 高亮（P1-5）：<mark> 换成带底色的 <span>（公众号）；degrade.mark === "strong" 时降成加粗
 *   - 待办（P1-8）：列表项前面写真实字符 ☐ / ☑
 *   - 图注（P1-9）：段落里带 title 的图片（没拆成单独图片段的那些），段落后面跟一段居中灰字
 * @param {string} html
 * @param {object} theme   themeStyles() 的结果
 * @param {{mark?: "span"|"strong"|"text", callout?: "box"|"quote"}} degrade
 */
function decorateOutput(html, theme, degrade = {}) {
  if (!html || !/data-callout|<mark|data-checked|<img[^>]*\stitle=/.test(html)) return html;
  const box = document.createElement("div");
  box.innerHTML = html;
  const t = theme || {};

  box.querySelectorAll("blockquote[data-callout]").forEach((q) => {
    const label = calloutLabel(q.getAttribute("data-callout"), q.getAttribute("data-callout-title"));
    [...q.children].forEach((c) => {
      if (c.tagName === "P" && !c.textContent.trim() && !c.querySelector("img")) c.remove();
    });
    const head = document.createElement("p");
    head.setAttribute("style", t.calloutLabel || t.p || "");
    const strong = document.createElement("strong");
    strong.setAttribute("style", t.strong || "");
    strong.textContent = label;
    head.appendChild(strong);
    q.insertBefore(head, q.firstChild);
    if (degrade.callout === "quote") q.setAttribute("style", t.blockquote || "");
    const last = q.lastElementChild;
    if (last && last !== head && (last.tagName === "P" || last.tagName === "UL" || last.tagName === "OL")) {
      last.setAttribute("style", (last.getAttribute("style") || "") + "margin-bottom:0;");
    }
    q.removeAttribute("data-callout");
    q.removeAttribute("data-callout-title");
  });

  box.querySelectorAll("mark").forEach((m) => {
    const mode = degrade.mark || "span";
    if (mode === "text") {
      m.replaceWith(...m.childNodes);
      return;
    }
    const el = document.createElement(mode === "strong" ? "strong" : "span");
    el.setAttribute("style", mode === "strong" ? t.strong || "" : m.getAttribute("style") || t.mark || "");
    while (m.firstChild) el.appendChild(m.firstChild);
    m.replaceWith(el);
  });

  box.querySelectorAll("li[data-checked]").forEach((li) => {
    const done = li.getAttribute("data-checked") === "true";
    // 松散列表是 li > p：字符写进第一段，别单独占一行
    const first = li.firstElementChild;
    const leadText = first ? [...li.childNodes].slice(0, [...li.childNodes].indexOf(first)).map((n) => n.textContent).join("") : "x";
    const host = first && first.tagName === "P" && !leadText.trim() ? first : li;
    host.insertBefore(document.createTextNode(done ? "☑ " : "☐ "), host.firstChild);
    li.removeAttribute("data-checked");
  });

  // 图注按图片所在的段落归组（紧凑列表里图片直接挂在 li 下）；表格里的图不加
  const groups = new Map();
  box.querySelectorAll("img[title]").forEach((img) => {
    const cap = (img.getAttribute("title") || "").trim();
    const host = img.closest("p, li, td, th");
    if (!cap || !host || host.tagName === "TD" || host.tagName === "TH") return;
    if (!groups.has(host)) groups.set(host, []);
    groups.get(host).push(cap);
  });
  groups.forEach((caps, host) => {
    const cap = document.createElement("p");
    cap.setAttribute("style", t.caption || "text-align:center;font-size:13px;color:#888888;");
    cap.textContent = caps.join(" / ");
    if (host.tagName === "P") host.after(cap);
    else {
      const sub = [...host.children].find((c) => c.tagName === "UL" || c.tagName === "OL");
      host.insertBefore(cap, sub || null);
    }
  });

  return box.innerHTML;
}

/**
 * 图片引用 `![alt](src "图注")`：第 3 组是带前导空白的 title 原文（P1-9 图注），改写地址时原样接回去。
 * title 里允许 `\"` 转义和右括号。
 */
const IMAGE_REF_RE = /!\[([^\]]*)\]\(\s*([^)\s]+)(\s+"(?:[^"\\\n]|\\.)*")?\s*\)/g;

/**
 * 只扫图片：把正文里的本地图片引用换成 inkstream-img:占位符，
 * 并按出现顺序返回用到的图片（导出 zip 时按这个顺序编号 01、02…）
 * @returns {{markdown: string, usedImages: Array}}
 */
function scanImages(markdown, images, missing = null) {
  const index = buildImageIndex(images || []);
  const used = new Map();
  const imageRe = IMAGE_REF_RE;
  const resolved = String(markdown || "").replace(imageRe, (whole, alt, src, title) => {
    const hit = resolveImage(src, index);
    if (!hit) {
      if (missing && !/^(?:https?:|blob:|data:)/i.test(src)) missing.add(src);
      return whole;
    }
    used.set(hit.id, hit);
    return `![${alt}](${IMG_SCHEME}${hit.id}${title || ""})`;
  });
  return { markdown: resolved, usedImages: [...used.values()] };
}

/**
 * @param {string} markdown
 * @param {Array} images  [{id, filename, dataUrl, path}]
 * @param {string} themeId
 * @param {{linkMode?: 'keep'|'footnote'|'text'}} [options]
 *   linkMode：keep（默认，链接原样）/ footnote（外链转上标 + 文末参考链接）/ text（只留链接文字）
 * @returns {{segments: Array, resolvedMarkdown: string, title: string}}
 */
function buildSegments(markdown, images, themeId = "ink", options = {}) {
  const index = buildImageIndex(images || []);
  const tokens = md.parse(markdown || "", {});
  const segments = [];
  const linkMode = LINK_MODES.includes(options && options.linkMode) ? options.linkMode : "keep";
  const internalHosts = Array.isArray(options && options.internalHosts)
    ? options.internalHosts
    : DEFAULT_INTERNAL_HOSTS;
  const theme = linkMode === "footnote" ? themeStyles(themeId) : null;
  const refs = rewriteLinkTokens(tokens, linkMode, theme ? supStyleFor(theme) : "", internalHosts);

  // 先把 Markdown 里的本地图片引用统一换成占位符
  const scanned = scanImages(markdown, images);
  const resolved = scanned.markdown;
  const used = new Map(scanned.usedImages.map((img) => [img.id, img]));

  // P1-4 / P1-5 / P1-8 / P1-9：提示框标签、高亮、待办 ☐/☑、图注在这里变成平台能显示的 HTML；
  // options.degrade 按平台降级（头条号等把高亮降成加粗、知乎把提示框降成普通引用），见 push-options.js
  const degrade = (options && options.degrade) || {};
  const outTheme = themeStyles(themeId);
  const pushHtml = (html) => {
    if (!html || !html.trim()) return;
    const decorated = decorateOutput(applyStyles(html, themeId), outTheme, degrade);
    const styled = inlineLocalImages(decorated, index);
    segments.push({
      type: "html",
      html: styled,
      text: decorated.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
    });
  };
  // 拆成单独图片段的图：图注紧跟一段（居中灰字），各平台本来就是逐段粘贴
  const pushCaption = (text) => {
    const cap = String(text || "").replace(/\s+/g, " ").trim();
    if (!cap) return;
    segments.push({
      type: "html",
      html: `<p style="${outTheme.caption || "text-align:center;font-size:13px;color:#888888;"}">${md.utils.escapeHtml(cap)}</p>`,
      text: cap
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
      pushCaption(child.attrGet("title"));
    }
    flushInline();
  }
  flushBuffer();

  if (refs.length) pushHtml(referencesHtml(refs, theme));

  return { segments, resolvedMarkdown: resolved, usedImages: [...used.values()], links: refs };
}

/** 图片引用格式：internal = inkstream-img:<id>，path = 原来的相对路径 */
function rewriteImageRefs(markdown, images, mode = "internal") {
  const index = buildImageIndex(images || []);
  const re = IMAGE_REF_RE;
  let changed = 0;
  const out = String(markdown || "").replace(re, (whole, alt, src, title) => {
    const raw = String(src);
    const tail = title || "";
    if (mode === "path") {
      if (!raw.startsWith(IMG_SCHEME)) return whole;
      const hit = index.byId.get(raw.slice(IMG_SCHEME.length));
      if (!hit) return whole;
      const path = String(hit.path || hit.filename || "").replace(/ /g, "%20");
      if (!path) return whole;
      changed += 1;
      return `![${alt}](${path}${tail})`;
    }
    if (raw.startsWith(IMG_SCHEME)) return whole;
    const hit = resolveImage(raw, index);
    if (!hit) return whole;
    changed += 1;
    return `![${alt}](${IMG_SCHEME}${hit.id}${tail})`;
  });
  return { markdown: out, changed, matched: changed };
}

/**
 * 推到 Markdown 平台（掘金、思否、CSDN、博客园）前的降级：墨川私有语法 → 标准 CommonMark/GFM。
 * 只用于 payload.markdown；下载 .md、导出 zip 保留原语法。规则见 shared/md-syntax.js。
 */
function portableMarkdown(markdown) {
  return portableWith(markdown, md);
}

/** 稿子里用到的、推到 Markdown 平台时会被降级的墨川语法：[{id, label, note}] */
function portableSyntaxUsage(markdown) {
  return syntaxUsage(markdown, md, { portableOnly: true });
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

export {
  buildSegments,
  previewHtml,
  applyStyles,
  styleFor,
  rewriteImageRefs,
  scanImages,
  inspectLinks,
  portableMarkdown,
  portableSyntaxUsage,
  LINK_MODES,
  IMG_SCHEME
};
