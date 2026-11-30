import { buildSegments, previewHtml, rewriteImageRefs, styleFor, applyStyles } from "./pipeline.js";
import { editorHtmlFromMarkdown, markdownFromEditor } from "./richtext.js";
import { searchSlash, rememberSlash } from "./slash.js";
import { docxToDom } from "./docx.js";
import { jobFraction, createFractionTracker } from "../shared/job.js";
import { startPushJob } from "../shared/push-client.js";
import { createPushOptions, buildPushVariants } from "./push-options.js";
import * as pipelineApi from "./pipeline.js";
import { loadDoc, saveDoc, deleteDoc } from "./store.js";
import { wipedSince } from "../shared/wipe.js";
import {
  themeStyles,
  themeOptions,
  themeStoreKey,
  clearThemeCache,
  findTheme,
  getDefaultThemeId
} from "./themes.js";
import { exportArticleZip } from "./export.js";
import { platformIcon } from "../shared/brand-icons.js";
import { renderPushResult } from "./push-result.js";
import { renderSourceBar, normalizeSource } from "./source-bar.js";
import { ENTRY_ICONS, TRASH_ICON } from "./entries.js";

const IMAGE_MODE_KEY = "inkstream:image-ref-mode";

function imageRefMode() {
  return localStorage.getItem(IMAGE_MODE_KEY) === "path" ? "path" : "internal";
}

const PLATFORMS = [
  { id: "wechat", name: "微信公众号", desc: "自动新建图文，填入后保存为草稿" },
  { id: "juejin", name: "稀土掘金", desc: "Markdown 编辑器，自动存草稿" },
  { id: "segmentfault", name: "思否", desc: "Markdown 编辑器，自动存草稿" },
  { id: "csdn", name: "CSDN", desc: "Markdown 编辑器，点一次保存草稿" },
  { id: "cnblogs", name: "博客园", desc: "Markdown 编辑器，点一次保存草稿" },
  { id: "cto51", name: "51CTO", desc: "富文本编辑器，自动存草稿" },
  { id: "zhihu", name: "知乎", desc: "富文本编辑器，自动存草稿" },
  { id: "toutiao", name: "头条号", desc: "富文本编辑器，自动存草稿" },
  { id: "smzdm", name: "什么值得买", desc: "点「发布新文章」入口仅打开编辑器，之后自动存草稿" },
  { id: "xhs_article", name: "小红书写长文", desc: "长文编辑器，填完暂存到草稿箱" }
];

const PLATFORM_TINT = {
  wechat: { bg: "rgba(7, 193, 96, 0.14)", ink: "#0f7a45", text: "微" },
  juejin: { bg: "rgba(30, 128, 255, 0.14)", ink: "#1a5fb4", text: "掘" },
  segmentfault: { bg: "rgba(0, 154, 116, 0.14)", ink: "#0b6b52", text: "思" },
  csdn: { bg: "rgba(226, 74, 58, 0.14)", ink: "#a8331f", text: "CS" },
  cnblogs: { bg: "rgba(76, 110, 245, 0.14)", ink: "#3b4f9e", text: "博" },
  cto51: { bg: "rgba(255, 102, 0, 0.14)", ink: "#a34400", text: "51" },
  zhihu: { bg: "rgba(0, 102, 255, 0.14)", ink: "#0b4fa8", text: "知" },
  toutiao: { bg: "rgba(240, 58, 58, 0.14)", ink: "#a52a2a", text: "头" },
  smzdm: { bg: "rgba(255, 64, 64, 0.14)", ink: "#a52a2a", text: "什" },
  xhs_article: { bg: "rgba(255, 36, 66, 0.12)", ink: "#b3172f", text: "小" }
};

const els = {};
const EDITOR_MODE_KEY = "inkstream:editor-mode";

const state = {
  currentId: null,
  articles: [],
  title: "",
  markdown: "",
  theme: getDefaultThemeId(),
  images: [],
  mode: localStorage.getItem(EDITOR_MODE_KEY) === "source" ? "source" : "rich",
  selection: {},
  running: false,
  job: null,
  jobSeenAt: 0,
  // 文稿上除 title/markdown/theme/updatedAt 以外的字段（source / sample / own …），保存时原样合并回去
  meta: {}
};

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

document.addEventListener("DOMContentLoaded", init);

async function init() {
  [
    "title-input",
    "md-input",
    "wysiwyg",
    "mode-switch",
    "preview-note",
    "preview-title",
    "preview-body",
    "stat-words",
    "stat-images",
    "save-state",
    "btn-upload",
    "upload-menu",
    "btn-download",
    "btn-split-cards",
    "btn-push",
    "theme-switch",
    "theme-trigger",
    "theme-trigger-dot",
    "theme-trigger-name",
    "theme-menu",
    "theme-menu-list",
    "theme-config-link",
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
    "statusbar-note",
    "job-fab",
    "job-fab-text",
    "workspace",
    "sidebar",
    "btn-toggle-sidebar",
    "btn-new-article",
    "article-list",
    "btn-settings",
    "slash-menu",
    "bubble-bar",
    "file-input",
    "folder-input",
    "image-input",
    "toast"
  ].forEach((id) => {
    els[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  });

  els.previewScroll = document.querySelector(".preview-scroll");

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "inkstream:job") {
        if (isJobFresh(msg.job)) {
          state.job = msg.job;
          state.jobSeenAt = Date.now();
          renderJob(msg.job);
        }
      }
    });
  }

  restoreSelection();
  renderThemeSwitch();
  renderPlatformList();
  bindEvents();
  initCrossWindowSync();

  if (localStorage.getItem("inkstream:sidebar") === "0") {
    els.workspace.classList.add("no-sidebar");
  }

  applyMode();
  updateModeSwitch();

  await bootstrapArticles();
  initEditorEnhancements();
  restoreJob();
}

/* ------------------------------------------------------------------ */
/* 编辑模式：所见即所得 / Markdown 源码                                */
/* ------------------------------------------------------------------ */

const BLOCK_TAGS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "BLOCKQUOTE",
  "PRE",
  "TD",
  "TH",
  "DIV",
  "FIGURE"
]);

function isRich() {
  return state.mode === "rich";
}

function applyMode() {
  const rich = isRich();
  els.workspace.classList.toggle("mode-rich", rich);
  els.wysiwyg.classList.toggle("hidden", !rich);
  els.mdInput.classList.toggle("hidden", rich);
  if (els.previewNote) {
    els.previewNote.textContent = rich ? "编辑区已是排版效果" : "";
  }
  placeViewControls();
}

/** 主题 / 编辑模式：编辑模式在工具条里，源码模式挪到右侧预览头 */
function placeViewControls() {
  const box = document.getElementById("toolbar-controls");
  const toolbar = document.querySelector(".toolbar");
  const head = document.querySelector(".preview-head");
  if (!box || !toolbar || !head) return;
  if (isRich()) {
    // 历史按钮已经移到顶栏，这里只要把控件放到标题右边
    if (box.parentElement !== toolbar) toolbar.appendChild(box);
  } else if (box.parentElement !== head) {
    head.appendChild(box);
  }
}

function updateModeSwitch() {
  if (!els.modeSwitch) return;
  els.modeSwitch.querySelectorAll("button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === state.mode);
  });
}

function renderEditorSurface() {
  if (isRich()) renderRich();
  else els.mdInput.value = state.markdown;
}

function renderRich() {
  const raw = editorHtmlFromMarkdown(state.markdown, state.images);
  els.wysiwyg.innerHTML = applyStyles(raw, state.theme) || "<p><br></p>";
  els.wysiwyg.setAttribute("style", themeStyles(state.theme).body);
  if (!els.wysiwyg.firstChild) els.wysiwyg.innerHTML = "<p><br></p>";
  els.wysiwyg.querySelectorAll("a[href]").forEach((a) => {
    if (!a.getAttribute("title")) a.setAttribute("title", "双击编辑链接");
  });
  updateEmptyState();
}

function serializeRich() {
  return markdownFromEditor(els.wysiwyg, state.images, imageRefMode());
}

let syncTimer = null;
function scheduleSyncFromRich() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncFromRich, 80);
}

function syncFromRich() {
  if (!isRich()) return;
  clearTimeout(syncTimer);
  state.markdown = serializeRich();
  scheduleRender();
  autosave();
  scheduleHistoryCommit();
  updateEmptyState();
}

/* 占位提示跟着块走（Notion 的做法）：
 *   空标题 → 「标题 1…4」、空列表项 → 「项目」、空待办 → 「待办事项」、空引用 → 「空白引用」，不管光标在不在都显示；
 *   空的普通段落只在光标所在的那一行显示「按 / 插入区块」，整篇只剩一个空段落时也显示。 */
const PLACEHOLDER_TEXT = "按 / 插入区块";

function placeholderFor(el, focused) {
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) return `标题 ${tag[1]}`;
  if (tag === "LI") return el.hasAttribute("data-checked") ? "待办事项" : "项目";
  if (tag !== "P") return null;
  const parent = el.parentElement;
  if (parent && parent.tagName === "BLOCKQUOTE") return parent.children.length === 1 ? "空白引用" : focused ? PLACEHOLDER_TEXT : null;
  if (parent !== els.wysiwyg) return null;
  return focused ? PLACEHOLDER_TEXT : null;
}

function updateEmptyState() {
  const root = els.wysiwyg;
  if (!root) return;
  const sel = window.getSelection();
  const focused =
    document.activeElement === root && sel && sel.rangeCount && sel.isCollapsed ? blockOf(sel.anchorNode) : null;
  const only = root.children.length === 1 ? root.firstElementChild : null;
  root.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li").forEach((el) => {
    const blank = !el.textContent.replace(/\u200b/g, "") && !el.querySelector("img, hr, table, pre, ul, ol");
    const ph = blank ? placeholderFor(el, el === focused || el === only) : null;
    if (ph) {
      if (el.getAttribute("data-ph") !== ph) el.setAttribute("data-ph", ph);
    } else if (el.hasAttribute("data-ph")) {
      el.removeAttribute("data-ph");
    }
  });
}

function scrollRatioOf(el) {
  if (!el) return 0;
  const max = el.scrollHeight - el.clientHeight;
  return max > 0 ? el.scrollTop / max : 0;
}

function setScrollRatio(el, ratio) {
  if (!el) return;
  const max = el.scrollHeight - el.clientHeight;
  if (max <= 0) return;
  el.scrollTop = Math.round(max * Math.min(1, Math.max(0, ratio)));
}

/** 把光标落到「同一阅读位置」上，切换模式后视野不会跳走 */
function caretToRatio(ratio) {
  if (isRich()) {
    const box = els.wysiwyg;
    const blocks = [...box.children];
    if (!blocks.length) return;
    const max = box.scrollHeight - box.clientHeight;
    const y = max * Math.min(1, Math.max(0, ratio));
    const target = blocks.find((b) => b.offsetTop + b.offsetHeight / 2 >= y) || blocks[blocks.length - 1];
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    box.focus();
    box.scrollTop = Math.round(y);
  } else {
    const ta = els.mdInput;
    const offset = Math.round(ta.value.length * Math.min(1, Math.max(0, ratio)));
    ta.focus();
    ta.setSelectionRange(offset, offset);
    ta.scrollTop = Math.round((ta.scrollHeight - ta.clientHeight) * ratio);
  }
}

function setMode(mode, { focus = true } = {}) {
  if (mode !== "rich" && mode !== "source") return;
  if (mode === state.mode) return;

  if (isRich()) state.markdown = serializeRich();
  else state.markdown = els.mdInput.value;

  const ratio = isRich() ? scrollRatioOf(els.wysiwyg) : scrollRatioOf(els.mdInput);

  state.mode = mode;
  localStorage.setItem(EDITOR_MODE_KEY, mode);
  hideBubble();
  closeSlash();
  closeThemeMenu();
  applyMode();
  updateModeSwitch();
  renderEditorSurface();
  render();
  resetHistory();

  if (focus) caretToRatio(ratio);
  // 源码模式下把预览也带到同一进度
  if (!isRich() && els.previewScroll) {
    requestAnimationFrame(() => setScrollRatio(els.previewScroll, ratio));
  }
}

/* ---------------- 块的定位与光标 ---------------- */

function blockOf(node) {
  let el = node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  while (el && el !== els.wysiwyg) {
    if (el.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return null;
}

function placeCaretStart(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function placeCaretEnd(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function applyTagStyle(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
  const inPre = el.parentElement && el.parentElement.tagName === "PRE";
  const style = styleFor(el.tagName, state.theme, { inPre });
  if (style) el.setAttribute("style", style);
  if (el.tagName === "A" && !el.getAttribute("title")) el.setAttribute("title", "双击编辑链接");
}

/* ------------------------------------------------------------------ */
/* 多篇文稿                                                            */
/* ------------------------------------------------------------------ */

const ARTICLE_PREFIX = "article:";
const IMAGES_PREFIX = "article-images:";
const INDEX_KEY = "article-index";

/* ---------------- 文稿元数据 ---------------- */

// saveDoc 是整条 put：编辑器只管这几个字段，其余字段（source / sample / own …）读稿时存进
// state.meta，保存时原样合并回去，否则第一次自动保存就会把「来自谁」抹掉
const ARTICLE_FIELDS = new Set(["title", "markdown", "theme", "updatedAt", "images"]);

function docMeta(doc) {
  const meta = {};
  if (!doc || typeof doc !== "object") return meta;
  for (const [k, v] of Object.entries(doc)) {
    if (!ARTICLE_FIELDS.has(k) && v !== undefined) meta[k] = v;
  }
  return meta;
}

/** 当前文稿的来源 { platform, url, author }；不是采集来的返回 null（跨组约定，其他模块据此判断「是否他人内容」） */
function currentDocSource() {
  return normalizeSource(state.meta && state.meta.source);
}

function renderDocSource() {
  renderSourceBar(document.getElementById("source-bar"), currentDocSource());
  const btn = els.btnSplitCards;
  if (btn) {
    const blocked = !!currentDocSource();
    btn.disabled = blocked;
    btn.title = blocked
      ? "这篇来自采集，拆卡只用于你自己写的内容"
      : "把这篇长文拆成一组小红书卡片";
  }
}

/* 多窗口：同一个扩展可以在不同窗口各开一份，用 BroadcastChannel 同步文稿 */
const SYNC_CHANNEL = "inkstream:sync";
let syncChannel = null;
try {
  syncChannel = new BroadcastChannel(SYNC_CHANNEL);
} catch (err) {
  syncChannel = null;
}
function syncSend(msg) {
  if (!syncChannel) return;
  try {
    syncChannel.postMessage(msg);
  } catch (err) {
    // 窗口正在关闭时 postMessage 可能抛错，忽略
  }
}

async function readIndex() {
  return (await loadDoc(INDEX_KEY).catch(() => null)) || [];
}

/** 先把库里的最新索引读出来再合并，避免两个窗口互相覆盖列表 */
async function mergeIndexEntry(entry) {
  const list = await readIndex();
  const idx = list.findIndex((a) => a.id === entry.id);
  if (idx >= 0) list[idx] = { ...list[idx], ...entry };
  else list.unshift(entry);
  await saveDoc(list, INDEX_KEY);
  state.articles = list;
  return list;
}

async function removeIndexEntry(id) {
  const list = (await readIndex()).filter((a) => a.id !== id);
  await saveDoc(list, INDEX_KEY);
  state.articles = list;
  return list;
}

function newArticleId() {
  return "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function articleTitle(a) {
  return (a && a.title && a.title.trim()) || "未命名文稿";
}

/** 旧版本只存了 current / current-images，这里迁成第一篇 */
async function migrateLegacy() {
  const legacy = await loadDoc("current").catch(() => null);
  if (!legacy) return;
  if (legacy.markdown || legacy.title || (legacy.images && legacy.images.length)) {
    const id = newArticleId();
    const images = legacy.images || (await loadDoc("current-images").catch(() => null)) || [];
    await saveDoc(
      {
        title: legacy.title || "",
        markdown: legacy.markdown || "",
        theme: legacy.theme || getDefaultThemeId(),
        updatedAt: legacy.updatedAt || Date.now()
      },
      ARTICLE_PREFIX + id
    );
    await saveDoc(images, IMAGES_PREFIX + id);
    await saveDoc([{ id, title: articleTitle(legacy), updatedAt: legacy.updatedAt || Date.now() }], INDEX_KEY);
  }
  await deleteDoc("current").catch(() => {});
  await deleteDoc("current-images").catch(() => {});
}

async function bootstrapArticles() {
  await migrateLegacy();
  state.articles = (await loadDoc(INDEX_KEY).catch(() => null)) || [];
  if (!state.articles.length) {
    await createArticle({}, { silent: true });
    return;
  }
  const last = localStorage.getItem("inkstream:last-article");
  // 从主页的「最近」进来时带 ?doc=<id>，优先打开这一篇
  const wanted = new URLSearchParams(location.search).get("doc");
  const target =
    (wanted && state.articles.find((a) => a.id === wanted)) ||
    state.articles.find((a) => a.id === last) ||
    state.articles[0];

  // 弹窗的「发长文」带 ?new=1：手头这篇已经是空的就直接用，别再堆一篇空白
  if (new URLSearchParams(location.search).get("new") === "1") {
    const doc = await loadDoc(ARTICLE_PREFIX + target.id).catch(() => null);
    const images = (await loadDoc(IMAGES_PREFIX + target.id).catch(() => null)) || [];
    const blank =
      !String((doc && doc.title) || "").trim() &&
      !String((doc && doc.markdown) || "").trim() &&
      !images.length;
    if (!blank) {
      await createArticle({}, { silent: true });
      renderSidebar();
      return;
    }
  }

  await openArticle(target.id, { flush: false });
}

async function openArticle(id, { flush = true } = {}) {
  if (!id || id === state.currentId) return;
  if (flush) await flushSave();
  const doc = await loadDoc(ARTICLE_PREFIX + id).catch(() => null);
  const images = (await loadDoc(IMAGES_PREFIX + id).catch(() => null)) || [];
  // 旧文稿里的本地图片路径，统一迁成 inkstream-img:<id>
  const migrated = rewriteImageRefs(doc ? doc.markdown || "" : "", images, imageRefMode());
  state.currentId = id;
  state.title = doc ? doc.title || "" : "";
  state.markdown = migrated.markdown;
  const wantedTheme = (doc && doc.theme) || getDefaultThemeId();
  // 主题可能已经被删掉，回退到新建文稿的默认主题
  state.theme = findTheme(wantedTheme) ? wantedTheme : getDefaultThemeId();
  state.images = images;
  state.meta = docMeta(doc);
  renderDocSource();
  imagesDirty = false;
  docDirty = false;

  els.titleInput.value = state.title;
  renderEditorSurface();
  renderThemeSwitch();
  render();
  setSaveState(doc ? "已打开文稿" : "新文稿");
  localStorage.setItem("inkstream:last-article", id);
  renderSidebar();
  resetHistory();
  if (migrated.matched > 0) doSave(false);
}

async function createArticle(data = {}, { silent = false } = {}) {
  const id = newArticleId();
  const now = Date.now();
  await saveDoc(
    {
      ...docMeta(data),
      title: data.title || "",
      markdown: data.markdown || "",
      theme: data.theme || getDefaultThemeId(),
      updatedAt: now
    },
    ARTICLE_PREFIX + id
  );
  if (data.images && data.images.length) {
    await saveDoc(data.images, IMAGES_PREFIX + id);
  }
  await mergeIndexEntry({ id, title: articleTitle(data), updatedAt: now });
  syncSend({ type: "created", articles: state.articles });
  await openArticle(id, { flush: false });
  if (!silent) renderSidebar();
  return id;
}

let switching = false;

async function switchArticle(id) {
  if (!id || id === state.currentId || switching) return;
  switching = true;
  try {
    clearTimeout(saveTimer);
    await flushSave();
    await openArticle(id, { flush: false });
  } finally {
    switching = false;
  }
  els.workspace.classList.remove("sidebar-open");
}

async function deleteArticle(id) {
  const item = state.articles.find((a) => a.id === id);
  if (!item) return;
  if (!confirm(`删除《${articleTitle(item)}》？删除后无法恢复。`)) return;
  await deleteDoc(ARTICLE_PREFIX + id).catch(() => {});
  await deleteDoc(IMAGES_PREFIX + id).catch(() => {});
  await removeIndexEntry(id);
  syncSend({ type: "deleted", id, articles: state.articles });
  if (state.currentId === id) {
    const next = state.articles[0];
    state.currentId = null;
    if (next) await openArticle(next.id, { flush: false });
    else await createArticle({}, { silent: true });
  }
  renderSidebar();
  toast("已删除");
}

/* ---------------- 多窗口同步 ---------------- */

async function adoptRemoteDoc(id) {
  if (state.currentId !== id || docDirty || saving || switching) return;
  const doc = await loadDoc(ARTICLE_PREFIX + id).catch(() => null);
  if (!doc || state.currentId !== id || docDirty) return;
  const images = (await loadDoc(IMAGES_PREFIX + id).catch(() => null)) || [];
  if (state.currentId !== id || docDirty) return;

  const migrated = rewriteImageRefs(doc.markdown || "", images, imageRefMode());
  state.title = doc.title || "";
  state.markdown = migrated.markdown;
  const wantedTheme = doc.theme || state.theme;
  state.theme = findTheme(wantedTheme) ? wantedTheme : getDefaultThemeId();
  state.images = images;
  state.meta = docMeta(doc);
  renderDocSource();
  imagesDirty = false;
  docDirty = false;

  els.titleInput.value = state.title;
  renderEditorSurface();
  renderThemeSwitch();
  render();
  resetHistory();
  setSaveState("已同步其他窗口");
}

function initCrossWindowSync() {
  if (!syncChannel) return;
  syncChannel.addEventListener("message", (e) => {
    const msg = e.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "saved") {
      if (Array.isArray(msg.articles)) {
        state.articles = msg.articles;
        renderSidebar();
      }
      if (msg.id !== state.currentId) return;
      if (docDirty || saving || switching) {
        const now = Date.now();
        if (docDirty && now - remoteWarnAt > 8000) {
          remoteWarnAt = now;
          toast("另一个窗口刚保存了这篇文稿，你这边还有未保存的修改");
        }
        return;
      }
      adoptRemoteDoc(msg.id);
      return;
    }

    if (msg.type === "wiped") {
      if (msg.scope === "articles" || msg.scope === "all") resetAfterWipe();
      return;
    }

    if (msg.type === "created") {
      if (Array.isArray(msg.articles)) {
        state.articles = msg.articles;
        renderSidebar();
      }
      return;
    }

    if (msg.type === "deleted") {
      if (Array.isArray(msg.articles)) {
        state.articles = msg.articles;
        renderSidebar();
      }
      if (msg.id !== state.currentId) return;
      clearTimeout(saveTimer);
      state.currentId = null;
      const next = state.articles[0];
      if (next) openArticle(next.id, { flush: false });
      else createArticle({}, { silent: true });
    }
  });
}

function toggleSidebar() {
  if (window.innerWidth <= 1080) {
    els.workspace.classList.toggle("sidebar-open");
    return;
  }
  const hidden = els.workspace.classList.toggle("no-sidebar");
  localStorage.setItem("inkstream:sidebar", hidden ? "0" : "1");
}

async function newArticle() {
  const empty = !state.title.trim() && !state.markdown.trim() && !state.images.length;
  if (empty) {
    els.titleInput.focus();
    return;
  }
  await createArticle({});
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
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function renderSidebar() {
  if (!els.articleList) return;
  els.articleList.innerHTML = "";
  if (!state.articles.length) {
    const li = document.createElement("li");
    li.className = "article-empty";
    li.textContent = "还没有文稿";
    els.articleList.appendChild(li);
    return;
  }
  for (const a of state.articles) {
    const li = document.createElement("li");
    li.className = "article-item" + (a.id === state.currentId ? " active" : "");
    li.title = articleTitle(a);

    // 长文没有封面，头图位放「文稿」图形，和素材库的 46px 方图同一个坑位
    const thumb = document.createElement("span");
    thumb.className = "article-item-thumb";
    thumb.setAttribute("aria-hidden", "true");
    thumb.innerHTML = ENTRY_ICONS.long;

    const box = document.createElement("span");
    box.className = "article-item-text";
    const t = document.createElement("span");
    t.className = "article-item-title";
    t.textContent = articleTitle(a);

    const m = document.createElement("span");
    m.className = "article-item-meta";
    m.textContent = formatTime(a.updatedAt);
    box.append(t, m);

    const del = document.createElement("button");
    del.className = "article-del";
    del.type = "button";
    del.innerHTML = TRASH_ICON;
    del.title = "删除这篇";
    del.setAttribute("aria-label", "删除这篇");
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteArticle(a.id);
    });

    li.append(thumb, box, del);
    li.addEventListener("click", () => switchArticle(a.id));
    els.articleList.appendChild(li);
  }
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

let renderTimer = null;
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 120);
}

function render() {
  const previewRatio = scrollRatioOf(els.previewScroll);
  const built = buildSegments(state.markdown, state.images, state.theme);
  els.previewBody.innerHTML = previewHtml(built.segments, state.theme);

  const title = state.title.trim();
  els.previewTitle.textContent = title;
  els.previewTitle.classList.toggle("show", !!title);

  const chars = state.markdown.replace(/\s/g, "").length;
  els.statWords.textContent = `${chars.toLocaleString()} 字`;
  const used = built.usedImages.length;
  els.statImages.textContent = `${used} 张图`;
  if (used < state.images.length) {
    els.statImages.textContent = `${used} / ${state.images.length} 张图`;
  }
  if (!isRich()) setScrollRatio(els.previewScroll, previewRatio);
}

function renderThemeSwitch() {
  const active = themeStyles(state.theme);
  els.themeTriggerName.textContent = active.name || "主题";
  els.themeTriggerDot.style.background = active.accent || "#37352f";
  els.themeTrigger.title = active.note ? `排版主题 · ${active.name}｜${active.note}` : `排版主题 · ${active.name}`;
  if (!els.themeMenu.classList.contains("hidden")) renderThemeMenu();
}

function renderThemeMenu() {
  els.themeMenuList.innerHTML = "";
  themeOptions().forEach((t) => {
    const item = document.createElement("button");
    item.className = "theme-option" + (t.id === state.theme ? " active" : "");
    item.dataset.id = t.id;
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", t.id === state.theme ? "true" : "false");

    const dot = document.createElement("span");
    dot.className = "theme-option-dot";
    dot.style.background = t.accent || "#37352f";

    const text = document.createElement("span");
    text.className = "theme-option-text";
    const name = document.createElement("span");
    name.className = "theme-option-name";
    name.textContent = t.name;
    if (t.custom) {
      const badge = document.createElement("span");
      badge.className = "theme-option-badge";
      badge.textContent = "自定义";
      name.appendChild(badge);
    }
    const note = document.createElement("span");
    note.className = "theme-option-note";
    note.textContent = t.note || "—";
    text.append(name, note);

    const check = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    check.setAttribute("class", "theme-option-check");
    check.setAttribute("viewBox", "0 0 24 24");
    check.setAttribute("fill", "none");
    check.setAttribute("stroke", "currentColor");
    check.setAttribute("stroke-width", "2.2");
    check.setAttribute("stroke-linecap", "round");
    check.setAttribute("stroke-linejoin", "round");
    const checkPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    checkPath.setAttribute("d", "m5 12.5 4.5 4.5L19 7");
    check.appendChild(checkPath);

    item.append(dot, text, check);
    item.addEventListener("click", () => {
      closeThemeMenu();
      if (state.theme === t.id) return;
      state.theme = t.id;
      renderThemeSwitch();
      if (isRich()) renderRich();
      render();
      autosave(true);
    });
    els.themeMenuList.appendChild(item);
  });
}

function toggleThemeMenu() {
  if (els.themeMenu.classList.contains("hidden")) openThemeMenu();
  else closeThemeMenu();
}

function openThemeMenu() {
  const width = 262;
  closeUploadMenu();
  renderThemeMenu();
  els.themeMenu.classList.remove("hidden");
  const rect = els.themeTrigger.getBoundingClientRect();
  const left = Math.min(Math.max(10, rect.right - width), window.innerWidth - width - 10);
  const top = Math.min(rect.bottom + 6, window.innerHeight - 16 - els.themeMenu.offsetHeight);
  els.themeMenu.style.left = `${left}px`;
  els.themeMenu.style.top = `${Math.max(10, top)}px`;
  els.themeTrigger.classList.add("menu-open");
  els.themeTrigger.setAttribute("aria-expanded", "true");
}

function closeThemeMenu() {
  els.themeMenu.classList.add("hidden");
  els.themeTrigger.classList.remove("menu-open");
  els.themeTrigger.setAttribute("aria-expanded", "false");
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
    // 平台用官方图标，不再用「微 / 掘 / 知」这种首字方块；
    // 只有真找不到图形时才退回首字，别整块空着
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
      if ((tint.text || "").length > 1) avatar.style.fontSize = "10.5px";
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

/* ------------------------------------------------------------------ */
/* 事件                                                                */
/* ------------------------------------------------------------------ */

function bindEvents() {
  els.titleInput.addEventListener("input", () => {
    state.title = els.titleInput.value;
    els.previewTitle.textContent = state.title;
    els.previewTitle.classList.toggle("show", !!state.title.trim());
    autosave();
  });

  els.mdInput.addEventListener("input", () => {
    state.markdown = els.mdInput.value;
    scheduleRender();
    autosave();
    scheduleHistoryCommit();
  });

  document.querySelectorAll(".tool").forEach((btn) => {
    // 按下时别把编辑区的选区抢走，否则加粗/斜体会作用到错误的位置
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", () => applyTool(btn.dataset.action));
  });

  if (els.modeSwitch) {
    els.modeSwitch.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => setMode(btn.dataset.mode));
    });
  }

  els.btnSettings.addEventListener("click", () => {
    window.open(chrome.runtime.getURL("app/settings.html"), "_blank");
  });

  els.themeTrigger.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleThemeMenu();
  });
  els.themeConfigLink.addEventListener("click", () => {
    closeThemeMenu();
    window.open(chrome.runtime.getURL("app/settings.html#themes"), "_blank");
  });
  document.addEventListener("click", (e) => {
    if (els.themeMenu.classList.contains("hidden")) return;
    if (e.target.closest("#theme-menu") || e.target.closest("#theme-switch")) return;
    closeThemeMenu();
  });
  window.addEventListener("resize", closeThemeMenu);

  window.addEventListener("storage", (e) => {
    if (e.key === themeStoreKey()) {
      clearThemeCache();
      let themeChanged = false;
      if (!findTheme(state.theme)) {
        state.theme = getDefaultThemeId();
        themeChanged = true;
      }
      renderThemeSwitch();
      if (isRich()) renderRich();
      render();
      if (!els.themeMenu.classList.contains("hidden")) renderThemeMenu();
      if (themeChanged) autosave(true);
      return;
    }
    if (e.key !== IMAGE_MODE_KEY) return;
    const mode = e.newValue === "path" ? "path" : "internal";
    const res = rewriteImageRefs(state.markdown, state.images, mode);
    if (res.changed > 0) {
      state.markdown = res.markdown;
      renderEditorSurface();
      render();
      resetHistory();
      doSave(false);
      toast(`图片引用已改为${mode === "path" ? "相对路径" : "inkstream-img"}格式`);
    }
  });

  els.btnToggleSidebar.addEventListener("click", toggleSidebar);
  els.btnNewArticle.addEventListener("click", newArticle);

  els.btnUpload.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleUploadMenu();
  });
  els.uploadMenu.querySelectorAll("[data-upload]").forEach((item) => {
    item.addEventListener("click", () => {
      const kind = item.dataset.upload;
      closeUploadMenu();
      (kind === "folder" ? els.folderInput : els.fileInput).click();
    });
  });
  document.addEventListener("click", (e) => {
    if (els.uploadMenu.classList.contains("hidden")) return;
    if (e.target.closest(".upload-wrap")) return;
    closeUploadMenu();
  });

  els.folderInput.addEventListener("change", (e) => {
    handleFiles(e.target.files);
    e.target.value = "";
  });
  els.fileInput.addEventListener("change", (e) => {
    handleFiles(e.target.files);
    e.target.value = "";
  });
  els.imageInput.addEventListener("change", (e) => {
    insertImages(e.target.files);
    e.target.value = "";
  });

  els.btnDownload.addEventListener("click", downloadArticle);
  els.btnSplitCards.addEventListener("click", openSplitCards);
  els.btnPush.addEventListener("click", openPushModal);
  els.jobFab.addEventListener("click", () => {
    els.pushModal.classList.remove("hidden");
    if (state.job) {
      renderPlatformList();
      renderJob(state.job);
    }
    updateFab(state.job);
  });
  els.btnCloseModal.addEventListener("click", closePushModal);
  els.btnCancelPush.addEventListener("click", closePushModal);
  els.btnStartPush.addEventListener("click", runPush);
  els.btnToggleAll.addEventListener("click", toggleAll);
  els.pushModal.addEventListener("click", (e) => {
    // 刚打开的那一下点击（双击的第二次、⌘Enter 带出来的）不算「点遮罩关闭」
    if (e.target !== els.pushModal) return;
    if (Date.now() - (pushModalOpenedAt || 0) < 300) return;
    closePushModal();
  });

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      doSave(true);
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "/") {
      e.preventDefault();
      setMode(isRich() ? "source" : "rich");
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      if (!els.pushModal.classList.contains("hidden")) runPush();
      else openPushModal();
    }
    if (e.key === "Escape" && !els.pushModal.classList.contains("hidden")) closePushModal();
    if (e.key === "Escape" && !els.uploadMenu.classList.contains("hidden")) closeUploadMenu();
    if (e.key === "Escape" && !els.themeMenu.classList.contains("hidden")) closeThemeMenu();
  });

  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", onDrop);
  window.addEventListener("paste", onPaste);
}

/* ------------------------------------------------------------------ */
/* 上传本地文章：文章 / 文件夹 二选一                                   */
/* ------------------------------------------------------------------ */

function toggleUploadMenu() {
  if (els.uploadMenu.classList.contains("hidden")) openUploadMenu();
  else closeUploadMenu();
}

function openUploadMenu() {
  closeThemeMenu();
  els.uploadMenu.classList.remove("hidden");
  els.btnUpload.classList.add("menu-open");
  els.btnUpload.setAttribute("aria-expanded", "true");
}

function closeUploadMenu() {
  els.uploadMenu.classList.add("hidden");
  els.btnUpload.classList.remove("menu-open");
  els.btnUpload.setAttribute("aria-expanded", "false");
}

function applyTool(action) {
  if (action === "undo") return undoEdit();
  if (action === "redo") return redoEdit();
  if (isRich()) return applyToolRich(action);

  const ta = els.mdInput;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const picked = ta.value.slice(start, end);
  commitHistory();
  const wrap = (left, right, placeholder) => {
    const body = picked || placeholder;
    const text = left + body + right;
    ta.setRangeText(text, start, end, "end");
    if (!picked) {
      ta.selectionStart = start + left.length;
      ta.selectionEnd = start + left.length + body.length;
    }
    ta.focus();
    onMdChanged();
    commitHistory();
  };
  switch (action) {
    case "h2":
      wrap("\n## ", "\n", "小标题");
      break;
    case "bold":
      wrap("**", "**", "加粗文字");
      break;
    case "italic":
      wrap("*", "*", "斜体文字");
      break;
    case "underline":
      wrap("++", "++", "下划线文字");
      break;
    case "quote":
      wrap("\n> ", "\n", "引用内容");
      break;
    case "code":
      wrap("`", "`", "code");
      break;
    case "codeblock":
      wrap("\n```\n", "\n```\n", "代码");
      break;
    case "link":
      wrap("[", "](https://)", "链接文字");
      break;
    case "hr":
      wrap("\n\n---\n\n", "", "");
      break;
    default:
      break;
  }
}

function onMdChanged() {
  state.markdown = els.mdInput.value;
  scheduleRender();
  autosave();
  scheduleHistoryCommit();
}

/* 调试钩子：方便在控制台里检查解析结果和推送载荷 */
window.__inkstream = {
  state,
  buildPayload,
  render,
  importFiles: handleFiles,
  setMode,
  serialize: () => markdownFromEditor(els.wysiwyg, state.images, imageRefMode()),
  insertMarkdown: (text) => insertMarkdownBlocks(text),
  history: () => ({ index: historyIndex, states: historyStates.map((s) => s.value) })
};

/* ------------------------------------------------------------------ */
/* 导入                                                                */
/* ------------------------------------------------------------------ */

async function handleFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  const images = files.filter((f) => (f.type || "").startsWith("image/"));
  const mds = files.filter((f) => /\.(md|markdown|txt)$/i.test(f.name));
  const docs = files.filter((f) => /\.docx$/i.test(f.name));

  if (!mds.length && docs.length) {
    await importDocx(docs[0], docs.length);
    return;
  }

  if (!mds.length) {
    if (files.some((f) => /\.(doc|wps)$/i.test(f.name))) {
      toast("暂不支持老版 Word（.doc / .wps），请在 Word 或 WPS 里「另存为」.docx 后再导入");
    } else if (images.length) {
      await insertImages(images);
      toast(`已加入 ${images.length} 张图片`);
    } else {
      toast("没有找到可导入的文章（支持 .md / .txt / .docx）");
    }
    return;
  }

  const mdFile = mds[0];
  const rawText = await mdFile.text().then((t) => t.replace(/^\uFEFF/, ""));
  const added = await collectImages(images);
  const { markdown: text, matched } = rewriteImageRefs(rawText, added, imageRefMode());
  const title = guessTitle(mdFile.name, text);

  await openImported({ title, markdown: text, images: added });

  const missing = missingImages(state.markdown, state.images);
  if (added.length) {
    toast(`已导入《${state.title}》，匹配到 ${added.length} 张图片${missing.length ? `，${missing.length} 张没找到` : ""}`);
  } else {
    toast(`已导入《${state.title}》${mds.length > 1 ? "（只取了第一个 md）" : ""}`);
  }
}

/** 导入的文章：当前文稿是空的就直接填进来，否则新开一篇 */
async function openImported({ title, markdown, images }) {
  const currentEmpty = !state.title.trim() && !state.markdown.trim() && !state.images.length;
  if (currentEmpty) {
    state.title = title;
    state.markdown = markdown;
    state.images = images;
    imagesDirty = true;
    els.titleInput.value = title;
    renderEditorSurface();
    render();
    resetHistory();
    await doSave(true);
  } else {
    await createArticle({ title, markdown, images, theme: getDefaultThemeId() });
    imagesDirty = false;
  }
}

/**
 * Word 导入：docx.js 把文档读成编辑区同构的 DOM，这里把里面的图片登记成编辑器图片，
 * 再用和编辑区同一个序列化器转成 Markdown——编辑器语法是唯一标准，Word 的排版不带进来。
 */
async function importDocx(file, count = 1) {
  toast(`正在转换《${file.name.replace(/\.docx$/i, "")}》…`);
  let parsed;
  try {
    parsed = await docxToDom(await file.arrayBuffer());
  } catch (err) {
    console.error("[inkstream] docx 导入失败", err);
    toast(`没能读取《${file.name}》：${(err && err.message) || "文件可能已损坏"}`);
    return;
  }
  const { root, media, stats } = parsed;

  const added = await collectImages(media.map((m) => new File([m.blob], m.name, { type: m.mime })));
  const byPath = new Map(media.map((m, i) => [m.path, added[i]]));
  root.querySelectorAll("img[data-media]").forEach((img) => {
    const hit = byPath.get(img.getAttribute("data-media"));
    img.removeAttribute("data-media");
    if (!hit) {
      img.remove();
      return;
    }
    img.setAttribute("data-img-id", hit.id);
    img.setAttribute("src", hit.dataUrl);
    if (!img.getAttribute("alt")) img.setAttribute("alt", hit.filename.replace(/\.[a-z0-9]+$/i, ""));
  });

  const markdown = markdownFromEditor(root, added, imageRefMode());
  const title = parsed.title || file.name.replace(/\.docx$/i, "").trim() || "未命名文稿";
  if (!markdown.trim() && !added.length) {
    toast(`《${title}》里没有读到正文`);
    return;
  }
  await openImported({ title, markdown, images: added });

  const notes = [];
  if (added.length) notes.push(`${added.length} 张图片`);
  if (stats.skippedImages) notes.push(`${stats.skippedImages} 张 EMF/WMF 等格式的图浏览器显示不了，已跳过`);
  if (stats.skippedCharts) notes.push(`${stats.skippedCharts} 个图表 / SmartArt 没法转换，已跳过`);
  if (count > 1) notes.push("一次只导入第一个 Word 文件");
  toast(`已导入《${title}》${notes.length ? `：${notes.join("；")}` : ""}`);
}

function guessTitle(filename, markdown) {
  const h1 = (markdown.match(/^#\s+(.+)$/m) || [])[1];
  if (h1) return h1.trim();
  return filename.replace(/\.(md|markdown|txt)$/i, "");
}

function missingImages(markdown, images) {
  const refs = [...markdown.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)/g)].map((m) => m[1]);
  const names = new Set(images.map((i) => (i.path || i.filename).toLowerCase().split("/").pop()));
  return refs.filter((r) => {
    if (/^(https?:|data:|blob:)/i.test(r)) return false;
    if (r.startsWith("inkstream-img:")) return false;
    return !names.has(decodeURIComponent(r).toLowerCase().split("/").pop());
  });
}

function collectImages(files) {
  return Promise.all(
    files.map(async (file, idx) => {
      const dataUrl = await readAsDataURL(file);
      const path = file.__relPath || file.webkitRelativePath || file.name;
      return {
        id: `img_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        filename: file.name,
        path,
        dataUrl
      };
    })
  );
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function insertImages(fileList) {
  const files = [...(fileList || [])].filter((f) => (f.type || "").startsWith("image/"));
  if (!files.length) return;
  // 斜杠菜单选图时留下的空块：图片插在它前面，光标留在块里接着写
  const pending = pendingImageBlock && pendingImageBlock.isConnected ? pendingImageBlock : null;
  pendingImageBlock = null;
  const added = await collectImages(files);
  state.images.push(...added);
  imagesDirty = true;

  if (isRich()) {
    const sel = window.getSelection();
    const anchor = sel && sel.rangeCount ? blockOf(sel.anchorNode) : null;
    const host = pending || (anchor && anchor.isConnected && !anchor.closest("table") ? anchor : null);
    const frag = document.createDocumentFragment();
    added.forEach((img) => {
      const para = document.createElement("p");
      const el = document.createElement("img");
      el.setAttribute("src", img.dataUrl);
      el.setAttribute("data-img-id", img.id);
      el.setAttribute("alt", img.filename.replace(/\.[a-z0-9]+$/i, ""));
      el.setAttribute("style", themeStyles(state.theme).img);
      para.appendChild(el);
      applyTagStyle(para);
      frag.appendChild(para);
    });
    if (pending) {
      pending.before(frag);
      // 光标落在 <br> 前面，接着打字就在图片下面这一行，不会多出一个空行
      placeCaretStart(pending);
    } else if (host) {
      host.after(frag);
    } else {
      els.wysiwyg.appendChild(frag);
    }
    syncFromRich();
    render();
    return;
  }

  const mode = imageRefMode();
  const snippet = added
    .map((img) => {
      const alt = img.filename.replace(/\.[a-z0-9]+$/i, "");
      const src =
        mode === "path"
          ? String(img.path || img.filename).replace(/ /g, "%20")
          : `inkstream-img:${img.id}`;
      return `![${alt}](${src})\n`;
    })
    .join("");
  insertAtCursor(snippet);
  render();
  autosave();
}

function insertAtCursor(text) {
  const ta = els.mdInput;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  commitHistory();
  ta.setRangeText(text, start, end, "end");
  ta.focus();
  onMdChanged();
  commitHistory();
}

/* 拖拽：支持文件夹 */
async function onDrop(e) {
  e.preventDefault();
  pendingImageBlock = null;
  const items = [...(e.dataTransfer.items || [])];
  const entries = items.map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) {
    handleFiles(e.dataTransfer.files);
    return;
  }
  const files = [];
  for (const entry of entries) {
    await walkEntry(entry, "", files);
  }
  handleFiles(files);
}

function walkEntry(entry, prefix, out) {
  return new Promise((resolve) => {
    if (entry.isFile) {
      entry.file((file) => {
        file.__relPath = prefix + file.name;
        out.push(file);
        resolve();
      }, resolve);
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const all = [];
      const read = () => {
        reader.readEntries(async (batch) => {
          if (!batch.length) {
            for (const child of all) await walkEntry(child, prefix + entry.name + "/", out);
            resolve();
            return;
          }
          all.push(...batch);
          read();
        }, resolve);
      };
      read();
      return;
    }
    resolve();
  });
}

/* 粘贴图片 */
async function onPaste(e) {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  pendingImageBlock = null;
  await insertImages(files);
}

/* ------------------------------------------------------------------ */
/* 保存                                                                */
/* ------------------------------------------------------------------ */

let saveTimer = null;
let saving = false;
let saveQueued = false;
let imagesDirty = false;
let pendingImageBlock = null;
let docDirty = false;
let editStamp = 0;
let remoteWarnAt = 0;

/* ---------------- 清理后的空白状态 ---------------- */

function hasDraft() {
  return !!(state.title.trim() || state.markdown.trim() || state.images.length);
}

/** 清空后第一次输入才建文稿，避免清理完又立刻冒出一篇空白稿 */
async function ensureCurrentArticle(startedAt) {
  if (state.currentId) return state.currentId;
  if (wipedSince(startedAt, "articles")) return null;

  const id = newArticleId();
  const now = Date.now();
  await saveDoc(
    {
      ...state.meta,
      title: state.title,
      markdown: state.markdown,
      theme: state.theme,
      updatedAt: now
    },
    ARTICLE_PREFIX + id
  );
  if (state.images.length) await saveDoc(state.images, IMAGES_PREFIX + id);
  if (wipedSince(startedAt, "articles")) {
    await deleteDoc(ARTICLE_PREFIX + id).catch(() => {});
    await deleteDoc(IMAGES_PREFIX + id).catch(() => {});
    return null;
  }

  state.currentId = id;
  imagesDirty = false;
  localStorage.setItem("inkstream:last-article", id);
  await mergeIndexEntry({ id, title: articleTitle({ title: state.title }), updatedAt: now });
  syncSend({ type: "created", articles: state.articles });
  return id;
}

function resetAfterWipe() {
  clearTimeout(saveTimer);
  clearTimeout(syncTimer);
  state.currentId = null;
  state.title = "";
  state.markdown = "";
  state.images = [];
  state.articles = [];
  state.meta = {};
  renderDocSource();
  imagesDirty = false;
  docDirty = false;
  els.titleInput.value = "";
  renderEditorSurface();
  render();
  renderSidebar();
  resetHistory();
  setSaveState("已清空");
  localStorage.removeItem("inkstream:last-article");
}

function autosave(now = false) {
  docDirty = true;
  editStamp += 1;
  setSaveState("未保存");
  clearTimeout(saveTimer);
  if (now) doSave(false);
  else saveTimer = setTimeout(() => doSave(false), 1400);
}

async function doSave(manual) {
  // 富文本模式下 state.markdown 是防抖同步的，保存前先落一次，避免丢最后几个字
  if (isRich()) {
    clearTimeout(syncTimer);
    state.markdown = serializeRich();
  }
  if (saving) {
    saveQueued = true;
    return;
  }
  // 清理后还没有文稿：等真有内容再建，不然会立刻长出一篇空稿
  if (!state.currentId && !hasDraft()) return;

  saving = true;
  const startedAt = Date.now();
  const stamp = editStamp;
  setSaveState("保存中…");
  try {
    if (!state.currentId) await ensureCurrentArticle(startedAt);
    if (!state.currentId) return;
    if (wipedSince(startedAt, "articles")) return;

    const id = state.currentId;
    const now = Date.now();
    // 先铺 state.meta：source / sample / own 等编辑器不认识的字段原样保留
    await saveDoc(
      {
        ...state.meta,
        title: state.title,
        markdown: state.markdown,
        theme: state.theme,
        updatedAt: now
      },
      ARTICLE_PREFIX + id
    );
    if (imagesDirty) {
      await saveDoc(state.images, IMAGES_PREFIX + id);
      imagesDirty = false;
    }
    await mergeIndexEntry({
      id,
      title: articleTitle({ title: state.title }),
      updatedAt: now
    });
    syncSend({ type: "saved", id, articles: state.articles, updatedAt: now });
    if (editStamp === stamp) docDirty = false;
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

/** 等所有待写入的保存落盘（切换文稿、删除前用） */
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
/* 下载：文章名.zip（文章名/文章名.md + 01、02… 图片）                  */
/* ------------------------------------------------------------------ */

/** 长文拆卡：把当前长文交给 card-split.js，采集来的稿子直接拦下 */
function openSplitCards() {
  if (isRich()) {
    clearTimeout(syncTimer);
    state.markdown = serializeRich();
  }
  if (!state.markdown.trim()) {
    toast("先写点内容再拆卡");
    return;
  }
  const source = currentDocSource();
  if (source) {
    toast("这篇来自采集，拆卡只用于你自己写的内容");
    return;
  }
  import("./card-split.js")
    .then((mod) =>
      mod.openCardSplit({
        title: state.title.trim() || "未命名文章",
        markdown: state.markdown,
        images: state.images,
        themeId: state.theme,
        source,
        toast
      })
    )
    .catch((err) => toast("拆卡面板没能打开：" + (err && err.message ? err.message : String(err))));
}

async function downloadArticle() {
  if (isRich()) {
    clearTimeout(syncTimer);
    state.markdown = serializeRich();
  }
  if (!state.title.trim() && !state.markdown.trim() && !state.images.length) {
    toast("还没有内容可以下载");
    return;
  }
  if (els.btnDownload.disabled) return;
  els.btnDownload.disabled = true;
  toast("正在打包…");
  try {
    const res = await exportArticleZip({
      title: state.title,
      markdown: state.markdown,
      images: state.images,
      theme: state.theme
    });
    toast(`已下载 ${res.folder}.zip · 文章 + ${res.images} 张图`);
  } catch (e) {
    toast("打包失败：" + (e && e.message ? e.message : e));
  } finally {
    els.btnDownload.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 推送                                                                */
/* ------------------------------------------------------------------ */

let pushModalOpenedAt = 0;

function openPushModal() {
  if (!state.markdown.trim()) {
    toast("先写点内容，或者导入一篇 Markdown");
    return;
  }
  if (!state.title.trim()) {
    state.title = guessTitle("未命名文章", state.markdown);
    els.titleInput.value = state.title;
  }
  render();
  renderPlatformList();
  pushModalOpenedAt = Date.now();
  els.pushModal.classList.remove("hidden");
  if (state.job && isJobFresh(state.job)) {
    els.pushProgress.classList.remove("hidden");
    renderJob(state.job);
  }
  updateFab(state.job);
  // 跟后台对一次账：上一次任务要是早就断了，界面别一直锁着「推送中」
  restoreJob().catch(() => {});
}

function closePushModal() {
  els.pushModal.classList.add("hidden");
  if (state.job && isJobFresh(state.job)) updateFab(state.job);
}

function toggleAll() {
  const allOn = PLATFORMS.every((p) => state.selection[p.id]);
  PLATFORMS.forEach((p) => (state.selection[p.id] = !allOn));
  persistSelection();
  renderPlatformList();
}

function updateSummary() {
  const count = PLATFORMS.filter((p) => state.selection[p.id]).length;
  els.pushSummary.textContent = count ? `已选 ${count} 个平台` : "至少选一个平台";
  els.btnStartPush.disabled = count === 0 || state.running;
  pushOptionsUi().sync();
}

/* 推送面板里的分平台选项：标题上限/短标题、公众号外链模式与导流自查（app/push-options.js） */
let pushOptions = null;
function pushOptionsUi() {
  if (!pushOptions) {
    pushOptions = createPushOptions({
      listEl: els.platformList,
      isSelected: (id) => !!state.selection[id],
      getTitle: () => state.title.trim() || "未命名文章",
      getDocId: () => state.currentId,
      names: Object.fromEntries(PLATFORMS.map((p) => [p.id, p.name])),
      pipeline: pipelineApi,
      getArticle: () => ({
        markdown: isRich() ? serializeRich() : state.markdown,
        images: state.images,
        theme: state.theme
      })
    });
  }
  return pushOptions;
}

function restoreSelection() {
  try {
    const saved = JSON.parse(localStorage.getItem("inkstream:selection") || "null");
    if (saved && typeof saved === "object") {
      state.selection = saved;
      return;
    }
  } catch (e) {
    /* ignore */
  }
  state.selection = { wechat: true, juejin: true };
}

function persistSelection() {
  localStorage.setItem("inkstream:selection", JSON.stringify(state.selection));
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

function buildPayload() {
  if (isRich()) state.markdown = serializeRich();
  const built = buildSegments(state.markdown, state.images, state.theme);
  const images = built.usedImages.map((img) => ({
    id: img.id,
    filename: img.filename,
    dataUrl: img.dataUrl
  }));
  const payload = {
    title: state.title.trim() || "未命名文章",
    theme: state.theme,
    // 图片只带 id 和文件名，二进制统一放在 images 里，避免消息体翻倍
    segments: built.segments.map((seg) =>
      seg.type === "image"
        ? { type: "image", image: { id: seg.image.id, filename: seg.image.filename }, alt: seg.alt }
        : seg
    ),
    images,
    markdown: built.resolvedMarkdown
  };
  // 分平台变体：公众号外链改写（转文末引用/只留文字）、超长平台的短标题；后台推每个平台前合并
  const variants = buildPushVariants({
    selected: PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id),
    title: payload.title,
    docId: state.currentId,
    article: { markdown: state.markdown, images: state.images, theme: state.theme, buildSegments }
  });
  if (variants) payload.variants = variants;
  return payload;
}

/* ---------------- 推送任务（后台执行） ---------------- */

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

function renderJob(job) {
  if (!job) return;
  state.job = job;
  state.running = job.status === "running";
  const total = job.platforms.length || 1;
  const done = jobDoneCount(job);
  const runningP = job.platforms.find((p) => p.status === "running");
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
    page: "editor"
  });

  if (els.statusbarNote) {
    els.statusbarNote.textContent =
      job.status === "running"
        ? `推送中 ${done}/${total} · ${Math.round(frac * 100)}%`
        : `推送结束：完成 ${job.platforms.filter((p) => p.status === "done").length}，失败 ${job.platforms.filter((p) => p.status === "error").length}`;
  }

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
        : `完成 ${okCount} 个${failCount ? `，失败 ${failCount} 个` : ""}；页面已留在草稿状态`;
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
  const alive = res && res.ok && isJobFresh(res.job) && res.job.status === "running";
  if (!alive && state.running) {
    // 后台已经没有在跑的任务了，界面别锁在「推送中」
    state.running = false;
    els.btnStartPush.disabled = false;
    els.btnStartPush.textContent = "开始推送";
  }
  if (!res || !res.ok || !isJobFresh(res.job)) return;
  state.job = res.job;
  state.jobSeenAt = Date.now();
  renderPlatformList();
  renderJob(res.job);
}

async function runPush() {
  if (state.running) {
    // 上一次的状态早就不再更新了（worker 挂了）：按失效处理，别把按钮锁死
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
  const unresolved = missingImages(state.markdown, state.images);
  if (unresolved.length) {
    toast(`有 ${unresolved.length} 张图片没匹配到本地文件，会保留原路径`);
  }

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

function startJobView(job) {
  job.platforms.forEach((p) => setStatus(p.id, "idle", "排队中"));
  els.pushProgress.classList.remove("hidden");
  setBarWidth(0);
  renderJob(job);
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

/* ------------------------------------------------------------------ */
/* 编辑器增强：撤销历史 / 斜杠菜单 / 选区工具条 / 列表续行              */
/* ------------------------------------------------------------------ */

const HISTORY_LIMIT = 200;
let historyStates = [];
let historyIndex = -1;
let historyTimer = null;

function currentDocMarkdown() {
  if (isRich()) return serializeRich();
  return els.mdInput.value;
}

function canonMarkdown(value) {
  // 重渲染会规整空行，比较时先抹平，否则撤销后会被当成“又改了一次”
  return String(value || "").replace(/\n{3,}/g, "\n\n").trim();
}

function commitHistory() {
  if (!els.mdInput) return;
  const value = currentDocMarkdown();
  const cur = historyStates[historyIndex];
  if (cur && canonMarkdown(cur.value) === canonMarkdown(value)) return;
  historyStates = historyStates.slice(0, historyIndex + 1);
  historyStates.push({ value, mode: state.mode });
  if (historyStates.length > HISTORY_LIMIT) historyStates.shift();
  historyIndex = historyStates.length - 1;
  updateHistoryButtons();
}

function scheduleHistoryCommit() {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(commitHistory, 500);
}

function resetHistory() {
  clearTimeout(historyTimer);
  historyStates = [{ value: state.markdown, mode: state.mode }];
  historyIndex = 0;
  updateHistoryButtons();
}

function applyHistory(snap) {
  clearTimeout(historyTimer);
  state.markdown = snap.value;
  if (isRich()) {
    renderRich();
    els.wysiwyg.focus();
    placeCaretEnd(els.wysiwyg.lastElementChild || els.wysiwyg);
  } else {
    els.mdInput.value = snap.value;
    els.mdInput.focus();
    els.mdInput.setSelectionRange(snap.value.length, snap.value.length);
  }
  scheduleRender();
  autosave();
  updateHistoryButtons();
  hideBubble();
  closeSlash();
}

function undoEdit() {
  commitHistory();
  if (historyIndex > 0) {
    historyIndex -= 1;
    applyHistory(historyStates[historyIndex]);
  }
}

function redoEdit() {
  if (historyIndex < historyStates.length - 1) {
    historyIndex += 1;
    applyHistory(historyStates[historyIndex]);
  }
}

function updateHistoryButtons() {
  const u = document.querySelector('.tool[data-action="undo"]');
  const r = document.querySelector('.tool[data-action="redo"]');
  if (u) u.disabled = historyIndex <= 0;
  if (r) r.disabled = historyIndex >= historyStates.length - 1;
}

/* ---------------- 光标坐标（用于浮层定位） ---------------- */

function caretCoords(pos) {
  const ta = els.mdInput;
  const cs = getComputedStyle(ta);
  const div = document.createElement("div");
  [
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "boxSizing"
  ].forEach((prop) => {
    div.style[prop] = cs[prop];
  });
  div.style.position = "absolute";
  div.style.visibility = "hidden";
  div.style.whiteSpace = "pre-wrap";
  div.style.wordWrap = "break-word";
  div.style.top = "0";
  div.style.left = "-9999px";
  div.style.width = `${ta.clientWidth}px`;
  div.textContent = ta.value.slice(0, pos);
  const marker = document.createElement("span");
  marker.textContent = ta.value.slice(pos) || ".";
  div.appendChild(marker);
  document.body.appendChild(div);
  const rect = ta.getBoundingClientRect();
  const x = rect.left + marker.offsetLeft - ta.scrollLeft;
  const y = rect.top + marker.offsetTop - ta.scrollTop;
  const lh = parseFloat(cs.lineHeight) || 20;
  div.remove();
  return { x, y, lh };
}

/* ---------------- 斜杠菜单（对照 Notion 的 / 菜单） ---------------- */

const slash = {
  open: false,
  rich: false,
  block: null, // 富文本：斜杠所在的块
  offset: 0, // 富文本：斜杠在块文字里的位置
  start: 0, // 源码：斜杠在 textarea 里的位置
  query: "",
  items: [],
  active: 0, // 键盘选中项；等于 items.length 时是底部的「关闭菜单」
  below: true,
  missFrom: -1, // 从第几个字起就没有结果了：再多打几个字还是没有，就收起菜单
  composing: false
};

const SLASH_MISS_LIMIT = 3;
const SLASH_GAP = 12; // 菜单和斜杠那一行之间的距离（Notion 实测）

let slashToken = null; // 正文里 "/xxx" 底下那块浅色底 +「输入以搜索」

function openSlash(opts) {
  Object.assign(slash, { open: true, query: "", active: 0, missFrom: -1, composing: false }, opts);
  renderSlashMenu();
  els.slashMenu.classList.remove("hidden");
  positionSlash();
}

function renderSlashMenu() {
  const menu = els.slashMenu;
  const groups = searchSlash(slash.query, { turnInto: slash.rich });
  slash.items = groups.flatMap((g) => g.items);
  slash.active = Math.min(slash.active, slash.items.length);
  menu.innerHTML = "";

  const list = document.createElement("div");
  list.className = "slash-list";
  let index = 0;
  groups.forEach(({ group, items }, gi) => {
    if (gi > 0) {
      const sep = document.createElement("div");
      sep.className = "slash-sep";
      list.appendChild(sep);
    }
    const section = document.createElement("div");
    section.className = "slash-section";
    const head = document.createElement("div");
    head.className = "slash-group";
    head.textContent = group.label;
    section.appendChild(head);
    items.forEach((item) => {
      const row = document.createElement("div");
      row.className = "slash-item";
      row.setAttribute("role", "option");
      row.dataset.index = String(index++);
      row.innerHTML =
        `<span class="slash-icon">${item.icon}</span>` +
        `<span class="slash-label">${escapeHtml(item.label)}${
          item.sub ? `<span class="slash-sub"> · ${escapeHtml(item.sub)}</span>` : ""
        }</span>` +
        (item.hint ? `<span class="slash-hint">${escapeHtml(item.hint)}</span>` : "");
      section.appendChild(row);
    });
    list.appendChild(section);
  });
  list.addEventListener("scroll", () => syncSlashFade(list), { passive: true });
  menu.appendChild(list);

  const foot = document.createElement("div");
  foot.className = "slash-foot";
  const close = document.createElement("div");
  close.className = "slash-item slash-close";
  close.setAttribute("role", "option");
  close.dataset.index = String(index);
  close.innerHTML = `<span class="slash-label">关闭菜单</span><span class="slash-hint">esc</span>`;
  foot.appendChild(close);
  menu.appendChild(foot);
  syncSlashActive(false);
}

/** 列表下面还有内容时底部渐隐（Notion 的 34px 遮罩） */
function syncSlashFade(list) {
  if (!list) return;
  list.classList.toggle("has-more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
}

/** 高亮键盘选中项；移动时把它滚进视野（组里第一项连同组名一起露出来） */
function syncSlashActive(scroll = true) {
  const menu = els.slashMenu;
  const rows = menu.querySelectorAll(".slash-item");
  rows.forEach((row) => {
    const on = Number(row.dataset.index) === slash.active;
    row.classList.toggle("active", on);
    row.setAttribute("aria-selected", on ? "true" : "false");
  });
  if (!scroll) return;
  const list = menu.querySelector(".slash-list");
  const cur = slash.active < slash.items.length ? rows[slash.active] : null;
  if (!list || !cur) return;
  const prev = cur.previousElementSibling;
  const top = prev && prev.classList.contains("slash-group") ? cur.parentElement.offsetTop : cur.offsetTop;
  const bottom = cur.offsetTop + cur.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight - 34) list.scrollTop = bottom - list.clientHeight + 34;
}

/** 上下键循环；底部的「关闭菜单」也在循环里（第一项再按上键会落到它） */
function moveSlash(delta) {
  const n = slash.items.length + 1;
  slash.active = (slash.active + delta + n) % n;
  syncSlashActive(true);
}

function chooseSlashActive() {
  if (slash.active >= slash.items.length) closeSlash();
  else chooseSlash(slash.items[slash.active]);
}

/**
 * 搜索词变了就从第一项重新选。空格可以出现在搜索词里（"/to do"）；
 * 一直没有结果、又多打了 3 个字，就收起（Notion 实测）。输入法拼字时不收，等上屏再算。
 */
function setSlashQuery(query) {
  if (/\n/.test(query) || query.length > 40) return closeSlash();
  if (query !== slash.query) {
    slash.query = query;
    slash.active = 0;
    renderSlashMenu();
    const list = els.slashMenu.querySelector(".slash-list");
    if (list) list.scrollTop = 0;
  }
  if (slash.items.length) {
    slash.missFrom = -1;
  } else if (!slash.composing) {
    if (slash.missFrom < 0) slash.missFrom = query.length;
    if (query.length - slash.missFrom >= SLASH_MISS_LIMIT) return closeSlash();
  }
  positionSlash();
}

/** 斜杠（富文本里是 "/xxx" 的第一行）在屏幕上的位置 */
function slashAnchorRect() {
  if (slash.rich) {
    const block = slash.block;
    if (!block || !block.isConnected) return null;
    const range = textRange(block, slash.offset, slash.offset + 1);
    const rect = range.getClientRects()[0] || range.getBoundingClientRect();
    if (rect && (rect.width || rect.height)) return rect;
    return block.getBoundingClientRect();
  }
  const c = caretCoords(slash.start);
  return { left: c.x, right: c.x, top: c.y, bottom: c.y + c.lh, height: c.lh };
}

/** 贴着斜杠所在那一行弹出：下面放得下就在下面，否则翻到上面；最高是窗口的 40%（Notion 实测） */
function positionSlash() {
  const menu = els.slashMenu;
  if (!slash.open) return;
  const rect = slashAnchorRect();
  if (!rect) return closeSlash();
  const margin = 12;
  const cap = Math.round(window.innerHeight * 0.4);
  menu.style.maxHeight = `${cap}px`;
  const natural = menu.offsetHeight;
  const below = window.innerHeight - rect.bottom - SLASH_GAP - margin;
  const above = rect.top - SLASH_GAP - margin;
  slash.below = natural <= below || below >= above;
  menu.style.maxHeight = `${Math.max(120, Math.min(cap, slash.below ? below : above))}px`;
  menu.classList.toggle("is-above", !slash.below);
  const height = menu.offsetHeight;
  const width = menu.offsetWidth;
  // 左边和斜杠底下那块浅色底对齐
  const left = Math.min(Math.max(margin, rect.left - 6), window.innerWidth - width - margin);
  const top = slash.below ? rect.bottom + SLASH_GAP : rect.top - SLASH_GAP - height;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(Math.max(margin, top))}px`;
  syncSlashFade(menu.querySelector(".slash-list"));
  updateSlashToken();
}

/**
 * 正文里的 "/xxx"：Notion 给它垫一块浅色底，没输入搜索词时后面跟一句灰色的「输入以搜索」。
 * 这里用编辑区外面的浮层画，不往可编辑区里塞节点（不影响光标、输入法和序列化）。
 */
function updateSlashToken() {
  if (!slashToken) return;
  const hide = () => slashToken.classList.add("hidden");
  if (!slash.open || !slash.rich) return hide();
  const block = slash.block;
  if (!block || !block.isConnected) return hide();
  const end = slash.offset + 1 + slash.query.length;
  const rects = [...textRange(block, slash.offset, end).getClientRects()].filter((r) => r.width || r.height);
  if (!rects.length) return hide();
  const first = rects[0];
  const last = rects[rects.length - 1];
  // 搜索词折到下一行就不画了，免得一块底色横跨两行
  if (Math.abs(last.top - first.top) > first.height / 2) return hide();

  // 先显示出来再量「输入以搜索」的宽度，隐藏状态下量出来是 0
  slashToken.classList.remove("hidden");
  const hint = slashToken.firstElementChild;
  const showHint = !slash.query && !slash.composing && block.textContent.length === end;
  hint.classList.toggle("hidden", !showHint);
  const pad = 5.5;
  const textW = last.right - first.left;
  if (showHint) {
    const cs = getComputedStyle(block);
    hint.style.fontSize = cs.fontSize;
    hint.style.fontFamily = cs.fontFamily;
    hint.style.letterSpacing = cs.letterSpacing;
    hint.style.lineHeight = `${first.height}px`;
    hint.style.left = `${pad + textW}px`;
    hint.style.top = `${pad}px`;
  }
  const hintW = showHint ? hint.offsetWidth : 0;
  slashToken.style.left = `${first.left - pad}px`;
  slashToken.style.top = `${first.top - pad}px`;
  slashToken.style.width = `${textW + hintW + pad * 2}px`;
  slashToken.style.height = `${first.height + pad * 2}px`;
}

function openSlashMenu(start) {
  if (!els.slashMenu) return;
  openSlash({ rich: false, block: null, start });
}

function updateSlashQuery() {
  const ta = els.mdInput;
  const pos = ta.selectionStart;
  if (pos !== ta.selectionEnd || pos <= slash.start || ta.value[slash.start] !== "/") return closeSlash();
  setSlashQuery(ta.value.slice(slash.start + 1, pos));
}

function closeSlash() {
  if (!slash.open) return;
  slash.open = false;
  slash.rich = false;
  slash.block = null;
  slash.composing = false;
  els.slashMenu.classList.add("hidden");
  if (slashToken) slashToken.classList.add("hidden");
}

function chooseSlash(item) {
  if (!item) return;
  rememberSlash(item.key);
  if (slash.rich) return chooseSlashRich(item);

  const ta = els.mdInput;
  const start = slash.start;
  const end = Math.max(ta.selectionStart, start + 1);
  closeSlash();
  commitHistory();
  // 和 Notion 一样：选中后 "/xxx" 这段指令本身不留下
  const insert = item.action === "image" ? "" : item.md || "";
  ta.value = ta.value.slice(0, start) + insert + ta.value.slice(end);
  const caret = start + (item.caret != null ? item.caret : insert.length);
  ta.focus();
  ta.setSelectionRange(caret, caret);
  state.markdown = ta.value;
  scheduleRender();
  autosave();
  commitHistory();
  if (item.action === "image") els.imageInput.click();
}

/* ---------------- 选区工具条 ---------------- */

let bubbleRange = null;

const BUBBLE_ITEMS = [
  { action: "bold", html: "<b>B</b>", title: "加粗" },
  { action: "italic", html: "<i>I</i>", title: "斜体" },
  { action: "underline", html: "<u>U</u>", title: "下划线" },
  { action: "strike", html: "<s>S</s>", title: "删除线" },
  { action: "code", html: "&lt;/&gt;", title: "行内代码" },
  {
    action: "link",
    html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2-2a5 5 0 0 0-7.07-7.07l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.07 0l-2 2a5 5 0 0 0 7.07 7.07l1.1-1.1"/></svg>',
    title: "超链接（⌘K）"
  }
];

function buildBubble(rich) {
  const bar = els.bubbleBar;
  bar.innerHTML = "";
  BUBBLE_ITEMS.forEach((it) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bubble-btn";
    btn.innerHTML = it.html;
    btn.title = it.title;
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      // 源码模式：浮层抢焦点时选区会漂移，先恢复成展示时的范围
      if (!rich && bubbleRange) {
        els.mdInput.focus();
        els.mdInput.setSelectionRange(bubbleRange.start, bubbleRange.end);
      }
      applyTool(it.action);
      hideBubble();
    });
    bar.appendChild(btn);
  });
  // 出卡片（卡片线一期）：取选区所在的整块，弹窗在 card-dialog.js
  const cardBtn = document.createElement("button");
  cardBtn.type = "button";
  cardBtn.className = "bubble-btn bubble-btn-card";
  cardBtn.textContent = "出卡片";
  const blockedSource = typeof currentDocSource === "function" ? currentDocSource() : null;
  cardBtn.disabled = !!blockedSource;
  cardBtn.title = blockedSource
    ? "这篇来自采集，卡片只用于你自己写的内容"
    : "把选中的段落 / 列表 / 引用 / 代码块出成一张卡片图";
  cardBtn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (cardBtn.disabled) return;
    openCardFromBubble(rich);
    hideBubble();
  });
  bar.appendChild(cardBtn);
  bar.classList.remove("hidden");
}

/** 先同步记下选区（弹窗模块是按需加载的，await 之后选区可能已经变了） */
function openCardFromBubble(rich) {
  const sel = window.getSelection();
  const selection = rich
    ? { rich: true, root: els.wysiwyg, range: sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null }
    : {
        rich: false,
        text: els.mdInput.value,
        start: bubbleRange ? bubbleRange.start : els.mdInput.selectionStart,
        end: bubbleRange ? bubbleRange.end : els.mdInput.selectionEnd
      };
  // currentDocSource() 由「文稿元数据」那组提供；还没接上时按自己写的处理
  const source = typeof currentDocSource === "function" ? currentDocSource() : null;
  import("./card-dialog.js")
    .then((mod) =>
      mod.openCardDialog({
        selection,
        images: state.images,
        themeId: state.theme,
        title: state.title,
        source,
        toast
      })
    )
    .catch((err) => toast("卡片面板没能打开：" + (err && err.message ? err.message : String(err))));
}

function placeBubble(x, top) {
  const bar = els.bubbleBar;
  const width = bar.offsetWidth || 150;
  const left = Math.min(Math.max(12, x), window.innerWidth - width - 12);
  bar.style.left = `${left}px`;
  bar.style.top = `${Math.max(12, top)}px`;
}

function updateBubble() {
  if (isRich()) return updateBubbleRich();

  const ta = els.mdInput;
  const hasSel = ta.selectionStart !== ta.selectionEnd;
  if (!hasSel || document.activeElement !== ta) return hideBubble();
  bubbleRange = { start: ta.selectionStart, end: ta.selectionEnd };
  const c = caretCoords(ta.selectionStart);
  buildBubble(false);
  placeBubble(c.x + 8, c.y - els.bubbleBar.offsetHeight - 8);
}

function updateBubbleRich() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return hideBubble();
  const range = sel.getRangeAt(0);
  if (!els.wysiwyg.contains(range.commonAncestorContainer)) return hideBubble();
  const rect = range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) return hideBubble();
  buildBubble(true);
  placeBubble(rect.left + rect.width / 2, rect.top - els.bubbleBar.offsetHeight - 8);
}

function hideBubble() {
  if (els.bubbleBar) els.bubbleBar.classList.add("hidden");
}

/* ---------------- 列表续行 ---------------- */

function handleListEnter(e) {
  const ta = els.mdInput;
  const pos = ta.selectionStart;
  if (pos !== ta.selectionEnd) return;
  const lineStart = ta.value.lastIndexOf("\n", pos - 1) + 1;
  const line = ta.value.slice(lineStart, pos);
  const m = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
  if (!m) return;
  e.preventDefault();
  if (!m[3].trim()) {
    commitHistory();
    ta.setRangeText("", lineStart, pos, "end");
    state.markdown = ta.value;
    scheduleRender();
    autosave();
    commitHistory();
    return;
  }
  const marker = /^\d+\.$/.test(m[2]) ? `${parseInt(m[2], 10) + 1}.` : m[2];
  commitHistory();
  ta.setRangeText(`\n${m[1]}${marker} `, pos, pos, "end");
  state.markdown = ta.value;
  scheduleRender();
  autosave();
  commitHistory();
}

/* ---------------- 绑定 ---------------- */

function initEditorEnhancements() {
  const ta = els.mdInput;

  ta.addEventListener("input", () => {
    if (slash.open) {
      updateSlashQuery();
    } else {
      const pos = ta.selectionStart;
      if (pos === ta.selectionEnd && ta.value[pos - 1] === "/") {
        const lineStart = ta.value.lastIndexOf("\n", pos - 2) + 1;
        if (ta.value.slice(lineStart, pos - 1).trim() === "") openSlashMenu(pos - 1);
      }
    }
  });

  ta.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undoEdit();
      return;
    }
    if (mod && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
      e.preventDefault();
      redoEdit();
      return;
    }
    if (slash.open && !e.isComposing && e.keyCode !== 229) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveSlash(1);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        moveSlash(-1);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !mod) {
        if (slash.items.length) {
          e.preventDefault();
          chooseSlashActive();
          return;
        }
        closeSlash();
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeSlash();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !mod && !e.isComposing) handleListEnter(e);
  });

  ta.addEventListener("mouseup", () => setTimeout(updateBubble, 10));
  ta.addEventListener("keyup", (e) => {
    if (e.shiftKey || e.key === "Escape") setTimeout(updateBubble, 10);
  });
  ta.addEventListener("blur", () => {
    hideBubble();
    closeSlash();
  });
  ta.addEventListener("scroll", () => {
    hideBubble();
    if (slash.open && !slash.rich) positionSlash();
  });
  ta.addEventListener("compositionstart", () => {
    if (slash.open && !slash.rich) slash.composing = true;
  });
  ta.addEventListener("compositionend", () => {
    if (slash.open && !slash.rich) {
      slash.composing = false;
      updateSlashQuery();
    }
  });

  const rich = els.wysiwyg;
  rich.addEventListener("mousedown", (e) => {
    autoFormat = null;
    if (e.target !== rich) return;
    e.preventDefault();
    focusRichEnd();
  });
  rich.addEventListener("input", onRichInput);
  rich.addEventListener("keydown", onRichKeydown);
  rich.addEventListener("paste", onRichPaste);
  rich.addEventListener("compositionstart", onRichCompositionStart);
  rich.addEventListener("compositionend", onRichCompositionEnd);
  rich.addEventListener("mouseup", () => setTimeout(updateBubble, 10));
  rich.addEventListener("keyup", () => setTimeout(updateBubble, 10));
  // 已有链接：悬停出现「URL + 编辑」浮条（Notion 式）
  rich.addEventListener("mouseover", (e) => {
    const a = linkElementAt(e.target);
    if (!a || linkDialog) return;
    if (e.relatedTarget && a.contains(e.relatedTarget)) return;
    clearTimeout(linkPillTimer);
    showLinkPill(a);
  });
  rich.addEventListener("mouseout", (e) => {
    const a = linkElementAt(e.target);
    if (!a) return;
    if (e.relatedTarget && (a.contains(e.relatedTarget) || (linkPill && linkPill.contains(e.relatedTarget)))) return;
    scheduleHideLinkPill();
  });
  // 双击链接打开编辑弹窗；单击仍按正常光标编辑文字
  rich.addEventListener("dblclick", (e) => {
    const a = linkElementAt(e.target);
    if (!a) return;
    e.preventDefault();
    hideBubble();
    hideLinkPill();
    openLinkDialog({ anchor: a });
  });
  rich.addEventListener("focus", updateEmptyState);
  rich.addEventListener("blur", () => {
    hideBubble();
    if (slash.rich) closeSlash();
    updateEmptyState();
  });
  rich.addEventListener("scroll", () => {
    hideBubble();
    hideLinkPill();
    if (!slash.open || !slash.rich) return;
    // 斜杠那行滚出编辑区就收起，否则跟着走
    const box = rich.getBoundingClientRect();
    const at = slashAnchorRect();
    if (!at || at.bottom < box.top || at.top > box.bottom) closeSlash();
    else positionSlash();
  });

  // 光标换块时刷新占位提示；光标离开 "/xxx" 时收起菜单
  document.addEventListener("selectionchange", () => {
    if (!isRich()) return;
    if (zwspNode && !slash.composing) cleanZwsp();
    updateEmptyState();
    checkSlashCaretRich();
  });

  // 菜单：悬停只是 CSS 高亮，和键盘选中项各管各的（Notion 实测）；按下即执行，不抢编辑区焦点
  const menu = els.slashMenu;
  menu.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const row = e.target.closest(".slash-item");
    if (!row) return;
    const idx = Number(row.dataset.index);
    if (idx >= slash.items.length) closeSlash();
    else chooseSlash(slash.items[idx]);
  });
  slashToken = document.createElement("div");
  slashToken.className = "slash-token hidden";
  slashToken.innerHTML = '<span class="slash-token-hint">输入以搜索</span>';
  document.body.appendChild(slashToken);

  document.addEventListener("mousedown", (e) => {
    if (!els.slashMenu.contains(e.target)) closeSlash();
    const inRich = els.wysiwyg.contains(e.target);
    if (!els.bubbleBar.contains(e.target) && e.target !== ta && !inRich) hideBubble();
    if (!linkPill || !linkPill.contains(e.target)) {
      if (!linkDialog || !linkDialog.pop.contains(e.target)) hideLinkPill();
    }
  });

  window.addEventListener("resize", () => {
    hideBubble();
    hideLinkPill();
    closeSlash();
  });

  bindScrollSync();
  resetHistory();
}

/* ---------------- 滚动同步 ---------------- */

let lastScrollSync = 0;

function linkScroll(from, to) {
  if (!from || !to) return;
  from.addEventListener(
    "scroll",
    () => {
      if (isRich()) return;
      const now = Date.now();
      if (now - lastScrollSync < 60) return;
      lastScrollSync = now;
      setScrollRatio(to, scrollRatioOf(from));
    },
    { passive: true }
  );
}

function bindScrollSync() {
  linkScroll(els.mdInput, els.previewScroll);
  linkScroll(els.previewScroll, els.mdInput);
}

/* ------------------------------------------------------------------ */
/* 富文本编辑：命令与结构化回车                                        */
/* ------------------------------------------------------------------ */

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function replaceBlockTag(el, tag) {
  const next = document.createElement(tag);
  for (const attr of [...el.attributes]) next.setAttribute(attr.name, attr.value);
  next.innerHTML = el.innerHTML;
  el.replaceWith(next);
  applyTagStyle(next);
  placeCaretEnd(next);
  return next;
}

function wrapInline(tagName) {
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  const el = document.createElement(tagName);
  applyTagStyle(el);

  if (range.collapsed) {
    el.textContent = tagName === "a" ? "链接文字" : "code";
    range.insertNode(el);
  } else {
    try {
      range.surroundContents(el);
    } catch (e) {
      el.appendChild(range.extractContents());
      range.insertNode(el);
    }
  }
  sel.removeAllRanges();
  const r = document.createRange();
  r.selectNodeContents(el);
  sel.addRange(r);
}

/* ---------------- 链接：文案和 URL 都能改 ---------------- */

let linkDialog = null;
let linkPill = null;
let linkPillAnchor = null;
let linkPillTimer = null;

function linkElementAt(node) {
  const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
  return el && el.closest ? el.closest("a[href]") : null;
}

/** 当前选区是否落在同一个链接里（光标在链接里也算） */
function linkInSelection() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const anchor = linkElementAt(range.startContainer);
  if (!anchor) return null;
  if (range.collapsed) return anchor;
  return anchor.contains(range.endContainer) ? anchor : null;
}

function safeLinkHref(raw) {
  let href = String(raw || "").trim();
  if (!href || /\s/.test(href)) return "";
  // 不允许脚本类链接；普通网址没写协议就补 https://
  if (/^(javascript|data|vbscript):/i.test(href)) return "";
  if (/^(https?:\/\/|mailto:|tel:|#|\/)/i.test(href)) {
    return /^https?:\/\/$/i.test(href) ? "" : href;
  }
  if (/^[\w.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(href)) return "https://" + href;
  return "";
}

/* ---------- 已有链接的悬停浮条（Notion 式：URL + 编辑） ---------- */

function ensureLinkPill() {
  if (linkPill) return linkPill;
  const el = document.createElement("div");
  el.className = "link-pill hidden";
  el.innerHTML = `
    <button type="button" class="link-pill-url" data-act="open" title="打开链接">
      <span></span>
    </button>
    <span class="link-pill-actions">
      <button type="button" class="link-pill-icon" data-act="edit" title="编辑链接" aria-label="编辑链接">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.12 2.12 0 0 0-3-3L5 17v3z"/><path d="m13.5 6.5 3 3"/><path d="M4 22h16"/></svg>
      </button>
      <button type="button" class="link-pill-icon" data-act="remove" title="移除链接" aria-label="移除链接">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2-2a5 5 0 0 0-7.07-7.07l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.07 0l-2 2a5 5 0 0 0 7.07 7.07l1.1-1.1"/><path d="m3 3 18 18"/></svg>
      </button>
      <span class="link-pill-sep" aria-hidden="true"></span>
      <button type="button" class="link-pill-icon" data-act="copy" title="复制链接" aria-label="复制链接">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>
      </button>
    </span>`;
  el.addEventListener("mouseenter", () => clearTimeout(linkPillTimer));
  el.addEventListener("mouseleave", hideLinkPill);
  el.querySelector('[data-act="open"]').addEventListener("click", () => {
    const href = linkPillAnchor && linkPillAnchor.getAttribute("href");
    if (href) window.open(href, "_blank", "noopener");
  });
  el.querySelector('[data-act="edit"]').addEventListener("click", () => {
    const anchor = linkPillAnchor;
    hideLinkPill();
    if (anchor) openLinkDialog({ anchor });
  });
  el.querySelector('[data-act="remove"]').addEventListener("click", () => {
    const anchor = linkPillAnchor;
    if (!anchor) return;
    commitHistory();
    const parent = anchor.parentNode;
    parent.replaceChild(document.createTextNode(anchor.textContent || ""), anchor);
    parent.normalize();
    syncFromRich();
    hideLinkPill();
    toast("已移除链接");
  });
  el.querySelector('[data-act="copy"]').addEventListener("click", async () => {
    const href = linkPillAnchor && linkPillAnchor.getAttribute("href");
    if (!href) return;
    const ok = await copyLinkUrl(href);
    toast(ok ? "链接已复制" : "复制失败，请手动复制");
  });
  document.body.appendChild(el);
  linkPill = el;
  return el;
}

async function copyLinkUrl(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (err) {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function hideLinkPill() {
  clearTimeout(linkPillTimer);
  if (linkPill) linkPill.classList.add("hidden");
  linkPillAnchor = null;
}

function showLinkPill(anchor) {
  if (!anchor || linkDialog) return;
  const el = ensureLinkPill();
  linkPillAnchor = anchor;
  const href = anchor.getAttribute("href") || "";
  el.querySelector("span").textContent = href || "链接";
  el.classList.remove("hidden");
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth || 240;
  const h = el.offsetHeight || 30;
  const left = Math.min(Math.max(12, r.left), window.innerWidth - w - 12);
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

function scheduleHideLinkPill(delay = 800) {
  clearTimeout(linkPillTimer);
  linkPillTimer = setTimeout(hideLinkPill, delay);
}

/**
 * 链接面板的锚点：优先用选区矩形。
 * 空块 / <br> 上的折叠选区在 Chromium 里会量出 0×0（页面左上角），
 * 这时退回光标所在块的矩形，保证面板还在编辑器里、跟着光标走。
 */
function linkRangeRect(range) {
  if (!range) return null;
  const direct = range.getBoundingClientRect();
  if (direct && (direct.width || direct.height)) return direct;
  const rects = typeof range.getClientRects === "function" ? range.getClientRects() : null;
  if (rects && rects.length && (rects[0].width || rects[0].height)) return rects[0];
  const node = range.startContainer;
  const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
  const block = el && el.closest ? el.closest("p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th, div") : null;
  if (block) {
    const rect = block.getBoundingClientRect();
    if (rect.width || rect.height) return rect;
  }
  return null;
}

function openLinkDialog(args = {}) {
  if (linkDialog) linkDialog.close();
  hideLinkPill();

  const sel = window.getSelection();
  const anchor = args.anchor || linkInSelection();
  let range = null;
  let selected = "";
  let originalHref = "";
  let originalText = "";

  if (anchor) {
    originalHref = anchor.getAttribute("href") || "";
    originalText = anchor.textContent || "";
  } else {
    if (!sel || !sel.rangeCount || !els.wysiwyg.contains(sel.anchorNode)) {
      toast("先把光标放在正文里，或者选中一段文字");
      return null;
    }
    range = sel.getRangeAt(0).cloneRange();
    selected = range.toString().trim();
  }

  let created = null;
  let draftText = anchor ? originalText : selected || "链接文字";
  let draftHref = anchor ? originalHref : "";
  let historyDone = false;

  const pop = document.createElement("div");
  pop.className = "link-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", anchor ? "编辑链接" : "插入链接");
  pop.innerHTML = `
    <label class="link-pop-field">
      <span>页面或 URL</span>
      <input class="link-pop-input" data-field="url" type="text" maxlength="2000" spellcheck="false" placeholder="粘贴链接或输入网址" />
    </label>
    <label class="link-pop-field">
      <span>链接标题</span>
      <input class="link-pop-input" data-field="text" type="text" maxlength="200" spellcheck="false" placeholder="链接文字" />
    </label>
    <p class="link-pop-error" hidden></p>
    <div class="link-pop-foot">
      <button type="button" class="link-pop-remove">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9.5 7V5.4c0-.8.6-1.4 1.4-1.4h2.2c.8 0 1.4.6 1.4 1.4V7"/><path d="m6.5 7 .8 12.1c0 .8.7 1.4 1.5 1.4h6.4c.8 0 1.5-.6 1.5-1.4L17.5 7"/><path d="M10.2 11v6"/><path d="M13.8 11v6"/></svg>
        移除链接
      </button>
      <span class="link-pop-hint">Enter 保存 · Esc 取消</span>
    </div>`;
  document.body.appendChild(pop);

  const urlField = pop.querySelector('[data-field="url"]');
  const titleField = pop.querySelector('[data-field="text"]');
  const errorEl = pop.querySelector(".link-pop-error");
  const removeBtn = pop.querySelector(".link-pop-remove");
  urlField.value = draftHref;
  titleField.value = draftText;
  removeBtn.hidden = !anchor && !created;

  const showError = (text) => {
    errorEl.textContent = text;
    errorEl.classList.toggle("hidden", !text);
  };

  const touchHistory = () => {
    if (historyDone) return;
    commitHistory();
    historyDone = true;
  };

  const ensureCreated = () => {
    if (anchor) return anchor;
    if (created) return created;
    if (!range || !els.wysiwyg.contains(range.startContainer)) return null;
    const a = document.createElement("a");
    a.setAttribute("href", draftHref || "https://");
    a.textContent = draftText || draftHref || "链接文字";
    applyTagStyle(a);
    range.deleteContents();
    range.insertNode(a);
    created = a;
    removeBtn.hidden = false;
    return a;
  };

  /** URL 改了才动 href；新链接在第一次拿到合法 URL 时才真正插入 */
  const applyUrl = () => {
    const raw = urlField.value.trim();
    if (!raw) {
      showError("请填写链接地址");
      return false;
    }
    const href = safeLinkHref(raw);
    if (!href) {
      showError("链接地址格式不对：支持 http(s)://、mailto: 和 #锚点。");
      return false;
    }
    showError("");
    draftHref = href;
    if (!anchor && !created) {
      const a = ensureCreated();
      if (!a) {
        showError("选区已经丢失，请关掉后重新选中文字。");
        return false;
      }
      a.setAttribute("href", href);
    } else {
      touchHistory();
      (anchor || created).setAttribute("href", href);
    }
    return true;
  };

  const applyText = () => {
    const text = titleField.value.trim();
    if (!text) return;
    draftText = text;
    const target = anchor || created;
    if (!target) return;
    if ((target.textContent || "").trim() === text) return;
    touchHistory();
    target.textContent = text;
  };

  urlField.addEventListener("input", () => {
    // 已有链接：合法就实时更新；新链接：合法时才插入
    const raw = urlField.value.trim();
    if (!raw) {
      showError("");
      return;
    }
    applyUrl();
  });
  titleField.addEventListener("input", applyText);

  const position = () => {
    const rect = anchor
      ? anchor.getBoundingClientRect()
      : linkRangeRect(range) || els.wysiwyg.getBoundingClientRect();
    const w = pop.offsetWidth || 340;
    const h = pop.offsetHeight || 170;
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - w - 12);
    let top = rect.bottom + 8;
    if (top + h > window.innerHeight - 12) top = Math.max(12, rect.top - h - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };

  let closed = false;
  const close = ({ cancel = false, commit = true } = {}) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey, true);
    if (cancel) {
      if (anchor) {
        anchor.setAttribute("href", originalHref);
        anchor.textContent = originalText;
      } else if (created) {
        created.replaceWith(document.createTextNode(selected || draftText));
      }
    } else if (commit) {
      applyText();
      if (anchor || created) applyUrl();
    }
    pop.remove();
    hideLinkPill();
    if (linkDialog && linkDialog.pop === pop) linkDialog = null;
    if (!cancel) syncFromRich();
  };

  const onOutside = (e) => {
    if (pop.contains(e.target)) return;
    close();
  };

  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close({ cancel: true });
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && (e.target === urlField || e.target === titleField)) {
      e.preventDefault();
      applyUrl();
      applyText();
      if (!errorEl.classList.contains("hidden")) return;
      close();
    }
  };

  pop.addEventListener("mousedown", (e) => e.stopPropagation());
  removeBtn.addEventListener("click", () => {
    const target = anchor || created;
    if (!target) return;
    touchHistory();
    target.replaceWith(document.createTextNode(target.textContent || ""));
    close({ commit: false });
    syncFromRich();
  });
  document.addEventListener("mousedown", onOutside, true);
  document.addEventListener("keydown", onKey, true);

  linkDialog = { pop, close };
  position();
  requestAnimationFrame(() => {
    if (anchor) {
      titleField.focus({ preventScroll: true });
      titleField.select();
    } else {
      urlField.focus({ preventScroll: true });
      urlField.select();
    }
    position();
  });
  return linkDialog;
}

function toggleHeading(block, tag) {
  if (!block || block.tagName === "LI") return;
  if (block.tagName === tag) replaceBlockTag(block, "P");
  else replaceBlockTag(block, tag);
}

function toggleQuote(block) {
  if (!block) return;
  const quote = block.closest("blockquote");
  if (quote) {
    const frag = document.createDocumentFragment();
    [...quote.childNodes].forEach((n) => frag.appendChild(n));
    // 插进文档后 fragment 就空了，先记下第一个块
    const first = frag.firstElementChild;
    quote.replaceWith(frag);
    if (first && first.nodeType === Node.ELEMENT_NODE) {
      applyTagStyle(first);
      placeCaretEnd(first);
    }
    return first;
  }
  const wrap = document.createElement("blockquote");
  block.replaceWith(wrap);
  wrap.appendChild(block);
  applyTagStyle(wrap);
  placeCaretEnd(block);
  return block;
}

function makeCodeBlock(block) {
  if (!block) return;
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  const text = block.innerText.replace(/\n+$/, "");
  if (text) {
    code.textContent = text;
  } else {
    // 空的 inline 元素放不住光标，塞个 <br>，光标落在它前面
    code.appendChild(document.createElement("br"));
  }
  pre.appendChild(code);
  applyTagStyle(pre);
  applyTagStyle(code);
  block.replaceWith(pre);
  if (text) placeCaretEnd(code);
  else placeCaretStart(code);
  return code;
}

function makeList(block, tag) {
  if (!block) return null;
  if (block.tagName === "LI") {
    const list = block.parentElement;
    if (list && list.tagName !== tag) {
      const next = document.createElement(tag);
      while (list.firstChild) next.appendChild(list.firstChild);
      applyTagStyle(next);
      list.replaceWith(next);
    }
    return block;
  }
  const li = document.createElement("li");
  li.innerHTML = block.innerHTML;
  if (!li.textContent.trim() && !li.querySelector("img")) li.innerHTML = "<br>";
  applyTagStyle(li);
  // 紧挨着同类列表就并进去，视觉上是同一串，不会断成两个列表
  const prev = block.previousElementSibling;
  const next = block.nextElementSibling;
  let list;
  if (prev && prev.tagName === tag) {
    list = prev;
    list.appendChild(li);
    block.remove();
  } else {
    list = document.createElement(tag);
    applyTagStyle(list);
    list.appendChild(li);
    block.replaceWith(list);
  }
  if (next && next !== list && next.tagName === tag) {
    while (next.firstChild) list.appendChild(next.firstChild);
    next.remove();
  }
  placeCaretEnd(li);
  return li;
}

function makeTodo(block) {
  if (!block) return;
  // 用 makeList 返回的那一项，别再按「文档里最后一个 li」去猜，会串到别的列表
  const li = makeList(block, "UL");
  if (li && li.tagName === "LI") {
    li.setAttribute("data-checked", "false");
    placeCaretEnd(li);
  }
  return li;
}

function insertHr(block) {
  const hr = document.createElement("hr");
  applyTagStyle(hr);
  const p = document.createElement("p");
  p.innerHTML = "<br>";
  applyTagStyle(p);
  if (block && block.isConnected) {
    // 把原来那个空块换成「分割线 + 新段落」，别在 hr 上面留一行空行
    block.after(hr);
    hr.after(p);
    block.remove();
  } else {
    els.wysiwyg.append(hr, p);
  }
  placeCaretStart(p);
  return p;
}

function makeTable(block, headers) {
  const typed = Array.isArray(headers) && headers.length > 0;
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  (typed ? headers : ["列 1", "列 2"]).forEach((text) => {
    const th = document.createElement("th");
    th.textContent = text;
    applyTagStyle(th);
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  const bodyRow = document.createElement("tr");
  (typed ? headers.map(() => "") : ["内容", "内容"]).forEach((text) => {
    const td = document.createElement("td");
    if (text) td.textContent = text;
    else td.innerHTML = "<br>";
    applyTagStyle(td);
    bodyRow.appendChild(td);
  });
  tbody.appendChild(bodyRow);
  table.appendChild(tbody);
  applyTagStyle(table);

  if (block && block.isConnected) {
    block.replaceWith(table);
  } else {
    els.wysiwyg.appendChild(table);
  }
  if (typed) {
    // 表头是自己敲的：光标直接进第一行内容
    const cell = table.querySelector("td");
    placeCaretStart(cell);
    return cell;
  }
  const first = table.querySelector("th");
  if (first) {
    // 选中占位文字，直接打字就替换（和 Notion 一样）
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(first);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return first;
}

function applyToolRich(action) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  if (!els.wysiwyg.contains(sel.anchorNode)) return;

  const block = blockOf(sel.anchorNode);
  const exec = { bold: "bold", italic: "italic", underline: "underline", strike: "strikeThrough" }[action];
  if (exec) {
    document.execCommand(exec);
    syncFromRich();
    return;
  }

  switch (action) {
    case "code":
      wrapInline("code");
      break;
    case "link":
      openLinkDialog();
      break;
    case "h1":
      toggleHeading(block, "H1");
      break;
    case "h2":
      toggleHeading(block, "H2");
      break;
    case "h3":
      toggleHeading(block, "H3");
      break;
    case "quote":
      toggleQuote(block);
      break;
    case "codeblock":
      makeCodeBlock(block);
      break;
    case "ul":
      makeList(block, "UL");
      break;
    case "ol":
      makeList(block, "OL");
      break;
    case "todo":
      makeTodo(block);
      break;
    case "hr":
      insertHr(block);
      break;
    default:
      break;
  }
  syncFromRich();
}

/* ---------------- 回车：拆块 / 列表续行 ---------------- */

function splitListItem(li) {
  const list = li.parentElement;
  const empty = !li.textContent.replace(/\u200b/g, "").trim() && !li.querySelector("img");

  if (empty && list.parentElement && list.parentElement.tagName === "LI") {
    // 嵌套的空项再按回车：先退一级（Typora / Notion）
    outdentListItem(li);
    return;
  }

  if (empty) {
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    applyTagStyle(p);

    const rest = [];
    let node = li.nextElementSibling;
    while (node) {
      rest.push(node);
      node = node.nextElementSibling;
    }
    if (rest.length) {
      const tail = document.createElement(list.tagName);
      applyTagStyle(tail);
      rest.forEach((n) => tail.appendChild(n));
      list.after(p);
      p.after(tail);
    } else {
      list.after(p);
    }
    li.remove();
    if (!list.children.length) list.remove();
    placeCaretStart(p);
    return;
  }

  // 从光标处拆开：光标后面的字（连同子列表）带到新的一项里
  const sel = window.getSelection();
  const range = sel.getRangeAt(0);
  if (!range.collapsed) range.deleteContents();
  const tail = document.createRange();
  tail.setStart(range.startContainer, range.startOffset);
  tail.setEnd(li, li.childNodes.length);
  const frag = tail.extractContents();

  const next = document.createElement("li");
  if (li.getAttribute("data-checked") != null) next.setAttribute("data-checked", "false");
  next.appendChild(frag);
  const needsLine = (el) => {
    const first = el.firstChild;
    return !first || (first.nodeType === Node.ELEMENT_NODE && (first.tagName === "UL" || first.tagName === "OL"));
  };
  if (!next.textContent.replace(/\u200b/g, "").trim() && !next.querySelector("img, ul, ol")) next.innerHTML = "<br>";
  else if (needsLine(next)) next.prepend(document.createElement("br"));
  if (needsLine(li)) li.prepend(document.createElement("br"));
  applyTagStyle(next);
  li.after(next);
  placeCaretStart(next);
}

function splitRichBlock() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  const block = blockOf(range.startContainer);
  if (!block) return;

  if (block.tagName === "PRE") {
    document.execCommand("insertText", false, "\n");
    syncFromRich();
    return;
  }
  if (block.tagName === "LI") {
    splitListItem(block);
    syncFromRich();
    return;
  }

  if (!range.collapsed) range.deleteContents();

  // 引用里的空行再按回车：跳出引用（和列表一样）
  const parent = block.parentElement;
  if (parent && parent.tagName === "BLOCKQUOTE" && isBlankBlock(block)) {
    splitContainerAfter(block);
    parent.after(block);
    block.innerHTML = "<br>";
    applyTagStyle(block);
    if (!parent.children.length) parent.remove();
    placeCaretStart(block);
    syncFromRich();
    return;
  }

  // 光标在有字的块最前面：在上方插一个空段落，原块（比如标题）保持不变
  const head = document.createRange();
  head.setStart(block, 0);
  head.setEnd(range.startContainer, range.startOffset);
  if (!isBlankBlock(block) && head.toString() === "" && !head.cloneContents().querySelector("img")) {
    const blank = document.createElement("p");
    blank.innerHTML = "<br>";
    applyTagStyle(blank);
    block.before(blank);
    placeCaretStart(block);
    syncFromRich();
    return;
  }

  const tail = document.createRange();
  tail.setStart(range.startContainer, range.startOffset);
  tail.setEnd(block, block.childNodes.length);
  const frag = tail.extractContents();
  // 被拆空的块要留一个 <br>，否则高度塌成 0，光标再也点不进去
  if (isBlankBlock(block)) block.innerHTML = "<br>";

  const tag = /^H[1-6]$/.test(block.tagName) ? "P" : block.tagName;
  const next = document.createElement(tag);
  next.appendChild(frag);
  if (!next.textContent.trim() && !next.querySelector("img")) next.innerHTML = "<br>";
  applyTagStyle(next);
  block.after(next);
  placeCaretStart(next);
  syncFromRich();
}

/** 块首按退格：并到上一块；空块直接删掉 */
function mergeBackward() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  const block = blockOf(range.startContainer);
  if (!block || block.tagName === "PRE") return false;
  if (block.closest("table")) return false;

  const before = document.createRange();
  before.setStart(block, 0);
  before.setEnd(range.startContainer, range.startOffset);
  if (before.toString() !== "" || before.cloneContents().childNodes.length) return false;

  const empty = !block.textContent.trim() && !block.querySelector("img");
  const prev = block.previousElementSibling;

  if (block.tagName === "LI") {
    if (!empty) return false;
    const list = block.parentElement;
    const prevLi = block.previousElementSibling;
    const nextLi = block.nextElementSibling;
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    applyTagStyle(p);
    if (prevLi) {
      prevLi.appendChild(p.children[0] ? p.children[0] : document.createElement("br"));
      block.remove();
      placeCaretEnd(prevLi);
    } else if (nextLi) {
      list.before(p);
      block.remove();
      placeCaretStart(p);
    } else {
      list.replaceWith(p);
      placeCaretStart(p);
    }
    return true;
  }

  if (!prev) {
    if (!empty) return false;
    return false;
  }

  const mergeable = ["P", "H1", "H2", "H3", "H4", "H5", "H6"].includes(prev.tagName);
  if (!mergeable) {
    if (!empty) return false;
    block.remove();
    placeCaretEnd(prev);
    return true;
  }

  const offset = prev.childNodes.length;
  while (block.firstChild) prev.appendChild(block.firstChild);
  block.remove();
  const caret = document.createRange();
  caret.setStart(prev, Math.min(offset, prev.childNodes.length));
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
  return true;
}

/* ---------------- 块内文字位置 ---------------- */

/** 块里第 index 个字落在哪个文本节点上；preferNext 时边界算到下一个节点开头 */
function textPoint(block, index, preferNext = false) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let rest = Math.max(0, index);
  let last = null;
  let node;
  while ((node = walker.nextNode())) {
    const len = node.nodeValue.length;
    if (rest < len || (rest === len && !preferNext)) return { node, offset: rest };
    rest -= len;
    last = node;
  }
  return last ? { node: last, offset: last.nodeValue.length } : { node: block, offset: 0 };
}

function textRange(block, start, end) {
  const a = textPoint(block, start, true);
  const b = textPoint(block, end, false);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  return range;
}

/** 光标在块文字里的位置；光标不在这个块里返回 -1 */
function caretIndexIn(block) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return -1;
  const r = sel.getRangeAt(0);
  if (!block.contains(r.startContainer)) return -1;
  const pre = document.createRange();
  pre.selectNodeContents(block);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}

function isBlankBlock(el) {
  return !el.textContent.replace(/\u200b/g, "") && !el.querySelector("img, hr, table, pre");
}

/* ---------------- 块类型转换（斜杠菜单、Markdown 快捷写法共用） ---------------- */

/** 把 child 后面的兄弟挪进一个同类的新容器、接在原容器后面，返回原容器 */
function splitContainerAfter(child) {
  const box = child.parentElement;
  const rest = [];
  for (let n = child.nextSibling; n; n = n.nextSibling) rest.push(n);
  if (rest.length) {
    const tail = box.cloneNode(false);
    rest.forEach((n) => tail.appendChild(n));
    box.after(tail);
  }
  return box;
}

/** 列表项拆成独立的段落，原列表在它前后断开 */
function liftListItem(li) {
  const list = li.parentElement;
  splitContainerAfter(li);
  const p = document.createElement("p");
  const nested = [];
  [...li.childNodes].forEach((n) => {
    if (n.nodeType === Node.ELEMENT_NODE && (n.tagName === "UL" || n.tagName === "OL")) nested.push(n);
    else p.appendChild(n);
  });
  if (isBlankBlock(p)) p.innerHTML = "<br>";
  applyTagStyle(p);
  list.after(p);
  nested.reverse().forEach((n) => p.after(n));
  li.remove();
  if (!list.children.length) list.remove();
  return p;
}

/** 在当前块下面插一个空段落；列表项、引用里的段落会先把容器断开 */
function insertEmptyBlockAfter(block) {
  const parent = block.parentElement;
  const anchor =
    block.tagName === "LI" || (parent && parent.tagName === "BLOCKQUOTE") ? splitContainerAfter(block) : block;
  const p = document.createElement("p");
  p.innerHTML = "<br>";
  applyTagStyle(p);
  anchor.after(p);
  return p;
}

/** 把一个块变成指定类型（Notion 的 Turn into），返回之后光标该落的元素
 *  opts：start（有序列表起始序号）、checked（待办已勾）、lang（代码语言）、headers（表头） */
function turnInto(block, key, opts = {}) {
  let el = block;
  if (el.tagName === "LI") el = liftListItem(el);
  const quote = el.parentElement && el.parentElement.tagName === "BLOCKQUOTE" ? el.parentElement : null;
  if (quote && key !== "quote" && quote.children.length === 1) quote.replaceWith(el);

  switch (key) {
    case "text":
      if (el.tagName === "P") {
        placeCaretEnd(el);
        return el;
      }
      return replaceBlockTag(el, "P");
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return replaceBlockTag(el, key.toUpperCase());
    case "ul":
      return makeList(el, "UL");
    case "ol": {
      const li = makeList(el, "OL");
      // 新起的有序列表保留起始序号（"3. " 从 3 开始）；并进已有列表就跟着它编号
      if (li && opts.start > 1 && li.parentElement.children.length === 1) li.parentElement.setAttribute("start", String(opts.start));
      return li;
    }
    case "todo": {
      const li = makeTodo(el);
      if (li && opts.checked) li.setAttribute("data-checked", "true");
      return li;
    }
    case "quote":
      if (quote) {
        placeCaretEnd(el);
        return el;
      }
      return toggleQuote(el);
    case "code": {
      const code = makeCodeBlock(el);
      if (code && opts.lang) code.parentElement.setAttribute("data-lang", opts.lang);
      return code;
    }
    case "table":
      return makeTable(el, opts.headers);
    case "hr":
      return insertHr(el);
    default:
      return el;
  }
}

/* ------------------------------------------------------------------ */
/* Typora 式实时 Markdown：边打边变                                     */
/* ------------------------------------------------------------------ */
/*
 * 块级（段落开头）
 *   打空格时：# … ###### 标题、- * + 无序列表、1. / 1) 有序列表（保留起始序号）、
 *             [ ] / [x] / [] 待办、> 或 " 引用、```语言 代码块
 *   立即：    ---  分隔线（Notion 的习惯，菜单里灰字写的就是它）
 *   回车时：  ```语言 代码块、--- *** ___ 分隔线、| 列 | 列 | 表格（Typora 的习惯）
 *   列表项开头打 [ ] / [x]：变成待办
 * 行内（打出收尾符号的那一下）
 *   **粗体** __粗体__ *斜体* _斜体_ `代码` ~~删除线~~ [文字](链接) ![说明](图片地址)
 * 刚自动变完就按 ⌘Z：还原成刚才敲的字面文本（和 Typora / Notion 一样）。
 */

const SPACE_RULES = [
  { re: /^(#{1,6})\s$/, spec: (m) => ({ key: `h${m[1].length}` }) },
  { re: /^[-*+]\s$/, spec: () => ({ key: "ul" }) },
  { re: /^(\d{1,9})[.)]\s$/, spec: (m) => ({ key: "ol", start: Number(m[1]) }) },
  { re: /^\[([ xX]?)\]\s$/, spec: (m) => ({ key: "todo", checked: /x/i.test(m[1]) }) },
  { re: /^[>"“”]\s$/, spec: () => ({ key: "quote" }) },
  { re: /^```([\w+#.-]*)\s$/, spec: (m) => ({ key: "code", lang: m[1] }) }
];

const ENTER_RULES = [
  { re: /^```([\w+#.-]*)\s*$/, spec: (m) => ({ key: "code", lang: m[1] }) },
  { re: /^(?:-{3,}|\*{3,}|_{3,})\s*$/, spec: () => ({ key: "hr" }) },
  {
    re: /^\s*\|(.+)\|\s*$/,
    spec: (m) => ({ key: "table", headers: m[1].split("|").map((s) => s.trim()) })
  }
];

/* 行内规则：第一组是收尾符号前面那个字（防止 *** 之类误判），d 是两侧符号的长度 */
const INLINE_RULES = [
  { re: /!\[([^\]\n]*)\]\(([^()\s]+)\)$/, kind: "img" },
  { re: /(^|[^!\\])\[([^\]\n]+)\]\(([^()\s]+)\)$/, kind: "a" },
  // 内容首尾不能是空白，也不能是符号本身：*** / ___ 是分隔线，不是「斜体的 *」
  { re: /(^|[^*\\])\*\*(?=[^\s*])([^*\n]*?[^\s*])\*\*$/, kind: "strong", d: 2 },
  { re: /(^|[^\p{L}\p{N}_\\])__(?=[^\s_])([^_\n]*?[^\s_])__$/u, kind: "strong", d: 2 },
  { re: /(^|[^*\\])\*(?=[^\s*])([^*\n]*?[^\s*])\*$/, kind: "em", d: 1 },
  { re: /(^|[^\p{L}\p{N}_\\])_(?=[^\s_])([^_\n]*?[^\s_])_$/u, kind: "em", d: 1 },
  { re: /(^|[^~\\])~~(?=[^\s~])([^~\n]*?[^\s~])~~$/, kind: "del", d: 2 },
  { re: /(^|[^`\\])`([^`\n]+)`$/, kind: "code" }
];
const INLINE_CLOSERS = "*_`~)";

/* 行内格式收尾后，光标后面垫一个零宽空格：否则 Chrome 会把接着打的字塞进 <strong> 里。
 * 一打字就把它删掉；序列化时也会滤掉。 */
const ZWSP = "\u200b";
let zwspNode = null;

function cleanZwsp() {
  const node = zwspNode;
  if (!node) return;
  if (!node.isConnected) {
    zwspNode = null;
    return;
  }
  const i = node.nodeValue.indexOf(ZWSP);
  if (i < 0) {
    zwspNode = null;
    return;
  }
  const sel = window.getSelection();
  const caretHere = sel && sel.rangeCount && sel.anchorNode === node;
  if (node.nodeValue.length > 1) {
    node.deleteData(i, 1); // 选区是活的，删字后光标自动跟着挪
    zwspNode = null;
  } else if (!caretHere) {
    node.remove();
    zwspNode = null;
  }
}

/* ---------------- 自动变换的撤销 ---------------- */

let autoFormat = null;

function rememberAutoFormat(rec) {
  autoFormat = rec;
}

function placeCaretAtIndex(block, index) {
  const p = textPoint(block, index);
  const r = document.createRange();
  r.setStart(p.node, p.offset);
  r.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

/** 刚自动变完就按 ⌘Z：退回字面文本。成功返回 true，否则交给普通撤销 */
function undoAutoFormat() {
  const rec = autoFormat;
  autoFormat = null;
  if (!rec || !rec.el || !rec.el.isConnected) return false;

  // 变换后的状态如果已经进了历史，先把它丢掉，免得再按一次 ⌘Z 又变回去
  clearTimeout(historyTimer);
  const cur = historyStates[historyIndex];
  if (historyIndex > 0 && cur && canonMarkdown(cur.value) === canonMarkdown(serializeRich())) {
    historyStates.splice(historyIndex);
    historyIndex -= 1;
    updateHistoryButtons();
  }

  if (rec.type === "inline") {
    const text = document.createTextNode(rec.literal);
    rec.el.replaceWith(text);
    if (rec.zwsp && rec.zwsp.isConnected && rec.zwsp.nodeValue === ZWSP) rec.zwsp.remove();
    const r = document.createRange();
    r.setStart(text, text.nodeValue.length);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    syncFromRich();
    return true;
  }

  const el = rec.el;
  let host = null;
  switch (rec.key) {
    case "todo-li":
      el.removeAttribute("data-checked");
      el.innerHTML = rec.clone.innerHTML;
      placeCaretAtIndex(el, rec.caret);
      syncFromRich();
      return true;
    case "ul":
    case "ol":
    case "todo":
      host = liftListItem(el);
      break;
    case "quote":
      host = el.parentElement && el.parentElement.tagName === "BLOCKQUOTE" ? el.parentElement : el;
      break;
    case "code":
      host = el.closest("pre") || el;
      break;
    case "table":
      host = el.closest("table") || el;
      break;
    case "hr": {
      const hr = el.previousElementSibling;
      if (hr && hr.tagName === "HR") hr.remove();
      host = el;
      break;
    }
    default:
      host = el;
  }
  host.replaceWith(rec.clone);
  placeCaretAtIndex(rec.clone, rec.caret);
  syncFromRich();
  return true;
}

/* ---------------- 块级 ---------------- */

/** 把段落开头的 [0, cut) 删掉，再把整块变成 spec.key 对应的类型 */
function convertBlock(block, cut, spec) {
  commitHistory();
  const clone = block.cloneNode(true);
  textRange(block, 0, cut).deleteContents();
  if (isBlankBlock(block)) block.innerHTML = "<br>";
  const el = turnInto(block, spec.key, spec);
  if (el && el.nodeType === Node.ELEMENT_NODE && !["hr", "code", "table"].includes(spec.key)) placeCaretStart(el);
  if (el) rememberAutoFormat({ type: "block", key: spec.key, el, clone, caret: cut });
  syncFromRich();
}

/** 空格 / 立即触发的块级写法 */
function applyBlockShortcut(e) {
  if (!e || e.inputType !== "insertText" || !e.data) return false;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const block = blockOf(sel.anchorNode);
  if (!block) return false;
  const caret = caretIndexIn(block);
  if (caret < 1 || caret > 24) return false;
  const text = block.textContent;
  const head = text.slice(0, caret);

  // 列表项开头打 [ ] / [x]：普通列表项变待办（"- [ ] " 就是这么来的）
  if (block.tagName === "LI") {
    const m = head.match(/^\[([ xX]?)\]\s$/);
    if (!m || block.parentElement.tagName !== "UL" || block.hasAttribute("data-checked")) return false;
    commitHistory();
    const clone = block.cloneNode(true);
    textRange(block, 0, caret).deleteContents();
    if (isBlankBlock(block)) block.innerHTML = "<br>";
    block.setAttribute("data-checked", /x/i.test(m[1]) ? "true" : "false");
    placeCaretStart(block);
    rememberAutoFormat({ type: "block", key: "todo-li", el: block, clone, caret });
    syncFromRich();
    return true;
  }

  if (block.tagName !== "P" || block.parentElement !== els.wysiwyg) return false;
  let spec = null;
  if (/\s$/.test(head)) {
    for (const rule of SPACE_RULES) {
      const m = head.match(rule.re);
      if (m) {
        spec = rule.spec(m);
        break;
      }
    }
  } else if (head === "---" && text.length === caret) {
    spec = { key: "hr" };
  }
  if (!spec) return false;
  convertBlock(block, caret, spec);
  return true;
}

/** 回车触发的块级写法：整段就是 ```js / --- / | a | b | 时 */
function applyEnterShortcut() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const block = blockOf(sel.anchorNode);
  if (!block || block.tagName !== "P" || block.parentElement !== els.wysiwyg) return false;
  const raw = block.textContent;
  if (caretIndexIn(block) !== raw.length) return false;
  const text = raw.replace(/\u200b/g, "").replace(/\u00a0/g, " ");
  for (const rule of ENTER_RULES) {
    const m = text.match(rule.re);
    if (!m) continue;
    convertBlock(block, raw.length, rule.spec(m));
    return true;
  }
  return false;
}

/* ---------------- 行内 ---------------- */

function applyInlineShortcut(e) {
  if (!e || e.inputType !== "insertText" || !e.data) return false;
  if (!INLINE_CLOSERS.includes(e.data.slice(-1))) return false;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const node = sel.anchorNode;
  const holder = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
  if (!holder || holder.closest("pre, code, a")) return false;
  const block = blockOf(node);
  if (!block) return false;
  const caret = caretIndexIn(block);
  const before = block.textContent.slice(0, caret);

  for (const rule of INLINE_RULES) {
    const m = rule.re.exec(before);
    if (!m) continue;
    const start = m.index + (rule.kind === "img" ? 0 : m[1].length);
    // 开头和收尾得在同一层（比如都在段落里），跨了别的格式就不动
    if (textPoint(block, start, true).node.parentNode !== textPoint(block, caret).node.parentNode) return false;

    commitHistory();
    const literal = before.slice(start);
    let el;
    if (rule.d) {
      // 先删收尾、再删开头，位置不会互相影响；中间的内容（可能带别的格式）原样包起来
      textRange(block, caret - rule.d, caret).deleteContents();
      textRange(block, start, start + rule.d).deleteContents();
      const r = textRange(block, start, caret - 2 * rule.d);
      el = document.createElement(rule.kind);
      el.appendChild(r.extractContents());
      r.insertNode(el);
    } else {
      const r = textRange(block, start, caret);
      r.deleteContents();
      if (rule.kind === "code") {
        el = document.createElement("code");
        el.textContent = m[2];
      } else if (rule.kind === "a") {
        el = document.createElement("a");
        el.setAttribute("href", m[3]);
        el.textContent = m[2];
      } else {
        el = document.createElement("img");
        el.setAttribute("src", m[2]);
        el.setAttribute("alt", m[1]);
      }
      r.insertNode(el);
    }
    if (rule.kind === "img") el.setAttribute("style", themeStyles(state.theme).img);
    else applyTagStyle(el);

    const z = document.createTextNode(ZWSP);
    el.after(z);
    const c = document.createRange();
    c.setStart(z, 1);
    c.collapse(true);
    sel.removeAllRanges();
    sel.addRange(c);
    zwspNode = z;
    rememberAutoFormat({ type: "inline", el, zwsp: z, literal });
    syncFromRich();
    return true;
  }
  return false;
}

/* ---------------- 块首退格：先退回普通段落（Notion / Typora） ---------------- */

function revertBlockAtStart() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  const block = blockOf(range.startContainer);
  if (!block || block.closest("table")) return false;
  const before = document.createRange();
  before.setStart(block, 0);
  before.setEnd(range.startContainer, range.startOffset);
  if (before.toString().replace(/\u200b/g, "") !== "" || before.cloneContents().querySelector("img")) return false;

  const tag = block.tagName;
  if (/^H[1-6]$/.test(tag)) {
    commitHistory();
    placeCaretStart(replaceBlockTag(block, "P"));
    return true;
  }
  if (tag === "LI") {
    commitHistory();
    const list = block.parentElement;
    if (list.parentElement && list.parentElement.tagName === "LI") outdentListItem(block);
    else placeCaretStart(liftListItem(block));
    return true;
  }
  if (tag === "PRE") {
    // 有代码时块首退格什么都不做，免得整段代码被并进上一段
    if (block.textContent.replace(/[\u200b\n]/g, "") !== "") return true;
    commitHistory();
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    applyTagStyle(p);
    block.replaceWith(p);
    placeCaretStart(p);
    return true;
  }
  const quote = block.parentElement;
  if (tag === "P" && quote && quote.tagName === "BLOCKQUOTE" && block === quote.firstElementChild) {
    commitHistory();
    quote.before(block);
    if (!quote.children.length) quote.remove();
    applyTagStyle(block);
    placeCaretStart(block);
    return true;
  }
  return false;
}

/* ---------------- 表格里的 Tab：下一格 / 上一格，最后一格再按就加一行（Typora） ---------------- */

function moveTableCell(cell, dir) {
  const table = cell.closest("table");
  const cells = [...table.querySelectorAll("th, td")];
  const i = cells.indexOf(cell) + dir;
  if (i < 0) return;
  if (i >= cells.length) {
    commitHistory();
    const row = document.createElement("tr");
    [...cell.closest("tr").children].forEach(() => {
      const td = document.createElement("td");
      td.innerHTML = "<br>";
      applyTagStyle(td);
      row.appendChild(td);
    });
    let body = table.querySelector("tbody");
    if (!body) {
      body = document.createElement("tbody");
      table.appendChild(body);
    }
    body.appendChild(row);
    placeCaretStart(row.firstElementChild);
    syncFromRich();
    return;
  }
  placeCaretEnd(cells[i]);
}

/* ---------------- 列表缩进：Tab / Shift+Tab ---------------- */

function indentListItem(li) {
  const prev = li.previousElementSibling;
  if (!prev || prev.tagName !== "LI") return false;
  const caret = caretIndexIn(li);
  const tag = li.parentElement.tagName;
  let sub = prev.lastElementChild;
  if (!sub || sub.tagName !== tag) {
    sub = document.createElement(tag);
    applyTagStyle(sub);
    prev.appendChild(sub);
  }
  sub.appendChild(li);
  placeCaretAtIndex(li, Math.max(0, caret));
  return true;
}

function outdentListItem(li) {
  const list = li.parentElement;
  const parentLi = list && list.parentElement;
  if (!parentLi || parentLi.tagName !== "LI") return false;
  const caret = caretIndexIn(li);
  // 后面的兄弟跟着它，变成它的子项，顺序不乱
  const rest = [];
  for (let n = li.nextElementSibling; n; n = n.nextElementSibling) rest.push(n);
  if (rest.length) {
    const sub = list.cloneNode(false);
    rest.forEach((n) => sub.appendChild(n));
    li.appendChild(sub);
  }
  parentLi.after(li);
  if (!list.children.length) list.remove();
  placeCaretAtIndex(li, Math.max(0, caret));
  return true;
}

/* ---------------- 富文本里的斜杠菜单 ---------------- */

function openSlashMenuRich(block, offset) {
  if (!els.slashMenu) return;
  openSlash({ rich: true, block, offset });
}

/** 刚敲下的是不是斜杠：和 Notion 一样，只认块首或空格后面的 "/"（"abc/"、"你好/" 不弹） */
function maybeOpenSlashRich() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const block = blockOf(sel.anchorNode);
  if (!block || block.closest("pre, table")) return false;
  const caret = caretIndexIn(block);
  if (caret < 1) return false;
  const text = block.textContent;
  if (text[caret - 1] !== "/") return false;
  if (caret > 1 && !/\s/.test(text[caret - 2])) return false;
  openSlashMenuRich(block, caret - 1);
  return true;
}

function updateSlashQueryRich() {
  const block = slash.block;
  const sel = window.getSelection();
  if (!block || !block.isConnected || !sel || !sel.rangeCount || !sel.isCollapsed) return closeSlash();
  const caret = caretIndexIn(block);
  const text = block.textContent;
  if (caret <= slash.offset || text[slash.offset] !== "/") return closeSlash();
  setSlashQuery(text.slice(slash.offset + 1, caret));
}

/** 光标挪出 "/xxx" 这段（点到别处、左右键离开）就收起 */
function checkSlashCaretRich() {
  if (!slash.open || !slash.rich || slash.composing) return;
  const block = slash.block;
  const sel = window.getSelection();
  if (!block || !block.isConnected || !sel || !sel.rangeCount || !sel.isCollapsed) return closeSlash();
  const caret = caretIndexIn(block);
  if (caret !== slash.offset + 1 + slash.query.length) closeSlash();
}

function insertLinkAtCaret() {
  openLinkDialog();
}

function chooseSlashRich(item) {
  const block = slash.block;
  const start = slash.offset;
  const typedEnd = start + 1 + slash.query.length;
  closeSlash();
  if (!block || !block.isConnected) return;
  commitHistory();

  // 先删掉 "/xxx"，选完以后指令本身不留在正文里
  const caret = caretIndexIn(block);
  const cut = textRange(block, start, Math.max(caret > start ? caret : typedEnd, start + 1));
  cut.deleteContents();
  const empty = isBlankBlock(block);
  if (empty) {
    block.innerHTML = "<br>";
    placeCaretStart(block);
  } else {
    cut.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(cut);
  }

  if (item.key === "link") {
    insertLinkAtCaret();
    syncFromRich();
    return;
  }

  // 「· 转换成」：整块转换，字留着
  if (item.turn) {
    turnInto(block, item.key);
    syncFromRich();
    return;
  }

  // 空块直接变成目标类型；块里还有别的字，就在下面新起一块（Notion 实测）
  const target = empty ? block : insertEmptyBlockAfter(block);
  if (item.action === "image") {
    pendingImageBlock = target;
    placeCaretStart(target);
    syncFromRich();
    els.imageInput.click();
    return;
  }
  turnInto(target, item.key);
  syncFromRich();
}

/* ---------------- 富文本事件 ---------------- */

function onRichInput(e) {
  if (!e || !e.isComposing) cleanZwsp();
  syncFromRich();
  if (slash.open && slash.rich) {
    updateSlashQueryRich();
    return;
  }
  if (e && e.isComposing) return;
  if (applyBlockShortcut(e)) return;
  if (applyInlineShortcut(e)) return;
  if (e && e.inputType && !e.inputType.startsWith("insert")) return;
  maybeOpenSlashRich();
}

function onRichCompositionStart() {
  if (slash.open && slash.rich) {
    slash.composing = true;
    updateSlashToken();
  }
}

function onRichCompositionEnd() {
  cleanZwsp();
  if (slash.open && slash.rich) {
    slash.composing = false;
    updateSlashQueryRich();
    return;
  }
  maybeOpenSlashRich();
}

function onRichKeydown(e) {
  const mod = e.metaKey || e.ctrlKey;
  const isUndo = mod && !e.shiftKey && e.key.toLowerCase() === "z";
  // 自动变换只在「紧接着」按 ⌘Z 时可以退回字面文本
  if (!isUndo && !["Shift", "Meta", "Control", "Alt", "CapsLock"].includes(e.key)) autoFormat = null;

  if (isUndo) {
    e.preventDefault();
    if (!undoAutoFormat()) undoEdit();
    return;
  }
  if (mod && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
    e.preventDefault();
    redoEdit();
    return;
  }
  if (mod && e.key.toLowerCase() === "b") {
    e.preventDefault();
    applyToolRich("bold");
    return;
  }
  if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    hideBubble();
    openLinkDialog();
    return;
  }
  if (mod && e.key.toLowerCase() === "u") {
    e.preventDefault();
    applyToolRich("underline");
    return;
  }
  if (mod && e.key.toLowerCase() === "i") {
    e.preventDefault();
    applyToolRich("italic");
    return;
  }

  // 输入法正在拼字时，方向键和回车是给候选框用的
  if (slash.open && slash.rich && !e.isComposing && e.keyCode !== 229) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveSlash(1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      moveSlash(-1);
      return;
    }
    if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !mod) {
      if (slash.items.length) {
        e.preventDefault();
        chooseSlashActive();
        return;
      }
      // 没有结果时回车照常换行
      closeSlash();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeSlash();
      return;
    }
  }

  const curBlock = (() => {
    const sel = window.getSelection();
    return sel && sel.anchorNode ? blockOf(sel.anchorNode) : null;
  })();

  // Tab / Shift+Tab：表格里跳格、列表项缩进、代码块里插两个空格；别的地方不让焦点跳走
  if (e.key === "Tab" && !mod && !e.altKey && !e.isComposing) {
    e.preventDefault();
    const cell = curBlock && curBlock.closest("td, th");
    if (cell) {
      moveTableCell(cell, e.shiftKey ? -1 : 1);
    } else if (curBlock && curBlock.tagName === "LI") {
      commitHistory();
      if (e.shiftKey ? outdentListItem(curBlock) : indentListItem(curBlock)) syncFromRich();
    } else if (curBlock && curBlock.tagName === "PRE" && !e.shiftKey) {
      document.execCommand("insertText", false, "  ");
      syncFromRich();
    }
    return;
  }

  // 代码块是最后一块时，在代码末尾按 ↓ 跳出来，下面起一个新段落（⌘Enter 留给「推送」）
  if (e.key === "ArrowDown" && !mod && !e.shiftKey && !e.isComposing && curBlock && curBlock.tagName === "PRE" && !curBlock.nextElementSibling) {
    const sel = window.getSelection();
    if (sel.isCollapsed && caretIndexIn(curBlock) >= curBlock.textContent.replace(/\n+$/, "").length) {
      e.preventDefault();
      const p = document.createElement("p");
      p.innerHTML = "<br>";
      applyTagStyle(p);
      curBlock.after(p);
      placeCaretStart(p);
      syncFromRich();
      return;
    }
  }

  if (e.key === "Enter" && !e.shiftKey && !mod && !e.isComposing) {
    if (curBlock && curBlock.closest("table")) return;
    e.preventDefault();
    if (applyEnterShortcut()) return;
    splitRichBlock();
    return;
  }

  if (e.key === "Backspace" && !e.isComposing) {
    if (revertBlockAtStart() || mergeBackward()) {
      e.preventDefault();
      syncFromRich();
    }
  }
}

function styleTree(root) {
  if (!root || root.nodeType !== Node.ELEMENT_NODE) return;
  applyTagStyle(root);
  root.querySelectorAll("*").forEach((el) => applyTagStyle(el));
}

/** 粘进来的内容像不像一段 Markdown */
function looksLikeMarkdown(text) {
  const t = String(text || "");
  if (/!\[[^\]]*\]\([^)\s]+/.test(t)) return true;
  if (/(^|\n)\s{0,3}#{1,6}\s+\S/.test(t)) return true;
  if (/(^|\n)\s*```/.test(t)) return true;
  if (/(^|\n)\s{0,3}[-*+]\s+\S/.test(t) && /(^|\n)\s{0,3}[-*+]\s+\S[\s\S]*(^|\n)\s{0,3}[-*+]\s+\S/.test(t)) return true;
  return false;
}

function insertMarkdownBlocks(text) {
  if (!isRich()) {
    insertAtCursor(text.endsWith("\n") ? text : text + "\n");
    return;
  }
  const html = editorHtmlFromMarkdown(text, state.images);
  const box = document.createElement("div");
  box.innerHTML = html;
  const nodes = [...box.childNodes].filter((n) => n.nodeType === Node.ELEMENT_NODE || (n.nodeType === Node.TEXT_NODE && n.nodeValue.trim()));
  if (!nodes.length) return;

  const sel = window.getSelection();
  const block = sel && sel.rangeCount ? blockOf(sel.anchorNode) : null;
  const target = block && block.isConnected ? block : null;
  const empty = target && !target.textContent.trim() && !target.querySelector("img");

  if (empty) {
    target.replaceWith(...nodes);
  } else if (target) {
    let ref = target;
    nodes.forEach((n) => {
      ref.after(n);
      ref = n;
    });
  } else {
    nodes.forEach((n) => els.wysiwyg.appendChild(n));
  }

  nodes.forEach((n) => styleTree(n));
  const anchor = nodes[nodes.length - 1];
  if (anchor && anchor.nodeType === Node.ELEMENT_NODE) placeCaretEnd(anchor);
  syncFromRich();
}

function onRichPaste(e) {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) return;
  const text = e.clipboardData?.getData("text/plain") || "";
  if (!text) return;
  e.preventDefault();
  if (looksLikeMarkdown(text)) {
    insertMarkdownBlocks(text);
    return;
  }
  document.execCommand("insertHTML", false, escapeHtml(text).replace(/\n/g, "<br>"));
  syncFromRich();
}

/** 点空白处：在末尾续写（Notion 的行为） */
function focusRichEnd() {
  const last = els.wysiwyg.lastElementChild;
  if (last && !last.textContent.trim() && !last.querySelector("img")) {
    els.wysiwyg.focus();
    placeCaretEnd(last);
    return;
  }
  const p = document.createElement("p");
  p.innerHTML = "<br>";
  applyTagStyle(p);
  els.wysiwyg.appendChild(p);
  els.wysiwyg.focus();
  placeCaretStart(p);
}
