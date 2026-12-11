/**
 * 墨川 — Agent 任务（跑在 service worker 里，由 agent-link.js 收到墨川连接器的请求后调用）
 *
 * Agent 能做的只有「采集」这一件事，不给通用的点击 / 输入：
 *   status        插件版本、支持哪些平台、当前任务
 *   collect_feed  开一个单独的窗口打开平台首页，像人一样往下刷，读出帖子卡片，
 *                 跳过平台标了「广告 / 赞助」的、素材库里已经有的，凑够数量后逐条用现有采集引擎存进素材库
 *   collect_urls  按给定链接逐条采集
 *   job           查任务进度和结果
 *   stop_job      停止任务
 *
 * 同一时间只跑一个 Agent 任务。任务状态存 chrome.storage.local，service worker 被回收后重启时标成「已中断」。
 * 第一步只接小红书首页；别的平台的卡片识别加在 FEEDS 里。
 */

import { collectUrl, collectableInfo } from "./collect-core.js";
import { readCollectIndex } from "./collect-db.js";
import { PLATFORMS } from "./platforms.js";
import { AGENT_JOB_KEY as JOB_KEY, AGENT_STATUS_KEY, AGENT_UPDATE_TEXT, connectorOutdated } from "./agent-keys.js";

const MAX_COUNT = 30;
const MAX_SCAN = 200;
const MAX_URLS = 20;
const JOB_TIME_LIMIT = 20 * 60 * 1000;
const EXCERPT_CHARS = 280;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 人的节奏：每次停顿在 [min, max] 之间随机 */
const pause = (min, max) => sleep(min + Math.random() * (max - min));

/* ------------------------------------------------------------------ */
/* 各平台的信息流                                                      */
/* ------------------------------------------------------------------ */

/**
 * home：首页地址；scan：注入页面执行的函数（只读 DOM，不点任何东西），返回
 *   { cards: [{ key, url, title, author, ad, adLabel }], loginWall }
 * scan 函数会被 chrome.scripting 序列化后注入，不能引用外面的变量。
 * idOf：从帖子链接取出帖子编号（和 card.key 同一口径），用来认出素材库里已经有的帖子；认不出返回 ""。
 */
const FEEDS = {
  xhs: {
    home: "https://www.xiaohongshu.com/explore",
    scan: scanXhsFeed,
    idOf: (url) => {
      const m = String(url || "").match(/xiaohongshu\.com\/(?:explore|discovery\/item)\/([0-9a-z]+)/i);
      return m ? m[1] : "";
    }
  }
};

/** 素材库里这个平台已经有的帖子编号（只看素材库，不看回收站：用户删掉的允许再采） */
async function collectedIds(platform) {
  const feed = FEEDS[platform];
  const ids = new Set();
  const index = await readCollectIndex().catch(() => []);
  for (const it of index) {
    if (!it || (it.platform && it.platform !== platform)) continue;
    const id = feed.idOf(it.url);
    if (id) ids.add(id);
  }
  return ids;
}

export const AGENT_FEED_PLATFORMS = Object.keys(FEEDS);

function scanXhsFeed() {
  const AD_RE = /^(广告|赞助|推广|赞助内容|Sponsored|Ad|Promoted)$/i;
  const text = (el) => (el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "");
  const noteUrl = (card) => {
    const hits = [];
    for (const a of card.querySelectorAll("a[href]")) {
      let u;
      try {
        u = new URL(a.getAttribute("href"), location.href);
      } catch (e) {
        continue;
      }
      if (!/(^|\.)xiaohongshu\.com$/i.test(u.hostname)) continue;
      if (!/^\/(?:explore|discovery\/item)\/[0-9a-z]+/i.test(u.pathname)) continue;
      hits.push(u);
    }
    // 首页链接带 xsec_token，丢了可能打不开；优先带 token 的
    const hit = hits.find((u) => /[?&]xsec_token=/.test(u.search)) || hits[0];
    return hit ? hit.href.split("#")[0] : "";
  };
  const adLabelOf = (card) => {
    for (const el of card.querySelectorAll("span, div, i, em, p")) {
      if (el.children.length > 1) continue;
      const t = text(el);
      // 只认整段文字正好是标签的小元素（AD_RE 首尾锚定）；长度上限放到 12，Sponsored / Promoted 也能认出来
      if (t && t.length <= 12 && AD_RE.test(t)) return t;
    }
    const aria = card.querySelector('[aria-label="广告"], [aria-label="Sponsored"], [aria-label="Ad"]');
    return aria ? aria.getAttribute("aria-label") : "";
  };

  let cards = [...document.querySelectorAll("section.note-item, div.note-item")];
  if (!cards.length) {
    const set = new Set();
    document.querySelectorAll('a[href*="/explore/"], a[href*="/discovery/item/"]').forEach((a) => {
      const box = a.closest("section, li, article") || a.parentElement;
      if (box) set.add(box);
    });
    cards = [...set];
  }
  const out = [];
  const seen = new Set();
  for (const card of cards) {
    const url = noteUrl(card);
    if (!url) continue;
    const m = url.match(/\/(?:explore|discovery\/item)\/([0-9a-z]+)/i);
    const key = m ? m[1] : url;
    if (seen.has(key)) continue;
    seen.add(key);
    const adLabel = adLabelOf(card);
    out.push({
      key,
      url,
      title: text(card.querySelector(".footer .title, a.title, .title")).slice(0, 120),
      author: text(card.querySelector(".author .name, .author-wrapper .name, .name")).slice(0, 60),
      ad: !!adLabel,
      adLabel
    });
  }
  // 没登录时小红书会盖一层登录框，首页卡片很少或没有
  const loginWall = !!document.querySelector(".login-container, .login-modal, [class*='login-container']") && out.length < 3;
  return { cards: out, loginWall };
}

/* ------------------------------------------------------------------ */
/* 任务状态                                                            */
/* ------------------------------------------------------------------ */

let job = null; // 当前（或最近一次）任务
let run = null; // { id, controller, windowId }
let keepAlive = null;
let restored = null;

function restore() {
  if (!restored) {
    restored = chrome.storage.local
      .get(JOB_KEY)
      .then((got) => {
        const saved = got[JOB_KEY];
        if (!job && saved) {
          job = saved;
          // 没有 run 说明是 service worker 重启：上次的任务接不上了
          if (job.status === "running") {
            job.status = "interrupted";
            job.message = "浏览器回收了墨川的后台，任务中断；已采集的仍在素材库里";
            job.finishedAt = Date.now();
            persist();
          }
        }
      })
      .catch(() => {});
  }
  return restored;
}

function persist() {
  if (!job) return;
  chrome.storage.local.set({ [JOB_KEY]: job }).catch(() => {});
}

/** 改某一轮任务的状态。只有它还是「当前任务」时才写存储：停止后马上开了新任务，旧一轮的收尾不能覆盖新任务 */
function patch(p, j = job) {
  if (!j) return;
  Object.assign(j, p, { updatedAt: Date.now() });
  if (j === job) persist();
}

function newJob(kind, params) {
  return {
    id: "aj_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    kind,
    params,
    status: "running",
    stage: "starting",
    message: "准备中",
    scanned: 0,
    candidates: 0,
    target: 0,
    collected: [],
    skipped: [],
    failed: [],
    needLogin: false,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    finishedAt: null
  };
}

function startKeepAlive() {
  stopKeepAlive();
  keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000);
}

function stopKeepAlive() {
  if (keepAlive) clearInterval(keepAlive);
  keepAlive = null;
}

/** 「，跳过广告 2 条、已收藏 3 条」；都没跳过就是空串 */
function skipSummary(j) {
  const ads = j.skipped.filter((s) => s.why !== "collected").length;
  const old = j.skipped.length - ads;
  const parts = [];
  if (ads) parts.push(`广告 ${ads} 条`);
  if (old) parts.push(`素材库已有 ${old} 条`);
  return parts.length ? `，跳过${parts.join("、")}` : "";
}

/** 给 Agent 看的任务快照：采集到的正文只给摘要，提醒它这是网页数据 */
function publicJob(j) {
  if (!j) return null;
  return {
    job_id: j.id,
    kind: j.kind,
    status: j.status,
    stage: j.stage,
    message: j.message,
    params: j.params,
    progress: {
      scanned: j.scanned,
      candidates: j.candidates,
      collected: j.collected.length,
      target: j.target,
      skipped_ads: j.skipped.filter((s) => s.why !== "collected").length,
      skipped_already_collected: j.skipped.filter((s) => s.why === "collected").length
    },
    collected: j.collected,
    skipped: j.skipped,
    failed: j.failed,
    need_login: j.needLogin,
    started_at: new Date(j.startedAt).toISOString(),
    finished_at: j.finishedAt ? new Date(j.finishedAt).toISOString() : null
  };
}

/* ------------------------------------------------------------------ */
/* 窗口和页面                                                          */
/* ------------------------------------------------------------------ */

async function openAgentWindow(url) {
  // 单独开一个普通窗口、不抢焦点：用户看得见 Agent 在干什么，随时可以关掉
  const win = await chrome.windows.create({ url, focused: false, type: "normal", width: 1200, height: 900 });
  const tab = win.tabs && win.tabs[0];
  return { windowId: win.id, tabId: tab ? tab.id : null };
}

async function closeWindow(windowId) {
  if (windowId == null) return;
  await chrome.windows.remove(windowId).catch(() => {});
}

async function waitTabLoaded(tabId, timeout = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === "complete") return true;
    await sleep(500);
  }
  return false;
}

async function runInTab(tabId, func, args = []) {
  const res = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return res && res[0] ? res[0].result : null;
}

function scrollFeed(minRatio, maxRatio) {
  const ratio = minRatio + Math.random() * (maxRatio - minRatio);
  window.scrollBy({ top: Math.round(window.innerHeight * ratio), behavior: "smooth" });
  return window.scrollY;
}

/* ------------------------------------------------------------------ */
/* 采集                                                                */
/* ------------------------------------------------------------------ */

function excerptOf(record) {
  const text = String(record.text || record.markdown || "").replace(/\s+/g, " ").trim();
  return text.length > EXCERPT_CHARS ? text.slice(0, EXCERPT_CHARS) + "…" : text;
}

async function collectOne(url, ctx) {
  const res = await collectUrl(url, {
    windowId: ctx.windowId,
    signal: ctx.controller.signal,
    shouldStop: () => ctx.controller.signal.aborted
  });
  if (res && res.ok) {
    const r = res.record;
    return {
      ok: true,
      item: {
        record_id: res.recordId,
        platform: r.platform,
        title: r.title,
        author: r.author,
        url: r.url,
        images: r.imageCount,
        videos: r.videoCount,
        excerpt: excerptOf(r),
        updated_existing: !!res.updated,
        notes: r.notes || []
      }
    };
  }
  return { ok: false, error: (res && res.error) || "没读到内容", needLogin: !!(res && res.needLogin) };
}

async function collectList(list, ctx) {
  for (let i = 0; i < list.length; i++) {
    if (ctx.controller.signal.aborted) return;
    const c = list[i];
    patch({ stage: "collecting", message: `正在采集第 ${i + 1} / ${list.length} 条` }, ctx.job);
    const res = await collectOne(c.url, ctx);
    if (ctx.controller.signal.aborted) return; // 停止时正在读的那条不算失败
    if (res.ok) {
      ctx.job.collected.push(res.item);
      patch({}, ctx.job);
    } else {
      ctx.job.failed.push({ url: c.url, title: c.title || "", error: res.error });
      patch({}, ctx.job);
      if (res.needLogin) {
        patch({ needLogin: true }, ctx.job);
        throw new Error("这个平台需要登录才能读到内容：请在打开的窗口里登录后再让 Agent 重试");
      }
    }
    if (i < list.length - 1) await pause(2000, 5000);
  }
}

async function runFeed(params, ctx) {
  const feed = FEEDS[params.platform];
  const { windowId, tabId } = await openAgentWindow(feed.home);
  ctx.windowId = windowId;
  let keepWindow = false;
  try {
    if (tabId == null || !(await waitTabLoaded(tabId))) throw new Error("平台首页一直没打开，可能网络太慢");
    await pause(2500, 4000);

    const picked = [];
    const seen = new Set();
    const have = params.skip_collected ? await collectedIds(params.platform) : new Set();
    let idle = 0;
    patch({ stage: "scanning", message: "正在浏览首页" }, ctx.job);
    while (picked.length < params.count && ctx.job.scanned < params.max_scan) {
      if (ctx.controller.signal.aborted) return;
      const res = await runInTab(tabId, feed.scan);
      const cards = (res && res.cards) || [];
      if (res && res.loginWall && !picked.length && !seen.size) {
        keepWindow = true;
        patch({ needLogin: true }, ctx.job);
        throw new Error("平台要求先登录：请在打开的窗口里登录，然后让 Agent 重试");
      }
      let fresh = 0;
      for (const card of cards) {
        if (seen.has(card.key)) continue;
        seen.add(card.key);
        fresh += 1;
        ctx.job.scanned += 1;
        if (card.ad && params.skip_ads) {
          ctx.job.skipped.push({ url: card.url, title: card.title, author: card.author, why: "ad", reason: `平台标了「${card.adLabel}」` });
          continue;
        }
        if (have.has(card.key)) {
          ctx.job.skipped.push({ url: card.url, title: card.title, author: card.author, why: "collected", reason: "素材库里已经有了" });
          continue;
        }
        if (picked.length < params.count) picked.push(card);
        if (ctx.job.scanned >= params.max_scan) break;
      }
      ctx.job.candidates = picked.length;
      patch({ message: `已看 ${ctx.job.scanned} 条，选中 ${picked.length} / ${params.count} 条` }, ctx.job);
      if (picked.length >= params.count || ctx.job.scanned >= params.max_scan) break;
      idle = fresh ? 0 : idle + 1;
      if (idle >= 5) break; // 连刷几次都没有新帖子：到底了或者被拦住了
      await runInTab(tabId, scrollFeed, [0.6, 1.1]);
      await pause(1500, 3500);
    }
    if (!picked.length) {
      if (ctx.job.skipped.length) {
        throw new Error(`看了 ${ctx.job.scanned} 条${skipSummary(ctx.job)}，没有剩下可以采的：可以过一会儿再刷，或者调大 max_scan`);
      }
      throw new Error("没在首页找到可以采集的帖子（可能没登录，或者页面结构变了）");
    }

    await collectList(picked, ctx);
    if (ctx.controller.signal.aborted) return;
    const short = ctx.job.collected.length < params.count;
    const skips = skipSummary(ctx.job);
    patch({
      status: "done",
      stage: "done",
      message: short
        ? `只采到 ${ctx.job.collected.length} 条（目标 ${params.count}）：看了 ${ctx.job.scanned} 条${skips}，失败 ${ctx.job.failed.length} 条`
        : `已采集 ${ctx.job.collected.length} 条${skips}`,
      finishedAt: Date.now()
    }, ctx.job);
  } finally {
    if (!keepWindow) await closeWindow(windowId);
    else chrome.windows.update(windowId, { focused: true }).catch(() => {});
  }
}

async function runUrls(params, ctx) {
  const { windowId } = await openAgentWindow("about:blank");
  ctx.windowId = windowId;
  try {
    await collectList(params.urls.map((url) => ({ url })), ctx);
    if (ctx.controller.signal.aborted) return;
    patch({
      status: "done",
      stage: "done",
      message: `已采集 ${ctx.job.collected.length} 条，失败 ${ctx.job.failed.length} 条`,
      finishedAt: Date.now()
    }, ctx.job);
  } finally {
    if (!ctx.job.needLogin) await closeWindow(windowId);
  }
}

function start(kind, params, runner) {
  job = newJob(kind, params);
  job.target = kind === "feed" ? params.count : params.urls.length;
  // ctx 是这一轮任务自己的东西：采集循环只认它，不读全局的 run / job
  const ctx = { id: job.id, controller: new AbortController(), windowId: null, job };
  run = ctx;
  persist();
  startKeepAlive();
  const timer = setTimeout(() => stopJob(ctx.id, "超过 20 分钟没跑完，墨川自动停止了"), JOB_TIME_LIMIT);
  runner(params, ctx)
    .catch((e) => {
      if (ctx.job.status === "running") {
        patch({ status: "error", stage: "error", message: String((e && e.message) || e), finishedAt: Date.now() }, ctx.job);
      }
    })
    .finally(() => {
      clearTimeout(timer);
      if (run === ctx) {
        run = null;
        stopKeepAlive();
      }
    });
  return publicJob(job);
}

/* ------------------------------------------------------------------ */
/* 参数检查                                                            */
/* ------------------------------------------------------------------ */

/** 没填用默认值；填了就必须是 [min, max] 里的整数，否则报错（不悄悄改成别的数，Agent 好据此调整） */
function intParam(v, name, min, max, dflt) {
  if (v === undefined || v === null || v === "") return dflt;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`${name} 要填整数`);
  if (n < min || n > max) throw new Error(`${name} 要在 ${min} 到 ${max} 之间（现在是 ${n}）`);
  return n;
}

function busy() {
  return run && job && job.status === "running";
}

/* ------------------------------------------------------------------ */
/* 对外：agent-link.js 按方法名调用                                    */
/* ------------------------------------------------------------------ */

export async function agentStatus() {
  await restore();
  const link = (await chrome.storage.local.get(AGENT_STATUS_KEY).catch(() => ({})))[AGENT_STATUS_KEY] || {};
  const outdated = connectorOutdated(link.connectorVersion);
  return {
    extension: "墨川",
    extension_version: chrome.runtime.getManifest().version,
    connector_version: link.connectorVersion || "",
    // 连接器旧了：Agent 应该先把这段话转告用户（或直接照着更新），再继续
    ...(outdated
      ? { connector_update: `墨川连接器版本太旧（${link.connectorVersion || "未知"}），部分功能用不了。${AGENT_UPDATE_TEXT}` }
      : {}),
    feed_platforms: AGENT_FEED_PLATFORMS.map((id) => ({ id, label: PLATFORMS[id] ? PLATFORMS[id].label : id })),
    url_platforms: Object.values(PLATFORMS).map((p) => ({ id: p.id, label: p.label })),
    limits: { max_count: MAX_COUNT, max_scan: MAX_SCAN, max_urls: MAX_URLS },
    busy: !!busy(),
    job: publicJob(job)
  };
}

export async function agentCollectFeed(p = {}) {
  await restore();
  if (busy()) throw new Error(`已有任务在跑（${job.id}），等它结束或先停止`);
  const platform = String(p.platform || "").trim();
  if (!FEEDS[platform]) {
    throw new Error(`暂不支持刷「${platform || "（没填）"}」的首页，现在支持：${AGENT_FEED_PLATFORMS.join(", ")}`);
  }
  const count = intParam(p.count, "count（采几条）", 1, MAX_COUNT, 10);
  const params = {
    platform,
    count,
    skip_ads: p.skip_ads !== false,
    // 默认跳过素材库里已经有的，「采 10 条」就是 10 条新的
    skip_collected: p.skip_collected !== false,
    // 最多看多少条：不能比要采的条数还少
    max_scan: intParam(p.max_scan, "max_scan（最多看几条）", count, MAX_SCAN, Math.min(MAX_SCAN, count * 5))
  };
  return start("feed", params, runFeed);
}

export async function agentCollectUrls(p = {}) {
  await restore();
  if (busy()) throw new Error(`已有任务在跑（${job.id}），等它结束或先停止`);
  const raw = Array.isArray(p.urls) ? p.urls : [];
  const urls = [...new Set(raw.map((u) => String(u || "").trim()).filter(Boolean))];
  if (!urls.length) throw new Error("没有给链接");
  if (urls.length > MAX_URLS) throw new Error(`一次最多 ${MAX_URLS} 条链接`);
  const bad = urls.filter((u) => !/^https:\/\//i.test(u) || !collectableInfo(u).collectable);
  if (bad.length) throw new Error(`这些链接不是支持平台的单条帖子：${bad.slice(0, 5).join("  ")}`);
  return start("urls", { urls }, runUrls);
}

export async function agentJob(p = {}) {
  await restore();
  if (!job || (p.job_id && p.job_id !== job.id)) throw new Error("找不到这个任务（只保留最近一次）");
  return publicJob(job);
}

export function stopJob(id, reason = "已按要求停止") {
  if (!job || job.id !== id || job.status !== "running") return false;
  patch({ status: "stopped", stage: "stopped", message: reason, finishedAt: Date.now() });
  if (run && run.id === id) {
    try {
      run.controller.abort();
    } catch (e) {
      /* ignore */
    }
    closeWindow(run.windowId);
  }
  return true;
}

export async function agentStopJob(p = {}) {
  await restore();
  const id = String(p.job_id || (job && job.id) || "");
  const stopped = stopJob(id);
  return { stopped, job: publicJob(job) };
}

/** 设置页显示用：当前任务的一行说明 */
export async function agentJobBrief() {
  await restore();
  return job ? { id: job.id, status: job.status, message: job.message, kind: job.kind, params: job.params } : null;
}
