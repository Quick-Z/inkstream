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

/**
 * 一条素材要同步哪些类型、哪些目标。
 * 有图片的帖子同时按图文目标同步（图片图文），并把图片带进勾选的长文目标
 * （公众号、知乎等长文平台支持图文混排，不能因为帖子带图就漏掉公众号）。
 * 同一平台同时出现在图文和长文目标里时只按图文同步一次。
 */
export function recordSyncTargets(rule, hasImages) {
  const photo = hasImages ? [...new Set(rule.pushPhoto || [])] : [];
  const inPhoto = new Set(photo);
  const article = [...new Set(rule.pushArticle || [])].filter((id) => !inPhoto.has(id));
  const out = [];
  if (photo.length) {
    out.push({ kind: "photo", targets: photo, publish: (rule.publishPhoto || []).filter((id) => inPhoto.has(id)) });
  }
  if (article.length) {
    out.push({
      kind: "article",
      targets: article,
      publish: (rule.publishArticle || []).filter((id) => article.includes(id))
    });
  }
  return out;
}

// 编辑器只能交回委托编号，不能通过 payload 或平台变体把草稿升级为公开发布。
export async function resolveBatchTarget(token, doc, id, payload) {
  const ticket = (await chrome.storage.session.get(BATCH_SYNC_KEY))[BATCH_SYNC_KEY];
  if (!token || ticket?.token !== token || !doc?.id || ticket.docId !== doc.id || ticket.kind !== doc.kind ||
      !["article", "photo"].includes(doc.kind) || !Array.isArray(ticket.targets) || !ticket.targets.includes(id) ||
      !Number.isFinite(ticket.createdAt) || Date.now() - ticket.createdAt > 12 * 60 * 1000) {
    throw new Error("本篇同步已停止或已过期");
  }
  // 缺少组信息的后台委托不能落入普通推送的前台开页路径。
  if (ticket.quiet !== false && !ticket.group?.runId) throw new Error("后台标签组已失效，未同步");
  if (payload && ticket.imageIds?.length && id !== "reddit") {
    const available = new Set((payload.images || []).filter(img => img.dataUrl).map(img => img.id));
    const ids = doc.kind === "photo" ? [...available] : (payload.segments || [])
      .filter(seg => seg.type === "image" && available.has(seg.image?.id)).map(seg => seg.image.id);
    const actual = [...new Set(ids)];
    if (actual.length !== ticket.imageIds.length || actual.some((key, i) => key !== ticket.imageIds[i])) {
      throw new Error(`图片缺失或顺序不符：推送稿 ${actual.length}/${ticket.imageIds.length} 张，请检查平台上限和文稿图片，未同步`);
    }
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
  const published = [], drafts = [], waiting = [], needsInfo = [], uncertain = [], errors = [], stopped = [], notStarted = [];
  // 日志只需要平台编号和最终状态，不复制任务载荷、标签页地址或整份回执。
  const destinations = [];
  for (const id of new Set(targets)) {
    const name = TARGET_NAMES[id] || platformName(id);
    const p = platforms?.find((item) => item.id === id);
    const why = skipped.find((item) => item.id === id)?.reason;
    let outcome = p ? platformOutcome(p) : why ? "error" : "uncertain";
    if (outcome === "done") outcome = p.published === true ? "published" : "draft";
    if (outcome === "running") outcome = "uncertain";
    destinations.push({ id, outcome });
    switch (outcome) {
      case "published": published.push(name); break;
      case "draft": drafts.push(name); break;
      case "waiting": waiting.push(`${name}已填好，${platformResultLabel(p).replace(/^已填入，/, "")}`); break;
      case "needsInfo": needsInfo.push(`${name}${platformResultLabel(p)}${p.warning || p.message ? `（${p.warning || p.message}）` : ""}`); break;
      case "error": errors.push(why || `${name}失败（${p?.message || "未完成同步"}）`); break;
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
    status, destinations, reason: [...parts, ...errors].join("；"),
    published: !!published.length, pushed: !!drafts.length, waiting: attention, pushFailed: !!errors.length,
    uncertain: !!uncertain.length, needsInfo: !!needsInfo.length, stopped: !!stopped.length, notStarted: !!notStarted.length
  };
}

/** 同一条素材可能同时同步到图文和长文目标，把两段回执合并成一行采集结果。 */
export function mergeSyncReceipts(receipts) {
  const list = (Array.isArray(receipts) ? receipts : []).filter(Boolean);
  if (!list.length) return { status: "skipped", destinations: [], reason: "" };
  if (list.length === 1) return list[0];
  const published = list.some((r) => r.published);
  const pushed = list.some((r) => r.pushed);
  const waiting = list.some((r) => r.waiting);
  const pushFailed = list.some((r) => r.pushFailed);
  const uncertain = list.some((r) => r.uncertain);
  const needsInfo = list.some((r) => r.needsInfo);
  const stopped = list.some((r) => r.stopped);
  const notStarted = list.some((r) => r.notStarted);
  const destinations = list.flatMap((r) => (Array.isArray(r.destinations) ? r.destinations : []));
  const reasons = list.map((r) => String(r.reason || "")).filter(Boolean);
  const reason = [...new Set(reasons.join("；").split("；").filter(Boolean))].join("；");
  const attention = waiting || uncertain || needsInfo;
  const progress = published || pushed || waiting || uncertain || needsInfo || stopped || notStarted;
  const status = pushFailed
    ? (progress ? "sync-partial" : "push-failed")
    : attention
      ? "waiting"
      : stopped || notStarted || !progress
        ? "skipped"
        : published && pushed
          ? "synced"
          : published ? "published" : "pushed";
  return { status, destinations, reason, published, pushed, waiting: attention, pushFailed, uncertain, needsInfo, stopped, notStarted };
}

// 老版本只保存一段中文说明。仅识别回执开头的完整成功段，不能从失败提示或当前配置推断去向。
const targetByName = new Map(Object.entries(TARGET_NAMES).map(([id, name]) => [name, id]));
export function loggedDestinations(row) {
  if (Array.isArray(row.destinations)) {
    return row.destinations.filter(d => d && Object.hasOwn(TARGET_NAMES, d.id));
  }
  if (!["pushed", "published", "synced", "sync-partial", "waiting", "uncertain", "needsInfo"].includes(row.status) &&
      !(row.status === "skipped" && row.recordId)) return [];
  const destinations = [];
  for (const part of String(row.reason || "").split("；")) {
    const match = /^(已存草稿到|已发布到)(.+)$/.exec(part);
    if (!match) break;
    if ((row.status === "pushed" && match[1] !== "已存草稿到") || (row.status === "published" && match[1] !== "已发布到")) break;
    const ids = match[2].split("、").map(name => targetByName.get(name.trim()));
    if (ids.some(id => !id)) break;
    for (const id of ids) destinations.push({ id, outcome: match[1] === "已存草稿到" ? "draft" : "published" });
  }
  return destinations;
}

// 只去掉已由图标和标签表达的成功前缀。错误消息和未知格式全部保留。
export function receiptDetail(reason, destinations) {
  let text = String(reason || "");
  for (const [outcome, prefix] of [["published", "已发布到"], ["draft", "已存草稿到"]]) {
    const names = new Set(destinations.filter(d => d.outcome === outcome).map(d => TARGET_NAMES[d.id]));
    if (!names.size) continue;
    const part = prefix + [...names].join("、");
    if (text === part) return "";
    if (text.startsWith(part + "；")) text = text.slice(part.length + 1);
  }
  return text;
}
