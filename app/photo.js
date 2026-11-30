/**
 * 墨川 inkstream — 图文编辑器
 *
 * 数据模型：一篇图文 = 标题 + 正文 + 有序图片数组。
 * 图片顺序就是发布顺序，第一张是封面（小红书的封面、公众号贴图的首图）。
 *
 * 存储和长文编辑器一致：一篇一条 photo:<id>，图片单独存 photo-images:<id>，
 * 列表存 photo-index（顺带存一张很小的封面缩略图，供主页和侧栏显示）。
 */

import { jobFraction, createFractionTracker } from "../shared/job.js";
import { startPushJob } from "../shared/push-client.js";
import { createPushOptions, buildPushVariants } from "./push-options.js";
import { loadDoc, saveDoc, deleteDoc } from "./store.js";
import { wipedSince } from "../shared/wipe.js";
import { exportPhotoZip } from "./export.js";
import { platformIcon } from "../shared/brand-icons.js";
import { renderPushResult } from "./push-result.js";
import { renderSourceBar, normalizeSource } from "./source-bar.js";
import { ENTRY_ICONS, TRASH_ICON } from "./entries.js";

const PHOTO_PREFIX = "photo:";
const IMAGES_PREFIX = "photo-images:";
const INDEX_KEY = "photo-index";
const SELECTION_KEY = "inkstream:photo-selection";
const SIDEBAR_KEY = "inkstream:photo-sidebar";
const LAST_KEY = "inkstream:last-photo";

let syncChannel = null;
try {
  syncChannel = new BroadcastChannel("inkstream:sync");
} catch (e) {
  syncChannel = null;
}

/** 小红书：标题 20 字、正文 1000 字、18 张图；公众号贴图：标题 64、描述 1000、20 张图 */
const LIMIT = {
  title: 64,
  xhsTitle: 20,
  body: 1000,
  images: 18,
  maxEdge: 1600
};

const PLATFORMS = [
  { id: "wechat_photo", name: "公众号贴图", desc: "图片消息，填好图片和描述后保存草稿" },
  { id: "xhs", name: "小红书", desc: "图文笔记，填好后自动存进草稿箱" },
  { id: "instagram", name: "Instagram", desc: "填好图片和配文，停在分享前（网页版没有草稿箱）" },
  { id: "x", name: "X", desc: "文字 + 最多 4 张图，存进 Unsent posts 草稿" },
  { id: "facebook", name: "Facebook", desc: "填好文字和图片，能存草稿就存，否则停在发布前" }
];

const PLATFORM_TINT = {
  wechat_photo: { bg: "rgba(7, 193, 96, 0.14)", ink: "#0f7a45", text: "微" },
  xhs: { bg: "rgba(255, 36, 66, 0.12)", ink: "#b3112c", text: "红" },
  instagram: { bg: "rgba(225, 48, 108, 0.12)", ink: "#a82a58", text: "IG" },
  x: { bg: "rgba(15, 20, 25, 0.08)", ink: "#0f1419", text: "X" },
  facebook: { bg: "rgba(24, 119, 242, 0.12)", ink: "#0f5bbd", text: "f" }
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
    "body-input",
    "title-count",
    "body-count",
    "title-note",
    "image-grid",
    "image-count",
    "image-hint",
    "btn-add-image",
    "btn-cover",
    "btn-clear-images",
    "btn-download",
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
        state.job = msg.job;
        state.jobSeenAt = Date.now();
        renderJob(msg.job);
      }
    });
  }

  restoreSelection();
  renderPlatformList();
  bindEvents();
  initWipeSync();

  if (localStorage.getItem(SIDEBAR_KEY) === "0") {
    els.workspace.classList.add("no-sidebar");
  }

  await bootstrap();
  restoreJob();
}

/* ------------------------------------------------------------------ */
/* 文稿                                                                */
/* ------------------------------------------------------------------ */

function newPhotoId() {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function photoTitle(p) {
  return (p && p.title && p.title.trim()) || "未命名图文";
}

async function bootstrap() {
  state.photos = (await loadDoc(INDEX_KEY).catch(() => null)) || [];
  if (!state.photos.length) {
    await createPhoto({}, { silent: true });
    return;
  }
  const wanted = new URLSearchParams(location.search).get("doc");
  const last = localStorage.getItem(LAST_KEY);
  const target =
    (wanted && state.photos.find((p) => p.id === wanted)) ||
    state.photos.find((p) => p.id === last) ||
    state.photos[0];

  // 弹窗的「发图文」带 ?new=1：手头这组已经是空的就直接用
  if (new URLSearchParams(location.search).get("new") === "1") {
    const doc = await loadDoc(PHOTO_PREFIX + target.id).catch(() => null);
    const images = (await loadDoc(IMAGES_PREFIX + target.id).catch(() => null)) || [];
    const blank =
      !String((doc && doc.title) || "").trim() &&
      !String((doc && doc.body) || "").trim() &&
      !images.length;
    if (!blank) {
      await createPhoto({}, { silent: true });
      renderSidebar();
      return;
    }
  }

  await openPhoto(target.id, { flush: false });
}

async function openPhoto(id, { flush = true } = {}) {
  if (!id || id === state.currentId) return;
  if (flush) await flushSave();
  const doc = await loadDoc(PHOTO_PREFIX + id).catch(() => null);
  const images = (await loadDoc(IMAGES_PREFIX + id).catch(() => null)) || [];

  state.currentId = id;
  state.title = (doc && doc.title) || "";
  state.body = (doc && doc.body) || "";
  state.images = images;
  state.meta = docMeta(doc);
  renderDocSource();
  imagesDirty = false;

  els.titleInput.value = state.title;
  els.bodyInput.value = state.body;
  renderGrid();
  renderPreview();
  updateCounts();
  renderSidebar();
  setSaveState(doc ? "已打开" : "新图文");
  localStorage.setItem(LAST_KEY, id);
  els.workspace.classList.remove("sidebar-open");
}

async function createPhoto(data = {}, { silent = false } = {}) {
  const id = newPhotoId();
  const now = Date.now();
  await saveDoc(
    { ...docMeta(data), title: data.title || "", body: data.body || "", updatedAt: now },
    PHOTO_PREFIX + id
  );
  if (data.images && data.images.length) {
    await saveDoc(data.images, IMAGES_PREFIX + id);
  }
  state.photos.unshift({
    id,
    title: photoTitle(data),
    updatedAt: now,
    count: (data.images || []).length,
    cover: null
  });
  await saveDoc(state.photos, INDEX_KEY);
  await openPhoto(id, { flush: false });
  if (!silent) renderSidebar();
  return id;
}

let switching = false;

async function switchPhoto(id) {
  if (!id || id === state.currentId || switching) return;
  switching = true;
  try {
    clearTimeout(saveTimer);
    await flushSave();
    await openPhoto(id, { flush: false });
  } finally {
    switching = false;
  }
}

async function deletePhoto(id) {
  const item = state.photos.find((p) => p.id === id);
  if (!item) return;
  if (!confirm(`删除《${photoTitle(item)}》？删除后无法恢复。`)) return;
  await deleteDoc(PHOTO_PREFIX + id).catch(() => {});
  await deleteDoc(IMAGES_PREFIX + id).catch(() => {});
  state.photos = state.photos.filter((p) => p.id !== id);
  await saveDoc(state.photos, INDEX_KEY);
  if (state.currentId === id) {
    const next = state.photos[0];
    state.currentId = null;
    if (next) await openPhoto(next.id, { flush: false });
    else await createPhoto({}, { silent: true });
  }
  renderSidebar();
  toast("已删除");
}

async function newPhoto() {
  const empty = !state.title.trim() && !state.body.trim() && !state.images.length;
  if (empty) {
    els.titleInput.focus();
    return;
  }
  await createPhoto({});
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

function renderSidebar() {
  if (!els.photoList) return;
  els.photoList.innerHTML = "";
  if (!state.photos.length) {
    const li = document.createElement("li");
    li.className = "article-empty";
    li.textContent = "还没有图文";
    els.photoList.appendChild(li);
    return;
  }
  for (const p of state.photos) {
    const li = document.createElement("li");
    li.className = "article-item" + (p.id === state.currentId ? " active" : "");
    li.title = photoTitle(p);

    // 和长文、素材库同一个坑位：46px 方图，没封面就放「图文」图形
    const thumb = document.createElement("span");
    thumb.className = "article-item-thumb";
    thumb.setAttribute("aria-hidden", "true");
    if (p.cover) {
      const img = document.createElement("img");
      img.src = p.cover;
      img.alt = "";
      thumb.appendChild(img);
    } else {
      thumb.innerHTML = ENTRY_ICONS.photo;
    }

    const box = document.createElement("span");
    box.className = "article-item-text";
    const t = document.createElement("span");
    t.className = "article-item-title";
    t.textContent = photoTitle(p);
    const m = document.createElement("span");
    m.className = "article-item-meta";
    m.textContent = [`${p.count || 0} 张图`, formatTime(p.updatedAt)].filter(Boolean).join(" · ");
    box.append(t, m);

    const del = document.createElement("button");
    del.className = "article-del";
    del.type = "button";
    del.innerHTML = TRASH_ICON;
    del.title = "删除这篇";
    del.setAttribute("aria-label", "删除这篇");
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      deletePhoto(p.id);
    });

    li.append(thumb, box, del);
    li.addEventListener("click", () => switchPhoto(p.id));
    els.photoList.appendChild(li);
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
    toast("这些图片读不出来");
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

function removeImage(id) {
  const idx = state.images.findIndex((img) => img.id === id);
  if (idx < 0) return;
  state.images.splice(idx, 1);
  imagesDirty = true;
  renderGrid();
  renderPreview();
  updateCounts();
  autosave(true);
}

function clearImages() {
  if (!state.images.length) return;
  if (!confirm(`清空这 ${state.images.length} 张图片？`)) return;
  state.images = [];
  imagesDirty = true;
  renderGrid();
  renderPreview();
  updateCounts();
  autosave(true);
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
    }

    const actions = document.createElement("div");
    actions.className = "tile-actions";
    actions.append(
      tileButton("←", "前移", () => moveImage(idx, idx - 1), idx === 0),
      tileButton("→", "后移", () => moveImage(idx, idx + 1), idx === state.images.length - 1),
      tileButton("×", "移除", () => removeImage(img.id), false, true)
    );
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
  els.imageCount.textContent = `${state.images.length} / ${LIMIT.images}`;
  els.imageCount.classList.toggle("over", state.images.length >= LIMIT.images);
}

function tileButton(text, title, onClick, disabled, danger) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "tile-btn" + (danger ? " danger" : "");
  btn.textContent = text;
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

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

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
    ? escapeHtml(body).replace(/#([^\s#]+)/g, '<span class="tag">#$1</span>')
    : "";
  els.noteText.classList.toggle("hidden", !body);

  if (els.previewNote) {
    const len = [...body].length;
    els.previewNote.textContent = len > LIMIT.body ? `超出 ${len - LIMIT.body} 字` : "";
  }
}

function updateCounts() {
  const titleLen = [...state.title].length;
  els.titleCount.textContent = `${titleLen} / ${LIMIT.xhsTitle}`;
  els.titleCount.classList.toggle("over", titleLen > LIMIT.xhsTitle && titleLen <= LIMIT.title);
  els.titleCount.classList.toggle("danger", titleLen > LIMIT.title);
  updateTitleNote(titleLen);

  const bodyLen = [...state.body].length;
  els.bodyCount.textContent = `${bodyLen} / ${LIMIT.body}`;
  els.bodyCount.classList.toggle("danger", bodyLen > LIMIT.body);

  els.statImages.textContent = `${state.images.length} 张图`;
  els.statChars.textContent = `${bodyLen} 字`;
}

/* 标题提示：超出小红书上限时给出说明 */
function updateTitleNote(len) {
  if (!els.titleNote) return;
  if (len > LIMIT.title) {
    els.titleNote.textContent = `标题超出公众号贴图 ${LIMIT.title} 字上限，推送时会截断。`;
    els.titleNote.style.color = "var(--danger)";
  } else if (len > LIMIT.xhsTitle) {
    els.titleNote.textContent = `超过小红书 ${LIMIT.xhsTitle} 字上限，推到小红书时会截断到 ${LIMIT.xhsTitle} 字。`;
    els.titleNote.style.color = "var(--warn)";
  } else {
    els.titleNote.textContent = `小红书最多 ${LIMIT.xhsTitle} 字，公众号贴图可到 ${LIMIT.title} 字；Instagram / X / Facebook 没有标题字段，标题会并进正文第一行。`;
    els.titleNote.style.color = "";
  }
}

/* ------------------------------------------------------------------ */
/* 事件                                                                */
/* ------------------------------------------------------------------ */

function bindEvents() {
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
          onInsert: insertCoverImage,
          toast
        })
      )
      .catch((err) => toast("封面面板没能打开：" + (err && err.message ? err.message : String(err))));
  });
  els.imageInput.addEventListener("change", (e) => {
    addFiles(e.target.files);
    e.target.value = "";
  });
  els.btnClearImages.addEventListener("click", clearImages);

  els.btnNewPhoto.addEventListener("click", newPhoto);
  els.btnToggleSidebar.addEventListener("click", toggleSidebar);
  els.btnSettings.addEventListener("click", () => {
    window.open(chrome.runtime.getURL("app/settings.html"), "_blank");
  });

  els.btnDownload.addEventListener("click", downloadPhoto);
  els.btnPush.addEventListener("click", openPushModal);
  els.btnCloseModal.addEventListener("click", closePushModal);
  els.btnCancelPush.addEventListener("click", closePushModal);
  els.btnStartPush.addEventListener("click", runPush);
  els.btnToggleAll.addEventListener("click", toggleAll);
  els.pushModal.addEventListener("click", (e) => {
    if (e.target === els.pushModal) closePushModal();
  });
  els.jobFab.addEventListener("click", () => {
    els.pushModal.classList.remove("hidden");
    if (state.job) {
      renderPlatformList();
      renderJob(state.job);
    }
    updateFab(state.job);
  });

  document.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      doSave(true);
    }
    if (mod && e.key === "Enter") {
      e.preventDefault();
      if (!els.pushModal.classList.contains("hidden")) runPush();
      else openPushModal();
    }
    if (e.key === "Escape" && !els.pushModal.classList.contains("hidden")) closePushModal();
  });

  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    if (e.target.closest && e.target.closest(".image-grid")) return; // 排序由网格自己处理
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });
  window.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => (f.type || "").startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    addFiles(files);
  });
  window.addEventListener("beforeunload", () => {
    clearTimeout(saveTimer);
    doSave(false);
  });

  bindGridDrag();
}

function toggleSidebar() {
  if (window.innerWidth <= 1080) {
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

/** 清空后第一次输入才建图文，避免清理完又立刻冒出一条空稿 */
async function ensureCurrentPhoto(startedAt) {
  if (state.currentId) return state.currentId;
  if (wipedSince(startedAt, "photos")) return null;

  const id = newPhotoId();
  const now = Date.now();
  await saveDoc({ ...state.meta, title: state.title, body: state.body, updatedAt: now }, PHOTO_PREFIX + id);
  if (state.images.length) await saveDoc(state.images, IMAGES_PREFIX + id);
  if (wipedSince(startedAt, "photos")) {
    await deleteDoc(PHOTO_PREFIX + id).catch(() => {});
    await deleteDoc(IMAGES_PREFIX + id).catch(() => {});
    return null;
  }

  state.currentId = id;
  imagesDirty = false;
  state.photos.unshift({
    id,
    title: photoTitle({ title: state.title }),
    updatedAt: now,
    count: state.images.length,
    cover: null
  });
  await saveDoc(state.photos, INDEX_KEY);
  localStorage.setItem(LAST_KEY, id);
  return id;
}

function resetAfterWipe() {
  clearTimeout(saveTimer);
  state.currentId = null;
  state.title = "";
  state.body = "";
  state.images = [];
  state.photos = [];
  state.meta = {};
  renderDocSource();
  imagesDirty = false;
  els.titleInput.value = "";
  els.bodyInput.value = "";
  renderGrid();
  renderPreview();
  updateCounts();
  renderSidebar();
  setSaveState("已清空");
  localStorage.removeItem(LAST_KEY);
}

function initWipeSync() {
  if (!syncChannel) return;
  syncChannel.addEventListener("message", (e) => {
    const msg = e.data;
    if (!msg || msg.type !== "wiped") return;
    if (msg.scope === "photos" || msg.scope === "all") resetAfterWipe();
  });
}

function autosave(now = false) {
  setSaveState("未保存");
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
  if (saving) {
    saveQueued = true;
    return;
  }
  saving = true;
  const startedAt = Date.now();
  setSaveState("保存中…");
  try {
    if (!state.currentId) await ensureCurrentPhoto(startedAt);
    if (!state.currentId) return;
    if (wipedSince(startedAt, "photos")) return;

    const id = state.currentId;
    const now = Date.now();
    // 先铺 state.meta：source / sample / own 等字段原样保留
    await saveDoc({ ...state.meta, title: state.title, body: state.body, updatedAt: now }, PHOTO_PREFIX + id);
    if (imagesDirty) {
      await saveDoc(state.images, IMAGES_PREFIX + id);
      imagesDirty = false;
    }
    const cover = await makeCover(state.images);
    const entry = state.photos.find((p) => p.id === id);
    if (entry) {
      entry.title = photoTitle({ title: state.title });
      entry.updatedAt = now;
      entry.count = state.images.length;
      entry.cover = cover;
    }
    await saveDoc(state.photos, INDEX_KEY);
    renderSidebar();
    const t = new Date();
    setSaveState(`已保存 ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`);
    if (manual) toast("已保存");
  } catch (e) {
    setSaveState("保存失败");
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

function setSaveState(text) {
  els.saveState.textContent = text;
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
    toast("打包失败：" + (e && e.message ? e.message : e));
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
    li.className = "platform-item" + (state.selection[p.id] ? " checked" : "");
    li.dataset.id = p.id;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!state.selection[p.id];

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
  const count = PLATFORMS.filter((p) => state.selection[p.id]).length;
  els.pushSummary.textContent = count ? `已选 ${count} 个平台` : "至少选一个平台";
  els.btnStartPush.disabled = count === 0 || state.running;
  pushOptionsUi().sync();
}

/* 推送面板里的分平台选项：标题上限/短标题、公众号贴图的导流自查（app/push-options.js） */
let pushOptions = null;
function pushOptionsUi() {
  if (!pushOptions) {
    pushOptions = createPushOptions({
      listEl: els.platformList,
      isSelected: (id) => !!state.selection[id],
      getTitle: () => state.title.trim() || "未命名图文",
      getDocId: () => state.currentId,
      names: Object.fromEntries(PLATFORMS.map((p) => [p.id, p.name])),
      scan: {
        wechat_photo: () => ({ text: `${state.title}\n${state.body}` })
      }
    });
  }
  return pushOptions;
}

function toggleAll() {
  const allOn = PLATFORMS.every((p) => state.selection[p.id]);
  PLATFORMS.forEach((p) => (state.selection[p.id] = !allOn));
  persistSelection();
  renderPlatformList();
}

function openPushModal() {
  if (!state.images.length) {
    toast("图文至少要有一张图片");
    return;
  }
  if (!state.body.trim() && !state.title.trim()) {
    toast("写点标题或正文再推");
    return;
  }
  renderPlatformList();
  els.pushModal.classList.remove("hidden");
  if (state.job && isJobFresh(state.job)) {
    els.pushProgress.classList.remove("hidden");
    renderJob(state.job);
  }
  updateFab(state.job);
}

function closePushModal() {
  els.pushModal.classList.add("hidden");
  if (state.job && isJobFresh(state.job)) updateFab(state.job);
}

function buildPayload() {
  const images = state.images.map((img) => ({
    id: img.id,
    filename: img.filename,
    dataUrl: img.dataUrl
  }));
  const payload = {
    kind: "photo",
    title: state.title.trim() || "未命名图文",
    body: state.body.trim().slice(0, LIMIT.body),
    images
  };
  // 分平台短标题（只有主标题在该平台超长、且填了短标题时才有）；后台推每个平台前合并
  const variants = buildPushVariants({
    selected: PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id),
    title: payload.title,
    docId: state.currentId
  });
  if (variants) payload.variants = variants;
  return payload;
}

function setStatus(id, cls, text, detail) {
  const li = els.platformList.querySelector(`.platform-item[data-id="${id}"]`);
  if (!li) return;
  const el = li.querySelector('[data-role="status"]');
  el.className = "platform-status " + (cls || "");
  el.textContent = "";
  if (cls === "running") {
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    el.appendChild(spinner);
  }
  el.appendChild(document.createTextNode(text));
  el.title = detail || text;
}

async function runPush() {
  if (state.running) {
    const stale = !state.jobSeenAt || Date.now() - state.jobSeenAt > 20000;
    if (!stale) return;
    state.running = false;
  }
  const chosen = PLATFORMS.filter((p) => state.selection[p.id]);
  if (!chosen.length) {
    toast("先选一个平台");
    return;
  }
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
    toast("请在浏览器插件环境里使用推送功能");
    return;
  }
  const payload = buildPayload();
  els.btnStartPush.disabled = true;
  els.btnStartPush.textContent = "启动中…";
  try {
    const res = await startPushJob(chosen.map((p) => p.id), payload);
    if (!res || !res.ok) {
      els.btnStartPush.disabled = false;
      els.btnStartPush.textContent = "开始推送";
      toast((res && res.error) || "任务启动失败");
      return;
    }
    state.job = res.job;
    state.jobSeenAt = Date.now();
    startJobView(res.job);
  } catch (e) {
    els.btnStartPush.disabled = false;
    els.btnStartPush.textContent = "开始推送";
    toast(String(e.message || e));
  }
}

/* ---------------- 任务进度 ---------------- */

let jobTicker = null;

function isJobFresh(job) {
  if (!job) return false;
  if (job.status === "running") return true;
  return job.finishedAt && Date.now() - job.finishedAt < 10 * 60 * 1000;
}

function jobDoneCount(job) {
  return job.platforms.filter((p) => p.status === "done" || p.status === "error").length;
}

// 进度条只许往前走：切回窗口时旧消息可能后到，直接渲染会让 bar 往回缩
const trackJobFraction = createFractionTracker();

function setBarWidth(frac) {
  const pct = Math.max(0, Math.min(100, frac * 100));
  els.pushBarFill.style.width = `${pct.toFixed(1)}%`;
  els.pushProgressLabel.textContent = `${Math.round(pct)}%`;
}

function startJobView(job) {
  job.platforms.forEach((p) => setStatus(p.id, "idle", "排队中"));
  els.pushProgress.classList.remove("hidden");
  setBarWidth(0);
  renderJob(job);
}

function renderJob(job) {
  if (!job) return;
  state.job = job;
  state.running = job.status === "running";
  const total = job.platforms.length || 1;
  const done = jobDoneCount(job);
  const frac = trackJobFraction(job);

  els.pushProgress.classList.remove("hidden");
  setBarWidth(frac);

  const jobIds = new Set(job.platforms.map((p) => p.id));
  for (const platform of PLATFORMS) {
    if (!jobIds.has(platform.id)) setStatus(platform.id, "idle", "");
  }

  for (const p of job.platforms) {
    if (p.status === "running") {
      const secs = Math.max(0, Math.round((Date.now() - (p.startedAt || Date.now())) / 1000));
      setStatus(p.id, "running", `${p.label || "处理中"} · ${secs}s`);
    } else if (p.status === "done") {
      setStatus(p.id, "done", "已填入草稿", p.message || "");
    } else if (p.status === "error") {
      setStatus(p.id, "error", p.message || "写入失败");
    } else if (p.status === "queued") {
      setStatus(p.id, "idle", "排队中");
    }
  }

  updateFab(job);

  // 结果页：平台行的点击回执 + 完成清单 / 失败诊断（app/push-result.js）
  renderPushResult(job, {
    list: els.platformList,
    box: document.getElementById("push-result"),
    platformIds: PLATFORMS.map((p) => p.id),
    page: "photo"
  });

  if (job.status === "running") {
    els.btnStartPush.textContent = `推送中 ${done}/${total}`;
    els.btnStartPush.disabled = true;
    els.pushSummary.textContent = `正在推送第 ${Math.min(done + 1, total)} / ${total} 个平台（${Math.round(frac * 100)}%）`;
    if (!jobTicker) {
      jobTicker = setInterval(() => {
        if (state.job && state.job.status === "running") renderJob(state.job);
        else {
          clearInterval(jobTicker);
          jobTicker = null;
        }
      }, 1000);
    }
  } else {
    const okCount = job.platforms.filter((p) => p.status === "done").length;
    const failCount = job.platforms.filter((p) => p.status === "error").length;
    els.btnStartPush.textContent = "再次推送";
    els.btnStartPush.disabled = false;
    els.pushSummary.textContent =
      job.status === "stopped"
        ? "已停止；已推送的内容仍留在各平台草稿里"
        : `完成 ${okCount} 个${failCount ? `，失败 ${failCount} 个` : ""}；页面已停在草稿状态`;
    if (jobTicker) {
      clearInterval(jobTicker);
      jobTicker = null;
    }
  }
}

function updateFab(job) {
  if (!els.jobFab) return;
  const modalOpen = !els.pushModal.classList.contains("hidden");
  if (!job || !isJobFresh(job) || modalOpen) {
    els.jobFab.classList.add("hidden");
    return;
  }
  const total = job.platforms.length || 1;
  const okCount = job.platforms.filter((p) => p.status === "done").length;
  const failCount = job.platforms.filter((p) => p.status === "error").length;
  const runningP = job.platforms.find((p) => p.status === "running");
  const running = job.status === "running";

  els.jobFab.classList.remove("hidden");
  els.jobFab.classList.toggle("done", !running && failCount === 0);
  els.jobFab.classList.toggle("error", !running && failCount > 0);

  if (running) {
    const pct = Math.round(jobFraction(job) * 100);
    const label = runningP && runningP.label ? ` · ${runningP.label}` : "";
    els.jobFabText.textContent = `推送中 ${pct}%${label}`;
  } else {
    els.jobFabText.textContent = `推送结束 · 成功 ${okCount}/${total}${failCount ? `，失败 ${failCount}` : ""}`;
  }
}

async function restoreJob() {
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) return;
  const res = await chrome.runtime.sendMessage({ type: "inkstream:get-job" }).catch(() => null);
  if (!res || !res.ok || !isJobFresh(res.job)) return;
  state.job = res.job;
  renderPlatformList();
  renderJob(res.job);
}

/* ------------------------------------------------------------------ */
/* 提示                                                                */
/* ------------------------------------------------------------------ */

let toastTimer = null;
function toast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 3200);
}

/* 调试钩子 */
window.__inkstreamPhoto = {
  state,
  buildPayload,
  addFiles,
  renderGrid
};
