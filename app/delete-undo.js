/**
 * 墨川 — 删除的统一做法（U16）
 *
 * 以前有三套：原生 confirm()（标题会露出 chrome-extension://… 地址）、自定义弹窗、按钮点两次。现在只剩两种：
 *   · 能撤销的删除（长文进「最近删除」、图文、素材、图片）：不问，直接删，
 *     底部弹一条带「撤销」的提示，保留 5 秒（鼠标停在上面或键盘聚焦时不倒计时）；
 *   · 撤销不了的（回收站里彻底删除、清空回收站、删主题）：confirmDialog 自定义弹窗确认，
 *     默认焦点在「取消」，Enter 不会一下子确认危险操作。
 *
 * 样式在 versions.css（第一次用时自动挂上，页面不用另写 <link>）。
 *
 * 另外这里是全站唯一的页面提示（UI-19，规范见 docs/UI-SPEC.md §2「Toast」）：
 *   pageToast(text, msOrOpts) / toast(text, msOrOpts)
 *     · 时长按字数算：clamp(2000 + 60 × 字数, 2600, 8000)；报错（tone:"error"）至少 8 秒、带 ×、role=alert；
 *     · 鼠标停在上面或键盘聚焦时不倒计时；只有一个计时器，旧提示的计时器不会把新提示提前收掉；
 *     · 只有一个队列：报错 / 带操作的提示还在时，普通提示排在后面，等它收起再出，不会把报错顶掉；
 *     · 页面里还没迁过来的 toast() 改写 #toast 时，报错的红点、×、role=alert 会撤掉，不串到它那条上；
 *     · 撤销条和普通提示上下堆叠（撤销条在时 <html> 带 .has-undo-toast），不再互相收起。
 *
 * 用法：
 *   import { pageToast, toast, showUndoToast, confirmDialog } from "./delete-undo.js";
 *   toast("已保存");
 *   toast("导出失败：" + e.message, { tone: "error" });
 *   toast("已复制到剪贴板", { tone: "success" });
 *   toast("已把 3 张图移出", { action: { label: "查看", onClick: () => openList() } });
 *   toast("正在打包…", 1600);                    // 第二个参数是数字：照旧当毫秒数
 */

import { openPushDialog, CLOSE_ICON_SVG } from "./push-dialog.js";
import { TITLE_OVERRIDE_PREFIX, TEXT_OVERRIDE_PREFIX } from "./local-residue.js";

export const UNDO_MS = 5000;

/* ---------------- 样式 ---------------- */

const CSS_HREF = new URL("./versions.css", import.meta.url).href;

/** 把 versions.css 挂到页面上（已经有了就不重复挂） */
export function ensureDeleteCss() {
  if (typeof document === "undefined") return;
  const exists = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href === CSS_HREF);
  if (exists) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = CSS_HREF;
  document.head.appendChild(link);
}

/* ---------------- 自定义确认弹窗 ---------------- */

/**
 * 删除确认（撤销不了的操作才用）
 * @param {{ title: string, text?: string, confirmLabel?: string, cancelLabel?: string, danger?: boolean, body?: Node }} opts
 * @returns {Promise<boolean>}
 */
export async function confirmDialog({ title, text = "", confirmLabel = "删除", cancelLabel = "取消", danger = true, body = null } = {}) {
  ensureDeleteCss();
  const result = await openPushDialog({
    title,
    text,
    body,
    size: "s",
    className: "confirm-dialog",
    buttons: [
      { id: "cancel", label: cancelLabel },
      // UI-14：弹窗里不可撤销的最终确认统一用实心红（.btn.danger.solid），页面上的触发按钮才用浅红
      { id: "ok", label: confirmLabel, kind: danger ? "danger solid" : "primary" }
    ]
  });
  return result === "ok";
}

/* ---------------- 页面 toast（没有就自己建一个） ---------------- */

const TOAST_MIN_MS = 2600;
const TOAST_MAX_MS = 8000;
const TOAST_ERROR_MS = 8000;
const TOAST_QUEUE_MAX = 3; // 排队最多留 3 条，再多丢最早的（过时的普通提示没必要补看）
const TOAST_GAP_MS = 180; // 上一条收起到下一条出来之间空一下，看得出是新的一条

/** 当前这条提示：同一时间只有一个计时器（UI-19：以前各模块各自计时，会把别人的提示提前收掉） */
let toastTimer = null;
let toastSeq = 0;
let toastNow = null; // { seq, node, tone, sticky, remaining, startedAt, paused }
/** 报错 / 带操作的提示还在时，后来的普通提示在这里排队：{ text, opts } */
const toastQueue = [];
let toastNextTimer = null;
const toastBound = new WeakSet();

/**
 * 按字数算停留时长：clamp(2000 + 60 × 字数, 2600, 8000)；报错至少 8 秒
 * @param {string} text
 * @param {"info"|"success"|"error"} [tone]
 */
export function toastDuration(text, tone = "info") {
  const n = Array.from(String(text || "")).length;
  const ms = Math.min(TOAST_MAX_MS, Math.max(TOAST_MIN_MS, 2000 + 60 * n));
  return tone === "error" ? Math.max(TOAST_ERROR_MS, ms) : ms;
}

function toastHost() {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast hidden";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  if (!toastBound.has(el)) {
    toastBound.add(el);
    // 鼠标停在上面、键盘聚焦到「×」或操作按钮时不倒计时
    el.addEventListener("mouseenter", pauseToast);
    el.addEventListener("focusin", pauseToast);
    el.addEventListener("mouseleave", () => resumeToast(el));
    el.addEventListener("focusout", () => setTimeout(() => resumeToast(el), 0));
    // 页面里还有没迁过来的 toast()（直接改 textContent / .hidden）：盯着 #toast，别和它们互相串
    if (typeof MutationObserver === "function") {
      new MutationObserver(() => onToastMutated(el)).observe(el, {
        childList: true,
        attributes: true,
        attributeFilter: ["class"]
      });
    }
  }
  return el;
}

/**
 * 回到普通提示的样子：去掉红点 / 绿点 / × / 操作按钮的版式，role 回到 status。
 * 页面旧的 toast() 只改文字不碰类名，不清掉的话报错之后的每条提示都会带红点、被读屏抢读（UI-19）。
 */
function resetToastLook(el) {
  if (!el) return;
  el.classList.remove("is-error", "is-success", "has-action", "has-close");
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
}

/** #toast 被改了：分清是我们自己写的，还是页面旧 toast() 写的 / 它的旧计时器收的 */
function onToastMutated(el) {
  const now = toastNow;
  const hidden = el.classList.contains("hidden");
  if (now && !now.node.isConnected) {
    // 别的模块把文字换掉了：我们这条已经不在，计时器作废，样子复原成普通提示
    clearTimeout(toastTimer);
    toastNow = null;
    resetToastLook(el);
    return;
  }
  if (now && hidden) {
    // 我们这条还在，却被别的模块的旧计时器收了：报错（至少 8 秒）和带操作的放回来；普通提示就当它结束了
    if (now.sticky) {
      el.classList.remove("hidden");
      return;
    }
    clearTimeout(toastTimer);
    toastNow = null;
    resetToastLook(el);
  }
  if (!toastNow && hidden) scheduleNextToast();
}

/** 排着的下一条：等 #toast 空出来（我们的、页面自己的都收起了）再出 */
function scheduleNextToast() {
  if (toastNextTimer || !toastQueue.length) return;
  toastNextTimer = setTimeout(() => {
    toastNextTimer = null;
    const el = document.getElementById("toast");
    // 这期间又有提示占着（新报错，或页面自己的 toast()）：等它收起时 onToastMutated 会再叫一次
    if (toastNow || (el && !el.classList.contains("hidden"))) return;
    const next = toastQueue.shift();
    if (next) showToast(next.text, next.opts);
  }, TOAST_GAP_MS);
}

function pauseToast() {
  const now = toastNow;
  if (!now || now.paused) return;
  clearTimeout(toastTimer);
  now.remaining = Math.max(0, now.remaining - (Date.now() - now.startedAt));
  now.paused = true;
}

function resumeToast(el) {
  const now = toastNow;
  if (!now || !now.paused) return;
  if (el.matches(":hover") || el.contains(document.activeElement)) return;
  now.paused = false;
  // 读到一半移开：至少再留 1.5 秒
  armToast(Math.max(1500, now.remaining));
}

function armToast(ms) {
  clearTimeout(toastTimer);
  const now = toastNow;
  if (!now) return;
  now.remaining = ms;
  now.startedAt = Date.now();
  if (!Number.isFinite(ms)) return; // 不自动消失，等用户点 ×
  const seq = now.seq;
  toastTimer = setTimeout(() => {
    if (!toastNow || toastNow.seq !== seq) return;
    if (!toastNow.node.isConnected) {
      // 页面旧的 toast() 后来改写了内容（我们的节点不在了）：不去收它那条，只把报错的样子撤掉
      toastNow = null;
      resetToastLook(document.getElementById("toast"));
      return;
    }
    hideToast();
  }, ms);
}

/** 收起页面提示（排着队的下一条随后出来） */
export function hideToast({ clearQueue = false } = {}) {
  if (typeof document === "undefined") return;
  clearTimeout(toastTimer);
  if (clearQueue) {
    clearTimeout(toastNextTimer);
    toastNextTimer = null;
    toastQueue.length = 0;
  }
  toastNow = null;
  const el = document.getElementById("toast");
  if (el) {
    el.classList.add("hidden");
    resetToastLook(el);
  }
  if (!clearQueue) scheduleNextToast();
}

/** 现在显示着的是不是「要紧的」那条（报错 / 带操作按钮）：普通提示不能把它顶掉 */
function stickyShowing(el) {
  const now = toastNow;
  return !!now && now.sticky && now.node.isConnected && !el.classList.contains("hidden");
}

function enqueueToast(text, opts) {
  const s = String(text);
  // 和正在显示的、队尾的是同一句就不重复排
  const last = toastQueue[toastQueue.length - 1];
  if ((last && last.text === s) || (toastNow && toastNow.node.isConnected && toastNow.node.textContent === s)) return;
  toastQueue.push({ text: s, opts });
  while (toastQueue.length > TOAST_QUEUE_MAX) toastQueue.shift();
}

/**
 * 往页面的 #toast 里写一句；页面没有 #toast 时自己建一个同款的。
 * @param {string} text
 * @param {number|{
 *   tone?: "info"|"success"|"error",
 *   ms?: number,
 *   action?: { label: string, onClick: () => any },
 *   closable?: boolean
 * }} [msOrOpts]  数字 = 停留毫秒数（旧写法）；ms 给 Infinity 表示不自动消失（会带 ×）
 * @returns {number} 停留的毫秒数（排队的是轮到它时的停留时长；没显示时为 0）
 *
 * 排队（UI-19「只有一个队列」）：报错、带操作按钮的提示还在时，普通提示先排着，等它收起再出（最多排 3 条）；
 * 新的报错 / 带操作的提示直接顶上（越新越要紧）；普通提示之间照旧新的替掉旧的。
 */
export function pageToast(text, msOrOpts) {
  if (!text || typeof document === "undefined") return 0;
  const opts = typeof msOrOpts === "number" ? { ms: msOrOpts } : msOrOpts || {};
  const { tone, ms, action } = toastPlan(text, opts);
  const el = toastHost();
  if (tone !== "error" && !action && (stickyShowing(el) || toastQueue.length)) {
    // 队里已有等着的也接在后面，保持先来后到
    enqueueToast(text, opts);
    if (!stickyShowing(el)) scheduleNextToast();
    return ms;
  }
  return showToast(text, opts);
}

/** 按参数算出语气、时长、操作按钮、要不要 × */
function toastPlan(text, opts) {
  const tone = opts.tone === "error" || opts.tone === "success" ? opts.tone : "info";
  let ms = typeof opts.ms === "number" && opts.ms > 0 ? opts.ms : toastDuration(text, tone);
  if (tone === "error") ms = Math.max(TOAST_ERROR_MS, ms);
  const action = opts.action && opts.action.label && typeof opts.action.onClick === "function" ? opts.action : null;
  const closable = tone === "error" || opts.closable === true || !Number.isFinite(ms);
  return { tone, ms, action, closable };
}

/** 真正写进 #toast（不排队） */
function showToast(text, opts) {
  const { tone, ms, action, closable } = toastPlan(text, opts || {});
  const el = toastHost();
  // 先改角色再写字：报错用 alert 立刻播报，普通提示 status 礼貌播报
  el.setAttribute("role", tone === "error" ? "alert" : "status");
  el.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
  el.classList.toggle("is-error", tone === "error");
  el.classList.toggle("is-success", tone === "success");
  el.classList.toggle("has-action", !!action);
  el.classList.toggle("has-close", closable);

  el.textContent = "";
  let node;
  if (!action && !closable) {
    node = document.createTextNode(String(text));
    el.appendChild(node);
  } else {
    node = document.createElement("span");
    node.className = "toast-text";
    node.textContent = String(text);
    el.appendChild(node);
    if (action) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toast-action";
      btn.textContent = action.label;
      btn.addEventListener("click", () => {
        hideToast();
        try {
          action.onClick();
        } catch (e) {
          /* 操作自己的错误不影响提示 */
        }
      });
      el.appendChild(btn);
    }
    if (closable) {
      const close = document.createElement("button");
      close.type = "button";
      close.className = "toast-close";
      close.setAttribute("aria-label", "关闭提示");
      close.title = "关闭";
      close.innerHTML = CLOSE_ICON_SVG;
      close.addEventListener("click", hideToast);
      el.appendChild(close);
    }
  }
  el.classList.remove("hidden");

  toastSeq += 1;
  toastNow = {
    seq: toastSeq,
    node,
    tone,
    sticky: tone === "error" || !!action,
    remaining: ms,
    startedAt: Date.now(),
    paused: false
  };
  // 新提示出来时鼠标正停在提示上：先不倒计时，移开再算
  if (el.matches(":hover") || el.contains(document.activeElement)) {
    toastNow.paused = true;
    clearTimeout(toastTimer);
  } else {
    armToast(ms);
  }
  return ms;
}

/** pageToast 的短名字，各页面迁移时直接 import { toast } 替掉自己那份 */
export { pageToast as toast };

/* ---------------- 带「撤销」的提示 ---------------- */

let current = null;

/**
 * 删完弹一条「已删除 … 撤销」。同一时间只有一条：新的出来时，旧的立刻生效（onExpire）。
 * @param {string} text
 * @param {{ onUndo?: () => any, onExpire?: () => any, duration?: number, label?: string }} [opts]
 * @returns {{ dismiss: () => void, undo: () => Promise<void> }}
 */
export function showUndoToast(text, { onUndo, onExpire, duration = UNDO_MS, label = "撤销" } = {}) {
  ensureDeleteCss();
  if (current) current.dismiss();

  const box = document.createElement("div");
  box.className = "undo-toast";
  box.setAttribute("role", "status");
  box.setAttribute("aria-live", "polite");
  box.style.setProperty("--undo-ms", `${duration}ms`);
  const msg = document.createElement("span");
  msg.className = "undo-toast-text";
  msg.textContent = text;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "undo-toast-btn";
  btn.textContent = label;
  const bar = document.createElement("span");
  bar.className = "undo-toast-bar";
  bar.setAttribute("aria-hidden", "true");
  box.append(msg, btn, bar);

  // UI-19：不再收起页面自己的 toast；撤销条在时 <html> 带 .has-undo-toast，CSS 把普通提示往上挪，两条上下堆叠
  document.body.appendChild(box);
  document.documentElement.classList.add("has-undo-toast");

  let finished = false;
  let timer = null;
  let remaining = duration;
  let startedAt = Date.now();

  const start = () => {
    clearTimeout(timer);
    startedAt = Date.now();
    timer = setTimeout(expire, remaining);
    box.classList.remove("is-paused");
  };
  const pause = () => {
    if (finished) return;
    clearTimeout(timer);
    remaining = Math.max(800, remaining - (Date.now() - startedAt));
    box.classList.add("is-paused");
  };

  function close() {
    clearTimeout(timer);
    window.removeEventListener("pagehide", expire);
    box.remove();
    if (current === handle) current = null;
    if (!document.querySelector(".undo-toast")) document.documentElement.classList.remove("has-undo-toast");
  }
  function expire() {
    if (finished) return;
    finished = true;
    close();
    try {
      if (typeof onExpire === "function") onExpire();
    } catch (e) {
      /* 生效后的收尾失败不影响页面 */
    }
  }
  async function undo() {
    if (finished) return;
    finished = true;
    close();
    if (typeof onUndo !== "function") return;
    try {
      await onUndo();
    } catch (e) {
      pageToast("没能撤销：" + ((e && e.message) || e), { tone: "error" });
    }
  }

  btn.addEventListener("click", undo);
  box.addEventListener("mouseenter", pause);
  box.addEventListener("mouseleave", () => !finished && start());
  box.addEventListener("focusin", pause);
  box.addEventListener("focusout", () => !finished && !box.matches(":hover") && start());
  window.addEventListener("pagehide", expire);

  const handle = { dismiss: expire, undo };
  current = handle;
  start();
  return handle;
}

/* ---------------- 按文稿存的短标题 / 短文案：删除时先收起来，撤销时放回去 ---------------- */

/**
 * 读出并删掉某篇的各平台短标题 / 短文案（S4），返回一个「放回去」的函数
 * @param {string} docId
 * @returns {() => void}
 */
export function takeDocOverrides(docId) {
  const saved = [];
  if (!docId) return () => {};
  [TITLE_OVERRIDE_PREFIX, TEXT_OVERRIDE_PREFIX].forEach((prefix) => {
    const key = prefix + docId;
    try {
      const value = localStorage.getItem(key);
      if (value != null) {
        saved.push([key, value]);
        localStorage.removeItem(key);
      }
    } catch (e) {
      /* ignore */
    }
  });
  return () => {
    saved.forEach(([key, value]) => {
      try {
        if (localStorage.getItem(key) == null) localStorage.setItem(key, value);
      } catch (e) {
        /* ignore */
      }
    });
  };
}
