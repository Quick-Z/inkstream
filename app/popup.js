/**
 * 墨川 — 工具栏弹窗
 *
 * 顶上一行是上一次推送的结局（UI-71），编辑器以外也能看到；下面是长文 / 图文 / 视频的入口。
 * 单篇采集：认当前页面、一键采、粘链接采，采集本体在 background 里跑，弹窗关掉也继续
 * （两条线各管各的反馈，UI-44）。
 */

import { mountCollectOption, requestCollect } from "./collect-request.js";
import { extractUrl } from "../shared/platforms.js";
import { platformIcon } from "../shared/brand-icons.js";
import { collectableInfo } from "../shared/collect-entry.js";
// UI-36：粘贴校验和素材库共用一份，弹窗里省略平台列表。
import {
  pasteIssue,
  keepUrlOnPaste,
  setLiveNote,
  COLLECTING_LABEL,
  STOPPED_TEXT
} from "./paste-check.js";
import { mountUpdateDot } from "../shared/update-check.js";
import { summarizeJob, isJobFresh } from "../shared/job.js";
import { titleOr } from "../shared/text.js";
import { ENTRIES, entryGroups, HOME_VIEWS } from "./entries.js";
import { openAppPage } from "./nav.js";
/** 认不出平台时用的普通网页图标 */
const PAGE_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.2 12h17.6"/><path d="M12 3c3.4 4 3.4 14 0 18"/><path d="M12 3c-3.4 4-3.4 14 0 18"/></svg>`;

/** 上一次推送任务存在 chrome.storage.local 的这个键（background.js 的 JOB_KEY） */
const PUSH_JOB_KEY = "inkstream:job";

let tab = null;
let info = null;
let job = null;
let view = "idle"; // idle | running | done | error — 当前页面这条线
let urlJob = null;
let urlView = "idle"; // idle | running | done | error — 粘贴链接这条线
let urlJobId = "";
let lastUrlRecordId = "";

const els = {};
/** 有新版时是 { latest, ... }，设置齿轮据此决定落到设置页哪一面 */
let updateInfo = null;
/** 上一次推送任务（UI-71） */
let pushJob = null;

document.addEventListener("DOMContentLoaded", init);

async function init() {
  [
    "cur-icon", "cur-title",
    "btn-collect", "progress", "progress-bar", "progress-fill", "progress-label", "btn-cancel",
    "hint", "url-input", "btn-collect-url", "paste-note",
    "paste-progress", "paste-bar", "paste-fill", "paste-label", "btn-paste-cancel",
    "btn-settings", "push-line"
  ].forEach((id) => {
    els[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  });

  mountCollectOption();
  renderEntries();
  bindBrand();
  // 有新版时给设置齿轮挂个小红点（只读缓存，不在弹窗里发请求）
  mountUpdateDot(els.btnSettings)
    .then((r) => {
      updateInfo = r && r.hasUpdate ? r : null;
    })
    .catch(() => {});

  els.btnSettings.addEventListener("click", () => {
    // UI-26：复用已开的设置页。from=popup 只给新开的标签用（设置页据此知道自己没有上一页，按钮显示「回到首页」）；
    // 齿轮上有红点时直接落到「关于与支持」，那里有下载链接和更新步骤；其余不带 hash，设置页自己决定落在哪一面（C4）
    openAndClose("settings.html", { query: "from=popup", hash: updateInfo ? "about" : "" });
  });
  document.getElementById("collect-media")?.addEventListener("change", () => {
    if (view === "done") {
      view = "idle";
      paintPrimary();
    }
  });
  els.btnCollect.addEventListener("click", onPrimary);
  els.btnCancel.addEventListener("click", onCancel);
  els.btnPasteCancel.addEventListener("click", onCancel);

  els.btnCollectUrl.addEventListener("click", onCollectUrl);
  els.urlInput.addEventListener("input", () => {
    if (urlView === "done" || urlView === "error") urlView = "idle";
    renderPaste();
    paintPrimary();
  });
  els.urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      onCollectUrl();
    }
  });
  // 分享文案里常常夹着一堆话，粘进来时只留链接
  keepUrlOnPaste(els.urlInput, () => {
    urlView = "idle";
    renderPaste();
    paintPrimary();
  });

  const active = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  tab = active && active[0] ? active[0] : null;

  // 调试用：?tabUrl=...&tabId=... 直接在普通标签页里预览弹窗
  const params = new URLSearchParams(location.search);
  if (params.get("tabUrl")) {
    tab = {
      id: Number(params.get("tabId")) || null,
      url: params.get("tabUrl"),
      title: params.get("tabTitle") || ""
    };
  }

  info = tab ? collectableInfo(tab.url) : { platform: null, label: "", collectable: false };

  paint();
  renderPaste();
  initPushLine();

  const st = await chrome.runtime.sendMessage({ type: "inkstream:collect-status" }).catch(() => null);
  if (st && st.ok && st.job) {
    job = st.job;
    if (job.status === "running") {
      if (tab && sameUrl(job.url, tab.url)) {
        view = "running";
        paintPrimary();
      } else {
        // 在别的页面/素材库里起的采集，弹窗也跟着显示进度（挂在粘贴框下面）
        urlJob = job;
        urlJobId = job.id || "";
        urlView = "running";
        els.urlInput.value = job.url || "";
        applyUrlJob();
      }
    } else if (job.status === "done" && tab && sameUrl(job.url, tab.url)) {
      view = "done";
      paintPrimary();
    } else if ((job.status === "error" || job.status === "stopped") && tab && sameUrl(job.url, tab.url)) {
      view = "error";
      paintPrimary();
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "inkstream:job") {
      paintPushLine(msg.job || null);
      // 弹窗开着的时候看着任务结束：结局已经露过面，角标直接清掉
      markPushSeen(msg.job || null);
      return;
    }
    if (!msg || msg.type !== "inkstream:collect-job" || !msg.job) return;
    job = msg.job;

    if (sourceOf(job) === "url") {
      onUrlJob(job);
      return;
    }

    if (job.status === "running") view = "running";
    else if (job.status === "done") view = "done";
    else if (job.status === "error" || job.status === "stopped") view = "error";
    paintPrimary();
  });
}

/** 这条任务是从哪个入口起的：当前页面 还是 粘贴的链接 */
function sourceOf(j) {
  if (j.id && j.id === urlJobId) return "url";
  if (urlView === "running") return "url";
  return tab && j.url && sameUrl(j.url, tab.url) ? "tab" : "url";
}

function sameUrl(a, b) {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    const trim = (p) => p.replace(/\/+$/, "");
    return ua.origin === ub.origin && trim(ua.pathname) === trim(ub.pathname) &&
      ["mid", "__biz", "idx", "story_fbid", "fbid", "v", "modal_id"].every((k) => ua.searchParams.get(k) === ub.searchParams.get(k));
  } catch (e) {
    return a === b;
  }
}

function cleanTitle(title) {
  return String(title || "")
    .replace(/\s*[-|｜]\s*(小红书|Instagram|微信公众号|X|Facebook).*$/i, "")
    .replace(/\s*[•·]\s*Instagram.*$/i, "")
    .replace(/\s*\/\s*X$/, "")
    .trim();
}


/**
 * UI-26：墨川自己的页面先找已开的同类标签，没有才新开；弹窗马上要关，走 chrome.tabs.create（opener:false），
 * 等跳完再关弹窗
 */
async function openAndClose(path, opts = {}) {
  try {
    await openAppPage(path, { ...opts, opener: false });
  } catch (e) {
    /* 打不开就算了，弹窗照样关 */
  }
  window.close();
}

/** 普通左键点击才接管；中键、⌘ 点击照浏览器的习惯新开 */
function plainClick(e) {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

function bindBrand() {
  const brand = document.querySelector(".pop-brand");
  if (!brand) return;
  brand.addEventListener("click", (e) => {
    if (!plainClick(e)) return;
    e.preventDefault();
    openAndClose("index.html", { hash: "home" });
  });
}

/* ------------------------------------------------------------------ */
/* 当前页面                                                            */
/* ------------------------------------------------------------------ */

function paint() {
  paintCard();
  paintPrimary();
}

/** 当前页的图标和标题。 */
function paintCard() {
  const id = info && info.platform ? info.platform.id : "";
  els.curIcon.innerHTML = platformIcon(id, 16) || PAGE_ICON;
  els.curTitle.textContent = tab ? cleanTitle(tab.title) || tab.url : "没有可用的页面";
}

function paintPrimary() {
  els.btnCollect.dataset.tip = "";
  // 粘贴链接那条在跑：同一时间只能跑一个采集，「采集本页」只置灰、不改字（UI-44），进度画在粘贴框下面
  if (urlView === "running") {
    els.btnCollect.disabled = true;
    els.btnCollect.textContent = "采集本页";
    els.progress.classList.add("hidden");
    setHint("");
    return;
  }

  if (view === "running") {
    els.btnCollect.disabled = true;
    els.btnCollect.textContent = COLLECTING_LABEL;
    setProgress(topBar(), job && job.ratio, (job && job.label) || "处理中");
    setHint("");
    return;
  }

  els.progress.classList.add("hidden");

  if (view === "done" && job) {
    els.btnCollect.disabled = false;
    els.btnCollect.textContent = "查看这条素材";
    setHint(summaryOf(job), "ok");
    return;
  }

  if (view === "error") {
    els.btnCollect.disabled = false;
    els.btnCollect.textContent = "再试一次";
    if (job && job.status === "stopped") setHint(STOPPED_TEXT);
    else setHint((job && (job.error || job.label)) || "没读到内容，再试一次。", "error");
    return;
  }

  els.btnCollect.textContent = "采集本页";
  els.btnCollect.disabled = !(info && info.collectable && tab && tab.url);
  if (els.btnCollect.disabled) {
    els.btnCollect.dataset.tip = idleHint() || "此页面暂不支持采集，可在下方粘贴帖子链接";
  }
  setHint("");
}

function summaryOf(j) {
  const bits = [];
  if (j.imageCount) bits.push(`${j.imageCount} 张图`);
  if (j.videoCount) bits.push(`${j.videoCount} 个视频`);
  return `已存到素材库${bits.length ? ` · ${bits.join(" · ")}` : ""}${j.updated ? "（更新了原来那条）" : ""}`;
}

/** 置灰原因收在按钮的悬停提示里。 */
function idleHint() {
  if (!tab) return "没拿到当前页面。";
  if (/^chrome-extension:/.test(tab.url || "")) return "当前是墨川的页面，把帖子链接粘在下面。";
  // 已支持站点给出具体的页面类型提示。
  if (!(info && info.collectable)) return notCollectableReason(tab.url, info);
  return "";
}

/** 「采集本页」为什么是灰的：按平台和页面类型给一句能照着做的话 */
function notCollectableReason(rawUrl, found) {
  const url = String(rawUrl || "");
  if (!url) return "读不到这个页面的地址，把帖子链接粘在下面也能采。";
  if (!/^https?:/i.test(url)) return "浏览器自带的页面采不了，打开一条帖子再点，或把链接粘在下面。";
  const platform = found && found.platform;
  if (!platform) return "";

  let path = "/";
  try {
    path = new URL(url).pathname.replace(/\/+$/, "") || "/";
  } catch (e) {
    /* 解析不了就按通用说法 */
  }
  const name = platform.label;
  const POST_WORD = {
    xhs: "笔记",
    wechat: "文章",
    douyin: "作品",
    tiktok: "作品",
    kuaishou: "作品",
    zhihu: "回答或文章",
    /* @dev-only */ feishu: "文档", /* @end-dev-only */
    bilibili: "视频或动态",
    toutiao: "文章",
    douban: "日记或评论",
    /* @dev-only */ youtube: "视频", /* @end-dev-only */
    pinterest: "Pin",
    weibo: "微博"
  };
  const post = POST_WORD[platform.id] || "帖子";
  const tail = `点开一条${post}再采`;

  switch (platform.id) {
    case "xhs":
      if (path === "/" || path === "/explore") return `这是小红书首页，${tail}。`;
      if (/^\/user\/profile\//.test(path)) return `这是小红书博主主页，${tail}。`;
      if (/^\/search_result/.test(path)) return `这是小红书搜索页，${tail}。`;
      break;
    case "wechat":
      if (/^\/cgi-bin\//.test(path) || path === "/") return "这是公众号后台，采集要打开一篇已发出的文章。";
      break;
    /* @dev-only */
    case "feishu":
      if (path === "/" || path === "/drive/home" || /^\/wiki\/?$/.test(path)) return `这是飞书首页，${tail}。`;
      break;
    /* @end-dev-only */
    case "instagram":
      if (path === "/") return `这是 Instagram 首页，${tail}。`;
      if (/^\/explore/.test(path)) return `这是 Instagram 探索页，${tail}。`;
      if (/^\/[^/]+$/.test(path)) return `这是 Instagram 个人主页，${tail}。`;
      break;
    case "x":
      if (path === "/" || path === "/home") return `这是 X 的首页时间线，${tail}。`;
      if (/^\/(search|explore)/.test(path)) return `这是 X 的搜索页，${tail}。`;
      if (/^\/(notifications|messages|i)(\/|$)/.test(path)) return `这个 X 页面里没有单条帖子，${tail}。`;
      if (/^\/[^/]+$/.test(path)) return `这是 X 个人主页，${tail}。`;
      break;
    case "facebook":
      if (path === "/" || path === "/home.php") return `这是 Facebook 首页动态，${tail}。`;
      break;
    case "reddit":
      if (path === "/" || path === "/home") return `这是 Reddit 首页，${tail}。`;
      if (/^\/r\/[^/]+$/i.test(path) || /^\/r\/[^/]+\/(hot|new|top|rising)$/i.test(path)) {
        return `这是 Reddit 社区列表页，${tail}。`;
      }
      if (/^\/(user|u)\/[^/]+/i.test(path)) return `这是 Reddit 用户主页，${tail}。`;
      break;
    case "douyin":
      if (path === "/" || /^\/(jingxuan|discover|follow|friend|recommend)/.test(path)) return `这是抖音首页，${tail}。`;
      if (/^\/user\//.test(path)) return `这是抖音博主主页，${tail}。`;
      if (/^\/(search|root\/search)\//.test(path)) return `这是抖音搜索页，${tail}。`;
      break;
    case "tiktok":
      if (path === "/" || /^\/(foryou|explore|following|friends|live)(\/|$)/.test(path)) return `这是 TikTok 首页，${tail}。`;
      if (/^\/@[^/]+$/.test(path)) return `这是 TikTok 个人主页，${tail}。`;
      if (/^\/(search|tag|music)(\/|$)/.test(path)) return `这是 TikTok 搜索 / 话题页，${tail}。`;
      break;
    default:
      break;
  }
  // 英文平台名两边留空格，和「X 首页」「Instagram 首页」的排版一致
  const nm = /^[A-Za-z]/.test(name) ? ` ${name} ` : name;
  return `当前页面不是支持的${nm}${post}页，${tail}。`;
}

/** UI-86：提示行是 live region，出错时换成 role=alert 立刻播报 */
function setHint(text, kind = "") {
  setLiveNote(els.hint, text, kind, "hint");
}

function topBar() {
  return { box: els.progress, bar: els.progressBar, fill: els.progressFill, label: els.progressLabel };
}

function pasteBar() {
  return { box: els.pasteProgress, bar: els.pasteBar, fill: els.pasteFill, label: els.pasteLabel };
}

function setProgress(target, ratio, label) {
  target.box.classList.remove("hidden");
  const pct = Math.round(Math.max(0, Math.min(1, ratio || 0)) * 100);
  target.fill.style.width = `${pct}%`;
  target.fill.classList.toggle("is-live", pct < 100);
  target.bar.setAttribute("aria-valuenow", String(pct));
  target.label.textContent = label || "";
}

async function onPrimary() {
  if (view === "done" && job && job.recordId) {
    openAndClose("collect.html", { query: { id: job.recordId } });
    return;
  }
  if (!tab || !tab.url) return;

  view = "running";
  job = { ratio: 0.02, label: "打开页面…" };
  paintPrimary();

  const res = await requestCollect(tab.url, tab.id).catch((e) => ({ ok: false, error: String(e) }));

  if (!res || !res.ok) {
    view = "error";
    job = { error: (res && res.error) || "没启动起来，再试一次。" };
    paintPrimary();
    return;
  }
  job = res.job;
  paintPrimary();
}

async function onCancel() {
  const wasUrl = urlView === "running";
  await chrome.runtime.sendMessage({ type: "inkstream:collect-cancel" }).catch(() => null);

  if (wasUrl) {
    urlView = "error";
    if (urlJob) {
      urlJob.status = "stopped";
      urlJob.label = "已停止";
    }
    setPasteNote(STOPPED_TEXT);
    applyUrlJob();
    return;
  }

  view = "error";
  job = { status: "stopped", error: STOPPED_TEXT };
  paintPrimary();
}

/* ------------------------------------------------------------------ */
/* 粘贴链接                                                            */
/* ------------------------------------------------------------------ */

function setPasteNote(text, kind = "") {
  setLiveNote(els.pasteNote, text, kind, "paste-note");
}

function renderPaste() {
  const raw = els.urlInput.value.trim();

  if (urlView === "running") {
    els.btnCollectUrl.textContent = COLLECTING_LABEL;
    els.btnCollectUrl.disabled = true;
    els.btnCollectUrl.classList.remove("is-ready");
    setProgress(pasteBar(), urlJob && urlJob.ratio, (urlJob && urlJob.label) || "处理中");
    setPasteNote("弹窗可以关，采集会继续在后台跑。");
    return;
  }
  els.pasteProgress.classList.add("hidden");

  if (urlView === "done" && !raw) {
    els.btnCollectUrl.textContent = "查看";
    els.btnCollectUrl.disabled = false;
    els.btnCollectUrl.classList.remove("is-ready");
    return;
  }

  const issue = raw ? pasteIssue(raw, { compact: true }) : "";

  els.btnCollectUrl.textContent = urlView === "error" ? "重试" : "采集";
  els.btnCollectUrl.disabled = !raw || !!issue;
  els.btnCollectUrl.classList.toggle("is-ready", !!(raw && !issue));

  if (urlView !== "error") {
    setPasteNote(issue && raw ? issue : "");
  }
}

/** 粘贴链接采集：和当前页那条走同一个后台任务，只是换了个来源 */
async function onCollectUrl() {
  if (urlView === "running") return;

  const raw = els.urlInput.value.trim();
  if (urlView === "done" && !raw && lastUrlRecordId) {
    openAndClose("collect.html", { query: { id: lastUrlRecordId } });
    return;
  }

  const issue = pasteIssue(raw, { compact: true });
  if (issue) {
    setPasteNote(issue, "error");
    els.urlInput.focus();
    return;
  }
  const url = extractUrl(raw);

  els.urlInput.value = url;
  urlView = "running";
  urlJob = { status: "running", url, ratio: 0.02, label: "打开页面…" };
  applyUrlJob();

  const res = await requestCollect(url, tab?.id).catch((e) => ({
    ok: false,
    error: String((e && e.message) || e)
  }));

  if (!res || !res.ok) {
    urlView = "error";
    urlJob = { ...(urlJob || {}), status: "error", error: (res && res.error) || "没启动起来" };
    setPasteNote(urlJob.error, "error");
    applyUrlJob();
    return;
  }

  urlJob = res.job;
  urlJobId = (res.job && res.job.id) || "";
  applyUrlJob();
}


/**
 * 次级入口（采集库 / 写长文 / 发图文 / 传视频）。图标、名称都来自 entries.js，和首页同一套。
 * UI-35：弹窗里的长文 / 图文是「新开一篇」（?new=1），名字写成动作，和首页「打开上次那篇」的卡片区分开。
 * UI-26：采集库复用已开的标签；新开一篇的一定新开（reuse:false）。
 */
function renderEntries() {
  const box = document.getElementById("entry-actions");
  if (!box) return;
  const { tasks, content } = entryGroups();
  const card = (e) => {
    const label = e.fresh && e.freshLabel ? e.freshLabel : e.label;
    const title = e.fresh ? ` title="新开一篇"` : "";
    return `
      <a class="pop-entry" href="${e.href}${e.fresh ? "?new=1" : ""}" target="_blank" data-entry="${e.key}"${title}>
        <span>${label}</span>
      </a>`;
  };
  const group = (items, label, cls) => `
    <div class="pop-group ${cls}" role="group" aria-label="${label}">
      ${items.map(card).join("")}
    </div>`;
  box.innerHTML = `
    <div class="pop-shortcuts">
      ${tasks.length ? group(tasks, "任务工具", "pop-tasks") : ""}
      ${group(content, "内容工作区", "pop-content")}
    </div>
    <nav class="pop-links" aria-label="计划与记录">${HOME_VIEWS.map(view => `
      <a href="${view.href}" data-view="${view.key}" target="_blank">
        <img src="home-art/${view.key}.svg" width="24" height="21" alt="" />
        <span>${view.label}</span>
      </a>`).join("")}</nav>`;
  box.addEventListener("click", (ev) => {
    const a = ev.target.closest("a");
    if (!a || !plainClick(ev)) return;
    const view = HOME_VIEWS.find(item => item.key === a.dataset.view);
    if (view) {
      ev.preventDefault();
      return openAndClose(view.href);
    }
    const entry = ENTRIES.find((e) => e.key === a.dataset.entry);
    if (!entry) return;
    ev.preventDefault();
    openAndClose(entry.href, entry.fresh ? { query: { new: 1 }, reuse: false } : {});
  });
}

function applyUrlJob() {
  paintPrimary();
  renderPaste();
}

function onUrlJob(j) {
  if (j.status === "running") {
    urlView = "running";
    urlJob = j;
  } else if (j.status === "done") {
    urlView = "done";
    lastUrlRecordId = j.recordId || "";
    els.urlInput.value = "";
    const bits = [];
    if (j.imageCount) bits.push(`${j.imageCount} 张图`);
    if (j.videoCount) bits.push(`${j.videoCount} 个视频`);
    setPasteNote(`已存到素材库${bits.length ? ` · ${bits.join(" · ")}` : ""}${j.updated ? "（更新了原来那条）" : ""}`, "ok");
  } else if (j.status === "stopped") {
    urlView = "error";
    setPasteNote(STOPPED_TEXT);
  } else {
    urlView = "error";
    setPasteNote(j.error || j.label || "没读到内容，再试一次。", "error");
  }
  applyUrlJob();
}


/* ------------------------------------------------------------------ */
/* 上一次推送（UI-71）                                                  */
/* ------------------------------------------------------------------ */

async function initPushLine() {
  if (!els.pushLine) return;
  let pj = null;
  const res = await chrome.runtime.sendMessage({ type: "inkstream:get-job" }).catch(() => null);
  if (res && res.ok) {
    pj = res.job || null;
  } else {
    // 后台没回（刚被回收、或调试页里）：直接读存储
    const got = await chrome.storage.local.get(PUSH_JOB_KEY).catch(() => null);
    pj = (got && got[PUSH_JOB_KEY]) || null;
  }
  paintPushLine(pj);
  markPushSeen(pj);
}

/**
 * 打开弹窗就算看过这次推送的结局：让工具栏角标立刻让位，别让 ✓ / ! 一直压在图标上。
 * 过期的结果也一起清（弹窗里不一定还显示），和编辑器推送面板的 markBadgeSeen 一个口径。
 */
function markPushSeen(pj) {
  // 过期的结果也照样清：角标可能因为没再重画而一直挂着，弹窗一开就先把它撤掉
  if (!pj || pj.status === "running" || pj.badgeSeen) return;
  chrome.runtime
    .sendMessage({ type: "inkstream:job-seen", jobId: pj.id })
    .then((res) => {
      if (res && res.ok) return;
      return markSeenInStorage(pj);
    })
    .catch(() => markSeenInStorage(pj));
}

/** 后台没回（刚被回收、或调试页里）：直接写存储，下一次重画角标也不会把它抢回来 */
async function markSeenInStorage(pj) {
  const got = await chrome.storage.local.get(PUSH_JOB_KEY).catch(() => null);
  const stored = got && got[PUSH_JOB_KEY];
  if (!stored || String(stored.id) !== String(pj.id)) return;
  stored.badgeSeen = true;
  await chrome.storage.local.set({ [PUSH_JOB_KEY]: stored }).catch(() => {});
}

/** 和编辑器同一个口径（shared/job.js 的 isJobFresh）：在跑的、或结束 30 分钟以内的才算 */
function pushJobFresh(pj) {
  return !!(pj && Array.isArray(pj.platforms) && pj.platforms.length && isJobFresh(pj));
}

function paintPushLine(pj) {
  pushJob = pj;
  const line = els.pushLine;
  if (!line) return;
  if (!pushJobFresh(pj)) {
    line.classList.add("hidden");
    line.textContent = "";
    return;
  }
  const sum = summarizeJob(pj);
  const doc = pj.doc || {};
  const kind = doc.kind || "article";
  const title = kind === "video" ? doc.title || "未命名视频" : titleOr(doc.title, kind);
  // 标题太长时只截标题，结局那半句一定看得见
  let lead;
  let tail;
  if (sum.tone === "running") {
    const c = sum.counts;
    const finished = c.total - c.running - c.pending;
    lead = "正在推送《";
    tail = `》 · ${finished} / ${c.total || 1}`;
  } else {
    lead = "上次推送《";
    tail = `》 · ${sum.short || "推送结束"}`;
  }
  const mixed = sum.tone !== "running" && tail.length > 16;
  const text = `${lead}${title}${tail}`;

  line.textContent = "";
  line.dataset.tone = sum.tone;
  line.title = sum.long || text;
  const dot = document.createElement("span");
  dot.className = "push-dot";
  dot.setAttribute("aria-hidden", "true");
  const span = document.createElement("span");
  span.className = "push-text";
  if (mixed) span.classList.add("is-mixed");
  span.setAttribute("aria-label", text);
  const leadEl = document.createElement("span");
  if (mixed) {
    lead = "上次推送 · ";
    tail = sum.short;
  }
  leadEl.textContent = lead;
  const titleEl = document.createElement("span");
  titleEl.className = "push-title";
  titleEl.textContent = title;
  const tailEl = document.createElement("span");
  tailEl.textContent = tail;
  span.append(leadEl, titleEl, tailEl);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pop-link push-view";
  btn.textContent = "查看";
  btn.title = kind === "video" ? "打开视频页查看推送记录" : `打开这篇${kind === "photo" ? "图文" : "长文"}，看每个平台的结果`;
  btn.addEventListener("click", openPushedDoc);
  line.append(dot, span, btn);
  line.classList.remove("hidden");
}

/** 「查看」：打开推送的那一篇（已经开着同一篇的标签就切过去），推送面板会自己接上这次的结果 */
function openPushedDoc() {
  const doc = (pushJob && pushJob.doc) || {};
  if (doc.kind === "video") return openAndClose("video.html");
  const page = doc.kind === "photo" ? "photo.html" : "editor.html";
  const id = doc.id ? String(doc.id) : "";
  if (!id) {
    openAndClose(page);
    return;
  }
  openAndClose(page, {
    query: { doc: id },
    match: (url) => url.searchParams.get("doc") === id
  });
}
