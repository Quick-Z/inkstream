/** 开发者版。采集页一次只委托一篇，后台逐个平台核对本轮选择和当前设置。 */
import { loadAutoPublishMap, autoPublishOn } from "./auto-publish.js";
import { loadConfig, TARGET_NAMES } from "./batch-config.js";

export const BATCH_SYNC_KEY = "inkstream:batch-sync";

export function syncTargets(rule, kind) {
  return kind === "photo"
    ? { targets: rule.pushPhoto, publish: rule.publishPhoto }
    : { targets: rule.pushArticle, publish: rule.publishArticle };
}

// 编辑器只能交回委托编号，不能通过 payload 或平台变体把草稿升级为公开发布。
export async function resolveBatchTarget(token, doc, id) {
  const ticket = (await chrome.storage.session.get(BATCH_SYNC_KEY))[BATCH_SYNC_KEY];
  if (!token || ticket?.token !== token || !doc?.id || ticket.docId !== doc.id || ticket.kind !== doc.kind ||
      !["article", "photo"].includes(doc.kind) || !Array.isArray(ticket.targets) || !ticket.targets.includes(id) ||
      !Number.isFinite(ticket.createdAt) || Date.now() - ticket.createdAt > 12 * 60 * 1000) {
    throw new Error("本篇同步已停止或已过期");
  }
  let autoPublish = false;
  if (Array.isArray(ticket.publish) && ticket.publish.includes(id)) {
    const [config, map] = await Promise.all([loadConfig(), loadAutoPublishMap()]);
    const rule = config.platforms[ticket.source];
    autoPublish = !!rule?.enabled && rule.after === "push" && syncTargets(rule, doc.kind).publish.includes(id)
      && autoPublishOn(map, id);
  }
  return { batch: true, batchRunId: ticket.group?.runId, autoPublish };
}

/** 以回执为准。不同目标可能同时有草稿、已发布、停在编辑页和失败。 */
export function syncReceipt(targets, platforms, skipped = []) {
  const published = [], drafts = [], waiting = [], errors = [];
  for (const id of targets) {
    const name = TARGET_NAMES[id] || id;
    const p = platforms.find((item) => item.id === id);
    if (p?.status !== "done") {
      const why = skipped.find((item) => item.id === id)?.reason;
      errors.push(why || `${name}：${p?.message || "未完成同步"}`);
    } else if (p.published === true) published.push(name);
    else if (p.waiting) waiting.push(name);
    else drafts.push(name);
  }
  const parts = [];
  if (published.length) parts.push(`已发布到${published.join("、")}`);
  if (drafts.length) parts.push(`已存草稿到${drafts.join("、")}`);
  if (waiting.length) parts.push(`${waiting.join("、")}已填好，请在平台页面确认`);
  const status = errors.length ? (parts.length ? "sync-partial" : "push-failed")
    : parts.length > 1 ? "synced" : published.length ? "published" : waiting.length ? "waiting" : "pushed";
  return {
    status, reason: [...parts, ...errors].join("；"),
    published: !!published.length, pushed: !!drafts.length, waiting: !!waiting.length, pushFailed: !!errors.length
  };
}
