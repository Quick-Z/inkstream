/**
 * 墨川 — 本地推送记录（U6）
 *
 * 每次推送任务结束（完成 / 停止 / 出错）时，后台把这次的回执存一份到 chrome.storage.local：
 *   "inkstream:push-history" = [ entry, ... ]（新的在前，最多 MAX_ENTRIES 条）
 *
 * entry = {
 *   id, startedAt, finishedAt, status,
 *   doc: { id, kind: "article"|"photo"|"video"|"", title, videoId? },
 *   retryOf,                        // 只重试部分平台时指向上一次；记录里会替换掉上一次那条
 *   platforms: [{ id, status, label, message, clicked, autoSaved, saved, published, waiting, waitingStage, warning, needsInfo, uncertain,
 *                 carried, aborted, interrupted, seconds }]
 * }
 *
 * 只存在本机，不上传；推送载荷（正文、图片）不进记录。
 */

import { jobIsForDoc, platformOutcome, summarizeJob } from "./job.js";

export const PUSH_HISTORY_KEY = "inkstream:push-history";
export const PENDING_PUSH_HANDLED_KEY = "inkstream:pending-push:handled:v1";
export const MAX_ENTRIES = 60;

const PLATFORM_FIELDS = [
  "id",
  "status",
  "label",
  "message",
  "clicked",
  "autoSaved",
  "saved",
  "waiting",
  "waitingStage",
  "waitingLabel",
  "published",
  "needsInfo",
  "uncertain",
  "timeout",
  "stage",
  "autoPublishError",
  "loginRequired",
  "warning",
  "carried",
  "carriedFrom",
  "aborted",
  "interrupted",
  "seconds",
  "attempt",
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
      ...(doc.videoId ? { videoId: doc.videoId } : {}),
      title: String(doc.title || "").slice(0, 120)
    },
    platforms: (job.platforms || []).map((p) => {
      const out = {};
      for (const k of PLATFORM_FIELDS) {
        if (p[k] == null || (p[k] === false && k !== "saved")) continue;
        out[k] = typeof p[k] === "string" ? p[k].slice(0, 400) : p[k];
      }
      // 任务停了还没开始的平台，状态仍是 queued
      if (out.status === "queued") out.label = "未开始";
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
  await s.remove([PUSH_HISTORY_KEY, PENDING_PUSH_HANDLED_KEY]);
}

/** 某篇文稿最近一次推送记录（没有返回 null） */
export async function lastPushForDoc(docId, videoId = "") {
  if (!docId) return null;
  const list = await loadPushHistory();
  return list.find((e) => jobIsForDoc(e, docId, videoId)) || null;
}

/** 同一文稿、每个平台只看最近一次实际推送。新任务还没来得及写入历史时也核对后台快照。 */
export function unverifiedTargets(doc, ids, history = [], latest) {
  const pending = new Set(ids);
  const found = [];
  const entries = [latest, ...history]
    .filter((e) => e?.id && e.status !== "running" && Array.isArray(e.platforms))
    .sort((a, b) => (b.finishedAt || b.startedAt || 0) - (a.finishedAt || a.startedAt || 0));
  for (const entry of entries) {
    if (!jobIsForDoc(entry, doc?.id, doc?.videoId) || (entry.doc.kind && doc.kind && entry.doc.kind !== doc.kind)) continue;
    for (const p of entry.platforms) {
      if (!pending.has(p?.id)) continue;
      const outcome = platformOutcome(p);
      if (outcome === "pending" || outcome === "running") continue;
      pending.delete(p.id);
      if (outcome === "uncertain") found.push({ id: p.id, jobId: entry.id });
    }
    if (!pending.size) break;
  }
  return found;
}

/** 一条记录的结果统计。保留旧字段，ok 只包含明确发布或存草稿的平台。 */
export function entryCounts(entry) {
  const { done: ok, error: failed, stopped: cancelled, pending: notStarted, ...rest } = summarizeJob(entry).counts;
  return { ...rest, ok, failed, cancelled, notStarted };
}
