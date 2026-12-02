/**
 * 墨川 — 按钮的「进行中」状态（UI-41，从 collect-plus.js 的 runBusy 提出来全站共用）
 *
 * 触发异步任务的按钮统一这样做：按钮文字换成「正在打包…」、禁用、aria-busy=true，
 * 跑完复原；跑着的时候再点直接忽略（防双击）。toast 只用来报结果，不再用来报「正在…」。
 *
 * 用法：
 *   import { runBusy } from "./busy.js";
 *   await runBusy(btn, "正在打包…", () => downloadZip());
 *   // 出错时自己弹 toast、不往外抛：
 *   await runBusy(btn, "正在转成长文…", convert, { toast: pageToast });
 *   // 同一个动作有好几个按钮（或没有按钮）时，用 key 防重入：
 *   await runBusy(null, "", sync, { key: "sync" });
 */

const busyButtons = new WeakSet();
const busyKeys = new Set();

/** 这个按钮 / 动作是不是正在跑 */
export function isBusy(btnOrKey) {
  if (!btnOrKey) return false;
  return typeof btnOrKey === "string" ? busyKeys.has(btnOrKey) : busyButtons.has(btnOrKey);
}

/**
 * 跑一个按钮动作。
 * @template T
 * @param {HTMLElement|null} btn       要变成「进行中」的按钮（可为 null）
 * @param {string} busyLabel           进行中的文字，例如「正在打包…」；空字符串表示不改文字
 * @param {() => T|Promise<T>} fn
 * @param {object} [opts]
 * @param {string} [opts.key]          动作名：同 key 的动作没跑完时再调直接忽略（按钮不同也算）
 * @param {((text:string, opts?:object)=>any)|boolean} [opts.toast]
 *        给了就由这里报错（「打包失败：…」，tone=error）并返回 undefined，不往外抛；
 *        不给就复原按钮后把错误原样抛给调用方
 * @param {string} [opts.errorPrefix]  报错前缀；默认从 busyLabel 推（「正在打包…」→「打包失败」）
 * @returns {Promise<T|undefined>}     fn 的结果；正在跑时返回 undefined
 */
export async function runBusy(btn, busyLabel, fn, opts = {}) {
  const { key = "", toast = null, errorPrefix = "" } = opts || {};
  if ((key && busyKeys.has(key)) || (btn && busyButtons.has(btn))) return undefined;
  if (key) busyKeys.add(key);
  if (btn) busyButtons.add(btn);

  let restore = null;
  if (btn) restore = paintBusy(btn, busyLabel);
  try {
    return await fn();
  } catch (e) {
    if (!toast) throw e;
    const msg = (e && e.message) || String(e || "未知错误");
    // 「正在打包…」「打包中…」都推成「打包失败」
    const verb = String(busyLabel || "").replace(/^正在|[…\.。]+$/g, "").replace(/中$/, "");
    const prefix = errorPrefix || `${verb || "操作"}失败`;
    const show = typeof toast === "function" ? toast : await defaultToast();
    if (show) show(`${prefix}：${msg}`, { tone: "error" });
    return undefined;
  } finally {
    if (key) busyKeys.delete(key);
    if (btn) busyButtons.delete(btn);
    if (restore) restore();
  }
}

/** toast: true 时才去拿 pageToast（别让 busy.js 平白多一层依赖） */
async function defaultToast() {
  try {
    const mod = await import("./delete-undo.js");
    return mod.pageToast;
  } catch (e) {
    return null;
  }
}

/**
 * 把按钮画成「进行中」，返回复原函数。
 * 保留按钮里的图标（svg），只换文字；宽度先钉住，文字变短时按钮不跳。
 */
function paintBusy(btn, busyLabel) {
  const prevHtml = btn.innerHTML;
  const prevDisabled = btn.disabled;
  const prevMinWidth = btn.style.minWidth;
  const hadFocus = document.activeElement === btn;
  const width = btn.getBoundingClientRect ? btn.getBoundingClientRect().width : 0;
  if (width) btn.style.minWidth = `${Math.ceil(width)}px`;
  btn.disabled = true;
  btn.classList.add("is-busy");
  btn.setAttribute("aria-busy", "true");
  if (busyLabel) {
    const svg = btn.querySelector("svg");
    btn.textContent = "";
    if (svg) btn.appendChild(svg.cloneNode(true));
    btn.appendChild(document.createTextNode(busyLabel));
  }
  return () => {
    if (!btn.isConnected) return;
    if (busyLabel) btn.innerHTML = prevHtml;
    btn.disabled = prevDisabled;
    btn.style.minWidth = prevMinWidth;
    btn.classList.remove("is-busy");
    btn.removeAttribute("aria-busy");
    // 禁用时焦点会掉到 body：原来在按钮上的，跑完还回去（键盘用户不用重新找）
    if (hadFocus && (!document.activeElement || document.activeElement === document.body)) {
      try {
        btn.focus({ preventScroll: true });
      } catch (e) {
        /* ignore */
      }
    }
  };
}
