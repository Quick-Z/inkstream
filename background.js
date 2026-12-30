/**
 * 墨川 — background service worker
 *
 * 推送任务在后台跑，状态写进 chrome.storage.local：
 * 编辑器页面刷新、关掉再打开，任务都还在，进度也能接着看。
 */

import { labelFor, fractionFor, receiptFields, platformResultLabel, canRetryPlatform, JOB_FRESH_MS } from "./shared/job.js";
import { loadPushHistory, recordPushJob, unverifiedTargets } from "./shared/push-history.js";
import { collectUrl, collectableInfo } from "./shared/collect-entry.js";
import { platformOf } from "./shared/platforms.js";
import { sourceLink } from "./shared/single-sites.js";
import { IS_STORE } from "./shared/edition.js";
/* @dev-only：Agent 连接、批量任务和下载到本地 */
import {
  mediaCandidates,
  fetchBinary,
  MAX_VIDEO_BYTES
} from "./shared/collect-core.js";
import { initAgentLink } from "./shared/agent-link.js";
import { agentStopJob } from "./shared/agent-tasks.js";
import { connectBatchWorkPage, handleBatchMessage, openBatchDraft } from "./shared/batch-worker.js";
import { initBatchSchedule } from "./shared/batch-schedule.js";
import { LIVE_KEY, normalizeConfig } from "./shared/batch-config.js";
import { openQuietTab, QuietTabSetupError, retryTabEdit } from "./shared/quiet-tabs.js";
import { initOperationsSchedule } from "./shared/operations-schedule.js";
import { resolveBatchTarget } from "./shared/batch-sync.js";
import { acquireMediaReferer, releaseMediaReferer, clearMediaReferer } from "./shared/media-referer.js";
import { makeZip } from "./shared/zip.js";
/* @end-dev-only */
import { isFromExtensionPage, isFromContentScript, armPageAdapter, safeNavigateUrl, clampWaitMs, cleanProgressInfo } from "./shared/msg-guard.js";
import { /* @dev-only */ checkForUpdate, /* @end-dev-only */ paintActionBadge } from "./shared/update-check.js";
import { loadAutoPublishMap, autoPublishOn } from "./shared/auto-publish.js";
import { platformPayload } from "./shared/platform-edits.js";
import { initContentPlanAlarms } from "./shared/content-plan-alarms.js";
import { loadVideoDraftFile, chunkRanges, bytesToBase64, VIDEO_MAX_BYTES } from "./shared/video-draft.js";

const JOB_KEY = "inkstream:job";
const PAYLOAD_KEY = "inkstream:job-payload";
const ALARM = "inkstream-job";
/* @dev-only */
// 加载式安装的扩展不会自动升级，只能自己每天问一次 GitHub 的版本号（结果缓存在 storage）
const UPDATE_ALARM = "inkstream-update-check";
/* @end-dev-only */
// 推送结果角标到 isJobFresh 过期（30 分钟）时自己撤掉，不用等下一次检查更新
const BADGE_ALARM = "inkstream-badge-expire";
// 4：与旧版主世界适配器隔离，和 content/bridge.js 的 PROTOCOL 一致。
const PROTOCOL = 4;

const tabProtocols = new Map();

chrome.tabs.onRemoved.addListener((tabId) => tabProtocols.delete(tabId));

const PLATFORMS = {
  wechat: { name: "微信公众号", start: "https://mp.weixin.qq.com/" },
  juejin: { name: "稀土掘金", start: "https://juejin.cn/editor/drafts/new?v=2" },
  segmentfault: { name: "思否", start: "https://segmentfault.com/write" },
  csdn: { name: "CSDN", start: "https://editor.csdn.net/md/" },
  // 博客园：推「文章」而不是「随笔」；填好后停在编辑页，由用户自己确认保存/发布
  cnblogs: { name: "博客园", start: "https://i.cnblogs.com/articles/edit" },
  cto51: { name: "51CTO", start: "https://blog.51cto.com/blogger/publish?old=1&newBloger=1" },
  zhihu: { name: "知乎", start: "https://zhuanlan.zhihu.com/write" },
  toutiao: { name: "头条号", start: "https://mp.toutiao.com/profile_v4/graphic/publish" },
  smzdm: { name: "什么值得买", start: "https://post.smzdm.com/tougao/" },
  // 图文（图片消息）：入口先落在公众号首页拿 token，再由适配器跳到贴图编辑器
  wechat_photo: { name: "公众号贴图", start: "https://mp.weixin.qq.com/" },
  juejin_pin: { name: "掘金沸点", start: "https://juejin.cn/pins/new" },
  xhs: { name: "小红书", start: "https://creator.xiaohongshu.com/publish/publish" },
  // 长文：小红书写长文（target=article 会直接停在「写长文」标签上）
  xhs_article: {
    name: "小红书写长文",
    start: "https://creator.xiaohongshu.com/publish/publish?target=article"
  },
  // 观猹：社区页提供「长文编辑」和「发布动态」两个入口
  watcha: { name: "观猹", start: "https://watcha.cn/square/discuss" },
  // 海外四站：Instagram 没有草稿箱，只填到分享前；X 存 Unsent posts；Facebook 交给它自己的草稿提示；Reddit 存草稿（草稿不带图片）
  instagram: { name: "Instagram", start: "https://www.instagram.com/" },
  x: { name: "X", start: "https://x.com/compose/post" },
  facebook: { name: "Facebook", start: "https://www.facebook.com/" },
  reddit: { name: "Reddit", start: "https://www.reddit.com/submit" },
  // 视频发布（kind: "video"）：视频文件不放在载荷里，推之前分块送进页面（见 sendVideoToTab）
  xhs_video: { name: "小红书视频", start: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video", video: true },
  // 公众号视频消息：和贴图一样先落在首页拿 token，再由适配器跳到视频消息编辑器
  wechat_video: { name: "公众号视频", start: "https://mp.weixin.qq.com/", video: true },
  douyin_video: { name: "抖音", start: "https://creator.douyin.com/creator-micro/content/upload", video: true },
  bilibili_video: { name: "B 站", start: "https://member.bilibili.com/platform/upload/video/frame", video: true },
  tiktok_video: { name: "TikTok", start: "https://www.tiktok.com/tiktokstudio/upload?from=webapp", video: true },
  instagram_video: { name: "Instagram Reels", start: "https://www.instagram.com/", video: true },
  // youtube.com/upload 会跳到工作室并直接打开上传框
  youtube_video: { name: "YouTube", start: "https://www.youtube.com/upload", video: true }
};

let job = null;
let running = false;
let persistTimer = null;
// 任务多久没有进展就当它已经僵死（worker 被回收后常见）
const ZOMBIE_MS = 90 * 1000;
// 正在跑的那个平台：取消、超时、看门狗都靠它让页面停手（见 createPushControl）
let activePush = null;
// startJob 刚收到的载荷先留在内存里：runJob 直接用它，不去读可能还没写完的存储
let pendingPayload = null;
// 正在跑的平台多久没有任何进度就让它停手（只是兜底：bridge 自己「5 分钟没进度」就会超时）
const STALL_MS = 10 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* 启动与入口                                                          */
/* ------------------------------------------------------------------ */

initContentPlanAlarms();

chrome.runtime.onInstalled.addListener((details) => {
  // 首次安装直接打开主页；更新后不弹任何页面
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("app/index.html") });
  }
  /* @dev-only */
  // 装好、更新完都排一次检查更新：先等一会儿，别和首屏抢带宽
  scheduleUpdateCheck(1);
  checkForUpdate().catch(() => {});
  /* @end-dev-only */
});

/* @dev-only */
chrome.runtime.onStartup.addListener(() => scheduleUpdateCheck(1));

function scheduleUpdateCheck(delayInMinutes = 1) {
  try {
    chrome.alarms.create(UPDATE_ALARM, { delayInMinutes, periodInMinutes: 720 });
  } catch (e) {
    /* alarm 排不上就靠打开页面时的那次检查 */
  }
}

/** SW 每次被唤醒都会跑一遍，这里只在闹钟丢了的情况下补一个，别每次重启都重置倒计时 */
async function ensureUpdateAlarm() {
  try {
    if (await chrome.alarms.get(UPDATE_ALARM)) return;
    scheduleUpdateCheck(3);
  } catch (e) {
    /* ignore */
  }
}

/* @end-dev-only */

// S9：manifest 设了 default_popup，chrome.action.onClicked 永远不会触发，原来那段「图标点击找本窗口的
// app/ 页面」是死代码，已删掉；工具栏图标的行为全在 app/popup.html。

/* ------------------------------------------------------------------ */
/* 任务状态                                                            */
/* ------------------------------------------------------------------ */

async function ensureJob() {
  if (job) return job;
  const stored = await chrome.storage.local.get(JOB_KEY);
  // 读的这段时间里 startJob 可能已经建好新任务：别拿存储里的旧任务把它盖掉
  if (!job) job = stored[JOB_KEY] || null;
  return job;
}

async function persistJob() {
  if (!job) return;
  // 平台结束或用户停止时马上写入，撤销旧进度的延时写入，避免它在切换任务后再广播。
  clearTimeout(persistTimer);
  persistTimer = null;
  const current = job;
  await chrome.storage.local.set({ [JOB_KEY]: current });
  noteJobState(current);
}

/**
 * U6：任务一结束就把回执记进本地推送记录（shared/push-history.js），并给工具栏图标打角标；
 * 新任务开跑时清掉角标。同一个任务同一种结局只记一次。
 */
let lastNotedJob = "";
function noteJobState(j) {
  if (!j || !j.id) return;
  const key = `${j.id}:${j.status}:${j.finishedAt || 0}`;
  if (key === lastNotedJob) return;
  lastNotedJob = key;
  try {
    // 工具栏角标只由 paintActionBadge 画（P1-2）：推送结果优先，没结果时恢复更新红点。
    // 新任务开始时角标先清掉，让更新红点回来；结束时换成本次结果。
    paintActionBadge().catch(() => {});
    if (j.status === "running") {
      chrome.alarms.clear(BADGE_ALARM);
      return;
    }
    if (!j.finishedAt) return;
    scheduleBadgeExpiry(j);
    recordPushJob(j).catch(() => {});
  } catch (e) {
    /* 角标 / 记录失败不影响推送 */
  }
}

/**
 * 结果角标只该挂到 isJobFresh 过期为止。没有新事件时角标不会自己重画，
 * 这里排一个一次性闹钟，到点把 ✓ / ! 撤掉（有新版就换回更新红点）。
 */
function scheduleBadgeExpiry(j) {
  try {
    const leftMs = j.finishedAt + JOB_FRESH_MS - Date.now();
    chrome.alarms.create(BADGE_ALARM, { delayInMinutes: Math.max(0.5, leftMs / 60000 + 0.5) });
  } catch (e) {
    /* alarm 排不上就等下一次 paintActionBadge */
  }
}

function emitJob() {
  chrome.runtime.sendMessage({ type: "inkstream:job", job }).catch(() => {});
}

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistJob().then(emitJob);
  }, 500);
}

/** 任务记下推的是哪篇：U5 的弹窗据此只显示本文稿的任务 */
function jobDocMeta(doc, payload) {
  const src = doc && typeof doc === "object" ? doc : {};
  const title = String(src.title || (payload && payload.title) || "").slice(0, 120);
  return {
    id: src.id != null ? String(src.id).slice(0, 80) : "",
    kind: src.kind === "photo" || src.kind === "article" || src.kind === "video" ? src.kind : "",
    ...(src.kind === "video" && src.videoId ? { videoId: String(src.videoId).slice(0, 80) } : {}),
    title
  };
}

/**
 * 只重试一部分平台（U7）：从上一个任务里把没在这次名单里的平台原样带过来（carried），
 * 结果页仍能看到它们，runJob 会跳过它们。
 */
function carriedPlatforms(prev, ids) {
  if (!prev || !Array.isArray(prev.platforms)) return [];
  return prev.platforms
    .filter((p) => !ids.includes(p.id))
    .map((p) => ({ ...p, carried: true, carriedFrom: p.carriedFrom || prev.id }));
}

function markInterrupted(p) {
  if (p.status === "running") {
    abortTab(p.tabId, "推送中断");
    p.status = "error";
    p.interrupted = p.uncertain = true;
    p.label = "结果待核实";
    p.message = "推送途中后台中断，请先到平台核对作品和草稿，避免重复推送";
    p.fraction = 1;
    p.seconds = Math.round((Date.now() - (p.startedAt || Date.now())) / 1000);
  } else if (p.status === "queued") {
    p.label = "未开始";
    p.message = "任务中断，这个平台没有推送";
  }
}

async function startJob(platformIds, payload, opts = {}) {
  const ids = [...new Set((Array.isArray(platformIds) ? platformIds : []).filter((id) => PLATFORMS[id]))];
  if (!ids.length) return { ok: false, error: "没有可推送的平台" };
  if (!payload || typeof payload !== "object") return { ok: false, error: "没有拿到要推送的内容" };
  const doc = jobDocMeta(opts.doc, payload);
  const requestId = typeof opts.doc?.requestId === "string" ? opts.doc.requestId.slice(0, 80) : "";
  const [, history] = await Promise.all([ensureJob(), loadPushHistory()]);
  // 编辑器没收到「任务已启动」时会重发同一条消息。即使任务已结束，也只交回那一次的结果。
  if (requestId && job?.requestId === requestId) return { ok: true, job, adopted: job.status === "running" };
  if (job && job.status === "running") {
    // 上一次任务可能因为 worker 被回收而僵在这里：只有真的还在跑才拦
    const beat = job.updatedAt || job.startedAt || 0;
    const zombie = !running && Date.now() - beat > ZOMBIE_MS;
    if (!zombie) return { ok: false, error: "已有推送任务在进行中" };
    job.status = "stopped";
    job.finishedAt = Date.now();
    job.platforms.forEach(markInterrupted);
    persistJob().then(emitJob).catch(() => {});
  }
  // 只接受针对该平台、该轮回执的手动核对。翻页、旧面板或不同窗口的「重试」不能绕过。
  const unresolved = unverifiedTargets(doc, ids, history, job);
  const verified = opts.doc?.verified;
  if (ids.some((id) => verified?.[id] !== unresolved.find((target) => target.id === id)?.jobId)) {
    return { ok: false, error: "上一次推送结果待核实，请先去平台核对，再从推送面板手动重推" };
  }
  // R1：上一个任务被停止 / 超时后，它的最后一个平台可能还在收尾（running 仍为 true）。
  // 新任务照样建，先让旧页面停手；runJob 这时会被 running 挡回，旧循环退出后 finally 里补跑。
  if (activePush && (!job || activePush.jobId !== job.id || job.status !== "running")) {
    activePush.cancel("任务已停止");
  }
  // 只重试失败的平台（U7）：retryOf 指向刚结束的那个任务时，把其余平台的回执带过来
  const prev = opts.retryOf && job && job.id === opts.retryOf && job.status !== "running" ? job : null;
  if (opts.retryOf && (!prev || prev.doc?.id !== doc.id || prev.doc?.kind !== doc.kind || prev.doc?.videoId !== doc.videoId ||
      ids.some((id) => !canRetryPlatform(prev.platforms.find((p) => p.id === id))))) {
    return { ok: false, error: "推送记录已变化或包含不能直接重试的平台，请重新查看回执" };
  }
  const carried = carriedPlatforms(prev, ids);
  const queued = ids.map((id) => ({
    id,
    status: "queued",
    label: "排队中",
    fraction: 0,
    seconds: 0
  }));
  // 保持上一次的平台顺序，新加的平台排在后面
  const order = prev ? prev.platforms.map((p) => p.id) : [];
  const rank = (id) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length + ids.indexOf(id) : i;
  };
  const platforms = [...carried, ...queued].sort((a, b) => rank(a.id) - rank(b.id));
  const id = crypto.randomUUID();
  job = {
    id,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    finishedAt: null,
    status: "running",
    index: 0,
    doc,
    requestId,
    retryOf: prev ? prev.id : null,
    platforms
  };
  /* @dev-only */
  if (payload.batch === true) job.batchToken = payload.batchToken;
  /* @end-dev-only */
  pendingPayload = { jobId: id, payload };
  await chrome.storage.local.set({ [JOB_KEY]: job, [PAYLOAD_KEY]: payload });
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  emitJob();
  runJob();
  return { ok: true, job };
}

/**
 * 取消推送（U2 的「停止」发 inkstream:cancel-job）。
 * 只改任务状态不够：正在跑的平台要让页面停手（R8），runJob 的旧循环也要立刻退出（R1）。
 */
async function cancelJob(reason = "手动停止" /* @dev-only */, batchToken /* @end-dev-only */) {
  await ensureJob();
  /* @dev-only */
  if (batchToken && (job?.batchToken !== batchToken || job.status !== "running")) return { ok: true };
  /* @end-dev-only */
  if (!job || job.status !== "running") {
    if (activePush) activePush.cancel(reason);
    return { ok: true, job };
  }
  job.status = "stopped";
  job.finishedAt = Date.now();
  job.updatedAt = Date.now();
  job.platforms.forEach((p) => {
    if (p.status === "running") {
      p.status = "error";
      p.label = "已停止";
      p.message = "已停止推送，有的平台会自动存草稿，请到草稿箱确认";
      /* @dev-only */
      if (job.batchToken) p.message = "已停止同步，已提交的操作无法撤回，请到平台确认结果";
      /* @end-dev-only */
      if (["save", "publish"].includes(p.stage) || (!activePush && p.tabId != null)) {
        p.uncertain = true;
        p.label = "结果待核实";
        p.message = "已停止推送，平台可能已收到提交，请先核对作品和草稿";
      }
      p.aborted = true;
      // SW 重启过的话内存里没有 activePush，按记下的标签页直接通知
      if (p.tabId != null && (!activePush || activePush.tabId !== p.tabId)) abortTab(p.tabId, reason);
    } else if (p.status === "queued") {
      p.label = "未开始";
      p.message = "任务已停止，这个平台没有推";
    }
  });
  if (activePush && activePush.jobId === job.id) activePush.cancel(reason);
  pendingPayload = null;
  await persistJob();
  emitJob();
  chrome.alarms.clear(ALARM);
  if (!running) chrome.storage.local.remove(PAYLOAD_KEY);
  return { ok: true, job };
}

/** 通知某个标签页里的适配器停手（bridge 转给主世界，适配器不再点任何按钮） */
function abortTab(tabId, reason) {
  if (tabId == null) return;
  try {
    chrome.tabs.sendMessage(tabId, { type: "inkstream:abort", reason: String(reason || "已停止") }).catch(() => {});
  } catch (e) {
    /* 标签页可能已经关了 */
  }
}

/**
 * 一个平台一次推送的控制柄。cancel() 之后：
 * 1. 通知这个标签页停手（R8）；
 * 2. pushToPlatform 立刻以 { ok:false, aborted:true } 返回，不再发新的 run / 跳转。
 */
function createPushControl(jobId, platformId) {
  let resolveCancel = null;
  const ctl = {
    jobId,
    platformId,
    tabId: null,
    cancelled: "",
    whenCancelled: new Promise((r) => (resolveCancel = r)),
    cancel(reason, timeout = false) {
      if (ctl.cancelled) return;
      ctl.cancelled = String(reason || "已停止");
      abortTab(ctl.tabId, ctl.cancelled);
      resolveCancel({ ok: false, aborted: true, timeout: timeout && !!ctl.inFlight, error: ctl.cancelled });
    }
  };
  return ctl;
}

function handleProgress(platformId, rawInfo, tabId) {
  if (!job || job.status !== "running") return;
  const p = job.platforms.find((x) => x.id === platformId && x.status === "running");
  if (!p) return;
  // S1：只认这个平台正在用的那个标签页报上来的进度。别的平台页、被停掉的旧标签页伪造 / 残留的进度一律丢掉
  if (tabId == null || p.tabId == null || p.tabId !== tabId) return;
  const info = cleanProgressInfo(rawInfo);
  if (info?.stage) p.stage = info.stage;
  p.label = labelFor(info);
  // 只前不后：平台来回切阶段（图 → 文）时进度条不会往回缩
  p.fraction = Math.max(p.fraction || 0, fractionFor(info));
  p.seconds = Math.round((Date.now() - (p.startedAt || Date.now())) / 1000);
  job.updatedAt = Date.now();
  schedulePersist();
}

/* ------------------------------------------------------------------ */
/* 任务执行                                                            */
/* ------------------------------------------------------------------ */

async function runJob() {
  if (running) return;
  running = true;
  // R1：这一轮只认开跑时的那个任务。期间被停止、被新任务替换（job !== current）都立刻收手，
  // 不能把旧载荷推进新任务、也不能动新任务的 index / 状态 / 载荷
  let current = null;
  const live = () => !!current && job === current && current.status === "running";
  const save = async () => {
    if (job !== current) return;
    await persistJob();
    emitJob();
  };
  try {
    await ensureJob();
    current = job;
    if (!live()) return;

    let payload = null;
    if (pendingPayload && pendingPayload.jobId === current.id) {
      payload = pendingPayload.payload;
    } else {
      const stored = await chrome.storage.local.get(PAYLOAD_KEY);
      payload = stored[PAYLOAD_KEY];
    }
    if (!live()) return;
    if (!payload) {
      current.platforms.forEach(markInterrupted);
      current.status = "error";
      current.finishedAt = Date.now();
      await save();
      return;
    }

    // 自动发布开关在任务开始时读一次：每个平台单独判断，关着就永远只存草稿
    const autoPublishMap = await loadAutoPublishMap();

    while (live() && current.index < current.platforms.length) {
      const p = current.platforms[current.index];
      // 已经有结果的（含 U7 重试时带过来的 carried）直接跳过
      if (p.carried || (p.status !== "queued" && p.status !== "running")) {
        current.index += 1;
        continue;
      }
      // R3：开跑时就是 running，说明上一轮（service worker 被回收前）推到一半。
      // 不自动重推（会出重复草稿），标成中断、请用户去草稿箱确认，需要时再单独重试
      if (p.status === "running") {
        markInterrupted(p);
        current.index += 1;
        current.updatedAt = Date.now();
        await save();
        continue;
      }
      p.status = "running";
      p.label = "打开页面";
      p.fraction = 0;
      p.seconds = 0;
      p.startedAt = Date.now();
      p.attempt = (p.attempt || 0) + 1;
      p.tabId = null;
      current.updatedAt = Date.now();
      await save();
      if (!live()) break;

      const ctl = createPushControl(current.id, p.id);
      activePush = ctl;
      let res;
      try {
        const per = platformPayload(payload, p.id);
        // 本机开关始终必需。手动推送面板确认的范围只能收窄，准备期间新打开的开关留给下次。
        per.autoPublish = autoPublishOn(autoPublishMap, p.id) &&
          (!Object.hasOwn(payload, "publishScope") || (Array.isArray(payload.publishScope) && payload.publishScope.includes(p.id)));
        delete per.publishScope;
        /* @dev-only */
        if (payload.batch === true) {
          Object.assign(per, await resolveBatchTarget(payload.batchToken, current.doc, p.id, per));
          delete per.batchToken;
          if (!live()) break;
        }
        /* @end-dev-only */
        res = await pushToPlatform(
          p.id,
          per,
          (patch) => {
            if (!live()) return;
            Object.assign(p, patch);
            save();
          },
          ctl
        );
      } catch (e) {
        res = { ok: false, error: String((e && e.message) || e) };
      } finally {
        if (activePush === ctl) activePush = null;
      }

      if (!live()) break; // 期间被取消，或者已经换成了新任务
      Object.assign(p, receiptFields(res));
      p.status = res?.ok === true && !p.needsInfo && !p.uncertain ? "done" : "error";
      p.fraction = 1;
      p.seconds = Math.round((Date.now() - p.startedAt) / 1000);
      p.message = res?.error || res?.message || (p.uncertain ? "未收到明确回执，请去平台核对" : res?.ok ? "" : "写入失败");
      p.label = platformResultLabel(p);
      if (res && res.aborted) p.aborted = true;
      if (p.stale && res && res.ok) {
        p.message += "；页面脚本为旧版，重新加载插件后才有进度";
      }
      current.index += 1;
      current.updatedAt = Date.now();
      await save();
    }

    if (live()) {
      current.status = "done";
      current.finishedAt = Date.now();
      await save();
    }
    // 载荷只在没被新任务替换时才删：新任务已经把自己的载荷写进同一个键了
    if (job === current) {
      chrome.storage.local.remove(PAYLOAD_KEY);
      if (pendingPayload && pendingPayload.jobId === current.id) pendingPayload = null;
    }
  } finally {
    running = false;
    if (pendingPayload && current && pendingPayload.jobId === current.id && job === current && current.status !== "running") {
      pendingPayload = null;
    }
    // 这一轮刚收尾时又来了新任务：它启动时 runJob 被 running 挡住直接返回了，
    // 这里补跑一次，否则新任务会一直停在「排队中」
    if (job && job.status === "running") setTimeout(() => runJob(), 300);
    else chrome.alarms.clear(ALARM);
  }
}

async function pingProtocol(tabId) {
  try {
    const res = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: "inkstream:ping" }),
      sleep(2500).then(() => null)
    ]);
    return !!res && res.protocol === PROTOCOL;
  } catch (e) {
    return false;
  }
}

/**
 * 兜底注入：清单里的内容脚本偶尔不会跑起来（页面重写过 document、
 * 插件重载后旧标签页失联等）。这里主动补一次，脚本自己带幂等保护。
 */
async function ensurePageScripts(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/adapter.js"],
      world: "MAIN"
    });
  } catch (e) {
    /* 页面可能暂时不可注入，后面还会重试 */
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/bridge.js"]
    });
  } catch (e) {
    /* ignore */
  }
  await sleep(400);
}

async function waitForProtocol(tabId, timeout = 2500) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (tabProtocols.get(tabId) === PROTOCOL) return true;
    await sleep(150);
  }
  return tabProtocols.get(tabId) === PROTOCOL;
}

/**
 * 推一个平台。ctl（createPushControl）被 cancel 时立刻返回 { ok:false, aborted:true }，
 * 页面那边由 abortTab 通知停手；没成功（超时、没响应、页面报错）也补发一次停手通知，
 * 免得我们报了失败，页面却在后台接着写完并点保存（R8）。
 */
async function pushToPlatform(platformId, payload, onInfo, ctl = null) {
  const steps = pushSteps(platformId, payload, onInfo, ctl).catch((e) => ({
    ok: false,
    error: String((e && e.message) || e)
  }));
  const res = ctl ? await Promise.race([steps, ctl.whenCancelled]) : await steps;
  if (ctl && !ctl.cancelled && ctl.tabId != null && (!res || !res.ok)) {
    abortTab(ctl.tabId, "推送失败或超时");
  }
  return res;
}

function isSmzdmEditor(url) {
  return /^https:\/\/post\.smzdm\.com\/(?:edit|api\/edit_new)\/[\w-]+\/?(?:[?#].*)?$/.test(url || "");
}

async function pushSteps(platformId, payload, onInfo, ctl) {
  const platform = PLATFORMS[platformId];
  if (!platform) return { ok: false, error: "未知平台：" + platformId };

  let tab;
  /* @dev-only */
  if (payload.batch === true && payload.batchRunId) {
    tab = await openBatchDraft(payload.batchRunId, platform.start);
    delete payload.batchRunId;
  }
  /* @end-dev-only */
  if (!tab) tab = await retryTabEdit(() => chrome.tabs.create({ url: platform.start, active: true }));
  // 自动发布要靠页面里的按钮走完最后一步：把窗口也带到前台，避免后台标签页被节流 / 按钮不响应
  if (payload.autoPublish && tab.windowId != null /* @dev-only */ && !payload.batch /* @end-dev-only */) {
    chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
  // R3：记下这个平台用的标签页，SW 重启后取消也能找到它
  if (ctl) {
    ctl.tabId = tab.id;
    if (onInfo) onInfo({ tabId: tab.id });
  }
  await waitForTabComplete(tab.id, 45000);

  // B 站未登录时可能跳到通行证页。在补注入脚本和传送视频前先确认仍在创作中心。
  if (platformId === "bilibili_video") {
    const { url } = await chrome.tabs.get(tab.id);
    const target = safeNavigateUrl(platformId, url);
    if (!target || new URL(target).pathname !== new URL(platform.start).pathname) {
      const loginRequired = /^https:\/\/passport\.bilibili\.com\/|\/login\b/i.test(url || "");
      return { ok: false, loginRequired, error: loginRequired ? "请先登录 B 站，再回来重推" : "未能打开 B 站视频投稿页，视频未传送" };
    }
  }

  let fresh = await waitForProtocol(tab.id, 1200);
  if (!fresh) {
    await ensurePageScripts(tab.id);
    fresh = await waitForProtocol(tab.id, 2000);
  }
  if (!fresh) fresh = await pingProtocol(tab.id);
  if (!fresh && onInfo) {
    onInfo({ label: "脚本为旧版，看不到进度", stale: true });
  }

  let attempts = 0;
  // 跳转前后是两份页面脚本：把每一轮带回来的点击回执拼起来（例如什么值得买先点入口、再进编辑器）
  const clicked = [];
  let sawReceipt = false;
  let adapterVersion = null;
  const withClicks = (res) => {
    if (!res || typeof res !== "object") return res;
    if (res.adapterVersion) adapterVersion = res.adapterVersion;
    else if (adapterVersion) res.adapterVersion = adapterVersion;
    if (Array.isArray(res.clicked)) {
      sawReceipt = true;
      clicked.push(...res.clicked);
    }
    if (sawReceipt) res.clicked = clicked.slice();
    return res;
  };
  while (attempts < 5) {
    attempts += 1;
    if (ctl && ctl.cancelled) return { ok: false, aborted: true, error: ctl.cancelled };
    // 创建草稿只能点一次。旧脚本返回 pendingNavigation、新稿地址被重定向时也不能重入投稿首页。
    if (platformId === "smzdm" && attempts > 1) {
      const landed = await chrome.tabs.get(tab.id);
      if (attempts > 2 || !isSmzdmEditor(landed.url)) {
        return withClicks({ ok: false, uncertain: true, error: "未进入什么值得买的新稿编辑页，请核对「我的草稿」，墨川没有重复创建" });
      }
    }
    // 视频：每次进新页面（跳转后中继是新的）都要先把文件送进去
    if (payload.kind === "video" && platform.video) {
      const sent = await sendVideoToTab(tab.id, { ...payload, platformId }, onInfo, ctl);
      if (!sent.ok) return { ok: false, aborted: !!sent.aborted, loginRequired: !!sent.loginRequired, error: sent.error };
    }
    const res = withClicks(await sendToTabWithRetry(tab.id, { type: "inkstream:run", platformId, payload }, ctl));
    if (!res) return { ok: false, error: "没有连上页面脚本，推送指令未发出" };
    if (res.ok || res.error) return res;
    if (ctl && ctl.cancelled) return { ok: false, aborted: true, error: ctl.cancelled };
    if (res.navigate) {
      // S1：只许跳到这个平台自己的 https 域名，页面给的其它地址（扩展页、别的站）一律不跟
      const target = safeNavigateUrl(platformId, res.navigate);
      if (!target || (platformId === "smzdm" && (attempts !== 1 || !isSmzdmEditor(target)))) {
        return withClicks({ ok: false, error: "页面要求跳转到不认识的地址，墨川没有跟随" });
      }
      await retryTabEdit(() => chrome.tabs.update(tab.id, { url: target }));
      await waitForTabComplete(tab.id, 60000);
      continue;
    }
    if (res.pendingNavigation) {
      await sleep(clampWaitMs(res.waitMs));
      await waitForTabComplete(tab.id, 60000);
      continue;
    }
    return { ...res, ok: false, uncertain: true, error: "未收到明确的推送回执，请去平台核对" };
  }
  return { ok: false, error: "页面流程超过重试次数" };
}

/**
 * 把视频草稿分块送进标签页里的中继（content/bridge.js 拼回文件）。
 * 中继已经有这一份（同一页面重试）就不再送。token 每个任务一个，载荷里只带 token 和文件信息。
 */
async function sendVideoToTab(tabId, payload, onInfo, ctl) {
  const info = payload.video || {};
  const token = String(info.token || "");
  if (!token) return { ok: false, error: "推送内容里没有视频" };
  const ask = async (msg, timeout = 20000) => {
    try {
      return await Promise.race([chrome.tabs.sendMessage(tabId, msg), sleep(timeout).then(() => null)]);
    } catch (e) {
      return null;
    }
  };
  // 中继可能还没起来：等一会儿
  let has = null;
  for (let i = 0; i < 20 && !has; i++) {
    if (ctl && ctl.cancelled) return { ok: false, aborted: true, error: ctl.cancelled };
    has = await ask({ type: "inkstream:video-has", token }, 3000);
    if (!has) {
      if (i === 3) await ensurePageScripts(tabId);
      await sleep(700);
    }
  }
  if (!has) {
    // 没登录时常被带到登录页（YouTube 去 accounts.google.com，那里没有墨川的脚本）
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const url = String((tab && tab.url) || "");
    if (/accounts\.google\.com|\/login\b|\/signin\b|passport\./i.test(url)) {
      const name = (PLATFORMS[payload.platformId] || {}).name || "这个平台";
      return { ok: false, loginRequired: true, error: `${name} 还没登录，请先在这个浏览器里登录，再回来重推` };
    }
    return { ok: false, error: "页面里的中继脚本没有响应，视频没送进去" };
  }
  if (has.has) return { ok: true };

  let blob = null;
  try {
    blob = await loadVideoDraftFile(info.editId);
  } catch (e) {
    return { ok: false, error: "读不出本地保存的视频：" + String((e && e.message) || e) };
  }
  if (!blob) return { ok: false, error: "本地没有找到要发布的视频，回到视频页重新选一下" };
  if (blob.size > VIDEO_MAX_BYTES) return { ok: false, error: "视频超过 2GB，墨川一次推不了这么大的文件" };
  const ranges = chunkRanges(blob.size);
  for (const r of ranges) {
    if (ctl && ctl.cancelled) return { ok: false, aborted: true, error: ctl.cancelled };
    const bytes = new Uint8Array(await blob.slice(r.start, r.end).arrayBuffer());
    const res = await ask({
      type: "inkstream:video-chunk",
      token,
      index: r.index,
      total: ranges.length,
      name: info.name || "video.mp4",
      mime: info.type || blob.type || "video/mp4",
      data: bytesToBase64(bytes)
    }, 60000);
    if (!res || !res.ok) return { ok: false, error: (res && res.error) || "视频送进页面时断了，请重试" };
    if (onInfo) {
      const pct = Math.round(((r.index + 1) / ranges.length) * 100);
      onInfo({ label: `把视频交给页面 ${pct}%`, fraction: 0.02 + 0.08 * ((r.index + 1) / ranges.length) });
    }
  }
  return { ok: true };
}

/**
 * 发一轮 inkstream:run。S1：每次发之前先给主世界的适配器「上膛」（一次性密钥，见 shared/msg-guard.js），
 * 同一对密钥随消息交给 bridge；适配器回 unarmed（页面刚跳转、密钥没对上）就重新上膛再发。
 */
async function sendToTabWithRetry(tabId, message, ctl = null) {
  const deadline = Date.now() + 30000;
  let misses = 0;
  let unarmed = 0;
  let injected = false;
  // 适配器或 bridge 不在（没跑起来 / 页面刚换过）：连着两次够不着就补注入一次，两个脚本都自带幂等
  const miss = async () => {
    misses += 1;
    if (misses >= 2 && !injected) {
      injected = true;
      await ensurePageScripts(tabId);
    }
  };
  while (Date.now() < deadline) {
    if (ctl && ctl.cancelled) return null;
    const keys = await armPageAdapter(tabId);
    // 上膛要等一次 executeScript：这期间被取消的话，停手通知已经发过（适配器那时没在跑，会忽略），
    // 这里再不拦，run 就会照样发出去、页面从头写完并点保存（R8）
    if (ctl && ctl.cancelled) return null;
    if (!keys) {
      await miss();
      await sleep(700);
      continue;
    }
    if (message.platformId === "wechat_photo" && !(keys.version >= 40)) {
      return { ok: false, error: "公众号贴图页面脚本版本过旧，为避免漏图已停止。请重新加载墨川并刷新页面。" };
    }
    if (message.platformId === "watcha" && !(keys.version >= 41)) {
      return { ok: false, error: "观猹页面脚本版本过旧，请重新加载墨川。如果同时启用了多个版本，请只保留最新版后重试。" };
    }
    // 多图长文分段等待回执。接收端消失只能在第一次发送时重试，不能把查询失败当成稿件没送到。
    const ticket = ["zhihu", "segmentfault", "smzdm", "watcha"].includes(message.platformId) ? crypto.randomUUID() : null;
    if (ctl) ctl.inFlight = true;
    let res;
    try {
      res = await chrome.tabs.sendMessage(tabId, { ...message, ticket, keys: { req: keys.req, reply: keys.reply } });
    } catch (e) {
      if (/Receiving end does not exist/i.test(String(e?.message || e))) {
        if (ctl) ctl.inFlight = false;
        await miss();
        await sleep(700);
        continue;
      }
    }
    if (ticket) {
      // 即使第一个响应通道意外关闭，也只按本轮编号查结果。页面已经离开则保留待核实。
      while (!res || res.pendingTicket === ticket) {
        if (ctl?.cancelled) return null;
        res = await chrome.tabs.sendMessage(tabId, { type: "inkstream:read-receipt", ticket }).catch(() => null);
        if (!res || res.missing) { res = null; break; }
      }
    }
    if (ctl) ctl.inFlight = false;
    if (res?.unarmed && unarmed < 3) {
      unarmed += 1;
      await sleep(400);
      continue;
    }
    if (res) return { ...res, adapterVersion: res.adapterVersion || keys.version };
    const missing = { ok: false, uncertain: true, adapterVersion: keys.version, error: "未收到推送回执，未自动重试，请到平台核对作品和草稿" };
    /* @dev-only */
    if (message.payload?.batch && message.payload.autoPublish) {
      missing.error = "未收到发布回执，未自动重试，请到平台确认是否已经发布";
    }
    /* @end-dev-only */
    return missing;
  }
  return null;
}

function waitForTabComplete(tabId, timeout = 45000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") finish();
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeout);
    chrome.tabs
      .get(tabId)
      .then((t) => {
        if (t && t.status === "complete") setTimeout(finish, 500);
      })
      .catch(finish);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* 采集任务                                                            */
/* ------------------------------------------------------------------ */

const COLLECT_KEY = "inkstream:collect-job";
const COLLECT_ALARM = "inkstream-collect";
const COLLECT_STALE = 5 * 60 * 1000;

let collectJob = null;
let collectRunning = false;
let collectPersistTimer = null;
let collectKeepAlive = null;
// 当前这一轮采集：{ id, controller }。取消 / 卡死时 abort 掉它的下载，并立刻释放锁（R10）
let activeCollect = null;

async function ensureCollectJob() {
  if (collectJob) return collectJob;
  const stored = await chrome.storage.local.get(COLLECT_KEY);
  // R14：读的这段时间里状态可能已被恢复 / 新任务改写，别拿旧值覆盖
  if (!collectJob) collectJob = stored[COLLECT_KEY] || null;
  return collectJob;
}

/** 释放采集锁：停掉这一轮的下载、保活和闹钟。run 不是当前这一轮就什么都不做 */
function releaseCollect(run = activeCollect) {
  if (run && activeCollect !== run) return;
  if (activeCollect) {
    try {
      activeCollect.controller.abort();
    } catch (e) {
      /* ignore */
    }
  }
  activeCollect = null;
  collectRunning = false;
  // 终态会立即写入并广播，不能让上一次进度的定时器再刷新一次详情页。
  clearTimeout(collectPersistTimer);
  collectPersistTimer = null;
  stopCollectKeepAlive();
  chrome.alarms.clear(COLLECT_ALARM);
}

function emitCollect() {
  chrome.runtime.sendMessage({ type: "inkstream:collect-job", job: collectJob }).catch(() => {});
}

function persistCollect() {
  if (!collectJob) return;
  chrome.storage.local.set({ [COLLECT_KEY]: collectJob }).catch(() => {});
}

function collectPatch(patch) {
  if (!collectJob) return;
  Object.assign(collectJob, patch, { updatedAt: Date.now() });
  if (collectPersistTimer) return;
  collectPersistTimer = setTimeout(() => {
    collectPersistTimer = null;
    persistCollect();
    emitCollect();
  }, 300);
}

/** 采集期间每 20 秒碰一次扩展 API，别让 service worker 被回收 */
function startCollectKeepAlive() {
  stopCollectKeepAlive();
  collectKeepAlive = setInterval(() => {
    chrome.runtime.getPlatformInfo().catch(() => {});
  }, 20000);
}

function stopCollectKeepAlive() {
  if (collectKeepAlive) clearInterval(collectKeepAlive);
  collectKeepAlive = null;
}

async function startCollect(msg) {
  await collectRestore;
  if (collectRunning) {
    return { ok: false, error: "已有采集任务在进行中，等这次读完再试" };
  }
  const url = String(msg.url || "").trim();
  if (!url) return { ok: false, error: "没有拿到链接" };

  const info = collectableInfo(url);
  if (!info.collectable) return { ok: false, error: info.reason };
  collectJob = {
    id: Date.now().toString(36),
    url: IS_STORE ? sourceLink(url) : url,
    platform: info.platform ? info.platform.id : "",
    platformLabel: info.label || "",
    status: "running",
    step: "open",
    label: "打开页面",
    ratio: 0.02,
    error: "",
    needLogin: false,
    recordId: "",
    updated: false,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    finishedAt: null
  };
  const run = { id: collectJob.id, controller: new AbortController(), includeMedia: msg.includeMedia === true };
  activeCollect = run;
  collectRunning = true;
  await chrome.storage.local.set({ [COLLECT_KEY]: collectJob });
  emitCollect();
  chrome.alarms.create(COLLECT_ALARM, { periodInMinutes: 0.5 });
  startCollectKeepAlive();
  runCollectJob(url, msg.tabId || null, run);
  return { ok: true, job: collectJob };
}

async function runCollectJob(url, tabId, run) {
  // 只认自己这一轮：取消后用户马上又采了一条，旧的这一轮不能把结果、进度写到新任务上
  const mine = () => !!collectJob && collectJob.id === run.id;
  let res = null;
  try {
    res = await collectUrl(url, {
      tabId,
      includeMedia: run.includeMedia,
      signal: run.controller.signal,
      onProgress: (p) => {
        if (mine() && collectJob.status === "running") collectPatch(p);
      },
      shouldStop: () => run.controller.signal.aborted || !mine() || collectJob.status !== "running"
    });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }

  if (activeCollect !== run) return; // 已经被取消 / 判超时释放过了，后面的事交给新的那一轮

  if (mine() && collectJob.status === "running") {
    if (res && res.ok) {
      collectPatch({
        status: "done",
        step: "done",
        ratio: 1,
        label: "已存入素材库",
        recordId: res.recordId,
        title: res.record.title,
        imageCount: res.record.imageCount,
        videoCount: res.record.videoCount,
        platform: res.record.platform,
        platformLabel: res.record.platformLabel,
        updated: !!res.updated,
        finishedAt: Date.now()
      });
    } else {
      collectPatch({
        status: "error",
        step: "error",
        ratio: 1,
        label: res && res.needLogin ? "需要登录" : "采集失败",
        error: (res && res.error) || "没读到内容",
        needLogin: !!(res && res.needLogin),
        finishedAt: Date.now()
      });
    }
  }

  releaseCollect(run);
  persistCollect();
  emitCollect();
}

async function cancelCollect() {
  await collectRestore;
  await ensureCollectJob();
  if (collectJob && collectJob.status === "running") {
    collectJob.status = "stopped";
    collectJob.label = "已停止";
    collectJob.finishedAt = Date.now();
    collectJob.updatedAt = Date.now();
    // R10：立刻中断下载并解锁，不用等大视频下完才能再采
    releaseCollect();
    await chrome.storage.local.set({ [COLLECT_KEY]: collectJob });
    emitCollect();
  } else if (activeCollect) {
    releaseCollect();
  }
  return { ok: true };
}

/** service worker 被回收后，正在跑的采集其实已经断了 */
async function restoreCollect() {
  if (collectRunning) return;
  const stored = await chrome.storage.local.get(COLLECT_KEY);
  if (collectRunning) return;
  if (!collectJob) collectJob = stored[COLLECT_KEY] || null;
  if (collectJob && collectJob.status === "running") {
    collectJob.status = "error";
    collectJob.step = "error";
    collectJob.label = "采集中断";
    collectJob.error = "后台被浏览器回收，这次没采完，再点一次采集";
    collectJob.finishedAt = Date.now();
    await chrome.storage.local.set({ [COLLECT_KEY]: collectJob });
    // R14：已经打开的弹窗 / 素材库在等这条状态，改完要广播，不然要等 5 分钟的 stale 检查
    emitCollect();
  }
}

/** 采集卡住太久就别再等，标记中断（R10：不被 collectRunning 短路，卡死的下载也能被中断） */
async function checkCollectStale() {
  await collectRestore;
  await ensureCollectJob();
  if (!collectJob || collectJob.status !== "running") {
    if (!collectRunning) chrome.alarms.clear(COLLECT_ALARM);
    return;
  }
  const since = collectJob.updatedAt || collectJob.startedAt || 0;
  if (Date.now() - since < COLLECT_STALE) return;
  collectJob.status = "error";
  collectJob.step = "error";
  collectJob.label = "采集中断";
  collectJob.error = "这次采集太久没有进展，先停下来了，再点一次采集";
  collectJob.finishedAt = Date.now();
  releaseCollect();
  await chrome.storage.local.set({ [COLLECT_KEY]: collectJob });
  emitCollect();
}

/* ------------------------------------------------------------------ */
/* 页面内按钮（Instagram）                                              */
/* ------------------------------------------------------------------ */

const INLINE_SETTINGS_KEY = "inkstream:inline-platforms";
const INLINE_PLATFORMS = new Set(["instagram", "xhs", "x", "facebook", "reddit" /* @dev-only */, "feishu" /* @end-dev-only */]);
const INLINE_KEEPALIVE_MS = 20000;
// 设置页打开开关后补注入脚本用的标签页匹配
const INLINE_TAB_MATCHES = {
  instagram: ["https://www.instagram.com/*", "https://*.instagram.com/*"],
  xhs: ["https://www.xiaohongshu.com/*", "https://*.xiaohongshu.com/*"],
  x: ["https://x.com/*", "https://*.x.com/*", "https://twitter.com/*", "https://*.twitter.com/*"],
  facebook: [
    "https://www.facebook.com/*",
    "https://*.facebook.com/*",
    "https://m.facebook.com/*",
    "https://web.facebook.com/*"
  ],
  reddit: ["https://www.reddit.com/*", "https://*.reddit.com/*", "https://reddit.com/*"],
  /* @dev-only */ feishu: ["https://*.feishu.cn/*"] /* @end-dev-only */
};

const inlineQueue = [];
let inlineRunning = false;
let inlineSeq = 0;
let inlineKeepAlive = null;

function startInlineKeepAlive() {
  stopInlineKeepAlive();
  inlineKeepAlive = setInterval(() => {
    chrome.runtime.getPlatformInfo().catch(() => {});
  }, INLINE_KEEPALIVE_MS);
}

function stopInlineKeepAlive() {
  if (inlineKeepAlive) clearInterval(inlineKeepAlive);
  inlineKeepAlive = null;
}

async function inlineEnabled(platform) {
  try {
    const stored = await chrome.storage.local.get(INLINE_SETTINGS_KEY);
    const map = stored[INLINE_SETTINGS_KEY];
    return !!(map && map[platform] === true);
  } catch (e) {
    return false;
  }
}

/** 只收已经支持页面按钮的平台帖子地址，别的都当作伪造 */
function safeInlineUrl(raw) {
  let u = null;
  try {
    u = new URL(String(raw || ""));
  } catch (e) {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const info = collectableInfo(u.href);
  if (!info.platform || !INLINE_PLATFORMS.has(info.platform.id) || !info.collectable) return null;
  return {
    url: u.href.split("#")[0],
    platform: info.platform.id,
    label: info.label || info.platform.label || "网页"
  };
}

/* @dev-only：页面下载和压缩工具 */
function safeSegment(text, fallback = "instagram") {
  const clean = String(text || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/g, "")
    .slice(0, 40)
    .trim();
  return clean || fallback;
}

function shortcodeOf(url) {
  const m = String(url || "").match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
  return m ? m[1] : "";
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function extForBlob(blob, url, fallback = "jpg") {
  const type = String((blob && blob.type) || "").toLowerCase();
  if (/png/.test(type)) return "png";
  if (/gif/.test(type)) return "gif";
  if (/webp/.test(type)) return "webp";
  if (/heic/.test(type)) return "heic";
  if (/mp4/.test(type)) return "mp4";
  if (/quicktime/.test(type)) return "mov";
  if (/jpe?g/.test(type)) return "jpg";
  try {
    const ext = (new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1];
    if (ext && !/^\d+$/.test(ext)) return ext.toLowerCase();
  } catch (e) {
    /* ignore */
  }
  return fallback;
}

function downloadFolderFor(label) {
  return `墨川/${safeSegment(label || "网页", "网页")}`;
}

function inlineCaptionFile(record) {
  const title = String(record.title || "").trim();
  const text = String(record.text || "").trim();
  const body = [];
  if (title) body.push(title);
  if (text && (!title || !text.startsWith(title))) body.push(text);
  const meta = [];
  if (record.author) meta.push(`作者：${record.author}`);
  if (record.url) meta.push(`原帖：${record.url}`);
  if (record.publishedAt) meta.push(`发布时间：${record.publishedAt}`);
  meta.push(`保存时间：${new Date().toLocaleString("zh-CN")}`);
  return [body.join("\n\n"), meta.join("\n")].filter(Boolean).join("\n\n");
}

function startDownload(url, filename) {
  return new Promise((resolve, reject) => {
    try {
      chrome.downloads.download(
        { url, filename, conflictAction: "uniquify", saveAs: false },
        (id) => {
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message || String(err)));
          else if (id == null) reject(new Error("下载没有启动"));
          else resolve(id);
        }
      );
    } catch (e) {
      reject(e);
    }
  });
}

/* ------------------------------------------------------------------ */
/* offscreen：把 zip Blob 变成下载地址                                  */
/* ------------------------------------------------------------------ */

const OFFSCREEN_PATH = "app/offscreen.html";
const OFFSCREEN_CHANNEL = "inkstream-offscreen-download";
let offscreenReady = false;
let offscreenCreating = null;
let zipUrlSeq = 0;

async function hasOffscreenDocument() {
  try {
    if (!chrome.runtime.getContexts) return false;
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    return (contexts || []).some((c) => c.documentUrl === chrome.runtime.getURL(OFFSCREEN_PATH));
  } catch (e) {
    return false;
  }
}

async function pingOffscreen() {
  try {
    const pong = await chrome.runtime.sendMessage({ type: "inkstream:offscreen-ping" });
    return !!(pong && pong.ok);
  } catch (e) {
    return false;
  }
}

/** 确保 offscreen 页面在：MV3 的 service worker 里没有 URL.createObjectURL，只能借它生成 blob 地址 */
async function ensureOffscreen() {
  if (offscreenReady && await hasOffscreenDocument()) return true;
  if (!chrome.offscreen) return false;

  if (!(await hasOffscreenDocument()) && !offscreenCreating) {
    offscreenCreating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: ["BLOBS", "LOCAL_STORAGE"],
        justification: "生成下载地址、读取 AI 配置，并在隐藏页面继续后台批量采集和同步"
      })
      .catch(() => {
        /* 已经存在时创建会报错，下面继续 ping */
      });
  }
  if (offscreenCreating) {
    await offscreenCreating;
    offscreenCreating = null;
  }

  for (let i = 0; i < 20; i += 1) {
    if (await pingOffscreen()) {
      offscreenReady = true;
      return true;
    }
    await sleep(150);
  }
  return false;
}

async function loadBackgroundAIConfig() {
  if (!(await ensureOffscreen())) throw new Error("无法读取 AI 配置，请重新打开浏览器");
  return chrome.runtime.sendMessage({ type: "inkstream:operations-ai-config" });
}

/** zip Blob 通过 BroadcastChannel 交给 offscreen（结构化克隆，几 MB / 几十 MB 都不走字符串） */
function publishZipBlob(blob) {
  return new Promise((resolve, reject) => {
    if (typeof BroadcastChannel !== "function") {
      reject(new Error("当前浏览器不支持打包下载"));
      return;
    }
    const id = `z${++zipUrlSeq}_${Date.now().toString(36)}`;
    let channel = null;
    let timer = null;
    const finish = (err, url) => {
      if (timer) clearTimeout(timer);
      try {
        if (channel) channel.close();
      } catch (e) {
        /* ignore */
      }
      if (err) reject(err);
      else resolve(url);
    };

    try {
      channel = new BroadcastChannel(OFFSCREEN_CHANNEL);
      channel.addEventListener("message", (ev) => {
        const msg = ev.data;
        if (!msg || msg.id !== id) return;
        if (msg.type === "zip-ready" && msg.url) finish(null, msg.url);
        else if (msg.type === "zip-error") finish(new Error(msg.error || "生成下载地址失败"));
      });
      timer = setTimeout(() => finish(new Error("打包下载等待超时")), 60000);
      channel.postMessage({ type: "zip", id, blob });
    } catch (e) {
      finish(e);
    }
  });
}

/** 用帖子标题做 zip 文件名 */
function zipBaseName(record) {
  const raw = String(record.title || "").trim();
  const base = (raw || record.author || shortcodeOf(record.url || record.canonicalUrl) || "Instagram 帖子")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/g, "")
    .slice(0, 60)
    .trim();
  return base || "Instagram 帖子";
}

/* @end-dev-only */

/** 「转存」：和弹窗 / 粘贴链接走同一套采集引擎，结果写进素材库 */
async function runInlineSave(url, tabId = null) {
  const res = await collectUrl(url, { tabId });
  if (!res || !res.ok) {
    return {
      ok: false,
      error: (res && res.error) || "没读到内容",
      needLogin: !!(res && res.needLogin)
    };
  }
  const record = res.record || {};
  chrome.runtime.sendMessage({ type: "inkstream:inline-saved", recordId: res.recordId }).catch(() => {});
  return {
    ok: true,
    recordId: res.recordId || "",
    title: record.title || "",
    imageCount: record.imageCount || 0,
    videoCount: record.videoCount || 0
  };
}

/* @dev-only：页面按钮「下载」 */
/** 「下载」：读帖子、取原图原视频，打成一个 zip 下载；不写素材库 */
async function runInlineDownload(task) {
  const res = await collectUrl(task.url, { mode: "download", tabId: task.tabId });
  if (!res || !res.ok) {
    return {
      ok: false,
      error: (res && res.error) || "没读到内容",
      needLogin: !!(res && res.needLogin)
    };
  }

  const record = res.record || {};
  const media = res.media || {};
  const platform = res.platform || task.platform || "instagram";
  const images = Array.isArray(media.images) ? media.images : [];
  const videos = Array.isArray(media.videos) ? media.videos : [];
  const entries = [];
  let failed = 0;

  // 后台下载本身要带平台首页 Referer 的会话规则
  await acquireMediaReferer();
  try {
    for (let i = 0; i < images.length; i += 1) {
      const img = images[i];
      const raw = img && img.url ? String(img.url) : "";
      if (!raw) {
        failed += 1;
        continue;
      }
      try {
        const hit = await fetchBinary(mediaCandidates(raw, platform), {
          maxBytes: 20 * 1024 * 1024
        });
        if (!/^image\//i.test(hit.blob.type || "")) throw new Error("不是图片");
        const ext = extForBlob(hit.blob, raw, "jpg");
        entries.push({ name: `${pad2(i + 1)}.${ext}`, blob: hit.blob });
      } catch (e) {
        failed += 1;
      }
    }

    for (let i = 0; i < videos.length; i += 1) {
      const video = videos[i] || {};
      const raw = video.url ? String(video.url) : "";
      if (!raw) {
        failed += 1;
        continue;
      }
      try {
        // 视频要真的拿到字节才能放进 zip；和素材库采集同一个 2GB 上限
        const hit = await fetchBinary(mediaCandidates(raw, platform), {
          maxBytes: MAX_VIDEO_BYTES,
          cache: "no-store"
        });
        const ext = extForBlob(hit.blob, raw, "mp4");
        entries.push({ name: `video-${i + 1}.${ext}`, blob: hit.blob });
      } catch (e) {
        failed += 1;
      }
    }
  } finally {
    releaseMediaReferer();
  }

  const caption = inlineCaptionFile(record);
  if (caption) entries.push({ name: "caption.txt", data: "\ufeff" + caption });

  if (!entries.length) {
    return { ok: false, error: "这条帖子里没有找到可以下载的内容" };
  }

  let zipBlob = null;
  try {
    zipBlob = await makeZip(entries);
  } catch (e) {
    return {
      ok: false,
      error: String((e && e.message) || e) || "打包失败了，可能内容太大"
    };
  }

  if (!(await ensureOffscreen())) {
    return { ok: false, error: "下载组件没有启动，刷新扩展后再试" };
  }

  let zipUrl = "";
  try {
    zipUrl = await publishZipBlob(zipBlob);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }

  const base = zipBaseName(record);
  const zipName = `${base}.zip`;
  const folder = downloadFolderFor(task.label);
  try {
    await startDownload(zipUrl, `${folder}/${zipName}`);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }

  return {
    ok: true,
    zipName,
    count: entries.length,
    failed,
    title: record.title || "",
    folder
  };
}

/* @end-dev-only */

function sendInlineResult(task, result) {
  if (!task || task.tabId == null) return;
  chrome.tabs
    .sendMessage(task.tabId, {
      type: "inkstream:inline-result",
      id: task.id,
      mode: task.mode,
      ...result
    })
    .catch(() => {});
}

function enqueueInline(url, mode, tabId, platform, label) {
  const id = `i${++inlineSeq}_${Date.now().toString(36)}`;
  const task = { id, url, mode, tabId, platform, label };
  inlineQueue.push(task);
  const ahead = inlineRunning ? inlineQueue.length : Math.max(0, inlineQueue.length - 1);
  pumpInline();
  return { ok: true, id, ahead };
}

async function pumpInline() {
  if (inlineRunning) return;
  const task = inlineQueue.shift();
  if (!task) {
    stopInlineKeepAlive();
    return;
  }
  inlineRunning = true;
  startInlineKeepAlive();
  let result = null;
  try {
    /* @dev-only */
    if (task.mode === "download") result = await runInlineDownload(task);
    else
    /* @end-dev-only */
    result = await runInlineSave(task.url, task.tabId);
  } catch (e) {
    result = { ok: false, error: String((e && e.message) || e) };
  }
  inlineRunning = false;
  sendInlineResult(task, result);
  if (inlineQueue.length) pumpInline();
  else stopInlineKeepAlive();
}

/** 设置页刚打开开关时，把脚本补注入已经开着、并且开关已打开的平台标签页，不用手动刷新 */
async function refreshInlineContentScripts() {
  let map = {};
  try {
    const stored = await chrome.storage.local.get(INLINE_SETTINGS_KEY);
    map = stored[INLINE_SETTINGS_KEY] || {};
  } catch (e) {
    map = {};
  }

  const patterns = [];
  for (const id of INLINE_PLATFORMS) {
    if (map[id] === true && INLINE_TAB_MATCHES[id]) patterns.push(...INLINE_TAB_MATCHES[id]);
  }
  if (!patterns.length) return { ok: true, tabs: 0 };

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: [...new Set(patterns)] });
  } catch (e) {
    return { ok: true, tabs: 0 };
  }
  let done = 0;
  for (const tab of tabs) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/inline-buttons.js"] });
      done += 1;
    } catch (e) {
      /* 受限标签页跳过 */
    }
  }
  return { ok: true, tabs: done };
}

/* ------------------------------------------------------------------ */
/* 消息                                                                */
/* ------------------------------------------------------------------ */

/**
 * S4：清理本地数据时忘掉上一次的推送 / 采集记录（inkstream:job 里各平台的 message 可能带正文片段，
 * job-payload 是中断任务留下的整篇正文和图片，collect-job 有最近采集的链接和标题）。
 * 只在任务不在跑、循环也已经退出时才清，避免把正在收尾的 runJob 的 job 抽掉。
 */
async function forgetJobs(opts = {}) {
  const out = { ok: true, push: false, collect: false };
  if (opts.push) {
    await ensureJob();
    if (!running && !(job && job.status === "running")) {
      job = null;
      pendingPayload = null;
      await chrome.storage.local.remove([JOB_KEY, PAYLOAD_KEY]);
      out.push = true;
    }
  }
  if (opts.collect) {
    await collectRestore.catch(() => {});
    await ensureCollectJob();
    if (!collectRunning && !(collectJob && collectJob.status === "running")) {
      collectJob = null;
      await chrome.storage.local.remove(COLLECT_KEY);
      out.collect = true;
    }
  }
  return out;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;

  // S3：按来源分流。网页里的内容脚本（bridge / 页面按钮）只许发 hello / progress / inline-task；
  // 开任务、取消、采集、读状态、开页面这些特权指令只收扩展自己的页面，内容脚本发来一律不理
  const fromPage = ["inkstream:hello", "inkstream:progress", "inkstream:inline-task"].includes(msg.type);
  if (fromPage) {
    if (!isFromContentScript(sender)) return false;
  } else if (!isFromExtensionPage(sender)) {
    return false;
  }

  if (msg.type === "inkstream:hello") {
    if (sender.tab && sender.tab.id != null) {
      tabProtocols.set(sender.tab.id, msg.protocol || 0);
    }
    return false;
  }

  if (msg.type === "inkstream:start-job") {
    startJob(msg.platformIds || [], msg.payload, { doc: msg.doc, retryOf: msg.retryOf })
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:get-job") {
    ensureJob()
      .then((j) => sendResponse({ ok: true, job: j }))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  // UI-71 / P1-2：用户已经看过这次推送的结果，工具栏角标让位给更新红点
  if (msg.type === "inkstream:job-seen") {
    ensureJob()
      .then(async (j) => {
        if (j && (!msg.jobId || String(j.id) === String(msg.jobId))) {
          j.badgeSeen = true;
          await persistJob();
        }
        return paintActionBadge();
      })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:cancel-job") {
    cancelJob(msg.reason ? String(msg.reason).slice(0, 80) : "手动停止")
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:forget-jobs") {
    // S4：设置页「清理」时，把上一次推送 / 采集留下的记录（含中断任务的整篇载荷）从内存和存储里一起删掉。
    // 还在跑的任务不动：调用方要么先发 cancel-job / collect-cancel，要么跳过。
    forgetJobs(msg)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:progress") {
    handleProgress(msg.platformId, msg.info, sender.tab ? sender.tab.id : null);
    return false;
  }

  /* @dev-only：批量任务 */
  if (["inkstream:operations-start", "inkstream:operations-stop", "inkstream:operations-dismiss"].includes(msg.type)) {
    if (sender.url.split(/[?#]/)[0] !== chrome.runtime.getURL("app/operations.html") || sender.tab?.incognito) return false;
    const task = msg.type === "inkstream:operations-start" ? operationsSchedule.start(msg.config) :
      msg.type === "inkstream:operations-dismiss" ? operationsSchedule.dismiss(msg.id) : operationsSchedule.stop();
    task.then(id => sendResponse({ ok: true, id }), error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (msg.type === "inkstream:operations-clear") {
    if (sender.url.split(/[?#]/)[0] !== chrome.runtime.getURL("app/settings.html")) return false;
    operationsSchedule.stop(true).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === "inkstream:batch-cancel-sync" && typeof msg.token === "string" && msg.token) {
    cancelJob("已停止批量同步", msg.token).then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === "inkstream:batch-host-rpc") {
    if (sender.tab || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("app/offscreen.html")) return false;
    const area = msg.area === "session" ? "session" : "local";
    const fail = (e) => sendResponse({ ok: false, error: String((e && e.message) || e) });
    try {
      if (msg.method === "storageGet") {
        chrome.storage[area].get(msg.keys).then((value) => sendResponse({ ok: true, value }), fail);
        return true;
      }
      if (msg.method === "storageSet") {
        chrome.storage[area].set(msg.values || {}).then(() => sendResponse({ ok: true, value: true }), fail);
        return true;
      }
      if (msg.method === "storageRemove") {
        chrome.storage[area].remove(msg.keys).then(() => sendResponse({ ok: true, value: true }), fail);
        return true;
      }
      if (msg.method === "tabsCreate") {
        retryTabEdit(() => chrome.tabs.create(msg.props || {})).then((value) => sendResponse({ ok: true, value }), fail);
        return true;
      }
      if (msg.method === "tabsRemove") {
        retryTabEdit(() => chrome.tabs.remove(msg.id)).then(() => sendResponse({ ok: true, value: true }), fail);
        return true;
      }
      if (msg.method === "tabsOpenQuiet") {
        const url = String(msg.url || "");
        if (!url.startsWith(chrome.runtime.getURL("app/"))) {
          fail(new Error("只允许在后台标签组打开墨川页面"));
          return false;
        }
        openQuietTab(msg.group, url).then(
          (value) => sendResponse({ ok: true, value }),
          (e) => sendResponse({ ok: false, setup: e instanceof QuietTabSetupError, error: String((e && e.message) || e) })
        );
        return true;
      }
      sendResponse({ ok: false, error: "不认识的批量采集请求" });
      return false;
    } catch (e) {
      fail(e);
      return false;
    }
  }
  if (msg.type === "inkstream:batch-start") {
    if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("app/batch.html")) return false;
    startBatchHost(msg.config, { scheduled: msg.scheduled === true })
      .then((res) => sendResponse(res), (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === "inkstream:batch-stop") {
    if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("app/batch.html")) return false;
    stopBatchHost().then((res) => sendResponse(res), (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (String(msg.type).startsWith("inkstream:batch-")) return handleBatchMessage(msg, sendResponse, sender.tab, loadBackgroundAIConfig);
  /* @end-dev-only */

  if (msg.type === "inkstream:collect-start") {
    startCollect(msg)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:collect-status") {
    // R14：先等启动时的恢复跑完，否则会读到改写前的 running，把界面锁在「采集中」
    collectRestore
      .then(() => ensureCollectJob())
      .then((j) => sendResponse({ ok: true, job: j }))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:collect-cancel") {
    // cancelCollect 自己会先等 collectRestore（R14）
    cancelCollect()
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:inline-task") {
    const tabId = sender.tab ? sender.tab.id : null;
    const hit = safeInlineUrl(msg.url);
    let mode = msg.mode === "save" ? "save" : "";
    /* @dev-only */ if (msg.mode === "download") mode = "download"; /* @end-dev-only */
    if (!hit || !mode || platformOf(sender.url)?.id !== hit.platform) {
      sendResponse({ ok: false, error: "不是可以转存的平台帖子" });
      return false;
    }
    inlineEnabled(hit.platform)
      .then((on) => {
        if (!on) return { ok: false, error: `${hit.label} 页面按钮没有打开，先去设置页打开` };
        return enqueueInline(hit.url, mode, tabId, hit.platform, hit.label);
      })
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  /* @dev-only */
  // 设置页「Agent 连接」里的「停止」：停掉 Agent 正在跑的采集任务
  if (msg.type === "inkstream:agent-stop") {
    agentStopJob({ job_id: msg.jobId })
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  /* @end-dev-only */
  if (msg.type === "inkstream:inline-refresh") {
    refreshInlineContentScripts()
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  // inkstream:open-collect / open-app 从 0.9.1 起就没有任何页面发送，已删掉（扩展页自己用 chrome.tabs.create 打开）
});

/* ------------------------------------------------------------------ */
/* 保活与恢复                                                          */
/* ------------------------------------------------------------------ */

const JOB_MAX_AGE = 30 * 60 * 1000;

async function resumeIfNeeded() {
  await ensureJob();
  if (!job || job.status !== "running") {
    chrome.alarms.clear(ALARM);
    return;
  }
  // R5：正在跑的任务不按年龄判超时（勾很多平台的多图长文跑过 30 分钟是正常的）。
  // 只有当前平台长时间没有任何进度才让它停手，任务本身接着推下一个平台
  if (running) {
    const beat = job.updatedAt || job.startedAt || 0;
    if (activePush && activePush.jobId === job.id && Date.now() - beat > STALL_MS) {
      activePush.cancel("页面超过 10 分钟没有任何进展，墨川已让它停手，请到平台核对作品和草稿", true);
    }
    return;
  }
  // 没在跑（service worker 被回收后重启）：太久没有进展的任务不再自动续跑，
  // 避免第二天开机突然开一堆标签页
  const lastBeat = job.updatedAt || job.startedAt || 0;
  if (Date.now() - lastBeat > JOB_MAX_AGE) {
    job.status = "stopped";
    job.finishedAt = Date.now();
    job.platforms.forEach(markInterrupted);
    await persistJob();
    emitJob();
    chrome.alarms.clear(ALARM);
    chrome.storage.local.remove(PAYLOAD_KEY);
    return;
  }
  if (!running) {
    chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    runJob();
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) {
    resumeIfNeeded();
    return;
  }
  if (alarm.name === COLLECT_ALARM) checkCollectStale();
  if (alarm.name === BADGE_ALARM) paintActionBadge().catch(() => {});
  /* @dev-only */ if (alarm.name === UPDATE_ALARM) checkForUpdate({ force: true }).catch(() => {}); /* @end-dev-only */
});

/* @dev-only */
// 批量采集跑在隐藏的 offscreen 页面里：批量页只是观察窗口，关掉页面或定时触发都不会打断运行。
async function batchHostRequest(method, payload = {}) {
  if (!(await ensureOffscreen())) throw new Error("无法启动后台采集，请重新打开浏览器");
  const res = await chrome.runtime.sendMessage({ type: "inkstream:batch-host", method, ...payload });
  if (!res) throw new Error("后台采集没有响应");
  return res;
}
async function startBatchHost(config, { scheduled = false } = {}) {
  return batchHostRequest("start", { config: normalizeConfig(config), scheduled });
}
async function stopBatchHost() {
  return batchHostRequest("stop");
}
// 浏览器重启或扩展重载时 offscreen 里的运行器已经不存在，清掉遗留的「运行中」状态。
async function clearStaleBatchLive() {
  const got = await chrome.storage.local.get(LIVE_KEY);
  const live = got && got[LIVE_KEY];
  if (!live || !live.running) return;
  await chrome.storage.local.set({
    [LIVE_KEY]: {
      ...live, running: false, phase: "done", platform: "",
      status: "上次采集已中断（浏览器已关闭或扩展已重载）", endedAt: Date.now()
    }
  });
}
chrome.runtime.onStartup.addListener(() => { clearStaleBatchLive().catch(() => {}); });
chrome.runtime.onInstalled.addListener(() => { clearStaleBatchLive().catch(() => {}); });
// SW 被回收后重新起来时也把检查更新的闹钟补上（Chrome 只有重装才会清掉，但补一次不亏）
ensureUpdateAlarm();
initBatchSchedule(startBatchHost);
chrome.runtime.onConnect?.addListener(connectBatchWorkPage);
const operationsSchedule = initOperationsSchedule(undefined, loadBackgroundAIConfig);
/* @end-dev-only */

// service worker 被回收后重新启动时，把没跑完的任务接着跑
resumeIfNeeded();

/* @dev-only：开发者版媒体规则 */
// S8：补 Referer 的会话规则只在采集下载期间存在。SW 启动时还没有任何采集在跑，
// 把上一个 SW 实例被回收前可能没来得及撤掉的规则清掉（排在任何新采集的启用之前）
clearMediaReferer();
/* @end-dev-only */

// 采集任务没法续跑，重启后标记中断；startCollect 会先等这里完成
const collectRestore = restoreCollect();

/* @dev-only */
// Agent 连接（设置页打开「允许 Agent 控制」后才会去连本机的墨川连接器）
initAgentLink();
/* @end-dev-only */
