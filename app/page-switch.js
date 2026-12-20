/**
 * 墨川 — 顶栏页面切换器（UI-27 / P2-6）
 *
 * 首页、工具、内容编辑器分组。分隔线不进入键盘焦点。
 * 图标按入口键复用首页插画，跳转复用 nav.js 的 openAppPage（同类页面有开着的就切过去）。
 * 当前页在菜单里打勾，键盘和别的下拉一样（menu-keys.js）。
 */

import { ICON } from "./icons.js";
import { openAppPage } from "./nav.js";
import { attachMenuKeys } from "./menu-keys.js";

const CHECK_ICON =
  '<svg class="menu-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.6 4.4 4.4L19 7.4"/></svg>';

const PAGES = [
  { key: "home", label: "首页", file: "index.html" },
  null,
  { key: "collect", label: "素材库", file: "collect.html" },
  /* @dev-only */
  { key: "batch", label: "批量采集", file: "batch.html" },
  /* @end-dev-only */
  /* @dev-only */
  { key: "operations", label: "运营", file: "operations.html" },
  /* @end-dev-only */
  null,
  { key: "long", label: "长文", file: "editor.html" },
  { key: "photo", label: "图文", file: "photo.html" },
  { key: "video", label: "视频", file: "video.html" }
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
  const appearance = document.getElementById("appearance-trigger");
  if (appearance) {
    const picker = document.getElementById("appearance-picker");
    picker.querySelectorAll(".menu-item").forEach(item => item.insertAdjacentHTML("beforeend", CHECK_ICON));
    bindTopbarMenu(appearance, picker);
  }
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
    const ico = el("img", "menu-ico");
    ico.alt = "";
    ico.src = `home-art/${page.key}.svg`;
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
      if (page.file === here) return;
      openAppPage(page.file, { reuse: true }).catch(() => {});
    });
    menu.appendChild(item);
  });

  document.body.appendChild(menu);
  bindTopbarMenu(trigger, menu, () => {
    const r = trigger.getBoundingClientRect();
    const width = menu.offsetWidth || 200;
    menu.style.left = `${Math.round(Math.max(12, Math.min(r.left, window.innerWidth - width - 12)))}px`;
    menu.style.top = `${Math.round(r.bottom + 8)}px`;
  });
}

/** 顶栏的页面和主题菜单共用键盘操作。另一侧的按钮获得焦点时，先收起当前菜单。 */
function bindTopbarMenu(trigger, menu, place) {
  let detach = null;
  function open() {
    if (detach) return;
    menu.classList.remove("hidden");
    place?.();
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
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open();
      return;
    }
    if (trigger.tagName === "BUTTON") return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle();
    }
  });
  menu.addEventListener("click", (e) => {
    if (!e.target.closest(".menu-item")) return;
    close();
    trigger.focus({ preventScroll: true });
  });
  function closeOutside(e) {
    if (detach && !trigger.contains(e.target) && !menu.contains(e.target)) close();
  }
  document.addEventListener("click", closeOutside, true);
  document.addEventListener("focusin", closeOutside);
  window.addEventListener("resize", close);
  window.addEventListener("blur", close);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
