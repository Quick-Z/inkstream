/**
 * 墨川 inkstream — 推送面板里的分平台选项
 *
 * 1. 每个勾选的平台显示「标题 n/上限」，超长时展开短标题输入框（不填就沿用主标题，适配器的 slice 兜底）。
 *    短标题按文稿存：localStorage "inkstream:title-overrides:<docId>" = { [platformId]: "短标题" }
 * 2. 勾选公众号时：外链「保留 / 转文末引用 / 只留文字」三选一（记在 "inkstream:wechat-link-mode"），
 *    一行导流自查提示（只提示不拦截），以及「预览公众号版」。
 *
 * 推送时由 buildPushVariants() 产出 payload.variants = { [platformId]: { title?, segments? } }，
 * background.js 的 runJob 在推每个平台前合并进 payload，适配器一行不用改。
 */

// 注意：不在这里静态 import pipeline.js —— 它顶层要用 window.markdownit，图文页没加载 markdown-it。
// 长文页把 pipeline 的函数从 ctx.pipeline / article.buildSegments 传进来。
import { themeStyles } from "./themes.js";
import { titleLimit, titleLimitSource, titleLength, NO_TITLE_FIELD } from "../shared/title-limits.js";

const LINK_MODE_KEY = "inkstream:wechat-link-mode";
const OVERRIDE_PREFIX = "inkstream:title-overrides:";

export const WECHAT_LINK_MODES = [
  { id: "keep", label: "保留" },
  { id: "footnote", label: "转文末引用" },
  { id: "text", label: "只留文字" }
];

/* ------------------------------------------------------------------ */
/* 存储                                                                */
/* ------------------------------------------------------------------ */

export function getWechatLinkMode() {
  try {
    const v = localStorage.getItem(LINK_MODE_KEY);
    return WECHAT_LINK_MODES.some((m) => m.id === v) ? v : "keep";
  } catch (e) {
    return "keep";
  }
}

export function setWechatLinkMode(mode) {
  if (!WECHAT_LINK_MODES.some((m) => m.id === mode)) return;
  try {
    localStorage.setItem(LINK_MODE_KEY, mode);
  } catch (e) {
    /* ignore */
  }
}

// 还没保存过的新文稿没有 id：短标题先记在内存里
const memoryOverrides = {};

export function loadTitleOverrides(docId) {
  if (!docId) return { ...memoryOverrides };
  try {
    const raw = JSON.parse(localStorage.getItem(OVERRIDE_PREFIX + docId) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch (e) {
    return {};
  }
}

export function saveTitleOverride(docId, platformId, value) {
  const text = String(value || "");
  if (!docId) {
    if (text.trim()) memoryOverrides[platformId] = text;
    else delete memoryOverrides[platformId];
    return;
  }
  const all = loadTitleOverrides(docId);
  if (text.trim()) all[platformId] = text;
  else delete all[platformId];
  try {
    if (Object.keys(all).length) localStorage.setItem(OVERRIDE_PREFIX + docId, JSON.stringify(all));
    else localStorage.removeItem(OVERRIDE_PREFIX + docId);
  } catch (e) {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* 推送载荷里的 variants                                               */
/* ------------------------------------------------------------------ */

/** 图片段只带 id 和文件名，二进制统一在 payload.images 里（和 buildPayload 同一口径） */
export function slimSegments(segments) {
  return (segments || []).map((seg) =>
    seg.type === "image"
      ? { type: "image", image: { id: seg.image.id, filename: seg.image.filename }, alt: seg.alt }
      : seg
  );
}

/** 只有主标题在该平台超长、并且用户填了短标题时才覆盖 */
export function titleVariants(selected, title, docId) {
  const overrides = loadTitleOverrides(docId);
  const out = {};
  for (const id of selected || []) {
    const limit = titleLimit(id);
    if (limit == null) continue;
    const short = String(overrides[id] || "").trim();
    if (!short) continue;
    if (titleLength(title) <= limit) continue;
    out[id] = { title: short };
  }
  return out;
}

/**
 * 公众号版正文：按记住的外链模式重新生成 segments；保留模式返回 null（沿用主 payload）
 * @param {{markdown:string, images:Array, theme:string, buildSegments:Function}} article
 */
export function wechatLinkVariant(article, mode = getWechatLinkMode()) {
  if (mode === "keep" || !article || typeof article.buildSegments !== "function") return null;
  const built = article.buildSegments(article.markdown, article.images, article.theme, { linkMode: mode });
  return { segments: slimSegments(built.segments) };
}

/**
 * @param {{selected: string[], title: string, docId: string|null,
 *          article?: {markdown: string, images: Array, theme: string, buildSegments: Function}}} opts
 *   article 只在长文页传（buildSegments 取自 pipeline.js）；有它且勾了公众号时才生成公众号外链变体
 * @returns {object|null} payload.variants
 */
export function buildPushVariants({ selected, title, docId, article }) {
  const variants = titleVariants(selected, title, docId);
  if (article && (selected || []).includes("wechat")) {
    const wx = wechatLinkVariant(article);
    if (wx) variants.wechat = { ...(variants.wechat || {}), ...wx };
  }
  return Object.keys(variants).length ? variants : null;
}

/* ------------------------------------------------------------------ */
/* 导流自查（shared/drainage.js 由卡片组提供，动态加载，缺了也不影响推送） */
/* ------------------------------------------------------------------ */

let drainagePromise = null;
function loadDrainage() {
  if (!drainagePromise) {
    drainagePromise = import("../shared/drainage.js").catch((e) => {
      console.warn("[inkstream] 导流扫描模块没加载上", e);
      return null;
    });
  }
  return drainagePromise;
}

const ID_KINDS = new Set(["wechat-id", "qrcode"]);

function describeHits(hits, label) {
  return hits
    .slice(0, 12)
    .map((h) => `${(label && label[h.kind]) || h.kind}：${h.match}`)
    .join("\n");
}

/* ------------------------------------------------------------------ */
/* 面板 UI                                                              */
/* ------------------------------------------------------------------ */

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * @param {object} ctx
 * @param {HTMLElement} ctx.listEl         推送面板的 #platform-list
 * @param {(id:string)=>boolean} ctx.isSelected
 * @param {()=>string} ctx.getTitle        主标题（已兜底「未命名」）
 * @param {()=>string|null} ctx.getDocId
 * @param {Object<string, string>} [ctx.names]   平台 id → 中文名
 * @param {()=>{markdown:string, images:Array, theme:string}} [ctx.getArticle]  长文页才有：公众号外链选项 + 预览
 * @param {{buildSegments:Function, previewHtml:Function, inspectLinks:Function}} [ctx.pipeline]  长文页传 pipeline.js 的导出
 * @param {Object<string, ()=>{text:string, links?:number}>} [ctx.scan]  需要导流自查的平台
 */
export function createPushOptions(ctx) {
  const names = ctx.names || {};
  const pipe = ctx.pipeline || null;
  const isArticle = !!(ctx.getArticle && pipe && typeof pipe.buildSegments === "function");
  let scanSeq = 0;
  // 长文页：公众号的导流自查默认扫正文（外链按可点链接计数，不含 mp.weixin.qq.com）
  const scan = { ...(ctx.scan || {}) };
  if (isArticle && !scan.wechat && typeof pipe.inspectLinks === "function") {
    scan.wechat = () => {
      const r = pipe.inspectLinks(ctx.getArticle().markdown);
      return { text: r.text, links: r.links.length };
    };
  }

  function sync() {
    const list = ctx.listEl;
    if (!list) return;
    list.querySelectorAll(".platform-item[data-id]").forEach((li) => {
      const id = li.dataset.id;
      let extra = li.querySelector(".po-extra");
      if (!ctx.isSelected(id)) {
        if (extra) extra.remove();
        li.classList.remove("po-has-extra");
        return;
      }
      if (!extra) {
        extra = buildExtra(id);
        const host = li.querySelector(".platform-info") || li;
        host.appendChild(extra);
        li.classList.add("po-has-extra");
      }
      updateTitleLine(extra, id);
      if (extra.querySelector(".po-drain")) refreshScan(extra, id);
    });
  }

  function buildExtra(id) {
    const extra = el("div", "po-extra");
    // 面板里整行点一下就是勾选/取消；在这块里操作别连带切换平台
    extra.addEventListener("click", (e) => e.stopPropagation());

    extra.appendChild(el("div", "po-title-line"));

    if (titleLimit(id) != null) {
      const wrap = el("div", "po-short hidden");
      const input = el("input", "po-short-input");
      input.type = "text";
      input.spellcheck = false;
      input.value = loadTitleOverrides(ctx.getDocId())[id] || "";
      const count = el("span", "po-short-count");
      input.addEventListener("input", () => {
        saveTitleOverride(ctx.getDocId(), id, input.value);
        updateTitleLine(extra, id);
      });
      wrap.append(input, count);
      extra.appendChild(wrap);
    }

    if (isArticle && id === "wechat") extra.appendChild(buildLinkMode(extra, id));
    if (scan[id]) extra.appendChild(el("div", "po-drain"));
    return extra;
  }

  function updateTitleLine(extra, id) {
    const line = extra.querySelector(".po-title-line");
    const title = ctx.getTitle();
    const len = titleLength(title);
    const limit = titleLimit(id);
    if (limit == null) {
      line.className = "po-title-line";
      line.textContent = NO_TITLE_FIELD.has(id) ? `没有标题栏，标题并进正文第一行` : `标题 ${len} 字 · 不限`;
      return;
    }
    const over = len > limit;
    line.className = "po-title-line" + (over ? " is-over" : "");
    line.textContent = "";
    const count = el("span", "po-title-count", `标题 ${len}/${limit}`);
    count.title = `上限 ${limit} 字（${titleLimitSource(id)}）`;
    line.appendChild(count);

    const wrap = extra.querySelector(".po-short");
    if (!wrap) return;
    const input = wrap.querySelector("input");
    const short = input.value.trim();
    wrap.classList.toggle("hidden", !over);
    if (over) {
      const name = names[id] || "这个平台";
      line.appendChild(
        el(
          "span",
          "po-title-hint",
          short ? `推到${name}用下面的短标题` : `超出 ${len - limit} 字，不填短标题会截成前 ${limit} 字`
        )
      );
      input.placeholder = `${name}短标题（${limit} 字以内，不填就沿用主标题）`;
      const shortLen = titleLength(short);
      const counter = wrap.querySelector(".po-short-count");
      counter.textContent = `${shortLen}/${limit}`;
      counter.classList.toggle("is-over", shortLen > limit);
    }
  }

  function buildLinkMode(extra, id) {
    const row = el("div", "po-linkmode");
    row.appendChild(el("span", "po-label", "公众号外链"));
    const seg = el("div", "mode-switch po-seg");
    seg.setAttribute("role", "radiogroup");
    const current = getWechatLinkMode();
    WECHAT_LINK_MODES.forEach((m) => {
      const btn = el("button", m.id === current ? "active" : "", m.label);
      btn.type = "button";
      btn.dataset.mode = m.id;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", String(m.id === current));
      btn.addEventListener("click", () => {
        setWechatLinkMode(m.id);
        seg.querySelectorAll("button").forEach((b) => {
          const on = b.dataset.mode === m.id;
          b.classList.toggle("active", on);
          b.setAttribute("aria-checked", String(on));
        });
        if (extra.querySelector(".po-drain")) refreshScan(extra, id);
      });
      seg.appendChild(btn);
    });
    row.appendChild(seg);

    const preview = el("button", "link-btn po-preview-btn", "预览公众号版");
    preview.type = "button";
    preview.addEventListener("click", () => openWechatPreview());
    row.appendChild(preview);
    return row;
  }

  async function refreshScan(extra, id) {
    const box = extra.querySelector(".po-drain");
    if (!box) return;
    const seq = ++scanSeq;
    let info;
    try {
      info = scan[id]() || { text: "" };
    } catch (e) {
      return;
    }
    const mod = await loadDrainage();
    if (seq !== scanSeq || !box.isConnected) return;

    const hits = mod && typeof mod.scanDrainage === "function" ? mod.scanDrainage(info.text || "") || [] : [];
    const label = (mod && mod.DRAINAGE_LABEL) || {};
    const idHits = hits.filter((h) => ID_KINDS.has(h.kind));
    const urlCount =
      typeof info.links === "number" ? info.links : hits.filter((h) => h.kind === "url" || h.kind === "domain").length;
    const urlWord = typeof info.links === "number" ? `外链 ${urlCount} 个` : `网址 ${urlCount} 处`;

    const parts = [urlWord];
    if (mod) parts.push(`疑似微信号/二维码字样 ${idHits.length} 处`);
    let tail = "";
    if (isArticle && id === "wechat" && urlCount) {
      const mode = getWechatLinkMode();
      tail =
        mode === "footnote"
          ? "，推送时转成文末引用"
          : mode === "text"
          ? "，推送时只留链接文字"
          : "，公众号正文外链点不开，也可能影响推荐";
    }
    box.textContent = `导流自查：${parts.join(" · ")}${tail}${mod ? "" : "（导流扫描模块没加载上）"}`;
    box.classList.toggle("has-hits", !!(urlCount || idHits.length));
    box.title = hits.length ? describeHits(hits, label) + "\n只提示，不拦截推送" : "只提示，不拦截推送";
  }

  function openWechatPreview() {
    if (!isArticle) return;
    const article = ctx.getArticle();
    const mode = getWechatLinkMode();
    const built = pipe.buildSegments(article.markdown, article.images, article.theme, { linkMode: mode });
    const theme = themeStyles(article.theme);
    const label = (WECHAT_LINK_MODES.find((m) => m.id === mode) || {}).label || "保留";
    showPreviewModal({
      title: ctx.getTitle(),
      note: `外链：${label}。其他平台照常保留可点的链接。`,
      html: pipe.previewHtml(built.segments, article.theme),
      bodyStyle: theme.body
    });
  }

  return { sync };
}

/* ------------------------------------------------------------------ */
/* 预览弹窗（挂在 body 下：.card 等有 backdrop-filter，会成为 fixed 的包含块） */
/* ------------------------------------------------------------------ */

let previewMask = null;
let escHandler = null;

function closePreviewModal() {
  if (previewMask) previewMask.remove();
  previewMask = null;
  if (escHandler) window.removeEventListener("keydown", escHandler, true);
  escHandler = null;
}

function showPreviewModal({ title, note, html, bodyStyle }) {
  closePreviewModal();
  const mask = el("div", "modal-mask po-preview-mask");
  const modal = el("div", "modal po-preview");
  const head = el("div", "modal-head");
  const headText = el("div");
  headText.append(el("h2", "", "公众号版预览"), el("p", "", note));
  const close = el("button", "icon-btn", "×");
  close.setAttribute("aria-label", "关闭");
  close.addEventListener("click", closePreviewModal);
  head.append(headText, close);

  const body = el("div", "po-preview-scroll");
  const article = el("div", "po-preview-article");
  if (bodyStyle) article.setAttribute("style", bodyStyle);
  if (title) article.appendChild(el("h1", "po-preview-title", title));
  const content = el("div");
  content.innerHTML = html;
  article.appendChild(content);
  body.appendChild(article);

  modal.append(head, body);
  mask.appendChild(modal);
  mask.addEventListener("click", (e) => {
    if (e.target === mask) closePreviewModal();
  });
  document.body.appendChild(mask);
  previewMask = mask;

  // Esc 只关预览，别把下面的推送面板一起关了
  escHandler = (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    e.preventDefault();
    closePreviewModal();
  };
  window.addEventListener("keydown", escHandler, true);
}
