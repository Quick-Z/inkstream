/**
 * 墨川 — 顶栏页面切换器（UI-27 / P2-6）
 *
 * 首页、工具、内容编辑器分组。分隔线不进入键盘焦点。
 * 图标按入口键复用首页插画，跳转复用 nav.js 的 openAppPage（同类页面有开着的就切过去）。
 * 当前页在菜单里打勾，键盘和别的下拉一样（menu-keys.js）。
 */

import { ICON } from "./icons.js";
import { entryGroups, homeView, HOME_VIEWS } from "./entries.js";
import { openAppPage } from "./nav.js";
import { attachMenuKeys } from "./menu-keys.js";
import { mountQuickSearch } from "./quick-search.js";

const CHECK_ICON =
  '<svg class="menu-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.6 4.4 4.4L19 7.4"/></svg>';

const { tasks, content } = entryGroups();
const PAGES = [
  { key: "home", label: "首页", href: "index.html" },
  null,
  /* @dev-only */
  ...tasks,
  /* @end-dev-only */
  /* @dev-only */
  null,
  /* @end-dev-only */
  ...content,
  null,
  ...HOME_VIEWS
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
  const atHome = here === "index.html";
  const current = () => atHome ? homeView(window.location.hash) : PAGES.find(page => page?.href === here)?.key;
  const check = el("span", "menu-check-wrap");
  check.innerHTML = CHECK_ICON;

  function navigate(page) {
    if (page.key === current()) return;
    if (page.href.startsWith("index.html")) {
      if (atHome) window.location.hash = page.key;
      else return openAppPage("index.html", { hash: page.key });
    } else return openAppPage(page.href);
  }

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
    item.dataset.page = page.href;
    item.dataset.view = page.key;
    const ico = el("img", "menu-ico");
    ico.alt = "";
    ico.src = `home-art/${page.key}.svg`;
    const label = el("span", "menu-label-text", page.label);
    item.append(ico, label);
    if (page.key === "history" && atHome) {
      const host = document.getElementById("home-pending-summary");
      if (host) {
        const badge = el("span", "tag switch-pending");
        const sync = () => {
          const count = host.querySelector(".home-pending-count")?.textContent;
          badge.hidden = !count || host.hidden;
          badge.textContent = badge.hidden ? "" : count;
        };
        item.append(badge);
        new window.MutationObserver(sync).observe(host, { childList:true, subtree:true, attributes:true, attributeFilter:["hidden"] });
        sync();
      }
    }
    item.addEventListener("click", () => navigate(page)?.catch(() => {}));
    menu.appendChild(item);
  });

  function markPage() {
    const view = current();
    for (const item of menu.querySelectorAll("[data-view]")) {
      const active = item.dataset.view === view;
      item.classList.toggle("is-active", active);
      if (active) {
        item.append(check);
        item.setAttribute("aria-current", "page");
        if (atHome) trigger.textContent = item.querySelector(".menu-label-text").textContent;
      } else item.removeAttribute("aria-current");
    }
  }
  markPage();
  if (atHome) window.addEventListener("hashchange", markPage);
  document.body.appendChild(menu);
  bindTopbarMenu(trigger, menu, () => {
    const r = trigger.getBoundingClientRect();
    const width = menu.offsetWidth || 200;
    menu.style.left = `${Math.round(Math.max(12, Math.min(r.left, window.innerWidth - width - 12)))}px`;
    menu.style.top = `${Math.round(r.bottom + 8)}px`;
  });
  mountQuickSearch({ pages: PAGES.filter(Boolean), here, navigate });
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
