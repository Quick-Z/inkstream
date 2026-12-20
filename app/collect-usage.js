/**
 * 素材的使用记录。按文稿类型和编号关联本机索引、最近删除、转稿来源和仍在保留期内的推送记录。
 * 仅在内存里做关联，不把推送结果写进素材。清空 / 淘汰旧记录后不再据此断言发布状态。
 */
import { getDoc, getDocsBatch } from "../shared/collect-db.js";
import { VIDEO_DRAFT_KEY } from "../shared/video-draft.js";
import { loadPushHistory, MAX_ENTRIES } from "../shared/push-history.js";
import { platformName, platformOutcome, platformResultLabel } from "../shared/job.js";
import { collectionMeta } from "../shared/kinds.js";
import { escapeAttr, escapeHtml, formatWhen, titleOr } from "../shared/text.js";
import { readConverted, conversionLinks } from "./collect-library.js";
import { safeHttpUrl } from "./source-bar.js";

const list = (v) => Array.isArray(v) ? v : [];
const docKey = (doc) => `${doc.kind}:${doc.id}`;
const stamp = (n) => Number.isFinite(n) && n > 0 ? n : 0;
const kinds = { article: "长文", photo: "图文", video: "视频" };

export const USAGE_FILTERS = {
  unused: "未使用", converted: "已转稿", draft: "已存草稿", published: "已发布",
  waiting: "待确认", needsInfo: "需补信息", uncertain: "结果待核实", error: "推送失败", noHistory: "推送暂无记录"
};

/** 只缓存旧文稿的来源字段，不缓存正文、封面或媒体。新转的单篇直接读轻量索引。 */
const sourceCache = new Map();

function readBatch(keys) {
  return getDocsBatch(keys).catch(() => Promise.all(keys.map((key) => getDoc(key).catch(() => null))));
}

function sourceFields(doc) {
  const sources = [doc?.source, ...list(doc?.sources)].filter(Boolean).map((s) => ({
    id: s.id || s.collectId, url: safeHttpUrl(s.url)
  }));
  return { sources, at: stamp(doc?.convertedAt) || stamp(doc?.createdAt) };
}

/** 没有来源索引的旧文稿仍可能保留 source，包括 v1 映射已被后一次转稿覆盖的文稿。 */
export async function loadUsageData(items, { reset = false } = {}) {
  if (reset) sourceCache.clear();
  const [[articles, photos, articleTrash, photoTrash, trash, video], history] = await Promise.all([
    readBatch(["article-index", "photo-index", "article-trash", "photo-trash", "collect-trash", VIDEO_DRAFT_KEY]),
    loadPushHistory()
  ]);
  const known = new Set(items.map((r) => r.id));
  const docs = [];
  const missing = [];
  const seen = new Set();
  for (const [kind, entries, deleted] of [["article", articles, false], ["photo", photos, false],
    ["article", articleTrash, true], ["photo", photoTrash, true]]) {
    for (const entry of list(entries)) {
      if (!entry?.id) continue;
      const key = `${kind}:${entry.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const doc = { kind, id: entry.id, title: entry.title, updatedAt: stamp(entry.updatedAt), deleted };
      docs.push(doc);
      if (known.has(entry.collectId)) {
        doc.sources = [{ id: entry.collectId }];
        doc.at = stamp(entry.convertedAt);
      } else if (sourceCache.has(key)) Object.assign(doc, sourceCache.get(key));
      else missing.push(doc);
    }
  }
  for (const key of sourceCache.keys()) if (!seen.has(key)) sourceCache.delete(key);
  for (let i = 0; i < missing.length; i += 16) {
    const batch = missing.slice(i, i + 16);
    const keys = batch.map(docKey);
    const values = await readBatch(keys);
    values.forEach((stored, i) => {
      if (!stored) return;
      const fields = sourceFields(stored);
      Object.assign(batch[i], fields);
      sourceCache.set(keys[i], fields);
    });
  }
  return { docs, history, video, trash: list(trash).filter(Boolean).map((row) => ({ id: row.id })), converted: readConverted() };
}

/** 一份稿件同次重试时，只取保留下来的回执。标题相同、类型不同都不能替代文稿编号。 */
function receiptsByDoc(history, byId) {
  const result = new Map();
  const entries = list(history).filter((h) => h?.id).slice(0, MAX_ENTRIES);
  const skip = new Set(entries.map((h) => h.retryOf).filter(Boolean));
  for (const entry of entries) {
    const { doc } = entry;
    if (skip.has(entry.id) || !doc?.id) continue;
    skip.add(entry.id);
    const kind = doc.kind || byId.get(doc.id);
    if (!Object.hasOwn(kinds, kind)) continue;
    // 旧视频回执只有恒定的 video-draft，不能归给现在的视频。
    if (kind === "video" && (!doc.videoId || doc.id !== VIDEO_DRAFT_KEY)) continue;
    const key = docKey({ kind, id: kind === "video" ? doc.videoId : doc.id });
    const hits = result.get(key) || [];
    const at = stamp(entry.finishedAt) || stamp(entry.startedAt);
    for (const p of list(entry.platforms)) {
      if (!p?.id) continue;
      const outcome = platformOutcome(p);
      const status = outcome === "done" ? (p.published === true ? "published" : "draft") : outcome;
      hits.push({ at, status, label: platformResultLabel(p), platform: platformName(p.id), carried: !!p.carried,
        title: doc.title, note: p.warning || p.message || "" });
    }
    result.set(key, hits.sort((a, b) => b.at - a.at));
  }
  return result;
}

/** Map<素材编号, {docs, counts, videos}>。共用一篇合成稿时，各条来源各关联一次。 */
export function usageByRecord(items, { docs = [], history, video, trash, converted = {} } = {}) {
  const records = new Set(items.map((r) => r.id));
  const deleted = new Set(list(trash).map((r) => r?.id));
  const urls = new Map();
  const byId = new Map();
  const byKey = new Map();
  const links = new Map();
  const link = (recordId, doc, at = 0) => {
    if (!records.has(recordId)) return;
    if (!links.has(recordId)) links.set(recordId, new Map());
    const rows = links.get(recordId);
    const key = docKey(doc);
    rows.set(key, at || rows.get(key) || 0);
    byId.set(doc.id, byId.has(doc.id) && byId.get(doc.id) !== doc.kind ? null : doc.kind);
  };
  for (const row of items) {
    const url = safeHttpUrl(row.url);
    if (url) urls.set(url, row.id);
    for (const old of conversionLinks(converted[row.id])) link(row.id, old, old.at);
  }
  // 旧版本同链接重采会更换编号。原编号在最近删除里时，它仍是独立的旧版本。
  const sourceId = (s) => records.has(s.id) || deleted.has(s.id) ? s.id : urls.get(s.url);
  for (const doc of docs) {
    byKey.set(docKey(doc), doc);
    for (const s of list(doc.sources)) link(sourceId(s), doc, doc.at);
  }
  if (video?.file && video.source) {
    const id = sourceId(sourceFields(video).sources[0]);
    const draft = { id: video.file.editId || VIDEO_DRAFT_KEY, kind: "video", title: video.title || video.file.name,
      updatedAt: video.updatedAt, legacy: !video.file.editId };
    byKey.set(docKey(draft), draft);
    link(id, draft);
  }
  const receipts = receiptsByDoc(history, byId);
  const usage = new Map();
  for (const [recordId, rows] of links) {
    const related = [];
    const counts = {};
    for (const [key, at] of rows) {
      const doc = byKey.get(key);
      const hits = receipts.get(key) || [];
      // 彻底删除后只展示仍有回执佐证的旧稿，不能再给「打开」入口。
      if (!doc && !hits.length) continue;
      const [kind, id] = key.split(":");
      related.push({ kind, id, title: hits[0]?.title, deleted: !doc, ...doc, inTrash: !!doc?.deleted, at, receipts: hits });
      for (const hit of hits) counts[hit.status] = (counts[hit.status] || 0) + 1;
    }
    if (related.length) {
      related.sort((a, b) => b.at - a.at || (b.updatedAt || 0) - (a.updatedAt || 0));
      usage.set(recordId, { docs: related.filter((d) => d.kind !== "video"), videos: related.filter((d) => d.kind === "video"), counts });
    }
  }
  return usage;
}

export function matchesUsage(hit, filter) {
  if (!filter) return true;
  if (filter === "unused") return !hit;
  if (filter === "converted") return !!hit?.docs.length;
  if (filter === "noHistory") return !hit || !Object.keys(hit.counts).length;
  return !!hit?.counts[filter];
}

/** 应用于平台和搜索之后；类型沿用列表插画的分组，文字帖归长文，图片帖归图文。 */
export function matchesLibrary(row, filters, library, usage) {
  if (filters.favorite && !library.favorites.has(row.id)) return false;
  if (filters.kind && filters.kind !== collectionMeta(row).entry) return false;
  if (filters.group && !library.groups.find((g) => g.id === filters.group)?.ids.has(row.id)) return false;
  return matchesUsage(usage.get(row.id), filters.usage);
}

const when = (at) => at ? escapeHtml(formatWhen(at, { time: "always" })) : "";

function docHtml(doc) {
  const { id, kind, title, at, updatedAt, receipts, deleted } = doc;
  const video = kind === "video";
  const name = video ? title || "未命名视频" : titleOr(title, kind);
  const date = at ? `${when(at)} ${video ? "带入视频页" : "转稿"}` : updatedAt ? `${when(updatedAt)} 更新` : "";
  const open = deleted ? `<span>${video ? "视频已更换或清空" : doc.inTrash ? "最近删除" : "文稿已删除"}</span>`
    : `<button class="detail-converted-open" type="button" data-doc="${escapeAttr(id)}" data-kind="${kind}" aria-label="打开${kinds[kind]}《${escapeAttr(name)}》">打开</button>`;
  return `<li class="detail-converted-item">
    <div class="usage-doc"><span class="tag">${kinds[kind]}</span><b title="${escapeAttr(name)}">${escapeHtml(name)}</b>${open}<span>${date}</span></div>
    ${receipts.map((p) => `<div class="usage-result" data-status="${p.status}">
      <span>${escapeHtml(p.platform)}</span><strong>${escapeHtml(p.label)}</strong>
      <span>${p.carried ? "沿用上次回执" : when(p.at)}</span>
      ${p.note && !["published", "draft"].includes(p.status) ? `<span class="usage-note">${escapeHtml(p.note)}</span>` : ""}
    </div>`).join("")}
  </li>`;
}

/** 一行摘要，展开后按文稿查看各次回执。只替换这块，保留详情滚动、媒体和键盘焦点。 */
export function paintUsage(box, hit) {
  if (!box) return;
  const { docs = [], counts = {}, videos = [] } = hit || {};
  const summary = [];
  if (docs.length) summary.push(`已转稿 ${docs.length} 篇`);
  if (videos.length) summary.push("已带进视频页");
  for (const status of ["draft", "published", "waiting", "needsInfo", "uncertain", "error"]) {
    if (counts[status]) summary.push(`${USAGE_FILTERS[status]} ${counts[status]}`);
  }
  if (!Object.keys(counts).length) summary.push(hit ? "推送暂无记录" : "暂无记录");
  const html = `<summary title="推送去向仅统计本机最近 ${MAX_ENTRIES} 条记录">使用记录<span>${summary.join(" · ")}</span></summary>
    <p>推送去向按本机最近 ${MAX_ENTRIES} 条推送记录中的平台回执统计。记录可能已清理或过期。${videos.some((v) => v.legacy) ? "旧版视频缺少独立编号，无法区分推送记录。" : ""}</p>
    <ul>${docs.concat(videos).map(docHtml).join("")}</ul>`;
  if (box.innerHTML === html) return;
  const focused = box.contains(document.activeElement) ? document.activeElement : null;
  box.innerHTML = html;
  if (focused) {
    const target = [...box.querySelectorAll("[data-doc]")].find((b) => b.dataset.doc === focused.dataset.doc);
    (target || box.querySelector("summary")).focus({ preventScroll: true });
  }
}
