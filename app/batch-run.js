/**
 * 墨川 — 批量采集：设置、每天计数、结果记录和一次运行（开发者版）
 *
 * 跑在批量采集页里，页面要一直开着；一步一步让后台（shared/batch-worker.js）开页面、读列表、采集。
 * 每个平台：
 *   独立开关，关闭时保留每天条数（默认 10，填 0 也会关闭）→ 当天采够就停，第二天零点重新计数
 *   从哪采：没填关键词就刷首页推荐，填了就轮流按关键词搜
 *   怎么筛：跳过广告、跳过已采过的、最少点赞数、只要图文 / 视频、标题含屏蔽词就跳过
 *   采完之后：只存素材库，或者再转成文稿推到指定平台的草稿箱（失败了也接着采下一条）
 * 只读页面、只用现有采集引擎：不点赞、不评论、不关注、不私信。
 */
import { FEEDS, contentSkipReason } from "../shared/feed-scan.js";
import { openQuietTab } from "../shared/quiet-tabs.js";
import { readCollectIndex, loadCollection } from "../shared/collect-db.js";
import { createArticleFromRecord, createPhotoFromRecord } from "./collect-convert.js";
import { AUTOPUSH_KEY, AUTOPUSH_RESULT_KEY } from "./batch-autopush.js";

export const CONFIG_KEY = "inkstream:batch-config";
export const DAY_KEY = "inkstream:batch-day";
export const LOG_KEY = "inkstream:batch-log";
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
const TARGET_NAMES = Object.fromEntries([...ARTICLE_TARGET_LIST, ...PHOTO_TARGET_LIST].map((t) => [t.id, t.name]));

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

/** 把存储里读出来的东西整理成完整、合法的设置（字段缺了补默认值，数字不合法改回默认） */
export function normalizeConfig(raw) {
  const out = { quiet: raw?.quiet !== false, platforms: {} };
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

async function bumpDay(mut) {
  const d = await loadDay();
  mut(d);
  await chrome.storage.local.set({ [DAY_KEY]: d });
  return d;
}

/* ---------------- 结果记录 ---------------- */

export async function loadLog() {
  const got = await chrome.storage.local.get(LOG_KEY).catch(() => ({}));
  return Array.isArray(got[LOG_KEY]) ? got[LOG_KEY] : [];
}

async function addLog(entry) {
  const log = await loadLog();
  log.unshift({ at: Date.now(), ...entry });
  await chrome.storage.local.set({ [LOG_KEY]: log.slice(0, LOG_MAX) });
}

export async function clearLog() {
  await chrome.storage.local.remove(LOG_KEY);
}

/* ---------------- 规则 ---------------- */

/**
 * 这张卡片要不要跳过；要跳过返回原因，不跳过返回 ""。
 * have：素材库里这个平台已有的帖子编号
 */
export function skipReason(card, rule, have) {
  if (rule.skipAds && card.ad) return `广告（平台标了「${card.adLabel || "广告"}」）`;
  if (rule.skipCollected && have.has(card.key)) return "已采过";
  return contentSkipReason(card, rule);
}

/* ---------------- 运行 ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 后台页被冻结时 executeScript / sendMessage 可能始终不回包。超时由独立的控制页计时。
const REQUEST_LIMITS = {
  "inkstream:batch-open": [25000, "打开平台页面"],
  "inkstream:batch-scan": [15000, "读取帖子列表"],
  "inkstream:batch-collect": [120000, "读取帖子或下载媒体"],
  "inkstream:get-job": [15000, "查询推送进度"]
};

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

/**
 * 一次运行。stop() 主动停止，close() 在控制页退出时通知后台清理。
 * onPlatform(id) 标记当前平台，onStatus(text) 报告「正在做什么」，onChange() 计数 / 记录变了。
 */
export function startRun({ config, onPlatform = () => {}, onStatus = () => {}, onChange = () => {}, onIssue = () => {}, onEnd = () => {} } = {}) {
  let runId = crypto.randomUUID();
  let stopped = false;
  let stopReason = "已停止";
  const cancel = new AbortController();
  async function send(msg) {
    const limit = REQUEST_LIMITS[msg.type];
    if (limit && stopped) return { stopped: true };
    const [ms, stage] = limit || [4000, "后台清理"];
    let timer, interrupt;
    try {
      const response = chrome.runtime.sendMessage({ ...msg, runId });
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => resolve({
          ok: false, timedOut: true, error: `${stage}超时（${ms / 1000} 秒未响应）`
        }), ms);
        if (limit) {
          interrupt = () => resolve({ stopped: true });
          cancel.signal.addEventListener("abort", interrupt, { once: true });
        }
      });
      return await Promise.race([response, deadline]);
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    } finally {
      clearTimeout(timer);
      if (interrupt) cancel.signal.removeEventListener("abort", interrupt);
    }
  }

  const wait = async (min, max) => {
    const until = Date.now() + min + Math.random() * (max - min);
    while (!stopped && Date.now() < until) await sleep(300);
  };

  // 列表读取可以安全重试。单帖只有后台确认尚未开始采集才重试，避免重复入库或推稿。
  async function request(msg, label) {
    const delays = [2000, 5000];
    for (let attempt = 0; !stopped; attempt++) {
      const res = await send(msg);
      if (stopped || res?.skipped || res?.needLogin || res?.loginWall) return res;
      if (res?.timedOut || res?.frozen) throw new Error(res.error);
      if (res?.ok) {
        if (attempt > 0) onStatus(`${label}成功，继续采集`);
        return res;
      }
      if (res?.closed || res?.stopped) {
        stopped = true;
        if (res.closed) stopReason = `${res.error || "采集页已关闭"}，已停止。再次开始会继续今天剩余的条数。`;
        else if (res.error) stopReason = res.error;
        return res;
      }
      if (msg.type === "inkstream:batch-collect" && !res?.retryable) return res;
      if (attempt >= delays.length || res?.retryable === false) return res;
      const delay = delays[attempt];
      onStatus(`${label}暂时失败，${delay / 1000} 秒后重试（${attempt + 1}/${delays.length}）`);
      await wait(delay, delay);
      if (stopped) return;
      onStatus(`${label}，正在重试（${attempt + 1}/${delays.length}）`);
      // 上一次可能已经翻过一屏，只重读当前位置。
      if (msg.scroll) msg = { ...msg, scroll: false };
    }
  }

  async function pushRecord(rule, recordId, group) {
    const got = await loadCollection(recordId).catch(() => null);
    if (!got) return { ok: false, reason: "素材读不出来" };
    const { record, images, videos } = got;
    if ((videos || []).length) return { ok: false, reason: "视频帖暂不自动推草稿，已存进素材库" };
    const photo = (images || []).length > 0;
    const targets = photo ? rule.pushPhoto : rule.pushArticle;
    if (!targets.length) return { ok: false, reason: `没选要推的${photo ? "图文" : "长文"}平台，已存进素材库` };

    const docId = photo
      ? (await createPhotoFromRecord(record, images, { credit: true })).id
      : await createArticleFromRecord(record, images, { credit: true });
    const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    await chrome.storage.session.remove(AUTOPUSH_RESULT_KEY).catch(() => {});
    await chrome.storage.session.set({
      [AUTOPUSH_KEY]: { token, docId, platforms: targets, createdAt: Date.now(), group }
    });
    const file = photo ? "photo.html" : "editor.html";
    const url = chrome.runtime.getURL(`app/${file}?doc=${encodeURIComponent(docId)}&autopush=${token}`);
    const tab = group ? await openQuietTab(group, url) : await chrome.tabs.create({ url, active: false });
    try {
      // 等编辑器接单
      let result = null;
      for (let i = 0; i < 60 && !stopped; i++) {
        const r = (await chrome.storage.session.get(AUTOPUSH_RESULT_KEY).catch(() => ({})))[AUTOPUSH_RESULT_KEY];
        if (r && r.token === token) {
          result = r;
          break;
        }
        await sleep(1000);
      }
      const skippedText = (result && result.skipped ? result.skipped : []).map((s) => s.reason).join("；");
      if (!result) return { ok: false, reason: "编辑器没有响应，没推出去" };
      if (!result.started) return { ok: false, reason: result.error || skippedText || "没有能推的平台" };

      // 等后台推完这一篇
      let job = null;
      const deadline = Date.now() + 10 * 60 * 1000;
      while (!stopped && Date.now() < deadline) {
        const res = await send({ type: "inkstream:get-job" });
        if (res?.timedOut) return { ok: false, reason: res.error };
        job = res && res.job;
        if (job && job.doc && job.doc.id === docId && job.status !== "running") break;
        // 推送迟迟没起来（编辑器整理内容失败）
        if (Date.now() - result.startedAt > 60000 && !(job && job.doc && job.doc.id === docId)) {
          return { ok: false, reason: "推送没启动起来，文稿已留在" + (photo ? "图文" : "长文") + "里" };
        }
        await sleep(2000);
      }
      if (!job || !job.doc || job.doc.id !== docId) return { ok: false, reason: "没等到推送结果" };
      const plats = job.platforms || [];
      const nameOf = (id) => TARGET_NAMES[id] || id;
      const okNames = plats.filter((p) => p.status === "done").map((p) => nameOf(p.id));
      const bad = plats.filter((p) => p.status !== "done").map((p) => `${nameOf(p.id)}：${p.message || "失败"}`);
      const notes = [bad.join("；"), skippedText].filter(Boolean).join("；");
      if (!okNames.length) return { ok: false, reason: notes || "推送失败" };
      return { ok: true, to: okNames, note: notes };
    } finally {
      chrome.tabs.remove(tab.id).catch(() => {});
    }
  }

  async function runPlatform(platform, rule, quiet) {
    const label = FEEDS[platform].label;
    const problem = async (title, reason, url, notice = reason) => {
      onIssue(platform, notice);
      await addLog({ platform, status: "failed", title, reason, url });
      onChange();
    };
    const loginHint = quiet
      ? "点击标题打开平台，完成登录或验证后再点「开始采集」"
      : "请在弹出的窗口里完成登录或验证，再点「开始采集」";
    let day = await loadDay();
    const left = () => rule.daily - (day.counts[platform] || 0);
    if (stopped || left() <= 0) return;
    onPlatform(platform);
    const have = rule.skipCollected ? await collectedIds(platform) : new Set();
    const filters = platform === "xhs" || platform === "x" ? null : {
      minLikes: rule.minLikes, blockWords: rule.blockWords, media: rule.media
    };
    const sources = rule.keywords.length ? [...rule.keywords].sort(() => Math.random() - 0.5) : [""];
    let sinceRest = 0;

    for (const kw of sources) {
      if (stopped || left() <= 0) return;
      const where = kw ? `搜索「${kw}」` : "首页推荐";
      const sourceUrl = kw ? FEEDS[platform].searchUrl(kw) : FEEDS[platform].homeUrl();
      const seen = new Set();
      let idle = 0;
      let openSource = true;
      let opened;
      let usedTimeline = false;
      let looked = 0;
      const lookLimit = left() * 8 + 30;
      while (!stopped && left() > 0 && idle < 5 && looked < lookLimit) {
        if (openSource) {
          onStatus(opened ? `${label}：加载下一批首页推荐` : `${label}：打开${where}`);
          opened = await request({ type: "inkstream:batch-open", platform, keyword: kw, quiet }, `${label}：打开页面`);
          if (stopped) return;
          if (!opened?.ok) return problem(where, opened?.error || "页面没打开", sourceUrl);
        }
        onStatus(openSource ? `${label}：读取${where}的帖子列表` : `${label}：翻页查找新帖子，已看 ${seen.size} 条`);
        const res = await request({ type: "inkstream:batch-scan", platform, scroll: !openSource }, `${label}：读取列表`);
        if (stopped) return;
        if (!res || !res.ok) {
          return problem(where, res?.error || "读取列表时后台没有响应", sourceUrl);
        }
        if (res.loginWall) {
          if (!quiet) await send({ type: "inkstream:batch-show" });
          if (res.deviceLimit) {
            return problem(where, "网页版提示「电脑设备登录超限」，请打开平台重新登录。", sourceUrl);
          }
          const cause = res.verification ? "平台要求安全验证" : "平台要求登录";
          return problem(where, `${cause}。${loginHint}`, sourceUrl, `${cause}，完成后可重新开始采集。`);
        }
        const fresh = res.cards.filter((c) => !seen.has(c.key));
        idle = fresh.length ? 0 : idle + 1;
        // 有些 Instagram 后台页只返回首批推荐，滚动也不挂载新卡片。复用任务页
        // 重新加载首页，沿用已看列表、空轮次数和采集上限，搜索页不走这个分支。
        usedTimeline ||= !!res.fromTimeline;
        openSource = !openSource && quiet && platform === "instagram" && !kw && usedTimeline && !fresh.length;
        for (const card of fresh) {
          if (stopped || left() <= 0 || looked >= lookLimit) break;
          seen.add(card.key);
          looked += 1;
          // Instagram 搜索网格只有图片描述或帖子编号。Pinterest 视频也可能只显示静态封面。
          // 不可靠的字段等打开单帖后再筛。
          let preview = card;
          if (platform === "instagram" && kw) preview = { ...card, title: "" };
          if (platform === "pinterest" && card.media === "image") preview = { ...card, media: "" };
          const why = skipReason(preview, rule, have);
          if (why) {
            // 「已采过」太常见，只计数不记一行
            day = await bumpDay((d) => (d.skipped += 1));
            if (why !== "已采过") await addLog({ platform, status: "skipped", title: card.title, url: card.url, reason: why });
            onChange();
            continue;
          }
          onStatus(`${label}：正在采第 ${(day.counts[platform] || 0) + 1} / ${rule.daily} 条`);
          const got = await request({ type: "inkstream:batch-collect", platform, url: card.url, filters }, `${label}：连接采集页`);
          if (stopped) return;
          if (got?.skipped) {
            day = await bumpDay((d) => (d.skipped += 1));
            await addLog({ platform, status: "skipped", title: got.title || card.title, url: card.url, reason: got.reason });
            onChange();
            await wait(3000, 8000);
            continue;
          }
          if (!got || !got.ok) {
            day = await bumpDay((d) => (d.failed += 1));
            const reason = got?.needLogin ? `帖子需要登录或验证。${loginHint}` : got?.error || "采集失败";
            await addLog({ platform, status: "failed", title: card.title, url: card.url, reason });
            onChange();
            if (got && got.needLogin) {
              onIssue(platform, "帖子需要登录或验证，完成后可重新开始采集。");
              if (!quiet) await send({ type: "inkstream:batch-show" });
              return;
            }
            await wait(3000, 8000);
            continue;
          }
          have.add(card.key);
          day = await bumpDay((d) => (d.counts[platform] = (d.counts[platform] || 0) + 1));
          const title = (got.record && got.record.title) || card.title;
          // 结果只记素材编号，缩略图读本地素材库，不把图片重复写入整份日志。
          const saved = { platform, title, url: card.url, recordId: got.recordId };
          if (rule.after === "push") {
            onStatus(`${label}：「${title || "这条"}」推到草稿箱`);
            const group = got.group || opened.group;
            const pushed = quiet && group?.runId !== runId
              ? { ok: false, reason: "后台采集标签组已失效，已存进素材库" }
              : await pushRecord(rule, got.recordId, group).catch((e) => ({ ok: false, reason: String(e.message || e) }));
            if (pushed.ok) {
              day = await bumpDay((d) => (d.pushed += 1));
              await addLog({ ...saved, status: "pushed", reason: `已推到 ${pushed.to.join("、")}${pushed.note ? `；${pushed.note}` : ""}` });
            } else {
              day = await bumpDay((d) => (d.pushFailed += 1));
              await addLog({ ...saved, status: "push-failed", reason: pushed.reason });
            }
          } else {
            await addLog({ ...saved, status: "saved", reason: "" });
          }
          onChange();
          sinceRest += 1;
          if (left() <= 0 || stopped) break;
          if (sinceRest >= 10) {
            // 每采 10 条歇一会儿，别让平台觉得太频繁
            sinceRest = 0;
            onStatus(`${label}：歇一会儿再继续`);
            await wait(45000, 90000);
          } else {
            await wait(4000, 12000);
          }
        }
      }
      if (stopped || left() <= 0) continue;
      // 这个来源翻完了还没采够：说清楚为什么，别让人对着「跑完了」猜
      const reason = !seen.size
        ? "连续翻页仍未读到帖子，请检查登录状态或平台页面"
        : `看了 ${seen.size} 条，能采的都采了（其余被规则跳过或采集失败）`;
      if (!seen.size && !kw) return problem(where, reason, sourceUrl);
      await addLog({ platform, status: "failed", title: where, reason });
      onChange();
    }
  }

  (async () => {
    // 点击开始时就确定本轮的平台，避免刚切换开关时读到尚未更新的存储。
    const cfg = await (config ? normalizeConfig(config) : loadConfig());
    const active = BATCH_PLATFORMS.filter((id) => cfg.platforms[id].enabled);
    if (!active.length) {
      onEnd("请先开启至少一个采集平台");
      return;
    }
    // 下载大视频和每十条的长休息期间尽量让后台保持运行。
    const keepAlive = setInterval(() => send({ type: "inkstream:batch-ping" }), 20000);
    try {
      for (const id of active) {
        if (stopped) break;
        try {
          await runPlatform(id, cfg.platforms[id], cfg.quiet);
        } catch (error) {
          if (stopped) break;
          const reason = String(error?.message || error);
          onIssue(id, reason);
          onStatus(`${FEEDS[id].label}：${reason}，正在跳过该平台`);
          // 超时后先中止下载和旧标签页。下个平台用新编号，迟到的响应不能影响它。
          const cleanup = send({ type: "inkstream:batch-close" });
          await addLog({ platform: id, status: "failed", title: "本轮已跳过该平台", reason, url: FEEDS[id].homeUrl() });
          onChange();
          await cleanup;
          runId = crypto.randomUUID();
        }
      }
    } catch (e) {
      await addLog({ platform: "", status: "failed", title: "批量采集", reason: String((e && e.message) || e) });
    } finally {
      clearInterval(keepAlive);
      await send({ type: "inkstream:batch-close" });
      let msg = stopReason;
      if (!stopped) {
        const day = await loadDay();
        const short = active.reduce((n, id) => n + Math.max(0, cfg.platforms[id].daily - (day.counts[id] || 0)), 0);
        msg = short ? `本轮结束，今天还差 ${short} 条，原因见「采集结果」` : "今天的都采够了";
      }
      onEnd(msg);
    }
  })();

  return {
    close() {
      stopped = true;
      cancel.abort();
      send({ type: "inkstream:batch-close" });
    },
    stop() {
      stopped = true;
      cancel.abort();
      send({ type: "inkstream:batch-stop" });
    }
  };
}
