/**
 * 墨川 — 把原生 <select> 换成自绘下拉
 *
 * 原生 select 的弹层是系统画的：不吃主题色、跟不上圆角、深色下还是一块白板，
 * 和设置页里其它控件不是一个东西。所有下拉统一走这里：
 *   · 原 <select> 留在 DOM 里当唯一数据源 —— 业务代码照旧 replaceChildren() / .value / change；
 *   · 前面挂一个 .sel-trigger（长得就是 .te-input）+ .menu 列表；
 *   · 用户点条目时回写 select 并发 change 事件，原有的监听器不用改。
 *
 * 键盘走 app/menu-keys.js（↑↓ / Home / End / Enter / Esc / Tab），和 AI 服务商那个下拉同一套。
 */

import { attachMenuKeys } from "./menu-keys.js";

const CARET_SVG =
  '<svg class="sel-caret" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6 9.5 6 6 6-6"/></svg>';
const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

const upgraded = new WeakSet();

/** 触发器的标签：优先取同一层 <label> 里的 .te-label，其次 <select> 自己的 aria-label */
function labelTextFor(select) {
  const label = select.closest("label");
  const tag = label && label.querySelector(".te-label");
  const text = (tag ? tag.textContent : "") || select.getAttribute("aria-label") || "";
  return text.trim();
}

/** 离它最近的滚动祖先，用来判断弹层往下还能不能放下 */
function scrollBox(el) {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/**
 * 升级一个 <select>。重复调用无副作用（同一个元素只升级一次）。
 * @param {HTMLSelectElement} select
 * @returns {{ sync: () => void, open: () => void, close: (o?: object) => void } | null}
 */
export function upgradeSelect(select) {
  if (!select || select.tagName !== "SELECT" || upgraded.has(select)) return null;
  upgraded.add(select);

  // 原生控件藏起来（不占位、不进 Tab 顺序、不参与读屏），由下面的按钮接管
  select.hidden = true;

  const root = document.createElement("div");
  root.className = "sel";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "te-input sel-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  const labelText = labelTextFor(select);
  if (labelText) trigger.setAttribute("aria-label", labelText);
  trigger.innerHTML = `<span class="sel-value"></span>${CARET_SVG}`;
  const valueEl = trigger.querySelector(".sel-value");

  const menu = document.createElement("div");
  menu.className = "menu sel-menu hidden";
  menu.setAttribute("role", "listbox");
  if (labelText) menu.setAttribute("aria-label", labelText);
  if (select.id) {
    menu.id = `${select.id}-menu`;
    trigger.setAttribute("aria-controls", menu.id);
  }

  root.append(trigger, menu);
  select.after(root);

  let detachKeys = null;
  let open = false;

  const items = () => [...menu.querySelectorAll(".sel-item")];

  function sync() {
    const opt = select.selectedOptions[0];
    valueEl.textContent = opt ? (opt.label || opt.textContent || "").trim() : "";
    trigger.disabled = select.disabled;
    trigger.title = opt && opt.title ? opt.title : "";
    const at = select.selectedIndex;
    items().forEach((item) => {
      const on = Number(item.dataset.index) === at;
      item.classList.toggle("is-current", on);
      item.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  function choose(index) {
    const before = select.selectedIndex;
    select.selectedIndex = index; // 走下面打了补丁的 setter → 会 sync()
    close({ focusTrigger: true });
    if (index !== before) select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function rebuild() {
    menu.replaceChildren();
    [...select.options].forEach((opt, index) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "menu-item sel-item";
      item.dataset.index = String(index);
      item.setAttribute("role", "option");
      if (opt.title) item.title = opt.title;
      item.innerHTML = `<span class="menu-text"></span><span class="menu-check" aria-hidden="true">${CHECK_SVG}</span>`;
      item.querySelector(".menu-text").textContent = (opt.label || opt.textContent || "").trim();
      item.addEventListener("click", () => choose(index));
      menu.append(item);
    });
    sync();
  }

  function place() {
    menu.classList.remove("is-up");
    menu.style.maxHeight = "";
    const box = scrollBox(trigger);
    const boxRect = box ? box.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const r = trigger.getBoundingClientRect();
    const below = boxRect.bottom - r.bottom - 8;
    const above = r.top - boxRect.top - 8;
    if (menu.offsetHeight <= below) return;
    if (above > below) {
      // 下面放不下、上面更宽裕：翻到触发器上方，别被卡片的滚动区截掉
      menu.classList.add("is-up");
      menu.style.maxHeight = `${Math.max(120, Math.floor(above))}px`;
    } else {
      // 只能往下：把高度收到可用空间里，列表自己滚，不超出卡片
      menu.style.maxHeight = `${Math.max(120, Math.floor(below))}px`;
    }
  }

  function onOutside(e) {
    if (root.contains(e.target)) return;
    close();
  }

  function openMenu() {
    if (open || trigger.disabled) return;
    open = true;
    menu.classList.remove("hidden");
    place();
    trigger.setAttribute("aria-expanded", "true");
    detachKeys = attachMenuKeys(menu, {
      onClose: () => close({ focusTrigger: true }),
      returnFocus: trigger,
      focusFirst: "current"
    });
    document.addEventListener("mousedown", onOutside, true);
  }

  function close({ focusTrigger = false } = {}) {
    if (open) {
      open = false;
      menu.classList.add("hidden");
      menu.classList.remove("is-up");
      trigger.setAttribute("aria-expanded", "false");
      if (detachKeys) {
        detachKeys();
        detachKeys = null;
      }
      document.removeEventListener("mousedown", onOutside, true);
    }
    if (focusTrigger && trigger.isConnected) trigger.focus({ preventScroll: true });
  }

  trigger.addEventListener("click", () => {
    if (open) close({ focusTrigger: true });
    else openMenu();
  });

  // 业务代码改 select.value / selectedIndex 时（不派发 change 的情况）也要跟着变
  const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  const indexDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");
  Object.defineProperty(select, "value", {
    configurable: true,
    get() {
      return valueDesc.get.call(select);
    },
    set(v) {
      valueDesc.set.call(select, v);
      sync();
    }
  });
  Object.defineProperty(select, "selectedIndex", {
    configurable: true,
    get() {
      return indexDesc.get.call(select);
    },
    set(v) {
      indexDesc.set.call(select, v);
      sync();
    }
  });

  // 选项被 replaceChildren / append 重建，或者 title / disabled 变了。
  // 换到下一个任务再重建：change 监听器常在点击事件里同步重建选项，当场替换条目会把正在派发的
  // 那个 item 从文档里摘掉，后面的 click 冒泡就找不到它了（点 label 会当成点空、把菜单又打开）。
  let rebuildTimer = 0;
  new MutationObserver(() => {
    if (rebuildTimer) return;
    rebuildTimer = setTimeout(() => {
      rebuildTimer = 0;
      rebuild();
    }, 0);
  }).observe(select, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["value", "title", "disabled"]
  });
  select.addEventListener("change", sync);

  // 点 <label> 上的文字也当点触发器（原生 select 就是这行为）。
  // 已经脱离文档的目标（重建时被换掉的旧条目）不算：那是我们自己摘掉的，别当外部点击。
  const label = select.closest("label");
  if (label) {
    label.addEventListener("click", (e) => {
      if (!e.target.isConnected || root.contains(e.target) || trigger.disabled) return;
      e.preventDefault();
      trigger.click();
    });
  }

  rebuild();
  return { sync, open: openMenu, close };
}
