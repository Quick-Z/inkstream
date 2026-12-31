/**
 * 墨川 — 视频发布页
 *
 * 一份草稿（第一版只有一份）：一个视频 + 标题 + 正文。存在 IndexedDB（shared/video-draft.js），
 * 刷新、关掉再开都还在。视频可以从电脑选，也可以从采集库「发视频」带过来。
 *
 * 推送时载荷里只有标题、正文和视频的「取件码」（token）；视频文件由后台推每个平台前
 * 分块送进那个平台的页面（background.js sendVideoToTab），不经过这里。
 */

import { platformKey } from "./keys.js";
import { isJobFresh } from "../shared/job.js";
import { startPushJob } from "../shared/push-client.js";
import { createPushPanel } from "./push-panel.js";
import { videoDelivery } from "./push-options.js";
import { modalOpen } from "./push-dialog.js";
import { initEditorActions } from "./editor-actions.js";
import { platformIcon } from "../shared/brand-icons.js";
import { PLATFORMS as SITE_PLATFORMS } from "../shared/platforms.js";
import { toast, confirmDialog } from "./delete-undo.js";
import { paintSaveState } from "./save-state.js";
import { renderSourceBar } from "./source-bar.js";
import { pushSummaryText, LOGIN_EVENT } from "./push-login.js";
import { openAppPage } from "./nav.js";
import { BODY_WRAP_KEY, loadBodyWrap, wrapFor, wrapNote } from "../shared/body-wrap.js";
import { savedPlan, mediaVariants } from "./platform-content.js";
import { editKey, readPlatformEdits } from "../shared/platform-edits.js";
import { platformControl, renderIssueCount, confirmPlatformPlans } from "./platform-editor.js";
import {
  VIDEO_PLATFORMS,
  VIDEO_MAX_BYTES,
  loadVideoDraft,
  loadVideoDraftFile,
  saveVideoDraftFile,
  saveVideoDraftMeta,
  clearVideoDraft
} from "../shared/video-draft.js";

const SELECTION_KEY = "inkstream:video-selection";
const TITLE_MAX = 100;
const BODY_MAX = 5000;

/** 推送 id → 站点（图标 / 文字色块用） */
const SITE_OF = {
  xhs_video: "xhs",
  wechat_video: "wechat",
  douyin_video: "douyin",
  bilibili_video: "bilibili",
  tiktok_video: "tiktok",
  instagram_video: "instagram",
  youtube_video: "youtube"
};

/**
 * 各平台对视频本身的要求（只提醒，不拦）：时长秒数、大小字节。
 * 数字取自各平台网页上传页的说明（2026-12），平台改了以页面为准。
 */
const VIDEO_RULES = {
  xhs_video: { maxSeconds: 60 * 60, maxBytes: 20 * 1024 ** 3 },
  wechat_video: { maxSeconds: 0, maxBytes: 1 * 1024 ** 3 },
  douyin_video: { maxSeconds: 60 * 60, maxBytes: 16 * 1024 ** 3 },
  bilibili_video: { maxSeconds: 10 * 60 * 60, maxBytes: 16 * 1024 ** 3 },
  tiktok_video: { maxSeconds: 60 * 60, maxBytes: 10 * 1024 ** 3 },
  instagram_video: { maxSeconds: 15 * 60, maxBytes: 4 * 1024 ** 3 },
  youtube_video: { maxSeconds: 0, maxBytes: 0 }
};

const els = {};
const state = {
  title: "",
  body: "",
  file: null, // { name, type, size, duration?, width?, height? }
  source: null,
  selection: {},
  running: false,
  job: null,
  jobSeenAt: 0
};
let previewUrl = "";
let saveTimer = null;
let savingText = null;
let textDirty = false;
let changingFile = false;
let pushPreparing = false;

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  [
    "save-state",
    "stat-video",
    "btn-pick-video",
    "btn-pick-video-2",
    "btn-push",
    "btn-settings",
    "workspace",
    "source-bar",
    "video-stage",
    "video-empty",
    "video-preview",
    "video-info",
    "video-name",
    "video-facts",
    "btn-replace-video",
    "btn-clear-video",
    "btn-clear-draft",
    "video-legacy-note",
    "video-checks",
    "title-input",
    "title-count",
    "body-input",
    "body-count",
    "video-input",
    "push-modal",
    "platform-list",
    "btn-close-modal",
    "btn-cancel-push",
    "btn-start-push",
    "btn-toggle-all",
    "push-summary",
    "push-progress",
    "push-bar-fill",
    "push-progress-label",
    "job-fab",
    "job-fab-text",
    "toast"
  ].forEach((id) => {
    els[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  });

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "inkstream:job" && isJobFresh(msg.job)) pushPanel().render(msg.job);
    });
  }

  restoreSelection();
  renderPlatformList();
  watchBodyWrap();
  bindEvents();
  pushPanel();
  await loadDraft();
  initEditorActions({
    entry: "video",
    readDraft: () => state.file ? {
      id: state.file.editId, title: state.title.trim() || state.file.name || "未命名视频", updatedAt: loadedAt
    } : null,
    flush: async () => {
      if (changingFile) throw new Error("正在更新视频，请稍后重试");
      if (saveTimer || (textDirty && !savingText)) await saveText();
      else await savingText;
      const latest = await loadVideoDraft();
      if (!latest?.file || latest.file.editId !== state.file?.editId) throw new Error("视频已更换，请重新打开视频页核对。");
    },
    pending: () => changingFile || textDirty || savingText
  });
  pushPanel().restore().catch(() => {});

  // 采集库在别的标签页里把新视频带过来时，切回这页就重新读一次
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") loadDraft({ onlyIfNewer: true }).catch(() => {});
  });
}

let loadedAt = 0;
async function loadDraft({ onlyIfNewer = false } = {}) {
  const draft = await loadVideoDraft().catch(() => null);
  if (onlyIfNewer && (changingFile || textDirty || savingText || !draft || (draft.updatedAt || 0) <= loadedAt)) return;
  loadedAt = (draft && draft.updatedAt) || Date.now();
  state.title = (draft && draft.title) || "";
  state.body = (draft && draft.body) || "";
  state.file = (draft && draft.file) || null;
  state.source = (draft && draft.source) || null;
  els.titleInput.value = state.title;
  els.bodyInput.value = state.body;
  renderCounts();
  renderSource();
  const blob = state.file ? await loadVideoDraftFile(videoSource().docId).catch(() => null) : null;
  if (state.file && !blob) state.file = null;
  showVideo(blob);
  renderPlatformList();
  paintSaveState(els.saveState, draft ? "saved" : "idle");
}

/* ------------------------------------------------------------------ */
/* 视频                                                                */
/* ------------------------------------------------------------------ */

function showVideo(blob) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = "";
  const has = !!(blob && state.file);
  els.videoEmpty.hidden = has;
  els.videoPreview.hidden = !has;
  els.videoInfo.hidden = !has;
  els.btnPickVideo2.hidden = has;
  els.btnReplaceVideo.hidden = !has;
  els.btnClearVideo.hidden = !has;
  els.btnPickVideo.querySelector("span").textContent = has ? "更换视频" : "选择视频";
  els.btnClearDraft.disabled = !has && !state.title && !state.body;
  els.videoLegacyNote.hidden = !has || !!state.file.editId;
  els.videoStage.classList.toggle("has-video", has);
  if (has) {
    previewUrl = URL.createObjectURL(blob);
    els.videoPreview.src = previewUrl;
  } else {
    els.videoPreview.removeAttribute("src");
    els.videoPreview.load();
  }
  renderVideoInfo();
}

function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function durationText(sec) {
  const s = Math.round(Number(sec) || 0);
  if (!s) return "";
  const m = Math.floor(s / 60);
  return m ? `${m} 分 ${String(s % 60).padStart(2, "0")} 秒` : `${s} 秒`;
}

function renderVideoInfo() {
  const f = state.file;
  els.statVideo.closest(".doc-meta").classList.toggle("is-empty", !f);
  els.statVideo.textContent = f ? `${sizeText(f.size)}${f.duration ? " · " + durationText(f.duration) : ""}` : "";
  if (!f) {
    els.videoChecks.hidden = true;
    return;
  }
  els.videoName.textContent = f.name;
  els.videoName.title = f.name;
  const facts = [sizeText(f.size)];
  if (f.duration) facts.push(durationText(f.duration));
  if (f.width && f.height) facts.push(`${f.width}×${f.height}${f.height > f.width ? " 竖屏" : f.height === f.width ? " 方形" : " 横屏"}`);
  els.videoFacts.textContent = facts.join(" · ");
  renderChecks();
}

/** 按勾选的平台列出这条视频可能过不去的地方（只提醒） */
function videoIssues(ids = selectedIds()) {
  const f = state.file;
  if (!f) return [];
  const out = [];
  for (const id of ids) {
    const rule = VIDEO_RULES[id] || {};
    const name = platformName(id);
    if (rule.maxBytes && f.size > rule.maxBytes) out.push(`${name}：网页版单个视频最大 ${sizeText(rule.maxBytes)}，这条 ${sizeText(f.size)}，多半传不上去`);
    if (rule.maxSeconds && f.duration && f.duration > rule.maxSeconds) {
      out.push(`${name}：网页版最长 ${durationText(rule.maxSeconds)}，这条 ${durationText(f.duration)}，多半传不上去`);
    }
  }
  if (ids.includes("instagram_video") && f.width && f.height && f.width > f.height) {
    out.push("Instagram Reels：横屏视频会被裁成竖屏显示，最好用 9:16 的竖屏视频");
  }
  if (f.type && !/mp4|quicktime/.test(f.type) && ids.some((id) => id !== "youtube_video" && id !== "bilibili_video")) {
    out.push(`这条是 ${f.type.split("/")[1] || f.type} 格式，部分平台可能只收 mp4 / mov`);
  }
  return out;
}

function renderChecks() {
  const issues = videoIssues();
  els.videoChecks.hidden = !issues.length;
  els.videoChecks.innerHTML = "";
  issues.forEach((t) => {
    const li = document.createElement("li");
    li.textContent = t;
    els.videoChecks.appendChild(li);
  });
}

async function takeFile(file) {
  if (!file || changingFile || modalOpen()) return;
  if (!/^video\//.test(file.type || "") && !/\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name || "")) {
    toast("这不是视频文件，换一个 mp4 / mov 试试", { tone: "error" });
    return;
  }
  if (file.size > VIDEO_MAX_BYTES) {
    toast("视频超过 2GB，墨川一次推不了这么大的文件，先压缩一下", { tone: "error" });
    return;
  }
  if (state.running || pushPreparing) {
    toast("正在推送，推完再换视频", { tone: "error" });
    return;
  }
  const previous = videoSource().docId;
  if (state.file && !await confirmDialog({
    title: "更换视频？",
    text: `「${file.name}」将替换「${state.file.name}」。标题和简介会保留，各平台单独调整的内容会清除，原来的计划和推送记录不会转到新视频。`,
    confirmLabel: "更换视频"
  })) return;
  if (changingFile || state.running || pushPreparing) return;
  changingFile = true;
  try {
    const current = await loadVideoDraft();
    if ((current?.file ? current.file.editId || "legacy" : null) !== previous || videoSource().docId !== previous) {
      return toast("视频已更换，请重新打开视频页核对。", { tone: "error" });
    }
    paintSaveState(els.saveState, "saving", "保存视频中…");
    const blob = file.type ? file : new Blob([file], { type: "video/mp4" });
    // 自己选的视频：之前从采集库带来的出处作废
    const next = await saveVideoDraftFile(blob, file.name, { source: null, title: state.title, body: state.body });
    state.file = next.file;
    state.source = null;
    loadedAt = next.updatedAt;
    renderSource();
    showVideo(blob);
    renderPlatformList();
    if (state.title !== next.title || state.body !== next.body) scheduleSave();
    else {
      clearTimeout(saveTimer);
      saveTimer = null;
      textDirty = false;
      paintSaveState(els.saveState, "saved", "已保存");
    }
  } catch (e) {
    paintSaveState(els.saveState, "error", "保存失败");
    toast("视频没存下来：" + String((e && e.message) || e) + "（可能是磁盘空间不够）", { tone: "error" });
  } finally {
    changingFile = false;
  }
}

/** 视频读出时长和尺寸后记进草稿（提醒要用） */
function onMeta() {
  const v = els.videoPreview;
  if (!state.file || !v.duration || !Number.isFinite(v.duration)) return;
  const patch = { duration: Math.round(v.duration), width: v.videoWidth || 0, height: v.videoHeight || 0 };
  if (state.file.duration === patch.duration && state.file.width === patch.width) return;
  state.file = { ...state.file, ...patch };
  renderVideoInfo();
  saveVideoDraftMeta({ file: state.file }, videoSource().docId).catch(() => {});
}

async function clearVideo() {
  if (changingFile || modalOpen()) return;
  if (state.running || pushPreparing) {
    toast("正在推送，推完再清空", { tone: "error" });
    return;
  }
  const previous = videoSource().docId;
  const ok = await confirmDialog({
    title: "清空视频草稿？",
    text: "视频、标题、简介和各平台的调整都会清除，不能撤销。原来的计划和推送记录会保留。",
    confirmLabel: "清空草稿"
  });
  if (!ok || changingFile || state.running || pushPreparing) return;
  changingFile = true;
  try {
    await clearVideoDraft(previous);
  } catch (e) {
    return toast(e.message || "视频清空失败", { tone: "error" });
  } finally {
    changingFile = false;
  }
  clearTimeout(saveTimer);
  saveTimer = null;
  textDirty = false;
  state.title = "";
  state.body = "";
  state.file = null;
  state.source = null;
  els.titleInput.value = "";
  els.bodyInput.value = "";
  renderCounts();
  renderSource();
  showVideo(null);
  renderPlatformList();
  els.btnPickVideo2.focus({ preventScroll: true });
  paintSaveState(els.saveState, "idle");
}

function renderSource() {
  const src = state.source;
  if (!src || !els.sourceBar) {
    if (els.sourceBar) els.sourceBar.hidden = true;
    return;
  }
  try {
    renderSourceBar(els.sourceBar, src);
  } catch (e) {
    els.sourceBar.hidden = true;
  }
}

/* ------------------------------------------------------------------ */
/* 标题 / 正文                                                          */
/* ------------------------------------------------------------------ */

function renderCounts() {
  const t = [...state.title].length;
  const b = [...state.body].length;
  els.btnClearDraft.disabled = !state.file && !t && !b;
  els.titleCount.textContent = `${t} / ${TITLE_MAX}`;
  els.titleCount.classList.toggle("over", t > 20);
  els.titleCount.title = t > 20 ? "超过 20 字：推到小红书时会截掉后面的字" : "";
  els.bodyCount.textContent = String(b);
  els.bodyCount.classList.toggle("over", b > 1000);
  els.bodyCount.title = b > 120 ? "超过 120 字：公众号视频介绍会截掉后面的字" : "";
}

function scheduleSave() {
  textDirty = true;
  paintSaveState(els.saveState, "dirty", "未保存");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveText, 600);
}

async function saveText() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const id = videoSource().docId;
  const task = saveVideoDraftMeta({ title: state.title, body: state.body }, id);
  savingText = task;
  try {
    const next = await task;
    if (task !== savingText || saveTimer || id !== videoSource().docId) return;
    textDirty = false;
    loadedAt = next.updatedAt;
    paintSaveState(els.saveState, "saved", "已保存");
  } catch (e) {
    if (task === savingText && !saveTimer && id === videoSource().docId) paintSaveState(els.saveState, "error", "保存失败");
  } finally {
    if (task === savingText) savingText = null;
  }
}

/* ------------------------------------------------------------------ */
/* 事件                                                                */
/* ------------------------------------------------------------------ */

function bindEvents() {
  window.addEventListener("storage", e => {
    if (state.file && e.key === editKey("video", videoSource().docId)) updateSummary();
  });
  const pick = () => els.videoInput.click();
  els.btnPickVideo.addEventListener("click", pick);
  els.btnPickVideo2.addEventListener("click", pick);
  els.btnReplaceVideo.addEventListener("click", pick);
  els.btnClearVideo.addEventListener("click", () => clearVideo());
  els.btnClearDraft.addEventListener("click", () => clearVideo());
  els.videoInput.addEventListener("change", () => {
    const f = els.videoInput.files && els.videoInput.files[0];
    els.videoInput.value = "";
    takeFile(f);
  });
  els.videoPreview.addEventListener("loadedmetadata", onMeta);

  const stage = els.videoStage;
  stage.addEventListener("dragover", (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    stage.classList.add("is-drop");
  });
  stage.addEventListener("dragleave", () => stage.classList.remove("is-drop"));
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    stage.classList.remove("is-drop");
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    takeFile(f);
  });

  els.titleInput.addEventListener("input", () => {
    state.title = els.titleInput.value.slice(0, TITLE_MAX);
    if (els.titleInput.value !== state.title) els.titleInput.value = state.title;
    renderCounts();
    scheduleSave();
  });
  els.bodyInput.addEventListener("input", () => {
    state.body = els.bodyInput.value.slice(0, BODY_MAX);
    if (els.bodyInput.value !== state.body) els.bodyInput.value = state.body;
    renderCounts();
    scheduleSave();
  });

  if (els.btnSettings) els.btnSettings.addEventListener("click", () => openAppPage("settings.html").catch(() => {}));
  els.btnPush.title = `推送（${platformKey("⌘Enter")}）`;
  els.btnPush.addEventListener("click", () => pushPanel().open());
  els.btnCloseModal.addEventListener("click", () => pushPanel().close());
  els.btnCancelPush.addEventListener("click", () => pushPanel().close());
  els.btnStartPush.addEventListener("click", () => pushPanel().primary());
  els.btnToggleAll.addEventListener("click", () => pushPanel().toggleAll());

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      if (modalOpen(els.pushModal)) return;
      pushPanel().open();
    }
  });
  window.addEventListener("beforeunload", (e) => {
    if (saveTimer || (textDirty && !savingText)) saveText();
    if (textDirty || savingText || changingFile) e.preventDefault();
  });
  document.addEventListener(LOGIN_EVENT, () => {
    if (!(state.job && isJobFresh(state.job) && !state.running)) renderPushSummary();
  });
}

/* ------------------------------------------------------------------ */
/* 推送                                                                */
/* ------------------------------------------------------------------ */

function platformName(id) {
  const p = VIDEO_PLATFORMS.find((x) => x.id === id);
  return p ? p.name : id;
}

function selectedIds() {
  return VIDEO_PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id);
}

function restoreSelection() {
  try {
    const saved = JSON.parse(localStorage.getItem(SELECTION_KEY) || "null");
    if (saved && typeof saved === "object") {
      state.selection = saved;
      return;
    }
  } catch (e) {
    /* ignore */
  }
  state.selection = { xhs_video: true, douyin_video: true };
}

function persistSelection() {
  try {
    localStorage.setItem(SELECTION_KEY, JSON.stringify(state.selection));
  } catch (e) {
    /* ignore */
  }
}

/* 设置 →「开头结尾」：推送列表里提示哪些平台会加上；设置页改了跟着刷新 */
let wrapCfg = null;
function watchBodyWrap() {
  const refresh = () =>
    loadBodyWrap()
      .then((cfg) => {
        wrapCfg = cfg;
        if (els.platformList) renderPlatformList();
      })
      .catch(() => {});
  refresh();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[BODY_WRAP_KEY]) refresh();
    });
  } catch (e) {
    /* 非扩展环境忽略 */
  }
}

function renderPlatformList() {
  els.platformList.innerHTML = "";
  VIDEO_PLATFORMS.forEach((p) => {
    const li = document.createElement("li");
    li.className = "platform-item" + (state.selection[p.id] ? " checked" : "") + (state.running ? " is-disabled" : "");
    li.dataset.id = p.id;
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!state.selection[p.id];
    cb.disabled = !!state.running;

    const avatar = document.createElement("span");
    avatar.className = "platform-avatar";
    const icon = platformIcon(p.id, 30);
    if (icon) {
      avatar.classList.add("has-ico");
      avatar.innerHTML = icon;
    } else {
      // 找不到官方图标时才退回文字色块
      const tone = (SITE_PLATFORMS[SITE_OF[p.id]] || {}).tone || {};
      avatar.textContent = tone.text || p.name.slice(0, 1);
      if (tone.bg) avatar.style.setProperty("--avatar-bg", tone.bg);
      if (tone.ink) avatar.style.setProperty("--avatar-ink", tone.ink);
    }

    const info = document.createElement("div");
    info.className = "platform-info";
    const name = document.createElement("div");
    name.className = "platform-name";
    name.textContent = p.name;
    const desc = document.createElement("div");
    desc.className = "platform-desc";
    desc.textContent = p.desc;
    info.append(name, desc);
    const note = wrapNote(wrapFor(wrapCfg, "video", p.id));
    if (note) {
      const line = document.createElement("div");
      line.className = "platform-desc platform-wrap-note";
      line.textContent = note;
      info.appendChild(line);
    }

    const status = document.createElement("div");
    status.className = "platform-status";
    status.dataset.role = "status";

    li.append(cb, avatar, info, status);
    li.addEventListener("click", (e) => {
      if (state.running || e.target === cb) return;
      cb.checked = !cb.checked;
      cb.dispatchEvent(new Event("change"));
    });
    cb.addEventListener("change", () => {
      if (state.running) {
        cb.checked = !cb.checked;
        return;
      }
      state.selection[p.id] = cb.checked;
      li.classList.toggle("checked", cb.checked);
      persistSelection();
      updateSummary();
      renderChecks();
    });
    els.platformList.appendChild(li);
  });
  updateSummary();
}

function renderPushSummary() {
  const { text, warn } = pushSummaryText(selectedIds());
  els.pushSummary.textContent = text;
  els.pushSummary.classList.toggle("is-warn", warn);
}

function videoSource() {
  return { moduleKey: "video", docId: state.file ? state.file.editId || "legacy" : null, title: state.title, body: state.body };
}

function updateSummary() {
  for (const { id, name } of VIDEO_PLATFORMS) {
    const host = els.platformList.querySelector(`[data-id="${id}"] .platform-info`);
    if (!host) continue;
    if (!state.selection[id]) {
      host.querySelector(".pv-control")?.remove();
      continue;
    }
    const plan = savedPlan(videoSource(), id, wrapFor(wrapCfg, "video", id));
    const mode = videoDelivery(id);
    const getPeers = () =>
      VIDEO_PLATFORMS.filter((p) => state.selection[p.id]).map((p) => ({
        id: p.id,
        name: p.name,
        mode: videoDelivery(p.id),
        getSource: videoSource
      }));
    platformControl(host, { id, name, getSource: videoSource, plan, onChange: updateSummary, mode, getPeers });
  }
  renderIssueCount(els.platformList);
  if (!(state.job && isJobFresh(state.job) && !state.running)) renderPushSummary();
  if (pushPanelCtl) pushPanelCtl.refreshSelection();
  else els.btnStartPush.disabled = selectedIds().length === 0 || state.running;
}

let pushPanelCtl = null;
function pushPanel() {
  if (!pushPanelCtl) {
    pushPanelCtl = createPushPanel({
      page: "video",
      els,
      state,
      platforms: VIDEO_PLATFORMS.map((p) => ({ id: p.id, name: p.name })),
      getDoc: () => ({ id: "video-draft", title: state.title.trim() || (state.file && state.file.name) || "未命名视频" }),
      getRawTitle: () => state.title,
      getSelected: () => selectedIds(),
      setSelected: (id, on) => {
        state.selection[id] = on;
      },
      persistSelection: () => persistSelection(),
      renderPlatformList: () => renderPlatformList(),
      validateOpen: () => {
        if (changingFile) return "正在更新视频，请稍后重试";
        if (!state.file) return "先选一个视频";
        return "";
      },
      isFresh: isJobFresh,
      runPush: (opts) => runPush(opts),
      rerender: () => {
        if (!state.job || !isJobFresh(state.job)) return false;
        pushPanelCtl.render(state.job);
        return true;
      },
      toast
    });
  }
  return pushPanelCtl;
}

function randomToken() {
  const a = new Uint32Array(4);
  crypto.getRandomValues(a);
  return [...a].map((n) => n.toString(36)).join("");
}

async function buildPayload(ids) {
  const payload = {
    kind: "video",
    title: state.title.trim(),
    body: state.body.trim(),
    video: {
      token: randomToken(),
      editId: videoSource().docId,
      name: state.file.name,
      type: state.file.type || "video/mp4",
      size: state.file.size
    }
  };
  const cfg = await loadBodyWrap();
  const source = videoSource();
  if (source.docId !== payload.video.editId) throw new Error("视频已更换，请重新打开视频页核对。");
  source.edits = readPlatformEdits("video", source.docId, { strict: true });
  const plans = ids.map(id => savedPlan(source, id, wrapFor(cfg, "video", id)));
  if (!await confirmPlatformPlans(plans, Object.fromEntries(VIDEO_PLATFORMS.map(p => [p.id, p.name])))) return null;
  const latest = await loadVideoDraft();
  if (!latest?.file || (latest.file.editId || "legacy") !== source.docId) throw new Error("视频已更换，请重新打开视频页核对。");
  const variants = mediaVariants(payload, null, plans);
  if (variants) payload.variants = variants;
  return payload;
}

async function runPush(opts = {}) {
  if (state.running) {
    const stale = !state.jobSeenAt || Date.now() - state.jobSeenAt > 20000;
    if (!stale) return;
    state.running = false;
  }
  if (!state.file) {
    toast("先选一个视频", { tone: "error" });
    return;
  }
  let chosen = Array.isArray(opts.only) ? VIDEO_PLATFORMS.filter((p) => opts.only.includes(p.id)) : VIDEO_PLATFORMS.filter((p) => state.selection[p.id]);
  if (!chosen.length) {
    toast("先选一个平台", { tone: "error" });
    return;
  }
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
    toast("请在浏览器插件环境里使用推送功能", { tone: "error" });
    return;
  }
  if (pushPreparing) return;
  pushPreparing = true;
  let allowed = null;
  try {
    // 标题正文没存完先存，后台读的是同一份草稿
    if (saveTimer) {
      clearTimeout(saveTimer);
      await saveText();
    }
    allowed = await pushPanel().beforeStart(chosen.map((p) => p.id));
  } finally {
    pushPreparing = false;
  }
  if (!allowed || !allowed.length) return;
  chosen = chosen.filter((p) => allowed.includes(p.id));

  els.btnStartPush.disabled = true;
  els.btnStartPush.textContent = "启动中…";
  pushPreparing = true;
  try {
    const payload = await buildPayload(chosen.map((p) => p.id));
    if (!payload) { resetPushButton(); return; }
    const res = await startPushJob(
      chosen.map((p) => p.id),
      payload,
      { doc: { ...pushPanel().docMeta(), kind: "video" }, retryOf: opts.retryOf || null }
    );
    if (!res || !res.ok) {
      resetPushButton();
      toast((res && res.error) || "任务启动失败", { tone: "error" });
      return;
    }
    state.job = res.job;
    state.jobSeenAt = Date.now();
    pushPanel().render(res.job);
    pushPanel().onStarted(res);
  } catch (e) {
    resetPushButton();
    toast(String(e.message || e), { tone: "error" });
  } finally {
    pushPreparing = false;
  }
}

function resetPushButton() {
  els.btnStartPush.disabled = false;
  els.btnStartPush.textContent = "开始推送";
  if (state.job && isJobFresh(state.job) && state.job.status !== "running") pushPanel().render(state.job);
  else pushPanel().reset();
}

// 放在最后：上面的 let / const 都初始化好了再启动
init();
