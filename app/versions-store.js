/**
 * 墨川 — 长文历史版本的存储层（P1-14）
 *
 * 只管读写和容量，不碰界面，也不依赖 markdown-it（备份页、设置页也会 import）。
 *   article-versions:<id> = [{ at, title, markdown, chars, reason, label?, starred? }]，按 at 从新到旧。
 * 容量：每篇最多 50 份；所有文稿合计约 20MB（字符串按 UTF-16 两字节估）；超出按时间从旧到新淘汰，加星的不淘汰。
 * 只存 Markdown：图片仍然引用 article-images:<id>。以后做「清理未引用的图片」时，
 * 必须把各版本 markdown 里的 inkstream-img:<id> 也算作引用（versionImageRefs 可以直接用）。
 */

import { loadDoc, updateDoc, listKeys, ARTICLE_VERSIONS_PREFIX } from "./store.js";

export { ARTICLE_VERSIONS_PREFIX };

export const VERSIONS_PER_DOC = 50;
export const VERSIONS_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_MARKDOWN = 5 * 1024 * 1024;
const MAX_LIST = 200;

/** 记录原因（存英文 id，界面再翻成中文；备份校验也按这个形状收） */
export const REASON_LABEL = {
  open: "编辑前",
  auto: "自动",
  switch: "离开前",
  close: "关闭前",
  big: "大改动前",
  "replace-all": "全部替换前",
  paste: "大段粘贴前",
  "delete-blocks": "删除多块前",
  restore: "恢复前",
  conflict: "被覆盖前",
  manual: "手动保存"
};

export function versionsKey(id) {
  return ARTICLE_VERSIONS_PREFIX + id;
}

/** 规整一份版本列表：坏条目丢掉、同一时间戳只留一份、按时间从新到旧 */
export function cleanVersionList(list, now = Date.now()) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const v of list) {
    if (out.length >= MAX_LIST) break;
    if (!v || typeof v !== "object" || Array.isArray(v) || typeof v.markdown !== "string") continue;
    let at = Number(v.at);
    if (!Number.isFinite(at) || at <= 0) continue;
    at = Math.min(Math.floor(at), now);
    if (seen.has(at)) continue;
    seen.add(at);
    const item = {
      at,
      title: typeof v.title === "string" ? v.title.slice(0, 500) : "",
      markdown: v.markdown.slice(0, MAX_MARKDOWN),
      chars: Math.max(0, Math.floor(Number(v.chars) || 0))
    };
    if (typeof v.reason === "string" && /^[a-z][a-z-]{0,23}$/.test(v.reason)) item.reason = v.reason;
    if (typeof v.label === "string" && v.label.trim()) item.label = v.label.trim().slice(0, 60);
    if (v.starred === true) item.starred = true;
    out.push(item);
  }
  return out.sort((a, b) => b.at - a.at);
}

/** 每篇上限：超出时从最旧的、没加星的开始删 */
export function pruneVersionList(list, max = VERSIONS_PER_DOC) {
  const out = list.slice().sort((a, b) => b.at - a.at);
  for (let i = out.length - 1; out.length > max && i >= 0; i -= 1) {
    if (!out[i].starred) out.splice(i, 1);
  }
  return out;
}

/** 两份列表合并（备份恢复用）：按 at 去重，本机的名字 / 星标优先，再按每篇上限裁 */
export function mergeVersionLists(local, incoming) {
  const map = new Map();
  cleanVersionList(incoming).forEach((v) => map.set(v.at, v));
  cleanVersionList(local).forEach((v) => {
    const other = map.get(v.at);
    map.set(v.at, other ? { ...other, ...v, starred: !!(v.starred || other.starred) || undefined } : v);
  });
  const merged = [...map.values()].map((v) => {
    const out = { ...v };
    if (!out.starred) delete out.starred;
    if (!out.label) delete out.label;
    return out;
  });
  return pruneVersionList(merged);
}

export function versionBytes(v) {
  if (!v) return 0;
  return ((v.title || "").length + (v.markdown || "").length + (v.label || "").length) * 2 + 64;
}

/** 这份 markdown 里引用了哪些图片 id（以后清理孤儿图片时要把历史版本也算上） */
export function versionImageRefs(markdown) {
  const ids = new Set();
  String(markdown || "").replace(/inkstream-img:([A-Za-z0-9_-]+)/g, (_, id) => {
    ids.add(id);
    return "";
  });
  return ids;
}

export async function readVersions(id) {
  if (!id) return [];
  return cleanVersionList(await loadDoc(versionsKey(id)).catch(() => null));
}

function sameContent(a, b) {
  return !!a && !!b && (a.title || "") === (b.title || "") && (a.markdown || "") === (b.markdown || "");
}

/**
 * 记一份。和最新一份完全相同就不记，返回 null；记了返回那一条。
 * @param {string} id
 * @param {{ title?: string, markdown: string, chars?: number, reason?: string, at?: number }} v
 */
export async function addVersion(id, v) {
  if (!id || !v || typeof v.markdown !== "string") return null;
  const entry = {
    at: Math.floor(Number(v.at) || Date.now()),
    title: String(v.title || "").slice(0, 500),
    markdown: v.markdown.slice(0, MAX_MARKDOWN),
    chars: Math.max(0, Math.floor(Number(v.chars) || 0)),
    reason: REASON_LABEL[v.reason] ? v.reason : "auto"
  };
  let added = null;
  await updateDoc(versionsKey(id), (current) => {
    const list = cleanVersionList(current, Number.MAX_SAFE_INTEGER);
    if (sameContent(list[0], entry)) return undefined;
    // 时间戳当主键用：同一毫秒（或时钟回拨）往后挪一点，保证唯一且是最新
    if (list.length && entry.at <= list[0].at) entry.at = list[0].at + 1;
    added = entry;
    return pruneVersionList([entry, ...list]);
  });
  if (added) scheduleQuota();
  return added;
}

/** 改一条的名字 / 星标；patch 里给 label:"" 表示去掉名字 */
export async function patchVersion(id, at, patch) {
  let hit = null;
  await updateDoc(versionsKey(id), (current) => {
    const list = cleanVersionList(current, Number.MAX_SAFE_INTEGER);
    const i = list.findIndex((v) => v.at === at);
    if (i < 0) return undefined;
    const next = { ...list[i] };
    if ("label" in patch) {
      const label = String(patch.label || "").trim().slice(0, 60);
      if (label) next.label = label;
      else delete next.label;
    }
    if ("starred" in patch) {
      if (patch.starred) next.starred = true;
      else delete next.starred;
    }
    list[i] = next;
    hit = next;
    return list;
  });
  // 取消星标后可能超出每篇上限：下次记新版本时再裁，这里不动别的条目
  return hit;
}

/* ---------------- 总量上限：所有文稿合计约 20MB ---------------- */

let quotaTimer = null;
let quotaRanAt = 0;

function scheduleQuota() {
  if (quotaTimer) return;
  const wait = Math.max(2000, 60000 - (Date.now() - quotaRanAt));
  quotaTimer = setTimeout(() => {
    quotaTimer = null;
    quotaRanAt = Date.now();
    enforceVersionQuota().catch(() => {});
  }, wait);
}

/**
 * 所有文稿的历史版本合计超过上限时，按时间从旧到新删没加星的，直到回到上限以内。
 * @returns {Promise<number>} 删掉了几份
 */
export async function enforceVersionQuota(limit = VERSIONS_TOTAL_BYTES) {
  const keys = await listKeys(ARTICLE_VERSIONS_PREFIX);
  let total = 0;
  const candidates = [];
  for (const key of keys) {
    const list = cleanVersionList(await loadDoc(key).catch(() => null), Number.MAX_SAFE_INTEGER);
    list.forEach((v) => {
      const size = versionBytes(v);
      total += size;
      if (!v.starred) candidates.push({ key, at: v.at, size });
    });
  }
  if (total <= limit) return 0;
  candidates.sort((a, b) => a.at - b.at);
  const drop = new Map();
  let n = 0;
  for (const c of candidates) {
    if (total <= limit) break;
    total -= c.size;
    if (!drop.has(c.key)) drop.set(c.key, new Set());
    drop.get(c.key).add(c.at);
    n += 1;
  }
  for (const [key, ats] of drop) {
    await updateDoc(key, (current) => {
      const list = cleanVersionList(current, Number.MAX_SAFE_INTEGER);
      const next = list.filter((v) => v.starred || !ats.has(v.at));
      return next.length === list.length ? undefined : next;
    }).catch(() => {});
  }
  return n;
}
