/** 墨川 inkstream — 设置页 */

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
  DEFAULT_THEMES
} from "./themes.js";
import { mountAccounts, onAccountsShown } from "./settings-accounts.js";
import { mountCleanup, onCleanupShown } from "./settings-cleanup.js";
import { onSyntaxShown } from "./settings-syntax.js";
import { mountBackup, onBackupShown } from "./settings-backup.js";
import { mountThemeCode, copyThemeCode } from "./settings-theme-code.js";
import { mountAbout } from "./settings-about.js";
import { platformIcon } from "../shared/brand-icons.js";

const IMAGE_MODE_KEY = "inkstream:image-ref-mode";

const toastEl = document.getElementById("toast");

/* ------------------------------------------------------------------ */
/* 返回                                                                */
/* ------------------------------------------------------------------ */

// 设置页有三个入口：
//   · 主页 / 编辑器 / 图文 / 采集页里点齿轮：window.open 新开一个标签过来（能拿到 opener）
//   · 工具栏弹窗点「设置」：chrome.tabs.create 直接开（没有 opener，带 ?from=popup）
//   · 直接在地址栏打开
// 前两种按「有没有来源页」决定按钮：有来源就是「返回上一页」（关掉自己，原来那页露出来），
// 没有来源（弹窗、地址栏）就没得退，改叫「回到首页」。
const btnBack = document.getElementById("btn-back");
const fromPopup = new URLSearchParams(location.search).get("from") === "popup";
const openedFromApp = !fromPopup && !!window.opener && !window.opener.closed;
const canGoBack = openedFromApp || (!fromPopup && history.length > 1);

if (!canGoBack) {
  btnBack.textContent = "回到首页";
  btnBack.title = "回到墨川首页";
}

btnBack.addEventListener("click", () => {
  if (openedFromApp) {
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

const themeRows = document.getElementById("theme-rows");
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
  codeDark: document.getElementById("te-code-dark")
};

const out = {
  size: document.getElementById("te-size-val"),
  lineHeight: document.getElementById("te-lh-val"),
  text: document.getElementById("te-text-val"),
  heading: document.getElementById("te-heading-val"),
  accent: document.getElementById("te-accent-val"),
  radius: document.getElementById("te-radius-val")
};

const previewBody = document.getElementById("te-preview-body");

const SAMPLE = [
  "<h2>把复杂的事情写简单</h2>",
  "<p>这一段是正文示例，用来感受字号、行高和文字颜色。好的排版不抢内容，只让眼睛少走弯路。</p>",
  "<blockquote>引用也会跟着主题变：有人喜欢竖线，有人喜欢底色块。</blockquote>",
  "<p>行内 <code>code</code> 与 <a href=\"#\">链接</a> 的样式同样属于主题的一部分。</p>",
  "<pre><code>npm run build</code></pre>"
].join("");

let editing = null;
let editingBuiltin = false;
let lastFocus = null;

function segValue(box) {
  const active = box.querySelector("button.active");
  return active ? active.dataset.value : box.querySelector("button").dataset.value;
}

function segSet(box, value) {
  box.querySelectorAll("button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.value === value);
  });
}

function renderRows() {
  themeRows.innerHTML = "";
  const defaultId = getDefaultThemeId();
  listThemes().forEach((t) => {
    const isDefault = t.id === defaultId;
    const li = document.createElement("li");
    li.className = "theme-row" + (isDefault ? " is-default" : "");

    const dot = document.createElement("span");
    dot.className = "theme-row-dot";
    dot.style.background = t.accent;

    const main = document.createElement("div");
    main.className = "theme-row-main";

    const title = document.createElement("div");
    title.className = "theme-row-title";
    title.append(document.createTextNode(t.name));

    if (isDefault) {
      const def = document.createElement("span");
      def.className = "option-badge option-badge-default";
      def.textContent = "默认";
      def.title = "新建文稿默认用这套，编辑器里还能随时单独换";
      title.appendChild(def);
    }

    const kind = document.createElement("span");
    kind.className = "option-badge";
    kind.textContent = t.custom ? "自定义" : "内置";
    title.appendChild(kind);

    if (!t.custom && isThemeModified(t.id)) {
      const mod = document.createElement("span");
      mod.className = "option-badge";
      mod.textContent = "已修改";
      title.appendChild(mod);
    }

    const note = document.createElement("div");
    note.className = "theme-row-note";
    note.textContent = describeTheme(t);

    main.append(title, note);

    const actions = document.createElement("div");
    actions.className = "theme-row-actions";

    const edit = document.createElement("button");
    edit.className = "btn tiny";
    edit.textContent = "编辑";
    edit.addEventListener("click", () => openEditor(t, false));
    actions.appendChild(edit);

    const share = document.createElement("button");
    share.className = "btn tiny";
    share.textContent = "复制主题码";
    share.title = "把这套主题的参数复制成一段文字，别人在设置页「粘贴导入」就能用";
    share.addEventListener("click", () => copyThemeCode(t));
    actions.appendChild(share);

    if (!isDefault) {
      const makeDefault = document.createElement("button");
      makeDefault.className = "btn tiny";
      makeDefault.textContent = "设为默认";
      makeDefault.title = `以后新建文稿默认用「${t.name}」`;
      makeDefault.addEventListener("click", () => {
        setDefaultThemeId(t.id);
        renderRows();
        toast(`新建文稿将默认使用「${t.name}」`);
      });
      actions.appendChild(makeDefault);
    }

    const second = document.createElement("button");
    second.className = "btn tiny";
    second.textContent = t.custom ? "删除" : "恢复默认";
    second.disabled = !t.custom && !isThemeModified(t.id);
    second.addEventListener("click", () => {
      if (t.custom) {
        if (second.dataset.confirm !== "1") {
          second.dataset.confirm = "1";
          second.textContent = "确认删除";
          setTimeout(() => {
            second.dataset.confirm = "";
            second.textContent = "删除";
          }, 2600);
          return;
        }
        deleteTheme(t.id);
        if (editing && editing.id === t.id) closeEditor();
        renderRows();
        toast(
          isDefault
            ? `已删除「${t.name}」，新建文稿改用「${fallbackThemeName()}」`
            : `已删除主题「${t.name}」`
        );
        return;
      }
      resetTheme(t.id);
      if (editing && editing.id === t.id) closeEditor();
      renderRows();
      toast(`「${t.name}」已恢复默认`);
    });
    actions.appendChild(second);

    li.append(dot, main, actions);
    themeRows.appendChild(li);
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
  teHint.textContent = editingBuiltin
    ? "这是内置主题，改了也可以随时恢复默认。"
    : "保存后会出现在编辑器的主题下拉里，只影响公众号推送的排版。";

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
  segSet(field.quote, editing.quote);
  segSet(field.align, editing.align);

  updateLabels();
  renderPreview();
  teBody.scrollTop = 0;
  requestAnimationFrame(() => {
    field.name.focus({ preventScroll: true });
    field.name.select();
  });
}

function closeEditor() {
  if (themeModal.classList.contains("hidden")) return;
  editing = null;
  editingBuiltin = false;
  themeModal.classList.add("hidden");
  document.body.classList.remove("modal-open");
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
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
    codeDark: field.codeDark.checked
  };
}

function updateLabels() {
  out.size.textContent = Number(field.size.value).toFixed(1).replace(/\.0$/, "");
  out.lineHeight.textContent = Number(field.lineHeight.value).toFixed(2);
  out.text.textContent = field.text.value;
  out.heading.textContent = field.heading.value;
  out.accent.textContent = field.accent.value;
  out.radius.textContent = field.radius.value;
}

function renderPreview() {
  if (!editing) return;
  const styles = buildStyles(draftConfig());
  previewBody.setAttribute("style", styles.body);
  previewBody.innerHTML = applyStyles(SAMPLE, styles);
}

/* ---------------- 表单事件 ---------------- */

["name", "note", "structure", "font", "size", "lineHeight", "text", "heading", "accent", "radius", "codeDark"].forEach(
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
  // 正在编辑就把当前表单（含未保存的改动）当成起点
  const base = editing ? draftConfig() : listThemes()[0];
  openEditor(base, true);
});

teClose.addEventListener("click", closeEditor);
teCancel.addEventListener("click", closeEditor);

// 点遮罩关掉；Esc 也能关
themeModal.addEventListener("mousedown", (e) => {
  if (e.target === themeModal) closeEditor();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !themeModal.classList.contains("hidden")) {
    e.preventDefault();
    closeEditor();
  }
});

teSave.addEventListener("click", () => {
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
  renderRows();
  toast(`已保存主题「${saved.name}」`);
});

/* ------------------------------------------------------------------ */
/* 左侧分类导航                                                        */
/* ------------------------------------------------------------------ */

const NAV_KEY = "inkstream:settings-pane";
const navItems = [...document.querySelectorAll(".settings-nav-item")];
const panes = [...document.querySelectorAll(".settings-pane")];

function showPane(name, { updateHash = true } = {}) {
  const valid = panes.some((p) => p.dataset.pane === name) ? name : "themes";
  panes.forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== valid));
  navItems.forEach((b) => b.classList.toggle("active", b.dataset.pane === valid));
  if (updateHash) history.replaceState(null, "", `#${valid}`);
  localStorage.setItem(NAV_KEY, valid);
  if (valid === "accounts") onAccountsShown();
  else if (valid === "cleanup") onCleanupShown();
  else if (valid === "syntax") onSyntaxShown();
  else if (valid === "backup") onBackupShown();
}

navItems.forEach((btn) => {
  btn.addEventListener("click", () => {
    showPane(btn.dataset.pane);
    window.scrollTo({ top: 0, behavior: "auto" });
  });
});

window.addEventListener("hashchange", () => {
  showPane((location.hash || "").slice(1));
});

/* ---------------- 启动 ---------------- */

mountAccounts();
mountCleanup();
mountBackup();
mountThemeCode({ onImported: () => renderRows() });
mountAbout(); // 版本号、作者信息开关、[data-author] 显隐
renderRows();
showPane((location.hash || "").slice(1) || localStorage.getItem(NAV_KEY) || "themes", {
  updateHash: false
});

// 「关于」页里那排平台图标
document.querySelectorAll("[data-plat-icon]").forEach((el) => {
  el.innerHTML = platformIcon(el.dataset.platIcon, 18);
});

let timer = null;
function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove("hidden");
  clearTimeout(timer);
  timer = setTimeout(() => toastEl.classList.add("hidden"), 2000);
}
