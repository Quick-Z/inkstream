/** 开发者版。采集页一次只委托一篇，后台逐个平台核对本轮选择和当前设置。 */
import { loadAutoPublishMap, autoPublishOn } from "./auto-publish.js";
import { loadConfig, TARGET_NAMES } from "./batch-config.js";
import { platformName, platformOutcome, platformResultLabel } from "./job.js";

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
  // 缺少组信息的后台委托不能落入普通推送的前台开页路径。
  if (ticket.quiet !== false && !ticket.group?.runId) throw new Error("后台标签组已失效，未同步");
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
  const published = [], drafts = [], waiting = [], needsInfo = [], uncertain = [], errors = [], stopped = [], notStarted = [];
  for (const id of targets) {
    const name = TARGET_NAMES[id] || platformName(id);
    const p = platforms?.find((item) => item.id === id);
    const why = skipped.find((item) => item.id === id)?.reason;
    if (!p && why) {
      errors.push(why);
      continue;
    }
    switch (p ? platformOutcome(p) : "uncertain") {
      case "done": (p.published === true ? published : drafts).push(name); break;
      case "waiting": waiting.push(`${name}已填好，${platformResultLabel(p).replace(/^已填入，/, "")}`); break;
      case "needsInfo": needsInfo.push(`${name}${platformResultLabel(p)}${p.warning || p.message ? `（${p.warning || p.message}）` : ""}`); break;
      case "error": errors.push(why || `${name}失败（${p.message || "未完成同步"}）`); break;
      case "stopped": stopped.push(name); break;
      case "pending": notStarted.push(name); break;
      default: uncertain.push(name); break;
    }
  }
  const parts = [];
  if (published.length) parts.push(`已发布到${published.join("、")}`);
  if (drafts.length) parts.push(`已存草稿到${drafts.join("、")}`);
  parts.push(...waiting, ...needsInfo);
  if (uncertain.length) parts.push(`${uncertain.join("、")}结果待核实，请先去平台核对，避免重复推送`);
  if (stopped.length) parts.push(`${stopped.join("、")}已停止`);
  if (notStarted.length) parts.push(`${notStarted.join("、")}未开始`);
  // 批量页沿用「待确认」汇总，明细分别写清下一步，不能因为有多种待办而归为「已同步」。
  const attention = !!(waiting.length || needsInfo.length || uncertain.length);
  const status = errors.length ? (parts.length ? "sync-partial" : "push-failed")
    : attention ? "waiting" : stopped.length || notStarted.length || !parts.length ? "skipped"
    : published.length && drafts.length ? "synced" : published.length ? "published" : "pushed";
  return {
    status, reason: [...parts, ...errors].join("；"),
    published: !!published.length, pushed: !!drafts.length, waiting: attention, pushFailed: !!errors.length,
    uncertain: !!uncertain.length, needsInfo: !!needsInfo.length, stopped: !!stopped.length, notStarted: !!notStarted.length
  };
}
