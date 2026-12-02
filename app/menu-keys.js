/**
 * 墨川 — 下拉菜单的键盘控制（UI-39，规范见 docs/UI-SPEC.md §2「菜单」）
 *
 * 照素材库筛选菜单（collect.js openFilterMenu / onFilterKeydown）的做法抽出来，所有「焦点会进菜单」的下拉共用：
 *   · 打开时聚焦当前项（aria-checked / aria-selected / .is-active…），没有就聚焦第一项；
 *   · ↑ ↓ 移动（默认首尾循环），Home / End 跳到首尾，跳过禁用和隐藏的项；
 *   · Enter / 空格执行：<button> 交给浏览器原生点击，其余元素这里替它 click()；
 *   · Esc 关闭（onClose），焦点还给 returnFocus（一般是触发按钮）；
 *   · Tab 不困在菜单里：关闭菜单、焦点先回到触发按钮，浏览器再照常往下一个控件走；
 *   · 焦点在触发按钮上时按 ↓ / ↑ 也能进菜单。
 * 输入式菜单（斜杠菜单、块菜单的搜索框）焦点留在输入框里，用 aria-activedescendant，不走这里；
 * 菜单里的输入框只处理 Esc 和 Tab，其余键留给输入框自己。
 *
 * 菜单挂着时在菜单上标 data-menu-keys：openModal 的 Esc 看到焦点在这种菜单里会让路，先关菜单、不关弹窗。
 *
 * 用法：
 *   import { attachMenuKeys } from "./menu-keys.js";
 *   let detachKeys = null;
 *   function openMenu() {
 *     menu.classList.remove("hidden");
 *     detachKeys = attachMenuKeys(menu, { onClose: closeMenu, returnFocus: trigger });
 *   }
 *   function closeMenu() {
 *     menu.classList.add("hidden");
 *     if (detachKeys) detachKeys(), (detachKeys = null);
 *   }
 */

const DEFAULT_ITEMS = '[role="menuitem"],[role="option"],[role="menuitemradio"],[role="menuitemcheckbox"],.menu-item';
const CURRENT_SEL =
  '[aria-checked="true"],[aria-selected="true"],[aria-current="true"],[aria-pressed="true"],.is-active,.is-current,.active,.current';

function isTextField(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.isContentEditable) return true;
  const tag = node.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  return !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(node.type || "");
}

function usable(item, menu) {
  if (!item || item.disabled || item.getAttribute("aria-disabled") === "true") return false;
  if (item.hidden || item.closest("[hidden]")) return false;
  // 只看菜单里面的 .hidden，别被菜单外层（弹窗收起时）误伤
  for (let n = item; n && n !== menu; n = n.parentElement) {
    if (n.classList && n.classList.contains("hidden")) return false;
  }
  return item.getClientRects().length > 0;
}

/**
 * 菜单里能用的条目（按 DOM 顺序）
 * @param {HTMLElement} menu
 * @param {string} [itemSelector]
 * @returns {HTMLElement[]}
 */
export function menuItems(menu, itemSelector = DEFAULT_ITEMS) {
  if (!menu) return [];
  return [...menu.querySelectorAll(itemSelector)].filter((item) => usable(item, menu));
}

function focusItem(item) {
  if (!item) return;
  // div / li 这类不能聚焦的条目：给个 tabindex=-1，只能用脚本聚焦，不进 Tab 顺序
  if (item.tabIndex < 0 && !item.hasAttribute("tabindex")) item.tabIndex = -1;
  try {
    item.focus({ preventScroll: true });
    if (typeof item.scrollIntoView === "function") item.scrollIntoView({ block: "nearest" });
  } catch (e) {
    /* ignore */
  }
}

function isMenuVisible(menu) {
  if (!menu || !menu.isConnected) return false;
  if (menu.hidden || menu.classList.contains("hidden")) return false;
  return menu.getClientRects().length > 0;
}

/**
 * 给一个已经打开的菜单接上键盘。
 * @param {HTMLElement} menu
 * @param {object} [opts]
 * @param {string} [opts.itemSelector]  条目选择器，默认 role=menuitem / option / menuitemradio / menuitemcheckbox 和 .menu-item
 * @param {() => void} [opts.onClose]   Esc / Tab 时调用（负责把菜单收起来）
 * @param {HTMLElement|null} [opts.returnFocus]  关闭后焦点还给谁（一般是触发按钮）；焦点在它上面时 ↑↓ 也能进菜单
 * @param {boolean|"first"|"current"} [opts.focusFirst=true]  打开时聚焦：true/"current" 先找当前项，"first" 直接第一项，false 不动焦点
 * @param {boolean} [opts.loop=true]    ↑↓ 到头后是否绕回另一头
 * @param {boolean} [opts.typeahead=true]  按字母 / 数字跳到下一个以它开头的条目
 * @returns {() => void} detach：收起菜单时调用，解除键盘监听
 */
export function attachMenuKeys(menu, opts = {}) {
  if (!menu) return () => {};
  const {
    itemSelector = DEFAULT_ITEMS,
    onClose = null,
    returnFocus = null,
    focusFirst = true,
    loop = true,
    typeahead = true
  } = opts || {};

  const items = () => menuItems(menu, itemSelector);
  const close = () => {
    if (typeof onClose === "function") onClose();
  };
  const giveBack = () => {
    if (returnFocus && returnFocus.isConnected && typeof returnFocus.focus === "function") {
      try {
        returnFocus.focus({ preventScroll: true });
      } catch (e) {
        /* ignore */
      }
    }
  };

  function move(to) {
    const list = items();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement);
    let next;
    if (to === "first") next = 0;
    else if (to === "last") next = list.length - 1;
    else if (at < 0) next = to > 0 ? 0 : list.length - 1;
    else {
      next = at + to;
      if (next < 0) next = loop ? list.length - 1 : 0;
      if (next >= list.length) next = loop ? 0 : list.length - 1;
    }
    focusItem(list[next]);
  }

  function jumpTo(ch) {
    const list = items();
    if (!list.length) return false;
    const at = list.indexOf(document.activeElement);
    const want = ch.toLowerCase();
    for (let i = 1; i <= list.length; i += 1) {
      const item = list[(at + i + list.length) % list.length];
      const text = (item.getAttribute("aria-label") || item.textContent || "").trim().toLowerCase();
      if (text.startsWith(want)) {
        focusItem(item);
        return true;
      }
    }
    return false;
  }

  function onKey(e) {
    if (e.defaultPrevented || e.isComposing) return;
    if (!isMenuVisible(menu)) return;
    const active = document.activeElement;
    const inMenu = !!active && menu.contains(active);
    const onTrigger = !!returnFocus && active === returnFocus;
    if (!inMenu && !onTrigger) return;
    const key = e.key;

    if (key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      giveBack();
      return;
    }
    if (key === "Tab") {
      // 不困住焦点：先回到触发按钮，浏览器的默认 Tab 再从那里往前 / 往后走
      if (!inMenu) return;
      close();
      giveBack();
      return;
    }
    if (inMenu && isTextField(active)) return; // 菜单里的输入框：其余键留给它自己
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (key === "ArrowDown" || key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (!inMenu) move(key === "ArrowDown" ? "first" : "last");
      else move(key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (!inMenu) return; // 焦点在触发按钮上：Enter / 空格交给按钮自己（开关菜单）
    if (key === "Home" || key === "End") {
      e.preventDefault();
      e.stopPropagation();
      move(key === "Home" ? "first" : "last");
      return;
    }
    if (key === "Enter" || key === " ") {
      const item = active.closest(itemSelector);
      if (!item || !menu.contains(item)) return;
      // <button> / <a> 浏览器自己会点；别的元素替它点一下
      if (item.tagName === "BUTTON" || (item.tagName === "A" && item.hasAttribute("href"))) return;
      e.preventDefault();
      e.stopPropagation();
      item.click();
      return;
    }
    if (typeahead && key.length === 1 && key.trim()) {
      if (jumpTo(key)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  }

  // 挂在 window 捕获阶段：比页面 / 弹窗自己在 document 上的 Esc 处理先拿到（菜单是最上层的浮层）
  window.addEventListener("keydown", onKey, true);
  menu.dataset.menuKeys = "1";

  if (focusFirst) {
    const list = items();
    const current = focusFirst === "first" ? null : list.find((item) => item.matches(CURRENT_SEL));
    focusItem(current || list[0]);
  }

  let detached = false;
  return function detach() {
    if (detached) return;
    detached = true;
    window.removeEventListener("keydown", onKey, true);
    delete menu.dataset.menuKeys;
  };
}
