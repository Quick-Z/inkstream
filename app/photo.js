/**
 * 墨川 — 图文编辑器
 *
 * 数据模型：一篇图文 = 标题 + 正文 + 有序图片数组。
 * 图片顺序就是发布顺序，第一张是封面（小红书的封面、公众号贴图的首图）。
 *
 * 存储和长文编辑器一致：一篇一条 photo:<id>，图片单独存 photo-images:<id>，
 * 列表存 photo-index（顺带存一张很小的封面缩略图，供首页和侧栏显示）。
 */

import { isJobFresh } from "../shared/job.js";
import { startPushJob } from "../shared/push-client.js";
/* @dev-only */
import { maybeAutoPush } from "./batch-autopush.js";
/* @end-dev-only */
import { createPushOptions, buildPushVariants } from "./push-options.js";
import { loadBodyWrap } from "../shared/body-wrap.js";
import { mediaVariants } from "./platform-content.js";
import { confirmPlatformPlans } from "./platform-editor.js";
import { checkPayloadSize } from "./push-images.js";
import { loadDoc, saveDoc, deleteDoc } from "./store.js";
import { wipedSince } from "../shared/wipe.js";
import { saveErrorText, isQuotaError } from "../shared/idb-error.js";
import { exportPhotoZip } from "./export.js";
import { platformIcon } from "../shared/brand-icons.js";
import { createPushPanel } from "./push-panel.js";
import { initTitleAI } from "./title-ai.js";
import { initTitleClear } from "./title-clear.js";
import { initTranslate } from "./translate.js";
import { initPhotoAI } from "./photo-ai.js";
import { renderSourceBar, normalizeSource } from "./source-bar.js";
import { ENTRY_ICONS, TRASH_ICON } from "./entries.js";
import { ICON } from "./icons.js";
// photo-index 只改自己这一条（R2）：多个图文标签页、卡片 / 拆卡新开的页面不再互相覆盖
import {
  readPhotoIndex,
  upsertPhotoEntry,
  removePhotoEntry,
  recoverPhotoIndex,
  isPhotoListMessage,
  PAGE_ID
} from "./photo-index.js";
import { decoratePhotoClip } from "./photo-clip.js";
// U16：删除不再弹原生 confirm，直接删 + 5 秒内可撤销；回收站和长文共用一套
// UI-19：提示统一走 pageToast（报错用 { tone: "error" }，停留更久、带 ×）
import { showUndoToast, toast } from "./delete-undo.js";
import { modalOpen, overlayOpen } from "./push-dialog.js";
import { paintSaveState } from "./save-state.js";
import { initLeaveGuards } from "./leave-guard.js";
import { initSidebarDrawer } from "./sidebar-drawer.js";
import { initEditorActions, syncEditorDocument } from "./editor-actions.js";
import { openAppPage } from "./nav.js";
import { platformKey, isModKey, isMac } from "./keys.js";
import { platformLimitsHtml, photoLimitSummary } from "./photo-docs.js";
import { readPlatformEdits } from "../shared/platform-edits.js";
import { untitledLabel, escapeHtmlText as escapeHtml } from "../shared/text.js";
import {
  movePhotoToTrash,
  restorePhotoFromTrash,
  mountTrashEntry,
  refreshTrashEntries,
  purgeExpiredPhotoTrash,
  trashedPhotoIds
} from "./trash.js";

const PHOTO_PREFIX = "photo:";
const IMAGES_PREFIX = "photo-images:";
const SELECTION_KEY = "inkstream:photo-selection";
const SIDEBAR_KEY = "inkstream:photo-sidebar";
let sidebarDrawer = null;
const LAST_KEY = "inkstream:last-photo";

let syncChannel = null;
try {
  syncChannel = new BroadcastChannel("inkstream:sync");
} catch (e) {
  syncChannel = null;
}

/** 小红书和公众号贴图的标题上限都是 20 字（2026-12 实测贴图标题框 n/20）；正文 1000 字；小红书 18 张图 */
const LIMIT = {
  title: 20,
  xhsTitle: 20,
  body: 1000,
  images: 18,
  maxEdge: 1600
};

const PLATFORMS = [
  { id: "wechat_photo", name: "公众号贴图", desc: "图片消息，填好图片和描述后保存草稿" },
  { id: "xhs", name: "小红书", desc: "图文笔记，填好后自动存进草稿箱" },
  { id: "juejin_pin", name: "掘金沸点", desc: "最多 9 张图，默认填好待发布（网页版没有草稿箱，请保留标签页）" },
  { id: "instagram", name: "Instagram", desc: "填好图片和配文，停在分享前（网页版没有草稿箱）" },
  { id: "x", name: "X", desc: "标题和正文 + 最多 4 张图，存进 Unsent posts 草稿" },
  { id: "facebook", name: "Facebook", desc: "填好正文和图片，能存草稿就存，否则停在发布前" },
  { id: "reddit", name: "Reddit", desc: "填好标题和正文，存进 Reddit 草稿（草稿不保存图片）" },
  { id: "watcha", name: "观猹", desc: "普通发帖：标题、正文和附图，填好后停在发布前（没有草稿箱）" }
];

const PLATFORM_TINT = {
  wechat_photo: { bg: "rgba(7, 193, 96, 0.14)", ink: "#0f7a45", text: "微" },
  xhs: { bg: "rgba(255, 36, 66, 0.12)", ink: "#b3112c", text: "红" },
  juejin_pin: { bg: "rgba(30, 128, 255, 0.14)", ink: "#1a5fb4", text: "掘" },
  instagram: { bg: "rgba(225, 48, 108, 0.12)", ink: "#a82a58", text: "IG" },
  x: { bg: "rgba(15, 20, 25, 0.08)", ink: "#0f1419", text: "X" },
  facebook: { bg: "rgba(24, 119, 242, 0.12)", ink: "#0f5bbd", text: "f" },
  reddit: { bg: "rgba(255, 69, 0, 0.12)", ink: "#b23a00", text: "R" },
  watcha: { bg: "rgba(139, 220, 126, 0.2)", ink: "#2f6b28", text: "观" }
};

const els = {};
const state = {
  currentId: null,
  photos: [],
  title: "",
  body: "",
  images: [],
  selection: {},
  running: false,
  job: null,
  jobSeenAt: 0,
  // 图文上除 title/body/updatedAt 以外的字段（source / sample / own …），保存时原样合并回去
  meta: {}
};

// 空编辑器里只有用户真的输入过，才允许自动建稿；删除 / 清空 / 切换后作废，
// 免得保存队列把刚删掉的最后一篇又补成一张空白稿。
let draftIntent = false;
// 清空 / 删除 / 切换时加一，进行中的自动建稿发现代次变了就放弃
let clearEpoch = 0;

/* ---------------- 文稿元数据 ---------------- */

// saveDoc 是整条 put：读稿时把编辑器不认识的字段存进 state.meta，保存时铺在最前面合并回去
const PHOTO_FIELDS = new Set(["title", "body", "updatedAt", "images"]);

function docMeta(doc) {
  const meta = {};
  if (!doc || typeof doc !== "object") return meta;
  for (const [k, v] of Object.entries(doc)) {
    if (!PHOTO_FIELDS.has(k) && v !== undefined) meta[k] = v;
  }
  return meta;
}

/** 当前图文的来源 { platform, url, author }；不是采集来的返回 null（跨组约定） */
function currentDocSource() {
  return normalizeSource(state.meta && state.meta.source);
}

function renderDocSource() {
  renderSourceBar(document.getElementById("source-bar"), currentDocSource());
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

document.addEventListener("DOMContentLoaded", init);

async function init() {
  [
    "title-input",
    "btn-title-ai",
    "btn-title-clear",
    "body-input",
    "title-count",
    "body-count",
    "title-note",
    "image-grid",
    "image-count",
    "image-limits",
    "image-limit-summary",
    "image-limit-toggle",
    "image-limit-details",
    "image-hint",
    "btn-add-image",
    "btn-ai-text-image",
    "btn-ai-image-image",
    "btn-cover",
    "btn-clear-images",
    "btn-download",
    "btn-translate",
    "btn-push",
    "btn-settings",
    "btn-toggle-sidebar",
    "btn-new-photo",
    "photo-list",
    "save-state",
    "stat-images",
    "stat-chars",
    "image-input",
    "preview-sub",
    "preview-note",
    "note-cover",
    "note-title",
    "note-text",
    "workspace",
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

  els.previewScroll = document.querySelector(".preview-scroll");

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "inkstream:job" && isJobFresh(msg.job)) {
        pushPanel().render(msg.job);
      }
    });
  }

  restoreSelection();
  renderPlatformList();
  bindEvents();
  initTitleClear({ button: els.btnTitleClear, input: els.titleInput });
  initTitleAI({
    button: els.btnTitleAi,
    input: els.titleInput,
    getContent: () => state.body,
    limit: 20,
    setTitle: (title) => {
      els.titleInput.value = title;
      els.titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      els.titleInput.focus();
      els.titleInput.setSelectionRange(title.length, title.length);
    },
    toast
  });
  // UI-23 / UI-29：≤1080px 列表变抽屉（和长文共用 app/sidebar-drawer.js）
  sidebarDrawer = initSidebarDrawer({
    workspace: els.workspace,
    sidebar: document.getElementById("sidebar"),
    toggle: els.btnToggleSidebar
  });
  initSidebarSearch();
  pushPanel();
  initWipeSync();
  mountTrashEntry(document.getElementById("sidebar"), {
    kind: "photo",
    onRestored: async (entry, photos) => {
      if (entry && entry.id) remoteDeleted.delete(entry.id);
      state.photos = Array.isArray(photos) ? photos : await readPhotoIndex();
      renderSidebar();
      if (entry && entry.id) await switchPhoto(entry.id).catch(() => {});
    }
  });

  if (localStorage.getItem(SIDEBAR_KEY) === "0") {
    els.workspace.classList.add("no-sidebar");
  }

  // 超过 30 天的先彻底删掉，再跑 recoverPhotoIndex（回收站里的图文不能被「找回」）
  await purgeExpiredPhotoTrash().catch(() => 0);
  await bootstrap();
  initEditorActions({
    entry: "photo",
    readDraft: () => state.currentId || hasPhotoDraft() ? {
      id: state.currentId, title: photoTitle(state),
      updatedAt: state.photos.find((item) => item.id === state.currentId)?.updatedAt
    } : null,
    flush: flushSave,
    pending: () => switching || hasUnsavedPhotoEdits()
  });
  noticeTrimmed();
  pushPanel().restore().catch(() => {});
  /* @dev-only */
  maybeAutoPush({
    kind: "photo",
    docId: state.currentId,
    title: els.titleInput.value,
    platforms: PLATFORMS,
    run: (ids, batchToken) => runPush({ only: ids, auto: true, batchToken })
  }).catch(() => {});
  /* @end-dev-only */
}

/**
 * C3 / UI-96：采集库转图文超过 18 张时会带 ?trimmed=<没放进来的张数> 跳过来。
 * 提示放在这里（采集库那边一跳转 toast 就被吞了），只提示一次：读完就从地址栏去掉，刷新不再弹。
 */
function noticeTrimmed() {
  const url = new URL(location.href);
  if (!url.searchParams.has("trimmed")) return;
  const n = parseInt(url.searchParams.get("trimmed") || "", 10);
  url.searchParams.delete("trimmed");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  if (!(n > 0)) return;
  const restNote = `其余 ${n} 张还在素材库里`;
  toast(
    `素材里有 ${LIMIT.images + n} 张图，图文最多 ${LIMIT.images} 张，已放入前 ${LIMIT.images} 张；${restNote}`,
    { ms: 8000, closable: true }
  );
}

/* ------------------------------------------------------------------ */
/* 文稿                                                                */
/* ------------------------------------------------------------------ */

function newPhotoId() {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function photoTitle(p) {
  return (p && p.title && p.title.trim()) || untitledLabel("photo");
}

async function bootstrap() {
  // 兜底：库里有、索引里丢了的图文补回来（只扫键名，缺的才读）
  const recovered = await recoverPhotoIndex().catch(() => null);
  state.photos = recovered ? recovered.list : await readPhotoIndex();
  if (recovered && recovered.recovered) toast(`找回 ${recovered.recovered} 篇从列表里丢失的图文`);
  const wantsNew = new URLSearchParams(location.search).get("new") === "1";
  // ?new=1 只消费一次：留在地址栏里的话，之后每次刷新都会再新建一篇空白图文
  if (wantsNew) {
    const url = new URL(location.href);
    url.searchParams.delete("new");
    history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
  if (!state.photos.length) {
    // 默认不建空白稿：第一次输入时才落库，避免删完最后一篇又立刻冒出一条空稿
    if (wantsNew) beginNewDraft();
    else showEmptyPhoto();
    return;
  }
  const wanted = new URLSearchParams(location.search).get("doc");
  const last = localStorage.getItem(LAST_KEY);
  const target =
    (wanted && state.photos.find((p) => p.id === wanted)) ||
    state.photos.find((p) => p.id === last) ||
    state.photos[0];

  // 弹窗的「发图文」带 ?new=1：手头这组已经是空的就直接用；
  // 否则也只在编辑器里开一张新稿，第一次输入才落库，不先塞一条空白图文进列表
  if (wantsNew) {
    const doc = await loadDoc(PHOTO_PREFIX + target.id).catch(() => null);
    const images = (await loadDoc(IMAGES_PREFIX + target.id).catch(() => null)) || [];
    const blank =
      !String((doc && doc.title) || "").trim() &&
      !String((doc && doc.body) || "").trim() &&
      !images.length;
    if (!blank) {
      beginNewDraft();
      return;
    }
  }

  await openPhoto(target.id, { flush: false });
}

async function openPhoto(id, { flush = true } = {}) {
  if (!id || id === state.currentId) return;
  if (flush) await flushSave();
  draftIntent = false;
  clearEpoch += 1;
  const doc = await loadDoc(PHOTO_PREFIX + id).catch(() => null);
  const images = (await loadDoc(IMAGES_PREFIX + id).catch(() => null)) || [];

  state.currentId = id;
  syncEditorDocument(id);
  state.title = (doc && doc.title) || "";
  state.body = (doc && doc.body) || "";
  state.images = images;
  state.meta = docMeta(doc);
  renderDocSource();
  imagesDirty = false;
  markPhotoClean();
  rememberCover(id);

  els.titleInput.value = state.title;
  els.bodyInput.value = state.body;
  renderGrid();
  renderPreview();
  updateCounts();
  renderSidebar();
  setSaveState(doc ? "opened" : "idle", doc ? "" : "新图文");
  localStorage.setItem(LAST_KEY, id);
  if (sidebarDrawer) sidebarDrawer.close();
  else els.workspace.classList.remove("sidebar-open");
}

async function createPhoto(data = {}, { silent = false } = {}) {
  draftIntent = false;
  clearEpoch += 1;
  const id = newPhotoId();
  const now = Date.now();
  await saveDoc(
    { ...docMeta(data), title: data.title || "", body: data.body || "", updatedAt: now },
    PHOTO_PREFIX + id
  );
  if (data.images && data.images.length) {
    await saveDoc(data.images, IMAGES_PREFIX + id);
  }
  state.photos = await upsertPhotoEntry(
    { id, title: photoTitle(data), updatedAt: now, count: (data.images || []).length, cover: null },
    { front: true }
  );
  syncSend("created", id);
  await openPhoto(id, { flush: false });
  if (!silent) renderSidebar();
  return id;
}

let switching = false;

async function switchPhoto(id) {
  if (!id || id === state.currentId || switching) return;
  switching = true;
  try {
    await flushSave();
    if (hasUnsavedPhotoEdits()) return;
    await openPhoto(id, { flush: false });
  } finally {
    switching = false;
  }
}

/**
 * 删除 = 移到图文的「最近删除」（和长文同一套）：正文、图片原样留着，
 * 30 天内可以在侧栏底部的「最近删除」里恢复；底部提示的「撤销」也走同一个回收站。
 */
async function deletePhoto(id) {
  const item = state.photos.find((p) => p.id === id);
  if (!item) return;
  const wasCurrent = state.currentId === id;
  // UI-37：删掉当前这篇后打开相邻的下一篇（没有就上一篇）
  const at = state.photos.findIndex((p) => p.id === id);
  const neighbor = state.photos[at + 1] || state.photos[at - 1] || null;
  if (wasCurrent) {
    await flushSave();
    // 删的是当前这篇：作废还在排队 / 进行中的自动建稿，别在删完后补出一张空白图文
    draftIntent = false;
    clearEpoch += 1;
  }
  remoteDeleted.add(id); // 正在保存的那一轮别再把它写回索引
  const res = await movePhotoToTrash(id, item).catch(() => null);
  if (!res || !res.entry) {
    remoteDeleted.delete(id);
    toast("删除失败，请再试一次", { tone: "error" });
    return;
  }
  state.photos = res.photos;
  syncSend("deleted", id);
  if (state.currentId === id) {
    const next = state.photos.find((p) => p.id === (neighbor && neighbor.id)) || state.photos[0];
    state.currentId = null;
    if (next) await openPhoto(next.id, { flush: false });
    else showEmptyPhoto();
  } else if (!state.photos.length) {
    showEmptyPhoto();
  }
  renderSidebar();
  refreshTrashEntries().catch(() => {});
  showUndoToast(`已把《${photoTitle(item)}》移到最近删除`, {
    onUndo: async () => {
      const back = await restorePhotoFromTrash(id, { place: "original" }).catch(() => null);
      if (!back || !back.entry) {
        toast("这篇已经不在最近删除里了");
        refreshTrashEntries().catch(() => {});
        return;
      }
      state.photos = back.photos;
      remoteDeleted.delete(id);
      syncSend("created", id);
      renderSidebar();
      refreshTrashEntries().catch(() => {});
      if (wasCurrent) await switchPhoto(id);
      toast(`已恢复《${photoTitle(item)}》`);
    }
  });
}

async function newPhoto() {
  if (!state.currentId || hasPhotoDraft()) {
    await flushSave();
    if (hasUnsavedPhotoEdits()) return;
    await createPhoto({});
  }
  els.titleInput.focus();
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

// 侧栏按 id 复用节点（R12）：保存一次只改那一行的文字 / 封面，不再整表重建、重新解码所有封面
const sidebarRows = new Map();
// UI-28：侧栏按标题搜（和长文同一个做法：输入 120ms 后过滤，Esc 清空，↓ 进列表）
let photoQuery = "";

function initSidebarSearch() {
  const input = document.getElementById("photo-search");
  const box = document.getElementById("photo-search-box");
  if (!input) return;
  els.photoSearch = input;
  els.photoSearchBox = box;
  let timer = null;
  const apply = (value) => {
    clearTimeout(timer);
    photoQuery = value;
    renderSidebar();
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => apply(input.value), 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" && input.value) {
      e.preventDefault();
      input.value = "";
      apply("");
    } else if (e.key === "ArrowDown") {
      if (photoQuery !== input.value) apply(input.value);
      const first = els.photoList && els.photoList.querySelector(".article-item:not([hidden])");
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  });
}

function renderSidebar() {
  if (!els.photoList) return;
  const query = photoQuery.trim().toLowerCase();
  if (els.photoSearchBox) els.photoSearchBox.hidden = !state.photos.length && !query;
  if (!state.photos.length) {
    sidebarRows.clear();
    els.photoList.innerHTML = "";
    const li = document.createElement("li");
    li.className = "article-empty";
    li.textContent = "还没有图文";
    els.photoList.appendChild(li);
    return;
  }
  els.photoList.querySelectorAll(":scope > .article-empty").forEach((n) => n.remove());

  const seen = new Set();
  let prev = null;
  let visible = 0;
  for (const p of state.photos) {
    if (!p || !p.id || seen.has(p.id)) continue;
    seen.add(p.id);
    let row = sidebarRows.get(p.id);
    if (!row || !row.li.isConnected) {
      row = { li: buildSidebarItem(p.id), sig: "", cover: undefined };
      sidebarRows.set(p.id, row);
    }
    fillSidebarItem(row, p);
    row.li.classList.toggle("active", p.id === state.currentId);
    const show = !query || photoTitle(p).toLowerCase().includes(query);
    row.li.hidden = !show;
    if (show) visible += 1;
    const want = prev ? prev.nextSibling : els.photoList.firstChild;
    if (want !== row.li) els.photoList.insertBefore(row.li, want);
    if (show) prev = row.li;
  }
  for (const [id, row] of sidebarRows) {
    if (seen.has(id)) continue;
    row.li.remove();
    sidebarRows.delete(id);
  }
  if (query && !visible) {
    const li = document.createElement("li");
    li.className = "article-empty";
    li.textContent = `没有标题含「${photoQuery.trim()}」的图文`;
    els.photoList.appendChild(li);
  }
}

function buildSidebarItem(id) {
  const li = document.createElement("li");
  li.className = "article-item";
  li.dataset.id = id;

  // 和长文、采集库同一个坑位：46px 方图，没封面就放「图文」图形
  const thumb = document.createElement("span");
  thumb.className = "article-item-thumb";
  thumb.setAttribute("aria-hidden", "true");

  const box = document.createElement("span");
  box.className = "article-item-text";
  const t = document.createElement("span");
  t.className = "article-item-title";
  const m = document.createElement("span");
  m.className = "article-item-meta";
  box.append(t, m);

  const del = document.createElement("button");
  del.className = "article-del";
  del.type = "button";
  del.innerHTML = TRASH_ICON;
  del.title = "删除这篇";
  del.setAttribute("aria-label", "删除这篇");
  del.addEventListener("click", (e) => {
    e.stopPropagation();
    deletePhoto(id);
  });

  li.append(thumb, box, del);
  li.addEventListener("click", () => switchPhoto(id));
  return li;
}

function fillSidebarItem(row, p) {
  const title = photoTitle(p);
  const meta = [`${p.count || 0} 张图`, formatTime(p.updatedAt)].filter(Boolean).join(" · ");
  const sig = title + "\u0001" + meta;
  if (row.sig !== sig) {
    row.sig = sig;
    row.li.title = title;
    row.li.querySelector(".article-item-title").textContent = title;
    row.li.querySelector(".article-item-meta").textContent = meta;
  }
  const cover = p.cover || null;
  if (row.cover !== cover) {
    row.cover = cover;
    const thumb = row.li.querySelector(".article-item-thumb");
    thumb.textContent = "";
    if (cover) {
      const img = document.createElement("img");
      img.src = cover;
      img.alt = "";
      img.decoding = "async";
      thumb.appendChild(img);
    } else {
      thumb.innerHTML = ENTRY_ICONS.photo;
    }
  }
}

/* ------------------------------------------------------------------ */
/* 图片                                                                */
/* ------------------------------------------------------------------ */

let imagesDirty = false;

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/**
 * 读进来就顺手压一下大图：长边 1600 够两平台显示，
 * 也让 IndexedDB 和推送消息不至于太沉。小图原样保留。
 */
async function prepareImage(file, index) {
  let dataUrl = await readAsDataURL(file);
  let type = file.type || "image/png";
  let width = 0;
  let height = 0;

  try {
    const img = await loadImage(dataUrl);
    width = img.naturalWidth;
    height = img.naturalHeight;
    const longEdge = Math.max(width, height);
    const tooBig = longEdge > LIMIT.maxEdge || file.size > 3.5 * 1024 * 1024;
    const isGif = type === "image/gif";
    if (tooBig || isGif) {
      const scale = Math.min(1, LIMIT.maxEdge / longEdge);
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      const keepPng = type === "image/png" && file.size < 4 * 1024 * 1024;
      dataUrl = canvas.toDataURL(keepPng ? "image/png" : "image/jpeg", 0.92);
      type = keepPng ? "image/png" : "image/jpeg";
      width = w;
      height = h;
    }
  } catch (e) {
    /* 读不出尺寸就按原图用 */
  }

  return {
    id: `img_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 6)}`,
    filename: file.name.replace(/\.[a-z0-9]+$/i, "") + (type === "image/png" ? ".png" : ".jpg"),
    dataUrl,
    width,
    height
  };
}

async function addFiles(fileList) {
  const files = [...(fileList || [])].filter((f) => (f.type || "").startsWith("image/"));
  if (!files.length) {
    toast("没有可用的图片");
    return;
  }
  const room = LIMIT.images - state.images.length;
  if (room <= 0) {
    toast(`最多 ${LIMIT.images} 张图`);
    return;
  }
  const picked = files.slice(0, room);
  const prepared = [];
  for (let i = 0; i < picked.length; i++) {
    try {
      prepared.push(await prepareImage(picked[i], i));
    } catch (e) {
      /* 单张失败就跳过 */
    }
  }
  if (!prepared.length) {
    toast("这些图片读不出来", { tone: "error" });
    return;
  }
  state.images.push(...prepared);
  imagesDirty = true;
  renderGrid();
  renderPreview();
  updateCounts();
  autosave(true);
  if (files.length > room) toast(`只收下前 ${room} 张，最多 ${LIMIT.images} 张`);
  else toast(`已加入 ${prepared.length} 张图`);
}

function dataUrlToFile(dataUrl, filename) {
  const raw = String(dataUrl || "");
  const comma = raw.indexOf(",");
  if (!/^data:image\//i.test(raw) || comma < 0) throw new Error("图片数据无效");
  const meta = raw.slice(0, comma);
  const mime = (meta.match(/^data:([^;]+)/i) || [])[1] || "image/png";
  const bin = atob(raw.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const name = String(filename || "image.png").replace(/[\\/:*?"<>|]/g, "_");
  return new File([bytes], name, { type: mime });
}

/** AI 生成的图片：追加到当前图文末尾，复用图片压缩、保存、渲染和计数 */
async function addGeneratedImage({ dataUrl, filename } = {}) {
  if (!dataUrl || state.images.length >= LIMIT.images) return 0;
  let file;
  try {
    file = dataUrlToFile(dataUrl, filename || "AI 生成.png");
  } catch (e) {
    return 0;
  }
  let prepared;
  try {
    prepared = await prepareImage(file, state.images.length);
  } catch (e) {
    return 0;
  }
  state.images.push(prepared);
  imagesDirty = true;
  renderGrid();
  renderPreview();
  updateCounts();
  autosave(true);
  return state.images.length;
}

/** 系列封面「插入为第一张」：复用图片列表的保存 / 渲染 / 计数逻辑 */
async function insertCoverImage(img) {
  if (!img || !img.dataUrl) return false;
  if (state.images.length >= LIMIT.images) return false;
  const item = {
    id: `img_${Date.now().toString(36)}_cover_${Math.random().toString(36).slice(2, 6)}`,
    filename: String(img.filename || "封面.png").replace(/[\\/:*?"<>|]/g, "-"),
    dataUrl: img.dataUrl,
    width: Number(img.width) || 1080,
    height: Number(img.height) || 1440
  };
  state.images.unshift(item);
  imagesDirty = true;
  renderGrid();
  renderPreview();
  updateCounts();
  autosave(true);
  return true;
}

function moveImage(from, to) {
  if (from === to || from < 0 || to < 0 || from >= state.images.length || to >= state.images.length) return;
  const [item] = state.images.splice(from, 1);
  state.images.splice(to, 0, item);
  imagesDirty = true;
  renderGrid();
  renderPreview();
  autosave(true);
}

/** U16：撤销删图——放回原来的位置（期间又加了图就和新图合在一起，不超过上限） */
function putImagesBack(docId, removed, at) {
  if (state.currentId !== docId) {
    toast("已经换到别的图文了，没法撤销");
    return;
  }
  const have = new Set(state.images.map((img) => img.id));
  const back = removed.filter((img) => img && !have.has(img.id));
  if (!back.length) return;
  const next = state.images.slice();
  next.splice(Math.min(Math.max(0, at), next.length), 0, ...back);
  const dropped = next.length - LIMIT.images;
  state.images = dropped > 0 ? next.slice(0, LIMIT.images) : next;
  imagesDirty = true;
  renderGrid();
  renderPreview();
  updateCounts();
  autosave(true);
  toast(dropped > 0 ? `已放回，超出 ${LIMIT.images} 张的 ${dropped} 张没放进来` : "已撤销删除");
}

function removeImage(id) {
  const idx = state.images.findIndex((img) => img.id === id);
  if (idx < 0) return;
  const [removed] = state.images.splice(idx, 1);
  const docId = state.currentId;
  imagesDirty = true;
  renderGrid();
  renderPreview();
  updateCounts();
  autosave(true);
  showUndoToast(idx === 0 ? "已删除封面图" : `已删除第 ${idx + 1} 张图`, {
    onUndo: () => putImagesBack(docId, [removed], idx)
  });
}

function clearImages() {
  if (!state.images.length) return;
  // U16：不再弹原生 confirm，清空后 5 秒内可撤销
  const removed = state.images;
  const docId = state.currentId;
  state.images = [];
  imagesDirty = true;
  renderGrid();
  renderPreview();
  updateCounts();
  autosave(true);
  showUndoToast(`已清空 ${removed.length} 张图片`, {
    onUndo: () => putImagesBack(docId, removed, 0)
  });
}

function renderGrid() {
  const grid = els.imageGrid;
  grid.innerHTML = "";

  state.images.forEach((img, idx) => {
    const tile = document.createElement("div");
    tile.className = "image-tile";
    tile.draggable = true;
    tile.dataset.id = img.id;
    tile.dataset.index = String(idx);

    const el = document.createElement("img");
    el.src = img.dataUrl;
    el.alt = img.filename || "";

    const badge = document.createElement("span");
    badge.className = "tile-index";
    badge.textContent = String(idx + 1);

    tile.append(el, badge);

    if (idx === 0) {
      const cover = document.createElement("span");
      cover.className = "tile-cover";
      cover.textContent = "封面";
      tile.appendChild(cover);
    } else {
      // UI-98：悬停（或键盘移到这张图上）时在「封面」签的位置给一个「设为封面」，一下挪到第一张
      const setCover = document.createElement("button");
      setCover.type = "button";
      setCover.className = "tile-set-cover";
      setCover.textContent = "设为封面";
      setCover.title = "挪到第一张，作为封面";
      setCover.setAttribute("aria-label", `把第 ${idx + 1} 张设为封面`);
      setCover.addEventListener("click", (e) => {
        e.stopPropagation();
        setAsCover(idx);
      });
      tile.appendChild(setCover);
    }

    const actions = document.createElement("div");
    actions.className = "tile-actions";
    actions.append(
      tileButton("←", "前移", () => { moveImage(idx, idx - 1); focusTileButton(idx - 1, 0); }, idx === 0),
      tileButton("→", "后移", () => { moveImage(idx, idx + 1); focusTileButton(idx + 1, 1); }, idx === state.images.length - 1),
      tileButton(ICON.close, "删除", () => { removeImage(img.id); focusTileButton(idx, 2); }, false, true)
    );
    // U11：读屏能听出是第几张；按钮名带上序号
    tile.setAttribute("role", "group");
    tile.setAttribute("aria-label", `第 ${idx + 1} 张图${idx === 0 ? "（封面）" : ""}`);
    actions.querySelectorAll(".tile-btn").forEach((b) => b.setAttribute("aria-label", `${b.title}第 ${idx + 1} 张`));
    tile.appendChild(actions);

    grid.appendChild(tile);
  });

  if (state.images.length < LIMIT.images) {
    const add = document.createElement("button");
    add.type = "button";
    add.className = "image-add";
    add.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M12 9.5v5"/><path d="M9.5 12h5"/></svg><span>添加图片</span><span>拖进来或粘贴</span>`;
    add.addEventListener("click", () => els.imageInput.click());
    grid.appendChild(add);
  }

  els.btnClearImages.classList.toggle("hidden", !state.images.length);
  els.btnAddImage.disabled = state.images.length >= LIMIT.images;
  els.imageCount.textContent = `${state.images.length} / ${LIMIT.images}`;
  els.imageCount.classList.toggle("over", state.images.length >= LIMIT.images);
  renderImageLimits();
}

/** 简要说明当前选择，展开后对照所有平台使用原稿时的张数上限。 */
function renderImageLimits() {
  const box = els.imageLimits;
  if (!box) return;
  const n = state.images.length;
  box.hidden = n === 0;
  if (!n) return;
  const ids = PLATFORMS.filter(p => state.selection[p.id]).map(p => p.id);
  els.imageLimitSummary.innerHTML = photoLimitSummary(state.images, ids, readPlatformEdits("photo", state.currentId));
  if (!els.imageLimitDetails.hidden) {
    els.imageLimitDetails.innerHTML = platformLimitsHtml(n, { label: "按原稿张数比较" }) + '<span class="split-limit">Reddit 仅文字</span>';
  }
}

/** UI-98：把第 idx 张挪到第一张当封面，焦点跟到新的第一张上 */
function setAsCover(idx) {
  if (idx <= 0 || idx >= state.images.length) return;
  moveImage(idx, 0);
  const first = els.imageGrid.querySelector(".image-tile");
  const btn = first && first.querySelector(".tile-btn:not(:disabled)");
  if (btn) btn.focus();
  toast("已设为封面");
}

/** U11：排序 / 删除后整格重画，焦点落回同一张图的按钮（按钮不可用时换一个），没有图了就落到「添加图片」 */
function focusTileButton(index, which) {
  const tiles = els.imageGrid.querySelectorAll(".image-tile");
  const tile = tiles[Math.min(index, tiles.length - 1)];
  if (!tile) {
    const add = els.imageGrid.querySelector(".image-add");
    if (add) add.focus();
    return;
  }
  const btns = [...tile.querySelectorAll(".tile-btn")];
  const target = btns[which] && !btns[which].disabled ? btns[which] : btns.find((b) => !b.disabled);
  if (target) target.focus();
}

function tileButton(text, title, onClick, disabled, danger) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "tile-btn" + (danger ? " danger" : "");
  if (String(text).startsWith("<svg")) btn.innerHTML = text;
  else btn.textContent = text;
  btn.title = title;
  btn.disabled = !!disabled;
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (btn.disabled) return;
    onClick();
  });
  return btn;
}

/* 拖拽排序 */
let dragId = null;

function bindGridDrag() {
  const grid = els.imageGrid;

  grid.addEventListener("dragstart", (e) => {
    const tile = e.target.closest(".image-tile");
    if (!tile) return;
    dragId = tile.dataset.id;
    tile.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", dragId);
    } catch (err) {
      /* ignore */
    }
  });

  grid.addEventListener("dragend", () => {
    dragId = null;
    grid.querySelectorAll(".image-tile").forEach((t) => {
      t.classList.remove("dragging");
      t.classList.remove("drop-target");
    });
  });

  grid.addEventListener("dragover", (e) => {
    const tile = e.target.closest(".image-tile");
    if (!tile || !dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    grid.querySelectorAll(".image-tile").forEach((t) => t.classList.toggle("drop-target", t === tile));
  });

  grid.addEventListener("drop", (e) => {
    const tile = e.target.closest(".image-tile");
    if (!tile || !dragId) return;
    e.preventDefault();
    e.stopPropagation();
    const from = state.images.findIndex((i) => i.id === dragId);
    const to = Number(tile.dataset.index);
    dragId = null;
    moveImage(from, to);
  });
}

/* ------------------------------------------------------------------ */
/* 预览与计数                                                          */
/* ------------------------------------------------------------------ */

function renderPreview() {
  const cover = state.images[0];
  els.noteCover.innerHTML = "";
  if (cover) {
    const img = document.createElement("img");
    img.src = cover.dataUrl;
    img.alt = "";
    els.noteCover.appendChild(img);
    if (state.images.length > 1) {
      const badge = document.createElement("span");
      badge.className = "note-cover-count";
      badge.textContent = `1/${state.images.length}`;
      els.noteCover.appendChild(badge);
    }
  } else {
    const empty = document.createElement("span");
    empty.className = "note-cover-empty";
    empty.textContent = "还没有图片";
    els.noteCover.appendChild(empty);
  }

  els.noteTitle.textContent = state.title.trim();
  const body = state.body.trim();
  els.noteText.innerHTML = body
    ? // UI-10：类名用 note-tag，别和全站的 .tag 小签撞名
      escapeHtml(body).replace(/#([^\s#]+)/g, '<span class="note-tag">#$1</span>')
    : "";
  els.noteText.classList.toggle("hidden", !body);

  if (els.previewNote) {
    const len = [...body].length;
    els.previewNote.textContent = len > LIMIT.body ? `超出 ${len - LIMIT.body} 字` : "";
  }
}

function updateCounts() {
  // UI-76：标题超 20 字、正文超 1000 字都是「推的时候截掉、仍能推」→ 一律琥珀（.over）；
  // 小红书和公众号贴图的标题上限都是 20 字，所以只留一档
  const titleLen = [...state.title].length;
  els.titleCount.textContent = `${titleLen} / ${LIMIT.xhsTitle}`;
  els.titleCount.classList.toggle("over", titleLen > LIMIT.xhsTitle);
  updateTitleNote(titleLen);

  const bodyLen = [...state.body].length;
  els.bodyCount.textContent = `${bodyLen} / ${LIMIT.body}`;
  els.bodyCount.classList.toggle("over", bodyLen > LIMIT.body);
  els.bodyCount.title = bodyLen > LIMIT.body ? "部分平台会截断，推送前可单独调整配文" : "";

  els.statImages.textContent = `${state.images.length} 张图`;
  els.statChars.textContent = `${bodyLen} 字`;
  // UI-31：还没有图文（空白页、刚清空）时只留保存状态，计数藏起来（.doc-meta.is-empty，规则在 app.css）
  const meta = els.saveState && els.saveState.closest(".doc-meta");
  if (meta) meta.classList.toggle("is-empty", !state.currentId && !hasPhotoDraft());
  updateDocTitle();
}

/* 标题提示：超出 20 字上限时说明会被截断——仍能推，所以是琥珀色（UI-76） */
function updateTitleNote(len) {
  if (!els.titleNote) return;
  if (len > LIMIT.title) {
    els.titleNote.textContent = `标题超出 ${LIMIT.title} 字上限（小红书、公众号贴图都是），推送时会截断。`;
  } else {
    els.titleNote.textContent = `小红书和公众号贴图最多 ${LIMIT.title} 字，Reddit 最多 300 字。掘金沸点、Instagram、X 和 Facebook 会把标题放在正文第一行。`;
  }
  els.titleNote.classList.toggle("is-over", len > LIMIT.title);
}

/**
 * UI-30：浏览器标签页标题「《标题》· 图文 · 墨川」（没起标题写《未命名图文》；还没有图文时只写「图文 · 墨川」）。
 * 推送面板结束时会在前面加「✓ 推送完成 · 」这类前缀（push-panel.js flagFinished）：只换后半截，前缀原样留着。
 */
let docTitleBase = "";
function updateDocTitle() {
  const has = !!state.currentId || hasPhotoDraft();
  const base = has ? `《${photoTitle({ title: state.title })}》· 图文 · 墨川` : "图文 · 墨川";
  const cur = document.title;
  const prefix = docTitleBase && cur.length > docTitleBase.length && cur.endsWith(docTitleBase) ? cur.slice(0, cur.length - docTitleBase.length) : "";
  docTitleBase = base;
  if (cur !== prefix + base) document.title = prefix + base;
}

/* ------------------------------------------------------------------ */
/* 事件                                                                */
/* ------------------------------------------------------------------ */

function bindEvents() {
  els.imageLimitToggle.addEventListener("click", () => {
    const show = els.imageLimitDetails.hidden;
    els.imageLimitDetails.hidden = !show;
    els.imageLimitToggle.setAttribute("aria-expanded", String(show));
    els.imageLimitToggle.textContent = show ? "收起限制" : "查看全部限制";
    renderImageLimits();
  });
  els.titleInput.addEventListener("input", () => {
    state.title = els.titleInput.value;
    updateCounts();
    renderPreview();
    autosave();
  });

  els.bodyInput.addEventListener("input", () => {
    state.body = els.bodyInput.value;
    updateCounts();
    renderPreview();
    autosave();
  });

  els.btnAddImage.addEventListener("click", () => els.imageInput.click());
  els.btnCover.addEventListener("click", () => {
    import("./cover.js")
      .then((mod) =>
        mod.openCoverDialog({
          currentTitle: state.title,
          images: state.images,
          onInsert: insertCoverImage,
          toast
        })
      )
      .catch((err) =>
        toast("封面面板没能打开：" + (err && err.message ? err.message : String(err)), { tone: "error" })
      );
  });
  els.imageInput.addEventListener("change", (e) => {
    addFiles(e.target.files);
    e.target.value = "";
  });
  els.btnClearImages.addEventListener("click", clearImages);

  els.btnNewPhoto.addEventListener("click", newPhoto);
  els.btnToggleSidebar.addEventListener("click", toggleSidebar);
  // UI-26 / UI-42：齿轮复用已经开着的设置页，并直接打开「排版主题」
  els.btnSettings.addEventListener("click", () => {
    openAppPage("settings.html", { hash: "themes" }).catch(() => {});
  });

  els.btnDownload.addEventListener("click", downloadPhoto);
  // 翻译：走接口（app/translate.js + app/translate-api.js），不在本机跑模型
  initTranslate({
    mode: "photo",
    button: els.btnTranslate,
    getDoc: () => ({ title: state.title, text: state.body }),
    // 直接派发 input，走页面自己的计数 / 预览 / 自动保存
    applyDoc: (patch) => {
      if (typeof patch.title === "string" && patch.title !== state.title) {
        els.titleInput.value = patch.title;
        els.titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (typeof patch.text === "string" && patch.text !== state.body) {
        els.bodyInput.value = patch.text;
        els.bodyInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    },
    toast
  });
  initPhotoAI({
    textButton: els.btnAiTextImage,
    imageButton: els.btnAiImageImage,
    getImages: () => state.images,
    addImage: addGeneratedImage,
    toast,
    maxImages: LIMIT.images
  });
  els.btnPush.addEventListener("click", () => pushPanel().open());
  // 推送面板的打开 / 关闭 / 全选 / 停止 / 悬浮按钮都收在 app/push-panel.js（P1-10）
  els.btnCloseModal.addEventListener("click", () => pushPanel().close());
  els.btnCancelPush.addEventListener("click", () => pushPanel().close());
  // 开始 / 重试失败的 / 再推一次：由推送面板按任务状态分派（app/push-panel.js，U7）
  els.btnStartPush.addEventListener("click", () => pushPanel().primary());
  els.btnToggleAll.addEventListener("click", () => pushPanel().toggleAll());

  document.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      // UI-21：做封面这类弹窗开着时不响应（推送面板自己开着不算，照常保存）
      if (!modalOpen(els.pushModal)) doSave(true);
    }
    if (mod && e.key === "Enter") {
      e.preventDefault();
      // UI-21：别的弹窗开着时 ⌘Enter 不在下层开推送面板、不抢焦点
      if (modalOpen(els.pushModal)) return;
      // 任务刚结束时 ⌘Enter 不重推（U7）
      if (!els.pushModal.classList.contains("hidden")) pushPanel().primary({ keyboard: true });
      else pushPanel().open();
    }
    // UI-21：上面还叠着确认框 / 预览时，Esc 先关那一层
    if (e.key === "Escape" && !els.pushModal.classList.contains("hidden") && !overlayOpen()) pushPanel().close();
    // UI-32：⌘\ 开关图文列表（和长文一样）；有弹窗开着时不响应
    if (isModKey(e) && !e.altKey && !e.shiftKey && (e.code === "Backslash" || e.key === "\\")) {
      if (e.isComposing || modalOpen()) return;
      e.preventDefault();
      toggleSidebar();
    }
  });

  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    if (e.target.closest && e.target.closest(".image-grid")) return; // 排序由网格自己处理
    e.preventDefault();
    if (modalOpen()) return;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });
  window.addEventListener("paste", (e) => {
    if (modalOpen()) return;
    const files = [...(e.clipboardData?.files || [])].filter((f) => (f.type || "").startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    addFiles(files);
  });
  // UI-34：离开保护和长文同一套——关页 / 刷新 / 切走时立刻开存，还有没落盘的改动时让浏览器问一句，
  // 点左上角「墨川」回首页前先等保存写完（app/leave-guard.js）
  initLeaveGuards({
    isDirty: hasUnsavedPhotoEdits,
    flush: flushSave
  });

  // UI-32：按钮提示里写出快捷键（Mac 写 ⌘，Windows 写 Ctrl+）
  const listKey = platformKey("⌘\\");
  els.btnToggleSidebar.title = `显示 / 隐藏图文列表（${listKey}）`;
  els.btnToggleSidebar.setAttribute("aria-keyshortcuts", isMac ? "Meta+Backslash" : "Control+Backslash");
  els.btnPush.title = `推送（${platformKey("⌘Enter")}）`;
  els.btnPush.setAttribute("aria-keyshortcuts", isMac ? "Meta+Enter" : "Control+Enter");

  bindGridDrag();
}

function toggleSidebar() {
  if (sidebarDrawer && sidebarDrawer.toggle()) return;
  if (!sidebarDrawer && window.innerWidth <= 1080) {
    els.workspace.classList.toggle("sidebar-open");
    return;
  }
  const hidden = els.workspace.classList.toggle("no-sidebar");
  localStorage.setItem(SIDEBAR_KEY, hidden ? "0" : "1");
}

/* ------------------------------------------------------------------ */
/* 保存                                                                */
/* ------------------------------------------------------------------ */

let saveTimer = null;
let saving = false;
let saveQueued = false;

/* ---------------- 清理后的空白状态 ---------------- */

function hasPhotoDraft() {
  return !!(state.title.trim() || state.body.trim() || state.images.length);
}

/**
 * 清空后第一次输入才建图文，避免清理完又立刻冒出一条空稿。
 * 只有用户真的输入过（draftIntent）才建；建到一半页面被清空 / 删除 / 切走（clearEpoch 变了）
 * 就撤掉这篇刚建的稿，绝不让它变成列表里的空白项。
 */
async function ensureCurrentPhoto(startedAt) {
  if (state.currentId) return state.currentId;
  if (!draftIntent || !hasPhotoDraft()) return null;
  if (wipedSince(startedAt, "photos")) return null;

  const epoch = clearEpoch;
  const id = newPhotoId();
  const now = Date.now();

  async function dropDraft() {
    await deleteDoc(PHOTO_PREFIX + id).catch(() => {});
    await deleteDoc(IMAGES_PREFIX + id).catch(() => {});
    if (state.currentId === id) state.currentId = null;
    if (Array.isArray(state.photos)) state.photos = state.photos.filter((p) => p.id !== id);
    renderSidebar();
  }

  await saveDoc({ ...state.meta, title: state.title, body: state.body, updatedAt: now }, PHOTO_PREFIX + id);
  if (state.images.length) await saveDoc(state.images, IMAGES_PREFIX + id);
  if (wipedSince(startedAt, "photos") || (epoch !== clearEpoch && !hasPhotoDraft())) {
    await dropDraft();
    return null;
  }

  state.currentId = id;
  imagesDirty = false;
  const list = await upsertPhotoEntry(
    { id, title: photoTitle({ title: state.title }), updatedAt: now, count: state.images.length, cover: null },
    { front: true }
  );
  if (epoch !== clearEpoch && !hasPhotoDraft()) {
    await removePhotoEntry(id).catch(() => {});
    await dropDraft();
    return null;
  }
  state.photos = list;
  syncEditorDocument(id);
  syncSend("created", id);
  localStorage.setItem(LAST_KEY, id);
  return id;
}

/** 清空编辑器里的这篇（不动列表和落库）：删除最后一篇、清空数据、开新稿都用它 */
function clearEditor() {
  clearTimeout(saveTimer);
  draftIntent = false;
  clearEpoch += 1;
  state.currentId = null;
  syncEditorDocument(null);
  state.title = "";
  state.body = "";
  state.images = [];
  state.meta = {};
  renderDocSource();
  imagesDirty = false;
  markPhotoClean();
  coverMemo = { id: null, firstId: null, cover: null };
  els.titleInput.value = "";
  els.bodyInput.value = "";
  renderGrid();
  renderPreview();
  updateCounts();
  localStorage.removeItem(LAST_KEY);
}

/** 没有图文时的空白编辑器：不落库，等用户点「新建」或有内容时再建 */
function showEmptyPhoto(statusText = "") {
  clearEditor();
  state.photos = [];
  renderSidebar();
  setSaveState("idle", statusText);
}

/** 有图文、但用户从弹窗点了「发图文」：列表留着，编辑器先空着，第一次输入才建新稿 */
function beginNewDraft(statusText = "新图文") {
  clearEditor();
  renderSidebar();
  setSaveState("idle", statusText);
}

function initWipeSync() {
  // 回到这个窗口时重读一次索引：别的窗口新建 / 删除 / 恢复过，侧栏跟上（R2）
  window.addEventListener("focus", () => schedulePhotoListRefresh());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) schedulePhotoListRefresh();
  });
  if (!syncChannel) return;
  syncChannel.addEventListener("message", (e) => {
    const msg = e.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "wiped") {
      if (msg.scope === "photos" || msg.scope === "all") showEmptyPhoto("已清空");
      return;
    }
    if (msg.from && msg.from === PAGE_ID) return;
    if (!isPhotoListMessage(msg)) return;
    onRemotePhotoChange(msg);
  });
}

/* ---------------- 跨窗口：别的页面改了图文 ---------------- */

// 本页编辑计数：autosave 加一，存完记下存到哪一次；不相等就是有没存的修改
let photoEditSeq = 0;
let photoSavedSeq = 0;
// 别的窗口删掉的图文：正在保存的那一轮别再把它写回索引
const remoteDeleted = new Set();
let remoteWarnAt = 0;

function markPhotoClean() {
  photoSavedSeq = photoEditSeq;
}

function isPhotoDirty() {
  return photoEditSeq !== photoSavedSeq || imagesDirty;
}

function hasUnsavedPhotoEdits() {
  return saving || saveQueued || (isPhotoDirty() && !!(state.currentId || hasPhotoDraft()));
}

function syncSend(type, id, extra = {}) {
  if (!syncChannel) return;
  try {
    // 不带 articles、也不带整份列表：长文页会把 articles 当成长文列表，接收方自己重读索引
    syncChannel.postMessage({ ...extra, type, kind: "photo", id: id || null, from: PAGE_ID });
  } catch (e) {
    /* 页面正在关闭时可能抛错，忽略 */
  }
}

let listRefreshTimer = null;
let listRefreshAdopt = false;
function schedulePhotoListRefresh({ adopt = false } = {}) {
  if (adopt) listRefreshAdopt = true;
  clearTimeout(listRefreshTimer);
  listRefreshTimer = setTimeout(() => {
    const wantAdopt = listRefreshAdopt;
    listRefreshAdopt = false;
    refreshPhotoList({ adopt: wantAdopt }).catch(() => {});
  }, 160);
}

async function onRemotePhotoChange(msg) {
  // U16：别的窗口撤销了删除，这篇又回来了
  if (msg.type === "created" && msg.id) remoteDeleted.delete(msg.id);
  if (msg.type === "deleted" && msg.id) {
    remoteDeleted.add(msg.id);
    if (msg.id === state.currentId) await leaveRemovedPhoto("这篇图文已在别的窗口删除");
  } else if (msg.type === "saved" && msg.id && msg.id === state.currentId) {
    if (isPhotoDirty() || saving || switching) {
      const now = Date.now();
      if (isPhotoDirty() && now - remoteWarnAt > 8000) {
        remoteWarnAt = now;
        toast("另一个窗口刚保存了这篇图文，你这边还有未保存的修改");
      }
    } else {
      await adoptRemotePhoto(msg.id, { images: msg.images !== false });
    }
  }
  // 备份恢复可能整篇替换了当前这篇：没改动就重读
  schedulePhotoListRefresh({ adopt: msg.type === "restored" });
}

/** 重读索引并增量刷新侧栏；当前这篇不在索引里时区分「被删了」和「被旧页面覆盖掉了」 */
async function refreshPhotoList({ adopt = false } = {}) {
  const list = await readPhotoIndex();
  if (!state.currentId) {
    state.photos = list;
    renderSidebar();
    return;
  }
  const id = state.currentId;
  if (!list.some((p) => p.id === id)) {
    const doc = await loadDoc(PHOTO_PREFIX + id).catch(() => null);
    if (state.currentId !== id) return;
    // 另一篇标签页可能刚把它移进「最近删除」：库里还有正文，但列表里没有它，
    // 不能当成「索引丢了」补回来（旧代码在这个时间差里会把它复活）
    const trashed = doc ? (await trashedPhotoIds().catch(() => new Set())).has(id) : false;
    if (state.currentId !== id) return;
    if (!doc || trashed || remoteDeleted.has(id)) {
      remoteDeleted.add(id);
      state.photos = list;
      await leaveRemovedPhoto(hasPhotoDraft() ? "这篇图文已在别的窗口删除" : "");
      return;
    }
    // 文稿还在库里、索引里却没有：多半是旧版本页面整份写回过，把自己补回去
    state.photos = await upsertPhotoEntry(currentIndexEntry(Date.now(), coverMemo.id === id ? coverMemo.cover : null));
    renderSidebar();
    return;
  }
  state.photos = list;
  renderSidebar();
  if (adopt && !isPhotoDirty() && !saving && !switching) await adoptRemotePhoto(id, { images: true });
}

/** 当前这篇在别处没了：不保存、直接换到下一篇 */
async function leaveRemovedPhoto(message) {
  clearTimeout(saveTimer);
  imagesDirty = false;
  markPhotoClean();
  state.currentId = null;
  state.photos = state.photos.filter((p) => !remoteDeleted.has(p.id));
  const next = state.photos[0];
  if (next) await openPhoto(next.id, { flush: false });
  else showEmptyPhoto();
  renderSidebar();
  if (message) toast(message);
}

/** 同一篇在别的窗口保存过、本页没有改动：把库里的版本读进来 */
async function adoptRemotePhoto(id, { images = true } = {}) {
  const doc = await loadDoc(PHOTO_PREFIX + id).catch(() => null);
  if (!doc || state.currentId !== id || isPhotoDirty() || saving) return;
  let list = state.images;
  if (images) {
    list = (await loadDoc(IMAGES_PREFIX + id).catch(() => null)) || [];
    if (state.currentId !== id || isPhotoDirty() || saving) return;
  }
  const title = doc.title || "";
  const body = doc.body || "";
  const sameImages = list === state.images;
  if (title === state.title && body === state.body && sameImages) return;
  state.title = title;
  state.body = body;
  state.meta = docMeta(doc);
  if (!sameImages) {
    state.images = list;
    imagesDirty = false;
    renderGrid();
  }
  markPhotoClean();
  // 首图可能换了，侧栏里那张小封面以对方存的为准；本页下次保存时再按首图重算
  if (!sameImages) coverMemo = { id: null, firstId: null, cover: undefined };
  if (els.titleInput.value !== title) els.titleInput.value = title;
  if (els.bodyInput.value !== body) els.bodyInput.value = body;
  renderDocSource();
  renderPreview();
  updateCounts();
  setSaveState("saved", "已同步其他窗口");
}

/* ---------------- 列表里的小封面：只在首图变了时重算（R12） ---------------- */

let coverMemo = { id: null, firstId: null, cover: null };

/** 打开一篇时记下索引里现成的封面，首图没变就一直复用 */
function rememberCover(id) {
  const entry = state.photos.find((p) => p.id === id);
  const first = state.images[0];
  coverMemo = {
    id,
    firstId: first ? first.id : null,
    // 有图却没有现成封面（新建 / 采集转来的）：留 undefined，下次保存时补算
    cover: entry && (entry.cover || !first) ? entry.cover || null : undefined
  };
}

async function currentCover(id) {
  const first = state.images[0];
  const firstId = first ? first.id : null;
  if (coverMemo.id === id && coverMemo.firstId === firstId && coverMemo.cover !== undefined) return coverMemo.cover;
  const cover = first ? await makeCover(state.images) : null;
  coverMemo = { id, firstId, cover };
  return cover;
}

function currentIndexEntry(now, cover) {
  const entry = {
    id: state.currentId,
    title: photoTitle({ title: state.title }),
    updatedAt: now,
    count: state.images.length
  };
  if (cover !== undefined) entry.cover = cover;
  return entry;
}

// 只改了正文时索引里只有 updatedAt 在变：30 秒内不重复整条写回（R12），标题 / 张数 / 封面变了立刻写
const INDEX_TOUCH_MS = 30000;
let indexWrittenAt = { id: null, at: 0 };

async function writeIndexEntry(id, now, cover) {
  // 别的窗口刚把它移到最近删除：这一轮别把它写回索引（正文和图片留在库里，回收站里还能恢复）
  if (remoteDeleted.has(id)) return;
  if (state.currentId !== id) return;
  const entry = { id, title: photoTitle({ title: state.title }), updatedAt: now, count: state.images.length, cover };
  const old = state.photos.find((p) => p.id === id);
  const same =
    old &&
    old.title === entry.title &&
    (old.count || 0) === entry.count &&
    (old.cover || null) === (cover || null) &&
    indexWrittenAt.id === id &&
    now - indexWrittenAt.at < INDEX_TOUCH_MS;
  if (same) return;
  state.photos = await upsertPhotoEntry(entry);
  indexWrittenAt = { id, at: now };
}

function autosave(now = false) {
  if (!state.currentId && hasPhotoDraft()) draftIntent = true;
  photoEditSeq += 1;
  setSaveState("dirty");
  clearTimeout(saveTimer);
  if (now) doSave(false);
  else saveTimer = setTimeout(() => doSave(false), 1200);
}

async function makeCover(images) {
  const first = images[0];
  if (!first) return null;
  try {
    const img = await loadImage(first.dataUrl);
    const w = 180;
    const h = Math.round((img.naturalHeight / img.naturalWidth) * w) || 240;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = Math.min(320, h);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch (e) {
    return null;
  }
}

async function doSave(manual) {
  if (!state.currentId && !hasPhotoDraft()) return;
  // 没改动就不写：关页 / 切换时别拿本页内存里的旧稿盖掉别的窗口刚存的版本（R2）
  if (!manual && !isPhotoDirty()) return;
  if (saving) {
    saveQueued = true;
    return;
  }
  saving = true;
  const saveSeq = photoEditSeq;
  const startedAt = Date.now();
  setSaveState("saving");
  try {
    if (!state.currentId) await ensureCurrentPhoto(startedAt);
    if (!state.currentId) return;
    if (wipedSince(startedAt, "photos")) return;

    const id = state.currentId;
    const imagesChanged = imagesDirty;
    const now = Date.now();
    // 先铺 state.meta：source / sample / own 等字段原样保留
    await saveDoc({ ...state.meta, title: state.title, body: state.body, updatedAt: now }, PHOTO_PREFIX + id);
    if (imagesDirty) {
      // R4：写图期间又加 / 删 / 排了图，标记不能清，排队的那一轮还要再写一次
      const snapshot = state.images.slice();
      await saveDoc(state.images, IMAGES_PREFIX + id);
      if (state.images.length === snapshot.length && state.images.every((img, i) => img === snapshot[i])) {
        imagesDirty = false;
      }
    }
    // 封面只在首图变了时重算；索引只改自己这一条（R2 / R12）
    const cover = await currentCover(id);
    await writeIndexEntry(id, now, cover);
    syncSend("saved", id, { images: imagesChanged, updatedAt: now });
    renderSidebar();
    photoSavedSeq = Math.max(photoSavedSeq, saveSeq);
    setSaveState("saved", "", { at: Date.now() });
    if (manual) toast("已保存", { tone: "success" });
  } catch (e) {
    // R11：磁盘满等写入失败要说清楚，docDirty 保持 true，下次还会再存。
    // 配额类下面另弹一句带出路的提示；其他失败由 paintSaveState 弹一次报错 toast（UI-25）
    const quota = isQuotaError(e);
    setSaveState("error", saveErrorText(e), { detail: e && e.message ? String(e.message) : "", toastOnError: !quota });
    if (quota) toast("磁盘空间不足，这次没保存上。先到设置里清理一些不用的内容再试", { tone: "error" });
  } finally {
    saving = false;
    if (saveQueued) {
      saveQueued = false;
      doSave(false);
    }
  }
}

async function flushSave() {
  clearTimeout(saveTimer);
  await doSave(false);
  let guard = 0;
  while ((saving || saveQueued) && guard < 60) {
    await new Promise((r) => setTimeout(r, 50));
    guard += 1;
  }
}

/**
 * 顶栏保存状态（UI-25）：和长文共用 paintSaveState，一次写好文字、data-state、title。
 * 窄屏下只剩一个小圆点（app.css「保存状态」，长文、图文共用）：颜色看 data-state，文字在 title 里。
 * @param {"opened"|"dirty"|"saving"|"saved"|"error"|"idle"} kind
 * @param {string} [text] 覆盖默认文字（「新图文」「已同步其他窗口」「磁盘空间不足，保存失败」）
 * @param {object} [opts] 见 paintSaveState
 */
function setSaveState(kind, text, opts) {
  paintSaveState(els.saveState, kind, text, opts);
}

/* ------------------------------------------------------------------ */
/* 下载：图文名.zip（图文名/图文名.md + 01、02… 图片）                  */
/* ------------------------------------------------------------------ */

async function downloadPhoto() {
  if (!state.title.trim() && !state.body.trim() && !state.images.length) {
    toast("还没有内容可以下载");
    return;
  }
  if (els.btnDownload.disabled) return;
  els.btnDownload.disabled = true;
  toast("正在打包…");
  try {
    const res = await exportPhotoZip({ title: state.title, body: state.body, images: state.images });
    toast(`已下载 ${res.folder}.zip · 图文 + ${res.images} 张图`);
  } catch (e) {
    toast("打包失败：" + (e && e.message ? e.message : e), { tone: "error" });
  } finally {
    els.btnDownload.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 推送                                                                */
/* ------------------------------------------------------------------ */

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
  state.selection = { wechat_photo: true, xhs: true };
}

function persistSelection() {
  localStorage.setItem(SELECTION_KEY, JSON.stringify(state.selection));
}

function renderPlatformList() {
  els.platformList.innerHTML = "";
  PLATFORMS.forEach((p) => {
    const li = document.createElement("li");
    li.className = "platform-item" + (state.selection[p.id] ? " checked" : "") + (state.running ? " is-disabled" : "");
    li.dataset.id = p.id;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!state.selection[p.id];
    // UI-74：推送中锁住列表
    cb.disabled = !!state.running;

    const tint = PLATFORM_TINT[p.id] || {};
    // 同长文页：优先官方图标，找不到图形才退回首字
    const avatar = document.createElement("span");
    avatar.className = "platform-avatar";
    const icon = platformIcon(p.id, 30);
    if (icon) {
      avatar.classList.add("has-ico");
      avatar.innerHTML = icon;
    } else {
      avatar.textContent = tint.text || p.name.slice(0, 1);
      if (tint.bg) avatar.style.setProperty("--avatar-bg", tint.bg);
      if (tint.ink) avatar.style.setProperty("--avatar-ink", tint.ink);
    }

    const info = document.createElement("div");
    info.className = "platform-info";
    info.innerHTML = `<div class="platform-name">${p.name}</div><div class="platform-desc">${p.desc}</div>`;

    const status = document.createElement("div");
    status.className = "platform-status";
    status.dataset.role = "status";

    li.append(cb, avatar, info, status);
    li.addEventListener("click", (e) => {
      if (state.running) return;
      if (e.target === cb) return;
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
    });
    els.platformList.appendChild(li);
  });
  updateSummary();
}

function updateSummary() {
  pushOptionsUi().sync();
  pushPanel().refreshSelection();
}

/* 推送面板里的分平台选项：标题上限/短标题、公众号贴图的导流自查（app/push-options.js） */
let pushOptions = null;
function pushOptionsUi() {
  if (!pushOptions) {
    pushOptions = createPushOptions({
      listEl: els.platformList,
      onDeliveryChange: () => pushPanel().refreshSelection(),
      onSync: renderImageLimits,
      isSelected: (id) => !!state.selection[id],
      getTitle: () => state.title.trim() || "未命名图文",
      getRawTitle: () => state.title,
      getBody: () => state.body,
      getImages: () => state.images,
      ensureSaved: () => state.currentId ? undefined : flushSave(),
      wrapModule: "photo",
      getDocId: () => state.currentId,
      names: Object.fromEntries(PLATFORMS.map((p) => [p.id, p.name])),
      scan: {
        wechat_photo: plan => ({ text: `${plan.finalTitle}\n${plan.finalBody}` })
      },
      // U9：每个平台会截掉多少张图、多少字（app/photo-clip.js），X 可以填短文案
      decorate: (extra, id, wrap, plan, refresh) =>
        decoratePhotoClip(extra, id, {
          wrap, plan:plan.clip, editedText:plan.editedText, refresh,
          getDocId: () => state.currentId,
          names: Object.fromEntries(PLATFORMS.map((p) => [p.id, p.name]))
        })
    });
  }
  return pushOptions;
}

/* 推送任务控制：停止 / 只重试失败的 / 登录检查 / 只显示本篇的任务 / 推送记录 / 键盘与读屏（app/push-panel.js） */
let pushPanelCtl = null;
function pushPanel() {
  if (!pushPanelCtl) {
    pushPanelCtl = createPushPanel({
      page: "photo",
      getDelivery: pushOptionsUi().delivery,
      els,
      state,
      platforms: PLATFORMS,
      getDoc: () => ({ id: state.currentId, title: state.title.trim() || "未命名图文" }),
      getRawTitle: () => state.title,
      getSelected: () => PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id),
      setSelected: (id, on) => {
        state.selection[id] = on;
      },
      persistSelection: () => persistSelection(),
      renderPlatformList: () => renderPlatformList(),
      validateOpen: () => {
        if (!state.images.length) return "图文至少要有一张图片";
        if (!state.body.trim() && !state.title.trim()) return "写点标题或正文再推";
        return "";
      },
      isFresh: isJobFresh,
      runPush: (opts) => runPush(opts),
      // 切换文稿后按新文稿重画任务（返回 false 表示没有可显示的任务）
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

async function buildPayload(ids = null, { confirm = false, automatic = false } = {}) {
  const selected = Array.isArray(ids) ? ids : PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id);
  const plans = pushOptionsUi().plans(selected, await loadBodyWrap());
  const needed = new Set(plans.flatMap(plan => plan.images.map(img => img.id)));
  const images = state.images.filter(img => needed.has(img.id)).map((img) => ({
    id: img.id,
    filename: img.filename,
    dataUrl: img.dataUrl
  }));
  const payload = {
    kind: "photo",
    title: state.title.trim() || "未命名图文",
    body: state.body.trim(),
    images
  };
  const names = Object.fromEntries(PLATFORMS.map(p => [p.id, p.name]));
  if (confirm && !await confirmPlatformPlans(plans, names, { automatic })) return null;
  const base = buildPushVariants({ selected, title: payload.title, docId: state.currentId });
  const variants = mediaVariants(payload, base, plans);
  if (variants) payload.variants = variants;
  return payload;
}

let pushPreparing = false;
async function runPush(opts = {}) {
  if (state.running) {
    const stale = !state.jobSeenAt || Date.now() - state.jobSeenAt > 20000;
    if (!stale) return;
    state.running = false;
  }
  let chosen = Array.isArray(opts.only)
    ? PLATFORMS.filter((p) => opts.only.includes(p.id))
    : PLATFORMS.filter((p) => state.selection[p.id]);
  if (!chosen.length) {
    toast("先选一个平台", { tone: "error" });
    return;
  }
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
    toast("请在浏览器插件环境里使用推送功能", { tone: "error" });
    return;
  }
  // U4：先看登录态，没登录的平台问一句（跳过 / 仍然推 / 先去登录）
  if (pushPreparing) return;
  pushPreparing = true;
  // auto：开发者版同步时不弹对话框（要弹窗的平台在发起前已经跳过）
  let auto = false;
  /* @dev-only */ auto = opts.auto === true; /* @end-dev-only */
  let allowed = null;
  try {
    allowed = auto ? chosen.map((p) => p.id) : await pushPanel().beforeStart(chosen.map((p) => p.id));
  } finally {
    pushPreparing = false;
  }
  if (!allowed || !allowed.length) return;
  chosen = chosen.filter((p) => allowed.includes(p.id));

  // 等后台回执期间 ⌘Enter 再按也不重复起任务
  pushPreparing = true;
  try {
    const payload = await buildPayload(chosen.map((p) => p.id), { confirm:true, automatic:auto });
    if (!payload) return;
    if (!auto) payload.publishScope = opts.publishScope || [];
    const sizeCheck = checkPayloadSize(payload);
    if (sizeCheck.level === "block") throw new Error(sizeCheck.message);
    if (sizeCheck.level === "warn") toast(sizeCheck.message);
    /* @dev-only */ if (auto) Object.assign(payload, { batch: true, batchToken: opts.batchToken }); /* @end-dev-only */
    els.btnStartPush.disabled = true;
    els.btnStartPush.textContent = "启动中…";
    // U5：任务记下推的是哪篇；U7：retryOf 让其余平台的回执带进新任务
    const res = await startPushJob(chosen.map((p) => p.id), payload, {
      /* @dev-only */ attempts: auto ? 1 : undefined, /* @end-dev-only */
      doc: pushPanel().docMeta(),
      retryOf: opts.retryOf || null
    });
    if (!res || !res.ok) {
      resetPushButton();
      /* @dev-only */ if (auto) throw Object.assign(new Error(res?.error || "未收到推送回执"), { uncertain: !res || res.uncertain }); /* @end-dev-only */
      toast((res && res.error) || "任务启动失败", { tone: "error" });
      return;
    }
    state.job = res.job;
    state.jobSeenAt = Date.now();
    pushPanel().render(res.job);
    pushPanel().onStarted(res);
    /* @dev-only */ if (auto) return res.job; /* @end-dev-only */
  } catch (e) {
    resetPushButton();
    /* @dev-only */ if (auto) throw e; /* @end-dev-only */
    toast(String(e.message || e), { tone: "error" });
  } finally {
    pushPreparing = false;
  }
}

/** 没推起来：按钮回到推之前的样子（上一次的结果还在就照它重画） */
function resetPushButton() {
  els.btnStartPush.disabled = false;
  els.btnStartPush.textContent = "开始推送";
  if (state.job && isJobFresh(state.job) && state.job.status !== "running") pushPanel().render(state.job);
  else pushPanel().reset();
}

/* 提示：toast 来自 delete-undo.js 的 pageToast（UI-19，和撤销条排在同一个队列里，不再各自计时互相收掉） */

/* 调试钩子 */
window.__inkstreamPhoto = {
  state,
  buildPayload,
  addFiles,
  renderGrid
};
