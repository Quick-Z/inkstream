import { buildSegments, previewHtml, rewriteImageRefs, styleFor, applyStyles } from "./pipeline.js";
import { editorHtmlFromMarkdown, markdownFromEditor } from "./richtext.js";
// P2-1 斜杠菜单预览卡 / P2-3 静态目录 / P2-2 编辑态折叠标题
import { initSlashPreview } from "./slash-preview.js";
import { initFold, resetFolds, toggleAllFolds } from "./fold.js";
import { isJobFresh } from "../shared/job.js";
import { startPushJob } from "../shared/push-client.js";
/* @dev-only */
import { maybeAutoPush } from "./batch-autopush.js";
/* @end-dev-only */
import { createPushOptions, buildPushVariants, slimSegments } from "./push-options.js";
import { loadBodyWrap } from "../shared/body-wrap.js";
import { confirmPlatformPlans } from "./platform-editor.js";
import { getJuejinThemeId, withJuejinTheme } from "../shared/juejin-themes.js";
import * as pipelineApi from "./pipeline.js";
import { shrinkImagesForPush, checkPayloadSize } from "./push-images.js";
import { loadDoc, saveDoc, deleteDoc } from "./store.js";
import { wipedSince } from "../shared/wipe.js";
import { saveErrorText, isQuotaError } from "../shared/idb-error.js";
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
import { createPushPanel } from "./push-panel.js";
import { renderSourceBar, normalizeSource } from "./source-bar.js";
import { articleCoverPayload, renderArticleCoverBar } from "./article-cover-bar.js";
import { ENTRY_ICONS, TRASH_ICON } from "./entries.js";
import { initWordStats, updateDocStats } from "./word-stats.js";
import { initOutline } from "./outline.js";
import { initFind, openFind } from "./find.js";
import { initShortcutPanel, openShortcutPanel } from "./shortcut-panel.js";
import { initFocusMode, toggleFocusMode, isFocusMode, exitFocusMode } from "./focus-mode.js";
// P1-14 历史版本 / P2-5 最近删除 / U16 删除后可撤销
import { initVersions, openVersions, versionsOnOpen, versionsAfterSave, versionsBeforeLeave, addVersion, HISTORY_ICON } from "./versions.js";
import { moveArticleToTrash, restoreArticleFromTrash, purgeExpiredTrash, mountTrashEntry } from "./trash.js";
// UI-19：全站同一个 toast（出错时 { tone: "error" }，会多停一会儿并带 ×）
import { showUndoToast, toast } from "./delete-undo.js";
// 长文外壳：离开保护（UI-34）、保存状态（UI-25）、窄屏列表抽屉（UI-23）、跨页跳转（UI-26）、按钮进行中（UI-41）、
// 时间和兜底名（UI-51 / UI-46）。keys.js 的 platformKey / platformKeysIn 在下面和菜单键盘一起引入，这里只补 keyFor
import { initLeaveGuards } from "./leave-guard.js";
import { paintSaveState } from "./save-state.js";
import { initSidebarDrawer } from "./sidebar-drawer.js";
import { initEditorActions, syncEditorDocument } from "./editor-actions.js";
import { openAppPage } from "./nav.js";
import { registerQuickOpen } from "./quick-search.js";
import { runBusy } from "./busy.js";
import { keyFor } from "./keys.js";
import { formatWhen, titleOr } from "../shared/text.js";
import { watchaMixedGate, watchaMixedListNote } from "../shared/watcha.js";
import { initBlockOps } from "./block-ops.js";
// UI-39 主题 / 导入菜单的键盘；UI-52 快捷键按平台写（长文外壳也用这两个：要用就从这里取，别再 import 一次）
import { attachMenuKeys } from "./menu-keys.js";
import { platformKey, platformKeysIn } from "./keys.js";
import { modalOpen, overlayOpen } from "./push-dialog.js";
// P1-4 提示框 / P1-5 高亮 / P1-8 待办点击勾选 / P1-9 图片工具条与图注
import { initEditorSyntax, closeCalloutPicker, hideImageTools, clearImageSelection } from "./editor-syntax.js";
// P0-6 / P0-7 / P0-8 / P1-10：块手柄 ⋮⋮ 和 +、块菜单、拖拽移动块、文件拖入的落点
import { initBlockGutter, handleMarginMouseDown } from "./block-gutter.js";
import { initBlockMenu, closeBlockMenu } from "./block-menu.js";
// AI 写作：长文里选中文字 / 块菜单「技能 → 提升写作」，交互照 Notion 的 Improve writing
import { initAIWriter, isAIPreviewActive, cancelAIPreview } from "./ai-writer.js";
import { initTitleAI } from "./title-ai.js";
import { initTitleClear } from "./title-clear.js";
import { initWritingStart } from "./writing-start.js";
import { initTranslate } from "./translate.js";
// P1-1 块选择态 / P1-3 浮条「转换成」下拉
import { initBlockSelect, blockSelectMouseDown, resetBlockSelection, openBlockSelectionMenu } from "./block-select.js";
// P1-6 代码块增强 / P1-7 表格增强
import { initCodeTools, hideCodeTools } from "./code-tools.js";
import { initTableTools, hideHandles as hideTableHandles } from "./table-tools.js";
// 从 app.js 拆出去的编辑器模块（它们也反过来从这里取共享的状态和工具函数）
import { collectImages, handleFiles, insertImages, onDrop, onPaste } from "./import-files.js";
import { canonMarkdown, commitHistory, currentDocMarkdown, historyIndex, historyStates, historyTimer, initHistoryCaret, redoEdit, resetHistory, scheduleHistoryCommit, setHistoryBefore, setHistoryDirty, undoEdit, updateHistoryButtons } from "./edit-history.js";
import { aiLockToastAt, checkSlashCaretRich, chooseSlash, chooseSlashActive, closeSlash, handleListEnter, hideBubble, moveSlash, openCardFromBubble, openSlashMenu, openSlashMenuRich, positionSlash, setAiLockToastAt, setSlashToken, slash, slashAnchorRect, slashToken, updateBubble, updateSlashQuery } from "./slash-bubble.js";
import { applyToolRich, hideLinkPill, isBlankBlock, linkDialog, linkElementAt, linkPill, linkPillShown, linkPillTimer, openLinkDialog, scheduleHideLinkPill, scheduleShowLinkPill, turnBlock } from "./rich-commands.js";
import { cleanZwsp, clipboardApi, focusRichEnd, indentListItem, insertMarkdownBlocks, onRichCompositionEnd, onRichCompositionStart, onRichInput, onRichKeydown, onRichPaste, outdentListItem, setAutoFormat, zwspNode } from "./rich-markdown.js";

const IMAGE_MODE_KEY = "inkstream:image-ref-mode";

export function imageRefMode() {
  return localStorage.getItem(IMAGE_MODE_KEY) === "path" ? "path" : "internal";
}

const PLATFORMS = [
  { id: "wechat", name: "微信公众号", desc: "自动新建一篇公众号文章，填入后保存到草稿箱" },
  { id: "juejin", name: "稀土掘金", desc: "Markdown 编辑器，自动存草稿" },
  { id: "segmentfault", name: "思否", desc: "Markdown 编辑器，自动存草稿" },
  { id: "csdn", name: "CSDN", desc: "Markdown 编辑器，点一次保存草稿" },
  { id: "cnblogs", name: "博客园", desc: "文章编辑器，填好停在编辑页，自己点保存或发布" },
  { id: "cto51", name: "51CTO", desc: "富文本编辑器，自动存草稿" },
  { id: "zhihu", name: "知乎", desc: "富文本编辑器，自动存草稿" },
  { id: "toutiao", name: "头条号", desc: "富文本编辑器，自动存草稿" },
  { id: "smzdm", name: "什么值得买", desc: "点「发布新文章」入口仅打开编辑器，之后自动存草稿" },
  { id: "xhs_article", name: "小红书写长文", desc: "长文编辑器，填完暂存到草稿箱" },
  { id: "reddit", name: "Reddit", desc: "填好标题和正文，存进 Reddit 草稿（草稿不保存图片）" },
  { id: "watcha", name: "观猹", desc: "在「长文编辑」中按原顺序填入图文，默认停在发布前" }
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
  xhs_article: { bg: "rgba(255, 36, 66, 0.12)", ink: "#b3172f", text: "小" },
  reddit: { bg: "rgba(255, 69, 0, 0.12)", ink: "#b23a00", text: "R" },
  watcha: { bg: "rgba(139, 220, 126, 0.2)", ink: "#2f6b28", text: "观" }
};

export const els = {};
const EDITOR_MODE_KEY = "inkstream:editor-mode";

export const state = {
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
    "btn-title-ai",
    "btn-title-clear",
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
    "btn-cover",
    "btn-ai-cover",
    "btn-split-cards",
    "btn-translate",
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
        if (isJobFresh(msg.job)) pushPanel().render(msg.job);
      }
    });
  }

  restoreSelection();
  renderThemeSwitch();
  renderPlatformList();
  bindEvents();
  initTitleClear({ button: els.btnTitleClear, input: els.titleInput });
  initTitleAI({
    button: els.btnTitleAi,
    input: els.titleInput,
    getContent: () => (isRich() ? serializeRich() : state.markdown),
    setTitle: (title) => {
      els.titleInput.value = title;
      els.titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      els.titleInput.focus();
      els.titleInput.setSelectionRange(title.length, title.length);
    },
    toast
  });
  pushPanel();
  initViewModules();
  initCrossWindowSync();
  // UI-34：离开保护和图文共用一份（app/leave-guard.js）
  initLeaveGuards({ isDirty: hasUnsavedEdits, saveNow: saveBeforeLeave, flush: flushIfDirty });
  initVersionsAndTrash();

  if (localStorage.getItem("inkstream:sidebar") === "0") {
    els.workspace.classList.add("no-sidebar");
  }
  // 外壳：窄屏抽屉、侧栏搜索、「⋯ 更多」菜单、按钮提示里的快捷键
  initShell();

  applyMode();
  updateModeSwitch();

  const fresh = await bootstrapArticles();
  bootstrapped = true;
  initEditorActions({
    entry: "long",
    readDraft: () => state.currentId || hasDraft() ? {
      id: state.currentId, title: articleTitle(state),
      updatedAt: state.articles.find((item) => item.id === state.currentId)?.updatedAt
    } : null,
    flush: flushIfDirty,
    pending: () => switching || hasUnsavedEdits(),
    beforeOpen: () => { closeThemeMenu(); closeMoreMenu(); closeUploadMenu(); }
  });
  initEditorEnhancements();
  registerQuickOpen(async ({ file, id }) => {
    if (file !== "editor.html" || !id) return false;
    if (id === state.currentId) return true;
    if (!state.articles.some((a) => a.id === id)) {
      state.articles = await readIndex();
      renderSidebar();
    }
    await switchArticle(id);
    return state.currentId === id;
  });
  syncWritingStart = initWritingStart(els, {
    isRich,
    busy: () => slash.open || isAIPreviewActive(),
    edit: () => setMode("rich", { focus: false }),
    settings: () => openAppPage("settings.html", { hash: "ai" })
  });
  pushPanel().restore().catch(() => {});
  if (fresh || !hasDraft()) els.titleInput.focus();
  /* @dev-only */
  maybeAutoPush({
    kind: "article",
    docId: state.currentId,
    title: els.titleInput.value,
    platforms: PLATFORMS,
    blocked: (id) => (platformDisabled(id) ? watchaArticleGateNow().reason || "这篇暂时不能推" : ""),
    run: (ids, batchToken) => runPush({ only: ids, auto: true, batchToken })
  }).catch(() => {});
  /* @end-dev-only */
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

export function isRich() {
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
    const on = btn.dataset.mode === state.mode;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false"); // U11
    // UI-52：HTML 里写的是 Mac 记法（⌘/ 切换），Windows 上换成 Ctrl+/；重复调用不会再改
    if (btn.title) btn.title = platformKeysIn(btn.title);
  });
}

let syncWritingStart;

export function renderEditorSurface() {
  if (isRich()) renderRich();
  else {
    els.mdInput.value = state.markdown;
    syncWritingStart?.();
  }
}

export function renderRich() {
  // 切换文稿 / 撤销重绘前，先把还没处理完的 AI 预览收掉（DOM 马上就要整篇重画）
  if (isAIPreviewActive()) cancelAIPreview({ restore: false });
  resetBlockSelection(); // P1-1：整篇重绘，块选择作废（撤销后由 block-ops 按快照重新选中）
  const raw = editorHtmlFromMarkdown(state.markdown, state.images);
  els.wysiwyg.innerHTML = applyStyles(raw, state.theme) || "<p><br></p>";
  els.wysiwyg.setAttribute("style", themeStyles(state.theme).body);
  if (!els.wysiwyg.firstChild) els.wysiwyg.innerHTML = "<p><br></p>";
  els.wysiwyg.querySelectorAll("a[href]").forEach((a) => {
    if (!a.getAttribute("title")) a.setAttribute("title", "双击编辑链接");
  });
  resetFolds(); // P2-2：整篇重绘后折叠状态丢掉（只在编辑区折叠，不进存储）
  updateEmptyState();
}

export function serializeRich() {
  // AI 改写预览时 DOM 里有「划掉的旧字 + 蓝色的新字」，不能当正文序列化
  if (isAIPreviewActive()) return state.markdown;
  return markdownFromEditor(els.wysiwyg, state.images, imageRefMode());
}

let syncTimer = null;

export function syncFromRich() {
  if (!isRich()) return;
  // AI 改写还没接受 / 撤销：先别把 diff 写进 state 和存档
  if (isAIPreviewActive()) return;
  clearTimeout(syncTimer);
  state.markdown = serializeRich();
  setHistoryDirty(true);
  scheduleRender();
  autosave();
  scheduleHistoryCommit();
  updateEmptyState();
}

/* 占位提示跟着块走（Notion 的做法）：
 *   空标题 → 「标题 1…4」、空列表项 → 「列表项」、空待办 → 「待办事项」、空引用 → 「引用」，不管光标在不在都显示；
 *   空的普通段落只在光标所在的那一行显示「输入 / 插入块」，整篇只剩一个空段落时也显示。 */
const PLACEHOLDER_TEXT = "输入 / 插入块";

function placeholderFor(el, focused) {
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) return `标题 ${tag[1]}`;
  if (tag === "LI") return el.hasAttribute("data-checked") ? "待办事项" : "列表项";
  if (tag !== "P") return null;
  const parent = el.parentElement;
  if (parent && parent.tagName === "BLOCKQUOTE") {
    // 空的提示框（P1-4）提示「提示内容」，空引用提示「引用」
    if (parent.children.length === 1) return parent.hasAttribute("data-callout") ? "提示内容" : "引用";
    return focused ? PLACEHOLDER_TEXT : null;
  }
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
  syncWritingStart?.();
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

/** announce：用快捷键切的才提示一句（点「编辑 / 源码」按钮时人已经看着它了） */
function setMode(mode, { focus = true, announce = false } = {}) {
  if (mode !== "rich" && mode !== "source") return;
  if (mode === state.mode) return;

  // UI-62：切模式不再清空撤销栈。先把还没提交的输入记成一步（按旧模式取 Markdown），切完再接着记
  if (els.mdInput && historyStates.length) commitHistory();
  if (isRich()) state.markdown = serializeRich();
  else state.markdown = els.mdInput.value;

  const ratio = isRich() ? scrollRatioOf(els.wysiwyg) : scrollRatioOf(els.mdInput);

  state.mode = mode;
  localStorage.setItem(EDITOR_MODE_KEY, mode);
  hideBubble();
  closeSlash();
  closeThemeMenu();
  // 只属于编辑区的浮层（块菜单、表格手柄、图片工具条、提示框类型选择器）跟着收起，别留在源码框上面
  closeBlockMenu({ restore: false });
  hideCodeTools();
  hideTableHandles();
  hideImageTools();
  clearImageSelection();
  closeCalloutPicker();
  applyMode();
  updateModeSwitch();
  renderEditorSurface();
  render();
  keepHistoryAcrossMode();

  if (focus) caretToRatio(ratio);
  // 源码模式下把预览也带到同一进度
  if (!isRich() && els.previewScroll) {
    requestAnimationFrame(() => setScrollRatio(els.previewScroll, ratio));
  }
  if (announce) {
    // UI-62：⌘/ 一键两义，切完说一声怎么切回去
    toast(`已切到${isRich() ? "编辑" : "源码"} · ${platformKey("⌘/")} 切回`);
  }
}

/**
 * UI-62：切模式后接着用原来的撤销栈。快照存的是 Markdown，applyHistory 按当前模式渲染，跨模式撤销也成立。
 * 源码 → 编辑时富文本重新序列化可能规整掉一些写法（* → -、空行）：把栈顶换成规整后的文本，
 * 否则下一次提交会多出一步「什么都没变」的撤销。光标记录按模式区分，对不上时 applyHistory 自己兜底。
 */
function keepHistoryAcrossMode() {
  clearTimeout(historyTimer);
  const cur = historyStates[historyIndex];
  if (!cur) return resetHistory();
  const value = currentDocMarkdown();
  if (canonMarkdown(cur.value) !== canonMarkdown(value)) {
    historyStates[historyIndex] = { ...cur, value, mode: state.mode };
  }
  setHistoryDirty(false);
  setHistoryBefore(null);
  updateHistoryButtons();
}

/* ---------------- 块的定位与光标 ---------------- */

export function blockOf(node) {
  // 只认编辑区里的块：标题框有焦点时选区在工具条里，不能把工具条当成块（R15）
  if (!node || !els.wysiwyg || !els.wysiwyg.contains(node)) return null;
  let el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  while (el && el !== els.wysiwyg) {
    if (el.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return null;
}

export const ZWSP_RE = new RegExp(String.fromCharCode(0x200b), "g");

/** 松散列表（li > p）里，列表项第一段的 P 当成列表项本身：回车拆项、行首退格降级都按列表项走 */
export function listItemHostOf(block) {
  if (!block || !/^(P|DIV)$/.test(block.tagName)) return block;
  const li = block.parentElement;
  if (!li || li.tagName !== "LI") return block;
  for (let n = li.firstChild; n && n !== block; n = n.nextSibling) {
    if (n.nodeType === Node.ELEMENT_NODE || (n.nodeType === Node.TEXT_NODE && n.nodeValue.replace(ZWSP_RE, "").trim())) {
      return block;
    }
  }
  return li;
}

/* ---------------- 整块插入的落点（R15 / P0-2） ---------------- */

// 最后一次落在编辑区里的光标块：标题框、弹窗有焦点时插图，就插在这附近
let lastRichBlock = null;

document.addEventListener("selectionchange", () => {
  if (!els.wysiwyg) return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const block = richCaretBlock(sel.anchorNode, sel.anchorOffset);
  if (block) lastRichBlock = block;
});

/** 光标所在的编辑区块；光标落在编辑区根上（块与块之间）时取旁边那一块；不在编辑区返回 null */
function richCaretBlock(node, offset = 0) {
  const root = els.wysiwyg;
  if (!root || !node) return null;
  if (node === root) {
    const kids = root.childNodes;
    const near = kids[Math.max(0, offset - 1)] || kids[offset] || null;
    return near && near.nodeType === Node.ELEMENT_NODE ? near : null;
  }
  // 光标落在列表、表格这类容器本身上（不在任何块里）：取它在顶层的那一块
  return blockOf(node) || (root.contains(node) ? topLevelBlock(node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement) : null);
}

/** 块在编辑区顶层的祖先：列表项 → 整个列表，单元格 → 整张表，引用里的段落 → 整个引用 */
export function topLevelBlock(el) {
  const root = els.wysiwyg;
  let cur = el;
  while (cur && cur.parentElement && cur.parentElement !== root) cur = cur.parentElement;
  return cur && cur.parentElement === root ? cur : null;
}

/**
 * 整块内容（图片、粘贴的 Markdown）的落点：只在 #wysiwyg 里找光标块，再取它的顶层祖先，
 * 和 pipeline 只拆顶层图片段的规则一致。光标不在编辑区（标题框、弹窗）时用最后一次在编辑区里的光标块。
 * 返回 { block: 光标块, top: 顶层块 }；都没有返回 null（接到文末）。
 */
export function insertionAnchor(node, offset = 0) {
  let block = richCaretBlock(node, offset);
  if (!block && lastRichBlock && lastRichBlock.isConnected && els.wysiwyg.contains(lastRichBlock)) block = lastRichBlock;
  const top = block ? topLevelBlock(block) : null;
  return top ? { block, top } : null;
}

/**
 * 把整块节点放到落点旁边（R15）：
 *   - 光标在顶层的空段落 / 空标题里：replaceBlank 时替换掉它，否则放在它前面（光标留在它里面接着写）
 *   - 光标在列表项、表格、引用里：放到最外层容器后面；光标所在的空列表项 / 空段落顺手删掉
 *   - 没有落点：接到文末（文末是空段落时放在它前面）
 * 返回 { blank: 留给光标的那个空块（没有为 null）, atEnd: 是不是因为没有落点才接到文末 }
 */
export function placeBlocksAt(nodes, anchor, { replaceBlank = false } = {}) {
  const root = els.wysiwyg;
  let ref = null;
  let blank = null;
  let atEnd = false;
  const blankHost = (el) => /^(P|H[1-6]|DIV)$/.test(el.tagName) && isBlankBlock(el);

  if (anchor && anchor.top.isConnected) {
    const { block, top } = anchor;
    if (block === top && blankHost(top)) {
      if (replaceBlank) {
        ref = top.nextSibling;
        top.remove();
      } else {
        ref = top;
        blank = top;
      }
    } else {
      ref = top.nextSibling;
      // 只收拾空列表项、列表项 / 引用里的空段落；表格的空单元格不能动
      const parentTag = block.parentElement ? block.parentElement.tagName : "";
      const tidy =
        block.tagName === "LI" || (/^(P|DIV)$/.test(block.tagName) && (parentTag === "LI" || parentTag === "BLOCKQUOTE"));
      if (tidy && block !== top && block.isConnected && !block.closest("table") && isBlankBlock(block) && !block.querySelector("ul, ol")) {
        // 删掉光标所在的空项；容器跟着空了也一起删（列表只剩这一项时整个列表删掉）
        let el = block;
        while (el && el !== root) {
          const parent = el.parentElement;
          el.remove();
          if (el === top || !parent || parent === root) break;
          if (parent.children.length || parent.textContent.replace(ZWSP_RE, "").trim()) break;
          el = parent;
        }
      }
    }
  } else {
    atEnd = true;
    const last = root.lastElementChild;
    if (last && last.tagName === "P" && isBlankBlock(last)) {
      ref = last;
      blank = last;
    }
  }
  if (ref && ref.parentNode !== root) ref = null;
  nodes.forEach((n) => root.insertBefore(n, ref));
  return { blank, atEnd };
}

/** 图片插入后光标落到图片下面一段；下面不是文字段落就补一个空段落（空段落不进 Markdown） */
export function placeCaretBelow(el) {
  let next = el.nextElementSibling;
  if (!next || !/^(P|H[1-6])$/.test(next.tagName) || next.querySelector("img")) {
    next = document.createElement("p");
    next.innerHTML = "<br>";
    applyTagStyle(next);
    el.after(next);
  }
  els.wysiwyg.focus();
  placeCaretStart(next);
}

export function placeCaretStart(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

export function placeCaretEnd(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

export function applyTagStyle(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
  const inPre = el.parentElement && el.parentElement.tagName === "PRE";
  // 传 el：提示框按类型上底色、待办去掉项目符号（themes.js 的 styleFor 认 data-callout / data-checked）
  const style = styleFor(el.tagName, state.theme, { inPre, el });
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
export function currentDocSource() {
  const single = normalizeSource(state.meta?.source);
  if (single) return single;
  const sources = state.meta?.sources;
  if (!Array.isArray(sources) || !sources.length) return null;
  return { author: `素材库的 ${sources.length} 条素材`, sources };
}

function renderDocCover() {
  renderArticleCoverBar(document.getElementById("article-cover-bar"), state.meta?.cover || "", {
    onReplace: () => openArticleCover(),
    onAiCover: () => openArticleAiCover(),
    onClear: () => clearArticleCover()
  });
}

async function clearArticleCover() {
  if (!state.meta?.cover) return;
  const nextMeta = { ...state.meta };
  delete nextMeta.cover;
  state.meta = nextMeta;
  renderDocCover();
  autosave(true);
  await flushIfDirty();
  toast("已清除文章封面");
}

function renderDocSource() {
  renderSourceBar(document.getElementById("source-bar"), currentDocSource());
  renderDocCover();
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

function newArticleId() {
  return "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function articleTitle(a) {
  return titleOr(a && a.title, "article");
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

/** 返回 true：是从工具栏弹窗「写长文」（?new=1）进来的，调用方把光标放进标题框（UI-35） */
async function bootstrapArticles() {
  await migrateLegacy();
  state.articles = (await loadDoc(INDEX_KEY).catch(() => null)) || [];
  const params = new URLSearchParams(location.search);
  const wantsNew = params.get("new") === "1";
  // UI-35：?new=1 读完就从地址栏去掉（和图文一样），写过内容后刷新、Chrome 重启恢复标签时不会再建一篇空白稿
  if (wantsNew) {
    params.delete("new");
    const qs = params.toString();
    history.replaceState(history.state, "", location.pathname + (qs ? `?${qs}` : "") + location.hash);
  }
  if (!state.articles.length) {
    // 默认不建空白稿；弹窗的「写长文」也只给一张空白稿，第一次输入才落库（ensureCurrentArticle）
    showEmptyArticle(wantsNew ? "新长文" : undefined);
    return wantsNew;
  }
  const last = localStorage.getItem("inkstream:last-article");
  // 从首页的「最近」进来时带 ?doc=<id>，优先打开这一篇
  const wanted = new URLSearchParams(location.search).get("doc");
  const target =
    (wanted && state.articles.find((a) => a.id === wanted)) ||
    state.articles.find((a) => a.id === last) ||
    state.articles[0];

  // 弹窗的「写长文」带 ?new=1：手头这篇已经是空的就直接用，别再堆一篇空白；
  // 否则给一张空白稿（列表照旧），第一次输入才落库——只是点开看一眼不会多出一篇「未命名文稿」（UI-35）
  if (wantsNew) {
    const doc = await loadDoc(ARTICLE_PREFIX + target.id).catch(() => null);
    const images = (await loadDoc(IMAGES_PREFIX + target.id).catch(() => null)) || [];
    const blank =
      !String((doc && doc.title) || "").trim() &&
      !String((doc && doc.markdown) || "").trim() &&
      !images.length;
    if (!blank) {
      showEmptyArticle("新长文", { keepList: true });
      return true;
    }
  }

  await openArticle(target.id, { flush: false });
  return wantsNew;
}

async function openArticle(id, { flush = true } = {}) {
  if (!id || id === state.currentId) return;
  if (flush) await flushSave();
  // P1-14：离开上一篇之前，这次打开后改过就记一个版本（不等它写完）
  if (state.currentId) {
    versionsBeforeLeave(state.currentId, { title: state.title, markdown: state.markdown }, "switch");
  }
  const doc = await loadDoc(ARTICLE_PREFIX + id).catch(() => null);
  const images = (await loadDoc(IMAGES_PREFIX + id).catch(() => null)) || [];
  // 旧文稿里的本地图片路径，统一迁成 inkstream-img:<id>
  const migrated = rewriteImageRefs(doc ? doc.markdown || "" : "", images, imageRefMode());
  state.currentId = id;
  syncEditorDocument(id);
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
  // UI-25：打开时和图文一样写「已打开」（绿点）
  if (doc) setSaveState("opened");
  else setSaveState("idle", "新长文", { hint: "" });
  localStorage.setItem("inkstream:last-article", id);
  renderSidebar();
  resetHistory();
  // P1-14：记下「打开时的样子」，第一次改动保存时先把它存成一个版本
  versionsOnOpen(id, { title: state.title, markdown: state.markdown });
  if (migrated.matched > 0) doSave(false);
}

export async function createArticle(data = {}, { silent = false } = {}) {
  // R6：新建、导入另开一篇之前，先把手头这篇最后几秒的改动落盘
  // 第一次输入还没有编号时也可能马上导入另一篇。清空后的空白稿不落库。
  if (state.currentId || hasDraft()) await flushIfDirty();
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
    await flushIfDirty();
    if (hasUnsavedEdits()) return;
    await openArticle(id, { flush: false });
  } finally {
    switching = false;
  }
  // 窄屏抽屉选完一篇就收起（UI-23：连遮罩一起，焦点还给打开前的位置）
  if (sidebarDrawer) sidebarDrawer.close();
  else els.workspace.classList.remove("sidebar-open");
}

/**
 * 删除 = 移到「最近删除」（P2-5 / U16）：不再弹确认，正文、图片、历史版本原样留着，
 * 底部提示带「撤销」保留 5 秒；30 天内可以在文稿列表底部的「最近删除」里恢复。
 * 各平台短标题（S4）等到彻底删除时再清（trash.js 的 purgeArticles）。
 */
async function deleteArticle(id) {
  const item = state.articles.find((a) => a.id === id);
  if (!item) return;
  const wasCurrent = state.currentId === id;
  // UI-37：删掉当前这篇后打开相邻的下一篇（没有就上一篇），别跳回第一篇
  const at = state.articles.findIndex((a) => a.id === id);
  const neighbor = state.articles[at + 1] || state.articles[at - 1] || null;
  if (wasCurrent) {
    // 最后几秒的改动先落盘，回收站里的才是最新的（没改动就不写，免得刷新 updatedAt）
    await flushIfDirty();
    clearTimeout(saveTimer);
    versionsBeforeLeave(id, { title: state.title, markdown: state.markdown }, "switch");
  }
  let res;
  try {
    res = await moveArticleToTrash(id, item);
  } catch (e) {
    toast(isQuotaError(e) ? "磁盘空间不足，没能删除，先到设置里清理一些不用的内容再试" : "删除失败，请再试一次", { tone: "error" });
    return;
  }
  state.articles = res.articles;
  syncSend({ type: "deleted", id, articles: state.articles });
  if (state.currentId === id) {
    const next = state.articles.find((a) => a.id === (neighbor && neighbor.id)) || state.articles[0];
    state.currentId = null;
    if (next) await openArticle(next.id, { flush: false });
    else showEmptyArticle();
  } else if (!state.articles.length) {
    showEmptyArticle();
  }
  renderSidebar();
  showUndoToast(`已把《${articleTitle(item)}》移到最近删除`, {
    onUndo: async () => {
      const back = await restoreArticleFromTrash(id, { place: "original" });
      state.articles = back.articles;
      renderSidebar();
      if (!back.entry) {
        toast("这篇已经不在最近删除里了");
        return;
      }
      if (wasCurrent) await switchArticle(id);
      toast(`已恢复《${articleTitle(back.entry)}》`, { tone: "success" });
    }
  });
}

/** 历史版本 / 最近删除的接线（P1-14 / P2-5） */
function initVersionsAndTrash() {
  initVersions({
    getId: () => state.currentId,
    getDoc: () => ({
      id: state.currentId,
      title: state.title,
      markdown: els.mdInput ? currentDocMarkdown() : state.markdown
    }),
    applyVersion: ({ title, markdown }) => {
      commitHistory();
      state.title = title;
      els.titleInput.value = title;
      state.markdown = markdown;
      renderEditorSurface();
      render();
      autosave(true);
      commitHistory();
    },
    renderPreview: (markdown) => ({
      html: applyStyles(editorHtmlFromMarkdown(markdown, state.images), state.theme),
      style: themeStyles(state.theme).body
    }),
    toast,
    saveStateEl: els.saveState
  });
  mountTrashEntry(els.sidebar, {
    onRestored: async (entry, articles) => {
      if (Array.isArray(articles)) state.articles = articles;
      renderSidebar();
      if (entry && entry.id) await switchArticle(entry.id);
    }
  });
  // 超过 30 天的在打开编辑器时彻底删除
  purgeExpiredTrash().catch(() => {});
}

/* ---------------- 多窗口同步 ---------------- */

/** 归一化：只比内容，差不多的空白不算差异（和 versions.js 的 canon 同一口径） */
function canonDoc(s) {
  return String(s || "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 本地刚保存的那一版，是不是已经被远端覆盖了。
 * 成立条件：同一篇、15 秒内保存过、存储里的内容和我存的不一样。
 */
function overwrittenSinceLastSave(id, doc) {
  const mine = lastSavedSnapshot;
  if (!mine || mine.id !== id) return null;
  if (Date.now() - mine.at > OVERWRITE_WARN_MS) return null;
  const theirs = canonDoc(doc && doc.markdown);
  const mineMd = canonDoc(mine.markdown);
  if (!mineMd || theirs === mineMd) return null;
  // 远端那一版里还带着我这段：说明另一个窗口是在我的基础上接着改的，没丢东西
  if (theirs.includes(mineMd)) return null;
  lastSavedSnapshot = null;
  return mine;
}

async function adoptRemoteDoc(id) {
  if (state.currentId !== id || docDirty || saving || switching) return;
  const doc = await loadDoc(ARTICLE_PREFIX + id).catch(() => null);
  if (!doc || state.currentId !== id || docDirty) return;
  const images = (await loadDoc(IMAGES_PREFIX + id).catch(() => null)) || [];
  if (state.currentId !== id || docDirty) return;

  // A：自己刚存进去的那一版被别的窗口盖掉了 —— 先把它记进历史版本，别让用户白写
  const lost = overwrittenSinceLastSave(id, doc);
  if (lost) {
    addVersion(id, {
      title: lost.title,
      markdown: lost.markdown,
      chars: lost.markdown.replace(/\s+/g, "").length,
      reason: "conflict"
    }).catch(() => {});
    toast("另一个窗口保存的版本盖掉了你刚才的保存；你这版已经记进历史版本，可以从中找回", { tone: "error" });
  }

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
  setSaveState("saved", "已同步其他窗口");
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
      if (msg.scope === "articles" || msg.scope === "all") showEmptyArticle("已清空");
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
      else showEmptyArticle();
    }
  });
}

/* ---------------- 外壳：列表抽屉、侧栏搜索、「⋯ 更多」、按钮上的快捷键 ---------------- */

/** 窄屏列表抽屉（UI-23，app/sidebar-drawer.js）；initShell 里建 */
let sidebarDrawer = null;

function toggleSidebar() {
  // ≤1080px：开 / 关抽屉（遮罩、Esc、焦点归还都在 sidebar-drawer.js 里）
  if (sidebarDrawer && sidebarDrawer.toggle()) return;
  if (!sidebarDrawer && window.innerWidth <= 1080) {
    els.workspace.classList.toggle("sidebar-open");
    return;
  }
  const hidden = els.workspace.classList.toggle("no-sidebar");
  localStorage.setItem("inkstream:sidebar", hidden ? "0" : "1");
}

function initShell() {
  els.docMeta = document.querySelector(".topbar .doc-meta");
  sidebarDrawer = initSidebarDrawer({ workspace: els.workspace, sidebar: els.sidebar, toggle: els.btnToggleSidebar });
  initSidebarSearch();
  initMoreMenu();
  // UI-32 / UI-52：静态 HTML 的提示写的是 Mac 记法（⌘\、⌘Enter），Windows 上换成 Ctrl+…（重复调用不会再改）
  document.querySelectorAll(".topbar [title], #toolbar-controls [title]").forEach((el) => {
    if (/[⌘⌥⇧]/.test(el.title)) el.title = platformKeysIn(el.title);
  });
}

/* UI-28：侧栏按标题搜，和采集库的搜索框同一个做法（输入 120ms 后过滤，Esc 清空，↓ 进列表） */
let articleQuery = "";

function initSidebarSearch() {
  const input = document.getElementById("article-search");
  if (!input) return;
  els.articleSearch = input;
  els.articleSearchBox = document.getElementById("article-search-box");
  let timer = null;
  const apply = (value) => {
    clearTimeout(timer);
    articleQuery = value;
    renderSidebar();
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => apply(input.value), 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" && input.value) {
      // 先清空；再按一次 Esc 才轮到抽屉收起
      e.preventDefault();
      input.value = "";
      apply("");
    } else if (e.key === "ArrowDown") {
      const first = els.articleList && els.articleList.querySelector(".article-item");
      if (first) {
        e.preventDefault();
        if (articleQuery !== input.value) apply(input.value);
        (els.articleList.querySelector(".article-item") || first).focus();
      }
    }
  });
}

/* ---------------- 编辑器命令（C1 / UI-66）：斜杠菜单、「⋯ 更多」共用 ---------------- */

export const EDITOR_COMMANDS = new Set(["find", "replace", "focus", "versions", "fold-all", "shortcuts"]);

/** 认得的命令执行后返回 true（斜杠菜单的 action id：find / replace / focus / versions / fold-all / shortcuts） */
export function runEditorCommand(action) {
  if (!EDITOR_COMMANDS.has(action)) return false;
  if (action === "find" || action === "replace") openFind({ replace: action === "replace" });
  else if (action === "focus") toggleFocusMode();
  else if (action === "versions") openVersions();
  else if (action === "fold-all") toggleAllFolds();
  else if (action === "shortcuts") openShortcutPanel();
  return true;
}

let moreMenuKeys = null;

function initMoreMenu() {
  els.btnMore = document.getElementById("btn-more");
  els.moreMenu = document.getElementById("more-menu");
  if (!els.btnMore || !els.moreMenu) return;
  // 每条右边写快捷键（UI-52：Mac ⌘⌥⇧，Windows Ctrl / Alt / Shift；替换在 Windows 上是 Ctrl+H）
  els.moreMenu.querySelectorAll(".menu-item[data-cmd]").forEach((item) => {
    const kbd = item.querySelector(".menu-kbd");
    const key = item.dataset.key ? keyFor(item.dataset.key, item.dataset.keyWin) : "";
    if (kbd) kbd.textContent = key;
    item.addEventListener("click", () => {
      const cmd = item.dataset.cmd;
      closeMoreMenu();
      runEditorCommand(cmd);
      // 命令没把焦点带走（折叠、专注模式藏起了按钮）：放回按钮，按钮看不见了就回编辑区
      requestAnimationFrame(() => {
        const a = document.activeElement;
        if (a && a !== document.body && a.getClientRects().length) return;
        if (els.btnMore.getClientRects().length) els.btnMore.focus();
        else (isRich() ? els.wysiwyg : els.mdInput).focus();
      });
    });
  });
  els.btnMore.addEventListener("click", (e) => {
    e.stopPropagation();
    if (els.moreMenu.classList.contains("hidden")) openMoreMenu();
    else closeMoreMenu();
  });
  document.addEventListener("click", (e) => {
    if (els.moreMenu.classList.contains("hidden")) return;
    if (e.target.closest && e.target.closest(".more-wrap")) return;
    closeMoreMenu();
  });
  window.addEventListener("resize", closeMoreMenu);
}

function openMoreMenu() {
  // 同一时间只开一个下拉
  closeThemeMenu();
  closeUploadMenu();
  els.moreMenu.classList.remove("hidden");
  els.btnMore.classList.add("menu-open");
  els.btnMore.setAttribute("aria-expanded", "true");
  // UI-39：↑↓ / Home / End / Enter / Esc / Tab 和别的下拉一样（app/menu-keys.js）
  moreMenuKeys = attachMenuKeys(els.moreMenu, { onClose: closeMoreMenu, returnFocus: els.btnMore, focusFirst: "first" });
}

function closeMoreMenu() {
  if (!els.moreMenu || els.moreMenu.classList.contains("hidden")) return;
  els.moreMenu.classList.add("hidden");
  els.btnMore.classList.remove("menu-open");
  els.btnMore.setAttribute("aria-expanded", "false");
  if (moreMenuKeys) {
    moreMenuKeys();
    moreMenuKeys = null;
  }
}

/* ---------------- 视图模块：字数、大纲、查找、快捷键面板、专注模式 ---------------- */

export const IS_MAC_KEYS = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");

function initViewModules() {
  const card = document.querySelector(".editor-card");
  initWordStats({
    wordsEl: els.statWords,
    readEl: document.getElementById("stat-read"),
    rich: els.wysiwyg,
    textarea: els.mdInput,
    isRich
  });
  if (card) {
    initOutline({
      card,
      rich: els.wysiwyg,
      textarea: els.mdInput,
      isRich,
      // P2-6：源码模式下在大纲里拖动整节
      beforeChange: () => commitHistory(),
      afterSourceChange: () => {
        state.markdown = els.mdInput.value;
        scheduleRender();
        autosave();
        commitHistory();
      }
    });
    initFind({
      card,
      rich: els.wysiwyg,
      textarea: els.mdInput,
      title: els.titleInput,
      isRich,
      beforeChange: () => commitHistory(),
      afterRichChange: () => {
        syncFromRich();
        commitHistory();
      },
      afterSourceChange: () => {
        state.markdown = els.mdInput.value;
        scheduleRender();
        autosave();
        commitHistory();
      }
    });
    initShortcutPanel({ card });
  }
  initFocusMode({ rich: els.wysiwyg, textarea: els.mdInput, isRich, topbar: document.querySelector(".topbar") });
}

/** ⌘F 只在焦点在编辑卡里（正文、源码、标题、查找条）或页面空着时接管，其它地方留给浏览器 */
function findAllowed() {
  if (!els.pushModal.classList.contains("hidden")) return false;
  const a = document.activeElement;
  if (!a || a === document.body) return true;
  return !!(a.closest && a.closest(".editor-card"));
}

/** 全局快捷键里「视图」这一组；处理了返回 true。带 ⌥ 的组合按 e.code 判断（⌥ 会改写 e.key） */
function onViewKeydown(e) {
  if (e.isComposing || e.keyCode === 229) return false;
  // 只认平台主键，另一个修饰键按着时不接管（Mac 上 ⌃⌘F 是浏览器全屏）
  const mod = IS_MAC_KEYS ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod) return false;
  // ⌘F 查找；⌘⌥F（Windows：Ctrl+H）查找并替换
  const key = String(e.key || "").toLowerCase();
  const isReplace = IS_MAC_KEYS ? e.code === "KeyF" && e.altKey : key === "h" && !e.altKey;
  const isFind = key === "f" && !e.altKey;
  if ((isFind || isReplace) && !e.shiftKey && findAllowed()) {
    e.preventDefault();
    openFind({ replace: isReplace });
    return true;
  }
  // ⌘⌥/（Windows：Ctrl+Alt+/）快捷键面板
  if (e.code === "Slash" && e.altKey && !e.shiftKey) {
    e.preventDefault();
    openShortcutPanel();
    return true;
  }
  // P2-2：⌘⌥T（Windows：Ctrl+Alt+T）展开 / 收起全部折叠的标题（只在编辑区）
  if (e.code === "KeyT" && e.altKey && !e.shiftKey) {
    e.preventDefault();
    toggleAllFolds();
    return true;
  }
  // ⌘\ 文稿列表；⌘⇧\ 专注模式（专注模式下 ⌘\ 也是退出）
  if ((e.code === "Backslash" || e.key === "\\" || e.key === "|") && !e.altKey) {
    e.preventDefault();
    if (e.shiftKey) toggleFocusMode();
    else if (isFocusMode()) exitFocusMode();
    else toggleSidebar();
    return true;
  }
  return false;
}

async function newArticle() {
  if (!state.currentId || hasDraft()) {
    await flushIfDirty();
    if (hasUnsavedEdits()) return;
    await createArticle({});
  }
  els.titleInput.focus();
}

function renderSidebar() {
  if (!els.articleList) return;
  els.articleList.innerHTML = "";
  const query = articleQuery.trim().toLowerCase();
  // 一篇都没有时搜索框没用，先藏起来（搜着的时候别藏，不然删到 0 篇就清不掉了）
  if (els.articleSearchBox) els.articleSearchBox.hidden = !state.articles.length && !query;
  if (!state.articles.length) {
    const li = document.createElement("li");
    li.className = "article-empty";
    li.textContent = "还没有长文";
    els.articleList.appendChild(li);
    return;
  }
  // UI-28：按标题过滤（没起标题的按「未命名文稿」算）
  const rows = query ? state.articles.filter((a) => articleTitle(a).toLowerCase().includes(query)) : state.articles;
  if (!rows.length) {
    const li = document.createElement("li");
    li.className = "article-empty";
    li.textContent = `没有标题含「${articleQuery.trim()}」的长文`;
    els.articleList.appendChild(li);
    return;
  }
  for (const a of rows) {
    const li = document.createElement("li");
    li.className = "article-item" + (a.id === state.currentId ? " active" : "");
    li.title = articleTitle(a);

    // 长文没有封面，头图位放「文稿」图形，和采集库的 46px 方图同一个坑位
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
    // UI-51：今天 13:35 / 昨天 13:35 / 11 月 29 日 / 2025 年 11 月 29 日（全站同一种写法）
    m.textContent = formatWhen(a.updatedAt);
    box.append(t, m);

    const del = document.createElement("button");
    del.className = "article-del";
    del.type = "button";
    del.innerHTML = TRASH_ICON;
    del.title = "删除这篇（可以在「最近删除」里恢复）";
    del.setAttribute("aria-label", "删除这篇");
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteArticle(a.id);
    });

    // P1-14：历史版本入口（另一个入口是点顶栏的保存状态）
    const hist = document.createElement("button");
    hist.className = "article-del article-hist";
    hist.type = "button";
    hist.innerHTML = HISTORY_ICON;
    hist.title = "历史版本";
    hist.setAttribute("aria-label", "历史版本");
    hist.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (a.id !== state.currentId) await switchArticle(a.id);
      if (a.id === state.currentId) openVersions();
    });

    li.append(thumb, box, hist, del);
    li.addEventListener("click", () => switchArticle(a.id));
    els.articleList.appendChild(li);
  }
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

let renderTimer = null;
export function scheduleRender() {
  if (!isRich()) syncWritingStart?.();
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 120);
}

export function render() {
  const previewRatio = scrollRatioOf(els.previewScroll);
  const built = buildSegments(state.markdown, state.images, state.theme);
  els.previewBody.innerHTML = previewHtml(built.segments, state.theme);

  const title = state.title.trim();
  els.previewTitle.textContent = title;
  els.previewTitle.classList.toggle("show", !!title);

  // 字数按正文口径（不算 Markdown 符号、链接地址、图片），见 word-stats.js
  updateDocStats(state.markdown);
  const used = built.usedImages.length;
  els.statImages.textContent = `${used} 张图`;
  if (used < state.images.length) {
    els.statImages.textContent = `${used} / ${state.images.length} 张图`;
  }
  // UI-30 / UI-31：标签页标题跟着文稿名；还没有文稿时顶栏不显示 0 字 0 张图
  paintDocChrome();
  if (!isRich()) setScrollRatio(els.previewScroll, previewRatio);
  // 内容同步之后的统一信号：大纲、查找、专注模式等模块订阅它
  document.dispatchEvent(
    new CustomEvent("inkstream:doc-changed", { detail: { markdown: state.markdown, mode: state.mode, title: state.title } })
  );
}

function renderThemeSwitch() {
  const active = themeStyles(state.theme);
  els.themeTriggerName.textContent = active.name || "主题";
  els.themeTriggerDot.style.background = active.accent || "#37352f";
  els.themeTrigger.title = active.note ? `排版主题 · ${active.name} · ${active.note}` : `排版主题 · ${active.name}`;
  if (!els.themeMenu.classList.contains("hidden")) renderThemeMenu();
}

function renderThemeMenu() {
  // 菜单开着时被重画（别的标签页改了主题）：焦点原来在列表里，就落回当前主题，别掉到 body
  const hadFocus = els.themeMenuList.contains(document.activeElement);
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
  if (hadFocus) {
    const cur = els.themeMenuList.querySelector(".theme-option.active") || els.themeMenuList.firstElementChild;
    if (cur) cur.focus({ preventScroll: true });
  }
}

let themeMenuKeys = null; // attachMenuKeys 的 detach，菜单开着时才有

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
  // UI-39：焦点进菜单、落在当前主题上；↑↓ / Home / End / Enter / Esc / Tab，Esc 后焦点回主题按钮
  if (themeMenuKeys) themeMenuKeys();
  themeMenuKeys = attachMenuKeys(els.themeMenu, {
    onClose: closeThemeMenu,
    returnFocus: els.themeTrigger,
    focusFirst: "current"
  });
}

function closeThemeMenu() {
  // 焦点在菜单里（选中一项、窗口缩放收起）就还给主题按钮，别掉到 body；点外面关的，焦点已经跟着点击走了
  const hadFocus = els.themeMenu.contains(document.activeElement);
  els.themeMenu.classList.add("hidden");
  els.themeTrigger.classList.remove("menu-open");
  els.themeTrigger.setAttribute("aria-expanded", "false");
  if (themeMenuKeys) {
    themeMenuKeys();
    themeMenuKeys = null;
  }
  if (hadFocus) els.themeTrigger.focus({ preventScroll: true });
}

/* ------------------------------------------------------------------ */
/* 观猹（图文混排）长文门槛                                             */
/* ------------------------------------------------------------------ */

let watchaGateMemo = null;
let bootstrapped = false;

function watchaArticleMarkdown() {
  try {
    return isRich() ? serializeRich() || state.markdown : state.markdown;
  } catch (e) {
    return state.markdown || "";
  }
}

function watchaHtmlText(html) {
  const box = document.createElement("div");
  box.innerHTML = String(html || "");
  return box.textContent || "";
}

/** 观猹图文混排的正文纯文本和正文图片数（按真正会贴过去的 segments 算） */
function watchaArticleStats() {
  const md = watchaArticleMarkdown();
  const key = `${md}\u0000${state.theme}\u0000${state.images.map((img) => img.id).join(",")}`;
  if (watchaGateMemo && watchaGateMemo.key === key) return watchaGateMemo.stats;
  let text = "";
  let imageCount = 0;
  try {
    const built = pipelineApi.buildSegments(md, state.images, state.theme);
    for (const seg of built.segments || []) {
      if (!seg) continue;
      if (seg.type === "image") imageCount += 1;
      else if (seg.type === "html") text += watchaHtmlText(seg.html);
    }
  } catch (e) {
    try {
      text = pipelineApi.inspectLinks(md).text || "";
    } catch (e2) {
      text = "";
    }
  }
  const stats = { text, imageCount };
  watchaGateMemo = { key, stats };
  return stats;
}

function watchaArticleGateNow() {
  const { text, imageCount } = watchaArticleStats();
  return watchaMixedGate({ text, imageCount });
}

function platformDisabled(id) {
  return id === "watcha" && !watchaArticleGateNow().ok;
}

function renderPlatformList() {
  els.platformList.innerHTML = "";
  const watchaGate = watchaArticleGateNow();
  const watchaLocked = !watchaGate.ok;
  if (bootstrapped && watchaLocked && state.selection.watcha) {
    state.selection.watcha = false;
    persistSelection();
  }
  PLATFORMS.forEach((p) => {
    const locked = p.id === "watcha" && watchaLocked;
    const li = document.createElement("li");
    li.className =
      "platform-item" +
      (state.selection[p.id] && !locked ? " checked" : "") +
      (state.running ? " is-disabled" : "") +
      (locked ? " is-locked" : "");
    li.dataset.id = p.id;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !locked && !!state.selection[p.id];
    // UI-74：推送中锁住列表；观猹不足条件时也不允许勾选
    cb.disabled = !!state.running || locked;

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
    if (p.id === "watcha") {
      const note = document.createElement("div");
      note.className = "platform-note" + (locked ? " is-warn" : "");
      note.textContent = watchaMixedListNote(watchaGate);
      info.appendChild(note);
    }

    const status = document.createElement("div");
    status.className = "platform-status";
    status.dataset.role = "status";

    li.append(cb, avatar, info, status);
    li.addEventListener("click", (e) => {
      if (state.running || locked) return;
      if (e.target === cb) return;
      cb.checked = !cb.checked;
      cb.dispatchEvent(new Event("change"));
    });
    cb.addEventListener("change", () => {
      if (state.running || locked) {
        cb.checked = !locked && !!state.selection[p.id];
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
    paintDocChrome(); // UI-30：标签页标题跟着改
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

  // UI-26 / UI-42：齿轮复用已经开着的设置页（不再每点一次多开一个），从编辑器进来落在「排版主题」
  els.btnSettings.addEventListener("click", () => {
    openAppPage("settings.html", { hash: "themes" });
  });

  els.themeTrigger.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleThemeMenu();
  });
  els.themeConfigLink.addEventListener("click", () => {
    closeThemeMenu();
    // UI-26 / UI-42：已经开着设置页就切过去并落在「排版主题」，不再每点一次开一个新标签
    openAppPage("settings.html", { hash: "themes" });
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
      // UI-60：中英文之间留空格
      toast(mode === "path" ? "图片引用已改为相对路径" : "图片引用已改为内部 ID");
    }
  });

  els.btnToggleSidebar.addEventListener("click", toggleSidebar);
  els.btnNewArticle.addEventListener("click", newArticle);

  els.btnUpload.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleUploadMenu();
  });
  els.btnUpload.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    openUploadMenu();
    if (e.key === "ArrowUp") els.uploadMenu.lastElementChild.focus();
  });
  document.querySelectorAll("[data-upload]").forEach((item) => {
    item.addEventListener("click", () => {
      const kind = item.dataset.upload;
      closeUploadMenu();
      (kind === "folder" ? els.folderInput : els.fileInput).click();
    });
  });
  document.addEventListener("click", (e) => {
    if (els.uploadMenu.classList.contains("hidden")) return;
    if (els.btnUpload.contains(e.target) || els.uploadMenu.contains(e.target)) return;
    closeUploadMenu();
  }, true);

  for (const input of [els.fileInput, els.folderInput]) {
    input.addEventListener("change", async () => {
      const files = [...input.files];
      input.value = "";
      await flushIfDirty();
      if (!hasUnsavedEdits()) await handleFiles(files);
    });
  }
  els.imageInput.addEventListener("change", (e) => {
    insertImages(e.target.files);
    e.target.value = "";
  });

  els.btnDownload.addEventListener("click", downloadArticle);
  els.btnCover.addEventListener("click", openArticleCover);
  els.btnAiCover.addEventListener("click", openArticleAiCover);
  els.btnSplitCards.addEventListener("click", openSplitCards);
  // 翻译：走接口（app/translate.js + app/translate-api.js），不在本机跑模型
  initTranslate({
    mode: "article",
    button: els.btnTranslate,
    guard: () => (isAIPreviewActive() ? "先点「接受」或「撤销」处理 AI 的改动，再翻译" : null),
    getDoc: () => ({
      title: state.title,
      // 富文本模式下以 DOM 为准；万一 DOM 还没跟上 state（刚渲染 / 刚切模式），退一步用 state
      text: isRich() ? serializeRich() || state.markdown : els.mdInput.value
    }),
    applyDoc: (patch) => {
      commitHistory();
      if (typeof patch.title === "string") {
        state.title = patch.title;
        els.titleInput.value = patch.title;
        els.previewTitle.textContent = patch.title;
        els.previewTitle.classList.toggle("show", !!patch.title.trim());
      }
      if (typeof patch.text === "string") {
        state.markdown = patch.text;
        renderEditorSurface();
        render();
        autosave(true);
      } else {
        autosave();
      }
      commitHistory();
      paintDocChrome();
    },
    toast
  });
  els.btnPush.addEventListener("click", () => pushPanel().open());
  // 推送面板的打开 / 关闭 / 全选 / 停止 / 悬浮按钮都收在 app/push-panel.js（P1-10）
  els.btnCloseModal.addEventListener("click", () => pushPanel().close());
  els.btnCancelPush.addEventListener("click", () => pushPanel().close());
  // 开始 / 重试失败的 / 再推一次：由推送面板按任务状态分派（app/push-panel.js，U7）
  els.btnStartPush.addEventListener("click", () => pushPanel().primary());
  els.btnToggleAll.addEventListener("click", () => pushPanel().toggleAll());

  document.addEventListener("keydown", (e) => {
    // UI-21：别的弹窗（做封面、拆卡、历史版本、快捷键面板、确认框…）开着时，页面级快捷键不往下层漏。
    // 推送面板本身也是 .modal-mask：只有它开着时 ⌘S 照常保存、⌘Enter 交给面板主按钮，其余（⌘F、⌘\、⌘/…）一样让路。
    // 只在按着 ⌘ / Ctrl 时才去查 DOM，打字不多花功夫
    if ((e.metaKey || e.ctrlKey) && modalOpen()) {
      const k = String(e.key || "").toLowerCase();
      const onlyPushPanel = !modalOpen(els.pushModal);
      if (!onlyPushPanel || (k !== "s" && k !== "enter")) {
        if (k === "s") e.preventDefault(); // 也别弹浏览器自己的「存储网页」
        return;
      }
    }
    // 查找 / 快捷键面板 / 文稿列表 / 专注模式（P1-11、P1-15、P2-4）
    if (onViewKeydown(e)) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      doSave(true);
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "/") {
      e.preventDefault();
      // UI-21：弹窗 / 推送面板开着时不在底下切模式
      if (modalOpen()) return;
      // P1-1：块选中态下 ⌘/ 打开块菜单；其他时候仍是编辑 / 源码切换（UI-62：切完提示怎么切回）
      if (!openBlockSelectionMenu()) setMode(isRich() ? "source" : "rich", { announce: true });
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      // 任务刚结束时 ⌘Enter 不重推（U7）
      if (!els.pushModal.classList.contains("hidden")) pushPanel().primary({ keyboard: true });
      else pushPanel().open();
    }
    // UI-21：上面还叠着确认框 / 预览 / 快捷键面板时，Esc 先关那一层
    if (e.key === "Escape" && !els.pushModal.classList.contains("hidden") && !overlayOpen()) pushPanel().close();
    if (e.key === "Escape" && !els.uploadMenu.classList.contains("hidden")) closeUploadMenu();
    if (e.key === "Escape" && !els.themeMenu.classList.contains("hidden")) closeThemeMenu();
  });

  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => modalOpen() ? e.preventDefault() : onDrop(e));
  window.addEventListener("paste", (e) => { if (!modalOpen()) onPaste(e); });
}

/* ------------------------------------------------------------------ */
/* 上传本地文章：文章 / 文件夹 二选一                                   */
/* ------------------------------------------------------------------ */

function toggleUploadMenu() {
  if (els.uploadMenu.classList.contains("hidden")) openUploadMenu();
  else closeUploadMenu();
}

let uploadMenuKeys = null; // attachMenuKeys 的 detach，菜单开着时才有

function openUploadMenu() {
  closeThemeMenu();
  closeMoreMenu();
  els.uploadMenu.classList.remove("hidden");
  els.btnUpload.classList.add("menu-open");
  els.btnUpload.setAttribute("aria-expanded", "true");
  // UI-39：和主题菜单同一套键盘：焦点进第一项，↑↓ / Home / End / Enter / Esc / Tab，Esc 后回到「导入文稿」
  if (uploadMenuKeys) uploadMenuKeys();
  uploadMenuKeys = attachMenuKeys(els.uploadMenu, {
    onClose: closeUploadMenu,
    returnFocus: els.btnUpload,
    focusFirst: "first"
  });
}

function closeUploadMenu() {
  // 焦点在菜单里（选了一项）就还给「导入文稿」按钮；点外面关的不抢焦点
  const hadFocus = els.uploadMenu.contains(document.activeElement);
  els.uploadMenu.classList.add("hidden");
  els.btnUpload.classList.remove("menu-open");
  els.btnUpload.setAttribute("aria-expanded", "false");
  if (uploadMenuKeys) {
    uploadMenuKeys();
    uploadMenuKeys = null;
  }
  if (hadFocus) els.btnUpload.focus({ preventScroll: true });
}

export function applyTool(action) {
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
    case "strike":
      wrap("~~", "~~", "删除线文字");
      break;
    case "quote":
      wrap("\n> ", "\n", "引用内容");
      break;
    case "code":
      wrap("`", "`", "code");
      break;
    case "highlight":
      wrap("==", "==", "高亮文字");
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

export function onMdChanged() {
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
/* 保存                                                                */
/* ------------------------------------------------------------------ */

let saveTimer = null;
let saving = false;
let saveQueued = false;
export let imagesDirty = false;
/** 别的模块不能直接给 import 进来的变量赋值，经这里改 */
export function setImagesDirty(v) {
  imagesDirty = v;
}
// R4：图片每变一次 +1。保存写图要好一会儿，写完时代数变了说明期间又加了图，标记不能清
let imagesGen = 0;
export let pendingImageBlock = null;
/** 别的模块不能直接给 import 进来的变量赋值，经这里改 */
export function setPendingImageBlock(v) {
  pendingImageBlock = v;
}

export function markImagesDirty() {
  imagesDirty = true;
  imagesGen += 1;
}
let docDirty = false;
let editStamp = 0;
let remoteWarnAt = 0;
/**
 * A：刚存进本地的那一版（id / at / title / markdown）。
 * 两个窗口各改一段、先后保存时，后落盘的那份会盖掉前一份，而前一份所在窗口
 * 收到广播时已经「不 dirty」，会直接采用远端内容 —— 用户自己的修改就无声消失了。
 * 这里留一份最近的快照，采用远端之前比一下：被覆盖就先把这一版记进历史版本并提示。
 */
let lastSavedSnapshot = null;
const OVERWRITE_WARN_MS = 15000;

/* ---------------- 清理后的空白状态 ---------------- */

function hasDraft() {
  return !!(state.title.trim() || state.markdown.trim() || state.images.length || state.meta?.cover);
}

/** 清空后第一次输入才建文稿，避免清理完又立刻冒出一篇空白稿 */
async function ensureCurrentArticle(startedAt) {
  if (state.currentId) return state.currentId;
  if (wipedSince(startedAt, "articles")) return null;

  const id = newArticleId();
  const now = Date.now();
  const gen = imagesGen;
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
  if (imagesGen === gen) imagesDirty = false;
  localStorage.setItem("inkstream:last-article", id);
  await mergeIndexEntry({ id, title: articleTitle({ title: state.title }), updatedAt: now });
  syncEditorDocument(id);
  syncSend({ type: "created", articles: state.articles });
  return id;
}

/**
 * 没有文稿时的空白编辑器：不落库，等用户点「新建」或有内容时再建（第一次保存走 ensureCurrentArticle）。
 * keepList：列表照旧、也不忘掉上次打开的那篇——弹窗「写长文」（?new=1）给的空白稿（UI-35），什么都没写就刷新会回到上次那篇。
 */
function showEmptyArticle(statusText = "", { keepList = false } = {}) {
  clearTimeout(saveTimer);
  clearTimeout(syncTimer);
  state.currentId = null;
  syncEditorDocument(null);
  state.title = "";
  state.markdown = "";
  state.images = [];
  if (!keepList) state.articles = [];
  state.meta = {};
  renderDocSource();
  imagesDirty = false;
  docDirty = false;
  els.titleInput.value = "";
  renderEditorSurface();
  render();
  renderSidebar();
  resetHistory();
  setSaveState("idle", statusText, { hint: "" }); // 还没有文稿：别提示「点击查看历史版本」
  if (!keepList) localStorage.removeItem("inkstream:last-article");
}

export function autosave(now = false) {
  docDirty = true;
  editStamp += 1;
  setSaveState("dirty");
  clearTimeout(saveTimer);
  if (now) doSave(false);
  else saveTimer = setTimeout(() => doSave(false), 1400);
}

export async function doSave(manual) {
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
  setSaveState("saving");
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
      const gen = imagesGen;
      await saveDoc(state.images, IMAGES_PREFIX + id);
      if (imagesGen === gen) imagesDirty = false;
    }
    await mergeIndexEntry({
      id,
      title: articleTitle({ title: state.title }),
      updatedAt: now
    });
    syncSend({ type: "saved", id, articles: state.articles, updatedAt: now });
    if (editStamp === stamp) docDirty = false;
    lastSavedSnapshot = { id, at: now, title: state.title, markdown: state.markdown };
    // P1-14：有改动时每 10 分钟记一个版本（不等它写完）
    versionsAfterSave(id, { title: state.title, markdown: state.markdown });
    renderSidebar();
    setSaveState("saved", "", { at: Date.now() }); // 已保存 13:35
    if (manual) toast("已保存", { tone: "success" });
  } catch (e) {
    // R11：磁盘满等写入失败要说清楚，docDirty 保持 true，下次还会再存
    // UI-25：状态变红（窄屏是红点），title 写清原因；别的写入失败也弹一次 toast（同一句不连弹，存成功后重新计）
    setSaveState("error", saveErrorText(e), { detail: e && e.message, toastOnError: !isQuotaError(e) });
    if (isQuotaError(e)) toast("磁盘空间不足，这次没保存上。先到设置里清理一些不用的内容再试", { tone: "error" });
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

/** 有没存的改动（或正在存）才等它落盘；没改动不写，免得白白刷新 updatedAt（R6：新建、导入、回首页前用） */
async function flushIfDirty() {
  if (!docDirty && !imagesDirty && !saving && !saveQueued) return;
  await flushSave();
}

/* ---------------- 离开页面前先存（R6） ---------------- */

/** 还有没落盘的改动（清理后没有文稿、也没写东西的不算） */
function hasUnsavedEdits() {
  return (docDirty || imagesDirty || saving || saveQueued) && !!(state.currentId || hasDraft());
}

/** 关页、切到别的标签页时等不了 1.4 秒的防抖，立刻开存 */
function saveBeforeLeave() {
  if (!docDirty && !imagesDirty) return;
  clearTimeout(saveTimer);
  doSave(false);
}

/* 离开保护（UI-34）：和图文共用 app/leave-guard.js，行为照旧——pagehide、切到别的标签页时立刻开存；
   beforeunload 还有没存上的改动就让浏览器问一句；左上角「回到首页」先等保存落盘再跳（最多等 5 秒）。
   在 init() 里装：initLeaveGuards({ isDirty: hasUnsavedEdits, saveNow: saveBeforeLeave, flush: flushIfDirty }) */

/**
 * 顶栏保存状态（UI-25）：文字 + data-state（窄屏下的彩色圆点）+ title 一起写，见 app/save-state.js。
 * kind：opened / dirty / saving / saved / error / idle；text 覆盖默认文字（「新长文」「已清空」）。
 */
function setSaveState(kind, text, opts) {
  paintSaveState(els.saveState, kind, text, opts);
}

/* ---------------- 标签页标题、顶栏计数（UI-30 / UI-31） ---------------- */

let tabTitle = "";

/**
 * 标签页标题「《标题》· 长文 · 墨川」（没起标题写《未命名文稿》，还没有文稿写「长文 · 墨川」），切换文稿、改标题时更新；
 * 推送结束时 push-panel.js 加在最前面的「✓ 推送完成 · 」这类前缀原样保留（只换我们上次写的那一段）。
 * 顺带：还没有文稿时顶栏只留保存状态，字数、阅读时长、图数不显示 0。
 */
function paintDocChrome() {
  const hasDoc = !!(state.currentId || hasDraft());
  const next = hasDoc ? `《${titleOr(state.title, "article")}》· 长文 · 墨川` : "长文 · 墨川";
  const cur = document.title;
  const prefix = tabTitle && cur.endsWith(tabTitle) ? cur.slice(0, cur.length - tabTitle.length) : "";
  tabTitle = next;
  if (cur !== prefix + next) document.title = prefix + next;
  if (els.docMeta) els.docMeta.classList.toggle("is-empty", !hasDoc);
}

/* ------------------------------------------------------------------ */
/* 下载：文章名.zip（文章名/文章名.md + 01、02… 图片）                  */
/* ------------------------------------------------------------------ */

/** 长文拆卡：把当前长文交给 card-split.js，采集来的稿子直接拦下 */
/** UI-93 / P2-5：长文也能直接做封面；不提供「插入为第一张」，主按钮是「下载头图」 */
function openArticleCover() {
  import("./cover.js")
    .then((mod) =>
      mod.openCoverDialog({
        context: "article",
        title: state.title.trim(),
        images: state.images,
        onSetCover: async (cover) => {
          state.meta = { ...state.meta, cover: cover?.dataUrl || "" };
          renderDocCover();
          autosave(true);
          await flushIfDirty();
          toast("文章封面已保存", { tone: "success" });
          return true;
        },
        toast
      })
    )
    .catch((err) => toast("封面面板没能打开：" + (err && err.message ? err.message : String(err)), { tone: "error" }));
}

/** 长文：用图片生成 AI 生成文章封面（按文章内容或自己写提示词） */
function openArticleAiCover() {
  if (isRich()) state.markdown = serializeRich();
  import("./article-ai-cover.js")
    .then((mod) =>
      mod.openArticleAiCover({
        getDoc: () => ({
          title: state.title.trim(),
          markdown: isRich() ? (serializeRich() || state.markdown) : (els.mdInput?.value ?? state.markdown)
        }),
        onSetCover: async (cover) => {
          state.meta = { ...state.meta, cover: cover?.dataUrl || "" };
          renderDocCover();
          autosave(true);
          await flushIfDirty();
          toast("文章封面已保存", { tone: "success" });
          return true;
        },
        toast
      })
    )
    .catch((err) => toast("AI 封面面板没能打开：" + (err && err.message ? err.message : String(err)), { tone: "error" }));
}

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
        title: titleOr(state.title, "article"), // UI-46：没起标题统一叫「未命名文稿」
        markdown: state.markdown,
        images: state.images,
        themeId: state.theme,
        source,
        toast
      })
    )
    .catch((err) => toast("拆卡面板没能打开：" + (err && err.message ? err.message : String(err)), { tone: "error" }));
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
  // UI-41：按钮自己显示「正在打包…」（禁用 + aria-busy，连点只算一次），toast 只报结果；出错由 runBusy 报「打包失败：…」
  await runBusy(
    els.btnDownload,
    "正在打包…",
    async () => {
      const res = await exportArticleZip({
        title: state.title,
        markdown: state.markdown,
        images: state.images,
        theme: state.theme
      });
      toast(`已下载 ${res.folder}.zip · 文稿 + ${res.images} 张图`, { tone: "success" });
    },
    { toast, errorPrefix: "打包失败" }
  );
}

/* ------------------------------------------------------------------ */
/* 推送                                                                */
/* ------------------------------------------------------------------ */

function updateSummary() {
  pushOptionsUi().sync();
  pushPanel().refreshSelection();
}

/* 推送面板里的分平台选项：标题上限/短标题、公众号外链模式与导流自查（app/push-options.js） */
let pushOptions = null;
function pushOptionsUi() {
  if (!pushOptions) {
    pushOptions = createPushOptions({
      listEl: els.platformList,
      onDeliveryChange: () => pushPanel().refreshSelection(),
      isSelected: (id) => !!state.selection[id] && !platformDisabled(id),
      getTitle: () => titleOr(state.title, "article"), // UI-46
      getRawTitle: () => state.title,
      ensureSaved: () => state.currentId ? undefined : flushIfDirty(),
      checkArticle: (markdown, id, edit) => {
        if (edit.body != null) {
          const missing = new Set();
          pipelineApi.scanImages(markdown, state.images, missing);
          if (missing.size) return `平台稿中有 ${missing.size} 张图片未找到，请检查正文。`;
        }
        if (id !== "watcha") return "";
        const { segments } = buildSegments(markdown, state.images, state.theme);
        const text = segments.filter(s => s.type === "html").map(s => watchaHtmlText(s.html)).join("");
        return watchaMixedGate({ text, imageCount: segments.filter(s => s.type === "image").length }).reason;
      },
      wrapModule: "article",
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

/* 推送任务控制：停止 / 只重试失败的 / 登录检查 / 只显示本篇的任务 / 推送记录 / 键盘与读屏（app/push-panel.js） */
let pushPanelCtl = null;
function pushPanel() {
  if (!pushPanelCtl) {
    pushPanelCtl = createPushPanel({
      page: "editor",
      getDelivery: pushOptionsUi().delivery,
      els,
      state,
      platforms: PLATFORMS,
      getDoc: () => ({ id: state.currentId, title: titleOr(state.title, "article") }), // UI-46
      getCover: () => state.meta?.cover || "",
      getRawTitle: () => state.title,
      getSelected: () => PLATFORMS.filter((p) => state.selection[p.id] && !platformDisabled(p.id)).map((p) => p.id),
      isDisabled: (id) => platformDisabled(id),
      setSelected: (id, on) => {
        if (on && platformDisabled(id)) return;
        state.selection[id] = on;
      },
      persistSelection: () => persistSelection(),
      renderPlatformList: () => renderPlatformList(),
      validateOpen: () => (state.markdown.trim() ? "" : "先写点内容，或者导入一篇 Markdown"),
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

async function buildPayload(ids = null, { confirm = false, automatic = false } = {}) {
  if (isRich()) state.markdown = serializeRich();
  const selectedIds = Array.isArray(ids) ? ids : PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id);
  const plans = pushOptionsUi().plans(selectedIds, await loadBodyWrap());
  const { currentId, theme, images: originalImages, title } = state;
  const markdown = plans.some(p => p.finalBody === state.markdown) ? state.markdown : plans[0]?.finalBody ?? state.markdown;
  const names = Object.fromEntries(PLATFORMS.map(p => [p.id, p.name]));
  if (confirm && !await confirmPlatformPlans(plans, names, { automatic })) return null;
  const blocked = plans.find(plan => plan.blocks.length);
  if (blocked) throw new Error(`${names[blocked.id]}：${blocked.blocks[0]}`);
  const groups = new Map([[markdown, []]]);
  for (const plan of plans) {
    if (!groups.has(plan.finalBody)) groups.set(plan.finalBody, []);
    groups.get(plan.finalBody).push(plan);
  }
  // R9：推送用的这一份图缩到长边 2000 / 单张 ≤3MB，总量再超就继续压（编辑器里的原图不动），规则见 app/push-images.js
  const unresolved = new Set();
  const usedIds = new Set();
  for (const [text, group] of groups) {
    if (group.length && group.every(p => p.id === "reddit")) continue;
    for (const img of pipelineApi.scanImages(text, originalImages, unresolved).usedImages) usedIds.add(img.id);
  }
  if (unresolved.size) toast(`有 ${unresolved.size} 张图片没匹配到本地文件，会保留原路径`);
  const { images: pushImages } = await shrinkImagesForPush(originalImages, usedIds);
  const built = buildSegments(markdown, pushImages, theme);
  const images = pushImages.filter(img => usedIds.has(img.id)).map((img) => ({
    id: img.id,
    filename: img.filename,
    dataUrl: img.dataUrl
  }));
  const cover = articleCoverPayload(state.meta);
  const payload = {
    title: titleOr(title, "article"),
    theme,
    // 图片只带 id 和文件名，二进制统一放在 images 里，避免消息体翻倍
    segments: slimSegments(built.segments),
    images,
    cover,
    // 只有掘金、思否、CSDN、博客园用 payload.markdown：墨川私有语法（++下划线++ 等）先降成标准写法（P0-3 / R16）
    markdown: pipelineApi.portableMarkdown(built.resolvedMarkdown)
  };
  // 相同正文只排一次。平台稿仍走外链、语法降级和主题处理，媒体按实际引用过滤。
  const variants = {};
  for (const [text, group] of groups) {
    if (!group.length) continue;
    const segments = text === markdown ? built : buildSegments(text, pushImages, theme);
    const auto = buildPushVariants({ selected: group.map(p => p.id), title: payload.title, docId: currentId,
      article: { markdown: text, images: pushImages, theme, buildSegments } });
    const imageIds = segments.usedImages.map(img => img.id);
    for (const { id, finalTitle, article } of group) {
      const patch = { ...auto?.[id] };
      if (finalTitle !== payload.title) patch.title = finalTitle;
      else delete patch.title;
      if (text !== markdown) {
        patch.segments ??= slimSegments(segments.segments);
        patch.markdown = pipelineApi.portableMarkdown(segments.resolvedMarkdown);
      }
      if (article) {
        patch.skippedImages = article.skippedImages;
        patch.imageIds = [];
        patch.segments = article.segments;
        patch.markdown = article.segments.map(seg => seg.text).join("\n\n");
      } else if (imageIds.length !== images.length || imageIds.some((key, i) => key !== images[i].id)) patch.imageIds = imageIds;
      if (Object.keys(patch).length) variants[id] = patch;
    }
  }
  // 设置里给掘金选了主题：只改推送变体，原稿里不写这段文件头
  const juejinTheme = getJuejinThemeId();
  if (juejinTheme && selectedIds.includes("juejin")) {
    const jm = (variants.juejin && variants.juejin.markdown) || payload.markdown;
    variants.juejin = { ...(variants.juejin || {}), markdown: withJuejinTheme(jm, juejinTheme) };
  }
  if (Object.keys(variants).length) payload.variants = variants;
  return payload;
}

/* ---------------- 推送任务（后台执行） ---------------- */

let pushPreparing = false;

/**
 * @param {{only?: string[], retryOf?: string|null}} [opts]
 *   only：只推这几个平台（「重试失败的」「登录后重试」）；retryOf：上一个任务 id，其余平台的回执带进新任务（U7）
 */
async function runPush(opts = {}) {
  if (state.running) {
    // 上一次的状态早就不再更新了（worker 挂了）：按失效处理，别把按钮锁死
    const stale = !state.jobSeenAt || Date.now() - state.jobSeenAt > 20000;
    if (!stale) return;
    state.running = false;
  }
  let chosen = Array.isArray(opts.only)
    ? PLATFORMS.filter((p) => opts.only.includes(p.id))
    : PLATFORMS.filter((p) => state.selection[p.id]);
  const asked = chosen.length;
  chosen = chosen.filter((p) => !platformDisabled(p.id));
  if (!chosen.length) {
    if (asked) {
      const reason = watchaArticleGateNow().reason;
      toast(reason ? `观猹现在不能推：${reason}` : "先选一个平台", { tone: "error" });
    } else {
      toast("先选一个平台", { tone: "error" });
    }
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

  // 整理载荷（压图）要一会儿：期间按钮锁住，重复触发直接忽略
  if (pushPreparing) return;
  pushPreparing = true;
  els.btnStartPush.disabled = true;
  els.btnStartPush.textContent = "准备中…";
  let payload;
  try {
    payload = await buildPayload(chosen.map((p) => p.id), { confirm:true, automatic:auto });
    if (!payload) { resetPushButton(); return; }
    if (!auto) payload.publishScope = opts.publishScope || [];
    /* @dev-only */ if (auto) Object.assign(payload, { batch: true, batchToken: opts.batchToken }); /* @end-dev-only */
  } catch (e) {
    resetPushButton();
    toast("整理推送内容失败：" + String((e && e.message) || e), { tone: "error" });
    return;
  } finally {
    pushPreparing = false;
  }
  // R9：Chrome 扩展消息上限 64MB，超了怎么重点都推不出去，先拦下并点名最大的几张图
  const sizeCheck = checkPayloadSize(payload);
  if (sizeCheck.level === "block") {
    resetPushButton();
    toast(sizeCheck.message, { tone: "error" });
    return;
  }
  if (sizeCheck.level === "warn") toast(sizeCheck.message);

  els.btnStartPush.disabled = true;
  els.btnStartPush.textContent = "启动中…";

  // 等后台回执期间（SW 刚被唤醒时可能要重发几次）⌘Enter 再按也不重复起任务
  pushPreparing = true;
  try {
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
    startJobView(res.job);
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

/** 没推起来：按钮回到推之前的样子（上一次的结果还在就照它重画，「重试失败的 n 个」不会被改成「开始推送」） */
function resetPushButton() {
  els.btnStartPush.disabled = false;
  els.btnStartPush.textContent = "开始推送";
  if (state.job && isJobFresh(state.job) && state.job.status !== "running") pushPanel().render(state.job);
  else pushPanel().reset();
}

function startJobView(job) {
  if (els.pushProgress) els.pushProgress.classList.remove("hidden");
  pushPanel().render(job);
}

/* 提示：toast 来自 delete-undo.js（UI-19，全站一个队列；出错传 { tone: "error" }，仍画在页面上的 #toast 里） */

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
    // 重做：⇧⌘Z / Ctrl+Shift+Z，Windows 另认 Ctrl+Y（Mac 上 Ctrl+Y 是文本框自带的「粘回」，不抢）
    const redoY = !IS_MAC_KEYS && e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "y";
    if (redoY || (mod && e.shiftKey && e.key.toLowerCase() === "z")) {
      e.preventDefault();
      redoEdit();
      return;
    }
    // P0-4 源码模式的对等实现：⌘B/I/U 包 ** * ++，⌘E 包反引号，⌘⇧S / ⌘⇧X 包 ~~，⌘K 包成 [文字](https://)
    // 只认平台主键：Mac 上 Ctrl+B/E/K 是文本框自带的移动光标 / 删行，不能抢
    const platformMod = IS_MAC_KEYS ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (platformMod && !e.altKey && !e.isComposing && e.keyCode !== 229) {
      const code = e.code || "";
      const plain = !e.shiftKey && { KeyB: "bold", KeyI: "italic", KeyU: "underline", KeyE: "code", KeyK: "link" }[code];
      const shifted = !e.shiftKey ? "" : code === "KeyS" || code === "KeyX" ? "strike" : code === "KeyH" ? "highlight" : "";
      if (plain || shifted) {
        e.preventDefault();
        e.stopPropagation();
        applyTool(plain || shifted);
        return;
      }
      // 源码模式还没有块操作（P1），但 ⌘D 也要拦下来，免得弹出浏览器的「加书签」
      if (!e.shiftKey && code === "KeyD") {
        e.preventDefault();
        return;
      }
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
    setAutoFormat(null);
    // P1-1：⇧点击 / ⌘⇧点击选块、点进正文退出块选择、页边按下拖动框选（block-select.js）
    if (blockSelectMouseDown(e)) return;
    if (e.target !== rich) return;
    // E6 / P0-6：点左右留白、段间空隙时光标落进同一行的块；只有点在最后一块下面才在文末续写
    if (handleMarginMouseDown(e)) return;
    e.preventDefault();
    focusRichEnd();
  });
  rich.addEventListener("input", onRichInput);
  rich.addEventListener("keydown", onRichKeydown);
  rich.addEventListener("paste", onRichPaste);
  // P0-9 / P1-2：纯文本粘贴的快捷键标记、复制剪切出去是 Markdown、源码模式粘 HTML 先转 Markdown
  rich.addEventListener("keydown", (e) => clipboardApi().onKeydown(e), true);
  rich.addEventListener("copy", (e) => clipboardApi().onCopy(e));
  rich.addEventListener("cut", (e) => clipboardApi().onCut(e));
  ta.addEventListener("paste", (e) => clipboardApi().onSourcePaste(e));
  rich.addEventListener("compositionstart", onRichCompositionStart);
  rich.addEventListener("compositionend", onRichCompositionEnd);
  rich.addEventListener("mouseup", () => setTimeout(updateBubble, 10));
  rich.addEventListener("keyup", () => setTimeout(updateBubble, 10));
  // 已有链接：悬停出现「URL + 编辑」浮条（Notion 式）
  // UI-64：停约 300ms 才出、离开约 200ms 收起；从浮条挪回同一个链接时接着显示
  rich.addEventListener("mouseover", (e) => {
    const a = linkElementAt(e.target);
    if (!a || linkDialog) return;
    if (e.relatedTarget && a.contains(e.relatedTarget)) return;
    if (linkPillShown(a)) {
      clearTimeout(linkPillTimer);
      return;
    }
    scheduleShowLinkPill(a, { x: e.clientX, y: e.clientY });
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
  setSlashToken(document.createElement("div"));
  slashToken.className = "slash-token hidden";
  slashToken.innerHTML = '<span class="slash-token-hint">继续输入可筛选</span>';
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
  // P0-1 / P0-5：块操作底座（块单位、移动 / 复制 / 转换、撤销后恢复光标）在 block-ops.js
  initBlockOps({
    root: els.wysiwyg,
    applyTagStyle,
    turnInto: turnBlock,
    commitHistory,
    syncFromRich,
    toast
  });
  // P1-6 / P1-7：代码块的语言 / 复制浮层与按键，表格的行列手柄与按键（历史走 block-ops 的 withBlockHistory）
  initCodeTools({ root: els.wysiwyg, applyTagStyle, syncFromRich, isRich, toast });
  initTableTools({ root: els.wysiwyg, applyTagStyle, isRich, toast });
  // P0-6 / P0-7 / P0-8 / P1-10：块手柄 ⋮⋮ 和 +、块菜单、拖拽移动块、文件拖入的落点线（block-gutter.js / block-menu.js）
  initBlockMenu({
    root: els.wysiwyg,
    images: () => state.images,
    imageRefMode,
    isCollected: () => !!currentDocSource(),
    openCard: () => openCardFromBubble(true),
    hideBubble,
    closeSlash,
    toast
  });
  // AI 写作：浮条按钮和块菜单「技能 → 提升写作」共用这一套；预览期间锁住编辑区
  initAIWriter({
    root: els.wysiwyg,
    blockOf,
    commitHistory,
    syncFromRich,
    toast,
    hideFloatingUi: () => {
      hideBubble();
      hideLinkPill();
    },
    openSettings: () => {
      try {
        if (typeof chrome !== "undefined" && chrome.tabs && chrome.runtime && chrome.runtime.getURL) {
          chrome.tabs.create({ url: `${chrome.runtime.getURL("app/settings.html")}#ai` });
          return;
        }
      } catch (e) {
        /* 不是扩展页时走下面的兜底 */
      }
      window.open("settings.html#ai", "_blank");
    }
  });
  rich.addEventListener(
    "beforeinput",
    (e) => {
      if (!isAIPreviewActive()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const now = Date.now();
      if (now - aiLockToastAt > 1200) {
        setAiLockToastAt(now);
        toast("先点「接受」或「撤销」处理 AI 的改动");
      }
    },
    true
  );
  // 回车 / 退格 / ⌘B 这类会直接改 DOM 的按键也要拦住，别把 diff 改坏
  rich.addEventListener(
    "keydown",
    (e) => {
      if (!isAIPreviewActive()) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = String(e.key || "").toLowerCase();
      if (e.key === "Escape") return; // ai-writer 在 document 上处理
      if (mod && e.key === "Enter") return; // 接受
      if (mod && key === "z") return; // 撤销 / 重做先还原预览
      if (mod && ["c", "a", "f"].includes(key)) return; // 复制 / 全选 / 查找不改正文
      if (!mod && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Shift", "Meta", "Control", "Alt"].includes(e.key)) {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      const now = Date.now();
      if (now - aiLockToastAt > 1200) {
        setAiLockToastAt(now);
        toast("先点「接受」或「撤销」处理 AI 的改动");
      }
    },
    true
  );
  initBlockGutter({
    root: els.wysiwyg,
    isRich,
    isBusy: () =>
      slash.open || !!linkDialog || !els.bubbleBar.classList.contains("hidden") || isAIPreviewActive(),
    slashMenu: els.slashMenu,
    openSlash: openSlashMenuRich,
    applyTagStyle,
    commitHistory,
    syncFromRich,
    hideBubble,
    closeSlash
  });
  // P1-1 / P1-3：块选择态（Esc、⇧↑↓、⇧点击、页边框选、批量操作）与浮条「转换成」下拉（block-select.js）
  initBlockSelect({
    root: els.wysiwyg,
    isRich,
    undo: undoEdit,
    redo: redoEdit,
    indent: indentListItem,
    outdent: outdentListItem,
    copyBlocks: (dt, units) => clipboardApi().writeBlocks(dt, units),
    images: () => state.images,
    applyTagStyle,
    bubbleBar: els.bubbleBar,
    hideBubble,
    updateBubble,
    closeSlash,
    toast
  });
  // P1-4 / P1-8 / P1-9：提示框类型选择器、待办点击勾选、图片选中工具条（图注 / 替换 / 复制 / 剪切 / 删除）
  initEditorSyntax({
    root: els.wysiwyg,
    commitHistory,
    syncFromRich,
    applyTagStyle,
    placeCaretEnd,
    toast,
    isRich,
    addImageFiles: async (files) => {
      const added = await collectImages([...files]);
      state.images.push(...added);
      markImagesDirty();
      return added;
    },
    images: () => state.images
  });
  // P2-2：编辑态折叠标题（手柄旁的 ▸/▾、⌘⌥T、光标 / 查找落进折叠区自动展开）；P2-1：斜杠菜单预览卡
  initFold({ root: els.wysiwyg, isRich, toast });
  initSlashPreview({ menu: els.slashMenu, getTheme: () => state.theme });
  initHistoryCaret();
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
