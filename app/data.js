/**
 * 墨川 inkstream — 本地数据盘点与清理
 *
 * 所有文稿都在 IndexedDB 的 inkstream/docs 里，按 key 前缀分三块：
 *   文章  article-index / article:<id> / article-images:<id>（以及旧版 current*）
 *   贴图  photo-index  / photo:<id>  / photo-images:<id>
 *   采集  collect-index / collect:<id> / collect-images:<id> / collect-videos:<id>
 *
 * 这里只负责数数和删，不碰界面；设置页和各个板块页都可以直接用。
 */

import { forEachDoc, deleteDocs, clearDocsStore } from "./store.js";

export const DATA_FAMILIES = [
  {
    id: "articles",
    label: "文章",
    unit: "篇",
    desc: "长文稿件，连同文稿里用到的图片",
    match: (key) =>
      key === "article-index" ||
      key === "current" ||
      key === "current-images" ||
      key.startsWith("article:") ||
      key.startsWith("article-images:"),
    doc: (key) => key === "current" || key.startsWith("article:")
  },
  {
    id: "photos",
    label: "贴图",
    unit: "篇",
    desc: "图文稿件，连同图片和列表缩略图",
    match: (key) =>
      key === "photo-index" || key.startsWith("photo:") || key.startsWith("photo-images:"),
    doc: (key) => key.startsWith("photo:")
  },
  {
    id: "collect",
    label: "采集",
    unit: "条",
    desc: "从各个平台收下来的正文、图片和视频",
    match: (key) =>
      key === "collect-index" ||
      key.startsWith("collect:") ||
      key.startsWith("collect-images:") ||
      key.startsWith("collect-videos:"),
    doc: (key) => key.startsWith("collect:")
  }
];

export function familyById(id) {
  return DATA_FAMILIES.find((f) => f.id === id) || null;
}

function familyOf(key) {
  return DATA_FAMILIES.find((f) => f.match(key)) || null;
}

/** 粗略估算占用：字符串按 UTF-16 两个字节算，Blob 用自带的 size */
function roughSize(value, depth = 0) {
  if (value == null) return 0;
  if (typeof value === "string") return value.length * 2;
  if (typeof value === "number") return 8;
  if (typeof value === "boolean") return 4;
  if (typeof Blob !== "undefined" && value instanceof Blob) return value.size || 0;
  if (value instanceof ArrayBuffer) return value.byteLength || 0;
  if (ArrayBuffer.isView(value)) return value.byteLength || 0;
  if (Array.isArray(value)) {
    if (depth > 5) return 0;
    return value.reduce((sum, item) => sum + roughSize(item, depth + 1), 8);
  }
  if (typeof value === "object") {
    if (depth > 5) return 0;
    let sum = 8;
    for (const key of Object.keys(value)) sum += key.length * 2 + roughSize(value[key], depth + 1);
    return sum;
  }
  return 0;
}

/**
 * 数一遍本地库。
 * 返回 { articles, photos, collect, total, unknown }，每项是 { count, bytes }。
 */
export async function scanData() {
  const stats = {};
  DATA_FAMILIES.forEach((f) => {
    stats[f.id] = { count: 0, bytes: 0 };
  });
  const unknown = { count: 0, bytes: 0 };

  await forEachDoc((key, value) => {
    const fam = familyOf(key);
    const bytes = roughSize(value);
    if (!fam) {
      unknown.count += 1;
      unknown.bytes += bytes;
      return;
    }
    stats[fam.id].bytes += bytes;
    if (fam.doc(key)) stats[fam.id].count += 1;
  });

  const total = { count: 0, bytes: 0 };
  DATA_FAMILIES.forEach((f) => {
    total.count += stats[f.id].count;
    total.bytes += stats[f.id].bytes;
  });

  return { ...stats, total, unknown };
}

/** 只清理一块，返回删掉的 key 数量 */
export async function clearFamily(id) {
  const fam = familyById(id);
  if (!fam) return 0;
  const keys = [];
  await forEachDoc((key) => {
    if (fam.match(key)) keys.push(key);
  });
  return deleteDocs(keys);
}

/** 全部清理：直接把 docs 这个 object store 清空 */
export async function clearAllData() {
  await clearDocsStore();
  return true;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n ? `${n} B` : "0 B";
  const kb = n / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}
