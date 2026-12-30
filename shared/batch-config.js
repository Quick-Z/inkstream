/** 批量采集页和后台定时任务共用的设置、单次进度、当天统计和结果记录（开发者版）。 */
import { FEEDS } from "./feed-scan.js";
import { isAutoPublishPlatform } from "./auto-publish.js";
import { batchHost } from "./batch-host.js";

export const CONFIG_KEY = "inkstream:batch-config";
export const DAY_KEY = "inkstream:batch-day";
export const TRIGGER_KEY = "inkstream:batch-trigger";
export const LOG_KEY = "inkstream:batch-log";
export const LIVE_KEY = "inkstream:batch-live";
export const BATCH_LOCK = "inkstream-batch";
const LOG_MAX = 300;

/** 顺序就是面板上的顺序 */
export const BATCH_PLATFORMS = Object.keys(FEEDS);
const DEFAULT_ENABLED = ["xhs", "x", "instagram"];

/** 推长文 / 推图文能选的平台（和 editor / photo 编辑器里的平台列表一致） */
export const ARTICLE_TARGET_LIST = [
  { id: "wechat", name: "微信公众号" },
  { id: "juejin", name: "稀土掘金" },
  { id: "segmentfault", name: "思否" },
  { id: "csdn", name: "CSDN" },
  { id: "cnblogs", name: "博客园" },
  { id: "cto51", name: "51CTO" },
  { id: "zhihu", name: "知乎" },
  { id: "toutiao", name: "头条号" },
  { id: "smzdm", name: "什么值得买" },
  { id: "xhs_article", name: "小红书写长文" },
  { id: "reddit", name: "Reddit" },
  { id: "watcha", name: "观猹" }
];
export const PHOTO_TARGET_LIST = [
  { id: "xhs", name: "小红书" },
  { id: "wechat_photo", name: "公众号贴图" },
  { id: "juejin_pin", name: "掘金沸点" },
  { id: "instagram", name: "Instagram" },
  { id: "x", name: "X" },
  { id: "facebook", name: "Facebook" },
  { id: "reddit", name: "Reddit" },
  { id: "watcha", name: "观猹" }
];
const ARTICLE_TARGETS = ARTICLE_TARGET_LIST.map((t) => t.id);
const PHOTO_TARGETS = PHOTO_TARGET_LIST.map((t) => t.id);
export const TARGET_NAMES = Object.fromEntries([...ARTICLE_TARGET_LIST, ...PHOTO_TARGET_LIST].map((t) => [t.id, t.name]));

export function defaultPlatformConfig(id = "xhs") {
  return {
    enabled: DEFAULT_ENABLED.includes(id),
    perRun: 10,
    keywords: [],
    aiKeywords: [],
    aiExclude: [],
    skipAds: true,
    skipCollected: true,
    minLikes: 0,
    media: "any", // any | image | video
    blockWords: [],
    after: "save", // save | push
    syncWhen: "end", // end：整轮采完后；each：每采一条
    pushArticle: [],
    pushPhoto: [],
    publishArticle: [],
    publishPhoto: []
  };
}

const list = (v) =>
  (Array.isArray(v) ? v : String(v || "").split(/[\n,，、]/))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, 50);

export function normalizeAIKeywords(value) {
  const input = Array.isArray(value) ? value.filter(term => typeof term === "string") : typeof value === "string" ? value : [];
  return [...new Set(list(input).map(term => term.slice(0, 100)))];
}

export function normalizeSchedule(schedule) {
  const time = schedule?.time;
  // 旧版没有定时设置。损坏的时间也不能让用户意外开始采集。
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return { enabled: false, time: "10:00" };
  }
  return { enabled: schedule.enabled === true, time };
}

/** 把存储里读出来的东西整理成完整、合法的设置（字段缺了补默认值，数字不合法改回默认） */
export function normalizeConfig(raw) {
  const out = {
    quiet: raw?.quiet !== false,
    schedule: normalizeSchedule(raw?.schedule),
    platforms: {}
  };
  for (const id of BATCH_PLATFORMS) {
    const d = defaultPlatformConfig(id);
    const c = (raw && raw.platforms && raw.platforms[id]) || {};
    // 旧版 daily 的数字直接沿用为单次目标。0 仍表示暂停该平台。
    const perRun = Number(c.perRun ?? c.daily);
    const minLikes = Number(c.minLikes);
    const pushArticle = [...new Set(list(c.pushArticle).filter((target) => ARTICLE_TARGETS.includes(target)))];
    const pushPhoto = [...new Set(list(c.pushPhoto).filter((target) => PHOTO_TARGETS.includes(target)))];
    // 直接发布必须是对应类型已勾选的同步目标。取消同步后不保留公开发布授权。
    const publish = (targets, selected) => c.after === "push" && Array.isArray(selected)
      ? targets.filter((target) => isAutoPublishPlatform(target) && selected.includes(target)) : [];
    out.platforms[id] = {
      enabled: (typeof c.enabled === "boolean" ? c.enabled : d.enabled) && perRun !== 0,
      perRun: Number.isInteger(perRun) && perRun >= 0 ? perRun : d.perRun,
      keywords: list(c.keywords),
      aiKeywords: normalizeAIKeywords(c.aiKeywords),
      // 不把旧版仅本地匹配的 blockWords 自动升级为向 AI 服务发送图片的规则。
      aiExclude: normalizeAIKeywords(c.aiExclude),
      skipAds: c.skipAds !== false,
      skipCollected: c.skipCollected !== false,
      minLikes: Number.isInteger(minLikes) && minLikes >= 0 ? minLikes : 0,
      media: ["any", "image", "video"].includes(c.media) ? c.media : "any",
      blockWords: list(c.blockWords),
      after: c.after === "push" ? "push" : "save",
      // 旧版推草稿设置继续逐条执行。新增的同步默认整轮采完后再做。
      syncWhen: c.syncWhen === "each" || (c.after === "push" && c.syncWhen == null) ? "each" : "end",
      pushArticle,
      pushPhoto,
      publishArticle: publish(pushArticle, c.publishArticle),
      publishPhoto: publish(pushPhoto, c.publishPhoto)
    };
  }
  return out;
}

export async function loadConfig() {
  const got = await batchHost().storage.local.get(CONFIG_KEY).catch(() => ({}));
  return normalizeConfig(got[CONFIG_KEY]);
}

export async function saveConfig(cfg) {
  const clean = normalizeConfig(cfg);
  await batchHost().storage.local.set({ [CONFIG_KEY]: clean });
  return clean;
}

/* ---------------- 单次进度与当天统计 ---------------- */

export function today(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function emptyCounts() {
  return { counts: {}, skipped: 0, failed: 0, pushed: 0, published: 0, waiting: 0, pushFailed: 0 };
}

async function savedDay() {
  const got = await batchHost().storage.local.get(DAY_KEY).catch(() => ({}));
  return got[DAY_KEY];
}

// 结果列表跨天保留。轮次取自运行器快照，与今日计数和当前平台配置无关。
export async function loadLastBatchId() {
  const id = (await savedDay())?.lastRun?.batchId;
  return typeof id === "string" && id.trim() ? id : "";
}

export async function loadDay() {
  const d = await savedDay();
  const date = today();
  return d && d.date === date ? { ...emptyCounts(), ...d, counts: { ...(d.counts || {}) } } : { date, ...emptyCounts() };
}

export function hasEnabledPlatforms(config) {
  return BATCH_PLATFORMS.some(id => config.platforms[id].enabled);
}

export function runTargets(platforms) {
  return Object.fromEntries(BATCH_PLATFORMS.map(id => [id, platforms[id].enabled ? platforms[id].perRun : 0]));
}

// 最近一轮的快照仅用于进度展示。开启平台或目标变了就显示新目标，避免把旧结果算进新配置。
export function lastRunProgress(platforms, day) {
  const targets = runTargets(platforms);
  const last = day.lastRun;
  return last?.counts && BATCH_PLATFORMS.every(id => last.targets?.[id] === targets[id]) ? last : emptyCounts();
}

// 定时任务即使没能启动后台运行器，也能把跳过原因留在同一份采集结果里。
export async function loadLog() {
  const got = await batchHost().storage.local.get(LOG_KEY).catch(() => ({}));
  return Array.isArray(got[LOG_KEY]) ? got[LOG_KEY] : [];
}

export async function addLog(entry) {
  const log = await loadLog();
  log.unshift({ at: Date.now(), ...entry });
  await batchHost().storage.local.set({ [LOG_KEY]: log.slice(0, LOG_MAX) });
}

export async function clearLog() {
  await batchHost().storage.local.remove(LOG_KEY);
}
