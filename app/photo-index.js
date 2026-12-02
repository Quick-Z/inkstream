/**
 * 墨川 — 图文列表（photo-index）的唯一读写口
 *
 * photo-index = [{ id, title, updatedAt, count, cover, ... }]，多个图文标签页、
 * 首页、素材库、卡片 / 拆卡都会写它。规则只有一条：只改自己这一条，不整份覆盖。
 *   - 写入一律走 updateDoc：同一个 readwrite 事务里读最新索引、合并、写回；
 *   - 启动时 recoverPhotoIndex() 扫 photo:* 的键，把索引里缺的条目补回来
 *     （旧版本标签页用旧列表覆盖过索引时，文稿还在库里，只是没有入口）；
 *     photo-trash 里的图文除外，它们是在「最近删除」里。
 *
 * 同步消息：{ type: "created" | "deleted" | "saved", kind: "photo", id, from }
 *   不带 articles 字段（长文编辑器收到 created + articles 会把它当成长文列表），
 *   也不带整份列表：接收方自己从库里重读，消息保持很小。
 */

import { loadDoc, updateDoc, listKeys, PHOTO_TRASH_KEY } from "./store.js";

export const PHOTO_INDEX_KEY = "photo-index";
export const PHOTO_DOC_PREFIX = "photo:";
export const PHOTO_IMAGES_PREFIX = "photo-images:";
export const SYNC_CHANNEL_NAME = "inkstream:sync";

function cleanList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const p of list) {
    if (!p || typeof p !== "object" || !p.id || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

function compact(entry) {
  const out = {};
  for (const [k, v] of Object.entries(entry || {})) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** 读最新的图文列表（坏条目、重复 id 顺手过滤掉） */
export async function readPhotoIndex() {
  return cleanList(await loadDoc(PHOTO_INDEX_KEY).catch(() => null));
}

/**
 * 新增或更新一条。已有就原地合并（保留位置和别人加的字段），没有就放到最前面。
 * @param {{id:string, title?:string, updatedAt?:number, count?:number, cover?:string|null}} entry
 * @param {{front?: boolean}} [opts] front=true 时挪到最前面（新建）
 * @returns {Promise<Array>} 写完后的完整列表
 */
export async function upsertPhotoEntry(entry, { front = false } = {}) {
  if (!entry || !entry.id) return readPhotoIndex();
  const patch = compact(entry);
  const next = await updateDoc(PHOTO_INDEX_KEY, (current) => {
    const list = cleanList(current);
    const i = list.findIndex((p) => p.id === patch.id);
    if (i < 0) return [patch, ...list];
    const merged = { ...list[i], ...patch };
    if (front) {
      list.splice(i, 1);
      return [merged, ...list];
    }
    list[i] = merged;
    return list;
  });
  return cleanList(next);
}

/** 删掉一条（只动这一条） */
export async function removePhotoEntry(id) {
  if (!id) return readPhotoIndex();
  const next = await updateDoc(PHOTO_INDEX_KEY, (current) => {
    const list = cleanList(current);
    if (!list.some((p) => p.id === id)) return undefined;
    return list.filter((p) => p.id !== id);
  });
  return cleanList(next);
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** 侧栏 / 首页用的小封面（180 宽 JPEG），和 photo.js 的 makeCover 同一口径 */
export async function makePhotoCover(images) {
  const first = images && images[0];
  if (!first || !first.dataUrl) return null;
  try {
    const img = await loadImage(first.dataUrl);
    const w = 180;
    const h = Math.round((img.naturalHeight / img.naturalWidth) * w) || 240;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = Math.min(320, h);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch (e) {
    return null;
  }
}

let recovering = null;

/**
 * 兜底：库里有 photo:<id>、索引里却没有的图文补回索引。
 * 只扫键名（不读值），缺的才读那一篇；空白稿（没标题、没正文、没图）不补。
 * 同一页面里并发调用共用一次。
 * @returns {Promise<{list: Array, recovered: number}>}
 */
export function recoverPhotoIndex() {
  if (!recovering) {
    recovering = doRecover().finally(() => {
      recovering = null;
    });
  }
  return recovering;
}

async function doRecover() {
  const [keys, index, trash] = await Promise.all([
    listKeys(PHOTO_DOC_PREFIX).catch(() => []),
    readPhotoIndex(),
    loadDoc(PHOTO_TRASH_KEY).catch(() => null)
  ]);
  const known = new Set(index.map((p) => p.id));
  // 最近删除里的图文只剩正文和图片，索引里没有；不能当成「索引丢了的图文」补回来
  const trashed = new Set(cleanList(trash).map((p) => p.id));
  const missing = keys
    .filter((k) => k.startsWith(PHOTO_DOC_PREFIX))
    .map((k) => k.slice(PHOTO_DOC_PREFIX.length))
    .filter((id) => id && !known.has(id) && !trashed.has(id));
  if (!missing.length) return { list: index, recovered: 0 };

  const found = [];
  for (const id of missing) {
    const doc = await loadDoc(PHOTO_DOC_PREFIX + id).catch(() => null);
    if (!doc || typeof doc !== "object") continue;
    const images = (await loadDoc(PHOTO_IMAGES_PREFIX + id).catch(() => null)) || [];
    const list = Array.isArray(images) ? images : [];
    const title = String(doc.title || "").trim();
    const body = String(doc.body || "").trim();
    if (!title && !body && !list.length) continue;
    found.push({
      id,
      title: title || "未命名图文",
      updatedAt: Number(doc.updatedAt) || Date.now(),
      count: list.length,
      cover: await makePhotoCover(list)
    });
  }
  if (!found.length) return { list: index, recovered: 0 };
  found.sort((a, b) => b.updatedAt - a.updatedAt);

  let added = 0;
  const next = await updateDoc(PHOTO_INDEX_KEY, (current) => {
    const list = cleanList(current);
    const have = new Set(list.map((p) => p.id));
    const extra = found.filter((p) => !have.has(p.id));
    added = extra.length;
    if (!extra.length) return undefined;
    return [...extra, ...list];
  });
  const list = cleanList(next);
  if (added) notifyPhotoChange("created", null, { recovered: added });
  return { list, recovered: added };
}

/* ------------------------------------------------------------------ */
/* 同步消息                                                            */
/* ------------------------------------------------------------------ */

/** 这个页面的标识：接收方用它过滤自己发出的消息（同页面的另一个 BroadcastChannel 对象也会收到） */
export const PAGE_ID = "pg_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

let ownChannel = null;
function channel() {
  if (ownChannel) return ownChannel;
  try {
    ownChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
  } catch (e) {
    ownChannel = null;
  }
  return ownChannel;
}

/**
 * 广播一条图文变更：{ type, kind: "photo", id, from, ...extra }
 * @param {"created"|"deleted"|"saved"} type
 * @param {string|null} id
 * @param {object} [extra]
 * @param {BroadcastChannel} [via] 页面自己已有的频道（photo.js 传自己的，避免自己收到自己）
 */
export function notifyPhotoChange(type, id, extra = {}, via = null) {
  const ch = via || channel();
  if (!ch) return;
  try {
    ch.postMessage({ ...extra, type, kind: "photo", id: id || null, from: PAGE_ID });
  } catch (e) {
    /* 页面正在关闭时可能抛错，忽略 */
  }
}

/** 这条同步消息是不是图文列表相关的（需要重读 photo-index） */
export function isPhotoListMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "restored") return true;
  if (msg.kind !== "photo") return false;
  return msg.type === "created" || msg.type === "deleted" || msg.type === "saved";
}
