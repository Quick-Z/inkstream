/** 墨川 — 设置页「开头结尾」
 *
 * 长文、图文、视频各一套：上面是所有平台共用的默认开头 / 结尾，
 * 下面每个平台可以「用默认」或「单独设置」（单独设置两栏都空 = 这个平台什么都不加）。
 * 改完自动保存（chrome.storage.local，见 shared/body-wrap.js），推送时各页面按平台接到正文前后。
 */

import {
  WRAP_MODULES,
  WRAP_MAX_CHARS,
  BODY_WRAP_KEY,
  loadBodyWrap,
  saveBodyWrap,
  normalizeBodyWrap,
  wrapIsOwn,
  hasWrap,
  wrapFor
} from "../shared/body-wrap.js";
import { platformIcon } from "../shared/brand-icons.js";
import { PLATFORMS as SITE_PLATFORMS } from "../shared/platforms.js";
import { toast } from "./delete-undo.js";

const paneEl = document.getElementById("wrap");
const tabsEl = document.getElementById("wrap-tabs");
const panelEl = document.getElementById("wrap-panel");
const savedEl = document.getElementById("wrap-saved");

const TAB_KEY = "inkstream:wrap-tab";

let cfg = null;
let current = "article";
let saveTimer = null;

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

async function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    // 只存不换：输入框手里拿的是 cfg 里的对象，换成新对象后再输入就改不到了
    await saveBodyWrap(cfg);
    if (savedEl) savedEl.textContent = "已自动保存";
  } catch (e) {
    if (savedEl) savedEl.textContent = "没保存上";
    toast("开头结尾没保存上，再改一下试试", { tone: "error" });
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
    scheduleSave();
    if (onChange) onChange();
  });
  wrap.append(head, ta);
  return wrap;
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
  const own = wrapIsOwn(cfg, modKey, id);
  const w = wrapFor(cfg, modKey, id);
  if (!hasWrap(w)) return own ? "不加开头结尾" : "默认内容为空";
  return w.head && w.foot ? "已设开头和结尾" : w.head ? "只加开头" : "只加结尾";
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

  // 默认（所有平台共用）
  const defBox = el("div", "wrap-block");
  defBox.appendChild(el("h2", "wrap-sub", `${mod.label}：所有平台默认`));
  defBox.appendChild(el("p", "wrap-tip", formatTip(mod)));
  const rows = [];
  const refreshRows = () => rows.forEach((fn) => fn());
  const fields = el("div", "wrap-fields");
  fields.append(
    field("开头", m.all, "head", "留空就不加开头", refreshRows),
    field("结尾", m.all, "foot", "留空就不加结尾", refreshRows)
  );
  defBox.appendChild(fields);
  panelEl.appendChild(defBox);

  // 按平台
  const platBox = el("div", "wrap-block");
  platBox.appendChild(el("h2", "wrap-sub", "按平台"));
  platBox.appendChild(
    el("p", "wrap-tip", "默认每个平台都用上面那套。选「单独设置」后这个平台只用自己的开头结尾；两栏都留空，就表示这个平台什么都不加。")
  );
  const list = el("ul", "platform-grid wrap-plat-list");
  mod.platforms.forEach((p) => {
    const li = el("li", "auto-pub-card wrap-plat");
    const top = el("div", "auto-pub-top wrap-plat-top");
    const main = el("div", "auto-pub-main");
    const title = el("div", "auto-pub-title", p.name);
    const status = el("div", "auto-pub-desc", statusText(mod.key, p.id));
    main.append(title, status);

    const seg = el("div", "seg wrap-mode");
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", `${p.name}用哪套开头结尾`);
    const mkBtn = (label, own) => {
      const b = el("button", "", label);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.dataset.own = own ? "1" : "0";
      return b;
    };
    const btnDef = mkBtn("用默认", false);
    const btnOwn = mkBtn("单独设置", true);
    seg.append(btnDef, btnOwn);

    seg.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      const next = e.target === btnDef ? btnOwn : btnDef;
      next.click();
      next.focus();
    });
    const body = el("div", "wrap-plat-body");

    const paint = () => {
      const own = wrapIsOwn(cfg, mod.key, p.id);
      btnDef.setAttribute("aria-checked", own ? "false" : "true");
      btnOwn.setAttribute("aria-checked", own ? "true" : "false");
      btnDef.tabIndex = own ? -1 : 0;
      btnOwn.tabIndex = own ? 0 : -1;
      li.classList.toggle("is-own", own);
      status.textContent = statusText(mod.key, p.id);
      body.hidden = !own;
    };
    const fillBody = () => {
      body.innerHTML = "";
      if (!wrapIsOwn(cfg, mod.key, p.id)) return;
      const pair = m.own[p.id];
      body.append(
        field("开头", pair, "head", "留空就不加开头", paint),
        field("结尾", pair, "foot", "留空就不加结尾", paint)
      );
    };
    rows.push(paint);

    btnDef.addEventListener("click", () => {
      if (!wrapIsOwn(cfg, mod.key, p.id)) return;
      delete m.own[p.id];
      fillBody();
      paint();
      flushSave();
    });
    btnOwn.addEventListener("click", () => {
      if (wrapIsOwn(cfg, mod.key, p.id)) return;
      // 先抄一份默认，方便在默认的基础上改几个字
      m.own[p.id] = { head: m.all.head, foot: m.all.foot };
      fillBody();
      paint();
      flushSave();
      const first = body.querySelector("textarea");
      if (first) first.focus();
    });

    top.append(platformAvatar(p.id, p.name), main, seg);
    li.append(top, body);
    fillBody();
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
      if (saveTimer) return;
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
