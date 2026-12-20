/**
 * 墨川 — 批量采集：设置、每天计数、结果记录和一次运行（开发者版）
 *
 * 跑在批量采集页里，页面要一直开着；一步一步让后台（shared/batch-worker.js）开页面、读列表、采集。
 * 每个平台：
 *   独立开关，关闭时保留每天条数（默认 10，填 0 也会关闭）→ 当天采够就停，第二天零点重新计数
 *   从哪采：没填关键词就刷首页推荐，填了就轮流按关键词搜
 *   怎么筛：跳过广告、跳过已采过的、最少点赞数、只要图文 / 视频、标题含屏蔽词就跳过
 *   入库后按来源规则逐条或在整轮结束后同步，按目标分别存草稿或发布。
 * 只读页面、只用现有采集引擎：不点赞、不评论、不关注、不私信。
 */
import { FEEDS, contentSkipReason } from "../shared/feed-scan.js";
import { openQuietTab } from "../shared/quiet-tabs.js";
import { readCollectIndex, loadCollection } from "../shared/collect-db.js";
import { createArticleFromRecord, createPhotoFromRecord } from "./collect-convert.js";
import { AUTOPUSH_KEY, AUTOPUSH_RESULT_KEY } from "./batch-autopush.js";
import { BATCH_SYNC_KEY, syncReceipt, syncTargets } from "../shared/batch-sync.js";
import { BATCH_PLATFORMS, DAY_KEY, loadConfig, loadDay, normalizeConfig } from "../shared/batch-config.js";
export * from "../shared/batch-config.js";

export const LOG_KEY = "inkstream:batch-log";
const LOG_MAX = 300;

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
  "inkstream:batch-sync-group": [15000, "准备同步标签组"],
  "inkstream:batch-open": [25000, "打开平台页面"],
  "inkstream:batch-scan": [15000, "读取帖子列表"],
  "inkstream:batch-ig-more": [50000, "Instagram 小窗补采"],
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
      if (msg.type === "inkstream:batch-ig-more" || (msg.type === "inkstream:batch-collect" && !res?.retryable)) return res;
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

  // 队列只留本轮入库的素材编号和规则，不缓存媒体，不在重启后重放公开操作。
  const batchId = runId;
  const queued = [];
  const scheduled = new Set();
  let activeToken;
  let syncFailed = 0;
  let syncAttention = 0;

  function stopBatch(type) {
    stopped = true;
    cancel.abort();
    if (activeToken) {
      // 页面退出时可能来不及执行 finally，先撤销还在整理文稿的编辑器的委托。
      chrome.storage.session.remove([AUTOPUSH_KEY, BATCH_SYNC_KEY]).catch(() => {});
      send({ type: "inkstream:batch-cancel-sync", token: activeToken });
    }
    send({ type });
  }

  async function pushRecord({ saved, rule }, group) {
    const got = await loadCollection(saved.recordId).catch(() => null);
    if (!got || got.record.platform !== saved.platform) throw new Error("素材已删除或来源不一致");
    const { record, images, videos } = got;
    if (videos?.length || record.videoCount || record.kind === "video") {
      return { status: "saved", reason: "视频仅存入素材库" };
    }
    const photo = !!images?.length;
    if (record.imageCount && !photo) throw new Error("图文缺少图片，未同步");
    const kind = photo ? "photo" : "article";
    const { targets, publish } = syncTargets(rule, kind);
    if (!targets.length) return { status: "saved", reason: "未选择对应的同步平台" };
    cancel.signal.throwIfAborted();
    const docId = photo
      ? (await createPhotoFromRecord(record, images, { credit: true })).id
      : await createArticleFromRecord(record, images, { credit: true });
    cancel.signal.throwIfAborted();
    const token = crypto.randomUUID();
    const ticket = { token, docId, createdAt: Date.now(), group };
    activeToken = token;
    let tab, finished = false, awaitingReceipt = false;
    try {
      await chrome.storage.session.set({
        [AUTOPUSH_KEY]: { ...ticket, platforms: targets },
        [BATCH_SYNC_KEY]: { ...ticket, kind, source: saved.platform, targets, publish }
      });
      cancel.signal.throwIfAborted();
      const file = photo ? "photo.html" : "editor.html";
      const url = chrome.runtime.getURL(`app/${file}?doc=${encodeURIComponent(docId)}&autopush=${token}`);
      tab = group ? await openQuietTab(group, url) : await chrome.tabs.create({ url, active: false });
      awaitingReceipt = true;

      let result;
      const readyBy = Date.now() + 60000;
      while (!stopped && Date.now() < readyBy) {
        const r = (await chrome.storage.session.get(AUTOPUSH_RESULT_KEY))[AUTOPUSH_RESULT_KEY];
        if (r?.token === token && r.docId === docId) {
          result = r;
          break;
        }
        await sleep(1000);
      }
      if (!result) throw new Error("未收到编辑器回执，请核对推送记录");
      if (!result.started) {
        awaitingReceipt = !!result.uncertain;
        throw new Error(result.error || result.skipped.map((s) => s.reason).join("；") || "没有可同步的平台");
      }

      // 只认可本篇任务的回执。超时或丢失回执后不重发，避免重复发布。
      const deadline = Date.now() + 10 * 60 * 1000;
      while (!stopped && Date.now() < deadline) {
        const res = await send({ type: "inkstream:get-job" });
        const job = res?.job;
        if (!job || job.id !== result.jobId || job.batchToken !== token || job.doc?.id !== docId) {
          throw new Error("未取得本篇同步结果，请核对推送记录");
        }
        if (job.status !== "running") {
          finished = true;
          if (job.status === "stopped") stopped = true;
          return syncReceipt(targets, job.platforms || [], result.skipped);
        }
        await sleep(1500);
      }
      throw new Error("同步超时，请核对平台结果");
    } catch (error) {
      if (!awaitingReceipt) throw error;
      const why = stopped ? "已停止同步" : String(error.message || error);
      return { status: "uncertain", uncertain: true, waiting: true, reason: `${why}。请到平台核对，避免重复投稿。` };
    } finally {
      activeToken = null;
      await chrome.storage.session.remove([AUTOPUSH_KEY, AUTOPUSH_RESULT_KEY, BATCH_SYNC_KEY]).catch(() => {});
      if (!finished) await send({ type: "inkstream:batch-cancel-sync", token });
      if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }

  async function syncOne(item, group, quiet, progress = "") {
    const { saved } = item;
    onPlatform(saved.platform);
    onStatus(`正在同步${progress} · ${FEEDS[saved.platform].label}「${saved.title || "这条"}」`);
    let result;
    try {
      if (quiet && group?.runId !== runId) throw new Error("后台标签组已失效，未同步");
      result = await pushRecord(item, group);
    } catch (error) {
      const reason = stopped ? "已停止同步，请核对平台结果" : String(error.message || error);
      result = { status: "push-failed", reason, pushFailed: true };
    }
    if (result.pushFailed) syncFailed++;
    if (result.waiting) syncAttention++;
    const day = await bumpDay((d) => {
      for (const key of ["pushed", "published", "waiting", "pushFailed"]) {
        if (result[key]) d[key] += 1;
      }
    });
    // 同一行从已入库更新为同步结果，用户已清空的日志不再写回来。
    const log = await loadLog();
    const row = log.find((it) => it.pending === batchId && it.recordId === saved.recordId);
    if (row) {
      delete row.pending;
      row.status = result.status;
      if (result.waiting) {
        row.attention = true;
        if (result.uncertain) row.status = "uncertain";
        else if (result.needsInfo) row.status = "needsInfo";
        if (result.pushFailed) row.status = "sync-partial";
      }
      row.reason = result.reason;
      await chrome.storage.local.set({ [LOG_KEY]: log });
    }
    onChange();
    return day;
  }

  async function finishQueue(quiet) {
    if (!queued.length || stopped) return;
    const group = quiet ? (await send({ type: "inkstream:batch-sync-group" }))?.group : null;
    for (const [i, item] of queued.entries()) {
      if (stopped) break;
      await syncOne(item, group, quiet, ` ${i + 1} / ${queued.length}`);
    }
  }

  async function runPlatform(platform, rule, quiet, instagramAssist) {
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
      const backgroundHome = quiet && platform === "instagram" && !kw;
      const initialLeft = left();
      const initialFailed = day.failed || 0;
      let supplement = false;
      let supplementNote = "";
      let looked = 0;
      const lookLimit = left() * 8 + 30;
      while (!stopped && left() > 0 && idle < 5 && looked < lookLimit) {
        let res;
        if (supplement) {
          onStatus("Instagram：后台没有新推荐，正在用静音小窗补读列表，读完自动关闭");
          const screen = globalThis.screen;
          res = await request({
            type: "inkstream:batch-ig-more", platform,
            bounds: screen && { right: screen.availLeft + screen.availWidth, bottom: screen.availTop + screen.availHeight },
            exclude: [...seen, ...(rule.skipCollected ? have : [])],
            needed: left() + 1, budget: lookLimit - looked,
            rule: { ...filters, skipAds: rule.skipAds }
          }, "Instagram 小窗补采");
          supplementNote = res?.note || "";
        } else {
          if (openSource) {
            onStatus(opened ? `${label}：加载下一批首页推荐` : `${label}：打开${where}`);
            opened = await request({ type: "inkstream:batch-open", platform, keyword: kw, quiet }, `${label}：打开页面`);
            if (stopped) return;
            if (!opened?.ok) return problem(where, opened?.error || "页面没打开", sourceUrl);
          }
          onStatus(openSource ? `${label}：读取${where}的帖子列表` : `${label}：翻页查找新帖子，已看 ${seen.size} 条`);
          res = await request({ type: "inkstream:batch-scan", platform, scroll: !openSource }, `${label}：读取列表`);
        }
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
        // 无论 DOM 还是预载数据都可能只给首屏。先滚动、再原页刷新，
        // 仍无新增才补读一次。单帖始终由原来的后台详情页处理。
        openSource = !openSource && backgroundHome && seen.size > 0 && !fresh.length;
        for (const card of fresh) {
          if (stopped || left() <= 0 || looked >= lookLimit) break;
          seen.add(card.key);
          looked += 1;
          // Instagram 搜索网格只有图片描述或帖子编号。Pinterest 视频也可能只显示静态封面。
          // 不可靠的字段等打开单帖后再筛。
          let preview = card;
          if (platform === "instagram" && kw) preview = { ...card, title: "" };
          if (platform === "pinterest" && card.media === "image") preview = { ...card, media: "" };
          // 即使允许重采历史素材，同一轮不同关键词命中同一帖也只同步一次。
          const why = rule.after === "push" && have.has(card.key) ? "已采过" : skipReason(preview, rule, have);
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
          const kind = got.record?.imageCount ? "photo" : "article";
          let reason = "";
          if (rule.after === "push") {
            if (got.record?.videoCount) reason = "视频仅存入素材库";
            else if (!syncTargets(rule, kind).targets.length) reason = "未选择对应的同步平台";
            else if (!saved.recordId) reason = "找不到素材编号，未同步";
            else if (scheduled.has(saved.recordId)) reason = "本轮已安排同步，跳过重复素材";
          }
          const sync = rule.after === "push" && !reason;
          await addLog({ ...saved, status: "saved", reason, pending: sync ? batchId : undefined });
          onChange();
          if (sync && !stopped) {
            scheduled.add(saved.recordId);
            const item = { saved, rule };
            if (rule.syncWhen === "end") queued.push(item);
            else day = await syncOne(item, got.group || opened.group, quiet);
          }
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
        if (supplement) break;
        supplement = backgroundHome && instagramAssist && seen.size > 0 && idle >= 3 && opened.group?.runId === runId;
      }
      if (stopped || left() <= 0) continue;
      if (backgroundHome && seen.size) {
        const saved = initialLeft - left();
        const failed = (day.failed || 0) - initialFailed;
        const skipped = seen.size - saved - failed;
        const reason = [
          supplementNote || (looked >= lookLimit ? "已达到本轮浏览上限" : "暂时没有更多符合条件的新帖"),
          `本轮已存 ${saved} 条`, skipped && `跳过 ${skipped} 条`, failed && `采集失败 ${failed} 条`, `今天还差 ${left()} 条`
        ].filter(Boolean).join(" · ");
        await addLog({ platform, status: "partial", title: where, reason });
        onChange();
        continue;
      }
      // 这个来源翻完了还没采够：说清楚为什么，别让人对着「跑完了」猜
      const reason = !seen.size
        ? "连续翻页仍未读到帖子，请检查登录状态或平台页面"
        : `看了 ${seen.size} 条，能采的都采了（其余被规则跳过或采集失败）`;
      if (!seen.size && !kw) return problem(where, supplementNote || reason, sourceUrl);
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
          await runPlatform(id, cfg.platforms[id], cfg.quiet, cfg.instagramAssist);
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
      await finishQueue(cfg.quiet);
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
      if (syncFailed) msg += `，其中 ${syncFailed} 条同步未完成，请查看采集结果`;
      if (syncAttention) msg += `，${syncAttention} 条待处理`;
      onEnd(msg);
    }
  })();

  return {
    batchId,
    close() { stopBatch("inkstream:batch-close"); },
    stop() { stopBatch("inkstream:batch-stop"); }
  };
}
