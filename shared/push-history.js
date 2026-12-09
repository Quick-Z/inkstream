/**
 * 墨川 — 本地推送记录（U6）
 *
 * 每次推送任务结束（完成 / 停止 / 出错）时，后台把这次的回执存一份到 chrome.storage.local：
 *   "inkstream:push-history" = [ entry, ... ]（新的在前，最多 MAX_ENTRIES 条）
 *
 * entry = {
 *   id, startedAt, finishedAt, status,
 *   doc: { id, kind: "article"|"photo"|"", title },
 *   retryOf,                        // 只重试部分平台时指向上一次；记录里会替换掉上一次那条
 *   platforms: [{ id, status, label, message, clicked, autoSaved, waiting, waitingStage, warning,
 *                 carried, aborted, interrupted, seconds }]
 * }
 *
 * 只存在本机，不上传；推送载荷（正文、图片）不进记录。
 */

import { isUserStopped } from "./job.js";

export const PUSH_HISTORY_KEY = "inkstream:push-history";
export const MAX_ENTRIES = 60;

const PLATFORM_FIELDS = [
  "id",
  "status",
  "label",
  "message",
  "clicked",
  "autoSaved",
  "waiting",
  "waitingStage",
  "published",
  "warning",
  "carried",
  "aborted",
  "interrupted",
  "seconds",
  "adapterVersion"
];

function store() {
  return typeof chrome !== "undefined" && chrome.storage && chrome.storage.local ? chrome.storage.local : null;
}

/** 从后台的 job 里挑出要留档的字段 */
export function historyEntry(job) {
  if (!job || !job.id) return null;
  const doc = job.doc && typeof job.doc === "object" ? job.doc : {};
  return {
    id: String(job.id),
    startedAt: job.startedAt || 0,
    finishedAt: job.finishedAt || Date.now(),
    status: job.status || "done",
    retryOf: job.retryOf || null,
    doc: {
      id: doc.id ? String(doc.id) : "",
      kind: doc.kind || "",
      title: String(doc.title || "").slice(0, 120)
    },
    platforms: (job.platforms || []).map((p) => {
      const out = {};
      for (const k of PLATFORM_FIELDS) {
        if (p[k] === undefined || p[k] === null || p[k] === false) continue;
        out[k] = typeof p[k] === "string" ? p[k].slice(0, 400) : p[k];
      }
      // 任务停了还没开始的平台，状态仍是 queued
      if (out.status === "queued") out.label = out.label || "未开始";
      return out;
    })
  };
}

export async function loadPushHistory() {
  const s = store();
  if (!s) return [];
  try {
    const got = await s.get(PUSH_HISTORY_KEY);
    const list = got && got[PUSH_HISTORY_KEY];
    return Array.isArray(list) ? list.filter((e) => e && e.id) : [];
  } catch (e) {
    return [];
  }
}

/**
 * 记一次结束的任务：先读、合并、再写（多个窗口 / 后台同时写也不会互相盖掉）。
 * 同一个 id 再记一次就覆盖；带 retryOf 的会把被重试的那一条替换掉（新记录已包含它的结果）。
 */
export async function recordPushJob(job) {
  const s = store();
  const entry = historyEntry(job);
  if (!s || !entry) return false;
  try {
    const list = await loadPushHistory();
    const next = list.filter((e) => e.id !== entry.id && (!entry.retryOf || e.id !== entry.retryOf));
    next.unshift(entry);
    next.sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
    await s.set({ [PUSH_HISTORY_KEY]: next.slice(0, MAX_ENTRIES) });
    return true;
  } catch (e) {
    return false;
  }
}

export async function removePushHistory(id) {
  const s = store();
  if (!s) return;
  const list = await loadPushHistory();
  await s.set({ [PUSH_HISTORY_KEY]: list.filter((e) => e.id !== id) });
}

export async function clearPushHistory() {
  const s = store();
  if (!s) return;
  await s.remove(PUSH_HISTORY_KEY);
}

/** 某篇文稿最近一次推送记录（没有返回 null） */
export async function lastPushForDoc(docId) {
  if (!docId) return null;
  const list = await loadPushHistory();
  return list.find((e) => e.doc && e.doc.id === String(docId)) || null;
}

/** 一条记录的结果统计 */
export function entryCounts(entry) {
  const ps = (entry && entry.platforms) || [];
  const ok = ps.filter((p) => p.status === "done").length;
  // 用户点了停止时正在推的那个（旧记录写「已取消」）算停止；看门狗叫停的（label 仍是「失败」）算失败
  const cancelled = ps.filter((p) => isUserStopped(p)).length;
  const notStarted = ps.filter((p) => p.status === "queued").length;
  const failed = ps.filter((p) => p.status === "error" && !isUserStopped(p)).length;
  return { total: ps.length, ok, failed, cancelled, notStarted };
}
