/**
 * 墨川 — 图文推送前，每个平台会截掉什么（U9）
 *
 * 推送面板里每个勾选的平台，在「标题 n/上限」下面再给一行：
 *   图片 18→4 张 · 文字 512→280 字      （超出的标黄）
 * 口径和真正推送时完全一致：
 *   - 先选择平台稿或原稿，再拼上开头结尾，最后按平台限制检查和截断；
 *   - 掘金沸点截 9 张图、1000 字（含标题和开头结尾），没有标题时不带文稿占位名。
 *   - 适配器里 X 截 4 张图、280 字，Instagram / Facebook 截 10 张图，Instagram 配文 2200 字
 *     （content/adapter.js 的 x / instagram / facebook；X、IG、FB 没有标题栏，标题并进正文第一行）。
 *   - Reddit 有标题栏，但草稿不保存图片，适配器只带标题 + 文字（正文上限 40000，图文先截 1000）。
 * 平台改了上限时，这里和 adapter.js 对应的 slice 一起改。
 *
 * X 可以单独填一段「短文案」：只有全文超过 280 字、并且填了短文案时才生效，
 * 推送时作为 X 的整段文字（标题不再并进去）。按文稿存：
 *   localStorage "inkstream:text-overrides:<docId>" = { x: "短文案" }
 */

import { wrapText } from "../shared/body-wrap.js";

const TEXT_OVERRIDE_PREFIX = "inkstream:text-overrides:";

/** 没有独立文案上限的平台沿用原有正文长度。 */
export const PHOTO_BODY_LIMIT = 1000;

/** 各图文平台的截断上限（images = 张数；text = 标题+正文合起来的字数；body = 正文字数） */
export const PHOTO_CLIP_LIMITS = {
  wechat_photo: { images: 20, body: 1000 },
  xhs: { images: 18, body: 1000 },
  juejin_pin: { images: 9, text: 1000 },
  instagram: { images: 10, text: 2200 },
  x: { images: 4, text: 280 },
  facebook: { images: 10 },
  // Reddit 草稿不保存图片，适配器只带文字；正文仍先按 photo.js 的统一上限截到 1000
  reddit: { body: 1000 },
  // 观猹普通模式：附图最多 18 张，正文也先按 photo.js 的 1000 字上限带过去
  watcha: { images: 18, body: 1000 }
};

/** 能填「短文案」的平台 */
export const SHORT_TEXT_PLATFORMS = ["x"];

/* ------------------------------------------------------------------ */
/* 计数                                                                */
/* ------------------------------------------------------------------ */

function chars(text) {
  return [...String(text || "")].length;
}

/** 没有标题栏时的整段文字，预检保留完整长度，包含固定的开头结尾。 */
export function composedText(title, body, platformId, wrap) {
  const t = String(title || "").trim();
  const b = wrapText(String(body || "").trim(), wrap);
  return [t, b].filter(Boolean).join("\n\n");
}

/**
 * X 自己的计数：中日韩文字、emoji 等算 2 个，拉丁字母和常用标点算 1 个（twitter-text 的权重表简化版）。
 * 预览和推送复用这个权重，平台会自行处理网址等特殊情况。
 */
export function xWeightedLength(text) {
  let n = 0;
  for (const ch of String(text || "")) {
    const c = ch.codePointAt(0);
    const light =
      c <= 0x10ff ||
      (c >= 0x2000 && c <= 0x200d) ||
      (c >= 0x2010 && c <= 0x201f) ||
      (c >= 0x2032 && c <= 0x2037);
    n += light ? 1 : 2;
  }
  return n;
}

/** 保留完整字符，避免在 emoji 中间截断。X 同时受适配器的 UTF-16 长度限制。 */
export function clipCombined(text, limit, weighted = false) {
  let out = "";
  let length = 0;
  for (const ch of text) {
    length += weighted ? xWeightedLength(ch) : ch.length;
    if (length > limit || out.length + ch.length > limit) break;
    out += ch;
  }
  return out.trimEnd();
}

/* ------------------------------------------------------------------ */
/* 短文案（按文稿存）                                                  */
/* ------------------------------------------------------------------ */

const memoryOverrides = {};

export function loadTextOverrides(docId) {
  if (!docId) return { ...memoryOverrides };
  try {
    const raw = JSON.parse(localStorage.getItem(TEXT_OVERRIDE_PREFIX + docId) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch (e) {
    return {};
  }
}

export function saveTextOverride(docId, platformId, value) {
  const text = String(value || "");
  if (!docId) {
    if (text.trim()) memoryOverrides[platformId] = text;
    else delete memoryOverrides[platformId];
    return;
  }
  const all = loadTextOverrides(docId);
  if (text.trim()) all[platformId] = text;
  else delete all[platformId];
  try {
    if (Object.keys(all).length) localStorage.setItem(TEXT_OVERRIDE_PREFIX + docId, JSON.stringify(all));
    else localStorage.removeItem(TEXT_OVERRIDE_PREFIX + docId);
  } catch (e) {
    /* ignore */
  }
}

/** 这个平台的全文会不会被截（决定短文案生不生效、输入框露不露出来） */
function textOver(platformId, full) {
  const lim = PHOTO_CLIP_LIMITS[platformId];
  if (!lim || !lim.text) return false;
  if (full.length > lim.text) return true;
  return platformId === "x" && xWeightedLength(full) > lim.text;
}

/**
 * 把分平台文字差异并进 payload.variants（沸点空标题、X 超长时的短文案）
 * @param {object|null} variants  buildPushVariants 的结果
 * @param {{selected: string[], docId: string|null, title: string, rawTitle?: string, body: string}} opts
 * @returns {object|null}
 */
export function photoTextVariants(variants, { selected, docId, title, rawTitle = title, body, wraps = {} }) {
  const out = { ...(variants || {}) };
  if (selected?.includes("juejin_pin") && !String(rawTitle || "").trim()) {
    out.juejin_pin = { ...out.juejin_pin, title: "" };
  }
  const overrides = loadTextOverrides(docId);
  for (const id of SHORT_TEXT_PLATFORMS) {
    if (!(selected || []).includes(id)) continue;
    const short = String(overrides[id] || "").trim();
    if (!short || !textOver(id, composedText(title, body, id, wraps[id]))) continue;
    // 标题置空：适配器的 composeText 会把空标题跳过，整段只发短文案
    out[id] = { ...(out[id] || {}), title: "", body: short };
  }
  return Object.keys(out).length ? out : null;
}

/* ------------------------------------------------------------------ */
/* 截断预览                                                            */
/* ------------------------------------------------------------------ */

/**
 * @param {string} platformId
 * @param {{title: string, body: string, imageCount: number, shortText?: string, wrap?: object}} doc
 * @returns {{parts: Array<{text: string, over: boolean, tip?: string}>, textOver: boolean}|null}
 */
export function photoClipPlan(platformId, { title, body, imageCount, shortText = "", wrap }) {
  const lim = PHOTO_CLIP_LIMITS[platformId];
  if (!lim) return null;
  const parts = [];
  const count = Number(imageCount) || 0;

  if (lim.images) {
    const over = count > lim.images;
    parts.push({
      text: over ? `图片 ${count} → ${lim.images} 张` : `图片 ${count} / ${lim.images} 张`,
      over,
      tip: over ? `一次最多 ${lim.images} 张，第 ${lim.images + 1} 张起不会带过去` : ""
    });
  }

  const wrapped = wrapText(String(body || "").trim(), wrap);
  const bodyLen = chars(wrapped);
  const bodyCut = bodyLen > PHOTO_BODY_LIMIT;
  const combined = lim.text ? composedText(title, wrapped) : "";
  const isTextOver = textOver(platformId, combined);

  if (lim.text) {
    const short = String(shortText || "").trim();
    const useShort = !!short && isTextOver;
    const full = useShort ? wrapText(short, wrap) : combined;
    const len = full.length;
    const over = len > lim.text;
    const label = useShort ? "短文案" : "文字";
    parts.push({
      text: over ? `${label} ${len} → ${lim.text} 字` : `${label} ${len} / ${lim.text} 字`,
      over,
      tip: useShort
        ? "推送时只发这段短文案，标题和正文不再并进去"
        : `没有标题栏，标题和正文合计最多 ${lim.text} 字`
    });
    if (platformId === "x") {
      const weighted = xWeightedLength(full);
      if (weighted > lim.text) {
        parts.push({
          text: `X 计数 ${weighted} / ${lim.text}`,
          over: true,
          tip: "按 X 的简化计数，中文和 emoji 通常占 2 个字符。可单独改写，避免截断。"
        });
      }
    }
  } else if (lim.body) {
    parts.push({
      text: bodyLen > lim.body ? `正文 ${bodyLen} → ${lim.body} 字` : `正文 ${bodyLen} / ${lim.body} 字`,
      over: bodyLen > lim.body,
      tip: bodyLen > lim.body ? `超出的 ${bodyLen - lim.body} 字不会带过去` : ""
    });
  } else {
    // Facebook：平台不截，但正文仍先统一截到 1000 字
    parts.push({
      text: bodyCut ? `正文 ${bodyLen} → ${PHOTO_BODY_LIMIT} 字` : `文字 ${composedText(title, wrapped).length} 字`,
      over: bodyCut,
      tip: bodyCut ? `墨川推送图文时正文统一截到 ${PHOTO_BODY_LIMIT} 字` : "没有标题栏：标题并进正文第一行"
    });
  }

  if (platformId === "reddit" && count) {
    parts.unshift({ text: "仅文字", over: false, tip: "Reddit 草稿不保存图片" });
    return { parts, textOver: isTextOver, skippedImages: count };
  }
  return { parts, textOver: isTextOver };
}

/* ------------------------------------------------------------------ */
/* 推送面板里的那一行（push-options.js 的 ctx.decorate 调用）            */
/* ------------------------------------------------------------------ */

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * @param {HTMLElement} extra   push-options 给每个勾选平台建的 .po-extra
 * @param {string} platformId
 * @param {{getTitle: ()=>string, getBody: ()=>string, getImageCount: ()=>number,
 *          getDocId: ()=>string|null, names?: Object<string,string>, wrap?: object}} ctx
 */
export function decoratePhotoClip(extra, platformId, ctx) {
  if (!extra || !ctx) return;
  const docId = ctx.getDocId ? ctx.getDocId() : null;
  const title = ctx.getTitle ? ctx.getTitle() : "";
  const body = ctx.getBody ? ctx.getBody() : "";
  const canShort = SHORT_TEXT_PLATFORMS.includes(platformId) && !ctx.editedText;
  const shortText = canShort ? loadTextOverrides(docId)[platformId] || "" : "";
  const plan = ctx.plan || photoClipPlan(platformId, {
    title,
    body,
    imageCount: ctx.getImageCount ? ctx.getImageCount() : 0,
    wrap: ctx.wrap,
    shortText
  });

  // P1-3：正常状态并进标题那一行，只留一行灰字；超限的部分单独标黄
  let line = extra.querySelector(".po-title-line");
  line?.querySelectorAll(".pc-clip-dot, .pc-clip-part").forEach(node => node.remove());
  if (!canShort) extra.querySelector(".pc-short")?.remove();
  let note = extra.querySelector(".pc-clip-note");
  if (!line || !plan) {
    if (note) note.remove();
    return;
  }
  plan.parts.forEach((part, i) => {
    line.appendChild(el("span", "pc-clip-dot", "·"));
    const span = el("span", "pc-clip-part" + (part.over ? " is-over" : ""), part.text);
    if (part.tip) span.title = part.tip;
    line.appendChild(span);
  });
  const tips = plan.parts.filter((p) => p.over && p.tip);
  if (tips.length) {
    if (!note) {
      note = el("div", "pc-clip-note");
      if (line.nextSibling) extra.insertBefore(note, line.nextSibling);
      else extra.appendChild(note);
    }
    note.textContent = tips.map((p) => p.tip).join("；");
  } else if (note) {
    note.remove();
    note = null;
  }

  if (canShort) renderShortText(extra, note || line, platformId, plan, ctx, shortText);
}

function renderShortText(extra, line, platformId, plan, ctx, shortText) {
  let wrap = extra.querySelector(".pc-short");
  const show = plan.textOver;
  if (!show) {
    if (wrap) wrap.classList.add("hidden");
    return;
  }
  const lim = PHOTO_CLIP_LIMITS[platformId];
  const name = (ctx.names && ctx.names[platformId]) || "这个平台";
  if (!wrap) {
    wrap = el("div", "pc-short");
    const input = el("textarea", "pc-short-input");
    input.rows = 3;
    input.spellcheck = false;
    input.value = shortText;
    input.placeholder = `${name}短文案（${lim.text} 字以内；不填就把标题 + 正文截成前 ${lim.text} 字）`;
    const count = el("span", "pc-short-count");
    input.addEventListener("input", () => {
      saveTextOverride(ctx.getDocId ? ctx.getDocId() : null, platformId, input.value);
      if (ctx.refresh) ctx.refresh();
      else decoratePhotoClip(extra, platformId, ctx);
    });
    wrap.append(input, count);
    if (line.nextSibling) extra.insertBefore(wrap, line.nextSibling);
    else extra.appendChild(wrap);
  }
  wrap.classList.remove("hidden");
  const input = wrap.querySelector("textarea");
  if (document.activeElement !== input) input.value = shortText;
  const value = input.value.trim();
  const final = wrapText(value, ctx.wrap);
  const weighted = platformId === "x" ? xWeightedLength(final) : final.length;
  const counter = wrap.querySelector(".pc-short-count");
  counter.textContent = `${weighted} / ${lim.text}`;
  counter.title = platformId === "x" ? "按 X 的算法计数：中文、emoji 算 2 个" : "";
  counter.classList.toggle("is-over", weighted > lim.text);
}
