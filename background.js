/**
 * 墨川 inkstream — background service worker
 *
 * 推送任务在后台跑，状态写进 chrome.storage.local：
 * 编辑器页面刷新、关掉再打开，任务都还在，进度也能接着看。
 */

import { labelFor, fractionFor, receiptFields } from "./shared/job.js";
import { collectUrl, collectableInfo } from "./shared/collect-core.js";
import { changelogEntry, getOpenNotesOnUpdate } from "./app/version.js";

const APP_PAGE = "app/index.html";
const JOB_KEY = "inkstream:job";
const PAYLOAD_KEY = "inkstream:job-payload";
const ALARM = "inkstream-job";
const PROTOCOL = 2;

const tabProtocols = new Map();

chrome.tabs.onRemoved.addListener((tabId) => tabProtocols.delete(tabId));

const PLATFORMS = {
  wechat: { name: "微信公众号", start: "https://mp.weixin.qq.com/" },
  juejin: { name: "稀土掘金", start: "https://juejin.cn/editor/drafts/new?v=2" },
  segmentfault: { name: "思否", start: "https://segmentfault.com/write" },
  csdn: { name: "CSDN", start: "https://editor.csdn.net/md/" },
  cnblogs: { name: "博客园", start: "https://i.cnblogs.com/posts/edit" },
  cto51: { name: "51CTO", start: "https://blog.51cto.com/blogger/publish?old=1&newBloger=1" },
  zhihu: { name: "知乎", start: "https://zhuanlan.zhihu.com/write" },
  toutiao: { name: "头条号", start: "https://mp.toutiao.com/profile_v4/graphic/publish" },
  smzdm: { name: "什么值得买", start: "https://post.smzdm.com/tougao/" },
  // 图文（图片消息）：入口先落在公众号首页拿 token，再由适配器跳到贴图编辑器
  wechat_photo: { name: "公众号贴图", start: "https://mp.weixin.qq.com/" },
  xhs: { name: "小红书", start: "https://creator.xiaohongshu.com/publish/publish" },
  // 长文：小红书写长文（target=article 会直接停在「写长文」标签上）
  xhs_article: {
    name: "小红书写长文",
    start: "https://creator.xiaohongshu.com/publish/publish?target=article"
  },
  // 海外三站：Instagram 没有草稿箱，只填到分享前；X 存 Unsent posts；Facebook 交给它自己的草稿提示
  instagram: { name: "Instagram", start: "https://www.instagram.com/" },
  x: { name: "X", start: "https://x.com/compose/post" },
  facebook: { name: "Facebook", start: "https://www.facebook.com/" }
};

let job = null;
let running = false;
let persistTimer = null;
// 任务多久没有进展就当它已经僵死（worker 被回收后常见）
const ZOMBIE_MS = 90 * 1000;

/* ------------------------------------------------------------------ */
/* 启动与入口                                                          */
/* ------------------------------------------------------------------ */

chrome.runtime.onInstalled.addListener((details) => {
  handleInstalled(details).catch(() => {
    /* 打开欢迎页失败不影响扩展本身 */
  });
});

async function handleInstalled(details) {
  // 首次安装：先看欢迎页，不再直接打开主页
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("app/welcome.html") });
    return;
  }
  if (details.reason !== "update") return;
  const version = chrome.runtime.getManifest().version;
  // 同一个版本重新加载不算更新
  if (details.previousVersion && details.previousVersion === version) return;
  const [entry, openNotes] = await Promise.all([changelogEntry(version), getOpenNotesOnUpdate()]);
  // 只有 CHANGELOG 里带 notify 标记的版本、且用户没关掉开关，才自动打开说明页
  if (entry && entry.notify && openNotes) {
    chrome.tabs.create({ url: chrome.runtime.getURL("app/welcome.html?from=update") });
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  const url = chrome.runtime.getURL(APP_PAGE);
  // 每个窗口各开各的：先在本窗口里找，找不到才新建
  const windowId = tab && tab.windowId != null ? tab.windowId : null;
  // 主页 / 长文 / 图文都是 app/ 下的页面，任意一个开着就先切过去
  const appRoot = chrome.runtime.getURL("app/");
  const query = { url: appRoot + "*" };
  if (windowId != null) query.windowId = windowId;
  const existing = await chrome.tabs.query(query);
  if (existing.length) {
    await chrome.tabs.update(existing[0].id, { active: true });
    if (windowId != null) await chrome.windows.update(windowId, { focused: true });
    return;
  }
  await chrome.tabs.create(windowId != null ? { url, windowId } : { url });
});

/* ------------------------------------------------------------------ */
/* 任务状态                                                            */
/* ------------------------------------------------------------------ */

async function ensureJob() {
  if (job) return job;
  const stored = await chrome.storage.local.get(JOB_KEY);
  job = stored[JOB_KEY] || null;
  return job;
}

async function persistJob() {
  if (!job) return;
  await chrome.storage.local.set({ [JOB_KEY]: job });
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

async function startJob(platformIds, payload) {
  await ensureJob();
  if (job && job.status === "running") {
    // 上一次任务可能因为 worker 被回收而僵在这里：只有真的还在跑才拦
    const beat = job.updatedAt || job.startedAt || 0;
    const zombie = !running && Date.now() - beat > ZOMBIE_MS;
    if (!zombie) return { ok: false, error: "已有推送任务在进行中" };
    job.status = "stopped";
    job.finishedAt = Date.now();
    job.platforms.forEach((p) => {
      if (p.status === "running" || p.status === "queued") {
        p.status = "error";
        p.label = "已中断";
        p.message = "上一次没有跑完，已放弃";
      }
    });
  }
  const ids = platformIds.filter((id) => PLATFORMS[id]);
  job = {
    id: Date.now().toString(36),
    startedAt: Date.now(),
    updatedAt: Date.now(),
    finishedAt: null,
    status: "running",
    index: 0,
    platforms: ids.map((id) => ({
      id,
      status: "queued",
      label: "排队中",
      fraction: 0,
      seconds: 0
    }))
  };
  await chrome.storage.local.set({ [JOB_KEY]: job, [PAYLOAD_KEY]: payload });
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  emitJob();
  runJob();
  return { ok: true, job };
}

function handleProgress(platformId, info) {
  if (!job || job.status !== "running") return;
  const p = job.platforms.find((x) => x.id === platformId && x.status === "running");
  if (!p) return;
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
  try {
    await ensureJob();
    if (!job || job.status !== "running") return;

    const stored = await chrome.storage.local.get(PAYLOAD_KEY);
    const payload = stored[PAYLOAD_KEY];
    if (!payload) {
      job.status = "error";
      job.finishedAt = Date.now();
      await persistJob();
      emitJob();
      return;
    }

    while (job && job.status === "running" && job.index < job.platforms.length) {
      const p = job.platforms[job.index];
      if (p.status === "done") {
        job.index += 1;
        continue;
      }
      p.status = "running";
      p.label = "打开页面";
      p.fraction = 0;
      p.seconds = 0;
      p.startedAt = Date.now();
      job.updatedAt = Date.now();
      await persistJob();
      emitJob();

      // 分平台变体（公众号外链改写、各平台短标题）：先合并再去掉 variants，内容脚本只看到普通 payload
      const per = { ...payload, ...((payload.variants && payload.variants[p.id]) || {}) };
      delete per.variants;

      let res;
      try {
        res = await pushToPlatform(p.id, per, (patch) => {
          Object.assign(p, patch);
          persistJob();
          emitJob();
        });
      } catch (e) {
        res = { ok: false, error: String((e && e.message) || e) };
      }

      if (job.status !== "running") break; // 期间被取消
      p.status = res && res.ok ? "done" : "error";
      p.fraction = 1;
      p.seconds = Math.round((Date.now() - p.startedAt) / 1000);
      // Instagram 没有草稿箱，填完就停在分享前，别报「已填入草稿」误导人
      p.label = res && res.ok ? (res.detail && res.detail.waiting ? "已填好待分享" : "已填入草稿") : "失败";
      p.message = res && res.ok ? res.message || "" : (res && (res.error || res.message)) || "写入失败";
      // 点击回执与适配器版本：clicked / autoSaved / waiting / adapterVersion / warning（字段说明见 shared/job.js）
      Object.assign(p, receiptFields(res));
      if (p.stale && res && res.ok) {
        p.message += "；页面脚本为旧版，重新加载插件后才有进度";
      }
      job.index += 1;
      job.updatedAt = Date.now();
      await persistJob();
      emitJob();
    }

    if (job.status === "running") {
      job.status = "done";
      job.finishedAt = Date.now();
      await persistJob();
      emitJob();
    }
    chrome.storage.local.remove(PAYLOAD_KEY);
  } finally {
    running = false;
    chrome.alarms.clear(ALARM);
    // 这一轮刚收尾时又来了新任务：它启动时 runJob 被 running 挡住直接返回了，
    // 这里补跑一次，否则新任务会一直停在「排队中」
    if (job && job.status === "running") setTimeout(() => runJob(), 300);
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

async function pushToPlatform(platformId, payload, onInfo) {
  const platform = PLATFORMS[platformId];
  if (!platform) return { ok: false, error: "未知平台：" + platformId };

  const tab = await chrome.tabs.create({ url: platform.start, active: true });
  await waitForTabComplete(tab.id, 45000);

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
  const withClicks = (res) => {
    if (!res || typeof res !== "object") return res;
    if (Array.isArray(res.clicked)) {
      sawReceipt = true;
      clicked.push(...res.clicked);
    }
    if (sawReceipt) res.clicked = clicked.slice();
    return res;
  };
  while (attempts < 5) {
    attempts += 1;
    const res = withClicks(await sendToTabWithRetry(tab.id, { type: "inkstream:run", platformId, payload }));
    if (!res) return { ok: false, error: "页面脚本没有响应，可能是页面还没加载好" };
    if (res.ok || res.error) return res;
    if (res.navigate) {
      await chrome.tabs.update(tab.id, { url: res.navigate });
      await waitForTabComplete(tab.id, 60000);
      continue;
    }
    if (res.pendingNavigation) {
      await sleep(res.waitMs || 1500);
      await waitForTabComplete(tab.id, 60000);
      continue;
    }
    return res;
  }
  return { ok: false, error: "页面流程超过重试次数" };
}

async function sendToTabWithRetry(tabId, message) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, message);
      if (res) return res;
    } catch (e) {
      // content script 还没注入，等页面稳定后重试
    }
    await sleep(700);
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

async function ensureCollectJob() {
  if (collectJob) return collectJob;
  const stored = await chrome.storage.local.get(COLLECT_KEY);
  collectJob = stored[COLLECT_KEY] || null;
  return collectJob;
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
  collectJob = {
    id: Date.now().toString(36),
    url,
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
  await chrome.storage.local.set({ [COLLECT_KEY]: collectJob });
  emitCollect();
  collectRunning = true;
  chrome.alarms.create(COLLECT_ALARM, { periodInMinutes: 0.5 });
  startCollectKeepAlive();
  runCollectJob(url, msg.tabId || null);
  return { ok: true, job: collectJob };
}

async function runCollectJob(url, tabId) {
  let res = null;
  try {
    res = await collectUrl(url, {
      tabId,
      onProgress: (p) => collectPatch(p),
      shouldStop: () => !collectJob || collectJob.status !== "running"
    });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }

  if (collectJob && collectJob.status === "running") {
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

  collectRunning = false;
  stopCollectKeepAlive();
  chrome.alarms.clear(COLLECT_ALARM);
  persistCollect();
  emitCollect();
}

async function cancelCollect() {
  await ensureCollectJob();
  if (collectJob && collectJob.status === "running") {
    collectJob.status = "stopped";
    collectJob.label = "已取消";
    collectJob.finishedAt = Date.now();
    await chrome.storage.local.set({ [COLLECT_KEY]: collectJob });
    emitCollect();
  }
  return { ok: true };
}

/** service worker 被回收后，正在跑的采集其实已经断了 */
async function restoreCollect() {
  if (collectRunning) return;
  const stored = await chrome.storage.local.get(COLLECT_KEY);
  collectJob = stored[COLLECT_KEY] || null;
  if (collectJob && collectJob.status === "running") {
    collectJob.status = "error";
    collectJob.step = "error";
    collectJob.label = "采集中断";
    collectJob.error = "后台被浏览器回收，这次没采完，再点一次采集";
    collectJob.finishedAt = Date.now();
    await chrome.storage.local.set({ [COLLECT_KEY]: collectJob });
  }
}

/** 采集卡住太久就别再等，标记中断 */
async function checkCollectStale() {
  if (collectRunning) return;
  await ensureCollectJob();
  if (!collectJob || collectJob.status !== "running") {
    chrome.alarms.clear(COLLECT_ALARM);
    return;
  }
  const since = collectJob.updatedAt || collectJob.startedAt || 0;
  if (Date.now() - since < COLLECT_STALE) return;
  collectJob.status = "error";
  collectJob.label = "采集中断";
  collectJob.error = "这次采集太久没有进展，先停下来了，再点一次采集";
  collectJob.finishedAt = Date.now();
  await chrome.storage.local.set({ [COLLECT_KEY]: collectJob });
  emitCollect();
  chrome.alarms.clear(COLLECT_ALARM);
}

/* ------------------------------------------------------------------ */
/* 消息                                                                */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "inkstream:hello") {
    if (sender.tab && sender.tab.id != null) {
      tabProtocols.set(sender.tab.id, msg.protocol || 0);
    }
    return false;
  }

  if (msg.type === "inkstream:start-job") {
    startJob(msg.platformIds || [], msg.payload)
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

  if (msg.type === "inkstream:cancel-job") {
    (async () => {
      await ensureJob();
      if (job && job.status === "running") {
        job.status = "stopped";
        job.finishedAt = Date.now();
        job.platforms.forEach((p) => {
          if (p.status === "running") {
            p.status = "error";
            p.label = "已取消";
            p.message = "手动停止";
          }
        });
        await persistJob();
        emitJob();
        chrome.alarms.clear(ALARM);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === "inkstream:progress") {
    handleProgress(msg.platformId, msg.info);
    return false;
  }

  if (msg.type === "inkstream:collect-start") {
    startCollect(msg)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:collect-status") {
    ensureCollectJob()
      .then((j) => sendResponse({ ok: true, job: j }))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:collect-cancel") {
    cancelCollect()
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === "inkstream:open-collect") {
    const id = msg.id ? `?id=${encodeURIComponent(msg.id)}` : msg.url ? `?url=${encodeURIComponent(msg.url)}` : "";
    chrome.tabs.create({ url: chrome.runtime.getURL("app/collect.html") + id });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "inkstream:open-app") {
    chrome.tabs.create({ url: chrome.runtime.getURL(APP_PAGE) });
    sendResponse({ ok: true });
    return false;
  }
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
  // 太老的任务不再自动续跑，避免第二天开机突然开一堆标签页
  if (Date.now() - job.startedAt > JOB_MAX_AGE) {
    job.status = "stopped";
    job.finishedAt = Date.now();
    job.platforms.forEach((p) => {
      if (p.status === "running" || p.status === "queued") {
        p.status = "error";
        p.label = "已中断";
        p.message = "任务超时未继续";
      }
    });
    await persistJob();
    emitJob();
    chrome.alarms.clear(ALARM);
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
});

// service worker 被回收后重新启动时，把没跑完的任务接着跑
resumeIfNeeded();

// 采集任务没法续跑，重启后标记中断；startCollect 会先等这里完成
const collectRestore = restoreCollect();
