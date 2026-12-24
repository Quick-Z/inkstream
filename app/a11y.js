/**
 * 墨川 — 键盘与读屏（U11 剩余部分）
 *
 * 页面里用 <script type="module" src="a11y.js"> 引入即生效，不需要别的模块配合：
 *
 *   1. 侧栏列表（长文 #article-list、图文 #photo-list、采集库 #shelf）
 *      每个条目 tabindex=0，当前条目 aria-current="true"；
 *      Enter / 空格打开，↑ ↓ 在条目之间移动，Home / End 跳到首尾。
 *      打开后列表如果整表重画（长文侧栏会），焦点落回新的当前条目，不会掉回页面顶端。
 *
 *   2. 弹窗（body 下的 .modal-mask / .ink-keys-mask / 采集库大图 .lightbox）
 *      - 缺 role=dialog / aria-modal / aria-labelledby 的自动补上；
 *      - 打开时模块自己没把焦点放进去的，把焦点放到对话框本身（读屏会念标题，Tab 进第一个控件）；
 *      - Tab / ⇧Tab 只在最上层弹窗里循环（模块自己已经处理过的 Tab 不重复处理）；
 *      - 关闭后如果焦点掉了，还回打开前的位置。
 *
 * 推送弹窗（push-panel / push-dialog）由 O1b 自己做了聚焦与焦点陷阱，这里只在它没处理时兜底。
 */

import { mountFields } from "./form-fields.js";

const LISTS = [
  { list: "#article-list", item: ".article-item", label: "长文列表" },
  { list: "#photo-list", item: ".article-item", label: "图文列表" },
  { list: "#shelf", item: ".shelf-item[data-id]", label: "素材列表" }
];

// UI-85：采集库看大图（#lightbox.lightbox）也是弹窗：Tab 不出去，关掉后焦点还回去
const MASK_SEL = ".modal-mask, .ink-keys-mask, .lightbox";
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']"
].join(",");

/* ------------------------------------------------------------------ */
/* 1. 侧栏列表                                                          */
/* ------------------------------------------------------------------ */

function decorateList(listEl, itemSel) {
  listEl.querySelectorAll(itemSel).forEach((li) => {
    if (li.tabIndex !== 0) li.tabIndex = 0;
    const current = li.classList.contains("active");
    if (current && li.getAttribute("aria-current") !== "true") li.setAttribute("aria-current", "true");
    else if (!current && li.hasAttribute("aria-current")) li.removeAttribute("aria-current");
  });
}

function itemsOf(listEl, itemSel) {
  return [...listEl.querySelectorAll(itemSel)].filter((n) => n.getClientRects().length);
}

/** 打开条目后列表可能整表重画：焦点掉到 body 上时，放回新的当前条目 */
function keepFocusInList(listEl, itemSel) {
  const check = () => {
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected) return;
    const target = listEl.querySelector(`${itemSel}.active`) || listEl.querySelector(itemSel);
    if (target) target.focus({ preventScroll: false });
  };
  [60, 250, 800].forEach((ms) => setTimeout(check, ms));
}

function bindList({ list, item, label }) {
  const listEl = document.querySelector(list);
  if (!listEl || listEl.dataset.a11yList) return;
  listEl.dataset.a11yList = "1";
  if (!listEl.hasAttribute("aria-label")) listEl.setAttribute("aria-label", label);

  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      decorateList(listEl, item);
    });
  };
  decorateList(listEl, item);
  new MutationObserver(schedule).observe(listEl, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class"]
  });

  listEl.addEventListener("keydown", (e) => {
    const li = e.target instanceof Element ? e.target : null;
    if (!li || !li.matches(item) || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      li.click();
      keepFocusInList(listEl, item);
      return;
    }
    const all = itemsOf(listEl, item);
    const i = all.indexOf(li);
    let next = null;
    if (e.key === "ArrowDown") next = all[i + 1];
    else if (e.key === "ArrowUp") next = all[i - 1];
    else if (e.key === "Home") next = all[0];
    else if (e.key === "End") next = all[all.length - 1];
    else return;
    e.preventDefault();
    if (next) {
      next.focus();
      next.scrollIntoView({ block: "nearest" });
    }
  });
}

/* ------------------------------------------------------------------ */
/* 2. 弹窗                                                              */
/* ------------------------------------------------------------------ */

/** 打开中的弹窗 → 打开前焦点所在的位置 */
const openMasks = new Map();
/** 最近一次落在任何弹窗之外的焦点 */
let lastOutside = null;

function isShown(el) {
  return !!el && el.isConnected && el.getClientRects().length > 0;
}

function dialogOf(mask) {
  if (mask.getAttribute("role") === "dialog") return mask;
  return (
    mask.querySelector("[role='dialog'], [role='alertdialog']") ||
    mask.querySelector(".modal, .ink-keys-panel") ||
    mask.firstElementChild ||
    mask
  );
}

let idSeq = 0;
function ensureDialogRole(mask) {
  const box = dialogOf(mask);
  const roleHolder = mask.matches("[role='dialog'], [role='alertdialog']") ? mask : box;
  if (!roleHolder.hasAttribute("role")) roleHolder.setAttribute("role", "dialog");
  if (!roleHolder.hasAttribute("aria-modal")) roleHolder.setAttribute("aria-modal", "true");
  if (!roleHolder.hasAttribute("aria-label") && !roleHolder.hasAttribute("aria-labelledby")) {
    const h = box.querySelector("h1, h2, h3");
    if (h) {
      if (!h.id) h.id = `ink-dlg-title-${++idSeq}`;
      roleHolder.setAttribute("aria-labelledby", h.id);
    }
  }
  return box;
}

function focusablesIn(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter(
    (n) => !n.closest("[hidden], [inert]") && n.getClientRects().length > 0
  );
}

function topMask() {
  let top = null;
  for (const el of document.body.children) {
    if (openMasks.has(el) && isShown(el)) top = el;
  }
  return top;
}

function settleFocus(mask) {
  // 模块往往在打开后的同一帧或几十毫秒内自己聚焦，晚一点再看
  setTimeout(() => {
    if (!isShown(mask) || mask !== topMask()) return;
    const a = document.activeElement;
    if (a && mask.contains(a)) return;
    const box = dialogOf(mask);
    const auto = box.querySelector("[autofocus]");
    if (auto && isShown(auto)) {
      auto.focus();
      return;
    }
    focusDialogBox(box);
  }, 80);
}

/** 把焦点放到对话框本身（tabindex=-1，不进 Tab 序列），读屏会念出对话框标题 */
function focusDialogBox(box) {
  if (!box.hasAttribute("tabindex")) box.setAttribute("tabindex", "-1");
  box.dataset.a11yDialog = "1";
  box.focus({ preventScroll: true });
}

function restoreFocus(target) {
  setTimeout(() => {
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected && isShown(a)) return; // 模块自己还过了
    // 编辑区（contenteditable）不由这里还焦点：直接 focus() 会把光标放到文首，交给编辑器自己的光标恢复
    if (target && target.isConnected && !target.isContentEditable && isShown(target)) {
      target.focus({ preventScroll: true });
      return;
    }
    const top = topMask();
    if (top) focusDialogBox(dialogOf(top));
  }, 0);
}

function refreshMasks() {
  for (const [mask, back] of openMasks) {
    if (isShown(mask)) continue;
    openMasks.delete(mask);
    restoreFocus(back);
  }
  for (const el of document.body.children) {
    if (!el.matches(MASK_SEL) || openMasks.has(el) || !isShown(el)) continue;
    const a = document.activeElement;
    const back = a && a !== document.body && !a.closest(MASK_SEL) ? a : lastOutside;
    openMasks.set(el, back);
    ensureDialogRole(el);
    settleFocus(el);
  }
}

const watched = new WeakSet();
let maskObserver = null;
function watchMask(el) {
  if (watched.has(el)) return;
  watched.add(el);
  maskObserver.observe(el, { attributes: true, attributeFilter: ["class", "hidden", "style"] });
}

function initDialogs() {
  if (!document.body) return;
  maskObserver = new MutationObserver(refreshMasks);
  for (const el of document.body.children) if (el.matches(MASK_SEL)) watchMask(el);
  new MutationObserver((records) => {
    let touched = false;
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType === 1 && n.matches(MASK_SEL)) {
          watchMask(n);
          touched = true;
        }
      }
      for (const n of r.removedNodes) {
        if (n.nodeType === 1 && openMasks.has(n)) touched = true;
      }
    }
    if (touched) refreshMasks();
  }).observe(document.body, { childList: true });

  document.addEventListener(
    "focusin",
    (e) => {
      const t = e.target;
      if (t instanceof Element && !t.closest(MASK_SEL)) lastOutside = t;
    },
    true
  );

  // 挂在 window 的冒泡阶段（最后一个处理）：模块自己的焦点陷阱（推送弹窗、历史版本、最近删除）
  // 不管挂在哪一层都先处理，已经 preventDefault 的不再管
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const mask = topMask();
    if (!mask) return;
    const box = dialogOf(mask);
    const list = focusablesIn(mask);
    const a = document.activeElement;
    if (!list.length) {
      e.preventDefault();
      focusDialogBox(box);
      return;
    }
    const first = list[0];
    const last = list[list.length - 1];
    if (!a || !mask.contains(a) || a === box) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }
    if (e.shiftKey && a === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && a === last) {
      e.preventDefault();
      first.focus();
    }
  });

  refreshMasks();
}

/* ------------------------------------------------------------------ */

function init() {
  mountFields(document);
  LISTS.forEach(bindList);
  initDialogs();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
else init();
