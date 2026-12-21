/**
 * 墨川 — 本地数据盘点与清理
 *
 * 所有文稿都在 IndexedDB 的 inkstream/docs 里，按 key 前缀分三块：
 *   文章  article-index / article:<id> / article-images:<id>（以及旧版 current*）
 *   贴图  photo-index / photo-trash / photo:<id> / photo-images:<id>
 *   采集  collect-index / collect-trash / collect:<id> / collect-images:<id> / collect-videos:<id>
 *
 * 这里只负责数数和删，不碰界面；设置页和各个板块页都可以直接用。
 */

import { forEachDoc, deleteDocs, clearDocsStore, ARTICLE_TRASH_KEY, PHOTO_TRASH_KEY } from "./store.js";
import { INDEX_KEY as COLLECT_INDEX_KEY, COLLECT_TRASH_KEY } from "../shared/collect-db.js";
import { clearLocalResidue, clearTaskResidue, clearPushRecords, clearPushRecordsOfKind } from "./local-residue.js";
import { clearContentPlan } from "../shared/content-plan.js";

export const DATA_FAMILIES = [
  {
    id: "articles",
    // U15 术语：长文 / 图文 / 素材（库）/ 文稿（本地）；「草稿」只指平台草稿箱
    label: "长文",
    unit: "篇",
    desc: "长文文稿，连同文稿里用到的图片、历史版本和最近删除里的文稿",
    // 清理确认里「连同…」那半句（UI-50）
    along: "图片和历史版本",
    index: "article-index",
    trash: ARTICLE_TRASH_KEY,
    match: (key) =>
      key === "article-index" ||
      // P1-14 历史版本 / P2-5 最近删除：跟着文章一起数、一起清
      key === "article-trash" ||
      key.startsWith("article-versions:") ||
      key === "current" ||
      key === "current-images" ||
      key.startsWith("article:") ||
      key.startsWith("article-images:"),
    doc: (key) => key === "current" || key.startsWith("article:")
  },
  {
    id: "photos",
    label: "图文",
    unit: "篇",
    desc: "图文文稿，连同图片、列表缩略图和最近删除里的图文",
    along: "图片和列表缩略图",
    index: "photo-index",
    trash: PHOTO_TRASH_KEY,
    match: (key) =>
      key === "photo-index" ||
      key === "photo-trash" ||
      key.startsWith("photo:") ||
      key.startsWith("photo-images:"),
    doc: (key) => key.startsWith("photo:")
  },
  {
    id: "collect",
    label: "素材",
    unit: "条",
    desc: "素材库和最近删除里的正文、来源、图片和视频",
    along: "来源、图片和视频",
    index: COLLECT_INDEX_KEY,
    trash: COLLECT_TRASH_KEY,
    match: (key) =>
      key === COLLECT_INDEX_KEY ||
      key === COLLECT_TRASH_KEY ||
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

/** 列表 / 回收站索引里的 id */
function idsOf(list) {
  return new Set((Array.isArray(list) ? list : []).filter((e) => e && typeof e.id === "string").map((e) => e.id));
}

/**
 * 数一遍本地库。
 * 返回 { articles, photos, collect, total, unknown }，每项是 { count, bytes, trashed }：
 * count 含「最近删除」里的文稿（清理会一起删），trashed 是其中在最近删除里的篇数。
 * UI-50：trashed 的算法和备份页（backup.js backupEstimate）一致——在回收站里、且不在列表里的才算，
 * 所以两边都能写成「列表里 19 篇 + 最近删除 1 篇」。
 */
export async function scanData() {
  const stats = {};
  const docIds = {};
  const lists = {};
  DATA_FAMILIES.forEach((f) => {
    stats[f.id] = { count: 0, bytes: 0, trashed: 0 };
    docIds[f.id] = new Set();
    lists[f.id] = { index: null, trash: null };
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
    if (fam.index && key === fam.index) lists[fam.id].index = value;
    if (fam.trash && key === fam.trash) lists[fam.id].trash = value;
    if (fam.doc(key)) {
      stats[fam.id].count += 1;
      const m = /^(?:article|photo|collect):(.+)$/.exec(String(key));
      if (m) docIds[fam.id].add(m[1]);
    }
  });

  DATA_FAMILIES.forEach((f) => {
    if (!f.trash) return;
    const live = idsOf(lists[f.id].index);
    idsOf(lists[f.id].trash).forEach((id) => {
      if (!live.has(id) && docIds[f.id].has(id)) stats[f.id].trashed += 1;
    });
  });

  const total = { count: 0, bytes: 0, trashed: 0 };
  DATA_FAMILIES.forEach((f) => {
    total.count += stats[f.id].count;
    total.bytes += stats[f.id].bytes;
    total.trashed += stats[f.id].trashed;
  });

  return { ...stats, total, unknown };
}

/**
 * 只清理一块，返回删掉的 key 数量。
 * 顺带清掉这一块在 IndexedDB 之外的残留（S4）：文章 / 图文的各平台短标题和「上次打开」，
 * 采集的「最近一次采集」记录；推送记录（可能带正文片段）在清文章或图文时一并忘掉。正在跑的任务不动。
 */
export async function clearFamily(id) {
  const fam = familyById(id);
  if (!fam) return 0;
  const keys = [];
  const docIds = new Set();
  await forEachDoc((key) => {
    if (!fam.match(key)) return;
    keys.push(key);
    const m = /^(article|photo):(.+)$/.exec(String(key));
    if (m) docIds.add(m[2]);
  });
  const removed = await deleteDocs(keys);
  clearLocalResidue(id, docIds);
  await clearContentPlan({ articles: "article", photos: "photo", collect: "collect" }[id]);
  await clearTaskResidue({
    push: id === "articles" || id === "photos",
    collect: id === "collect",
    cancelRunning: false
  }).catch(() => null);
  // U6 的推送记录（chrome.storage inkstream:push-history）里有这一类文稿的标题，一并删掉
  if (id === "articles") await clearPushRecordsOfKind("article");
  if (id === "photos") await clearPushRecordsOfKind("photo");
  return removed;
}

/**
 * 全部清理：把 docs 这个 object store 清空，再清掉 IndexedDB 之外的残留（S4）：
 * 各平台短标题、上次打开哪篇、账号昵称缓存，以及上一次推送 / 采集的记录（正在跑的先停掉）。
 * 主题和各项偏好设置保留。
 */
export async function clearAllData() {
  /* @dev-only */
  if (globalThis.chrome?.runtime?.sendMessage) {
    const result = await chrome.runtime.sendMessage({ type: "inkstream:operations-clear" });
    if (!result?.ok) throw new Error("未能停止后台运营任务，请稍后重试");
  }
  /* @end-dev-only */
  const tasks = await clearTaskResidue({ push: true, collect: true, cancelRunning: true }).catch(() => null);
  await clearDocsStore();
  clearLocalResidue("all");
  await clearPushRecords();
  await clearContentPlan();
  return { ok: true, tasks };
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
