/** 批量采集页和后台定时任务共用的设置与每日进度（开发者版）。 */
import { FEEDS } from "./feed-scan.js";

export const CONFIG_KEY = "inkstream:batch-config";
export const DAY_KEY = "inkstream:batch-day";
export const TRIGGER_KEY = "inkstream:batch-trigger";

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
    daily: 10,
    keywords: [],
    skipAds: true,
    skipCollected: true,
    minLikes: 0,
    media: "any", // any | image | video
    blockWords: [],
    after: "save", // save | push
    pushArticle: [],
    pushPhoto: []
  };
}

const list = (v) =>
  (Array.isArray(v) ? v : String(v || "").split(/[\n,，、]/))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, 50);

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
    instagramAssist: raw?.instagramAssist !== false,
    schedule: normalizeSchedule(raw?.schedule),
    platforms: {}
  };
  for (const id of BATCH_PLATFORMS) {
    const d = defaultPlatformConfig(id);
    const c = (raw && raw.platforms && raw.platforms[id]) || {};
    const daily = Number(c.daily);
    const minLikes = Number(c.minLikes);
    out.platforms[id] = {
      // 旧设置用 0 条表示暂停。新增平台须手动开启，不改变已有计划。
      enabled: (typeof c.enabled === "boolean" ? c.enabled : d.enabled) && daily !== 0,
      daily: Number.isInteger(daily) && daily >= 0 ? daily : d.daily,
      keywords: list(c.keywords),
      skipAds: c.skipAds !== false,
      skipCollected: c.skipCollected !== false,
      minLikes: Number.isInteger(minLikes) && minLikes >= 0 ? minLikes : 0,
      media: ["any", "image", "video"].includes(c.media) ? c.media : "any",
      blockWords: list(c.blockWords),
      after: c.after === "push" ? "push" : "save",
      pushArticle: list(c.pushArticle).filter((x) => ARTICLE_TARGETS.includes(x)),
      pushPhoto: list(c.pushPhoto).filter((x) => PHOTO_TARGETS.includes(x))
    };
  }
  return out;
}

export async function loadConfig() {
  const got = await chrome.storage.local.get(CONFIG_KEY).catch(() => ({}));
  return normalizeConfig(got[CONFIG_KEY]);
}

export async function saveConfig(cfg) {
  const clean = normalizeConfig(cfg);
  await chrome.storage.local.set({ [CONFIG_KEY]: clean });
  return clean;
}

/* ---------------- 每天的计数 ---------------- */

export function today(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function emptyDay() {
  return { date: today(), counts: {}, skipped: 0, failed: 0, pushed: 0, pushFailed: 0 };
}

export async function loadDay() {
  const got = await chrome.storage.local.get(DAY_KEY).catch(() => ({}));
  const d = got[DAY_KEY];
  return d && d.date === today() ? { ...emptyDay(), ...d, counts: { ...(d.counts || {}) } } : emptyDay();
}

export function hasRemaining(config, day) {
  return BATCH_PLATFORMS.some((id) => {
    const rule = config.platforms[id];
    return rule.enabled && (day.counts[id] || 0) < rule.daily;
  });
}
