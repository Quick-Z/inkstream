/**
 * 墨川 — 素材库的几处补强（collect.js 只留最少的接入代码）
 *
 * U12  转成长文 / 转成图文 / 下载图片和视频：进行中把按钮改成「正在…」并禁用，防重复点；失败 toast 说清原因；
 *      转换前查这条素材是否已经转过，弹「打开它 / 再建一份」。
 *      UI-41：进行中状态交给全站共用的 busy.js；UI-17：「已经转过」走 openModal（有 ×、尺寸统一）。
 *      转换缓存兼容旧的单篇映射（collect-library.js），文稿已删时优先找上一份可打开的。
 * R12  素材库列表：标题 / 作者搜索框；列表一次只画前 SHELF_PAGE 条，其余点「再显示」。
 * S12  只放行 http(s) 链接（复用 source-bar.js 的 safeHttpUrl）。
 */

import { loadDoc } from "./store.js";
import { readPhotoIndex } from "./photo-index.js";
import { safeHttpUrl } from "./source-bar.js";
import { runBusy as runBusyButton } from "./busy.js";
import { openModal } from "./push-dialog.js";
import { untitledLabel } from "../shared/text.js";
import { readConverted, conversionLinks } from "./collect-library.js";

export { safeHttpUrl };

export { rememberConverted, forgetConverted } from "./collect-library.js";

/* ------------------------------------------------------------------ */
/* 进行中状态                                                          */
/* ------------------------------------------------------------------ */

/**
 * 跑一个按钮动作：同一个动作没跑完再点直接忽略；按钮换成 busyLabel 并禁用，结束后复原。
 * UI-41：实现在 busy.js（全站共用），这里只保留素材库原来的参数顺序。
 * @param {string} act               动作名（article / photo / download），同名动作不重入
 * @param {HTMLElement|null} btn
 * @param {string} busyLabel         例如「正在转成长文…」
 * @param {() => Promise<any>} fn
 * @param {(text:string, opts?:object)=>void} toast   出错时报「转成长文失败：…」（tone=error）
 * @returns {Promise<any>} fn 的结果；正在跑时返回 undefined
 */
export function runBusy(act, btn, busyLabel, fn, toast) {
  return runBusyButton(btn, busyLabel, fn, { key: act, toast: typeof toast === "function" ? toast : true });
}

/* ------------------------------------------------------------------ */
/* 已经转过吗                                                          */
/* ------------------------------------------------------------------ */

/**
 * 这条素材之前转成的长文 / 图文还在不在
 * @param {string} recordId
 * @param {"article"|"photo"} kind
 * @returns {Promise<{id:string, title:string, updatedAt:number}|null>}
 */
export async function findConverted(recordId, kind, linked = []) {
  const links = conversionLinks({ links: [...linked, ...conversionLinks(readConverted()[recordId])] });
  const list =
    kind === "photo"
      ? await readPhotoIndex().catch(() => [])
      : (await loadDoc("article-index").catch(() => null)) || [];
  const live = new Map((Array.isArray(list) ? list : []).filter(Boolean).map((p) => [p.id, p]));
  const hit = links.find((link) => link.kind === kind && live.has(link.id));
  const entry = hit && live.get(hit.id);
  if (!entry) return null;
  return { id: entry.id, title: String(entry.title || "").trim(), updatedAt: entry.updatedAt || hit.at || 0 };
}

/**
 * 已经转过时问一句：打开已有的 / 再建一份 / 算了
 * UI-17 / UI-18：走全站共用的 openModal（右上角 ×、size-s、mousedown + click 都在遮罩上才关、焦点陷阱与归还）
 * @param {{ kindLabel: string, kind?: "article"|"photo", title?: string }} opts
 * @returns {Promise<"open"|"new"|null>}
 */
export async function askReuse({ kindLabel, kind = "article", title }) {
  const name = title || untitledLabel(kind);
  const id = await openModal({
    title: `这条素材已经转过${kindLabel}`,
    text: `已有一份《${name}》。打开它接着改，还是再建一份新的？`,
    size: "s",
    className: "cp-reuse",
    initialFocus: "primary",
    buttons: [
      { id: "cancel", label: "取消" },
      { id: "new", label: "再建一份" },
      { id: "open", label: "打开它", kind: "primary" }
    ]
  });
  return id === "open" || id === "new" ? id : null;
}

/* ------------------------------------------------------------------ */
/* 列表：搜索 + 分批画                                                  */
/* ------------------------------------------------------------------ */

/** 一次画多少条；素材库上千条时不再一口气铺满、解码所有封面 */
export const SHELF_PAGE = 120;

let shelfQuery = "";
let shelfShown = SHELF_PAGE;
let shelfSearchTimer = null;

export function shelfLimit() {
  return shelfShown;
}

export function showMoreShelf() {
  shelfShown += SHELF_PAGE;
}

export function resetShelfPage() {
  shelfShown = SHELF_PAGE;
}

/** 立即清掉搜索，取消尚未触发的输入回调。筛选菜单由素材库页面一并重置。 */
export function clearShelfSearch() {
  clearTimeout(shelfSearchTimer);
  shelfSearchTimer = null;
  shelfQuery = "";
  const input = document.getElementById("shelf-search");
  if (input) input.value = "";
}

/** 标题 / 作者里包含关键词（不分大小写，空格分开的多个词都要命中） */
export function matchesShelfQuery(item) {
  const q = shelfQuery.trim().toLowerCase();
  if (!q) return true;
  const hay = `${item.title || ""}\n${item.author || ""}`.toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

export function hasShelfQuery() {
  return !!shelfQuery.trim();
}

/**
 * 在「素材」列表头下面挂一个搜索框
 * @param {HTMLElement} shelfEl   #shelf（ul）
 * @param {() => void} onChange    关键词变了以后重画列表
 */
export function mountShelfSearch(shelfEl, onChange) {
  if (!shelfEl || document.getElementById("shelf-search")) return;
  clearShelfSearch();
  resetShelfPage();
  const wrap = document.createElement("div");
  wrap.className = "cp-search";
  wrap.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>`;
  const input = document.createElement("input");
  input.id = "shelf-search";
  input.type = "search";
  input.placeholder = "搜标题或作者";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "搜索素材（标题或作者）");
  wrap.appendChild(input);
  const browse = document.getElementById("shelf-browse");
  if (browse) browse.prepend(wrap);
  else shelfEl.before(wrap);

  input.addEventListener("input", () => {
    clearTimeout(shelfSearchTimer);
    shelfSearchTimer = setTimeout(() => {
      shelfQuery = input.value;
      onChange();
    }, 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.isComposing && (input.value || hasShelfQuery())) {
      e.preventDefault();
      clearShelfSearch();
      onChange();
    }
  });
}

/** 列表底部「再显示 n 条」那一行 */
export function moreRowHtml(rest) {
  return `<li class="shelf-more"><button type="button" class="btn tiny" data-shelf-more>再显示 ${Math.min(rest, SHELF_PAGE)} 条（还有 ${rest} 条）</button></li>`;
}
