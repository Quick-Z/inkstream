/**
 * 墨川 — 批量采集：设置、单次进度、结果记录和一次运行（开发者版）
 *
 * 跑在隐藏的后台页面里（批量页只负责显示和开始 / 停止）；一步一步让后台（shared/batch-worker.js）开页面、读列表、采集。
 * 每个平台：
 *   独立开关，关闭时保留每次条数（默认 10，填 0 也会关闭）。每次开始独立计数。
 *   从哪采：没填关键词就刷首页推荐，填了就轮流按关键词搜
 *   怎么筛：跳过广告、跳过已采过的、点赞数、内容类型、AI 排除内容，首页还可用 AI 筛选主题
 *   入库后按来源规则逐条或在整轮结束后同步，按目标分别存草稿或发布。
 * 只读页面、只用现有采集引擎：不点赞、不评论、不关注、不私信。
 */
import { FEEDS, contentSkipReason } from "../shared/feed-scan.js";
import { openQuietTab, QuietTabSetupError } from "../shared/quiet-tabs.js";
import { batchHost } from "../shared/batch-host.js";
import { readCollectIndex, loadCollection } from "../shared/collect-db.js";
import { createArticleFromRecord, createPhotoFromRecord } from "./collect-convert.js";
import { AUTOPUSH_KEY, AUTOPUSH_RESULT_KEY } from "./batch-autopush.js";
import { BATCH_SYNC_KEY, mergeSyncReceipts, recordSyncTargets, syncReceipt } from "../shared/batch-sync.js";
import {
  BATCH_PLATFORMS, DAY_KEY, LIVE_KEY, LOG_KEY, addLog, emptyCounts, loadLog, loadConfig, loadDay, normalizeConfig, runTargets
} from "../shared/batch-config.js";
export * from "../shared/batch-config.js";

const host = () => batchHost();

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
// Instagram 的列表有时只挂出一行。先留在当前位置等，再翻页，仍无新增才刷新原标签页。
// 无新增时最多连续刷新两次；即使每次都只多出一条不合条件的帖子，每个来源也有总上限。
const IG_RECHECK_MS = { 1: 3000, 3: 6000 }; // 第 1、3 次无新增时原位重读，第 2 次继续滚动
const IG_EMPTY_REFRESH_LIMIT = 2;
const IG_REFRESH_LIMIT = 8;
const MAX_IDLE_SCANS = 5;
// 工作页丢失会结束采集阶段，但不会撤销已入库素材的同步委托。
class CollectionInterrupted extends Error {}
// 后台页被冻结时 executeScript / sendMessage 可能始终不回包。超时由运行器独立计时。
const REQUEST_LIMITS = {
  "inkstream:batch-sync-group": [15000, "准备同步标签组"],
  "inkstream:batch-open": [25000, "打开平台页面"],
  "inkstream:batch-scan": [15000, "读取帖子列表"],
  "inkstream:batch-collect": [120000, "读取帖子或下载媒体"],
  "inkstream:get-job": [15000, "查询推送进度"]
};

// 旧版采集器在图片没读到时也可能存下只有配文的 Instagram 帖子；这种不完整记录不计入「已采过」，
// 下一轮可以重新采集补上图片。
export function incompleteMediaRecord(it) {
  if (!it) return false;
  if (it.kind === "gallery" && !it.imageCount) return true;
  if (it.platform === "instagram" && (it.kind === "post" || it.kind === "gallery") && !it.imageCount && !it.videoCount) return true;
  return false;
}

async function collectedIds(platform) {
  const feed = FEEDS[platform];
  const ids = new Set();
  const index = await readCollectIndex().catch(() => []);
  for (const it of index) {
    if (!it || (it.platform && it.platform !== platform)) continue;
    if (incompleteMediaRecord(it)) continue;
    const id = feed.idOf(it.url);
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * 一次运行。stop() 主动停止，close() 关闭后台工作页和标签组；关闭批量页不会调用它们。
 * onPlatform(id) 标记当前平台，onStatus(text) 报告「正在做什么」，onChange() 计数 / 记录变了。
 * onSyncStart() 只在采集阶段结束、有待同步素材时调用。
 */
export function startRun({
  config, scheduledRun = false, onPlatform = () => {}, onStatus = () => {}, onChange = () => {},
  onIssue = () => {}, onSyncStart = () => {}, onEnd = () => {}
} = {}) {
  let runId = crypto.randomUUID();
  let interrupted = "";
  let stopped = false;
  const cancel = new AbortController();
  async function send(msg) {
    const limit = msg.aiExclude?.length ? [300000, "读取帖子、AI 判断内容或下载媒体"]
      : msg.aiKeywords?.length ? [150000, "读取帖子、AI 筛选或下载媒体"] : REQUEST_LIMITS[msg.type];
    if (limit && stopped) return { stopped: true };
    const [ms, stage] = limit || [4000, "后台清理"];
    let timer, interrupt;
    try {
      const response = host().runtime.sendMessage({ ...msg, runId });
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
  async function request(msg, label, source) {
    const delays = [2000, 5000];
    let recovered = false;
    for (let attempt = 0; !stopped; attempt++) {
      const res = await send(msg);
      if (stopped || res?.skipped || res?.needLogin || res?.loginWall) return res;
      if (res?.frozen) {
        // 列表可从当前来源重新加载；详情只在后台确认尚未开始入库时重试。
        const canReload = msg.type === "inkstream:batch-collect" ? res.retryable === true : (source || msg).quiet;
        if (recovered || !canReload) throw new Error(res.error);
        recovered = true;
        onStatus(`${label}：工作页已冻结，正在原标签页重新加载`);
        if (source) {
          const opened = await send({ ...source, reuseOnly: true });
          if (stopped) return;
          if (opened?.closed || opened?.stopped) throw new CollectionInterrupted(opened.error || "采集页已关闭");
          if (!opened?.ok) throw new Error(opened?.error || "重新加载后台列表页失败");
          msg = { ...msg, scroll: false };
        } else if (msg.type === "inkstream:batch-open") {
          msg = { ...msg, reuseOnly: true };
        }
        continue;
      }
      if (res?.timedOut) throw new Error(res.error);
      if (res?.ok) {
        if (attempt > 0) onStatus(`${label}成功，继续采集`);
        return res;
      }
      if (res?.closed || res?.stopped) {
        throw new CollectionInterrupted(res.error || (res.closed ? "采集页已关闭" : "采集任务意外停止"));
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

  // 队列只保留本轮素材、文稿编号与规则，不缓存媒体，不在重启后重放公开操作。
  const batchId = runId;
  const queued = new Map();
  const scheduled = new Set();
  let activeToken;
  // 本次的停止条件只看当前运行器自己的计数。换工作页、换平台或跨零点都不重置。
  const progress = { ...emptyCounts(), batchId };
  let receiptWriteFailed = false;

  // 运行状态写给页面看。批量页关掉后重开、或者定时任务自动开始，都能看到当前进度。
  const live = {
    batchId,
    running: true,
    phase: "collect",
    platform: "",
    status: "",
    issues: [],
    quiet: true,
    scheduled: !!scheduledRun,
    config: null,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    endedAt: 0
  };
  let liveQueue = Promise.resolve();
  function patchLive(patch) {
    Object.assign(live, patch || {});
    live.updatedAt = Date.now();
    const snapshot = structuredClone(live);
    liveQueue = liveQueue
      .then(() => host().storage.local.set({ [LIVE_KEY]: snapshot }))
      .catch(() => {});
    return liveQueue;
  }
  function liveIssue(id, reason, kind) {
    if (!id || !reason) return;
    if (live.issues.some((it) => it.id === id && it.reason === reason)) return;
    patchLive({ issues: [...live.issues, { id, reason, kind: kind || "" }] });
  }
  const initialLive = patchLive({ config: normalizeConfig(config) });
  const hooks = { onPlatform, onStatus, onChange, onIssue, onSyncStart, onEnd };
  onPlatform = (id) => {
    if (!stopped) patchLive({ platform: id || "" });
    hooks.onPlatform(id);
  };
  onStatus = (text) => {
    if (!stopped) patchLive({ status: String(text || "") });
    hooks.onStatus(text);
  };
  onChange = () => hooks.onChange();
  onIssue = (id, reason, kind) => {
    liveIssue(id, reason, kind);
    hooks.onIssue(id, reason, kind);
  };
  onSyncStart = () => {
    patchLive({ phase: "sync" });
    hooks.onSyncStart();
  };
  const finishRun = async (message) => {
    await patchLive({ running: false, phase: "done", platform: "", status: message, endedAt: Date.now() });
    hooks.onEnd(message);
  };

  // 工作页重建时 runId 会变。所有结果和快照始终沿用同一轮的 batchId，回执撤掉 pending 也能查到。
  const writeLog = (entry) => addLog({ ...entry, batchId });

  async function recordProgress(increment) {
    increment?.(progress);
    const day = await loadDay();
    increment?.(day);
    await host().storage.local.set({ [DAY_KEY]: { ...day, lastRun: progress } });
    live.updatedAt = Date.now();
  }

  function stopBatch(type) {
    stopped = true;
    cancel.abort();
    if (activeToken) {
      // 页面退出时可能来不及执行 finally，先撤销还在整理文稿的编辑器的委托。
      host().storage.session.remove([AUTOPUSH_KEY, BATCH_SYNC_KEY]).catch(() => {});
      send({ type: "inkstream:batch-cancel-sync", token: activeToken });
    }
    send({ type });
  }

  async function pushKind(item, got, plan, group, quiet) {
    const { saved } = item;
    const { record, images } = got;
    const { kind, targets, publish } = plan;
    const photo = kind === "photo";
    cancel.signal.throwIfAborted();
    // 转稿后标签组仍可能失效。此时只重建空白页，同一条素材沿用已建的文稿。
    item.docs ||= {};
    if (item.docs[kind] && item.docs[kind].kind !== kind) throw new Error("素材类型已变化，未同步");
    if (!item.docs[kind]) {
      const id = photo
        ? (await createPhotoFromRecord(record, images)).id
        : await createArticleFromRecord(record, images);
      item.docs[kind] = { id, kind };
    }
    const docId = item.docs[kind].id;
    cancel.signal.throwIfAborted();
    const token = crypto.randomUUID();
    const ticket = { token, docId, createdAt: Date.now(), group, quiet, imageIds: (images || []).map(img => img.id) };
    activeToken = token;
    let tab, finished = false, awaitingReceipt = false;
    try {
      await host().storage.session.set({
        [AUTOPUSH_KEY]: { ...ticket, platforms: targets },
        [BATCH_SYNC_KEY]: { ...ticket, kind, source: saved.platform, targets, publish }
      });
      cancel.signal.throwIfAborted();
      const file = photo ? "photo.html" : "editor.html";
      const url = host().runtime.getURL(`app/${file}?doc=${encodeURIComponent(docId)}&autopush=${token}`);
      // 发送导航指令后就可能有编辑器接单。响应丢失只能待核实，不能按未开始处理。
      awaitingReceipt = true;
      tab = quiet ? await (host().openQuietTab || openQuietTab)(group, url) : await host().tabs.create({ url, active: false });

      let result;
      const readyBy = Date.now() + 60000;
      while (!stopped && Date.now() < readyBy) {
        const r = (await host().storage.session.get(AUTOPUSH_RESULT_KEY))[AUTOPUSH_RESULT_KEY];
        if (r?.token === token && r.docId === docId) {
          result = r;
          break;
        }
        await sleep(1000);
      }
      if (!result) throw new Error("未收到编辑器回执，请核对推送记录");
      if (!result.started) {
        awaitingReceipt = !!result.uncertain;
        if (!awaitingReceipt && targets.every(id => result.skipped?.some(s => s.id === id && s.reason))) {
          return syncReceipt(targets, [], result.skipped);
        }
        throw new Error(result.error || result.skipped?.map((s) => s.reason).join("；") || "没有可同步的平台");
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
      if (!awaitingReceipt || error instanceof QuietTabSetupError) throw error;
      const why = stopped ? "已停止同步" : String(error.message || error);
      return { status: "uncertain", uncertain: true, waiting: true, destinations: targets.map(id => ({ id, outcome: "uncertain" })),
        reason: `${why}。请到平台核对，避免重复投稿。` };
    } finally {
      activeToken = null;
      await host().storage.session.remove([AUTOPUSH_KEY, AUTOPUSH_RESULT_KEY, BATCH_SYNC_KEY]).catch(() => {});
      if (!finished) await send({ type: "inkstream:batch-cancel-sync", token });
      if (tab) await host().tabs.remove(tab.id).catch(() => {});
    }
  }

  async function pushRecord(item, group, quiet) {
    const { saved, rule } = item;
    if (quiet && group?.runId !== runId) throw new QuietTabSetupError("后台标签组已失效，未同步");
    const got = await loadCollection(saved.recordId).catch(() => null);
    if (!got || got.record.platform !== saved.platform) throw new Error("素材已删除或来源不一致");
    const { record, images, videos } = got;
    if (videos?.length || record.videoCount || record.kind === "video") {
      return { status: "saved", reason: "视频仅存入素材库" };
    }
    const hasImages = !!images?.length;
    const expectsImages = !!record.imageCount || record.kind === "gallery" ||
      (record.platform === "instagram" && record.kind !== "video");
    if (expectsImages && !hasImages) throw new Error("图文缺少图片，未同步");
    if (record.imageCount && images.length !== record.imageCount) throw new Error(`素材图片不完整：${images.length}/${record.imageCount} 张，未同步`);
    const plans = recordSyncTargets(rule, hasImages);
    if (!plans.length) return { status: "saved", reason: "未选择对应的同步平台" };
    item.docs ||= {};
    item.receipts ||= new Map();
    for (const plan of plans) {
      if (item.receipts.has(plan.kind)) continue;
      cancel.signal.throwIfAborted();
      const receipt = await pushKind(item, got, plan, group, quiet);
      item.receipts.set(plan.kind, receipt);
    }
    return mergeSyncReceipts([...item.receipts.values()]);
  }

  async function writeReceipt(saved, result) {
    // 同一行从已入库更新为同步结果，用户已清空的日志不再写回来。
    const log = await loadLog();
    const row = log.find((it) => it.pending === batchId && it.recordId === saved.recordId);
    if (row) {
      delete row.pending;
      row.status = result.status;
      if (result.destinations) row.destinations = result.destinations;
      if (result.waiting) {
        row.attention = true;
        if (result.uncertain) row.status = "uncertain";
        else if (result.needsInfo) row.status = "needsInfo";
        if (result.pushFailed) row.status = "sync-partial";
      }
      row.reason = result.reason;
      await host().storage.local.set({ [LOG_KEY]: log });
    }
  }

  // 旧请求即使迟到，也只能清理它自己持有的工作页。batchId 始终用于关联本轮日志。
  async function retireWindow() {
    await send({ type: "inkstream:batch-close" });
    runId = crypto.randomUUID();
  }

  async function pushQueued(item, quiet) {
    if (!quiet) return pushRecord(item, null, false);
    // 每篇开始前重新核对。只允许重试一次空白页准备，绝不重放编辑器或平台请求。
    for (let attempt = 1; attempt <= 2; attempt++) {
      const res = await send({ type: "inkstream:batch-sync-group" });
      cancel.signal.throwIfAborted();
      try {
        if (!res?.ok) throw new QuietTabSetupError(res?.error || "后台标签组已失效，未同步");
        return await pushRecord(item, res.group, true);
      } catch (error) {
        if (stopped || attempt === 2 || !(error instanceof QuietTabSetupError)) throw error;
        onStatus("后台标签组不可用，正在准备新的折叠标签组同步已入库素材");
        await retireWindow();
        cancel.signal.throwIfAborted();
      }
    }
  }

  async function syncOne(item, quiet, { group, index, total }) {
    const { saved } = item;
    const atEnd = index != null;
    const position = atEnd ? ` ${index + 1} / ${total}` : "";
    onPlatform(saved.platform);
    onStatus(`${interrupted ? "采集中断，" : ""}正在同步${position} · ${FEEDS[saved.platform].label}「${saved.title || "这条"}」`);
    let result;
    try {
      result = atEnd ? await pushQueued(item, quiet) : await pushRecord(item, group, quiet);
    } catch (error) {
      if (stopped) return null;
      if (!atEnd && error instanceof QuietTabSetupError) {
        onStatus("后台标签组暂不可用，已入库素材将在采集结束后同步");
        return null;
      }
      result = { status: "push-failed", reason: String(error.message || error), pushFailed: true };
    }
    queued.delete(saved.recordId);
    // 平台已经返回结果。计数与日志独立写入，任何一方失败都不能导致重发或丢掉后面的稿件。
    const keys = ["pushed", "published", "waiting", "pushFailed"].filter(key => result[key]);
    await recordProgress(d => {
      for (const key of keys) d[key]++;
    }).catch(() => { receiptWriteFailed = true; });
    await writeReceipt(saved, result).catch(() => { receiptWriteFailed = true; });
    onChange();
  }

  async function finishQueue(quiet) {
    if (!queued.size || stopped) return;
    onSyncStart();
    const total = queued.size;
    onStatus(`${interrupted ? "采集中断，" : ""}准备同步 ${total} 条…`);
    let index = 0;
    for (const item of queued.values()) {
      if (stopped) break;
      await syncOne(item, quiet, { index, total });
      index++;
    }
  }

  async function runPlatform(platform, rule, quiet) {
    const label = FEEDS[platform].label;
    const problem = async (title, reason, url, notice = reason) => {
      onIssue(platform, notice);
      await writeLog({ platform, status: "failed", title, reason, url });
      onChange();
    };
    const loginHint = quiet
      ? "点击标题打开平台，完成登录或验证后再点「开始采集」"
      : "请在弹出的窗口里完成登录或验证，再点「开始采集」";
    const left = () => rule.perRun - (progress.counts[platform] || 0);
    if (stopped || left() <= 0) return;
    onPlatform(platform);
    onStatus(`${label}：准备采集…`);
    const have = rule.skipCollected ? await collectedIds(platform) : new Set();
    const filters = platform === "xhs" || platform === "x" ? null : {
      minLikes: rule.minLikes, blockWords: rule.blockWords, media: rule.media
    };
    const instagram = platform === "instagram";
    const aiKeywords = rule.keywords.length ? [] : rule.aiKeywords;
    const sources = rule.keywords.length ? [...rule.keywords].sort(() => Math.random() - 0.5) : [""];
    let sinceRest = 0;

    for (const kw of sources) {
      if (stopped || left() <= 0) return;
      const where = kw ? `搜索「${kw}」` : "首页推荐";
      const sourceUrl = kw ? FEEDS[platform].searchUrl(kw) : FEEDS[platform].homeUrl();
      const source = { type: "inkstream:batch-open", platform, keyword: kw, quiet };
      const seen = new Set();
      let idle = 0;
      let next = "open";
      let refreshes = 0;
      let emptyRefreshes = 0;
      let exhausted = false;
      let opened;
      const initialLeft = left();
      const initialFailed = progress.failed;
      let looked = 0;
      const lookLimit = left() * 8 + 30;
      let recoveries = 0;
      let finishedSource = false;
      while (!stopped && left() > 0 && !finishedSource) {
        try {
          while (!stopped && left() > 0 && idle < MAX_IDLE_SCANS && looked < lookLimit && !exhausted) {
            const refresh = next === "refresh";
            if (next === "wait") {
              const delay = IG_RECHECK_MS[idle];
              onStatus(`${label}：${where}暂未加载新帖，等待 ${delay / 1000} 秒再读取（还差 ${left()} 条）…`);
              await wait(delay, delay);
              if (stopped) return;
            }
            if (next === "open" || refresh) {
              if (refresh) {
                refreshes++;
                emptyRefreshes++;
                idle = 0;
              }
              onStatus(refresh ? `${label}：正在原标签页刷新${where}（第 ${refreshes} 次，还差 ${left()} 条）…` : `${label}：打开${where}…`);
              try {
                opened = await request(refresh ? { ...source, reuseOnly: true } : source, `${label}：打开页面`);
              } catch (error) {
                error.sourceStage = "open";
                throw error;
              }
              if (stopped) return;
              if (!opened?.ok) {
                const why = opened?.error || "页面没打开";
                if (kw) {
                  const error = new Error(why);
                  error.sourceStage = "open";
                  throw error;
                }
                return problem(where, why, sourceUrl);
              }
            }
            const scroll = next === "scroll";
            onStatus(scroll ? `${label}：翻页查找新帖（已看 ${seen.size} 条）…` : `${label}：读取${where}的帖子列表…`);
            let res;
            try {
              res = await request({ type: "inkstream:batch-scan", platform, scroll,
                ...(instagram ? { keyword: kw } : {}) }, `${label}：读取列表`, source);
            } catch (error) {
              error.sourceStage = "scan";
              throw error;
            }
            if (stopped) return;
            if (!res || !res.ok) {
              const why = res?.error || "读取列表时后台没有响应";
              if (kw) {
                const error = new Error(why);
                error.sourceStage = "scan";
                throw error;
              }
              return problem(where, why, sourceUrl);
            }
            if (res.loginWall || res.verification || res.deviceLimit) {
              if (!quiet) await send({ type: "inkstream:batch-show" });
              if (res.deviceLimit) {
                return problem(where, "网页版提示「电脑设备登录超限」，请打开平台重新登录。", sourceUrl);
              }
              const cause = res.verification ? "平台要求安全验证" : "平台要求登录";
              return problem(where, `${cause}。${loginHint}`, sourceUrl, `${cause}，完成后可重新开始采集。`);
            }
            if (res.exhausted) exhausted = true;
            const fresh = res.cards.filter((c) => !seen.has(c.key));
            idle = fresh.length ? 0 : idle + 1;
            if (fresh.length) emptyRefreshes = 0;
            next = "scroll";
            // 有分页游标时沿用原分页进度。空 DOM 或滚动后仍是旧卡片时，等待和滚动交替，
            // 两次原位复查都没增加帖子才重载；重载不重置 seen、计数、待同步队列或浏览上限。
            if (instagram && !fresh.length && !res.apiPaged && !exhausted) {
              if (IG_RECHECK_MS[idle]) next = "wait";
              else if (idle === MAX_IDLE_SCANS - 1 && emptyRefreshes < IG_EMPTY_REFRESH_LIMIT && refreshes < IG_REFRESH_LIMIT) next = "refresh";
            }
            for (const card of fresh) {
              if (stopped || left() <= 0 || looked >= lookLimit) break;
              if (seen.has(card.key)) continue;
              seen.add(card.key);
              looked += 1;
              // Instagram 搜索网格只有图片描述或帖子编号。Pinterest 视频也可能只显示静态封面。
              // 不可靠的字段等打开单帖后再筛。
              let preview = card;
              if (instagram && kw) preview = { ...card, title: "" };
              if (platform === "pinterest" && card.media === "image") preview = { ...card, media: "" };
              // 即使允许重采历史素材，同一轮不同关键词命中同一帖也只同步一次。
              const why = rule.after === "push" && have.has(card.key) ? "已采过" : skipReason(preview, rule, have);
              if (why) {
                // 「已采过」太常见，只计数不记一行
                await recordProgress(d => d.skipped++);
                if (why !== "已采过") {
                  await writeLog({
                    platform, status: "skipped", title: card.title, url: card.url, reason: why,
                    ...(card.cover ? { cover: card.cover } : {}),
                    ...(card.media === "video" ? { video: true } : {})
                  });
                }
                onChange();
                continue;
              }
              const count = progress.counts[platform] || 0;
              onStatus(aiKeywords.length || rule.aiExclude.length ? `${label}：AI 筛选帖子 · 已采 ${count} / ${rule.perRun} 条…`
                : `${label}：正在采第 ${count + 1} / ${rule.perRun} 条…`);
              const got = await request({ type: "inkstream:batch-collect", platform, url: card.url, filters,
                ...(preview.media === "image" ? { minImages: card.imageCount || 1 } : {}),
                ...(rule.media === "image" ? { imagesOnly: true } : {}),
                ...(rule.aiExclude.length ? { aiExclude: rule.aiExclude } : {}),
                ...(aiKeywords.length ? { aiKeywords } : {}) }, `${label}：连接采集页`);
              if (stopped) return;
              if (got?.skipped) {
                await recordProgress(d => d.skipped++);
                await writeLog({
                  platform, status: "skipped", title: got.title || card.title, url: card.url, reason: got.reason,
                  ...(card.cover ? { cover: card.cover } : {}),
                  ...(card.media === "video" ? { video: true } : {})
                });
                onChange();
                onStatus(`${label}：已跳过这条，稍后继续…`);
                await wait(3000, 8000);
                continue;
              }
              if (!got || !got.ok) {
                await recordProgress(d => d.failed++);
                const reason = got?.needLogin ? `帖子需要登录或验证。${loginHint}` : got?.error || "采集失败";
                await writeLog({ platform, status: "failed", title: card.title, url: card.url, reason });
                onChange();
                if (got?.aiFailed) {
                  onIssue(platform, reason, "ai");
                  return;
                }
                if (got && got.needLogin) {
                  onIssue(platform, "帖子需要登录或验证，完成后可重新开始采集。");
                  if (!quiet) await send({ type: "inkstream:batch-show" });
                  return;
                }
                onStatus(`${label}：这条没采成，稍后继续…`);
                await wait(3000, 8000);
                continue;
              }
              have.add(card.key);
              const title = (got.record && got.record.title) || card.title;
              // 结果只记素材编号，缩略图读本地素材库，不把图片重复写入整份日志。
              const saved = { platform, title, url: card.url, recordId: got.recordId, inLibrary: true };
              if (!got.record?.videoCount && Number.isInteger(got.record?.imageCount)) saved.imageCount = got.record.imageCount;
              const plans = recordSyncTargets(rule, !!got.record?.imageCount);
              let reason = "";
              if (rule.after === "push") {
                if (got.record?.videoCount) reason = "视频仅存入素材库";
                else if (!plans.length) reason = "未选择对应的同步平台";
                else if (!saved.recordId) reason = "找不到素材编号，未同步";
                else if (scheduled.has(saved.recordId)) reason = "本轮已安排同步，跳过重复素材";
              }
              const sync = rule.after === "push" && !reason;
              // 后台已确认入库。先登记本轮委托，计数或日志写入出错也能在收尾时继续。
              if (sync) {
                scheduled.add(saved.recordId);
                queued.set(saved.recordId, { saved, rule });
              }
              await recordProgress(d => { d.counts[platform] = (d.counts[platform] || 0) + 1; });
              await writeLog({ ...saved, status: "saved", reason, pending: sync ? batchId : undefined });
              onChange();
              if (sync && rule.syncWhen === "each" && !stopped) {
                // 仅在明确尚未导航到编辑器时保留队列项。丢失回执不会触发重发。
                await syncOne(queued.get(saved.recordId), quiet, { group: got.group || opened.group });
              }
              sinceRest += 1;
              if (left() <= 0 || stopped) break;
              if (sinceRest >= 10) {
                // 每采 10 条歇一会儿，别让平台觉得太频繁
                sinceRest = 0;
                onStatus(`${label}：已采 ${progress.counts[platform] || 0} / ${rule.perRun} 条，歇一会儿再继续…`);
                await wait(45000, 90000);
              } else {
                onStatus(`${label}：已采 ${progress.counts[platform] || 0} / ${rule.perRun} 条，稍后继续…`);
                await wait(4000, 12000);
              }
            }
          }
          if (stopped || left() <= 0) break;
          if (instagram && seen.size) {
            const saved = initialLeft - left();
            const failed = progress.failed - initialFailed;
            const skipped = seen.size - saved - failed;
            const reason = [
              looked >= lookLimit ? "已达到本轮浏览上限" : exhausted ? `${where}已翻完` :
                refreshes ? `等待、翻页并刷新 ${refreshes} 次后仍未采满` : "连续翻页仍没有新帖",
              `本轮已存 ${saved} 条`, skipped && `跳过 ${skipped} 条`, failed && `采集失败 ${failed} 条`, `本轮还差 ${left()} 条`
            ].filter(Boolean).join(" · ");
            await writeLog({ platform, status: "partial", title: where, reason });
            onChange();
            finishedSource = true;
            continue;
          }
          // 这个来源翻完了还没采够：说清楚为什么，别让人对着「跑完了」猜
          const reason = !seen.size
            ? (refreshes ? `等待、翻页并刷新 ${refreshes} 次后仍未读到帖子，请检查登录状态或平台页面` :
              exhausted ? "首页推荐里没有读到帖子，请检查登录状态或平台页面" : "连续翻页仍未读到帖子，请检查登录状态或平台页面")
            : `看了 ${seen.size} 条，能采的都采了（其余被规则跳过或采集失败）`;
          if (!seen.size && !kw) return problem(where, reason, sourceUrl);
          await writeLog({ platform, status: "failed", title: where, reason });
          onChange();
          finishedSource = true;
        } catch (error) {
          if (stopped) return;
          if (error instanceof CollectionInterrupted) throw error;
          const why = String(error?.message || error);
          const fromSource = !!error?.sourceStage;
          const touched = seen.size > 0 || looked > 0;
          // 只有搜索页本身的打开 / 翻页连接断开才重开原搜索继续；单帖采集失败仍按原流程处理。
          if (fromSource && kw && touched && recoveries < 2) {
            recoveries += 1;
            onStatus(`${label}：搜索「${kw}」连接中断，正在重新打开并继续（${recoveries}/2）…`);
            await retireWindow();
            if (stopped) return;
            next = "open";
            idle = 0;
            exhausted = false;
            opened = undefined;
            await wait(1500, 3000);
            continue;
          }
          if (fromSource && kw && touched) {
            await writeLog({ platform, status: "failed", title: where, reason: `搜索「${kw}」连接中断：${why}`, url: sourceUrl });
            onIssue(platform, `搜索「${kw}」连接中断：${why}`);
            onChange();
            finishedSource = true;
            continue;
          }
          throw error;
        }
      }
    }
  }

  (async () => {
    // 点击开始时就确定本轮的平台，避免刚切换开关时读到尚未更新的存储。
    const cfg = await (config ? normalizeConfig(config) : loadConfig());
    patchLive({ config: cfg, quiet: cfg.quiet });
    const active = BATCH_PLATFORMS.filter((id) => cfg.platforms[id].enabled);
    if (!active.length) {
      await finishRun("请先开启至少一个采集平台");
      return;
    }
    onStatus("准备采集…");
    // 运行期间持续给后台发心跳，避免 service worker 休眠；只有用户停止才取消剩余同步。
    const keepAlive = setInterval(() => send({ type: "inkstream:batch-ping" }), 20000);
    try {
      progress.targets = runTargets(cfg.platforms);
      await recordProgress();
      for (const id of active) {
        if (stopped) break;
        try {
          await runPlatform(id, cfg.platforms[id], cfg.quiet);
        } catch (error) {
          if (stopped) break;
          const reason = String(error?.message || error);
          if (error instanceof CollectionInterrupted) interrupted = reason;
          onIssue(id, reason);
          const title = interrupted ? "采集中断" : "本轮已跳过该平台";
          onStatus(`${FEEDS[id].label}：${reason}，${title}`);
          await retireWindow();
          await writeLog({ platform: id, status: "failed", title, reason, url: FEEDS[id].homeUrl() });
          onChange();
          if (interrupted) break;
        }
      }
    } catch (e) {
      interrupted ||= String(e?.message || e);
    }

    // 采集异常和同步收尾分开处理。保留原来的停止信号和后台模式，收尾后才释放工作页。
    try {
      await finishQueue(cfg.quiet);
    } finally {
      clearInterval(keepAlive);
      await send({ type: "inkstream:batch-close" });
      let msg = "已停止";
      if (!stopped && interrupted) {
        msg = scheduled.size ? `采集中断（${interrupted}）` : interrupted;
      } else if (!stopped) {
        const short = active.reduce((n, id) => n + Math.max(0, progress.targets[id] - (progress.counts[id] || 0)), 0);
        msg = short ? `本轮结束，还差 ${short} 条，原因见「采集结果」` : "本次已采够";
      }
      if (progress.pushed) msg += `，已存草稿 ${progress.pushed} 条`;
      if (progress.published) msg += `，已发布 ${progress.published} 条`;
      if (progress.pushFailed) msg += `，${progress.pushFailed} 条同步未完成，请查看采集结果`;
      if (progress.waiting) msg += `，${progress.waiting} 条待处理`;
      if (receiptWriteFailed) msg += "。部分同步结果未能写入本页，请查看推送记录";
      await finishRun(msg);
    }
  })();

  return {
    batchId,
    progress,
    ready: initialLive,
    close() { stopBatch("inkstream:batch-close"); },
    stop() { stopBatch("inkstream:batch-stop"); }
  };
}
