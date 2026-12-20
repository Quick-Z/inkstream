/**
 * 墨川 — 长文 / 图文的「最近删除」（P2-5，和 U16 的删除后可撤销是同一套）
 *
 * 存储：article-trash / photo-trash = [{ id, title, updatedAt, deletedAt, pos }]，新删的在前。
 *   删除一篇时只把它的索引项从 article-index / photo-index 挪到对应的回收站（同一个事务，updateDocs），
 *   article:<id> / article-images:<id> / article-versions:<id>、photo:<id> / photo-images:<id> 原样不动；
 *   恢复就是挪回去，正文、图片和历史版本都在。
 *   这样做而不是在索引里标 deletedAt：首页、采集库、备份……所有读索引的地方
 *   天然看不到已删除的稿子，不会因为哪一处漏判而让它冒出来。
 *   个别情况下（另一个窗口在挪走的同时又存了一次）同一篇可能两边都有：以索引为准，算没删。
 * 期限：30 天，打开编辑器（purgeExpiredTrash）和打开「最近删除」时把过期的彻底删掉
 *   （正文、图片、历史版本、各平台短标题一起）。
 * 同步（BroadcastChannel "inkstream:sync"）：
 *   挪进来 { type:"deleted", id, articles }（编辑器已有的消息，由编辑器自己的 syncSend 发）；
 *   恢复   { type:"created", id, articles, restored:true }；
 *   彻底删除 / 清空 { type:"trash" }（只影响回收站数量）。
 *   图文用同样的消息，带 kind:"photo"，不带整份列表。
 * 界面（UI-38）：长文侧栏 kind:"article"、图文侧栏 kind:"photo"；首页传 kind:"all"，
 *   入口计数取两边合计，弹窗里两类混排（按删除时间），每行带「长文 / 图文」小签，恢复 / 彻底删除各走各的。
 *   不传 kind 仍按长文（app.js 的侧栏就是这样挂的）。
 */

import {
  loadDoc,
  updateDocs,
  deleteDocs,
  ARTICLE_TRASH_KEY,
  PHOTO_TRASH_KEY,
  ARTICLE_VERSIONS_PREFIX
} from "./store.js";
import { clearTitleOverrides } from "./local-residue.js";
import { ENTRY_ICONS, TRASH_ICON } from "./entries.js";
import { trapTab, CLOSE_ICON_SVG } from "./push-dialog.js";
import { confirmDialog, ensureDeleteCss, pageToast } from "./delete-undo.js";
import { formatWhen } from "../shared/text.js";

export { ARTICLE_TRASH_KEY, PHOTO_TRASH_KEY };
export const ARTICLE_INDEX_KEY = "article-index";
export const PHOTO_INDEX_KEY = "photo-index";
export const TRASH_DAYS = 30;
export const TRASH_SYNC_TYPE = "trash";
const DAY_MS = 24 * 60 * 60 * 1000;

/** 回收站的两套数据：长文和图文共用同一套逻辑，只是索引 / 键前缀和文案不同 */
const FAMILY = {
  article: {
    kind: "article",
    indexKey: ARTICLE_INDEX_KEY,
    trashKey: ARTICLE_TRASH_KEY,
    docPrefix: "article:",
    imagesPrefix: "article-images:",
    extraPrefixes: [ARTICLE_VERSIONS_PREFIX],
    label: "长文",
    unit: "篇",
    fallbackTitle: "未命名文稿",
    icon: "long"
  },
  photo: {
    kind: "photo",
    indexKey: PHOTO_INDEX_KEY,
    trashKey: PHOTO_TRASH_KEY,
    docPrefix: "photo:",
    imagesPrefix: "photo-images:",
    extraPrefixes: [],
    label: "图文",
    unit: "篇",
    fallbackTitle: "未命名图文",
    icon: "photo"
  }
};

function familyOf(kind) {
  return FAMILY[kind === "photo" ? "photo" : "article"];
}

/** 界面上的范围：一类，或者首页的「两类合在一起」 */
function scopeOf(kind) {
  return kind === "all" ? "all" : kind === "photo" ? "photo" : "article";
}

/** 这个范围包含哪几类数据 */
function kindsOf(scope) {
  return scope === "all" ? ["article", "photo"] : [scope];
}

/**
 * 某个范围里回收站的稿子（新删的在前）；每条带上 kind，合并显示时各走各的恢复 / 删除
 * @param {"article"|"photo"|"all"} scope
 * @returns {Promise<Array<object & {kind: "article"|"photo"}>>}
 */
export async function readTrashScope(scope = "article") {
  const lists = await Promise.all(
    kindsOf(scopeOf(scope)).map(async (kind) => (await readTrash(kind).catch(() => [])).map((e) => ({ ...e, kind })))
  );
  return lists.flat().sort((a, b) => (Number(b.deletedAt) || 0) - (Number(a.deletedAt) || 0));
}

/* ------------------------------------------------------------------ */
/* 数据                                                                */
/* ------------------------------------------------------------------ */

function cleanList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== "object" || typeof e.id !== "string" || !e.id || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

function liveIds(index) {
  return new Set(cleanList(index).map((a) => a.id));
}

let channel = null;
function sync(msg) {
  try {
    if (!channel) channel = new BroadcastChannel("inkstream:sync");
    channel.postMessage(msg);
  } catch (e) {
    /* 页面正在关闭时可能抛错，忽略 */
  }
}

/** 回收站里的稿子（已经回到索引的不算），新删的在前 */
export async function readTrash(kind = "article") {
  const fam = familyOf(kind);
  const [trash, index] = await Promise.all([
    loadDoc(fam.trashKey).catch(() => null),
    loadDoc(fam.indexKey).catch(() => null)
  ]);
  const live = liveIds(index);
  return cleanList(trash)
    .filter((e) => !live.has(e.id))
    .sort((a, b) => (Number(b.deletedAt) || 0) - (Number(a.deletedAt) || 0));
}

/** 已删除的 id 集合（备份等需要排除已删除稿件的地方用） */
export async function trashedIds(kind = "article") {
  return new Set((await readTrash(kind)).map((e) => e.id));
}

export async function trashedPhotoIds() {
  return trashedIds("photo");
}

/**
 * 挪进回收站：索引去掉这一条、回收站加上（同一个事务）
 * @param {"article"|"photo"} kind
 * @param {string} id
 * @param {object} [fallback] 索引里找不到时用的条目
 * @returns {Promise<{list: Array, trash: Array, entry: object|null}>}
 */
export async function moveToTrash(kind, id, fallback = null) {
  const fam = familyOf(kind);
  const now = Date.now();
  let moved = null;
  const [index, trash] = await updateDocs([fam.indexKey, fam.trashKey], ([idx, tr]) => {
    const list = cleanList(idx);
    const pos = list.findIndex((a) => a.id === id);
    const base = pos >= 0 ? list[pos] : fallback && fallback.id === id ? fallback : null;
    if (!base) return undefined;
    moved = { ...base, id, deletedAt: now, pos: Math.max(0, pos) };
    const rest = cleanList(tr).filter((e) => e.id !== id);
    return [pos >= 0 ? list.filter((a) => a.id !== id) : undefined, [moved, ...rest]];
  });
  return { list: cleanList(index), trash: cleanList(trash), entry: moved };
}

/** 长文版：保持原来的返回字段名 */
export async function moveArticleToTrash(id, fallback = null) {
  const res = await moveToTrash("article", id, fallback);
  return { articles: res.list, trash: res.trash, entry: res.entry };
}

/** 图文版 */
export async function movePhotoToTrash(id, fallback = null) {
  const res = await moveToTrash("photo", id, fallback);
  return { photos: res.list, trash: res.trash, entry: res.entry };
}

/**
 * 从回收站挪回去
 * @param {"article"|"photo"} kind
 * @param {string} id
 * @param {{ place?: "original"|"front" }} [opts]
 * @returns {Promise<{list: Array, trash: Array, entry: object|null}>}
 */
export async function restoreFromTrash(kind, id, { place = "front" } = {}) {
  const fam = familyOf(kind);
  let restored = null;
  const [index, trash] = await updateDocs([fam.indexKey, fam.trashKey], ([idx, tr]) => {
    const trashList = cleanList(tr);
    const hit = trashList.find((e) => e.id === id);
    if (!hit) return undefined;
    const { deletedAt, pos, ...entry } = hit;
    restored = entry;
    const rest = trashList.filter((e) => e.id !== id);
    const list = cleanList(idx);
    if (list.some((a) => a.id === id)) return [undefined, rest];
    const next = list.slice();
    const at = place === "original" ? Math.min(Math.max(0, Number(pos) || 0), next.length) : 0;
    next.splice(at, 0, entry);
    return [next, rest];
  });
  if (restored) {
    const message =
      kind === "photo"
        ? { type: "created", kind: "photo", id, restored: true }
        : { type: "created", id, articles: cleanList(index), restored: true };
    sync(message);
  }
  return { list: cleanList(index), trash: cleanList(trash), entry: restored };
}

export async function restoreArticleFromTrash(id, opts) {
  const res = await restoreFromTrash("article", id, opts);
  return { articles: res.list, trash: res.trash, entry: res.entry };
}

export async function restorePhotoFromTrash(id, opts) {
  const res = await restoreFromTrash("photo", id, opts);
  return { photos: res.list, trash: res.trash, entry: res.entry };
}

/**
 * 彻底删除（正文、图片；长文还包括历史版本和短标题）。已经回到索引的只去掉回收站条目，数据不动。
 * @param {"article"|"photo"} kind
 * @param {string[]} ids
 * @returns {Promise<number>} 真正删掉了几篇
 */
export async function purgeFamily(kind, ids) {
  const fam = familyOf(kind);
  const wanted = new Set((ids || []).filter((id) => typeof id === "string" && id));
  if (!wanted.size) return 0;
  let live = new Set();
  await updateDocs([fam.indexKey, fam.trashKey], ([idx, tr]) => {
    live = liveIds(idx);
    const list = cleanList(tr);
    const next = list.filter((e) => !wanted.has(e.id));
    return [undefined, next.length === list.length ? undefined : next];
  });
  const dead = [...wanted].filter((id) => !live.has(id));
  if (dead.length) {
    const keys = [];
    dead.forEach((id) => {
      keys.push(fam.docPrefix + id, fam.imagesPrefix + id);
      fam.extraPrefixes.forEach((prefix) => keys.push(prefix + id));
    });
    await deleteDocs(keys);
    dead.forEach((id) => clearTitleOverrides(id, kind));
  }
  sync(kind === "photo" ? { type: TRASH_SYNC_TYPE, kind: "photo" } : { type: TRASH_SYNC_TYPE });
  return dead.length;
}

export async function purgeArticles(ids) {
  return purgeFamily("article", ids);
}

export async function purgePhotos(ids) {
  return purgeFamily("photo", ids);
}

/** 删除超过 30 天的（打开编辑器时调用）；返回删了几篇 */
export async function purgeExpiredTrash(kind = "article", now = Date.now()) {
  const list = cleanList(await loadDoc(familyOf(kind).trashKey).catch(() => null));
  const expired = list.filter((e) => {
    const at = Number(e.deletedAt) || 0;
    return at > 0 && now - at > TRASH_DAYS * DAY_MS;
  });
  if (!expired.length) return 0;
  return purgeFamily(kind, expired.map((e) => e.id));
}

export async function purgeExpiredPhotoTrash(now = Date.now()) {
  return purgeExpiredTrash("photo", now);
}

export function daysLeft(entry, now = Date.now()) {
  const at = Number(entry && entry.deletedAt) || now;
  return Math.max(0, Math.ceil((at + TRASH_DAYS * DAY_MS - now) / DAY_MS));
}

/* ------------------------------------------------------------------ */
/* 界面：入口按钮 + 「最近删除」弹窗                                     */
/* ------------------------------------------------------------------ */

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function titleOf(e, kind = "article") {
  const fam = familyOf(kind);
  return (e && e.title && String(e.title).trim()) || fam.fallbackTitle;
}

/** UI-51：时间统一走 formatWhen（今天 13:35 / 昨天 13:35 / 11 月 29 日 / 2025 年 11 月 29 日） */
function whenText(ts) {
  return ts ? formatWhen(ts) : "";
}

const entries = new Set();

/** 刷新所有入口上的数量（长文和图文各读各的回收站；首页的合并入口取两边合计） */
export async function refreshTrashEntries() {
  if (!entries.size) return;
  const kinds = new Set();
  entries.forEach((entry) => kindsOf(entry.kind).forEach((k) => kinds.add(k)));
  const counts = new Map();
  await Promise.all(
    [...kinds].map(async (kind) => {
      const list = await readTrash(kind).catch(() => []);
      counts.set(kind, list.length);
    })
  );
  entries.forEach((entry) => {
    const byKind = {};
    kindsOf(entry.kind).forEach((k) => (byKind[k] = counts.get(k) || 0));
    const total = Object.values(byKind).reduce((a, b) => a + b, 0);
    entry.paint(total, byKind);
  });
}

let listening = false;
let refreshTimer = null;
function listenSync() {
  if (listening) return;
  listening = true;
  let rx = null;
  try {
    rx = new BroadcastChannel("inkstream:sync");
  } catch (e) {
    return;
  }
  rx.addEventListener("message", (e) => {
    const msg = e.data;
    if (!msg || typeof msg !== "object") return;
    if (!["deleted", "created", "restored", "wiped", TRASH_SYNC_TYPE].includes(msg.type)) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refreshTrashEntries().catch(() => {}), 150);
  });
}

/**
 * 在 container 末尾挂一个「最近删除（n）」入口，回收站空时隐藏。
 * @param {HTMLElement} container
 * @param {{ kind?: "article"|"photo"|"all", className?: string, onRestored?: (entry, list, kind) => any, compact?: boolean }} [opts]
 *   kind 不传按长文；"all" = 长文和图文合在一起（首页，UI-38）
 * @returns {{ refresh: () => Promise<void>, button: HTMLButtonElement }}
 */
export function mountTrashEntry(container, opts = {}) {
  if (!container) return { refresh: async () => {}, button: null };
  ensureDeleteCss();
  const kind = scopeOf(opts.kind);
  const scopeLabel = kind === "all" ? "长文和图文" : familyOf(kind).label;
  const btn = el("button", `trash-entry ${opts.className || ""}`.trim());
  btn.type = "button";
  btn.hidden = true;
  btn.title = `删除的${scopeLabel}在这里保留 ${TRASH_DAYS} 天，可以恢复`;
  const icon = el("span", "trash-entry-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = TRASH_ICON;
  const label = el("span", "trash-entry-label", "最近删除");
  const count = el("span", "trash-entry-count");
  btn.append(icon, label, count);
  btn.addEventListener("click", () => openTrashDialog({ kind, onRestored: opts.onRestored }));
  container.appendChild(btn);

  const entry = {
    kind,
    paint(n, byKind = {}) {
      btn.hidden = !n;
      count.textContent = n ? `（${n}）` : "";
      // 合并入口：数量按「长文 n 篇、图文 n 篇」读出来，悬停也看得到
      const parts = kindsOf(kind)
        .filter((k) => byKind[k])
        .map((k) => `${familyOf(k).label} ${byKind[k]} ${familyOf(k).unit}`);
      btn.setAttribute("aria-label", `最近删除，${kind === "all" && parts.length ? parts.join("、") : `${n} 篇`}`);
      if (kind === "all") {
        btn.title = `删除的长文和图文在这里保留 ${TRASH_DAYS} 天，可以恢复${parts.length ? `（${parts.join("、")}）` : ""}`;
      }
    }
  };
  entries.add(entry);
  listenSync();
  refreshTrashEntries().catch(() => {});
  return { refresh: refreshTrashEntries, button: btn };
}

let openDialog = null;

/**
 * 「最近删除」弹窗：列出删除的稿件，可以恢复、彻底删除、清空
 * @param {{ kind?: "article"|"photo"|"all", onRestored?: (entry, list, kind) => any }} [opts]
 */
export async function openTrashDialog(opts = {}) {
  if (openDialog) return;
  ensureDeleteCss();
  const scope = scopeOf(opts.kind);
  const mixed = scope === "all";
  await Promise.all(kindsOf(scope).map((k) => purgeExpiredTrash(k).catch(() => 0)));

  const lastFocus = document.activeElement;
  const mask = el("div", "modal-mask trash-mask");
  const box = el("div", "modal trash-modal");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", "trash-dialog-title");

  const head = el("div", "modal-head");
  const headText = el("div");
  const h2 = el("h2", "", "最近删除");
  h2.id = "trash-dialog-title";
  const p = el(
    "p",
    "",
    mixed
      ? `删除的长文和图文在这里保留 ${TRASH_DAYS} 天，连同图片、正文和历史版本，随时可以恢复；过期后自动彻底删除。只存在这台电脑上。`
      : scope === "photo"
        ? `删除的图文在这里保留 ${TRASH_DAYS} 天，连同正文和图片，随时可以恢复；过期后自动彻底删除。只存在这台电脑上。`
        : `删除的长文在这里保留 ${TRASH_DAYS} 天，连同图片和历史版本，随时可以恢复；过期后自动彻底删除。只存在这台电脑上。`
  );
  headText.append(h2, p);
  // UI-17：关闭键和 openModal 同一个 16px SVG ×
  const closeBtn = el("button", "icon-btn modal-close");
  closeBtn.innerHTML = CLOSE_ICON_SVG;
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "关闭");
  head.append(headText, closeBtn);

  const body = el("div", "modal-body trash-body");
  const list = el("ul", "trash-list");
  body.appendChild(list);

  const foot = el("div", "modal-foot");
  const emptyBtn = el("button", "btn danger trash-empty-btn", "清空最近删除");
  emptyBtn.type = "button";
  const actions = el("div", "modal-actions");
  const doneBtn = el("button", "btn", "关闭");
  doneBtn.type = "button";
  actions.appendChild(doneBtn);
  foot.append(emptyBtn, actions);

  box.append(head, body, foot);
  mask.appendChild(box);

  let items = [];

  async function reload() {
    items = await readTrashScope(scope).catch(() => []);
    paint();
    refreshTrashEntries().catch(() => {});
  }

  function paint() {
    list.innerHTML = "";
    emptyBtn.hidden = !items.length;
    if (!items.length) {
      const li = el("li", "trash-empty", "最近删除是空的。");
      list.appendChild(li);
      return;
    }
    items.forEach((item) => {
      const kind = item.kind === "photo" ? "photo" : "article";
      const fam = familyOf(kind);
      const isPhoto = kind === "photo";
      const li = el("li", "trash-item");
      const thumb = el("span", "trash-item-thumb");
      thumb.setAttribute("aria-hidden", "true");
      thumb.innerHTML = ENTRY_ICONS[fam.icon];
      const text = el("span", "trash-item-text");
      const t = el("span", "trash-item-title", titleOf(item, kind));
      const left = daysLeft(item);
      const m = el("span", "trash-item-meta");
      // 合并显示时每行带「长文 / 图文」小签（app.css 的 .tag），不靠图标猜
      if (mixed) {
        const tag = el("span", "tag trash-item-kind", fam.label);
        m.append(tag, " ");
      }
      m.append(`${whenText(Number(item.deletedAt))} 删除 · ${left > 0 ? `还剩 ${left} 天` : "即将彻底删除"}`);
      text.append(t, m);
      const restore = el("button", "btn tiny", "恢复");
      restore.type = "button";
      restore.addEventListener("click", async () => {
        restore.disabled = true;
        try {
          const res = await restoreFromTrash(kind, item.id, { place: "front" });
          if (res.entry) {
            pageToast(`已恢复《${titleOf(res.entry, kind)}》`, { tone: "success" });
            if (typeof opts.onRestored === "function") await opts.onRestored(res.entry, res.list, kind);
          }
        } catch (e) {
          pageToast("恢复失败：" + ((e && e.message) || e), { tone: "error" });
        }
        await reload();
      });
      const purge = el("button", "btn tiny trash-purge", "彻底删除");
      purge.type = "button";
      purge.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: "彻底删除这篇？",
          text: isPhoto
            ? `《${titleOf(item, kind)}》会连同正文和图片一起删掉，之后找不回来。`
            : `《${titleOf(item, kind)}》会连同图片和历史版本一起删掉，之后找不回来。`,
          confirmLabel: "彻底删除"
        });
        if (!ok) return;
        try {
          await purgeFamily(kind, [item.id]);
          pageToast("已彻底删除");
        } catch (e) {
          pageToast("删除失败：" + ((e && e.message) || e), { tone: "error" });
        }
        await reload();
      });
      li.append(thumb, text, restore, purge);
      list.appendChild(li);
    });
  }

  emptyBtn.addEventListener("click", async () => {
    if (!items.length) return;
    const kinds = new Set(items.map((e) => (e.kind === "photo" ? "photo" : "article")));
    const what =
      kinds.size > 1
        ? "这些长文和图文会连同图片、正文和历史版本一起彻底删掉，之后找不回来。"
        : kinds.has("photo")
          ? "这些图文会连同正文和图片一起彻底删掉，之后找不回来。"
          : "这些长文会连同图片和历史版本一起彻底删掉，之后找不回来。";
    const ok = await confirmDialog({
      title: `清空最近删除的 ${items.length} 篇？`,
      text: what,
      confirmLabel: "全部彻底删除"
    });
    if (!ok) return;
    try {
      let n = 0;
      for (const k of kinds) {
        n += await purgeFamily(
          k,
          items.filter((e) => (e.kind === "photo" ? "photo" : "article") === k).map((e) => e.id)
        );
      }
      pageToast(n ? `已彻底删除 ${n} 篇` : "已清空");
    } catch (e) {
      pageToast("清空失败：" + ((e && e.message) || e), { tone: "error" });
    }
    await reload();
  });

  function close() {
    if (!openDialog) return;
    openDialog = null;
    window.removeEventListener("keydown", onKey, true);
    mask.remove();
    if (lastFocus && lastFocus.isConnected && typeof lastFocus.focus === "function") {
      try {
        lastFocus.focus();
      } catch (e) {
        /* ignore */
      }
    }
  }
  function onKey(e) {
    // 上面还压着确认弹窗时让它先处理
    if (document.querySelector(".push-dialog-mask")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Tab" && trapTab(e, box)) e.stopPropagation();
  }
  closeBtn.addEventListener("click", close);
  doneBtn.addEventListener("click", close);
  mask.addEventListener("mousedown", (e) => {
    if (e.target === mask) close();
  });
  window.addEventListener("keydown", onKey, true);

  openDialog = { close };
  document.body.appendChild(mask);
  await reload();
  doneBtn.focus();
}
