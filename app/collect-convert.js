/**
 * 墨川 — 把一条素材转成长文 / 图文（开发者版：素材库和批量采集共用）
 *
 * 只负责建文稿、写进索引、记下「这条素材转成过哪篇」，不开标签页、不弹提示；
 * 开页面和提示由调用方决定。
 */
import { saveDoc, updateDoc } from "./store.js";
import { getDefaultThemeId } from "./themes.js";
import { upsertPhotoEntry, notifyPhotoChange } from "./photo-index.js";
import { rememberConverted } from "./collect-plus.js";
import { PLATFORMS } from "../shared/platforms.js";

export const PHOTO_LIMIT = 18;

export async function assetDataUrl(asset) {
  if (!asset) return "";
  if (asset.dataUrl) return asset.dataUrl;
  if (!asset.blob) return "";
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => resolve("");
    reader.readAsDataURL(asset.blob);
  });
}

function notifySync() {
  try {
    const ch = new BroadcastChannel("inkstream:sync");
    ch.postMessage({ type: "collect" });
    ch.close();
  } catch (e) {
    /* ignore */
  }
}

/** 「来源：小红书 @作者 https://…」；没有链接返回空串 */
export function creditLine(record) {
  const url = String((record && record.url) || "").trim();
  if (!/^https?:\/\//i.test(url)) return "";
  const p = record.platform && PLATFORMS[record.platform];
  const who = [p ? p.label : "", record.author ? "@" + String(record.author).trim() : ""].filter(Boolean).join(" ");
  return `来源：${who ? who + " " : ""}${url}`;
}

/**
 * @param {object} record 素材
 * @param {Array} images 素材的图片
 * @param {{credit?: boolean}} [opts] credit：正文末尾带上来源（批量采集推草稿时用）
 * @returns {Promise<string>} 新长文的 id
 */
export async function createArticleFromRecord(record, images, opts = {}) {
  const now = Date.now();
  const id = "a" + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const mdImages = [];
  for (const img of images || []) {
    const dataUrl = await assetDataUrl(img);
    if (!dataUrl) continue;
    mdImages.push({ id: img.id, filename: img.filename, path: img.filename, dataUrl });
  }
  let markdown = record.markdown || "";
  const credit = opts.credit ? creditLine(record) : "";
  if (credit) markdown = `${markdown.trimEnd()}\n\n---\n\n> ${credit}\n`;
  await saveDoc(
    {
      title: record.title,
      markdown,
      theme: getDefaultThemeId(),
      updatedAt: now,
      source: { id: record.id, platform: record.platform, url: record.url, author: record.author }
    },
    "article:" + id
  );
  if (mdImages.length) await saveDoc(mdImages, "article-images:" + id);

  // 同一事务里读最新索引、只加这一条：编辑器同时在存 / 删稿时不会被整份覆盖
  await updateDoc("article-index", (current) => {
    const list = Array.isArray(current) ? current.filter((a) => a && a.id !== id) : [];
    return [{ id, title: record.title, updatedAt: now }, ...list];
  });
  notifySync();
  rememberConverted(record.id, "article", id);
  return id;
}

/**
 * @returns {Promise<{id: string, dropped: number}>} dropped：超过图文上限没放进去的张数
 */
export async function createPhotoFromRecord(record, images, opts = {}) {
  const now = Date.now();
  const id = "p" + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const list = images || [];
  const picked = [];
  for (const img of list.slice(0, PHOTO_LIMIT)) {
    const dataUrl = await assetDataUrl(img);
    if (!dataUrl) continue;
    picked.push({ id: img.id, filename: img.filename, dataUrl, width: img.width, height: img.height });
  }
  let body = record.text || "";
  const credit = opts.credit ? creditLine(record) : "";
  if (credit) body = `${body.trimEnd()}\n\n${credit}`;
  await saveDoc(
    {
      title: record.title,
      body,
      updatedAt: now,
      source: { id: record.id, platform: record.platform, url: record.url, author: record.author }
    },
    "photo:" + id
  );
  if (picked.length) await saveDoc(picked, "photo-images:" + id);

  // 同一事务里只加这一条，开着的图文页不会被覆盖
  await upsertPhotoEntry(
    { id, title: record.title, updatedAt: now, count: picked.length, cover: record.cover || null },
    { front: true }
  );
  notifySync();
  notifyPhotoChange("created", id);
  rememberConverted(record.id, "photo", id);
  return { id, dropped: Math.max(0, list.length - PHOTO_LIMIT) };
}
