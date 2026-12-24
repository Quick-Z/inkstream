/** 墨川 — 设置页「开头结尾」
 *
 * 长文、图文、视频各一套：上面是所有平台共用的默认开头 / 结尾，
 * 下面每个平台可以「用默认」或「单独设置」（单独设置两栏都空 = 这个平台什么都不加）。
 * 默认文案自动保存，单个平台在弹窗确认后保存。推送时各页面按平台接到正文前后。
 */

import {
  WRAP_MODULES,
  WRAP_MAX_CHARS,
  BODY_WRAP_KEY,
  loadBodyWrap,
  saveBodyWrap,
  normalizeBodyWrap,
  wrapIsOwn,
  wrapFor
} from "../shared/body-wrap.js";
import { platformIcon } from "../shared/brand-icons.js";
import { PLATFORMS as SITE_PLATFORMS } from "../shared/platforms.js";
import { toast } from "./delete-undo.js";
import { openModal } from "./push-dialog.js";

const paneEl = document.getElementById("wrap");
const tabsEl = document.getElementById("wrap-tabs");
const panelEl = document.getElementById("wrap-panel");
const savedEl = document.getElementById("wrap-saved");

const TAB_KEY = "inkstream:wrap-tab";

let cfg = null;
let current = "article";
let saveTimer = null;
let pendingSave = null;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/* ---------------- 保存 ---------------- */

function scheduleSave() {
  if (savedEl) {
    savedEl.textContent = "保存中…";
    savedEl.hidden = false;
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 500);
}

async function flushSave(change) {
  clearTimeout(saveTimer);
  saveTimer = null;
  const next = normalizeBodyWrap(cfg);
  if (change) change(next);
  // 先等上一次默认文案写完，再保存平台覆盖。写入失败时弹窗和原来的卡片都保留。
  const write = () => saveBodyWrap(next);
  const save = (pendingSave || Promise.resolve()).then(write, write);
  pendingSave = save;
  try {
    await save;
    if (change) change(cfg);
    if (savedEl && pendingSave === save && !saveTimer) {
      savedEl.hidden = false;
      savedEl.textContent = change ? "已保存" : "已自动保存";
    }
    return true;
  } catch (e) {
    if (savedEl && pendingSave === save) savedEl.textContent = "没保存上";
    toast("开头结尾保存失败，请重试", { tone: "error" });
    return false;
  } finally {
    if (pendingSave === save) pendingSave = null;
  }
}

/* ---------------- 小部件 ---------------- */

function moduleDef(key) {
  return WRAP_MODULES.find((m) => m.key === key) || WRAP_MODULES[0];
}

function formatTip(mod) {
  return mod.format === "markdown"
    ? "支持 Markdown，比如 **加粗**、[链接文字](https://...)。和正文之间自动空一行。"
    : "纯文字，可以换行，也可以写 #话题。和正文之间自动空一行。";
}

/** 一个「开头 / 结尾」输入框；改动直接写进 pair */
function field(label, pair, key, placeholder, onChange) {
  const wrap = el("label", "wrap-field");
  const head = el("span", "wrap-field-label", label);
  const ta = document.createElement("textarea");
  ta.className = "input wrap-textarea";
  ta.rows = 3;
  ta.maxLength = WRAP_MAX_CHARS;
  ta.spellcheck = false;
  ta.placeholder = placeholder;
  ta.value = pair[key] || "";
  ta.addEventListener("input", () => {
    pair[key] = ta.value;
    onChange?.();
  });
  wrap.append(head, ta);
  return wrap;
}

function openOwnEditor(mod, platform, trigger, paint) {
  const m = cfg[mod.key];
  const wasOwn = wrapIsOwn(cfg, mod.key, platform.id);
  const original = { ...(wasOwn ? m.own[platform.id] : m.all) };
  const draft = { ...original };
  const body = el("div", "wrap-modal-body");
  const fields = el("div", "wrap-modal-fields");
  fields.append(
    field("开头", draft, "head", "留空就不加开头"),
    field("结尾", draft, "foot", "留空就不加结尾")
  );
  body.appendChild(fields);
  const [head, foot] = fields.querySelectorAll("textarea");
  const follow = document.createElement("input");
  if (wasOwn) {
    follow.type = "checkbox";
    const reset = el("label", "wrap-follow");
    reset.append(follow, "恢复跟随默认开头和结尾");
    follow.addEventListener("change", () => {
      const shown = follow.checked ? cfg[mod.key].all : draft;
      head.value = shown.head;
      foot.value = shown.foot;
      head.readOnly = foot.readOnly = follow.checked;
    });
    body.append(reset);
  }
  openModal({
    title: `${platform.name} · ${mod.label}开头结尾`,
    text: "保存后只对这个平台生效。两栏都留空，可让这个平台不加开头和结尾。",
    body,
    size: "m",
    initialFocus: head,
    dirty: () => follow.checked || draft.head !== original.head || draft.foot !== original.foot,
    discardText: "放弃这次单独设置吗？未保存的内容会丢失。",
    buttons: [
      { id: "cancel", label: "取消" },
      {
        id: "save",
        label: "保存",
        kind: "primary",
        onClick: async () => {
          const value = follow.checked ? null : { ...draft };
          head.disabled = foot.disabled = follow.disabled = true;
          const ok = await flushSave(config => {
            const own = config[mod.key].own;
            if (value) own[platform.id] = value;
            else delete own[platform.id];
          });
          if (ok) paint();
          else head.disabled = foot.disabled = follow.disabled = false;
          return ok;
        }
      }
    ],
    onOpen: ({ box }) => {
      const id = `wrap-dialog-${platform.id}`;
      box.id = id;
      trigger.setAttribute("aria-controls", id);
      trigger.setAttribute("aria-expanded", "true");
    },
    onClose: () => {
      trigger.removeAttribute("aria-controls");
      trigger.setAttribute("aria-expanded", "false");
    }
  });
}

function platformAvatar(id, name) {
  const box = el("span", "auto-pub-icon wrap-plat-icon");
  box.setAttribute("aria-hidden", "true");
  const icon = platformIcon(id, 32);
  if (icon) {
    box.innerHTML = icon;
    return box;
  }
  // 抖音 / TikTok / YouTube 这类没有官方图标的：文字色块
  const site = SITE_PLATFORMS[id.replace(/_(video|photo|article)$/, "")] || {};
  const tone = site.tone || {};
  box.classList.add("is-text");
  box.textContent = tone.text || name.slice(0, 1);
  if (tone.bg) box.style.setProperty("--wrap-tone-bg", tone.bg);
  if (tone.ink) box.style.setProperty("--wrap-tone-ink", tone.ink);
  return box;
}

/** 卡片正文说明当前生效的开头和结尾。 */
function statusText(modKey, id) {
  if (!wrapIsOwn(cfg, modKey, id)) return "跟随默认";
  const w = wrapFor(cfg, modKey, id);
  const summary = w.head && w.foot ? "开头和结尾" : w.head ? "只加开头" : w.foot ? "只加结尾" : "不添加";
  return `单独设置 · ${summary}`;
}

/* ---------------- 渲染 ---------------- */

function renderTabs() {
  tabsEl.innerHTML = "";
  WRAP_MODULES.forEach((mod) => {
    const btn = el("button", "", mod.label);
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", mod.key === current ? "true" : "false");
    btn.dataset.wrapTab = mod.key;
    btn.id = `wrap-tab-${mod.key}`;
    btn.tabIndex = mod.key === current ? 0 : -1;
    btn.setAttribute("aria-controls", panelEl.id);
    btn.addEventListener("keydown", (e) => {
      const tabs = [...tabsEl.children];
      const i = tabs.indexOf(btn);
      const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      tabs[next].focus();
      tabs[next].click();
    });
    btn.addEventListener("click", () => {
      if (current === mod.key) return;
      current = mod.key;
      try {
        localStorage.setItem(TAB_KEY, current);
      } catch (e) {
        /* ignore */
      }
      for (const tab of tabsEl.children) {
        tab.setAttribute("aria-selected", String(tab === btn));
        tab.tabIndex = tab === btn ? 0 : -1;
      }
      renderPanel();
    });
    tabsEl.appendChild(btn);
  });
}

function renderPanel() {
  const mod = moduleDef(current);
  const m = cfg[mod.key];
  panelEl.innerHTML = "";
  panelEl.setAttribute("aria-labelledby", `wrap-tab-${mod.key}`);

  // 默认（所有平台共用）
  const defBox = el("div", "wrap-block");
  defBox.appendChild(el("h2", "wrap-sub", `${mod.label}默认文案`));
  defBox.appendChild(el("p", "wrap-tip", formatTip(mod)));
  const fields = el("div", "wrap-fields");
  fields.append(
    field("开头", m.all, "head", "留空就不加开头", scheduleSave),
    field("结尾", m.all, "foot", "留空就不加结尾", scheduleSave)
  );
  defBox.appendChild(fields);
  panelEl.appendChild(defBox);

  // 按平台
  const platBox = el("div", "wrap-block");
  platBox.appendChild(el("h2", "wrap-sub", "按平台"));
  platBox.appendChild(
    el("p", "wrap-tip", "各平台跟随上方默认文案。点「编辑」可为单个平台设置例外，保存后生效。")
  );
  const list = el("ul", "platform-grid wrap-plat-list");
  mod.platforms.forEach((p) => {
    const li = el("li", "auto-pub-card wrap-plat");
    const top = el("div", "auto-pub-top wrap-plat-top");
    const main = el("div", "auto-pub-main");
    const title = el("div", "auto-pub-title", p.name);
    const status = el("div", "auto-pub-desc");
    status.id = `wrap-status-${p.id}`;
    main.append(title, status);

    const edit = el("button", "btn tiny wrap-edit", "编辑");
    edit.type = "button";
    edit.setAttribute("aria-label", `编辑${p.name}开头结尾`);
    edit.setAttribute("aria-describedby", status.id);
    edit.setAttribute("aria-haspopup", "dialog");
    edit.setAttribute("aria-expanded", "false");
    const paint = () => {
      li.classList.toggle("is-own", wrapIsOwn(cfg, mod.key, p.id));
      status.textContent = statusText(mod.key, p.id);
    };
    edit.addEventListener("click", () => openOwnEditor(mod, p, edit, paint));
    top.append(platformAvatar(p.id, p.name), main, edit);
    li.append(top);
    paint();
    list.appendChild(li);
  });
  platBox.appendChild(list);
  panelEl.appendChild(platBox);
}

async function reload() {
  cfg = await loadBodyWrap();
  renderTabs();
  renderPanel();
}

export async function mountBodyWrap() {
  if (!paneEl || !tabsEl || !panelEl) return;
  try {
    const saved = localStorage.getItem(TAB_KEY);
    if (WRAP_MODULES.some((m) => m.key === saved)) current = saved;
  } catch (e) {
    /* ignore */
  }
  await reload();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[BODY_WRAP_KEY]) return;
      // 自己刚存的不重画（会打断正在输入的框）；别的窗口改了或从备份恢复，没在输入时才重画
      if (saveTimer || pendingSave) return;
      if (JSON.stringify(normalizeBodyWrap(changes[BODY_WRAP_KEY].newValue)) === JSON.stringify(normalizeBodyWrap(cfg))) return;
      reload();
    });
  } catch (e) {
    /* 非扩展环境忽略 */
  }
  // 关页面前把还没落盘的改动存掉
  window.addEventListener("pagehide", () => {
    if (saveTimer) flushSave();
  });
}
