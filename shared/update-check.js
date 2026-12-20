/**
 * 墨川 — 检查更新
 *
 * 「加载已解压的扩展程序」装进来的扩展，Chrome 不会替它升级（只有商店版才会静默更新），
 * 所以版本号只能自己盯着：读 GitHub Releases 的公开接口，跟 manifest 的 version 比一下。
 *
 * 边界写死在这里：
 * - 只发一个 GET，地址是 api.github.com 的 releases 列表，读的是公开的版本号；
 * - 接口限流（匿名额度按出口 IP 算，共享 IP 很容易被别人用光）时，退一步读
 *   raw.githubusercontent.com 上 main 分支的 manifest.json 版本号，只拿到版本号；
 * - 不带账号、不带 Cookie（fetch 默认 omit 跨站凭据）、不带任何本地数据；
 * - 结果缓存在 chrome.storage.local，6 小时内不重复请求（手动点「检查更新」除外）。
 *
 * 网络失败、限流、被墙都只当作「没查到」，不弹错误、不影响任何功能。
 */

import { summarizeJob, isJobFresh } from "./job.js";
import { IS_STORE } from "./edition.js";
import { formatWhen } from "./text.js";
import { loadContentPlan, planReminders } from "./content-plan.js";

export const REPO = "Quick-Z/inkstream";
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
/* @dev-only */
const API_URL = `https://api.github.com/repos/${REPO}/releases?per_page=20`;
/** 备用来源：仓库 main 分支里的 manifest.json 版本号（raw 是 CDN，没有 API 那套匿名额度） */
const RAW_MANIFEST_URL = `https://raw.githubusercontent.com/${REPO}/main/manifest.json`;
/* @end-dev-only */
const CACHE_KEY = "inkstream:update-check:v1";
const JOB_KEY = "inkstream:job";

/** 自动检查的间隔（6 小时）；手动点是强制的，不看这个 */
export const CHECK_TTL = 6 * 60 * 60 * 1000;
/** 失败后隔多久才再自动试，别拿网络问题反复撞 */
const FAIL_TTL = 20 * 60 * 1000;
const TIMEOUT_MS = 8000;

/* ------------------------------------------------------------------ */
/* 版本号比较                                                          */
/* ------------------------------------------------------------------ */

/** "v0.9.1" → { nums: [0,9,1], pre: "" }；解析不了返回 null */
function parseVersion(value) {
  const s = String(value || "").trim().replace(/^[vV]/, "");
  const m = /^(\d+(?:\.\d+){0,3})(?:[-+]([0-9A-Za-z.-]+))?$/.exec(s);
  if (!m) return null;
  return { nums: m[1].split(".").map(Number), pre: m[2] || "" };
}

/**
 * 比较两个版本号：a > b 返回 1，a < b 返回 -1，一样返回 0。
 * 缺的段按 0 算（0.9 == 0.9.0）；带 -beta 这类后缀的排在正式版前面。
 */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa.nums[i] || 0;
    const y = pb.nums[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

/** 当前扩展版本号（manifest.json 的 version），拿不到时返回 "" */
export function localVersion() {
  try {
    return (chrome.runtime?.getManifest?.().version || "").trim();
  } catch (e) {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* 缓存                                                                */
/* ------------------------------------------------------------------ */

async function readCache() {
  try {
    const got = await chrome.storage.local.get(CACHE_KEY);
    return got[CACHE_KEY] || null;
  } catch (e) {
    return null;
  }
}

async function writeCache(payload) {
  try {
    await chrome.storage.local.set({ [CACHE_KEY]: payload });
  } catch (e) {
    /* 存不进去就每次都问一遍，不影响功能 */
  }
}

/** 只读缓存，不发请求。界面先拿它渲染，再决定要不要刷新 */
export async function cachedUpdate() {
  // 商店版由 Chrome 自动更新，不查 GitHub、不亮小红点
  if (IS_STORE) return storeResult();
  return shape(await readCache());
}

/** 商店版：永远「没有要手动装的新版本」，也不联网 */
function storeResult() {
  return { ok: true, checkedAt: 0, local: localVersion(), latest: null, hasUpdate: false, error: "", store: true };
}

/* ------------------------------------------------------------------ */
/* 请求                                                                */
/* ------------------------------------------------------------------ */

/* @dev-only */
function normalizeRelease(rel) {
  const tag = String(rel.tag_name || "").trim();
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const zip = assets.find((a) => /\.zip$/i.test(a.name || "")) || null;
  return {
    version: tag.replace(/^[vV]/, ""),
    tag,
    name: String(rel.name || tag),
    url: String(rel.html_url || RELEASES_URL),
    publishedAt: String(rel.published_at || rel.created_at || ""),
    prerelease: !!rel.prerelease,
    notes: String(rel.body || "").trim(),
    asset: zip
      ? { name: String(zip.name || ""), url: String(zip.browser_download_url || ""), size: Number(zip.size) || 0 }
      : null
  };
}

/** 列表里挑最新的一个：先看正式版，没有正式版才退回预发布 */
function pickLatest(list) {
  const parsed = (Array.isArray(list) ? list : [])
    .filter((r) => r && !r.draft && r.tag_name)
    .map(normalizeRelease)
    .filter((r) => parseVersion(r.version));
  if (!parsed.length) return null;
  const byNewest = (a, b) => compareVersions(b.version, a.version);
  const stable = parsed.filter((r) => !r.prerelease);
  return (stable.length ? stable : parsed).sort(byNewest)[0];
}

async function fetchLatest() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(API_URL, {
      method: "GET",
      headers: { Accept: "application/vnd.github+json" },
      credentials: "omit",
      cache: "no-store",
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const err = new Error(res.status === 403 || res.status === 429 ? "接口限流" : `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const list = await res.json();
  return { latest: pickLatest(list) };
}

/**
 * 兜底来源：直接读 main 分支的 manifest.json，只拿版本号。
 *
 * api.github.com 的匿名额度是「每个 IP 每小时 60 次」，而国内家宽/移动网络多是整栋楼、
 * 整个基站共用出口 IP，这 60 次很容易被同一个 IP 上的别人用完（403「接口限流」，
 * 表现就是设置页一直「检查失败」）。raw.githubusercontent.com 是 CDN，没有这套额度。
 * 代价是拿不到发布说明和 zip 直链：有新版本时去 Releases 页面自己挑。
 */
async function fetchLatestFromRaw() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(RAW_MANIFEST_URL, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const version = String((data && data.version) || "").trim();
  if (!parseVersion(version)) throw new Error("版本号读不出来");
  return {
    version,
    tag: `v${version}`,
    name: `v${version}`,
    url: RELEASES_URL,
    publishedAt: "",
    prerelease: false,
    notes: "",
    asset: null
  };
}

function errorText(e) {
  if (!e) return "未知错误";
  if (e.name === "AbortError") return "请求超时";
  if (e.status) return e.message;
  if (/Failed to fetch|NetworkError|Load failed/i.test(String(e.message))) return "网络不通";
  return String(e.message || e);
}

/* @end-dev-only */

/** 这次失败是不是「GitHub 匿名额度用完了」（同一个出口 IP 每小时 60 次，共享网络常见） */
export function isRateLimited(result) {
  return !!(result && !result.ok && /限流/.test(String(result.error || "")));
}

/* ------------------------------------------------------------------ */
/* 对外：检查 / 角标                                                   */
/* ------------------------------------------------------------------ */

function shape(payload) {
  const local = localVersion();
  if (!payload) return { ok: false, checkedAt: 0, local, latest: null, hasUpdate: false, error: "" };
  const latest = payload.latest || null;
  // 这次没连上、但上一次查到过新版：留着「有新版本」这个结论，别因为一次网络抖动就消失
  const hasUpdate = !!(latest && local && compareVersions(latest.version, local) > 0);
  return {
    ok: !!payload.ok,
    checkedAt: payload.checkedAt || 0,
    local,
    latest,
    hasUpdate,
    error: payload.error || "",
    // "releases" = 正常读的 Releases 列表；"manifest" = 接口限流时退到 main 的 manifest.json，只拿到版本号
    source: payload.source || "releases",
    fromCache: false
  };
}

/**
 * 检查有没有新版本。
 * @param {{ force?: boolean }} [opts] force=true 时忽略缓存和间隔（手动点「检查更新」用）
 * @returns {Promise<{ok: boolean, checkedAt: number, local: string, latest: object|null,
 *   hasUpdate: boolean, error: string, fromCache?: boolean}>}
 */
export async function checkForUpdate(opts = {}) {
  if (IS_STORE) return storeResult();
  /* @dev-only */
  const force = !!opts.force;
  const cached = await readCache();
  const local = localVersion();
  const age = cached ? Date.now() - (cached.checkedAt || 0) : Infinity;
  const ttl = cached && cached.ok ? CHECK_TTL : FAIL_TTL;
  // 扩展刚换过版本时旧缓存说的「有没有新版」已经不作数了（比如刚从 0.9.1 更新到 0.9.2，
  // 缓存里还写着「有新版 0.9.2」），按缓存里的 local 跟现在比一下，对不上就重查
  const sameBuild = !!cached && cached.local === local;

  if (!force && cached && sameBuild && age >= 0 && age < ttl) {
    const result = { ...shape(cached), fromCache: true };
    paintBadge(result);
    return result;
  }

  let payload;
  try {
    let latest = null;
    let source = "releases";
    try {
      ({ latest } = await fetchLatest());
    } catch (apiErr) {
      // 接口限流 / 打不开时退一步，只问版本号；两条路都不通才算失败
      try {
        latest = await fetchLatestFromRaw();
        source = "manifest";
      } catch (rawErr) {
        throw apiErr;
      }
    }
    payload = { ok: true, checkedAt: Date.now(), local: localVersion(), latest, source };
  } catch (e) {
    payload = {
      ok: false,
      checkedAt: Date.now(),
      local: localVersion(),
      latest: cached?.latest || null,
      error: errorText(e)
    };
  }
  await writeCache(payload);
  const result = shape(payload);
  paintBadge(result);
  return result;
  /* @end-dev-only */
}

/**
 * 在元素（一般是设置齿轮）右上角挂一个小红点，只读缓存、不发请求。
 * 返回缓存结果，调用方可以据此决定点进去落在设置页哪一面。
 */
export async function mountUpdateDot(el) {
  if (!el) return null;
  const cached = await cachedUpdate().catch(() => null);
  if (!cached || !cached.hasUpdate) return cached;
  const tip = `有新版本 v${cached.latest.version}`;
  el.classList.add("has-update-dot");
  el.title = el.title ? `${el.title} · ${tip}` : tip;
  const label = el.getAttribute("aria-label");
  if (label) el.setAttribute("aria-label", `${label}（${tip}）`);
  return cached;
}

/* ---------------- 工具栏图标右上角的红点 ---------------- */

let dotImages = null; // { 16: ImageData, 32: ImageData }
let dotShown = null;

async function drawDotIcon(size) {
  const icons = (chrome.runtime.getManifest().action || {}).default_icon || {};
  const src = icons[size] || icons["48"] || icons["128"] || Object.values(icons)[0];
  const blob = await (await fetch(chrome.runtime.getURL(src))).blob();
  const bmp = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bmp, 0, 0, size, size);
  const r = size * 0.19;
  const cx = size - r - size * 0.03;
  const cy = r + size * 0.03;
  // 先在图标上挖出一圈透明的缝，红点和图标之间不会糊在一起，也没有白底
  ctx.globalCompositeOperation = "destination-out";
  ctx.beginPath();
  ctx.arc(cx, cy, r + size * 0.07, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#e5483a";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  return ctx.getImageData(0, 0, size, size);
}

/** on：换成带红点的图标；否则换回 manifest 里的原图标 */
async function setDotIcon(on) {
  if (!chrome.action?.setIcon || dotShown === on) return;
  try {
    if (on) {
      if (!dotImages) dotImages = { 16: await drawDotIcon(16), 32: await drawDotIcon(32) };
      await chrome.action.setIcon({ imageData: dotImages });
    } else {
      const icons = (chrome.runtime.getManifest().action || {}).default_icon || {};
      // 从扩展页面调用时相对路径会按页面所在目录解析（app/assets/…），这里一律补成从根目录起
      const path = Object.fromEntries(Object.entries(icons).map(([k, v]) => [k, "/" + String(v).replace(/^\/+/, "")]));
      await chrome.action.setIcon({ path });
    }
    dotShown = on;
  } catch (e) {
    /* 画不出来就算了，不影响功能 */
  }
}

/**
 * 工具栏角标的唯一画笔（UI-71 / P1-2）：推送结果（用户看过之前）优先于更新红点。
 * 每次都同时设置文字、背景色、文字色——只改文字会留着上一次的红字/透明底。
 * @param {object|null} [result] 一次检查结果；不传就只读缓存
 */
export async function paintActionBadge(result) {
  try {
    if (!chrome.action?.setBadgeText) return;
    const update = result === undefined ? await cachedUpdate().catch(() => null) : result;
    let job = null;
    try {
      const got = await chrome.storage.local.get(JOB_KEY);
      job = (got && got[JOB_KEY]) || null;
    } catch (e) {
      job = null;
    }
    const finished = job && job.status !== "running" && isJobFresh(job) && !job.badgeSeen;
    const sum = finished ? summarizeJob(job) : null;
    if (sum && sum.badge) {
      await setDotIcon(false);
      await chrome.action.setBadgeText({ text: sum.badge.text });
      await chrome.action.setBadgeBackgroundColor({ color: sum.badge.color });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: sum.badge.textColor });
      }
      return;
    }
    // 推送回执已读或过期后，恢复尚未处理的本机提醒。更新红点和数字可以同时显示。
    const plan = await loadContentPlan().catch(() => null);
    const count = plan && planReminders(plan.schedules).due.length;
    if (count) {
      await chrome.action.setBadgeBackgroundColor({ color: "#cb912f" });
      await chrome.action.setBadgeTextColor?.({ color: "#1f1e1b" });
      await chrome.action.setBadgeText({ text: count > 99 ? "99+" : String(count) });
      await setDotIcon(!!update?.hasUpdate);
      return;
    }
    if (update && update.hasUpdate) {
      // 不用 Chrome 的角标（只能在右下角、还带一块底色）：直接在图标右上角画一个红点
      await chrome.action.setBadgeText({ text: "" });
      await setDotIcon(true);
      return;
    }
    await chrome.action.setBadgeText({ text: "" });
    await setDotIcon(false);
  } catch (e) {
    /* 角标画不上不影响功能 */
  }
}

/**
 * 有新版本时在工具栏图标右上角画一个红点，回到最新就换回原图标。
 * 现在只是 paintActionBadge 的旧名字：推送结果还没被看过时，推送角标优先。
 */
export async function paintBadge(result) {
  return paintActionBadge(result);
}

/** 「上次检查」用的短时间：今天 07:12 / 11 月 29 日（UI-51 / P1-16） */
export function formatCheckedAt(ts) {
  return formatWhen(ts);
}
