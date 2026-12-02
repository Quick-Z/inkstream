/**
 * 墨川 — 离开页面前先存（UI-34，从长文 app.js 的 R6 做法抽出来，长文、图文共用）
 *
 * 编辑器的自动保存有 1 秒多的防抖，关页、刷新、切走、点左上角品牌回首页时，最后一两秒的改动可能还没落盘：
 *   1. pagehide、切到别的标签页（visibilitychange → hidden）：等不了防抖，立刻开存（不等它写完）；
 *   2. beforeunload：pagehide 里的 IndexedDB 写入不保证能写完，还有没存上的改动就让浏览器问一句（兜底）；
 *   3. 左上角品牌链接是普通 <a>：有没存的改动时先拦下，等保存落盘再跳（最多等 flushTimeoutMs）。
 *
 * 用法（长文）：
 *   initLeaveGuards({
 *     isDirty: hasUnsavedEdits,      // 有没落盘的改动（含正在存、排队的）
 *     saveNow: saveBeforeLeave,      // 立刻开存、不用等（可省，省了就用 flush）
 *     flush: flushIfDirty            // 开存并等它写完
 *   });
 * 用法（图文）：
 *   initLeaveGuards({
 *     isDirty: () => isPhotoDirty() || saving || saveQueued,
 *     flush: flushSave
 *   });
 * 别的「原地跳走」（素材库转成长文后 location.href = …）可以用 navigateAfterFlush(href, { isDirty, flush })。
 */

const BRAND_SEL = ".topbar a.brand-link, .topbar a.brand";

/** flush 最多等多久就放行（IndexedDB 卡住时别让用户点了没反应） */
const FLUSH_TIMEOUT_MS = 5000;

function safeCall(fn) {
  try {
    return typeof fn === "function" ? fn() : undefined;
  } catch (e) {
    return undefined;
  }
}

/** 等 flush 写完，最多等 ms 毫秒；flush 抛错也放行（改动还在内存里，下次再存） */
export async function flushWithin(flush, ms = FLUSH_TIMEOUT_MS) {
  if (typeof flush !== "function") return;
  let timer = null;
  try {
    await Promise.race([
      Promise.resolve().then(flush),
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
      })
    ]);
  } catch (e) {
    /* 存失败也放行：保存状态那边会显示「保存失败」 */
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 有没存的改动时先存再跳；没有就直接跳。
 * @param {string} href
 * @param {{ isDirty?: () => boolean, flush?: () => any, timeoutMs?: number }} opts
 */
export async function navigateAfterFlush(href, { isDirty, flush, timeoutMs = FLUSH_TIMEOUT_MS } = {}) {
  if (!href) return;
  if (!isDirty || safeCall(isDirty)) await flushWithin(flush, timeoutMs);
  location.href = href;
}

function resolveLinks(brandLink) {
  if (brandLink === false || brandLink === null) return [];
  if (brandLink === undefined || brandLink === true) return [...document.querySelectorAll(BRAND_SEL)];
  if (typeof brandLink === "string") return [...document.querySelectorAll(brandLink)];
  if (brandLink instanceof Element) return [brandLink];
  if (typeof brandLink.length === "number") return [...brandLink].filter((n) => n instanceof Element);
  return [];
}

/**
 * 装上离开保护。
 * @param {object} opts
 * @param {() => boolean} opts.isDirty   还有没落盘的改动（含正在存、排队待存）→ true
 * @param {() => any} opts.flush         开存并返回一个写完才 resolve 的 Promise
 * @param {() => any} [opts.saveNow]     立刻开存（关页 / 切走时用，不等结果）；不给就用 flush
 * @param {HTMLElement|string|Iterable<HTMLElement>|false} [opts.brandLink]
 *        需要「先存再跳」的站内链接；默认是顶栏的品牌链接（.topbar a.brand-link / a.brand），false 表示不管
 * @param {boolean} [opts.prompt=true]   beforeunload 时有没存的改动是否让浏览器问一句
 * @param {number} [opts.flushTimeoutMs=5000]  点链接时最多等多久
 * @returns {() => void} 卸掉所有监听
 */
export function initLeaveGuards({ isDirty, flush, saveNow, brandLink, prompt = true, flushTimeoutMs = FLUSH_TIMEOUT_MS } = {}) {
  const dirty = () => !!safeCall(isDirty);
  const kick = () => {
    // 关页时只能「开个头」：IndexedDB 事务开起来了就有机会写完
    const fn = typeof saveNow === "function" ? saveNow : flush;
    try {
      const out = fn && fn();
      if (out && typeof out.catch === "function") out.catch(() => {});
    } catch (e) {
      /* ignore */
    }
  };

  const onPageHide = () => {
    if (dirty()) kick();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden" && dirty()) kick();
  };
  const onBeforeUnload = (e) => {
    if (!dirty()) return;
    kick();
    if (!prompt) return;
    e.preventDefault();
    e.returnValue = "";
  };

  window.addEventListener("pagehide", onPageHide);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("beforeunload", onBeforeUnload);

  const links = resolveLinks(brandLink);
  const onLinkClick = async (e) => {
    const link = e.currentTarget;
    // 新标签 / 新窗口打开、别的脚本已经处理过的，不拦
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (link.target && link.target !== "_self") return;
    if (!dirty()) return;
    e.preventDefault();
    const href = link.href;
    await flushWithin(flush, flushTimeoutMs);
    location.href = href;
  };
  links.forEach((a) => a.addEventListener("click", onLinkClick));

  return function dispose() {
    window.removeEventListener("pagehide", onPageHide);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("beforeunload", onBeforeUnload);
    links.forEach((a) => a.removeEventListener("click", onLinkClick));
  };
}
