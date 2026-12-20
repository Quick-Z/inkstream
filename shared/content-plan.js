/**
 * 墨川 — 本机内容计划。日程只管提醒，复盘里每项代表用户手填的一次发布。
 * chrome.storage.local[CONTENT_PLAN_KEY] = { version: 1, schedules: [], reviews: [] }。
 * source 只留索引种类和 id，kind 记录作品的内容形态。时间存毫秒时间戳，按本地日历展示。
 * 后台只读。页面写入时锁住同一个键，重新读最新记录并核对正在编辑的那一项。
 */

export const CONTENT_PLAN_KEY = "inkstream:content-plan:v1";
export const REVIEW_PERIODS = { h24: "24 小时", d7: "7 天" };
export const REVIEW_METRICS = { views: "阅读 / 播放", likes: "点赞", comments: "评论", saves: "收藏" };
export const PLAN_LIMITS = { title: 240, platform: 64, url: 4096 };

const metricKeys = Object.keys(REVIEW_METRICS);
const sourceKinds = ["article", "photo", "video", "collect"];
const isId = (s) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(s);
const isTime = (n) => Number.isSafeInteger(n) && n > 0 && n < Date.UTC(10000, 0, 1);
const emptyPlan = () => ({ version: 1, schedules: [], reviews: [] });

/** 只允许用户主动打开普通网页。凭据、其他协议及畸形地址都不写入。 */
export function publicUrl(input) {
  if (typeof input !== "string") return "";
  const text = input.trim();
  if (text.length > PLAN_LIMITS.url || !/^https?:\/\/[^\s/\\]/i.test(text) || /[\s\\\x00-\x1f]/.test(text)) return "";
  try {
    const url = new URL(text);
    return url.hostname && !url.username && !url.password ? text : "";
  } catch (e) {
    return "";
  }
}

function field(value, limit) {
  return typeof value === "string" ? value.replace(/[\x00-\x1f]+/g, " ").trim().slice(0, limit) : "";
}

function cleanItem(group, item) {
  if (!isId(item?.id)) return null;
  const { id, source, kind } = item;
  const title = field(item.title, PLAN_LIMITS.title);
  const platform = field(item.platform, PLAN_LIMITS.platform);
  if (!title || !platform || !["article", "gallery", "video", "post"].includes(kind)) return null;
  // 视频草稿只有一个存储键。必须记录换片时生成的文件编号，不能把旧草稿关联到下一条视频。
  const linked = sourceKinds.includes(source?.kind) && isId(source.id) &&
    !(source.kind === "video" && ["video-draft", "legacy"].includes(source.id));
  const base = { id, title, platform, kind, source: linked ? { kind: source.kind, id: source.id } : null };
  if (group === "schedules") {
    if (!isTime(item.remindAt) || typeof item.done !== "boolean") return null;
    return { ...base, remindAt: item.remindAt, done: item.done };
  }
  if (!isTime(item.publishedAt)) return null;
  const metrics = {};
  for (const period of Object.keys(REVIEW_PERIODS)) {
    metrics[period] = {};
    for (const key of metricKeys) {
      const value = item.metrics?.[period]?.[key];
      metrics[period][key] = Number.isSafeInteger(value) && value >= 0 ? value : null;
    }
  }
  return { ...base, publishedAt: item.publishedAt, url: publicUrl(item.url), metrics,
    scheduleId: isId(item.scheduleId) ? item.scheduleId : null };
}

/** 备份白名单和本机读取共用。丢掉未知字段、无效项和重复 id，无法识别的版本返回 null。 */
export function cleanContentPlan(raw) {
  if (raw?.version !== 1 || !Array.isArray(raw.schedules) || !Array.isArray(raw.reviews)) return null;
  const plan = emptyPlan();
  for (const group of ["schedules", "reviews"]) {
    const seen = new Set();
    for (const row of raw[group]) {
      const item = cleanItem(group, row);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      plan[group].push(item);
    }
  }
  return detachDeletedSchedules(plan);
}

function detachDeletedSchedules(plan) {
  const ids = new Set(plan.schedules.map((s) => s.id));
  for (const row of plan.reviews) if (!ids.has(row.scheduleId)) row.scheduleId = null;
  return plan;
}

export async function loadContentPlan() {
  const raw = (await chrome.storage.local.get(CONTENT_PLAN_KEY))[CONTENT_PLAN_KEY];
  if (raw === undefined) return emptyPlan();
  const plan = cleanContentPlan(raw);
  if (!plan) throw new Error("内容计划的格式无法识别，已保留原数据");
  return plan;
}

let pending = Promise.resolve();
export function withPlanLock(fn) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request(CONTENT_PLAN_KEY, fn);
  const work = pending.then(fn);
  pending = work.catch(() => {});
  return work;
}

async function writePlan(plan) {
  if (plan.schedules.length || plan.reviews.length) {
    await chrome.storage.local.set({ [CONTENT_PLAN_KEY]: detachDeletedSchedules(plan) });
  } else {
    await chrome.storage.local.remove(CONTENT_PLAN_KEY);
  }
  return plan;
}

/** 新增时 previous 传 null，删除时 fields 传 null。删除日程不删除已经独立记录的复盘。 */
export function saveContentItem(group, previous, fields) {
  return withPlanLock(async () => {
    if (group !== "schedules" && group !== "reviews") throw new Error("找不到这组记录");
    const plan = await loadContentPlan();
    const items = plan[group];
    const index = previous ? items.findIndex((row) => row.id === previous.id) : items.length;
    if (previous && (index < 0 || JSON.stringify(items[index]) !== JSON.stringify(previous))) {
      throw new Error("这项记录已在别处改动或删除，请重新打开后再编辑");
    }
    if (fields === null && previous) {
      items.splice(index, 1);
    } else {
      const item = cleanItem(group, { ...fields, id: previous?.id || crypto.randomUUID() });
      if (!item) throw new Error("请检查标题、平台和时间");
      if (!previous && item.scheduleId && items.some((r) => r.scheduleId === item.scheduleId)) {
        throw new Error("这项日程已经有复盘，请重新打开后编辑");
      }
      items[index] = item;
    }
    return writePlan(plan);
  });
}

/** 按来源清理只删与该来源关联的两类记录，不传参数清空。 */
export function clearContentPlan(sourceKind = "all") {
  return withPlanLock(async () => {
    if (sourceKind === "all") return writePlan(emptyPlan());
    if (!sourceKinds.includes(sourceKind)) throw new Error("未知的内容来源");
    const plan = await loadContentPlan();
    if (![...plan.schedules, ...plan.reviews].some(row => row.source?.kind === sourceKind)) return plan;
    const before = plan.schedules.length + plan.reviews.length;
    for (const group of ["schedules", "reviews"]) {
      plan[group] = plan[group].filter((row) => row.source?.kind !== sourceKind);
    }
    if (before === plan.schedules.length + plan.reviews.length) return plan;
    return writePlan(plan);
  });
}

/** 按输入框的分钟精度判断，错过的提醒保留到用户处理或改期。 */
export function reminderStatus(item, now = Date.now()) {
  if (item.done) return "done";
  if (item.remindAt > now) return "upcoming";
  return now - item.remindAt < 60000 ? "due" : "missed";
}

export function planReminders(schedules, now = Date.now()) {
  const due = [];
  let next = null;
  for (const item of schedules) {
    if (item.done) continue;
    if (item.remindAt <= now) due.push(item);
    else if (!next || item.remindAt < next) next = item.remindAt;
  }
  return { due, next };
}

/** 每个指标各用自己有数的样本求均值。空项不参与分母，0 参与。 */
export function compareReviews(reviews, period, by) {
  const groups = new Map();
  for (const row of reviews) {
    const label = by === "kind" ? row.kind : row.platform;
    if (!groups.has(label)) {
      const stats = Object.fromEntries(metricKeys.map((key) => [key, { count: 0, average: null }]));
      groups.set(label, { label, count: 0, stats });
    }
    const group = groups.get(label);
    group.count++;
    for (const key of metricKeys) {
      const n = row.metrics[period][key];
      if (n == null) continue;
      const stat = group.stats[key];
      stat.count++;
      stat.average = stat.count === 1 ? n : stat.average + (n - stat.average) / stat.count;
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}
