/**
 * 墨川 — 弹窗外壳与键盘无障碍工具（全站共用；UI-13 / UI-17 / UI-18 / UI-21，契约见 docs/UI-SPEC.md §2、§3）
 *
 * openModal：所有动态弹窗的外壳（确认、记录、以后的编辑类弹窗）。
 *   挂在 body 下（.card 等有 backdrop-filter，会成为 fixed 的包含块），role=dialog + aria-modal；
 *   .modal.size-s|m|l|xl（440 / 640 / 940 / 1040）；右上角 16px SVG ×；
 *   打开时聚焦（默认主按钮，有危险按钮时默认「取消」），Tab 不出弹窗，关闭后焦点还回打开前的位置；
 *   Esc 只关最上层，不连带关掉下面的推送面板；焦点在输入框里时第一次 Esc 只让输入框失焦；
 *   点遮罩：mousedown 和 click 都落在遮罩上才关，刚打开 300ms 内不算（防双击误关）；
 *   dirty()：有改动时点遮罩不关，Esc / × / 取消先问「放弃这次修改？」；
 *   开着时锁住页面滚动（<html> 加 .modal-lock）。
 * openPushDialog：openModal 的旧名字，参数和默认聚焦规则不变（推送、折叠、目录、推送记录在用）。
 * confirmDiscard：「放弃这次修改？」二次确认。
 * bindBackdropClose：给已有的静态 .modal-mask 也装上同一套「点遮罩关闭」判定。
 * modalOpen：页面级快捷键先问它（有任何弹窗 / 浮层开着就不响应；推送面板也算，面板开着仍要响应的 ⌘Enter / ⌘S
 *   用 modalOpen(推送面板遮罩) 把它排除）；overlayOpen：推送面板问「上面有没有别的浮层」。
 * trapTab / focusablesIn：给已有的弹窗加焦点陷阱（推送面板用）。
 *
 * 用法：
 *   const id = await openModal({
 *     title: "清空推送记录？", text: "只删这台电脑上的记录。", size: "s",
 *     buttons: [{ id: "cancel", label: "取消" }, { id: "ok", label: "清空", kind: "danger solid" }]
 *   });                                                     // → "ok" / "cancel" / null（Esc、×、遮罩）
 *   openModal({ title: "编辑主题", body: form, size: "l", dirty: () => formChanged(),
 *     buttons: [{ id: "cancel", label: "取消" }, { id: "save", label: "保存", kind: "primary", onClick: () => validate() }] });
 *   const unbind = bindBackdropClose(staticMask, closeEditor, { guard: () => !isDirty() });
 *   if (modalOpen()) return;                                // 页面级快捷键入口（⌘\、⌘/…）
 *   if (modalOpen(els.pushModal)) return;                   // ⌘Enter / ⌘S：推送面板自己开着不算
 *
 * 按钮的 onClick 是异步的：跑完之前再点、Esc、×、点遮罩都不理；弹窗 aria-busy、按钮 aria-disabled、被点的按钮 .is-busy。
 */

import { mountFields } from "./form-fields.js";
import { fieldTrigger } from "./field-popover.js";

let seq = 0;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function isVisible(el) {
  if (!el || el.hidden) return false;
  if (el.closest(".hidden, [hidden]")) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

export function focusablesIn(root) {
  if (!root) return [];
  return [...root.querySelectorAll(FOCUSABLE)].filter(isVisible);
}

/** Tab / Shift+Tab 在 root 里循环；返回 true 表示已经处理 */
export function trapTab(e, root) {
  if (e.key !== "Tab" || !root) return false;
  const items = focusablesIn(root);
  if (!items.length) {
    e.preventDefault();
    return true;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  // 焦点在容器本身上（openModal 里 Esc 让输入框失焦后）也按「在外面」处理，别让 ⇧Tab 跑出弹窗
  if (!root.contains(active) || active === root) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
    return true;
  }
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
    return true;
  }
  if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/**
 * 当前是否有墨川的浮层盖在推送面板上面（这时推送面板自己的键盘处理让路）。
 * 推送面板本身也是 .modal-mask，所以这里只认「叠在它上面」的那几种，别把它自己算进去；
 * 页面级快捷键要用 modalOpen()。
 */
export function overlayOpen() {
  return !!document.querySelector(".push-dialog-mask, .push-diag-mask, .po-preview-mask");
}

/* 页面上所有算「弹窗 / 浮层」的东西（UI-21）：推送面板、静态 .modal-mask、快捷键面板、采集库大图… */
const MODAL_SEL = [
  ".push-dialog-mask",
  ".push-diag-mask",
  ".po-preview-mask",
  ".modal-mask",
  ".ink-keys-mask",
  "#lightbox",
  ".lightbox",
  '[aria-modal="true"]'
].join(",");

function isShown(node) {
  if (!node || !node.isConnected || node.hidden) return false;
  if (node.classList.contains("hidden") || node.closest("[hidden], .hidden")) return false;
  return node.getClientRects().length > 0;
}

/**
 * 有没有任何墨川弹窗 / 浮层开着（UI-21）：页面级快捷键（⌘Enter 推送、⌘S、⌘\、⌘/…）先问它，开着就不响应。
 *
 * 注意：推送面板（#push-modal）本身就是静态 .modal-mask，也算在内。
 * 推送面板开着时仍要响应的快捷键（⌘Enter = 面板主按钮、⌘S 照常保存）要把面板排除掉，
 * 只让「盖在面板上面 / 别的」浮层挡住它们：
 *   if (modalOpen(els.pushModal)) return;        // ⌘Enter、⌘S：推送面板开着照样走，其他弹窗开着才不响应
 *   if (modalOpen()) return;                     // ⌘\、⌘/ 等：任何弹窗（含推送面板）开着都不响应
 * @param {Element|null} [except]  不算这一个（和它里面的）——一般传推送面板的遮罩
 * @returns {boolean}
 */
export function modalOpen(except = null) {
  return [...document.querySelectorAll(MODAL_SEL)].some((node) => {
    if (except && (node === except || except.contains(node))) return false;
    return isShown(node);
  });
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/** 16px 的 SVG ×（线宽 1.7，跟随文字颜色）；静态弹窗的关闭键也可以直接用这段 */
export const CLOSE_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

/* ---------------- 页面滚动锁 ---------------- */

let lockCount = 0;
let lockSaved = null;

/**
 * 锁住页面滚动（<html> 加 .modal-lock，并直接写 overflow:hidden，不依赖 CSS）。
 * 可以叠加调用，全部释放后才解锁；本来有滚动条的页面保留滚动条的位置，内容不左右跳。
 * @returns {() => void} release
 */
export function lockPageScroll() {
  const html = document.documentElement;
  if (lockCount === 0) {
    const hasBar = window.innerWidth - html.clientWidth > 0;
    lockSaved = { overflow: html.style.overflow, gutter: html.style.scrollbarGutter };
    html.style.overflow = "hidden";
    if (hasBar) html.style.scrollbarGutter = "stable";
    html.classList.add("modal-lock");
  }
  lockCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount || !lockSaved) return;
    html.style.overflow = lockSaved.overflow;
    html.style.scrollbarGutter = lockSaved.gutter;
    html.classList.remove("modal-lock");
    lockSaved = null;
  };
}

/* ---------------- 点遮罩关闭（UI-18） ---------------- */

/**
 * 「点了遮罩」的统一判定：按下和松开（click）都在遮罩本身上才算，
 * 在弹窗里拖选文字、松手落到遮罩上不会关；刚打开 minOpenMs 内的点击也不算（双击按钮打开弹窗时不会一闪就没）。
 * 静态的 .modal-mask（一直在页面里、靠 .hidden / hidden 开关）也能用：变成可见时重新计时。
 * @param {HTMLElement} mask
 * @param {(e: MouseEvent) => any} close
 * @param {{ guard?: (e: MouseEvent) => boolean, minOpenMs?: number }} [opts]
 *        guard 返回 false 时不关（例如有没保存的改动）
 * @returns {() => void} unbind
 */
export function bindBackdropClose(mask, close, { guard = null, minOpenMs = 300 } = {}) {
  if (!mask || typeof close !== "function") return () => {};
  let downOnMask = false;
  let openedAt = Date.now();
  let shown = isShown(mask);
  const onDown = (e) => {
    downOnMask = e.target === mask;
  };
  // 点在遮罩上不抢焦点：不然输入框失焦、焦点掉到 body，Esc / Tab 都会从页面开始算
  const onMouseDown = (e) => {
    if (e.target === mask) e.preventDefault();
  };
  const onClick = (e) => {
    const hit = downOnMask && e.target === mask;
    downOnMask = false;
    if (!hit || Date.now() - openedAt < minOpenMs) return;
    if (typeof guard === "function" && guard(e) === false) return;
    close(e);
  };
  mask.addEventListener("pointerdown", onDown);
  mask.addEventListener("mousedown", onMouseDown);
  mask.addEventListener("click", onClick);
  // 静态弹窗：每次从隐藏变成显示时重新起算 minOpenMs
  let observer = null;
  if (typeof MutationObserver === "function") {
    observer = new MutationObserver(() => {
      const now = isShown(mask);
      if (now && !shown) {
        openedAt = Date.now();
        downOnMask = false;
      }
      shown = now;
    });
    observer.observe(mask, { attributes: true, attributeFilter: ["class", "hidden", "style"] });
  }
  return () => {
    mask.removeEventListener("pointerdown", onDown);
    mask.removeEventListener("mousedown", onMouseDown);
    mask.removeEventListener("click", onClick);
    if (observer) observer.disconnect();
  };
}

/* ---------------- openModal ---------------- */

const SIZES = new Set(["s", "m", "l", "xl"]);
/** openPushDialog 的旧默认聚焦：标了 focus 的按钮，否则第一个没有 kind 的按钮 */
const LEGACY_FOCUS = Symbol("legacy-focus");

function hasKind(b, kind) {
  return new RegExp(`(^|\\s)${kind}(\\s|$)`).test(String((b && b.kind) || ""));
}

/** 取消类按钮：有改动时点它要先确认 */
function isCancelButton(b) {
  return !!b && (b.cancel === true || b.id === "cancel" || b.id === "close");
}

function isTextField(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.isContentEditable) return true;
  if (node.tagName === "TEXTAREA") return true;
  if (node.tagName !== "INPUT") return false;
  return !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(node.type || "");
}

/**
 * 打开一个弹窗，等用户选一个按钮。
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.text]          标题下的说明（也可以写成 sub）
 * @param {Node}   [opts.body]          正文内容（列表、表单、链接等），包在 .modal-body.push-dialog-body 里
 * @param {Array<{
 *   id: string, label: string,
 *   kind?: ""|"primary"|"danger"|"danger solid",
 *   focus?: boolean, cancel?: boolean, disabled?: boolean, title?: string,
 *   onClick?: (ctx: {mask:HTMLElement, box:HTMLElement, button:HTMLButtonElement, close:(r?:string|null)=>void}) => any
 * }>} [opts.buttons]
 *        次要在左、主要在最右。onClick 返回 false（或 resolve 成 false）时不关弹窗（校验没过）。
 *        id 为 "cancel" / "close" 或标了 cancel:true 的按钮算「取消」：有改动时先问一句。
 * @param {"s"|"m"|"l"|"xl"} [opts.size]  440 / 640 / 940 / 1040；不给就沿用 .push-dialog 的宽度
 * @param {string} [opts.className]     .modal 上的额外类名
 * @param {string} [opts.maskClassName] .modal-mask 上的额外类名
 * @param {() => boolean} [opts.dirty]  有没保存的改动：true 时点遮罩不关，Esc / × / 取消先 confirmDiscard()
 * @param {string|(() => string)} [opts.discardText]   放弃确认里的说明；给函数就在要问的时候再取（内容随状态变）
 * @param {"primary"|"cancel"|string|HTMLElement} [opts.initialFocus]
 *        打开时聚焦谁：主按钮 / 取消 / 选择器 / 元素。默认：标了 focus 的按钮 → 有危险按钮时「取消」→ 主按钮 → 第一个次要按钮
 * @param {string|Node} [opts.footNote] 页脚左边的说明（可空）
 * @param {boolean} [opts.closeOnBackdrop=true]
 * @param {(ctx: {mask:HTMLElement, box:HTMLElement, body:HTMLElement|null, close:(r?:string|null)=>void, requestClose:()=>void}) => void} [opts.onOpen]
 * @param {(result: string|null) => void} [opts.onClose]
 * @returns {Promise<string|null>}  点了哪个按钮的 id；Esc / 点遮罩 / × 返回 null
 */
export function openModal({
  title = "",
  text = "",
  sub = "",
  body = null,
  buttons = [],
  size = "",
  className = "",
  maskClassName = "",
  dirty = null,
  discardText = "",
  initialFocus,
  footNote = null,
  closeOnBackdrop = true,
  onOpen = null,
  onClose = null
} = {}) {
  return new Promise((resolve) => {
    const id = `push-dialog-${++seq}`;
    const desc = text || sub;
    const lastFocus = document.activeElement;
    const mask = el("div", `modal-mask push-dialog-mask ${maskClassName}`.trim());
    const box = el("div", ["modal", "push-dialog", SIZES.has(size) ? `size-${size}` : "", className].filter(Boolean).join(" "));
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", `${id}-title`);
    box.tabIndex = -1; // Esc 让输入框失焦后焦点落在弹窗本身
    // 弹窗本身拿到焦点时 Chrome 会当成 :focus-visible 给整个框描一圈蓝边；它不是键盘停靠点，不要这圈
    box.style.outline = "none";
    if (desc) box.setAttribute("aria-describedby", `${id}-text`);

    const head = el("div", "modal-head");
    const headText = el("div");
    const h2 = el("h2", "", title);
    h2.id = `${id}-title`;
    headText.appendChild(h2);
    if (desc) {
      const p = el("p", "", desc);
      p.id = `${id}-text`;
      headText.appendChild(p);
    }
    const closeBtn = el("button", "icon-btn modal-close");
    closeBtn.type = "button";
    closeBtn.innerHTML = CLOSE_ICON_SVG;
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.title = "关闭（Esc）";
    head.append(headText, closeBtn);
    box.appendChild(head);

    let wrap = null;
    if (body) {
      wrap = el("div", "modal-body push-dialog-body");
      wrap.appendChild(body);
      box.appendChild(wrap);
    }

    const foot = el("div", "modal-foot");
    const note = el("div", "push-summary modal-foot-note");
    if (footNote instanceof Node) note.appendChild(footNote);
    else if (footNote) note.textContent = String(footNote);
    const actions = el("div", "modal-actions");
    const made = (Array.isArray(buttons) ? buttons : []).map((b) => {
      const btn = el("button", `btn${b.kind ? " " + b.kind : ""}`, b.label);
      btn.type = "button";
      btn.dataset.id = b.id;
      if (b.disabled) btn.disabled = true;
      if (b.title) btn.title = b.title;
      btn.addEventListener("click", () => onButton(b, btn));
      actions.appendChild(btn);
      return { b, btn };
    });
    foot.append(note, actions);
    box.appendChild(foot);
    mask.appendChild(box);

    let closed = false;
    let asking = false;
    // 按钮的异步 onClick 还没跑完：再点、Esc、×、遮罩都不理（防双击「保存」存两次）
    let pending = false;
    // Esc 让哪个输入框失焦了：接下来的 Tab / ⇧Tab 从它的下一个 / 上一个接着走，不跳回 ×
    let escapedFrom = null;
    const isDirty = () => {
      if (typeof dirty !== "function") return false;
      try {
        return !!dirty();
      } catch (e) {
        return false;
      }
    };
    const unbindBackdrop = closeOnBackdrop
      ? bindBackdropClose(mask, () => requestClose("backdrop"), { guard: () => !isDirty() })
      : () => {};
    const releaseScroll = lockPageScroll();

    function done(result = null) {
      if (closed) return;
      closed = true;
      window.removeEventListener("keydown", onKey, true);
      unbindBackdrop();
      releaseScroll();
      mask.remove();
      if (lastFocus && lastFocus.isConnected && typeof lastFocus.focus === "function") {
        try {
          lastFocus.focus();
        } catch (e) {
          /* ignore */
        }
      }
      if (typeof onClose === "function") {
        try {
          onClose(result);
        } catch (e) {
          /* 收尾出错不影响结果 */
        }
      }
      resolve(result);
    }

    /** Esc / × / 遮罩 / 取消：有改动时先问（遮罩直接不理） */
    async function requestClose(via = "close", result = null) {
      if (closed || asking || pending) return;
      if (isDirty()) {
        if (via === "backdrop") return;
        asking = true;
        const discard = await confirmDiscard({ text: typeof discardText === "function" ? discardText() : discardText });
        asking = false;
        if (!discard || closed) return;
      }
      done(result);
    }

    /**
     * 跑 onClick 期间：弹窗 aria-busy、按钮 aria-disabled（不用 disabled，免得焦点掉到 body），
     * 被点的按钮加 .is-busy。返回复原函数，只还原自己改过的属性。
     */
    function markPending(btn) {
      const saved = made.map(({ btn: x }) => [x, x.getAttribute("aria-disabled")]);
      const savedBusy = box.getAttribute("aria-busy");
      box.setAttribute("aria-busy", "true");
      made.forEach(({ btn: x }) => x.setAttribute("aria-disabled", "true"));
      btn.classList.add("is-busy");
      return () => {
        if (savedBusy == null) box.removeAttribute("aria-busy");
        else box.setAttribute("aria-busy", savedBusy);
        saved.forEach(([x, v]) => (v == null ? x.removeAttribute("aria-disabled") : x.setAttribute("aria-disabled", v)));
        btn.classList.remove("is-busy");
      };
    }

    async function onButton(b, btn) {
      if (closed || asking || pending || btn.disabled) return;
      if (isCancelButton(b)) {
        await requestClose("button", b.id);
        return;
      }
      if (typeof b.onClick === "function") {
        let keep = false;
        pending = true;
        const restore = markPending(btn);
        try {
          keep = (await b.onClick({ mask, box, button: btn, close: done })) === false;
        } catch (e) {
          keep = true;
          console.warn("[墨川] 弹窗按钮处理失败", e);
        } finally {
          pending = false;
          restore();
        }
        if (keep || closed) return;
      }
      done(b.id);
    }

    function onKey(e) {
      if (closed) return;
      // 只处理最上面那一层
      const masks = document.querySelectorAll(".push-dialog-mask");
      if (masks[masks.length - 1] !== mask) return;
      const active = document.activeElement;
      // 焦点在弹窗里的下拉菜单上（menu-keys.js）：Esc / Tab 先交给菜单，关菜单、不关弹窗
      if ((e.key === "Escape" || e.key === "Tab") && active?.closest?.("[data-menu-keys]")) return;
      if (e.key === "Escape") {
        if (e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        // UI-13：焦点在输入框里，第一次 Esc 只失焦，不关
        if (isTextField(active) && box.contains(active)) {
          escapedFrom = active;
          box.focus({ preventScroll: true });
          return;
        }
        requestClose("esc");
        return;
      }
      if (e.key === "Tab") {
        // Esc 失焦后焦点停在弹窗本身：从刚才那个输入框接着往后 / 往前走
        const from = active === box ? escapedFrom : null;
        escapedFrom = null;
        if (from && from.isConnected && box.contains(from)) {
          const items = focusablesIn(box);
          const at = items.indexOf(from);
          if (at >= 0) {
            e.preventDefault();
            e.stopPropagation();
            const n = items.length;
            items[(at + (e.shiftKey ? n - 1 : 1)) % n].focus();
            return;
          }
        }
        if (trapTab(e, box)) e.stopPropagation();
        return;
      }
      // 弹窗开着时 ⌘/Ctrl+Enter 别穿透到页面（页面会拿它开始推送）
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
      }
    }

    function pickFocus() {
      if (initialFocus && initialFocus.nodeType === 1) return initialFocus;
      if (typeof initialFocus === "string" && !/^(primary|cancel)$/.test(initialFocus)) {
        const hit = box.querySelector(initialFocus);
        if (hit) return hit;
      }
      const usable = made.filter((x) => !x.b.disabled);
      const flagged = usable.find((x) => x.b.focus);
      const plain = usable.find((x) => !x.b.kind);
      const cancel = usable.find((x) => isCancelButton(x.b)) || plain;
      const primary = usable.find((x) => hasKind(x.b, "primary"));
      let pick = null;
      if (initialFocus === LEGACY_FOCUS) pick = flagged || plain;
      else if (initialFocus === "primary") pick = primary || flagged || cancel;
      else if (initialFocus === "cancel") pick = cancel || flagged;
      else if (flagged) pick = flagged;
      else if (usable.some((x) => hasKind(x.b, "danger"))) pick = cancel || primary;
      else pick = primary || cancel;
      return pick ? pick.btn : null;
    }

    closeBtn.addEventListener("click", () => requestClose("close"));
    window.addEventListener("keydown", onKey, true);
    document.body.appendChild(mask);
    if (wrap) mountFields(wrap);
    const first = fieldTrigger(pickFocus() || closeBtn);
    try {
      first.focus();
    } catch (e) {
      closeBtn.focus();
    }
    if (typeof onOpen === "function") {
      try {
        onOpen({ mask, box, body: wrap, close: done, requestClose: () => requestClose("close") });
      } catch (e) {
        console.warn("[墨川] 弹窗 onOpen 出错", e);
      }
    }
  });
}

/**
 * 旧名字：参数同 openModal；默认聚焦保持原来的规则（标了 focus 的按钮，否则第一个次要按钮）。
 * @param {Parameters<typeof openModal>[0]} opts
 * @returns {Promise<string|null>}
 */
export function openPushDialog(opts = {}) {
  const o = opts || {};
  return openModal({ ...o, initialFocus: o.initialFocus != null ? o.initialFocus : LEGACY_FOCUS });
}

/**
 * 「放弃这次修改？」——编辑类弹窗有改动时，Esc / × / 取消先问这一句（UI-13）。
 * 默认焦点在「继续编辑」，Enter 不会一下子把改动扔掉。
 * @param {{ text?: string, title?: string, keepLabel?: string, discardLabel?: string }} [opts]
 * @returns {Promise<boolean>} true = 放弃修改
 */
export async function confirmDiscard({ text = "", title = "放弃这次修改？", keepLabel = "继续编辑", discardLabel = "放弃修改" } = {}) {
  const choice = await openModal({
    title,
    text: text || "改过的内容还没保存，放弃后找不回来。",
    size: "s",
    className: "confirm-dialog discard-dialog",
    buttons: [
      { id: "keep", label: keepLabel, focus: true },
      { id: "discard", label: discardLabel, kind: "danger solid" }
    ]
  });
  return choice === "discard";
}

/* ---------------- 读屏播报 ---------------- */

let liveEl = null;
let liveTimer = null;

/** 往一个常驻的 role=status 区域里写一句话（推送面板关着时也能被读屏读到） */
export function announce(text) {
  if (!text) return;
  if (!liveEl || !liveEl.isConnected) {
    liveEl = el("div", "push-sr-only");
    liveEl.setAttribute("role", "status");
    liveEl.setAttribute("aria-live", "polite");
    liveEl.setAttribute("aria-atomic", "true");
    document.body.appendChild(liveEl);
  }
  // 先清空再写：同一句话连说两次时读屏也会再读
  liveEl.textContent = "";
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    liveEl.textContent = text;
  }, 60);
}
