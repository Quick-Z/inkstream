/**
 * 墨川 — 顶栏页面切换器（UI-27 / P2-6）
 *
 * 首页、工具、内容编辑器分组。分隔线不进入键盘焦点。
 * 图标复用 entries.js 的 ENTRY_ICONS，跳转复用 nav.js 的 openAppPage（同类页面有开着的就切过去）。
 * 当前页在菜单里打勾，键盘和别的下拉一样（menu-keys.js）。
 */

import { ENTRY_ICONS } from "./entries.js";
import { ICON } from "./icons.js";
import { openAppPage } from "./nav.js";
import { attachMenuKeys } from "./menu-keys.js";

const HOME_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m4 10.5 8-6.5 8 6.5"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/></svg>';
const CHECK_ICON =
  '<svg class="menu-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.6 4.4 4.4L19 7.4"/></svg>';

const PAGES = [
  { key: "home", label: "首页", file: "index.html", icon: HOME_ICON },
  null,
  { key: "collect", label: "素材库", file: "collect.html", icon: ENTRY_ICONS.collect },
  /* @dev-only */
  { key: "batch", label: "批量采集", file: "batch.html", icon: ENTRY_ICONS.batch },
  /* @end-dev-only */
  /* @dev-only */
  { key: "operations", label: "运营", file: "operations.html", icon: ENTRY_ICONS.operations },
  /* @end-dev-only */
  null,
  { key: "long", label: "长文", file: "editor.html", icon: ENTRY_ICONS.long },
  { key: "photo", label: "图文", file: "photo.html", icon: ENTRY_ICONS.photo },
  { key: "video", label: "视频", file: "video.html", icon: ENTRY_ICONS.video }
];

function currentFile() {
  const name = String(location.pathname || "").split("/").pop();
  return name && name.endsWith(".html") ? name : "index.html";
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function init() {
  const settings = document.querySelector(".topbar #btn-settings");
  if (settings) settings.insertAdjacentHTML("afterbegin", ICON.settings);
  const trigger = document.querySelector(".brand-mode");
  if (!trigger) return;
  if (trigger.tagName !== "BUTTON") {
    trigger.setAttribute("role", "button");
    trigger.tabIndex = 0;
  }

  const menu = el("div", "menu brand-switch-menu hidden");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "切换页面");
  const here = currentFile();

  PAGES.forEach((page) => {
    if (!page) {
      const divider = el("div", "menu-sep");
      divider.setAttribute("role", "separator");
      menu.appendChild(divider);
      return;
    }
    const item = el("button", "menu-item");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.dataset.page = page.file;
    const ico = el("span", "menu-ico");
    ico.innerHTML = page.icon;
    const label = el("span", "menu-label-text", page.label);
    item.append(ico, label);
    if (page.file === here) {
      item.classList.add("is-active");
      const check = el("span", "menu-check-wrap");
      check.innerHTML = CHECK_ICON;
      item.appendChild(check);
      item.setAttribute("aria-current", "page");
    }
    item.addEventListener("click", () => {
      close();
      if (page.file === here) return;
      openAppPage(page.file, { reuse: true }).catch(() => {});
    });
    menu.appendChild(item);
  });

  document.body.appendChild(menu);

  let detach = null;
  function place() {
    const r = trigger.getBoundingClientRect();
    const width = menu.offsetWidth || 200;
    menu.style.left = `${Math.round(Math.max(12, Math.min(r.left, window.innerWidth - width - 12)))}px`;
    menu.style.top = `${Math.round(r.bottom + 8)}px`;
  }
  function open() {
    close();
    menu.classList.remove("hidden");
    place();
    trigger.setAttribute("aria-expanded", "true");
    detach = attachMenuKeys(menu, {
      onClose: close,
      returnFocus: trigger,
      focusFirst: "current"
    });
  }
  function close() {
    if (menu.classList.contains("hidden")) return;
    menu.classList.add("hidden");
    trigger.setAttribute("aria-expanded", "false");
    if (detach) {
      detach();
      detach = null;
    }
  }
  function toggle() {
    if (menu.classList.contains("hidden")) open();
    else close();
  }

  trigger.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggle();
  });
  trigger.addEventListener("keydown", (e) => {
    if (trigger.tagName === "BUTTON") return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle();
    }
  });
  document.addEventListener("click", (e) => {
    if (menu.classList.contains("hidden")) return;
    if (e.target.closest && (e.target.closest(".brand-switch-menu") || e.target.closest(".brand-mode"))) return;
    close();
  });
  window.addEventListener("resize", close);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.classList.contains("hidden")) {
      e.stopPropagation();
      close();
    }
  });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
