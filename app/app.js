import { buildSegments, previewHtml, rewriteImageRefs, styleFor, applyStyles } from "./pipeline.js";
import { editorHtmlFromMarkdown, markdownFromEditor } from "./richtext.js";
import { searchSlash, rememberSlash } from "./slash.js";
// P2-1 斜杠菜单预览卡 / P2-3 静态目录 / P2-2 编辑态折叠标题
import { initSlashPreview, previewSlashRow } from "./slash-preview.js";
import { runTocRich, runTocSource } from "./toc.js";
import { initFold, resetFolds, toggleAllFolds, isFoldHidden, unfoldAt } from "./fold.js";
import { docxToDom } from "./docx.js";
import { createClipboard, clipboardWantsImages } from "./paste.js";
import { isJobFresh } from "../shared/job.js";
import { startPushJob } from "../shared/push-client.js";
import { createPushOptions, buildPushVariants } from "./push-options.js";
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
import { openAppPage } from "./nav.js";
import { runBusy } from "./busy.js";
import { keyFor } from "./keys.js";
import { formatWhen, untitledLabel, titleOr, escapeHtmlText as escapeHtml } from "../shared/text.js";
import {
  initBlockOps,
  captureCaret,
  restoreCaret,
  blockKeyAction,
  runBlockCommand,
  mergeAdjacentLists
} from "./block-ops.js";
import { toggleInlineTag, inlineStates } from "./inline-ops.js";
// UI-39 主题 / 导入菜单的键盘；UI-52 快捷键按平台写（长文外壳也用这两个：要用就从这里取，别再 import 一次）
import { attachMenuKeys } from "./menu-keys.js";
import { platformKey, platformKeysIn } from "./keys.js";
import { modalOpen, overlayOpen } from "./push-dialog.js";
// P1-4 提示框 / P1-5 高亮 / P1-8 待办点击勾选 / P1-9 图片工具条与图注
import {
  initEditorSyntax,
  makeCallout,
  setCallout,
  clearCallout,
  calloutMarkerType,
  closeCalloutPicker,
  hideImageTools,
  clearImageSelection,
  sourceListContinuation,
  highlightActive,
  HIGHLIGHT_ICON
} from "./editor-syntax.js";
// P0-6 / P0-7 / P0-8 / P1-10：块手柄 ⋮⋮ 和 +、块菜单、拖拽移动块、文件拖入的落点
import {
  initBlockGutter,
  handleMarginMouseDown,
  takeFileDropTarget,
  insertAtDropTarget,
  isInternalTextDrop
} from "./block-gutter.js";
import { initBlockMenu, closeBlockMenu } from "./block-menu.js";
// AI 写作：长文里选中文字 / 块菜单「技能 → 提升写作」，交互照 Notion 的 Improve writing
import { initAIWriter, improveSelection, isAIPreviewActive, cancelAIPreview, AI_SPARK_ICON, continueAtCaret } from "./ai-writer.js";
import { initTitleAI } from "./title-ai.js";
import { initTitleClear } from "./title-clear.js";
import { initTranslate } from "./translate.js";
// P1-1 块选择态 / P1-3 浮条「转换成」下拉
import {
  initBlockSelect,
  blockSelectEsc,
  blockSelectMouseDown,
  resetBlockSelection,
  openBlockSelectionMenu,
  mountBubbleTurn
} from "./block-select.js";
// P1-6 代码块增强 / P1-7 表格增强
import { pushSummaryText, LOGIN_EVENT } from "./push-login.js";
import { initCodeTools, codeEnter, codeTab, codeSelectAll, hideCodeTools } from "./code-tools.js";
import { initTableTools, tableEnter, tableTab, tableRowMoveKey, hideHandles as hideTableHandles } from "./table-tools.js";

const IMAGE_MODE_KEY = "inkstream:image-ref-mode";

function imageRefMode() {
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
  { id: "reddit", name: "Reddit", desc: "填好标题和正文，存进 Reddit 草稿（草稿不保存图片）" }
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
  reddit: { bg: "rgba(255, 69, 0, 0.12)", ink: "#b23a00", text: "R" }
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
  initEditorEnhancements();
  pushPanel().restore().catch(() => {});
  // UI-35：从工具栏弹窗「写长文」（?new=1）进来，光标直接放进标题框
  if (fresh) els.titleInput.focus();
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
    const on = btn.dataset.mode === state.mode;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false"); // U11
    // UI-52：HTML 里写的是 Mac 记法（⌘/ 切换），Windows 上换成 Ctrl+/；重复调用不会再改
    if (btn.title) btn.title = platformKeysIn(btn.title);
  });
}

function renderEditorSurface() {
  if (isRich()) renderRich();
  else els.mdInput.value = state.markdown;
}

function renderRich() {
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

function serializeRich() {
  // AI 改写预览时 DOM 里有「划掉的旧字 + 蓝色的新字」，不能当正文序列化
  if (isAIPreviewActive()) return state.markdown;
  return markdownFromEditor(els.wysiwyg, state.images, imageRefMode());
}

let syncTimer = null;

function syncFromRich() {
  if (!isRich()) return;
  // AI 改写还没接受 / 撤销：先别把 diff 写进 state 和存档
  if (isAIPreviewActive()) return;
  clearTimeout(syncTimer);
  state.markdown = serializeRich();
  historyDirty = true;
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
  historyDirty = false;
  historyBefore = null;
  updateHistoryButtons();
}

/* ---------------- 块的定位与光标 ---------------- */

function blockOf(node) {
  // 只认编辑区里的块：标题框有焦点时选区在工具条里，不能把工具条当成块（R15）
  if (!node || !els.wysiwyg || !els.wysiwyg.contains(node)) return null;
  let el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  while (el && el !== els.wysiwyg) {
    if (el.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return null;
}

const ZWSP_RE = new RegExp(String.fromCharCode(0x200b), "g");

/** 松散列表（li > p）里，列表项第一段的 P 当成列表项本身：回车拆项、行首退格降级都按列表项走 */
function listItemHostOf(block) {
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
function topLevelBlock(el) {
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
function insertionAnchor(node, offset = 0) {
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
function placeBlocksAt(nodes, anchor, { replaceBlank = false } = {}) {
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
function placeCaretBelow(el) {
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

async function createArticle(data = {}, { silent = false } = {}) {
  // R6：新建、导入另开一篇之前，先把手头这篇最后几秒的改动落盘
  // （删稿、清理后 currentId 已经是 null，不能再存，否则会把刚删的稿子又建回来）
  if (state.currentId) await flushIfDirty();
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
    toast(isQuotaError(e) ? "磁盘空间不足，没能删除，先到设置里清理一些素材再试" : "删除失败，请再试一次", { tone: "error" });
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

/* UI-28：侧栏按标题搜，和素材库的搜索框同一个做法（输入 120ms 后过滤，Esc 清空，↓ 进列表） */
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

const EDITOR_COMMANDS = new Set(["find", "replace", "focus", "versions", "fold-all", "shortcuts"]);

/** 认得的命令执行后返回 true（斜杠菜单的 action id：find / replace / focus / versions / fold-all / shortcuts） */
function runEditorCommand(action) {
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

const IS_MAC_KEYS = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");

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
  // 空白状态（没有文稿）点「新建」才真正建一篇；有草稿先落盘，别丢刚输入的内容
  if (!state.currentId) {
    if (hasDraft()) await flushSave();
    await createArticle({});
    els.titleInput.focus();
    return;
  }
  const empty = !state.title.trim() && !state.markdown.trim() && !state.images.length;
  if (empty) {
    els.titleInput.focus();
    return;
  }
  await createArticle({});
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

function renderPlatformList() {
  els.platformList.innerHTML = "";
  PLATFORMS.forEach((p) => {
    const li = document.createElement("li");
    li.className = "platform-item" + (state.selection[p.id] ? " checked" : "") + (state.running ? " is-disabled" : "");
    li.dataset.id = p.id;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!state.selection[p.id];
    // UI-74：推送中锁住列表，避免结果和勾选对不上
    cb.disabled = !!state.running;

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
      toast(mode === "path" ? "图片引用已改为相对路径格式" : "图片引用已改为 inkstream-img 格式");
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
  els.btnCover.addEventListener("click", openArticleCover);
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

let uploadMenuKeys = null; // attachMenuKeys 的 detach，菜单开着时才有

function openUploadMenu() {
  closeThemeMenu();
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

async function handleFiles(fileList, opts = {}) {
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
      await insertImages(images, opts);
      toast(`已加入 ${images.length} 张图片`);
    } else {
      toast("没有找到可导入的文稿（支持 .md / .txt / .docx）");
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
    markImagesDirty();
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
    toast(`没能读取《${file.name}》：${(err && err.message) || "文件可能已损坏"}`, { tone: "error" });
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
  const title = parsed.title || file.name.replace(/\.docx$/i, "").trim() || untitledLabel("article");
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

async function insertImages(fileList, { dropAt = null } = {}) {
  const files = [...(fileList || [])].filter((f) => (f.type || "").startsWith("image/"));
  if (!files.length) return;
  // 斜杠菜单选图时留下的空块：图片插在它前面，光标留在块里接着写
  const pending = pendingImageBlock && pendingImageBlock.isConnected ? pendingImageBlock : null;
  pendingImageBlock = null;
  // 落点在读文件之前就记下（读大图要一会儿）；只认编辑区里的光标，标题框有焦点时退回上次的光标块（R15）
  const sel0 = window.getSelection();
  const caretNode = sel0 && sel0.rangeCount ? sel0.anchorNode : null;
  const caretOffset = sel0 && sel0.rangeCount ? sel0.anchorOffset : 0;
  const caretInEditor = !!(caretNode && els.wysiwyg && els.wysiwyg.contains(caretNode));
  const added = await collectImages(files);
  state.images.push(...added);
  markImagesDirty();

  if (isRich()) {
    commitHistory();
    const paras = added.map((img) => {
      const para = document.createElement("p");
      const el = document.createElement("img");
      el.setAttribute("src", img.dataUrl);
      el.setAttribute("data-img-id", img.id);
      el.setAttribute("alt", img.filename.replace(/\.[a-z0-9]+$/i, ""));
      el.setAttribute("style", themeStyles(state.theme).img);
      para.appendChild(el);
      applyTagStyle(para);
      return para;
    });
    if (dropAt && insertAtDropTarget(paras, dropAt)) {
      // P1-10：插在拖放的落点（蓝线的位置），光标放到图片下面一段
      placeCaretBelow(paras[paras.length - 1]);
    } else if (pending && pending.isConnected && pending.parentElement === els.wysiwyg) {
      paras.forEach((p) => pending.before(p));
      // 光标落在 <br> 前面，接着打字就在图片下面这一行，不会多出一个空行
      placeCaretStart(pending);
    } else {
      // 列表项、表格、引用里的图一律插到最外层容器后面，否则 <p> 落进 <ul> 保存时会被丢掉
      const pendingTop = pending && pending.isConnected ? topLevelBlock(pending) : null;
      let anchor = pendingTop ? { block: pending, top: pendingTop } : insertionAnchor(caretNode, caretOffset);
      if (anchor && !anchor.top.isConnected) anchor = insertionAnchor(null);
      const { blank, atEnd } = placeBlocksAt(paras, anchor);
      if (caretInEditor || pending) {
        if (blank) {
          els.wysiwyg.focus();
          placeCaretStart(blank);
        } else {
          placeCaretBelow(paras[paras.length - 1]);
        }
      }
      if (atEnd && !caretInEditor) toast("图片已插到正文末尾");
    }
    syncFromRich();
    commitHistory();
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
  // E17：编辑区里拖动选中的文字，交给浏览器原生处理（随后的 input 事件会同步 Markdown）
  if (isInternalTextDrop(e)) return;
  e.preventDefault();
  pendingImageBlock = null;
  // P1-10：落点在读文件夹（异步）之前就记下来，记的是块的引用，不是坐标
  const dropAt = takeFileDropTarget(e);
  const items = [...(e.dataTransfer.items || [])];
  const entries = items.map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) {
    handleFiles(e.dataTransfer.files, { dropAt });
    return;
  }
  const files = [];
  for (const entry of entries) {
    await walkEntry(entry, "", files);
  }
  handleFiles(files, { dropAt });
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
  // 编辑区 / 源码框已经处理过（Excel 的表格、Word 的正文等），或者剪贴板里有正文：不插图（E16）
  if (e.defaultPrevented || !clipboardWantsImages(e.clipboardData)) return;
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
// R4：图片每变一次 +1。保存写图要好一会儿，写完时代数变了说明期间又加了图，标记不能清
let imagesGen = 0;
let pendingImageBlock = null;

function markImagesDirty() {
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
  return !!(state.title.trim() || state.markdown.trim() || state.images.length);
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
  syncSend({ type: "created", articles: state.articles });
  return id;
}

/**
 * 没有文稿时的空白编辑器：不落库，等用户点「新建」或有内容时再建（第一次保存走 ensureCurrentArticle）。
 * keepList：列表照旧、也不忘掉上次打开的那篇——弹窗「写长文」（?new=1）给的空白稿（UI-35），什么都没写就刷新会回到上次那篇。
 */
function showEmptyArticle(statusText = "还没有长文", { keepList = false } = {}) {
  clearTimeout(saveTimer);
  clearTimeout(syncTimer);
  state.currentId = null;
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

function autosave(now = false) {
  docDirty = true;
  editStamp += 1;
  setSaveState("dirty");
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
    if (isQuotaError(e)) toast("磁盘空间不足，这次没保存上。先到设置里清理一些素材再试", { tone: "error" });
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
 * kind：opened / dirty / saving / saved / error / idle；text 覆盖默认文字（「新长文」「还没有长文」）。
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
        toast
      })
    )
    .catch((err) => toast("封面面板没能打开：" + (err && err.message ? err.message : String(err)), { tone: "error" }));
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

/** 页脚「已选 n 个平台」；有没登录的平台时说出来并标成提醒色（push-login.js） */
function renderPushSummary() {
  const { text, warn } = pushSummaryText(PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id));
  els.pushSummary.textContent = text;
  els.pushSummary.classList.toggle("is-warn", warn);
}
document.addEventListener(LOGIN_EVENT, () => {
  if (!(state.job && isJobFresh(state.job) && !state.running)) renderPushSummary();
});

function updateSummary() {
  const count = PLATFORMS.filter((p) => state.selection[p.id]).length;
  // P1-5：结束后改勾选只更新主按钮，不覆盖结束文案（「完成 2 个…」）
  if (!(state.job && isJobFresh(state.job) && !state.running)) {
    renderPushSummary();
  }
  pushOptionsUi().sync();
  if (pushPanelCtl) pushPanelCtl.refreshSelection();
  else {
    els.btnStartPush.disabled = count === 0 || state.running;
  }
}

/* 推送面板里的分平台选项：标题上限/短标题、公众号外链模式与导流自查（app/push-options.js） */
let pushOptions = null;
function pushOptionsUi() {
  if (!pushOptions) {
    pushOptions = createPushOptions({
      listEl: els.platformList,
      isSelected: (id) => !!state.selection[id],
      getTitle: () => titleOr(state.title, "article"), // UI-46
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
      els,
      state,
      platforms: PLATFORMS,
      getDoc: () => ({ id: state.currentId, title: titleOr(state.title, "article") }), // UI-46
      getRawTitle: () => state.title,
      getSelected: () => PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id),
      setSelected: (id, on) => {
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

async function buildPayload(ids = null) {
  if (isRich()) state.markdown = serializeRich();
  const markdown = state.markdown;
  // R9：推送用的这一份图缩到长边 2000 / 单张 ≤3MB，总量再超就继续压（编辑器里的原图不动），规则见 app/push-images.js
  const usedIds = pipelineApi.scanImages(markdown, state.images).usedImages.map((img) => img.id);
  const { images: pushImages } = await shrinkImagesForPush(state.images, usedIds);
  const built = buildSegments(markdown, pushImages, state.theme);
  const images = built.usedImages.map((img) => ({
    id: img.id,
    filename: img.filename,
    dataUrl: img.dataUrl
  }));
  const payload = {
    title: titleOr(state.title, "article"), // UI-46：兜底名和列表一致（未命名文稿）
    theme: state.theme,
    // 图片只带 id 和文件名，二进制统一放在 images 里，避免消息体翻倍
    segments: built.segments.map((seg) =>
      seg.type === "image"
        ? { type: "image", image: { id: seg.image.id, filename: seg.image.filename }, alt: seg.alt }
        : seg
    ),
    images,
    // 只有掘金、思否、CSDN、博客园用 payload.markdown：墨川私有语法（++下划线++ 等）先降成标准写法（P0-3 / R16）
    markdown: pipelineApi.portableMarkdown(built.resolvedMarkdown)
  };
  // 分平台变体：公众号外链改写（转文末引用/只留文字）、超长平台的短标题；后台推每个平台前合并
  // 只重试部分平台时（U7）按这次真正要推的平台出变体，别漏了公众号外链改写
  const selectedIds = Array.isArray(ids) ? ids : PLATFORMS.filter((p) => state.selection[p.id]).map((p) => p.id);
  let variants = buildPushVariants({
    selected: selectedIds,
    title: payload.title,
    docId: state.currentId,
    article: { markdown, images: pushImages, theme: state.theme, buildSegments }
  });
  // 设置里给掘金选了主题：只改推送变体，原稿里不写这段文件头
  const juejinTheme = getJuejinThemeId();
  if (juejinTheme && selectedIds.includes("juejin")) {
    variants = variants || {};
    variants.juejin = { ...(variants.juejin || {}), markdown: withJuejinTheme(payload.markdown, juejinTheme) };
  }
  if (variants) payload.variants = variants;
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
  let allowed = null;
  try {
    allowed = await pushPanel().beforeStart(chosen.map((p) => p.id), { retry: !!opts.retryOf });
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
    payload = await buildPayload(chosen.map((p) => p.id));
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
  const unresolved = missingImages(state.markdown, state.images);
  if (unresolved.length) {
    toast(`有 ${unresolved.length} 张图片没匹配到本地文件，会保留原路径`);
  }
  if (sizeCheck.level === "warn") toast(sizeCheck.message);

  els.btnStartPush.disabled = true;
  els.btnStartPush.textContent = "启动中…";

  // 等后台回执期间（SW 刚被唤醒时可能要重发几次）⌘Enter 再按也不重复起任务
  pushPreparing = true;
  try {
    // U5：任务记下推的是哪篇；U7：retryOf 让其余平台的回执带进新任务
    const res = await startPushJob(chosen.map((p) => p.id), payload, {
      doc: pushPanel().docMeta(),
      retryOf: opts.retryOf || null
    });
    if (!res || !res.ok) {
      resetPushButton();
      toast((res && res.error) || "任务启动失败", { tone: "error" });
      return;
    }
    state.job = res.job;
    state.jobSeenAt = Date.now();
    startJobView(res.job);
    pushPanel().onStarted(res);
  } catch (e) {
    resetPushButton();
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

/* ------------------------------------------------------------------ */
/* 编辑器增强：撤销历史 / 斜杠菜单 / 选区工具条 / 列表续行              */
/* ------------------------------------------------------------------ */

const HISTORY_LIMIT = 200;
let historyStates = [];
let historyIndex = -1;
let historyTimer = null;
/* P0-1：每一步除了 Markdown 还记光标和滚动位置 { value, mode, caret, scrollTop, before }：
 *   caret  = 提交时的光标（重做回到这里）
 *   before = 这一步改动开始前的光标（撤销回到这里）
 * historyDirty：上次提交之后有没有改过；没改过时光标一动（selectionchange / beforeinput）就更新 historyBefore。 */
let historyBefore = null;
let historyDirty = false;

/** 当前光标 / 选区和滚动位置；富文本走 block-ops 的路径记录，源码记 selectionStart/End */
function captureHistoryCaret() {
  if (!els.wysiwyg || !els.mdInput) return null;
  if (isRich()) {
    const snap = captureCaret();
    return snap ? { ...snap, mode: "rich" } : null;
  }
  const ta = els.mdInput;
  return { mode: "source", selStart: ta.selectionStart, selEnd: ta.selectionEnd, scrollTop: ta.scrollTop };
}

/** 改动开始前记下光标：只在「上次提交后还没改过」时更新，开始打字之后就定住 */
function noteHistoryCaret() {
  if (!historyDirty) historyBefore = captureHistoryCaret();
}

function initHistoryCaret() {
  const rich = els.wysiwyg;
  const ta = els.mdInput;
  rich.addEventListener("beforeinput", noteHistoryCaret, true);
  ta.addEventListener("beforeinput", noteHistoryCaret, true);
  ta.addEventListener("input", () => {
    historyDirty = true;
  });
  document.addEventListener("selectionchange", () => {
    if (isRich() && !historyDirty && document.activeElement === rich) noteHistoryCaret();
  });
}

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
  const caret = captureHistoryCaret();
  const cur = historyStates[historyIndex];
  if (!cur || canonMarkdown(cur.value) !== canonMarkdown(value)) {
    historyStates = historyStates.slice(0, historyIndex + 1);
    historyStates.push({ value, mode: state.mode, caret, scrollTop: caret ? caret.scrollTop : 0, before: historyBefore });
    if (historyStates.length > HISTORY_LIMIT) historyStates.shift();
    historyIndex = historyStates.length - 1;
    updateHistoryButtons();
  }
  // 改 DOM 前的那次 commitHistory 也走到这里：此刻的光标就是下一步的「改动前」
  historyDirty = false;
  historyBefore = caret;
}

function scheduleHistoryCommit() {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(commitHistory, 500);
}

function resetHistory() {
  clearTimeout(historyTimer);
  historyStates = [{ value: state.markdown, mode: state.mode, caret: null, scrollTop: 0, before: null }];
  historyIndex = 0;
  historyDirty = false;
  historyBefore = null;
  updateHistoryButtons();
}

/** 套用一步历史，并把光标 / 视口放回 caret 记的位置（P0-1）；没有记录时光标落在视口顶部那一块，视口不跳 */
function applyHistory(snap, caret) {
  clearTimeout(historyTimer);
  state.markdown = snap.value;
  if (isRich()) {
    renderRich();
    restoreCaret(caret && caret.mode === "rich" ? caret : null);
  } else {
    const ta = els.mdInput;
    const keep = ta.selectionStart;
    const len = snap.value.length;
    ta.value = snap.value;
    ta.focus({ preventScroll: true });
    if (caret && caret.mode === "source") {
      ta.setSelectionRange(Math.min(caret.selStart, len), Math.min(caret.selEnd, len));
      ta.scrollTop = caret.scrollTop;
    } else {
      ta.setSelectionRange(Math.min(keep, len), Math.min(keep, len));
    }
  }
  scheduleRender();
  autosave();
  updateHistoryButtons();
  hideBubble();
  closeSlash();
  historyDirty = false;
  historyBefore = captureHistoryCaret();
}

function undoEdit() {
  // AI 改写是一层临时预览：第一下撤销先把它放回原文（不占历史）
  if (isAIPreviewActive()) {
    cancelAIPreview();
    return;
  }
  commitHistory();
  if (historyIndex > 0) {
    // 撤销回到「这一步改动开始前」的光标；没记到就用上一步提交时的光标
    const from = historyStates[historyIndex];
    historyIndex -= 1;
    const to = historyStates[historyIndex];
    applyHistory(to, from.before || to.caret);
  }
}

function redoEdit() {
  if (isAIPreviewActive()) {
    cancelAIPreview();
    return;
  }
  if (historyIndex < historyStates.length - 1) {
    historyIndex += 1;
    const to = historyStates[historyIndex];
    applyHistory(to, to.caret);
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

let slashToken = null; // 正文里 "/xxx" 底下那块浅色底 +「继续输入可筛选」

function openSlash(opts) {
  Object.assign(slash, { open: true, query: "", active: 0, missFrom: -1, composing: false }, opts);
  renderSlashMenu();
  els.slashMenu.classList.remove("hidden");
  positionSlash();
}

function renderSlashMenu() {
  const menu = els.slashMenu;
  // AI 续写只在所见即所得模式出现；源码模式没有块光标，先不给这个入口
  const groups = searchSlash(slash.query, { turnInto: slash.rich })
    .map((g) => {
      if (slash.rich) return g;
      const items = g.items.filter((item) => !item.richOnly);
      return items.length ? { group: g.group, items } : null;
    })
    .filter(Boolean);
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
      // P2-1：预览卡按 key 找条目说明和示例
      row.dataset.key = item.key;
      if (item.turn) row.dataset.turn = "1";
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
  close.innerHTML = `<span class="slash-label">关闭菜单</span><span class="slash-hint">Esc</span>`;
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
  previewSlashRow(els.slashMenu.querySelector(`.slash-item[data-index="${slash.active}"]`));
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
 * 正文里的 "/xxx"：Notion 给它垫一块浅色底，没输入搜索词时后面跟一句灰色的「继续输入可筛选」。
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

  // 先显示出来再量「继续输入可筛选」的宽度，隐藏状态下量出来是 0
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
  // P2-3：「/目录」按文中的标题生成静态目录（toc.js），已有目录时问要不要替换
  if (item.action === "toc") {
    runTocSource({ ta, start, end, commitHistory, afterChange: onSourceSlashChange, toast });
    return;
  }
  commitHistory();
  // 和 Notion 一样：选中后 "/xxx" 这段指令本身不留下
  const insert = item.action === "image" || EDITOR_COMMANDS.has(item.action) ? "" : item.md || "";
  ta.value = ta.value.slice(0, start) + insert + ta.value.slice(end);
  const caret = start + (item.caret != null ? item.caret : insert.length);
  ta.focus();
  ta.setSelectionRange(caret, caret);
  state.markdown = ta.value;
  scheduleRender();
  autosave();
  commitHistory();
  if (item.action === "image") els.imageInput.click();
  // 快捷键 / 查找 / 替换 / 专注模式 / 历史版本 / 全部折叠（C1 / UI-66，和「⋯ 更多」同一组命令）
  runEditorCommand(item.action);
}

/** 源码框被斜杠菜单（目录）改过之后：同步 Markdown + 记一步历史 */
function onSourceSlashChange() {
  state.markdown = els.mdInput.value;
  scheduleRender();
  autosave();
  commitHistory();
}

/* ---------------- 选区工具条 ---------------- */

let bubbleRange = null;
// AI 改写预览时编辑区是锁着的；连按按键只提示一次，别刷屏
let aiLockToastAt = 0;

/* 按钮提示里的快捷键经 platformKey 输出：Mac 写 ⌘⇧，Windows 写 Ctrl+Shift+（UI-52） */
const BUBBLE_ITEMS = [
  { action: "bold", html: "<b>B</b>", label: "加粗", key: "⌘B" },
  { action: "italic", html: "<i>I</i>", label: "斜体", key: "⌘I" },
  { action: "underline", html: "<u>U</u>", label: "下划线", key: "⌘U" },
  { action: "strike", html: "<s>S</s>", label: "删除线", key: "⌘⇧S" },
  { action: "code", html: "&lt;/&gt;", label: "行内代码", key: "⌘E" },
  { action: "highlight", html: HIGHLIGHT_ICON, label: "高亮", key: "⌘⇧H" },
  {
    action: "link",
    html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2-2a5 5 0 0 0-7.07-7.07l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.07 0l-2 2a5 5 0 0 0 7.07 7.07l1.1-1.1"/></svg>',
    label: "超链接",
    key: "⌘K"
  }
];
// UI-63：只改格式的按钮点完浮条留着（亮起状态跟着刷新），可以连着加粗再高亮；超链接 / 出卡片会开新面板，照旧收起
const BUBBLE_KEEP = new Set(["bold", "italic", "underline", "strike", "code", "highlight"]);

function buildBubble(rich) {
  const bar = els.bubbleBar;
  bar.innerHTML = "";
  // P1-3：最左边「正文 ▾」块类型下拉（block-select.js）；源码模式不显示
  if (rich) mountBubbleTurn(bar);
  BUBBLE_ITEMS.forEach((it) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bubble-btn";
    btn.dataset.action = it.action;
    btn.innerHTML = it.html;
    btn.title = `${it.label}（${platformKey(it.key)}）`;
    btn.setAttribute("aria-label", it.label);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      // 源码模式：浮层抢焦点时选区会漂移，先恢复成展示时的范围
      if (!rich && bubbleRange) {
        els.mdInput.focus();
        els.mdInput.setSelectionRange(bubbleRange.start, bubbleRange.end);
      }
      applyTool(it.action);
      // UI-63：编辑模式下格式按钮不收浮条，原地刷新（不能重建：按下的按钮被换掉，document 的 mousedown 会当成点在外面）。
      // 源码模式是包一层标记、没有「再点取消」，连点会叠出 ****，照旧收起
      if (rich && BUBBLE_KEEP.has(it.action)) refreshBubbleRich();
      else hideBubble();
    });
    bar.appendChild(btn);
  });
  // AI 写作（Notion 的 Improve writing）：选中文字后直接点；结果在原文里显示词级 diff
  if (rich) {
    const aiBtn = document.createElement("button");
    aiBtn.type = "button";
    aiBtn.className = "bubble-btn bubble-btn-ai";
    aiBtn.innerHTML = `${AI_SPARK_ICON}<span>提升写作</span>`;
    aiBtn.title = "用 AI 提升这段文字";
    aiBtn.setAttribute("aria-label", "提升写作（AI）");
    aiBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      hideBubble();
      improveSelection();
    });
    bar.appendChild(aiBtn);
  }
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

/**
 * UI-63：浮条以选区为中心（left = 中点 − 宽 / 2），再夹进视口；原来把中点当成左边缘，整条偏右。
 * 默认在选区上方，上方放不下才放到选区下面（原来硬夹在 12px，会盖住选中的字）。两种模式同一规则。
 * @param {{left:number,width:number,top:number,bottom:number}} rect 选区外框（视口坐标）
 */
function placeBubble(rect) {
  const bar = els.bubbleBar;
  const width = bar.offsetWidth || 150;
  const height = bar.offsetHeight || 34;
  const mid = rect.left + rect.width / 2;
  const left = Math.min(Math.max(12, mid - width / 2), window.innerWidth - width - 12);
  let top = rect.top - height - 8;
  if (top < 12) top = Math.min(rect.bottom + 8, window.innerHeight - height - 12);
  bar.style.left = `${Math.round(left)}px`;
  bar.style.top = `${Math.round(Math.max(12, top))}px`;
}

function updateBubble() {
  if (isRich()) return updateBubbleRich();

  const ta = els.mdInput;
  const hasSel = ta.selectionStart !== ta.selectionEnd;
  if (!hasSel || document.activeElement !== ta) return hideBubble();
  bubbleRange = { start: ta.selectionStart, end: ta.selectionEnd };
  // 同一行：以首尾两点的中点为中心；跨行：以源码框为中心（和编辑模式里整行选区的外框一致）
  const a = caretCoords(ta.selectionStart);
  const b = caretCoords(ta.selectionEnd);
  const box = ta.getBoundingClientRect();
  const oneLine = Math.abs(a.y - b.y) < a.lh / 2;
  const rect = oneLine
    ? { left: a.x, width: Math.max(0, b.x - a.x), top: a.y, bottom: a.y + a.lh }
    : { left: box.left, width: box.width, top: a.y, bottom: b.y + b.lh };
  buildBubble(false);
  placeBubble(rect);
}

/** 选区能不能挂浮条：在编辑区里、没折叠、不在代码块里（P0-4：行内格式在代码里存不下）。能就返回 range */
function bubbleRangeRich() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!els.wysiwyg.contains(range.commonAncestorContainer)) return null;
  const common = range.commonAncestorContainer;
  const commonEl = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
  if (commonEl && commonEl.closest("pre")) return null;
  const rect = range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) return null;
  return range;
}

/** 已经生效的格式按钮亮起来，再点一下就取消 */
function paintBubbleStates(range) {
  const on = inlineStates(range, els.wysiwyg);
  on.highlight = highlightActive(range, els.wysiwyg);
  els.bubbleBar.querySelectorAll(".bubble-btn[data-action]").forEach((btn) => {
    const active = !!on[btn.dataset.action];
    btn.classList.toggle("is-on", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function updateBubbleRich() {
  const range = bubbleRangeRich();
  if (!range) return hideBubble();
  buildBubble(true);
  hideLinkPill(); // 链接条也在文字上方，两条别叠在一起
  paintBubbleStates(range);
  placeBubble(range.getBoundingClientRect());
}

/** UI-63：点过格式按钮后原地刷新：亮起状态和位置（加粗后选区宽度会变），按钮不重建 */
function refreshBubbleRich() {
  const range = bubbleRangeRich();
  if (!range || els.bubbleBar.classList.contains("hidden")) return hideBubble();
  paintBubbleStates(range);
  placeBubble(range.getBoundingClientRect());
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
  // P1-8 / E22：待办续出「- [ ] 」、空项结束列表、`1)` 编号和引用 `>` 也续行（规则在 todo.js）
  const act = sourceListContinuation(line);
  if (!act) return;
  e.preventDefault();
  commitHistory();
  if (act.replace != null) ta.setRangeText(act.replace, lineStart, pos, "end");
  else ta.setRangeText(act.insert, pos, pos, "end");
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
    autoFormat = null;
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
  slashToken = document.createElement("div");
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
        aiLockToastAt = now;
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
        aiLockToastAt = now;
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

/* ------------------------------------------------------------------ */
/* 富文本编辑：命令与结构化回车                                        */
/* ------------------------------------------------------------------ */

function replaceBlockTag(el, tag) {
  const next = document.createElement(tag);
  for (const attr of [...el.attributes]) next.setAttribute(attr.name, attr.value);
  next.innerHTML = el.innerHTML;
  el.replaceWith(next);
  applyTagStyle(next);
  placeCaretEnd(next);
  return next;
}

/* ---------------- 链接：文案和 URL 都能改 ---------------- */

let linkDialog = null;
let linkPill = null;
let linkPillAnchor = null;
let linkPillTimer = null;
let linkPillShowTimer = null;
// UI-64：悬停约 300ms 才出（鼠标划过一串链接不会一个个弹出来），离开约 200ms 收起；指针挪进浮条就留着
const LINK_PILL_SHOW_MS = 300;
const LINK_PILL_HIDE_MS = 200;
// UI-55：「取消链接」在悬停条和链接面板里用同一个断链图标
const UNLINK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 15 7 17a3.5 3.5 0 0 1-5-5l2-2"/><path d="m15 9 2-2a3.5 3.5 0 0 1 5 5l-2 2"/><path d="M4 20 20 4"/></svg>';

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
      <button type="button" class="link-pill-icon" data-act="edit" title="编辑链接（${platformKey("⌘K")}）" aria-label="编辑链接">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>
      </button>
      <button type="button" class="link-pill-icon" data-act="remove" title="取消链接（文字留着）" aria-label="取消链接">
        ${UNLINK_ICON}
      </button>
      <span class="link-pill-sep" aria-hidden="true"></span>
      <button type="button" class="link-pill-icon" data-act="copy" title="复制链接" aria-label="复制链接">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
      </button>
    </span>`;
  el.addEventListener("mouseenter", () => clearTimeout(linkPillTimer));
  // UI-64：离开浮条也等一下再收，挪回链接上还能接着用
  el.addEventListener("mouseleave", () => scheduleHideLinkPill());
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
    // 只拆掉 <a>，里面的粗体、斜体留着（E11）
    anchor.replaceWith(...anchor.childNodes);
    parent.normalize();
    syncFromRich();
    hideLinkPill();
    toast("已取消链接");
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
  clearTimeout(linkPillShowTimer);
  dropLinkPill();
}

/** 只收起当前这条；不取消等着出的下一条（从链接 A 直接挪到相邻的链接 B 时，B 照常出） */
function dropLinkPill() {
  if (linkPill) linkPill.classList.add("hidden");
  linkPillAnchor = null;
}

function linkPillShown(anchor) {
  return !!linkPill && !linkPill.classList.contains("hidden") && (!anchor || linkPillAnchor === anchor);
}

/** 选区浮条开着时不出链接条：两条都放在文字上方，会叠在一起 */
function bubbleShown() {
  return !!els.bubbleBar && !els.bubbleBar.classList.contains("hidden");
}

/**
 * point：悬停时的指针位置。链接折行时按指针所在那一行定位，不按整个链接的外框（会跨两行）。
 * UI-64：默认放在链接上方，不挡住下面正要读的那一行；上方贴到编辑区顶边放不下时才放下面。
 */
function showLinkPill(anchor, point = null) {
  if (!anchor || !anchor.isConnected || linkDialog || bubbleShown()) return;
  const el = ensureLinkPill();
  linkPillAnchor = anchor;
  const href = anchor.getAttribute("href") || "";
  el.querySelector("span").textContent = href || "链接";
  el.classList.remove("hidden");
  const lines = [...anchor.getClientRects()].filter((x) => x.width || x.height);
  const r =
    (point && lines.find((x) => point.y >= x.top - 1 && point.y <= x.bottom + 1)) || lines[0] || anchor.getBoundingClientRect();
  const w = el.offsetWidth || 240;
  const h = el.offsetHeight || 30;
  const left = Math.min(Math.max(12, r.left), window.innerWidth - w - 12);
  const minTop = Math.max(12, els.wysiwyg ? els.wysiwyg.getBoundingClientRect().top : 12);
  let top = r.top - h - 6;
  if (top < minTop) top = r.bottom + 6;
  if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 6);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

/** UI-64：悬停意图，停够 LINK_PILL_SHOW_MS 才出；期间移开就作罢 */
function scheduleShowLinkPill(anchor, point) {
  clearTimeout(linkPillShowTimer);
  linkPillShowTimer = setTimeout(() => showLinkPill(anchor, point), LINK_PILL_SHOW_MS);
}

function scheduleHideLinkPill(delay = LINK_PILL_HIDE_MS) {
  clearTimeout(linkPillShowTimer);
  clearTimeout(linkPillTimer);
  if (!linkPillShown()) return;
  linkPillTimer = setTimeout(dropLinkPill, delay);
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
  let originalHtml = "";
  // 新建链接时原来选中的那段内容（带格式）：取消时原样放回（E10 / E11）
  let removedFrag = null;

  if (anchor) {
    originalHref = anchor.getAttribute("href") || "";
    originalText = anchor.textContent || "";
    originalHtml = anchor.innerHTML;
  } else {
    if (!sel || !sel.rangeCount || !els.wysiwyg.contains(sel.anchorNode)) {
      toast("先把光标放在正文里，或者选中一段文字");
      return null;
    }
    range = sel.getRangeAt(0).cloneRange();
    // E11：跨段的选区只取第一段，别把两段并成一段
    const startBlock = blockOf(range.startContainer);
    if (startBlock && !startBlock.contains(range.endContainer)) range.setEnd(startBlock, startBlock.childNodes.length);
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
  // UI-55：字段叫「网址 / 显示文字」（「链接标题」改的其实是正文里显示的字）；取消链接和悬停条同一个断链图标
  pop.innerHTML = `
    <label class="link-pop-field">
      <span>网址</span>
      <input class="link-pop-input" data-field="url" type="text" maxlength="2000" spellcheck="false" placeholder="粘贴链接或输入网址" />
    </label>
    <label class="link-pop-field">
      <span>显示文字</span>
      <input class="link-pop-input" data-field="text" type="text" maxlength="200" spellcheck="false" placeholder="正文里显示的文字" />
    </label>
    <p class="link-pop-error" role="alert" hidden></p>
    <div class="link-pop-foot">
      <button type="button" class="link-pop-remove" title="去掉链接，文字留着">
        ${UNLINK_ICON}
        取消链接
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

  // UI-61：错误节点靠 hidden 属性收起（cards.css [hidden]{display:none}），原来只切 class，错误永远显示不出来
  const showError = (text) => {
    const was = !errorEl.hidden;
    errorEl.textContent = text || "";
    errorEl.hidden = !text;
    if (text) urlField.setAttribute("aria-invalid", "true");
    else urlField.removeAttribute("aria-invalid");
    // 面板高度变了：放在选区上方时要跟着挪，别盖住选区
    if (was !== !!text && !closed) position();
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
    applyTagStyle(a);
    removedFrag = range.extractContents();
    if (selected && draftText === selected) {
      // E11：标题没改过，就把选中的内容原样包进链接，粗体、斜体、首尾空格都保留
      const copy = removedFrag.cloneNode(true);
      copy.querySelectorAll("a").forEach((inner) => inner.replaceWith(...inner.childNodes));
      a.appendChild(copy);
    } else {
      a.textContent = draftText || draftHref || "链接文字";
    }
    range.insertNode(a);
    created = a;
    removeBtn.hidden = false;
    return a;
  };

  /** URL 改了才动 href；新链接在第一次拿到合法 URL 时才真正插入。quiet：不合法时不报错（边打字边应用时用） */
  const applyUrl = ({ quiet = false } = {}) => {
    const raw = urlField.value.trim();
    if (!raw) {
      if (!quiet) showError("请填写网址");
      return false;
    }
    // 已有链接的地址没动过（或改回原样）：照原样放行。导入的 ftp://、相对路径这类不在白名单里，也不该拦住只改文字的人
    if (anchor && raw === originalHref.trim()) {
      showError("");
      if (anchor.getAttribute("href") !== originalHref) {
        touchHistory();
        anchor.setAttribute("href", originalHref);
      }
      return true;
    }
    const href = safeLinkHref(raw);
    if (!href) {
      if (!quiet) showError("网址格式不对：可以填 https:// 开头的地址、example.com 这样的域名、mailto: 或 #锚点");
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
    // 已有链接：合法就实时更新；新链接：合法时才插入。
    // UI-61：打字途中不报错（每敲一个字闪一次红字），只清掉旧错误；回车或失焦时才校验
    if (!errorEl.hidden) showError("");
    if (urlField.value.trim()) applyUrl({ quiet: true });
  });
  urlField.addEventListener("blur", () => {
    if (!closed && urlField.value.trim()) applyUrl();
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
        // 只在文字真被改过时才还原，别把链接里的粗体、斜体压平（E11）
        if (anchor.innerHTML !== originalHtml) anchor.innerHTML = originalHtml;
      } else if (created) {
        // 新建的链接取消：原来选中的内容原样放回；空光标插的占位字直接删掉（E10）
        if (removedFrag && removedFrag.childNodes.length) created.replaceWith(removedFrag);
        else created.remove();
        syncFromRich();
      }
    } else if (commit) {
      applyText();
      const raw = urlField.value.trim();
      // UI-61：点面板外面关掉时地址不对也要说一声（原来新链接悄悄没了，旧链接的改动也悄悄作废）
      if ((anchor || created || raw) && !applyUrl({ quiet: true })) {
        const why = !raw ? "没填网址" : safeLinkHref(raw) ? "选区已经丢失" : "链接地址不对";
        toast(anchor || created ? `${why}，链接还是原来的地址` : `${why}，没有添加`, { tone: "error" });
      }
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
      const ok = applyUrl();
      applyText();
      // UI-61：地址不对就留着面板、亮出原因，焦点回到网址框去改
      if (!ok) {
        if (document.activeElement !== urlField) urlField.focus({ preventScroll: true });
        return;
      }
      close();
    }
  };

  pop.addEventListener("mousedown", (e) => e.stopPropagation());
  removeBtn.addEventListener("click", () => {
    const target = anchor || created;
    if (!target) return;
    touchHistory();
    // 移除链接只拆掉 <a>，里面的粗体、斜体留着（E11）
    target.replaceWith(...target.childNodes);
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
      mergeAdjacentLists(next);
    }
    return block;
  }
  const li = document.createElement("li");
  li.innerHTML = block.innerHTML;
  if (!li.textContent.trim() && !li.querySelector("img")) li.innerHTML = "<br>";
  applyTagStyle(li);
  const list = document.createElement(tag);
  applyTagStyle(list);
  list.appendChild(li);
  block.replaceWith(list);
  // 紧挨着同类列表就并进去，视觉上是同一串，不会断成两个列表（合并逻辑和块移动共用，在 block-ops.js）
  mergeAdjacentLists(list);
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
  // 行内格式按选区起点所在的块处理（反向拖选时 anchor 在后面那块）
  const startBlock = blockOf(sel.getRangeAt(0).startContainer) || block;
  // P0-1：一次操作只占一步撤销（改之前提交一次，改完同步后再提交一次）
  commitHistory();
  // 标题 / 表头里的加粗不走 execCommand：主题本来就是粗体，execCommand 会生成 font-weight:normal 的 span，
  // 界面去粗了 Markdown 却没变（E15）。这里手动包上 / 拆掉 <strong>，存成 `## **x**`
  if (action === "bold" && startBlock && /^(H[1-6]|TH)$/.test(startBlock.tagName)) {
    cleanZwsp();
    afterInlineToggle(toggleInlineTag({ block: startBlock, tag: "strong", match: ["STRONG", "B"], applyTagStyle }));
    syncFromRich();
    commitHistory();
    return;
  }
  const exec = { bold: "bold", italic: "italic", underline: "underline", strike: "strikeThrough" }[action];
  if (exec) {
    document.execCommand(exec);
    syncFromRich();
    commitHistory();
    return;
  }

  switch (action) {
    case "code":
      toggleInlineCode(startBlock);
      break;
    case "highlight":
      // P1-5：⌘⇧H / 浮条荧光笔，再按一次取消；代码块里不处理
      if (startBlock && !startBlock.closest("pre")) {
        cleanZwsp();
        afterInlineToggle(toggleInlineTag({ block: startBlock, tag: "mark", match: ["MARK"], applyTagStyle }), "高亮不能跨段，只处理了第一段");
      }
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
  commitHistory();
}

/** ⌘E / 浮条「行内代码」：选区在 code 里就去掉外壳，否则只在一个块里包 <code>；代码块里不处理（P0-4） */
function toggleInlineCode(block) {
  if (!block || block.closest("pre")) return;
  cleanZwsp();
  afterInlineToggle(toggleInlineTag({ block, tag: "code", match: ["CODE"], textOnly: true, applyTagStyle }), "行内代码不能跨段，只包了第一段");
}

function afterInlineToggle(res, crossedText = "格式不能跨段，只处理了第一段") {
  if (!res) return;
  // 光标后面垫的零宽空格交给 cleanZwsp：一打字就删掉
  if (res.zwsp) zwspNode = res.zwsp;
  if (res.error) toast(res.error);
  else if (res.crossed) toast(crossedText);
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

/** 列表项拆开后收拾里面的段落：拆空的 <p> 删掉（只剩它时垫 <br>），开头是子列表时垫一行 */
function tidyListItem(li) {
  if (!li || !li.isConnected || li.tagName !== "LI") return;
  [...li.children]
    .filter((c) => /^(P|DIV)$/.test(c.tagName) && isBlankBlock(c))
    .forEach((p) => {
      if (li.children.length > 1) p.remove();
      else p.innerHTML = "<br>";
    });
  const first = li.firstElementChild;
  if (!first) {
    if (!li.textContent.replace(ZWSP_RE, "").trim()) li.innerHTML = "<br>";
    return;
  }
  if (first.tagName !== "UL" && first.tagName !== "OL") return;
  for (let n = li.firstChild; n && n !== first; n = n.nextSibling) {
    if (n.nodeValue && n.nodeValue.replace(ZWSP_RE, "").trim()) return;
  }
  li.prepend(document.createElement("br"));
}

/** 松散列表项里按回车：和普通列表项一样拆成两项，光标放进新项的第一段 */
function splitLooseListItem(li) {
  const empty = !li.textContent.replace(ZWSP_RE, "").trim() && !li.querySelector("img");
  splitListItem(li);
  if (empty) return;
  const next = li.nextElementSibling;
  tidyListItem(li);
  tidyListItem(next);
  const first = next && next.firstElementChild;
  if (first && /^(P|DIV)$/.test(first.tagName) && listItemHostOf(first) === next) placeCaretStart(first);
}

function splitRichBlock() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  const block = blockOf(range.startContainer);
  if (!block) return;

  if (block.tagName === "PRE") {
    // P1-6：新行继承上一行的缩进；最后一行是空行时再按回车，跳出代码块（code-tools.js）
    codeEnter(block);
    return;
  }
  if (block.tagName === "LI") {
    splitListItem(block);
    syncFromRich();
    return;
  }
  // 松散列表（li > p）：回车拆的是列表项，不在列表项里另起段落（R15 / P0-2）
  if (/^(P|DIV)$/.test(block.tagName) && block.parentElement && block.parentElement.tagName === "LI") {
    splitLooseListItem(block.parentElement);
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
  // 光标在文字节点开头时 cloneContents 会带出一个空文本节点，不能按 childNodes 判断（否则这里永远不生效，
  // 退格全交给浏览器）；行首之前真有东西的只有字、图片和换行
  if (before.toString().replace(ZWSP_RE, "") !== "" || before.cloneContents().querySelector("img, br")) return false;

  const empty = !block.textContent.trim() && !block.querySelector("img");
  const prev = block.previousElementSibling;
  // P2-2：上一块藏在折叠区里（光标在折叠标题下一节的开头）：先展开，别把字并进看不见的块里
  if (prev && isFoldHidden(prev)) unfoldAt(prev);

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

  // 上一块是空段落：直接删掉它，光标留在当前块开头（E12：以前并出一行 <br>，要按两次）
  if (isBlankBlock(prev)) {
    prev.remove();
    placeCaretStart(block);
    return true;
  }
  // 当前块是空的：删掉它，光标回到上一块末尾，别把占位 <br> 带过去
  if (isBlankBlock(block)) {
    block.remove();
    placeCaretEnd(prev);
    return true;
  }
  // 上一块末尾的占位 <br> 先去掉，否则并过来的字会落到下一行
  if (prev.lastChild && prev.lastChild.nodeName === "BR") prev.lastChild.remove();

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
  // 只剩空白文字（markdown-it 留的换行）时不拆，免得多出一个空列表 / 空引用
  if (rest.some((n) => n.nodeType === Node.ELEMENT_NODE || (n.nodeValue || "").trim())) {
    const tail = box.cloneNode(false);
    // 有序列表断开后，后半截接着原来的序号往下数，别从 1 重来
    if (box.tagName === "OL") {
      let count = 0;
      for (let n = box.firstElementChild; n; n = n.nextElementSibling) {
        if (n.tagName === "LI") count += 1;
        if (n === child) break;
      }
      tail.setAttribute("start", String((parseInt(box.getAttribute("start"), 10) || 1) + count));
    }
    rest.forEach((n) => tail.appendChild(n));
    box.after(tail);
  }
  return box;
}

/** 列表项拆成独立的段落，原列表在它前后断开 */
function liftListItem(li) {
  const list = li.parentElement;
  splitContainerAfter(li);
  let p = document.createElement("p");
  const nested = [];
  // 松散列表项（li > p、列表里的代码块 / 引用）：块原样搬出来，别把 <p> 套进 <p>
  const blocks = [];
  [...li.childNodes].forEach((n) => {
    const el = n.nodeType === Node.ELEMENT_NODE ? n : null;
    if (el && (el.tagName === "UL" || el.tagName === "OL")) nested.push(n);
    else if (el && LIFT_BLOCK_TAGS.has(el.tagName)) blocks.push(n);
    else if (!blocks.length) p.appendChild(n);
    else if (!(n.nodeType === Node.TEXT_NODE && !n.nodeValue.trim())) {
      const q = document.createElement("p");
      q.appendChild(n);
      blocks.push(q);
    }
  });
  const blankP = (el) => !el.textContent.replace(ZWSP_RE, "").trim() && !el.querySelector("img");
  if (blankP(p) && blocks.length && /^(P|DIV)$/.test(blocks[0].tagName)) p = blocks.shift();
  if (blocks.length ? blankP(p) : isBlankBlock(p)) p.innerHTML = "<br>";
  applyTagStyle(p);
  list.after(p);
  let ref = p;
  [...blocks, ...nested].forEach((n) => {
    if (/^(P|DIV)$/.test(n.tagName)) applyTagStyle(n);
    ref.after(n);
    ref = n;
  });
  li.remove();
  if (!list.children.length) list.remove();
  return p;
}

const LIFT_BLOCK_TAGS = new Set(["P", "DIV", "FIGURE", "PRE", "BLOCKQUOTE", "TABLE", "HR", "H1", "H2", "H3", "H4", "H5", "H6"]);

/** 在当前块下面插一个空段落；列表项、引用里的段落会先把容器断开 */
function insertEmptyBlockAfter(block) {
  // 松散列表项（li > p）里的段落按列表项处理：新段落起在列表外面，不塞进列表项
  if (/^(P|DIV)$/.test(block.tagName) && block.parentElement && block.parentElement.tagName === "LI") {
    block = block.parentElement;
  }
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
  // 转成提示框时引用留着（makeCallout 把整个引用变成提示框）
  // opts.keepQuote：提示框 / 引用里打 `- ` 变列表时，列表留在框里
  if (quote && key !== "quote" && key !== "callout" && !opts.keepQuote && quote.children.length === 1) quote.replaceWith(el);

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
    case "callout":
      // P1-4：包成提示框（引用里的段落：整个引用变成提示框），默认 TIP
      return makeCallout(el, opts.type || "tip");
    default:
      return el;
  }
}

/* ---------------- ⌘⌥0–9 / 块菜单「转换成」（P0-5，经 block-ops.js 的 runBlockCommand 调用） ---------------- */

/** 块现在的类型（和 turnInto 的 key 同一套）；表格、分隔线、只有图片的段落转不了，返回 null */
function turnKindOf(block) {
  if (!block || block.closest("table") || block.tagName === "HR") return null;
  if (block.tagName === "PRE") return "code";
  if (block.tagName === "LI") {
    if (block.hasAttribute("data-checked")) return "todo";
    return block.parentElement && block.parentElement.tagName === "OL" ? "ol" : "ul";
  }
  if (/^H[1-6]$/.test(block.tagName)) return block.tagName.toLowerCase();
  if (block.querySelector("img") && !block.textContent.replace(/[\s\u200b]/g, "")) return null;
  if (block.parentElement && block.parentElement.tagName === "BLOCKQUOTE") {
    return block.parentElement.hasAttribute("data-callout") ? "callout" : "quote";
  }
  return "text";
}

/** 代码块变回段落：一行一行用 <br> 接起来，内容不丢 */
function codeToParagraph(pre) {
  const text = (pre.querySelector("code") || pre).textContent.replace(/\n+$/, "");
  const p = document.createElement("p");
  text.split("\n").forEach((line, i) => {
    if (i) p.appendChild(document.createElement("br"));
    if (line) p.appendChild(document.createTextNode(line));
  });
  if (!text) p.innerHTML = "<br>";
  applyTagStyle(p);
  pre.replaceWith(p);
  return p;
}

/**
 * 把光标所在的块（或块菜单传进来的整块）转成 key 类型；已经是这个类型时回到正文（和 toggleHeading 一致）。
 * 返回转换后光标该在的元素；转不了（表格、分隔线、图片段）返回 null。光标位置由 block-ops 放回原来那个字后面。
 */
function turnBlock(target, key) {
  if (!target || !target.isConnected || !els.wysiwyg.contains(target)) return null;
  let block = target;
  // 整块传进来的引用 / 列表：按第一段 / 第一项处理
  if (block.tagName === "BLOCKQUOTE") block = block.firstElementChild;
  else if (block.tagName === "UL" || block.tagName === "OL") block = block.querySelector("li");
  if (!block) return null;
  if (block.tagName !== "PRE" && block.closest("pre")) block = block.closest("pre");
  block = listItemHostOf(block);
  const kind = turnKindOf(block);
  if (!kind) return null;
  if (key === kind && key !== "text") key = "text";
  // 引用整体算一块：转回正文就把整个引用拆掉
  if (kind === "quote" && (key === "text" || key === "quote")) {
    toggleQuote(block);
    return block.isConnected ? block : null;
  }
  // P1-4 提示框和引用互转只改属性，内容不动；提示框转回正文同样拆掉整块
  if (kind === "callout" && key === "text") {
    toggleQuote(block);
    return block.isConnected ? block : null;
  }
  if (kind === "callout" && key === "quote") {
    clearCallout(block.parentElement);
    return block;
  }
  if (kind === "quote" && key === "callout") {
    setCallout(block.parentElement, "tip");
    return block;
  }
  if (kind === "code") {
    block = codeToParagraph(block);
    if (key === "text") return block;
  }
  return turnInto(block, key) || null;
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
  // P1-5 高亮：两侧紧贴非空白，`a == b ==` 不会被误转
  { re: /(^|[^=\\])==(?=[^\s=])([^=\n]*?[^\s=])==$/, kind: "mark", d: 2 },
  { re: /(^|[^`\\])`([^`\n]+)`$/, kind: "code" }
];
const INLINE_CLOSERS = "*_`~)=";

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

  // P1-4：引用的首段开头打 [!tip] 再按空格 → 提示框（Typora 的写法）；紧接着 ⌘Z 退回字面文字
  const quoteHost = block.parentElement;
  if (block.tagName === "P" && quoteHost && quoteHost.tagName === "BLOCKQUOTE") {
    const type =
      quoteHost.firstElementChild === block && !quoteHost.hasAttribute("data-callout") ? calloutMarkerType(head) : "";
    if (!type) {
      // 提示框 / 引用里打 `- `、`1. `、`[ ] ` 变列表，列表留在框里（框里写「两段加一个列表」）
      if (!/\s$/.test(head)) return false;
      for (const rule of SPACE_RULES) {
        const m = head.match(rule.re);
        if (!m) continue;
        const spec = rule.spec(m);
        if (!["ul", "ol", "todo"].includes(spec.key)) return false;
        convertBlock(block, caret, { ...spec, keepQuote: true });
        return true;
      }
      return false;
    }
    commitHistory();
    const clone = quoteHost.cloneNode(true);
    textRange(block, 0, caret).deleteContents();
    if (isBlankBlock(block)) block.innerHTML = "<br>";
    setCallout(quoteHost, type);
    placeCaretStart(block);
    rememberAutoFormat({ type: "block", key: "callout", el: quoteHost, clone, caret });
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
  const inner = blockOf(range.startContainer);
  // 松散列表项第一段的段首：按列表项处理（先降级成正文），不是并进上一项
  const block = listItemHostOf(inner);
  if (!block || block.closest("table")) return false;
  const before = document.createRange();
  before.setStart(inner, 0);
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
  // P1-7：跳格和加行都在 table-tools.js（新行带上各列的对齐，一步撤销）
  tableTab(cell, dir);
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

  // AI 续写："/xxx" 不留在正文里，也不单独占一步撤销；startContinue 会以清理后的正文为基线
  if (item.action === "ai-continue") {
    const caret = caretIndexIn(block);
    const cut = textRange(block, start, Math.max(caret > start ? caret : typedEnd, start + 1));
    cut.deleteContents();
    if (isBlankBlock(block)) {
      block.innerHTML = "<br>";
      placeCaretStart(block);
    } else {
      cut.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(cut);
    }
    els.wysiwyg.focus({ preventScroll: true });
    syncFromRich();
    continueAtCaret();
    return;
  }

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

  // P2-3「目录」：按文中的二、三级标题插入一段静态目录（已有目录时问「替换上一个目录」）
  if (item.action === "toc") {
    runTocRich({
      root: els.wysiwyg,
      block,
      insertMarkdown: insertMarkdownBlocks,
      htmlFromMarkdown: (md) => editorHtmlFromMarkdown(md, state.images),
      styleTree,
      commitHistory,
      syncFromRich,
      toast,
      placeCaretEnd
    });
    return;
  }

  // 「快捷键」「查找」「查找与替换」「专注模式」「历史版本」「全部折叠 / 展开」（C1 / UI-66）：
  // 只删掉 "/xxx"，执行命令（面板关掉后回到这里）；和「⋯ 更多」菜单同一组命令
  if (EDITOR_COMMANDS.has(item.action)) {
    syncFromRich();
    runEditorCommand(item.action);
    return;
  }

  // 「· 转换成」：整块转换，字留着。和 ⌘⌥0–9、块菜单同一条路（turnBlock）：松散列表项、提示框 ⇄ 引用都按块处理；
  // 已经是这个类型就不动（斜杠菜单里选「转换成标题 2」不该把标题 2 变回正文）
  if (item.turn) {
    if (turnKindOf(listItemHostOf(block)) !== item.key) turnBlock(block, item.key);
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
  // 格式键只认平台主键（Mac ⌘ / Windows Ctrl），且不带 ⇧⌥：
  // Mac 上 Ctrl+B/K/Y 是编辑区自带的移动光标 / 删到行尾 / 粘回，Windows 上 Ctrl+Shift+I 是开发者工具、⌘⇧B 是书签栏
  const platformMod = IS_MAC_KEYS ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const lowerKey = String(e.key || "").toLowerCase();
  if ((!IS_MAC_KEYS && platformMod && !e.shiftKey && !e.altKey && lowerKey === "y") || (mod && e.shiftKey && lowerKey === "z")) {
    e.preventDefault();
    redoEdit();
    return;
  }
  if (platformMod && !e.shiftKey && !e.altKey && ["b", "i", "u", "k"].includes(lowerKey)) {
    e.preventDefault();
    if (lowerKey === "k") {
      hideBubble();
      openLinkDialog();
    } else {
      applyToolRich({ b: "bold", i: "italic", u: "underline" }[lowerKey]);
    }
    return;
  }
  // P0-4：⌘E 行内代码；⌘⇧S / ⌘⇧X 删除线（按 e.code 判断；Mac 上只认 ⌘，Ctrl+E 是编辑区自带的「到行尾」）
  if (platformMod && !e.altKey && !e.isComposing && e.keyCode !== 229) {
    if (!e.shiftKey && (e.code === "KeyE" || e.key.toLowerCase() === "e")) {
      e.preventDefault();
      applyToolRich("code");
      return;
    }
    if (e.shiftKey && (e.code === "KeyS" || e.code === "KeyX")) {
      e.preventDefault();
      e.stopPropagation(); // 别让全局的 ⌘S 顺手再存一次
      applyToolRich("strike");
      return;
    }
    // P1-5：⌘⇧H（Windows：Ctrl+Shift+H）主题高亮，再按一次取消
    if (e.shiftKey && e.code === "KeyH") {
      e.preventDefault();
      e.stopPropagation();
      applyToolRich("highlight");
      return;
    }
  }
  // P1-7：光标在表格单元格里时 ⌘⇧↑/↓ 移动的是整行（table-tools.js），表格外才是移动整块
  if (tableRowMoveKey(e)) {
    closeSlash();
    hideBubble();
    return;
  }
  // P0-5：⌘⇧↑/↓ 移动块、⌘D 复制块、⌘⌥0–9 转换块类型（block-ops.js）；放在斜杠菜单分支之前
  const blockAct = blockKeyAction(e);
  if (blockAct) {
    e.preventDefault();
    closeSlash();
    hideBubble();
    runBlockCommand(blockAct);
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

  // P1-1：没有浮层时 Esc 选中光标所在的块（浮条开着时第一次 Esc 先收起浮条），block-select.js
  if (e.key === "Escape" && !(slash.open && slash.rich) && !linkDialog && blockSelectEsc(e)) return;

  const curBlock = (() => {
    const sel = window.getSelection();
    return sel && sel.anchorNode ? blockOf(sel.anchorNode) : null;
  })();

  // P1-6：⌘A 在代码块里第一次只选中这段代码，再按一次才全选全文（code-tools.js）
  if (curBlock && curBlock.tagName === "PRE" && codeSelectAll(e, curBlock)) return;

  // Tab / Shift+Tab：表格里跳格、列表项缩进、代码块里缩进 / 减少缩进（选中多行时整体处理）；别的地方不让焦点跳走
  if (e.key === "Tab" && !mod && !e.altKey && !e.isComposing) {
    e.preventDefault();
    const cell = curBlock && curBlock.closest("td, th");
    // 松散列表（li > p）里光标在段落上：缩进的是整个列表项（P0-2）
    const tabLi =
      curBlock && curBlock.tagName === "LI"
        ? curBlock
        : curBlock && /^(P|DIV)$/.test(curBlock.tagName) && curBlock.parentElement && curBlock.parentElement.tagName === "LI"
          ? curBlock.parentElement
          : null;
    if (cell) {
      moveTableCell(cell, e.shiftKey ? -1 : 1);
    } else if (tabLi) {
      commitHistory();
      if (e.shiftKey ? outdentListItem(tabLi) : indentListItem(tabLi)) {
        syncFromRich();
        commitHistory(); // 一次缩进算一步撤销（P0-1）
      }
    } else if (curBlock && curBlock.tagName === "PRE") {
      codeTab(curBlock, e.shiftKey);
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

  // P1-7：单元格里 ↩ 跳到下一行同一列（最后一行就加一行），⇧↩ 不换行只提示（E8：原来界面换行、存下来却是空格）
  if (e.key === "Enter" && !mod && !e.altKey && !e.isComposing && e.keyCode !== 229) {
    const cell = curBlock && curBlock.closest("td, th");
    if (cell) {
      e.preventDefault();
      tableEnter(cell, e.shiftKey);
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

  // 落点统一走 insertionAnchor：光标在列表项、表格、引用里时插到最外层容器后面，
  // 光标在标题框时用上次在编辑区里的位置（R15）
  const sel = window.getSelection();
  const spot = sel && sel.rangeCount ? insertionAnchor(sel.anchorNode, sel.anchorOffset) : insertionAnchor(null);
  commitHistory();
  placeBlocksAt(nodes, spot, { replaceBlank: true });

  nodes.forEach((n) => styleTree(n));
  const anchor = nodes[nodes.length - 1];
  if (anchor && anchor.nodeType === Node.ELEMENT_NODE) placeCaretEnd(anchor);
  syncFromRich();
}

/* P0-9 粘贴 / P1-2 复制剪切：判断与清洗都在 paste.js，这里只把编辑器的状态和工具递过去。
 * 懒创建（挂在函数上，不受 const 暂时性死区影响）。 */
function clipboardApi() {
  if (!clipboardApi.api) {
    clipboardApi.api = createClipboard({
      root: () => els.wysiwyg,
      source: () => els.mdInput,
      isRich,
      images: () => state.images,
      addImages: (list) => {
        state.images.push(...list);
        markImagesDirty();
      },
      blockOf,
      applyTagStyle,
      styleTree,
      placeCaretEnd,
      safeLinkHref,
      syncFromRich,
      commitHistory,
      insertSource: (text) => insertAtCursor(text),
      toast
    });
  }
  return clipboardApi.api;
}

function onRichPaste(e) {
  clipboardApi().onRichPaste(e);
}

/** 点空白处：在末尾续写（Notion 的行为） */
function focusRichEnd() {
  const last = els.wysiwyg.lastElementChild;
  // 只有最后一块本来就是空段落 / 空标题时才复用它（分隔线、空列表不能放光标）
  if (last && /^(P|H[1-6])$/.test(last.tagName) && !last.textContent.replace(ZWSP_RE, "").trim() && !last.querySelector("img")) {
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
