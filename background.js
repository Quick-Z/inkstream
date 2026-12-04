/**
 * 墨川 — background service worker
 *
 * 推送任务在后台跑，状态写进 chrome.storage.local：
 * 编辑器页面刷新、关掉再打开，任务都还在，进度也能接着看。
 */

import { labelFor, fractionFor, receiptFields } from "./shared/job.js";
import { recordPushJob } from "./shared/push-history.js";
import { collectUrl, collectableInfo } from "./shared/collect-core.js";
import { clearMediaReferer } from "./shared/media-referer.js";
import { isFromExtensionPage, isFromContentScript, armPageAdapter, safeNavigateUrl, clampWaitMs, cleanProgressInfo } from "./shared/msg-guard.js";
import { checkForUpdate, paintActionBadge } from "./shared/update-check.js";

const JOB_KEY = "inkstream:job";
const PAYLOAD_KEY = "inkstream:job-payload";
const ALARM = "inkstream-job";
// 加载式安装的扩展不会自动升级，只能自己每天问一次 GitHub 的版本号（结果缓存在 storage）
const UPDATE_ALARM = "inkstream-update-check";
// 3：bridge ↔ 适配器改成带一次性密钥的通道（S1），和 content/bridge.js 的 PROTOCOL 一致
const PROTOCOL = 3;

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
// 正在跑的那个平台：取消、超时、看门狗都靠它让页面停手（见 createPushControl）
let activePush = null;
// startJob 刚收到的载荷先留在内存里：runJob 直接用它，不去读可能还没写完的存储
let pendingPayload = null;
// 正在跑的平台多久没有任何进度就让它停手（只是兜底：bridge 自己「5 分钟没进度」就会超时）
const STALL_MS = 10 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* 启动与入口                                                          */
/* ------------------------------------------------------------------ */

chrome.runtime.onInstalled.addListener((details) => {
  // 首次安装直接打开主页；更新后不弹任何页面
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("app/index.html") });
  }
  // 装好、更新完都排一次检查更新：先等一会儿，别和首屏抢带宽
  scheduleUpdateCheck(1);
  checkForUpdate().catch(() => {});
});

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
  await chrome.storage.local.set({ [JOB_KEY]: job });
  noteJobState(job);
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
    if (j.status === "running") return;
    if (!j.finishedAt) return;
    recordPushJob(j).catch(() => {});
  } catch (e) {
    /* 角标 / 记录失败不影响推送 */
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
    kind: src.kind === "photo" || src.kind === "article" ? src.kind : "",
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
    .filter((p) => !ids.includes(p.id) && (p.status === "done" || p.status === "error"))
    .map((p) => ({ ...p, carried: true }));
}

async function startJob(platformIds, payload, opts = {}) {
  const ids = [...new Set((Array.isArray(platformIds) ? platformIds : []).filter((id) => PLATFORMS[id]))];
  if (!ids.length) return { ok: false, error: "没有可推送的平台" };
  if (!payload || typeof payload !== "object") return { ok: false, error: "没有拿到要推送的内容" };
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
        if (p.status === "running") {
          p.interrupted = true;
          p.message = "上一次推到一半中断了，这个平台可能已写入一部分，请先到草稿箱确认";
        } else {
          p.message = "上一次没有跑完，已放弃";
        }
        p.status = "error";
        p.label = "已中断";
      }
    });
    recordPushJob(job).catch(() => {}); // U6：僵死的旧任务也留一条记录
  }
  // R1：上一个任务被停止 / 超时后，它的最后一个平台可能还在收尾（running 仍为 true）。
  // 新任务照样建，先让旧页面停手；runJob 这时会被 running 挡回，旧循环退出后 finally 里补跑。
  if (activePush && (!job || activePush.jobId !== job.id || job.status !== "running")) {
    activePush.cancel("任务已停止");
  }
  // 只重试失败的平台（U7）：retryOf 指向刚结束的那个任务时，把其余平台的回执带过来
  const prev = opts.retryOf && job && job.id === opts.retryOf && job.status !== "running" ? job : null;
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
  const id = Date.now().toString(36);
  job = {
    id,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    finishedAt: null,
    status: "running",
    index: 0,
    doc: jobDocMeta(opts.doc, payload),
    retryOf: prev ? prev.id : null,
    platforms
  };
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
async function cancelJob(reason = "手动停止") {
  await ensureJob();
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
      p.message = "已停止：墨川让页面停在保存前，没有点保存；有的平台会自动存草稿，请到草稿箱确认";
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
    cancel(reason) {
      if (ctl.cancelled) return;
      ctl.cancelled = String(reason || "已停止");
      abortTab(ctl.tabId, ctl.cancelled);
      resolveCancel({ ok: false, aborted: true, error: ctl.cancelled });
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
      current.status = "error";
      current.finishedAt = Date.now();
      await save();
      return;
    }

    while (live() && current.index < current.platforms.length) {
      const p = current.platforms[current.index];
      // 已经有结果的（含 U7 重试时带过来的 carried）直接跳过
      if (p.status !== "queued" && p.status !== "running") {
        current.index += 1;
        continue;
      }
      // R3：开跑时就是 running，说明上一轮（service worker 被回收前）推到一半。
      // 不自动重推（会出重复草稿），标成中断、请用户去草稿箱确认，需要时再单独重试
      if (p.status === "running") {
        p.status = "error";
        p.label = "已中断";
        p.message = "推送途中后台被浏览器回收，这个平台可能已写入一部分，请先到草稿箱确认，需要时再单独重试";
        p.interrupted = true;
        p.fraction = 1;
        p.seconds = Math.round((Date.now() - (p.startedAt || Date.now())) / 1000);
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

      // 分平台变体（公众号外链改写、各平台短标题）：先合并再去掉 variants，内容脚本只看到普通 payload
      const per = { ...payload, ...((payload.variants && payload.variants[p.id]) || {}) };
      delete per.variants;

      const ctl = createPushControl(current.id, p.id);
      activePush = ctl;
      let res;
      try {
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
      p.status = res && res.ok ? "done" : "error";
      p.fraction = 1;
      p.seconds = Math.round((Date.now() - p.startedAt) / 1000);
      // Instagram / Facebook 没有草稿箱，博客园改成停在编辑页，都别报「已填入草稿」误导人
      p.label =
        res && res.ok
          ? res.detail && res.detail.waiting
            ? res.detail.waitingLabel || "已填好待分享"
            : "已填入草稿"
          : "失败";
      p.message = res && res.ok ? res.message || "" : (res && (res.error || res.message)) || "写入失败";
      if (res && res.aborted) p.aborted = true;
      // 点击回执与适配器版本：clicked / autoSaved / waiting / adapterVersion / warning（字段说明见 shared/job.js）
      Object.assign(p, receiptFields(res));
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

async function pushSteps(platformId, payload, onInfo, ctl) {
  const platform = PLATFORMS[platformId];
  if (!platform) return { ok: false, error: "未知平台：" + platformId };

  const tab = await chrome.tabs.create({ url: platform.start, active: true });
  // R3：记下这个平台用的标签页，SW 重启后取消也能找到它
  if (ctl) {
    ctl.tabId = tab.id;
    if (onInfo) onInfo({ tabId: tab.id });
  }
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
    if (ctl && ctl.cancelled) return { ok: false, aborted: true, error: ctl.cancelled };
    const res = withClicks(await sendToTabWithRetry(tab.id, { type: "inkstream:run", platformId, payload }, ctl));
    if (!res) return { ok: false, error: "页面脚本没有响应，可能是页面还没加载好" };
    if (res.ok || res.error) return res;
    if (ctl && ctl.cancelled) return { ok: false, aborted: true, error: ctl.cancelled };
    if (res.navigate) {
      // S1：只许跳到这个平台自己的 https 域名，页面给的其它地址（扩展页、别的站）一律不跟
      const target = safeNavigateUrl(platformId, res.navigate);
      if (!target) return { ok: false, error: "页面要求跳转到不认识的地址，墨川没有跟随" };
      await chrome.tabs.update(tab.id, { url: target });
      await waitForTabComplete(tab.id, 60000);
      continue;
    }
    if (res.pendingNavigation) {
      await sleep(clampWaitMs(res.waitMs));
      await waitForTabComplete(tab.id, 60000);
      continue;
    }
    return res;
  }
  return { ok: false, error: "页面流程超过重试次数" };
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
    try {
      const res = await chrome.tabs.sendMessage(tabId, { ...message, keys: { req: keys.req, reply: keys.reply } });
      if (res && res.unarmed && unarmed < 3) {
        unarmed += 1;
        await sleep(400);
        continue;
      }
      if (res) return res;
    } catch (e) {
      // content script 还没注入，等页面稳定后重试
      await miss();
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
  const run = { id: collectJob.id, controller: new AbortController() };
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

  // S3：按来源分流。网页里的内容脚本（bridge）只许发 hello / progress；
  // 开任务、取消、采集、读状态、开页面这些特权指令只收扩展自己的页面，内容脚本发来一律不理
  if (msg.type === "inkstream:hello" || msg.type === "inkstream:progress") {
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
      activePush.cancel("页面超过 10 分钟没有任何进展，墨川已让它停手；请到草稿箱确认");
    }
    return;
  }
  // 没在跑（service worker 被回收后重启）：太久没有进展的任务不再自动续跑，
  // 避免第二天开机突然开一堆标签页
  const lastBeat = job.updatedAt || job.startedAt || 0;
  if (Date.now() - lastBeat > JOB_MAX_AGE) {
    job.status = "stopped";
    job.finishedAt = Date.now();
    job.platforms.forEach((p) => {
      if (p.status === "running") {
        p.status = "error";
        p.label = "已中断";
        p.message = "推送途中后台被浏览器回收，这个平台可能已写入一部分，请先到草稿箱确认";
        p.interrupted = true;
      } else if (p.status === "queued") {
        p.status = "error";
        p.label = "已中断";
        p.message = "任务超时未继续";
      }
    });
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
  if (alarm.name === UPDATE_ALARM) checkForUpdate({ force: true }).catch(() => {});
});

// SW 被回收后重新起来时也把检查更新的闹钟补上（Chrome 只有重装才会清掉，但补一次不亏）
ensureUpdateAlarm();

// service worker 被回收后重新启动时，把没跑完的任务接着跑
resumeIfNeeded();

// S8：补 Referer 的会话规则只在采集下载期间存在。SW 启动时还没有任何采集在跑，
// 把上一个 SW 实例被回收前可能没来得及撤掉的规则清掉（排在任何新采集的启用之前）
clearMediaReferer();

// 采集任务没法续跑，重启后标记中断；startCollect 会先等这里完成
const collectRestore = restoreCollect();
