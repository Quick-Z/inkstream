/**
 * 墨川 — 窄屏下的列表抽屉（UI-23 / UI-29，长文、图文共用）
 *
 * 宽屏（> breakpoint）时列表是网格里的一栏，开关只是收起 / 展开（.no-sidebar，调用方自己记偏好）；
 * 窄屏（≤ breakpoint，默认 1080px，和 app.css 的断点一致）时列表收成浮在左侧的抽屉：
 *   · 打开：工作区加 .sidebar-open，后面垫一层半透明遮罩（.sidebar-drawer-mask），焦点放进列表；
 *   · 收起：点遮罩、按 Esc、再按一次开关（或 ⌘\）；焦点还给打开前的位置（一般是开关按钮）；
 *   · 窗口拉宽越过断点时自动收起，再拉窄不会突然弹出来。
 * 抽屉的样子（不透明底、描边、圆角、宽度和 top）写在 app.css「窄屏：列表抽屉」，两个编辑器一份。
 *
 * 遮罩只靠 CSS 显示：别的代码直接去掉 .sidebar-open（切换文稿后收起、图文打开窄屏预览）时遮罩也跟着消失，
 * 这里用 MutationObserver 跟上：同步开关的 aria-expanded，焦点留在已经藏起来的列表里时还给开关。
 *
 * 用法：
 *   import { initSidebarDrawer } from "./sidebar-drawer.js";
 *   const drawer = initSidebarDrawer({ workspace, sidebar, toggle });
 *   function toggleSidebar() {
 *     if (drawer.toggle()) return;                 // 窄屏：开 / 关抽屉
 *     workspace.classList.toggle("no-sidebar");    // 宽屏：收起 / 展开这一栏（自己存偏好）
 *   }
 *   drawer.close();                                // 例如切换文稿之后
 */

import { modalOpen } from "./push-dialog.js";

const OPEN_CLASS = "sidebar-open";
const HIDDEN_CLASS = "no-sidebar";

function visible(node) {
  return !!(node && node.isConnected && node.getClientRects().length);
}

/**
 * @param {object} opts
 * @param {HTMLElement} opts.workspace   列表所在的网格（.workspace / .photo-workspace）
 * @param {HTMLElement} opts.sidebar     列表（.sidebar / .photo-sidebar）
 * @param {HTMLElement} [opts.toggle]    顶栏的列表开关
 * @param {number} [opts.breakpoint=1080] 小于等于这个宽度时是抽屉
 * @returns {{ isNarrow: () => boolean, isOpen: () => boolean, open: (o?: {focus?: boolean}) => void,
 *   close: (o?: {focus?: boolean}) => void, toggle: () => boolean, sync: () => void }}
 */
export function initSidebarDrawer({ workspace, sidebar, toggle = null, breakpoint = 1080 } = {}) {
  const noop = () => false;
  if (!workspace || !sidebar) {
    return { isNarrow: noop, isOpen: noop, open() {}, close() {}, toggle: noop, sync() {} };
  }
  const media = window.matchMedia(`(max-width: ${breakpoint}px)`);
  const isNarrow = () => media.matches;
  const isOpen = () => isNarrow() && workspace.classList.contains(OPEN_CLASS);

  // 遮罩放在工作区里、列表后面：长文的工作区自成层叠上下文（z-index:1），放到 body 上会盖住抽屉本身
  const mask = document.createElement("div");
  mask.className = "sidebar-drawer-mask";
  mask.setAttribute("aria-hidden", "true");
  workspace.appendChild(mask);

  if (toggle) {
    if (!sidebar.id) sidebar.id = "sidebar";
    toggle.setAttribute("aria-controls", sidebar.id);
  }

  /** 打开前焦点在哪：收起时还回去（从编辑区按 ⌘\ 打开的，收起后接着写） */
  let returnTo = null;

  function sync() {
    if (!toggle) return;
    const expanded = isNarrow() ? workspace.classList.contains(OPEN_CLASS) : !workspace.classList.contains(HIDDEN_CLASS);
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  function focusInside() {
    const target =
      sidebar.querySelector(".article-item.active") ||
      sidebar.querySelector(".article-item") ||
      sidebar.querySelector("input, button:not([disabled])");
    if (!target) return;
    try {
      target.focus({ preventScroll: true });
      if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
    } catch (e) {
      /* ignore */
    }
  }

  function giveFocusBack() {
    const target = returnTo && visible(returnTo) && !sidebar.contains(returnTo) ? returnTo : toggle;
    returnTo = null;
    if (!target || !visible(target)) return;
    try {
      target.focus({ preventScroll: true });
    } catch (e) {
      /* ignore */
    }
  }

  function open({ focus = true } = {}) {
    if (!isNarrow() || isOpen()) return;
    const a = document.activeElement;
    returnTo = a && a !== document.body && !sidebar.contains(a) ? a : toggle;
    workspace.classList.add(OPEN_CLASS);
    sync();
    if (focus) requestAnimationFrame(focusInside);
  }

  function close({ focus = false } = {}) {
    if (!workspace.classList.contains(OPEN_CLASS)) return;
    // 焦点在列表里（或列表刚整表重画、焦点掉到 body）：收起后它就看不见了，一定要还回去
    const a = document.activeElement;
    const stranded = !a || a === document.body || sidebar.contains(a);
    workspace.classList.remove(OPEN_CLASS);
    sync();
    if (focus || stranded) giveFocusBack();
    else returnTo = null;
  }

  /** 窄屏时开 / 关抽屉并返回 true；宽屏返回 false，由调用方收起 / 展开这一栏 */
  function toggleDrawer() {
    if (!isNarrow()) return false;
    if (isOpen()) close({ focus: true });
    else open();
    return true;
  }

  mask.addEventListener("mousedown", (e) => {
    // 按下就收：别让这次点击落到下面的编辑区去改选区
    e.preventDefault();
    close({ focus: true });
  });

  // 冒泡阶段、没人处理过才收：列表里的搜索框先用 Esc 清空，弹窗（历史版本、确认框）先关自己
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (!isOpen() || modalOpen()) return;
    e.preventDefault();
    close({ focus: true });
  });

  // 拉宽越过断点：收起抽屉（宽屏的显示 / 隐藏另有偏好），开关的 aria-expanded 跟着换口径
  const onMedia = () => {
    if (!isNarrow()) workspace.classList.remove(OPEN_CLASS);
    sync();
  };
  if (typeof media.addEventListener === "function") media.addEventListener("change", onMedia);
  else if (typeof media.addListener === "function") media.addListener(onMedia);

  // 别的代码直接改 class（切换文稿后收起、宽屏收起这一栏）：aria 跟上；焦点困在藏起来的列表里就还给开关
  let wasOpen = workspace.classList.contains(OPEN_CLASS);
  new MutationObserver(() => {
    const nowOpen = workspace.classList.contains(OPEN_CLASS);
    sync();
    if (wasOpen && !nowOpen && isNarrow()) {
      const a = document.activeElement;
      if (!a || a === document.body || sidebar.contains(a)) {
        // 点了列表里的一篇：等它渲染完，焦点还掉在 body 上再还（a11y.js 会先试着放回当前条目）
        setTimeout(() => {
          const now = document.activeElement;
          if (!now || now === document.body || (sidebar.contains(now) && !visible(now))) giveFocusBack();
        }, 0);
      }
    }
    wasOpen = nowOpen;
  }).observe(workspace, { attributes: true, attributeFilter: ["class"] });

  sync();
  return { isNarrow, isOpen, open, close, toggle: toggleDrawer, sync };
}
