/** 墨川 — 设置页 */

import {
  listThemes,
  saveTheme,
  deleteTheme,
  resetTheme,
  isThemeModified,
  makeDraftTheme,
  describeTheme,
  buildStyles,
  applyStyles,
  getDefaultThemeId,
  setDefaultThemeId,
  markColor,
  encodeThemeCode,
  DEFAULT_THEMES
} from "./themes.js";
import { mountAccounts } from "./settings-accounts.js";
import { mountAI } from "./settings-ai.js";
import { mountCleanup, onCleanupShown } from "./settings-cleanup.js";
import { onSyntaxShown } from "./settings-syntax.js";
import { mountBackup, onBackupShown } from "./settings-backup.js";
import { mountThemeCode, copyThemeCode } from "./settings-theme-code.js";
import { mountJuejinTheme } from "./settings-juejin-theme.js";
import { mountAbout } from "./settings-about.js";
/* @dev-only */ import { mountInlineButtons } from "./settings-inline.js"; /* @end-dev-only */
import { mountAutoPublish } from "./settings-publish.js";
import { mountBodyWrap } from "./settings-wrap.js";
import { revealStoreOnly } from "../shared/edition.js";
/* @dev-only */ import { mountAgent } from "./settings-agent.js"; /* @end-dev-only */
// 右侧面板才是这一页的滚动容器（页面不滚），切分栏后滚回顶部
import { scrollSettingsTop } from "./settings-scroll.js";
// 下拉选择器不用系统原生弹层：这页的 4 个 <select> 统一换成自绘下拉
import { upgradeSelect } from "./select-menu.js";
// U16：删除确认统一用自定义弹窗（不再「按钮点两次」）；UI-19：提示统一走 delete-undo.js 的 toast；UI-16：恢复默认给撤销
import { confirmDialog, toast, showUndoToast } from "./delete-undo.js";
// UI-13：编辑类弹窗有改动时点遮罩不关、Esc / × / 取消先问
import { bindBackdropClose, confirmDiscard, modalOpen } from "./push-dialog.js";
import { platformKey, isModKey } from "./keys.js";
import { mountIcons } from "./icons.js";
import { platformIcon } from "../shared/brand-icons.js";

const IMAGE_MODE_KEY = "inkstream:image-ref-mode";
const THEME_TAB_KEY = "inkstream:theme-platform-tab";

/* ------------------------------------------------------------------ */
/* 返回                                                                */
/* ------------------------------------------------------------------ */

// 设置页是「卫星标签」（UI 审计 §6 C6，有意的设计）。入口：
//   · 首页 / 长文 / 图文 / 素材库里点齿轮：nav.js 的 openAppPage 复用已开的设置页，没有才新开（能拿到 opener）
//   · 工具栏弹窗点「设置」：chrome.tabs.create 直接开（没有 opener，带 ?from=popup）
//   · 直接在地址栏打开
// 有来源页就是「返回上一页」（切回来源页、关掉自己），没有来源（弹窗、地址栏）就没得退，改叫「回到首页」。
// UI-26：来源先看标签页的 openerTabId——openAppPage 复用这个标签时会把它改成调用方，
// 所以「从弹窗开的设置页后来被长文复用」也能正确回到长文；window.opener 只记得第一次打开它的那页，留作兜底。
const btnBack = document.getElementById("btn-back");
const fromPopup = new URLSearchParams(location.search).get("from") === "popup";

function liveWindowOpener() {
  try {
    return !fromPopup && !!window.opener && !window.opener.closed;
  } catch (e) {
    return false;
  }
}

/** 来源标签（还开着才算）：{ me, tab } 或 null */
async function openerTab() {
  try {
    if (typeof chrome === "undefined" || !chrome.tabs || !chrome.tabs.getCurrent) return null;
    const me = await chrome.tabs.getCurrent();
    if (!me || me.openerTabId == null || me.openerTabId === me.id) return null;
    const tab = await chrome.tabs.get(me.openerTabId);
    return tab && tab.id != null ? { me, tab } : null;
  } catch (e) {
    return null; // 来源标签已经关了
  }
}

function paintBack(canGoBack) {
  btnBack.textContent = canGoBack ? "返回上一页" : "回到首页";
  btnBack.title = canGoBack ? "切回打开设置页的那一页，并关掉这个设置页" : "回到墨川首页";
}

/** 先按同步能知道的定一次文案（不闪），再用标签页信息校正 */
async function refreshBack() {
  const viaTab = await openerTab();
  paintBack(!!viaTab || liveWindowOpener() || (!fromPopup && history.length > 1));
}
paintBack(liveWindowOpener() || (!fromPopup && history.length > 1));
refreshBack();
// 被别的页复用（openAppPage 改了 openerTabId）后切回来时重新判断
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshBack();
});

btnBack.addEventListener("click", async () => {
  const viaTab = await openerTab();
  if (viaTab) {
    try {
      await chrome.tabs.update(viaTab.tab.id, { active: true });
      if (chrome.windows && chrome.windows.update && viaTab.tab.windowId !== viaTab.me.windowId) {
        await chrome.windows.update(viaTab.tab.windowId, { focused: true }).catch(() => {});
      }
      await chrome.tabs.remove(viaTab.me.id);
      return;
    } catch (e) {
      /* 切不过去就走下面的老办法 */
    }
  }
  if (liveWindowOpener()) {
    window.close();
    // 浏览器不让脚本关窗时的兜底，总比点了没反应强
    setTimeout(() => {
      if (!window.closed) location.href = "index.html";
    }, 260);
    return;
  }
  if (!fromPopup && history.length > 1) {
    history.back();
    return;
  }
  location.href = "index.html";
});

// UI-8：关闭键、备份 / 清理行首的图标统一用 icons.js 的线性图标
mountIcons(document);

/* ------------------------------------------------------------------ */
/* 图片引用格式                                                        */
/* ------------------------------------------------------------------ */

const radios = [...document.querySelectorAll('input[name="image-mode"]')];

const current = localStorage.getItem(IMAGE_MODE_KEY) === "path" ? "path" : "internal";
radios.forEach((r) => {
  r.checked = r.value === current;
  r.addEventListener("change", () => {
    if (!r.checked) return;
    localStorage.setItem(IMAGE_MODE_KEY, r.value);
    toast(r.value === "path" ? "已改为相对路径格式" : "已改为 inkstream-img 格式");
  });
});

/* ------------------------------------------------------------------ */
/* 主题                                                                */
/* ------------------------------------------------------------------ */

const wechatThemeSelect = document.getElementById("wechat-theme-select");
const wechatThemeMeta = document.getElementById("wechat-theme-meta");
const wechatThemePreview = document.getElementById("wechat-theme-preview");
const wechatThemeCode = document.getElementById("wechat-theme-code");
const themeModal = document.getElementById("theme-modal");
const teBody = themeModal.querySelector(".te-body");
const btnAddTheme = document.getElementById("btn-add-theme");
const teHeading = document.getElementById("te-title");
const teHint = document.getElementById("te-hint");
const teClose = document.getElementById("te-close");
const teCancel = document.getElementById("te-cancel");
const teSave = document.getElementById("te-save");

const field = {
  name: document.getElementById("te-name"),
  note: document.getElementById("te-note"),
  structure: document.getElementById("te-structure"),
  font: document.getElementById("te-font"),
  size: document.getElementById("te-size"),
  lineHeight: document.getElementById("te-lh"),
  text: document.getElementById("te-text"),
  heading: document.getElementById("te-heading"),
  accent: document.getElementById("te-accent"),
  radius: document.getElementById("te-radius"),
  quote: document.getElementById("te-quote"),
  align: document.getElementById("te-align"),
  codeDark: document.getElementById("te-code-dark"),
  // P1-5 高亮底色：勾「跟随强调色」时存空串
  mark: document.getElementById("te-mark"),
  markAuto: document.getElementById("te-mark-auto")
};

const out = {
  size: document.getElementById("te-size-val"),
  lineHeight: document.getElementById("te-lh-val"),
  text: document.getElementById("te-text-val"),
  heading: document.getElementById("te-heading-val"),
  accent: document.getElementById("te-accent-val"),
  radius: document.getElementById("te-radius-val"),
  mark: document.getElementById("te-mark-val")
};

const previewBody = document.getElementById("te-preview-body");

const SAMPLE = [
  "<h2>雷猴世界</h2>",
  "<p>这一段是正文示例，用来感受字号、行高和文字颜色。好的排版不抢内容，只让眼睛少走弯路。</p>",
  "<blockquote>引用也会跟着主题变：有人喜欢竖线，有人喜欢底色块。</blockquote>",
  "<p>行内 <code>code</code>、<a href=\"#\">链接</a> 与 <mark>高亮</mark> 的样式同样属于主题的一部分。</p>",
  "<pre><code>npm run build</code></pre>"
].join("");

let editing = null;
let editingBuiltin = false;
let lastFocus = null;
// 下拉里正在看 / 管理的主题；默认主题不等于正在看的这套
let viewedThemeId = "";
// UI-13：打开时表单的快照；和当前表单不一样就算「有改动」
let editorSnapshot = "";

function segValue(box) {
  const active = box.querySelector("button.active");
  return active ? active.dataset.value : box.querySelector("button").dataset.value;
}

function segSet(box, value) {
  box.querySelectorAll("button").forEach((btn) => {
    const on = btn.dataset.value === value;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false"); // U11
  });
}

function addThemeBadge(parent, text, className = "option-badge", title = "") {
  const badge = document.createElement("span");
  badge.className = className;
  badge.textContent = text;
  if (title) badge.title = title;
  parent.appendChild(badge);
}

function themeAction(text, title, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn tiny";
  btn.textContent = text;
  if (title) btn.title = title;
  btn.addEventListener("click", onClick);
  return btn;
}

/** 公众号主题：下拉选一套，下面预览、主题码和这套主题的操作都跟着换 */
function renderRows() {
  const themes = listThemes();
  const defaultId = getDefaultThemeId();
  if (!themes.length) return;
  if (!themes.some((t) => t.id === viewedThemeId)) viewedThemeId = defaultId;
  const current = themes.find((t) => t.id === viewedThemeId) || themes[0];

  // 下拉：选中哪套，新建文稿就用哪套
  wechatThemeSelect.replaceChildren();
  themes.forEach((t) => {
    const option = document.createElement("option");
    option.value = t.id;
    option.textContent = t.name;
    wechatThemeSelect.append(option);
  });
  wechatThemeSelect.value = current.id;

  const isDefault = current.id === defaultId;
  const modified = !current.custom && isThemeModified(current.id);

  // 这套主题的说明和操作
  wechatThemeMeta.replaceChildren();
  const info = document.createElement("div");
  info.className = "plat-theme-meta-info";
  const title = document.createElement("div");
  title.className = "plat-theme-meta-title";
  const dot = document.createElement("span");
  dot.className = "theme-row-dot";
  dot.style.background = current.accent;
  title.append(dot, document.createTextNode(current.name));
  addThemeBadge(title, current.custom ? "自定义" : "内置");
  if (modified) addThemeBadge(title, "已修改");

  const note = document.createElement("p");
  note.className = "plat-theme-meta-note";
  note.textContent = describeTheme(current);
  info.append(title, note);

  const actions = document.createElement("div");
  actions.className = "plat-theme-meta-actions";
  actions.append(themeAction("编辑", "", () => openEditor(current, false)));

  actions.append(
    themeAction("复制主题码", "把这套主题的参数复制成一段文字，别人在设置页「粘贴导入」就能用", () => copyThemeCode(current))
  );

  const second = themeAction(
    current.custom ? "删除" : "恢复内置",
    current.custom
      ? ""
      : modified
        ? `把「${current.name}」改回内置的样子（5 秒内可以撤销）`
        : "没改过，和内置的一样",
    async () => {
      if (current.custom) {
        const ok = await confirmDialog({
          title: `删除主题「${current.name}」？`,
          text: isDefault
            ? `它现在是新建文稿用的主题，删除后新建文稿改用「${DEFAULT_THEMES[0].name}」。用了它的文稿会回到默认主题。`
            : "用了它的文稿会回到默认主题。删除后找不回来，可以先「复制主题码」留一份。",
          confirmLabel: "删除主题"
        });
        if (!ok) return;
        deleteTheme(current.id);
        // 主题都删了，编辑到一半的也就不用留（删除前已经确认过）
        if (editing && editing.id === current.id) closeEditor();
        viewedThemeId = "";
        renderRows();
        toast(
          isDefault
            ? `已删除「${current.name}」，新建文稿改用「${fallbackThemeName()}」`
            : `已删除主题「${current.name}」`
        );
        return;
      }
      resetBuiltin(current);
    }
  );
  second.disabled = !current.custom && !modified;
  actions.append(second);
  wechatThemeMeta.append(info, actions);

  // 预览：和编辑弹窗同一套 buildStyles + applyStyles
  try {
    const styles = buildStyles(current);
    wechatThemePreview.setAttribute("style", styles.body);
    wechatThemePreview.innerHTML = applyStyles(SAMPLE, styles);
  } catch (e) {
    wechatThemePreview.innerHTML = "";
  }

  // 主题码：和「复制主题码」按钮给出去的是同一段
  wechatThemeCode.textContent = encodeThemeCode(current);
}

wechatThemeSelect.addEventListener("change", () => {
  const next = listThemes().find((t) => t.id === wechatThemeSelect.value);
  setDefaultThemeId(wechatThemeSelect.value);
  viewedThemeId = wechatThemeSelect.value;
  renderRows();
  if (next) toast(`新建文稿将使用「${next.name}」`);
});

/**
 * UI-16：内置主题「恢复默认」——先留一份改过的配置，执行后给 5 秒撤销（和删除文稿同一套做法），
 * 不再一点就把改动清掉；编辑器正开着这套且有没保存的改动时先问一句，不悄悄关掉。
 */
async function resetBuiltin(theme) {
  const before = listThemes().find((x) => x.id === theme.id);
  if (!before || !isThemeModified(theme.id)) return;
  if (editing && editing.id === theme.id && !(await leaveEditor())) return;
  resetTheme(theme.id);
  renderRows();
  showUndoToast(`已把「${theme.name}」恢复成内置样式`, {
    onUndo: () => {
      saveTheme(before);
      renderRows();
      toast(`已撤销，「${before.name}」回到恢复前的样子`, { tone: "success" });
    }
  });
}

function fallbackThemeName() {
  const t = listThemes().find((x) => x.id === getDefaultThemeId());
  return t ? t.name : DEFAULT_THEMES[0].name;
}

function openEditor(theme, isNew) {
  editingBuiltin = !isNew && !!DEFAULT_THEMES.find((d) => d.id === theme.id);
  editing = { ...theme };

  if (isNew) {
    // 从当前主题复制一份排版参数，只换名字和 id，省得从零调
    const { id, custom, ...base } = theme || {};
    editing = makeDraftTheme({ ...base, name: nextCustomName(), note: "" });
  }

  lastFocus = document.activeElement;
  themeModal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  teHeading.textContent = isNew ? "新建主题" : `编辑「${theme.name}」`;
  // UI-56：排版主题不只管公众号，长文预览和卡片也用它
  teHint.textContent = editingBuiltin
    ? "这是内置主题，改了也可以随时恢复内置样式。"
    : "保存后会出现在编辑器的主题下拉里；长文预览、公众号和卡片共用这套排版。";

  field.name.value = editing.name;
  field.note.value = editing.note || "";
  field.structure.value = editing.structure;
  field.structure.disabled = editingBuiltin;
  field.font.value = editing.font;
  field.size.value = editing.size;
  field.lineHeight.value = editing.lineHeight;
  field.text.value = editing.text;
  field.heading.value = editing.heading;
  field.accent.value = editing.accent;
  field.radius.value = editing.radius;
  field.codeDark.checked = editing.codeDark;
  if (field.markAuto) field.markAuto.checked = !editing.mark;
  if (field.mark) field.mark.value = editing.mark || markColor(editing);
  segSet(field.quote, editing.quote);
  segSet(field.align, editing.align);

  updateLabels();
  renderPreview();
  editorSnapshot = JSON.stringify(draftConfig());
  teBody.scrollTop = 0;
  requestAnimationFrame(() => {
    field.name.focus({ preventScroll: true });
    field.name.select();
  });
}

function editorOpen() {
  return !themeModal.classList.contains("hidden");
}

/** UI-13：表单和打开时不一样了 */
function editorDirty() {
  if (!editing || !editorOpen()) return false;
  try {
    return JSON.stringify(draftConfig()) !== editorSnapshot;
  } catch (e) {
    return true;
  }
}

function closeEditor() {
  if (!editorOpen()) return;
  editing = null;
  editingBuiltin = false;
  editorSnapshot = "";
  themeModal.classList.add("hidden");
  document.body.classList.remove("modal-open");
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
}

/**
 * Esc / × / 取消：没改动直接关；有改动先问「放弃这次修改？」（默认焦点在「继续编辑」）。
 * @returns {Promise<boolean>} 关掉了（或本来就没开）
 */
let askingDiscard = false;
async function leaveEditor() {
  if (!editorOpen()) return true;
  if (askingDiscard) return false;
  if (editorDirty()) {
    askingDiscard = true;
    const discard = await confirmDiscard({ text: "这套主题改过的参数还没保存，放弃后找不回来。" }).finally(() => {
      askingDiscard = false;
    });
    if (!discard) return false;
  }
  closeEditor();
  return true;
}

function nextCustomName() {
  const used = new Set(listThemes().map((t) => t.name));
  let i = 1;
  while (used.has(`我的主题 ${i}`)) i += 1;
  return `我的主题 ${i}`;
}

function draftConfig() {
  return {
    ...editing,
    name: field.name.value.trim() || "未命名主题",
    note: field.note.value.trim(),
    structure: field.structure.value,
    font: field.font.value,
    size: Number(field.size.value),
    lineHeight: Number(field.lineHeight.value),
    text: field.text.value,
    heading: field.heading.value,
    accent: field.accent.value,
    radius: Number(field.radius.value),
    quote: segValue(field.quote),
    align: segValue(field.align),
    codeDark: field.codeDark.checked,
    mark: field.mark && field.markAuto && !field.markAuto.checked ? field.mark.value : ""
  };
}

function updateLabels() {
  out.size.textContent = Number(field.size.value).toFixed(1).replace(/\.0$/, "");
  out.lineHeight.textContent = Number(field.lineHeight.value).toFixed(2);
  out.text.textContent = field.text.value;
  out.heading.textContent = field.heading.value;
  out.accent.textContent = field.accent.value;
  out.radius.textContent = field.radius.value;
  if (field.mark && field.markAuto) {
    // 跟随强调色时色块跟着强调色走，只用来展示
    if (field.markAuto.checked) field.mark.value = markColor({ accent: field.accent.value });
    field.mark.disabled = field.markAuto.checked;
    if (out.mark) out.mark.textContent = field.markAuto.checked ? "" : field.mark.value;
  }
}

function renderPreview() {
  if (!editing) return;
  const styles = buildStyles(draftConfig());
  previewBody.setAttribute("style", styles.body);
  previewBody.innerHTML = applyStyles(SAMPLE, styles);
}

/* ---------------- 表单事件 ---------------- */

["name", "note", "structure", "font", "size", "lineHeight", "text", "heading", "accent", "radius", "codeDark", "mark", "markAuto"].forEach(
  (key) => {
    const el = field[key];
    if (!el) return;
    el.addEventListener("input", onFieldChange);
    el.addEventListener("change", onFieldChange);
  }
);

function onFieldChange() {
  if (!editing) return;
  updateLabels();
  renderPreview();
}

[field.quote, field.align].forEach((box) => {
  box.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      segSet(box, btn.dataset.value);
      onFieldChange();
    });
  });
});

btnAddTheme.addEventListener("click", () => {
  // 正在编辑就把当前表单（含未保存的改动）当成起点；否则从下拉里正在看的那套复制
  const base = editing ? draftConfig() : (listThemes().find((t) => t.id === viewedThemeId) || listThemes()[0]);
  openEditor(base, true);
});

teClose.addEventListener("click", () => leaveEditor());
teCancel.addEventListener("click", () => leaveEditor());

// UI-13 / UI-18：点遮罩（按下和松开都在遮罩上）才关；有改动时点遮罩不关，免得一下丢掉十几个参数
bindBackdropClose(themeModal, () => leaveEditor(), { guard: () => !editorDirty() });
document.addEventListener("keydown", (e) => {
  if (!editorOpen()) return;
  // 「放弃这次修改？」这类弹窗盖在上面时，按键交给它
  if (modalOpen(themeModal)) return;
  if (e.key === "Escape") {
    if (e.isComposing) return;
    e.preventDefault();
    leaveEditor();
    return;
  }
  // ⌘S / Ctrl+S：在编辑器里直接保存（不弹浏览器的「另存网页」）
  if (isModKey(e) && !e.altKey && (e.key === "s" || e.key === "S")) {
    e.preventDefault();
    saveEditor();
  }
});

function saveEditor() {
  if (!editing) return;
  const name = field.name.value.trim();
  if (!name) {
    field.name.focus();
    toast("先给主题起个名字");
    return;
  }
  const cfg = draftConfig();
  const saved = saveTheme(cfg);
  closeEditor();
  setDefaultThemeId(saved.id);
  viewedThemeId = saved.id;
  renderRows();
  toast(`已保存主题「${saved.name}」`, { tone: "success" });
}

teSave.addEventListener("click", saveEditor);
teSave.title = `保存主题（${platformKey("⌘S")}）`;

/* ------------------------------------------------------------------ */
/* 左侧分类导航                                                        */
/* ------------------------------------------------------------------ */

const NAV_KEY = "inkstream:settings-pane";
// UI-42：没带 hash 打开时回到上次看的分区，但不停在「清理」「备份与恢复」这类不该一进来就看到的地方
const NO_RESUME = new Set(["cleanup", "backup"]);
const nav = document.querySelector(".settings-nav");
const navItems = [...document.querySelectorAll(".settings-nav-item")];
const panes = [...document.querySelectorAll(".settings-pane")];

function showPane(name, { updateHash = true } = {}) {
  const valid = panes.some((p) => p.dataset.pane === name) ? name : "themes";
  panes.forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== valid));
  navItems.forEach((b) => {
    const on = b.dataset.pane === valid;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page"); // U11
    else b.removeAttribute("aria-current");
  });
  if (updateHash) history.replaceState(null, "", `#${valid}`);
  localStorage.setItem(NAV_KEY, valid);
  revealNavItem(navItems.find((b) => b.dataset.pane === valid));
  if (valid === "cleanup") onCleanupShown();
  else if (valid === "syntax") onSyntaxShown();
  else if (valid === "backup") onBackupShown();
}

/* UI-29：窄屏（≤820）导航变成横排滚动：两头有没看到的分类时显示渐隐，当前分类滚进可见范围 */
function navScrollable() {
  return !!nav && nav.scrollWidth - nav.clientWidth > 1;
}

function syncNavFade() {
  if (!nav) return;
  const max = nav.scrollWidth - nav.clientWidth;
  const on = max > 1;
  nav.classList.toggle("fade-start", on && nav.scrollLeft > 1);
  nav.classList.toggle("fade-end", on && nav.scrollLeft < max - 1);
}

function revealNavItem(btn) {
  if (!btn || !navScrollable()) return;
  const box = nav.getBoundingClientRect();
  const r = btn.getBoundingClientRect();
  const pad = 32; // 留出渐隐的宽度，别让当前项正好落在渐隐里
  if (r.left < box.left + pad) nav.scrollLeft -= box.left + pad - r.left;
  else if (r.right > box.right - pad) nav.scrollLeft += r.right - (box.right - pad);
  syncNavFade();
}

if (nav) {
  nav.addEventListener("scroll", syncNavFade, { passive: true });
  window.addEventListener("resize", () => {
    syncNavFade();
    revealNavItem(navItems.find((b) => b.classList.contains("active")));
  });
}

navItems.forEach((btn) => {
  btn.addEventListener("click", () => {
    showPane(btn.dataset.pane);
    scrollSettingsTop();
  });
});

window.addEventListener("hashchange", () => {
  showPane((location.hash || "").slice(1));
});

/** 启动时停在哪：带 hash（齿轮按入口带 #themes / #accounts）就听 hash；否则回到上次看的，清理 / 备份除外 */
function startPane() {
  const hash = (location.hash || "").slice(1);
  if (hash) return hash;
  let last = "";
  try {
    last = localStorage.getItem(NAV_KEY) || "";
  } catch (e) {
    last = "";
  }
  return last && !NO_RESUME.has(last) ? last : "themes";
}

/* ---------------- 排版主题里的平台 tab ---------------- */

/** 公众号 / 掘金共用一个「排版主题」页，tab 只切面板；记住上次看的是哪个平台 */
function mountThemeTabs() {
  const tabs = [...document.querySelectorAll("[data-theme-tab]")];
  const panels = [...document.querySelectorAll("[data-theme-panel]")];
  if (!tabs.length || !panels.length) return;

  function show(name) {
    const valid = panels.some((p) => p.dataset.themePanel === name) ? name : "wechat";
    tabs.forEach((tab) => {
      const on = tab.dataset.themeTab === valid;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
    });
    panels.forEach((panel) => panel.classList.toggle("hidden", panel.dataset.themePanel !== valid));
    try {
      localStorage.setItem(THEME_TAB_KEY, valid);
    } catch (e) {
      /* ignore */
    }
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => show(tab.dataset.themeTab));
    tab.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const next = tabs[(index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
      next.focus();
      next.click();
    });
  });

  let saved = "";
  try {
    saved = localStorage.getItem(THEME_TAB_KEY) || "";
  } catch (e) {
    saved = "";
  }
  show(saved || "wechat");
}

/* ---------------- 启动 ---------------- */

mountAccounts();
/* @dev-only */ mountInlineButtons(); /* @end-dev-only */
mountAutoPublish();
mountBodyWrap();
revealStoreOnly();
/* @dev-only */ mountAgent(); /* @end-dev-only */
mountAI();
mountCleanup();
mountBackup();
mountThemeCode({
  onImported: () => renderRows()
});
mountJuejinTheme();
mountThemeTabs();
mountAbout(); // 版本号、作者信息开关、[data-author] 显隐
renderRows();
showPane(startPane(), { updateHash: false });
syncNavFade();

// 下拉选择器：公众号主题、掘金主题、主题弹窗里的版式骨架 / 字体，一律不用系统原生弹层。
// 放在 renderRows / mountJuejinTheme 之后也行——组件会跟着 option 的增删和 value 的读写自动同步。
[
  wechatThemeSelect,
  document.getElementById("juejin-theme-select"),
  field.structure,
  field.font
].forEach((sel) => upgradeSelect(sel));

// 「关于」页里那排平台图标
document.querySelectorAll("[data-plat-icon]").forEach((el) => {
  const icon = platformIcon(el.dataset.platIcon, 18);
  // 没有官方图标的平台（抖音、快手等）只写名字，不留空位
  if (icon) el.innerHTML = icon;
  else el.remove();
});
