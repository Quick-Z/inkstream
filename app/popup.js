/**
 * 墨川 inkstream — 工具栏弹窗
 *
 * 在任意平台帖子上点图标：认页面、一键采集、看进度，
 * 也能把帖子链接粘进来直接采。采集本体在 background 里跑，弹窗关掉也继续。
 *
 * 界面刻意做得薄：卡片只留平台图标和标题，状态都收在按钮和一行提示里。
 */

import { extractUrl } from "../shared/platforms.js";
import { platformIcon } from "../shared/brand-icons.js";
import { collectableInfo } from "../shared/collect-core.js";
import { ENTRIES, ENTRY_ICONS } from "./entries.js";
import { renderVersionFooter } from "./version.js";

/** 认不出平台时用的普通网页图标 */
const PAGE_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.2 12h17.6"/><path d="M12 3c3.4 4 3.4 14 0 18"/><path d="M12 3c-3.4 4-3.4 14 0 18"/></svg>`;

const els = {};
let tab = null;
let info = null;
let job = null;
let view = "idle"; // idle | running | done | error — 当前页面这条线
let urlJob = null;
let urlView = "idle"; // idle | running | done | error — 粘贴链接这条线
let urlJobId = "";
let lastUrlRecordId = "";

document.addEventListener("DOMContentLoaded", init);

async function init() {
  [
    "cur-icon", "cur-title",
    "btn-collect", "progress", "progress-bar", "progress-fill", "progress-label", "btn-cancel",
    "hint", "btn-settings", "url-input", "btn-collect-url", "paste-note"
  ].forEach((id) => {
    els[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  });

  renderEntries();
  renderVersionFooter(document.getElementById("ver-foot"), { popup: true });

  els.btnSettings.addEventListener("click", () => {
    // from=popup：设置页据此知道自己没有上一页，按钮显示「回到首页」
    chrome.tabs.create({ url: chrome.runtime.getURL("app/settings.html") + "?from=popup" });
    window.close();
  });
  els.btnCollect.addEventListener("click", onPrimary);
  els.btnCancel.addEventListener("click", onCancel);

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
  els.urlInput.addEventListener("paste", (e) => {
    const text = e.clipboardData ? e.clipboardData.getData("text") : "";
    const url = extractUrl(text);
    if (!url) return;
    // 分享文案里常常夹着一堆话，粘进来时只留链接
    e.preventDefault();
    els.urlInput.value = url;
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

  const st = await chrome.runtime.sendMessage({ type: "inkstream:collect-status" }).catch(() => null);
  if (st && st.ok && st.job) {
    job = st.job;
    if (job.status === "running") {
      if (tab && sameUrl(job.url, tab.url)) {
        view = "running";
        paintPrimary();
      } else {
        // 在别的页面/素材库里起的采集，弹窗也跟着显示进度
        urlJob = job;
        urlJobId = job.id || "";
        urlView = "running";
        els.urlInput.value = job.url || "";
        applyUrlJob();
      }
    } else if (job.status === "done" && tab && sameUrl(job.url, tab.url)) {
      view = "done";
      paintPrimary();
    } else if (job.status === "error" && tab && sameUrl(job.url, tab.url)) {
      view = "error";
      paintPrimary();
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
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
    return ua.hostname === ub.hostname && trim(ua.pathname) === trim(ub.pathname);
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

/* ------------------------------------------------------------------ */
/* 当前页面                                                            */
/* ------------------------------------------------------------------ */

function paint() {
  paintCard();
  paintPrimary();
}

/** 卡片只有一行信息：平台图标 + 标题 */
function paintCard() {
  const id = info && info.platform ? info.platform.id : "";
  els.curIcon.innerHTML = platformIcon(id, 16) || PAGE_ICON;
  els.curTitle.textContent = tab ? cleanTitle(tab.title) || tab.url : "没有可用的页面";
}

function paintPrimary() {
  // 粘贴链接那条在跑，进度以它为准
  if (urlView === "running") {
    els.btnCollect.disabled = true;
    els.btnCollect.textContent = "采集中…";
    setProgress(urlJob && urlJob.ratio, (urlJob && urlJob.label) || "处理中");
    setHint("弹窗可以关，采集会继续在后台跑。");
    return;
  }

  if (view === "running") {
    els.btnCollect.disabled = true;
    els.btnCollect.textContent = "采集中…";
    setProgress(job && job.ratio, (job && job.label) || "处理中");
    setHint("弹窗可以关，采集会继续在后台跑。");
    return;
  }

  els.progress.classList.add("hidden");

  if (view === "done" && job) {
    els.btnCollect.disabled = false;
    els.btnCollect.textContent = "查看这条素材";
    setHint(summaryOf(job));
    return;
  }

  if (view === "error") {
    els.btnCollect.disabled = false;
    els.btnCollect.textContent = "再试一次";
    setHint((job && (job.error || job.label)) || "没读到内容，再试一次。", "error");
    return;
  }

  els.btnCollect.textContent = "采集本页";
  els.btnCollect.disabled = !(info && info.collectable && tab && tab.url);
  setHint(idleHint());
}

function summaryOf(j) {
  const bits = [];
  if (j.imageCount) bits.push(`${j.imageCount} 张图`);
  if (j.videoCount) bits.push(`${j.videoCount} 个视频`);
  return `已存到素材库${bits.length ? ` · ${bits.join(" · ")}` : ""}${j.updated ? "（更新了原来那条）" : ""}`;
}

/** 没在跑、也没跑完时，只在不方便采的情况下说一句话 */
function idleHint() {
  if (!tab) return "没拿到当前页面。";
  if (/^chrome-extension:/.test(tab.url)) return "当前是墨川的页面，把帖子链接粘在下面。";
  // 认不出是帖子时不解释原因：按钮本来就是禁用的，多一句反而啰嗦
  return "";
}

function setHint(text, kind = "") {
  const has = !!text;
  els.hint.textContent = has ? text : "";
  els.hint.className = "hint" + (has ? "" : " hidden") + (kind ? ` is-${kind}` : "");
}

function setProgress(ratio, label) {
  els.progress.classList.remove("hidden");
  const pct = Math.round(Math.max(0, Math.min(1, ratio || 0)) * 100);
  els.progressFill.style.width = `${pct}%`;
  els.progressFill.classList.toggle("is-live", pct < 100);
  els.progressBar.setAttribute("aria-valuenow", String(pct));
  els.progressLabel.textContent = label || "";
}

async function onPrimary() {
  if (view === "done" && job && job.recordId) {
    chrome.tabs.create({ url: chrome.runtime.getURL("app/collect.html") + `?id=${encodeURIComponent(job.recordId)}` });
    window.close();
    return;
  }
  if (!tab || !tab.url) return;

  view = "running";
  job = { ratio: 0.02, label: "打开页面…" };
  paintPrimary();

  const res = await chrome.runtime.sendMessage({
    type: "inkstream:collect-start",
    url: tab.url,
    tabId: tab.id
  }).catch((e) => ({ ok: false, error: String(e) }));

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
      urlJob.label = "已取消";
    }
    setPasteNote("这次先停了，需要的话再采一次。");
    applyUrlJob();
    return;
  }

  view = "error";
  job = { error: "这次先停了，需要的话再采一次。" };
  paintPrimary();
}

/* ------------------------------------------------------------------ */
/* 粘贴链接                                                            */
/* ------------------------------------------------------------------ */

function setPasteNote(text, kind = "") {
  els.pasteNote.textContent = text || "";
  els.pasteNote.className = "paste-note" + (text ? "" : " hidden") + (kind ? ` is-${kind}` : "");
}

/** 这段输入为什么还不能采；能采就返回空串 */
function pasteIssue(raw) {
  if (!raw) return "先把帖子的链接粘进来";
  const url = extractUrl(raw);
  if (!url) return "没认出链接，粘贴完整的帖子地址试试";
  const found = collectableInfo(url);
  if (!found.platform) return "暂时只认公众号、小红书、Instagram、X、Facebook 的帖子链接";
  if (!found.collectable) return "这个地址不是一条帖子，打开具体那条再复制";
  return "";
}

function renderPaste() {
  const raw = els.urlInput.value.trim();

  if (urlView === "running") {
    els.btnCollectUrl.textContent = "采集中";
    els.btnCollectUrl.disabled = true;
    els.btnCollectUrl.classList.remove("is-ready");
    return;
  }

  if (urlView === "done" && !raw) {
    els.btnCollectUrl.textContent = "查看";
    els.btnCollectUrl.disabled = false;
    els.btnCollectUrl.classList.remove("is-ready");
    return;
  }

  const issue = raw ? pasteIssue(raw) : "";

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
    chrome.tabs.create({ url: chrome.runtime.getURL("app/collect.html") + `?id=${encodeURIComponent(lastUrlRecordId)}` });
    window.close();
    return;
  }

  const issue = pasteIssue(raw);
  if (issue) {
    setPasteNote(issue, "error");
    els.urlInput.focus();
    return;
  }
  const url = extractUrl(raw);

  els.urlInput.value = url;
  urlView = "running";
  urlJob = { status: "running", url, ratio: 0.02, label: "打开页面…" };
  setPasteNote("");
  applyUrlJob();

  const res = await chrome.runtime.sendMessage({ type: "inkstream:collect-start", url }).catch((e) => ({
    ok: false,
    error: String((e && e.message) || e)
  }));

  if (!res || !res.ok) {
    urlView = "error";
    urlJob = { ...(urlJob || {}), status: "error", error: (res && res.error) || "没启动起来" };
    applyUrlJob();
    return;
  }

  urlJob = res.job;
  urlJobId = (res.job && res.job.id) || "";
  applyUrlJob();
}

/** 三个次级入口：素材库 / 长文 / 图文。图标注、名称都来自 entries.js，和首页同一套 */
function renderEntries() {
  const box = document.getElementById("entry-actions");
  if (!box) return;
  box.innerHTML = ENTRIES.map(
    (e) => `
      <a class="pop-entry" href="${e.href}${e.fresh ? "?new=1" : ""}" target="_blank" rel="noreferrer">
        <span aria-hidden="true">${ENTRY_ICONS[e.key] || ""}</span>
        <span>${e.label}</span>
      </a>`
  ).join("");
}

function applyUrlJob() {
  paintPrimary();
  renderPaste();
}

function onUrlJob(j) {
  if (j.status === "running") {
    urlView = "running";
  } else if (j.status === "done") {
    urlView = "done";
    lastUrlRecordId = j.recordId || "";
    els.urlInput.value = "";
    const bits = [];
    if (j.imageCount) bits.push(`${j.imageCount} 张图`);
    if (j.videoCount) bits.push(`${j.videoCount} 个视频`);
    setPasteNote(`已存到素材库${bits.length ? ` · ${bits.join(" · ")}` : ""}${j.updated ? "（更新了原来那条）" : ""}`, "ok");
  } else {
    urlView = "error";
    setPasteNote(j.error || j.label || "没读到内容，再试一次。", "error");
  }
  applyUrlJob();
}
