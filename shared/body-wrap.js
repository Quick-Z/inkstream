/**
 * 墨川 — 正文开头 / 结尾文案
 *
 * 设置 →「开头结尾」里给长文、图文、视频三个模块分别配：
 *   · 默认（所有平台共用）的开头和结尾；
 *   · 某个平台单独设置（覆盖默认；单独设置但两栏都空 = 这个平台什么都不加）。
 * 推送时各页面按平台把开头、正文、结尾用空行连起来放进 payload.variants，编辑器里的原稿不动。
 * 默认全空：什么都不加。
 *
 * chrome.storage.local "inkstream:body-wrap" =
 *   { article|photo|video: { all: {head, foot}, own: { [platformId]: {head, foot} } } }
 */

import { VIDEO_PLATFORMS } from "./video-draft.js";

export const BODY_WRAP_KEY = "inkstream:body-wrap";

/** 每段最多多少字：够放几段话和链接，防止误粘一整篇进来 */
export const WRAP_MAX_CHARS = 2000;

/** 三个模块和各自的平台（名字和各页面推送列表保持一致） */
export const WRAP_MODULES = [
  {
    key: "article",
    label: "长文",
    format: "markdown",
    platforms: [
      { id: "wechat", name: "微信公众号" },
      { id: "juejin", name: "稀土掘金" },
      { id: "segmentfault", name: "思否" },
      { id: "csdn", name: "CSDN" },
      { id: "cnblogs", name: "博客园" },
      { id: "cto51", name: "51CTO" },
      { id: "zhihu", name: "知乎" },
      { id: "toutiao", name: "头条号" },
      { id: "smzdm", name: "什么值得买" },
      { id: "xhs_article", name: "小红书写长文" },
      { id: "reddit", name: "Reddit" },
      { id: "watcha", name: "观猹" }
    ]
  },
  {
    key: "photo",
    label: "图文",
    format: "text",
    platforms: [
      { id: "wechat_photo", name: "公众号贴图" },
      { id: "xhs", name: "小红书" },
      { id: "juejin_pin", name: "掘金沸点" },
      { id: "instagram", name: "Instagram" },
      { id: "x", name: "X" },
      { id: "facebook", name: "Facebook" },
      { id: "reddit", name: "Reddit" },
      { id: "watcha", name: "观猹" }
    ]
  },
  {
    key: "video",
    label: "视频",
    format: "text",
    platforms: VIDEO_PLATFORMS.map((p) => ({ id: p.id, name: p.name }))
  }
];

export function wrapModule(key) {
  return WRAP_MODULES.find((m) => m.key === key) || null;
}

function cleanText(v) {
  if (typeof v !== "string") return "";
  return v.replace(/\r\n?/g, "\n").slice(0, WRAP_MAX_CHARS);
}

function cleanPair(v) {
  const src = v && typeof v === "object" ? v : {};
  return { head: cleanText(src.head), foot: cleanText(src.foot) };
}

/** 任意输入 → 完整结构；不认识的模块和平台丢掉（备份恢复也走这里） */
export function normalizeBodyWrap(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const mod of WRAP_MODULES) {
    const m = src[mod.key] && typeof src[mod.key] === "object" ? src[mod.key] : {};
    const own = {};
    const ownSrc = m.own && typeof m.own === "object" ? m.own : {};
    for (const { id } of mod.platforms) {
      if (Object.prototype.hasOwnProperty.call(ownSrc, id)) own[id] = cleanPair(ownSrc[id]);
    }
    out[mod.key] = { all: cleanPair(m.all), own };
  }
  return out;
}

/** 有没有配任何东西（备份时没配就不带） */
export function bodyWrapIsEmpty(cfg) {
  const c = normalizeBodyWrap(cfg);
  return WRAP_MODULES.every((mod) => {
    const m = c[mod.key];
    return !m.all.head && !m.all.foot && !Object.keys(m.own).length;
  });
}

export async function loadBodyWrap() {
  try {
    const stored = await chrome.storage.local.get(BODY_WRAP_KEY);
    return normalizeBodyWrap(stored && stored[BODY_WRAP_KEY]);
  } catch (e) {
    return normalizeBodyWrap(null);
  }
}

export async function saveBodyWrap(cfg) {
  const out = normalizeBodyWrap(cfg);
  await chrome.storage.local.set({ [BODY_WRAP_KEY]: out });
  return out;
}

/** 这个平台是不是单独设置了 */
export function wrapIsOwn(cfg, moduleKey, platformId) {
  const m = cfg && cfg[moduleKey];
  return !!(m && m.own && Object.prototype.hasOwnProperty.call(m.own, platformId));
}

/** 某个模块、某个平台最终用的开头结尾（已去掉首尾空白） */
export function wrapFor(cfg, moduleKey, platformId) {
  const m = cfg && cfg[moduleKey];
  if (!m) return { head: "", foot: "" };
  const pair = wrapIsOwn(cfg, moduleKey, platformId) ? m.own[platformId] : m.all;
  return { head: String((pair && pair.head) || "").trim(), foot: String((pair && pair.foot) || "").trim() };
}

export function hasWrap(w) {
  return !!(w && (w.head || w.foot));
}

/** 开头 + 正文 + 结尾，中间空一行；空的部分跳过 */
export function wrapText(body, w) {
  if (!hasWrap(w)) return String(body == null ? "" : body);
  return [w.head, String(body == null ? "" : body).trim(), w.foot].filter(Boolean).join("\n\n");
}

/**
 * 按平台把选中的平台分组：同样的开头结尾只算一次（长文要按组重新排版）。
 * 没有开头结尾的平台不在结果里。
 * @returns {Array<{wrap:{head:string,foot:string}, ids:string[]}>}
 */
export function groupWrapped(cfg, moduleKey, selected) {
  const groups = new Map();
  for (const id of selected || []) {
    const w = wrapFor(cfg, moduleKey, id);
    if (!hasWrap(w)) continue;
    const key = JSON.stringify([w.head, w.foot]);
    if (!groups.has(key)) groups.set(key, { wrap: w, ids: [] });
    groups.get(key).ids.push(id);
  }
  return [...groups.values()];
}

/**
 * 图文 / 视频：纯文字正文，把开头结尾并进 payload.variants[id].body。
 * 平台已有正文变体（比如 X 的短文案）就包在变体外面。
 * @returns {object|null} 新的 variants
 */
export function wrapTextVariants(variants, { cfg, moduleKey, selected, body }) {
  const out = { ...(variants || {}) };
  for (const id of selected || []) {
    const w = wrapFor(cfg, moduleKey, id);
    if (!hasWrap(w)) continue;
    const cur = out[id] || {};
    const base = typeof cur.body === "string" ? cur.body : body;
    out[id] = { ...cur, body: wrapText(base, w) };
  }
  return Object.keys(out).length ? out : null;
}

/** 推送面板里的一句提示；没配返回空串 */
export function wrapNote(w) {
  if (!hasWrap(w)) return "";
  if (w.head && w.foot) return "会自动加上设置里的开头和结尾";
  return w.head ? "会自动加上设置里的开头" : "会自动加上设置里的结尾";
}
