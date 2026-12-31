/**
 * 墨川 — 素材库
 *
 * 采集本体在 background（shared/collect-entry.js）里跑，这个页面只负责：
 * 贴链接、看进度、翻素材、转成长文/图文、把图片和视频下载下来。
 * 弹窗里点「采集本页」和这里点「采集」走的是同一条链路（同一个后台任务，两边都能取消）。
 * 叫法（UI-47）：库叫「素材库」，单条叫「素材」（量词「条」），动作叫「采集」。
 */

import { mountCollectOption, requestCollect } from "./collect-request.js";
import { PLATFORM_LIST, PLATFORMS, extractUrl } from "../shared/platforms.js";
import { platformIcon } from "../shared/brand-icons.js";
import {
  getDoc,
  INDEX_KEY,
  loadCollection,
  reconcileCollectIndex,
  moveCollectionToTrash,
  moveCollectionsToTrash,
  restoreCollectionFromTrash,
  restoreCollectionsFromTrash,
  dropCollectTrashItem,
  purgeCollectTrash,
  readCollectTrash,
  COLLECT_TRASH_DAYS,
  updateDoc,
  recordKey
} from "../shared/collect-db.js";
import { useInkstreamSyntax } from "../shared/md-syntax.js";
import { PUSH_HISTORY_KEY, MAX_ENTRIES } from "../shared/push-history.js";
import { normalizeXhsTags, formatWhen, untitledLabel, titleOr, escapeHtml, escapeAttr } from "../shared/text.js";
/* @dev-only */ import { makeZip } from "../shared/zip.js"; /* @end-dev-only */
// 形态口径和首页「最近」共用一份，别在这里另写一套
import { collectionMeta, kindOf } from "../shared/kinds.js";
import { TRASH_ICON, ENTRY_ICONS } from "./entries.js";
// UI-19：提示统一走 delete-undo.js 的 toast（报错 tone:"error"）
import { showUndoToast, toast, confirmDialog } from "./delete-undo.js";
// UI-26：设置页、转好的文稿都走 nav.js；UI-18：大图遮罩用 bindBackdropClose；UI-39：筛选菜单键盘用 menu-keys.js
import { openAppPage } from "./nav.js";
import { registerQuickOpen } from "./quick-search.js";
import { bindViews } from "./task-views.js";
import { bindBackdropClose, modalOpen, openModal, trapTab } from "./push-dialog.js";
import { attachMenuKeys } from "./menu-keys.js";
import { isBusy } from "./busy.js";
import { loadVideoDraft, saveVideoDraftFile, videoMimeFor } from "../shared/video-draft.js";
// UI-36：粘贴校验和工具栏弹窗共用一份
import { pasteIssue, keepUrlOnPaste, setLiveNote, COLLECTING_LABEL, STOPPED_TEXT } from "./paste-check.js";
import { createArticleFromRecord, createPhotoFromRecord, createOutlineFromRecords, PHOTO_LIMIT } from "./collect-convert.js";
import { COLLECT_LIBRARY_KEY, CONVERTED_KEY, readLibrary, changeLibrary, replaceLibraryIds, readConverted } from "./collect-library.js";
import { USAGE_FILTERS, matchesLibrary, matchesUsage, loadUsageData, usageByRecord, paintUsage } from "./collect-usage.js";
import { STAR, manageGroups, nameGroup, organizeItems, composeDialog } from "./collect-organize.js";
// U12 进行中状态 / 已转过提示，R12 搜索与分批画，S12 链接只放行 http(s)
import {
  safeHttpUrl,
  runBusy,
  findConverted,
  rememberConverted,
  forgetConverted,
  askReuse,
  mountShelfSearch,
  clearShelfSearch,
  matchesShelfQuery,
  hasShelfQuery,
  shelfLimit,
  resetShelfPage,
  showMoreShelf,
  moreRowHtml
} from "./collect-plus.js";

const UNTITLED = untitledLabel("collect");

/** UI-95：「没登录，读到的是公开摘要」那条备注（新旧两种写法都认） */
const LOGGED_OUT_RE = /没有登录|没检测到.*登录|登录后重新采集/;

/** UI-95：「去登录」去哪：各平台读帖子时用的登录入口（不是推送用的创作者后台） */
const LOGIN_URL = {
  wechat: "https://mp.weixin.qq.com/",
  xhs: "https://www.xiaohongshu.com/explore",
  instagram: "https://www.instagram.com/accounts/login/",
  x: "https://x.com/login",
  facebook: "https://www.facebook.com/login/",
  reddit: "https://www.reddit.com/login/",
  douyin: "https://www.douyin.com/",
  tiktok: "https://www.tiktok.com/login",
  weibo: "https://weibo.com/",
  zhihu: "https://www.zhihu.com/signin",
  /* @dev-only */ feishu: "https://accounts.feishu.cn/accounts/page/login", /* @end-dev-only */
  kuaishou: "https://www.kuaishou.com/",
  bilibili: "https://passport.bilibili.com/login",
  toutiao: "https://www.toutiao.com/",
  douban: "https://accounts.douban.com/passport/login",
  threads: "https://www.threads.com/login",
  pinterest: "https://www.pinterest.com/login/",
  /* @dev-only */ youtube: "https://accounts.google.com/ServiceLogin?service=youtube", /* @end-dev-only */
  bluesky: "https://bsky.app/"
};

/** 沿用原有窄屏偏好，收起列表对应详情视图。 */
const LIST_COLLAPSED_KEY = "inkstream:collect-list-collapsed";
const SHELF_FORMAT_KEY = "inkstream:collect-format";
let showView;
let closeGrab;

/**
 * 详情用的小图标：24 网格、stroke 1.7，和页面其它图标同一套。
 * 原文地址挪到标题行右侧后，复制 / 打开原帖只剩图标，删除也收成垃圾桶。
 */
const ICON = {
  link: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1-1"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>`,
  open: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 16.5 16.5 7.5"/><path d="M9.5 7.5h7v7"/></svg>`,
  download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10"/><path d="m7.8 10.2 4.2 4.2 4.2-4.2"/><path d="M5 18.5h14"/></svg>`,
  play: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.6 5.9v12.2a1 1 0 0 0 1.53.85l9.5-6.1a1 1 0 0 0 0-1.7l-9.5-6.1a1 1 0 0 0-1.53.85Z"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M6.1 7l.6 11.6A2 2 0 0 0 8.7 20.5h6.6a2 2 0 0 0 2-1.9L17.9 7"/><path d="M9.6 7V5.4A1.2 1.2 0 0 1 10.8 4.2h2.4a1.2 1.2 0 0 1 1.2 1.2V7"/><path d="M10 10.9v6.1"/><path d="M14 10.9v6.1"/></svg>`
};

const els = {};
const EMPTY_FILTERS = { kind: "", usage: "", group: "", favorite: false };
const state = {
  items: [],
  filter: "all",
  filters: { ...EMPTY_FILTERS },
  library: readLibrary(),
  usage: new Map(),
  usageData: null,
  selecting: false,
  selected: new Set(),
  currentId: null,
  job: null,
  busy: false,
  requested: false,
  urls: []
};

const md = window.markdownit({ html: false, linkify: true, breaks: true });
useInkstreamSyntax(md);
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "noreferrer noopener");
  return self.renderToken(tokens, idx, options);
};

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

document.addEventListener("DOMContentLoaded", init);

async function init() {
  [
    "grab", "grab-open", "grab-import", "collect-media", "url-input", "btn-collect", "grab-note", "grab-status",
    "grab-bar", "grab-bar-fill", "grab-label", "grab-cancel", "grab-dismiss",
    "shelf", "shelf-layout", "shelf-intro", "shelf-format", "shelf-filter", "shelf-views", "detail", "toast", "btn-settings",
    "shelf-kind", "shelf-usage", "shelf-group", "shelf-favorite", "shelf-result", "shelf-manage", "shelf-select",
    "shelf-batch", "shelf-selected", "shelf-keep-visible", "shelf-check-all", "shelf-batch-scope",
    "batch-favorite", "batch-groups", "batch-compose", "batch-delete",
    "shelf-trash", "shelf-trash-count", "trash-modal", "trash-close", "trash-list", "trash-empty",
    "lightbox", "lb-img", "lb-count", "lb-prev", "lb-next", "lb-close", "lb-download"
  ].forEach((id) => {
    els[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  });

  mountCollectOption();
  bindLightbox();
  bindFilterMenu();
  bindShelfViews();
  els.shelf.addEventListener("click", onShelfClick);

  // UI-26 / C4：复用已开的设置页；从素材库进去多半是要看平台登录，直接落到「平台账号」
  els.btnSettings.addEventListener("click", () => {
    openAppPage("settings.html", { hash: "accounts" });
  });

  els.grabOpen.addEventListener("click", () => openGrab());
  els.grabImport.addEventListener("click", () => openAppPage("settings.html", { hash: "backup" }));
  els.btnCollect.addEventListener("click", () => start());
  els.urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      start();
    }
  });
  // UI-36：边输入边校验，采不了就置灰并说原因
  els.urlInput.addEventListener("input", renderGrab);
  // 分享文案里常常夹着一堆话，粘进来时只留链接
  keepUrlOnPaste(els.urlInput, renderGrab);
  document.addEventListener("paste", (e) => {
    if (e.defaultPrevented || state.busy || closeGrab || modalOpen() ||
        e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    const url = extractUrl(e.clipboardData?.getData("text") || "");
    if (!url) return;
    e.preventDefault();
    els.urlInput.value = url;
    renderGrab();
    openGrab();
  });
  els.grabCancel.addEventListener("click", cancelCollect);
  els.grabDismiss.addEventListener("click", () => {
    hideStatus();
    (els.grab.hidden ? els.grabOpen : els.urlInput).focus();
  });

  globalThis.chrome?.runtime?.onMessage?.addListener?.((msg) => {
    if (msg?.type === "inkstream:inline-saved") syncShelf();
    if (msg?.type === "inkstream:collect-job" && msg.job) onJob(msg.job);
  });

  mountShelfSearch(els.shelf, filtersChanged);
  bindLibrary();
  bindTrash();

  const params = new URLSearchParams(location.search);
  const preset = params.get("url");
  const wanted = params.get("id");
  // 预填参数只使用一次，之后从其他页面复用本标签时不要把旧链接带回来。
  if (preset) {
    const current = new URL(location.href);
    current.searchParams.delete("url");
    window.history.replaceState(window.history.state, "", current);
  }

  // 先把「该打开哪条」定下来再渲染：以前是先开第一条、再跳 ?id，不但闪一下，
  // 还会被后面的任务状态覆盖掉
  await loadList(wanted);
  registerQuickOpen(async ({ file, id }) => {
    if (file !== "collect.html" || !id) return false;
    if (id === state.currentId) return true;
    if (!state.items.some((row) => row.id === id)) await loadList();
    if (!state.items.some((row) => row.id === id)) return false;
    await openDetail(id, { scroll: true, reveal: true });
    const url = new URL(location.href);
    url.searchParams.set("id", id);
    window.history.replaceState(window.history.state, "", url);
    return state.currentId === id;
  });
  shelfReady = true;
  refreshUsage();
  if (syncPending) syncShelf();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncLibrary();
  });
  if (!syncChannel) window.addEventListener("focus", () => syncLibrary());

  if (preset && !wanted) {
    // S12：?url= 只预填，由用户点「采集」再开始，别的页面不能借这个地址让后台直接去拉
    els.urlInput.value = preset;
    renderGrab();
    openGrab(els.btnCollect.disabled ? els.urlInput : els.btnCollect);
  } else renderGrab();

  // 只恢复进度条/按钮，不动当前选中的记录——上次采集多半早就结束了，
  // 拿它跳一次等于把 ?id 指的这条顶掉（就是「点谁都是第一条」的来由）
  prepareTrash();

  const st = await Promise.resolve(globalThis.chrome?.runtime?.sendMessage?.({ type: "inkstream:collect-status" })).catch(() => null);
  if (st && st.ok && st.job) onJob(st.job, { restore: true });
}

/* ------------------------------------------------------------------ */
/* 列表                                                                */
/* ------------------------------------------------------------------ */

let reconciled = false;

async function loadList(wanted) {
  // B：第一次进素材库先对一次账。孤儿记录有两种：同链接已有新记录的是残留（删掉），
  // 链接不在索引里的是索引丢了（补回来），否则它永远看不见，还会被清理页多算一条。
  if (!reconciled) {
    reconciled = true;
    await reconcileCollectIndex({ onReplace(replacements) {
      wanted = replacements.get(wanted) || wanted;
      migrateLibrary(replacements);
    } }).catch(() => {});
  }
  await reloadShelf();
  // 地址里带了 id 就开那一条，没带才退回第一条
  if (wanted) {
    if (state.items.some((it) => it.id === wanted)) {
      revealRow(wanted);
      await openDetail(wanted);
    }
    if (state.currentId !== wanted) {
      showDetailEmpty("未找到这条素材", "请检查最近删除，或从列表选择其他素材。");
      if (!state.items.length) toast("未找到这条素材，请检查最近删除");
    }
    showView("detail");
  } else if (!state.items.length) return;
  else if (!state.currentId) await openDetail(state.items[0].id);
  else await openDetail(state.currentId, { scroll: false });
}

/* ------------------------------------------------------------------ */
/* 采集（交给后台）                                                    */
/* ------------------------------------------------------------------ */

// 复用同一套输入、授权与进度控件。关掉弹窗仍能在素材库查看进度、取消后台任务。
function openGrab(focus = els.urlInput) {
  if (closeGrab) return;
  if (!state.items.length) {
    (state.busy ? els.grabCancel : focus).focus();
    return;
  }
  els.grab.hidden = false;
  els.grab.append(els.grabStatus);
  openModal({
    title: "采集链接", text: "粘贴帖子地址或整段分享文案，确认后采集到素材库。",
    size: "m", className: "grab-dialog", body: els.grab, initialFocus: state.busy ? els.grabCancel : focus,
    onOpen: ({ close }) => { closeGrab = close; },
    onClose: () => {
      closeGrab = null;
      els.grab.hidden = !!state.items.length;
      els.collectMedia.checked = false;
      els.shelfIntro.after(els.grab, els.grabStatus);
    }
  });
}

/** UI-36：输入框的状态——没在采的时候，按输入内容决定「采集」能不能点，采不了就说原因 */
function renderGrab() {
  if (state.busy) return; // 采集中：按钮由 paintBusy 管
  const raw = els.urlInput.value.trim();
  const issue = raw ? pasteIssue(raw) : "";
  els.urlInput.setAttribute("aria-invalid", String(!!issue));
  els.btnCollect.disabled = !raw || !!issue;
  els.btnCollect.title = raw ? issue : "先把帖子的链接粘进来";
  setGrabNote(issue);
}

function setGrabNote(text, kind = "") {
  setLiveNote(els.grabNote, text, kind, "grab-note");
}

/** 采集中：按钮写「采集中…」并锁住，进度条旁露出「取消」 */
function paintBusy(on) {
  els.btnCollect.disabled = !!on;
  els.btnCollect.textContent = on ? COLLECTING_LABEL : "采集";
  els.grabCancel.hidden = !on;
  if (on) {
    els.btnCollect.title = "";
    setGrabNote("");
  } else {
    renderGrab();
  }
}

async function start(urlOverride) {
  if (state.busy) return;
  const raw = String(urlOverride || els.urlInput.value || "").trim();
  const issue = pasteIssue(raw);
  if (issue) {
    openGrab();
    setGrabNote(issue, "error");
    els.urlInput.focus();
    return;
  }
  const url = extractUrl(raw);

  if (!globalThis.chrome?.runtime?.sendMessage) {
    openGrab();
    setGrabNote("请在墨川扩展中采集新素材", "error");
    return;
  }

  state.busy = true;
  state.requested = true;
  paintBusy(true);
  setStatus("打开页面…", 0.03);

  const res = await requestCollect(url).catch((e) => ({
    ok: false,
    error: String(e)
  }));

  if (!res || !res.ok) {
    state.requested = false;
    state.busy = false;
    paintBusy(false);
    setStatus((res && res.error) || "没启动起来", 1, "error");
    return;
  }
  onJob(res.job);
}

/** UI-36：取消正在跑的采集（和工具栏弹窗发同一条消息；在别处起的采集也能在这里停） */
async function cancelCollect() {
  if (!state.busy) return;
  await chrome.runtime.sendMessage({ type: "inkstream:collect-cancel" }).catch(() => null);
  const ratio = state.job && state.job.ratio;
  state.busy = false;
  state.requested = false;
  paintBusy(false);
  setStatus(STOPPED_TEXT, ratio || 0, "stopped");
  (els.grab.hidden ? els.grabOpen : els.urlInput).focus();
}

function onJob(job, { silent = false, restore = false } = {}) {
  state.job = job;
  if (!job) return;

  if (job.status === "running") {
    state.busy = true;
    paintBusy(true);
    setStatus(job.label || "处理中", job.ratio || 0.05);
    return;
  }

  // 恢复旧状态：已经跑完/失败的任务跟这次打开无关，别改选中的素材
  if (restore) return;

  const requested = state.requested;
  state.requested = false;
  state.busy = false;
  paintBusy(false);

  if (job.status === "done") {
    setStatus(job.updated ? "已更新这条素材" : `已采集：${job.title || "完成"}`, 1, "ok");
    setTimeout(() => {
      if (state.job === job && !state.busy) hideStatus();
    }, 1800);
    if (requested) {
      els.urlInput.value = "";
      renderGrab();
      closeGrab?.();
    }
    if (requested && !state.selecting) refresh(job.recordId);
    else syncShelf();
    if (!silent) toast(job.updated ? "已更新这条素材" : "已存到素材库", { tone: "success" });
    return;
  }

  if (job.status === "stopped") {
    setStatus(STOPPED_TEXT, job.ratio || 0, "stopped");
    return;
  }

  if (job.status === "error") {
    setStatus(job.error || job.label || "没读到内容", 1, "error");
  }
}

async function refresh(selectId) {
  await reloadShelf();
  // 用户主动采集后即使新素材不符合列表筛选，也在详情里打开它，保留原筛选。
  if (selectId && state.items.some((it) => it.id === selectId)) {
    revealRow(selectId);
    await openDetail(selectId, { scroll: state.currentId !== selectId, reveal: true });
  } else if (!state.currentId && visibleRows().length) await openDetail(visibleRows()[0].id);
}

/* ------------------------------------------------------------------ */
/* 详情                                                                */
/* ------------------------------------------------------------------ */

let detailRequest = 0;

async function openDetail(id, { scroll = true, reveal = false } = {}) {
  const request = ++detailRequest;
  const bundle = await loadCollection(id).catch(() => null);
  if (!bundle?.record || request !== detailRequest || !state.items.some((row) => row.id === id)) return;
  const { record, images, videos } = bundle;
  const oldTop = !scroll && els.detail.querySelector(".detail-scroll")?.scrollTop;
  const paneTop = !scroll && els.detail.scrollTop;
  const wasOpen = !scroll && els.detail.querySelector(".detail-converted")?.open;

  // 老记录里的小红书话题还带着 [话题]#，打开时顺手修正
  if (record.platform === "xhs") {
    const text = normalizeXhsTags(record.text);
    const markdown = normalizeXhsTags(record.markdown);
    if (text !== record.text || markdown !== record.markdown) {
      record.text = text;
      record.markdown = markdown;
      // 同编号可能已被重采更新。只修正刚读到的版本，不覆盖新版或复活已删记录。
      updateDoc(recordKey(record.id), (latest) => latest && latest.collectedAt === record.collectedAt
        ? { ...latest, text, markdown } : undefined).catch(() => {});
    }
  }

  state.currentId = id;
  clearStaleTarget(id);
  closeLightbox();
  state.urls.forEach((u) => URL.revokeObjectURL(u));
  state.urls = [];

  // R12：只切换选中态，不再整表重建、重新解码所有封面
  markShelfActive(id);

  const imgMap = new Map(images.map((img) => [img.id, img]));
  // 视频帖单独排版：播放器当主角，封面画在播放器上，不再当正文大图铺一遍
  const isVideoPost = record.kind === "video" && videos.length > 0;
  // 图片帖子（图文 / 单图帖）一律照片在上、说明在下；长文仍按文章流排
  // 单图和多图走同一套图块：大小、高度完全一致，单图不再铺成大图占掉半屏
  const imageFirst = !isVideoPost && record.kind !== "article" && images.length > 0;
  let body = "";
  if (isVideoPost) {
    body = videoBody(record, images, videos);
  } else if (imageFirst) {
    body = galleryBody(record, images);
  } else if (record.markdown) {
    body = md.render(record.markdown);
    body = body.replace(/<img([^>]*?)src="inkstream-img:([A-Za-z0-9_-]+)"/g, (m, pre, id) => {
      const hit = imgMap.get(id);
      if (!hit) return m;
      return `<img${pre}data-img="${id}" title="点击放大" src="${escapeAttr(assetUrl(hit))}"`;
    });
  } else if (images.length) {
    body = images
      .map((img) => `<p><img data-img="${escapeAttr(img.id)}" title="点击放大" src="${escapeAttr(assetUrl(img))}" alt=""></p>`)
      .join("\n");
  }

  const tone = PLATFORMS[record.platform] ? PLATFORMS[record.platform].tone : { bg: "rgba(55,53,47,.06)", ink: "#787774", text: "网" };
  const mark = platformIcon(record.platform, 13);
  const platMark = mark || `<i>${escapeHtml(tone.text)}</i>`;
  // 官方图标自己带品牌色，外面再套一层色块只会糊成一团：有色块时是首字，有图标时用中性底
  const badgeStyle = mark ? "" : ` style="background:${tone.bg};color:${tone.ink}"`;
  // 头部的信息全压到一行：平台 · 类型 · 作者 · 时间 · 张数 · 数据 · 原站
  const metaBits = [];
  if (record.author) metaBits.push(`<b>${escapeHtml(record.author)}</b>`);
  const published = formatPublished(record.publishedAt);
  if (published) metaBits.push(`发布于 ${escapeHtml(published)}`);
  metaBits.push(`采集于 ${escapeHtml(formatWhen(record.collectedAt))}`);
  // 视频帖里那张图就是播放器上的封面，不单独展示，别报成「1 张图」让人去找
  if (record.imageCount) metaBits.push(isVideoPost && record.imageCount === 1 ? "封面" : `${record.imageCount} 张图`);
  if (record.videoCount) metaBits.push(`${record.videoCount} 个视频`);

  const hasVideos = videos.some((v) => v.blob);
  // 「下载图片和视频」只在开发者版里有，商店版打包时整段删掉（docs/打包规范.md）
  let downloadBtn = "";
  /* @dev-only */
  const hasImages = images.length > 0;
  const hasMedia = hasImages || hasVideos;
  const downloadLabel = hasImages && hasVideos ? "下载图片和视频" : hasVideos ? "下载视频" : "下载图片";
  if (hasMedia) downloadBtn = `<button class="btn" data-act="download" title="原图、原视频和正文打包成一个 zip">${ICON.download}${downloadLabel}</button>`;
  /* @end-dev-only */
  // 视频帖的视频已经在正文最上面了，只有长文/图文里额外嵌的视频才单列一块
  const sideVideos = isVideoPost ? [] : videos;

  // 原文地址放标题行右上角：链接图标 + 地址，后面跟复制 / 打开原帖两个图标按钮。
  // 地址只做展示（复制、打开各有按钮），太长的地址在 .src-url 上省略。
  // S12：只认 http(s)，伪造的备份 / 采集回包写进来的其它协议一律不渲染链接
  const srcUrl = safeHttpUrl(record.url);
  const srcBar = srcUrl
    ? `<div class="src-bar">
        <span class="src-link" title="${escapeAttr(srcUrl)}">${ICON.link}<span class="src-url">${escapeHtml(hostLabel(srcUrl))}</span></span>
        <button class="src-act" type="button" data-act="copy" title="复制原文链接" aria-label="复制原文链接">${ICON.copy}</button>
        <a class="src-act" href="${escapeAttr(srcUrl)}" target="_blank" rel="noreferrer noopener" title="打开原帖" aria-label="打开原帖">${ICON.open}</a>
      </div>`
    : "";

  els.detail.innerHTML = `
    <div class="detail-head">
      <p class="detail-last-viewed" role="status" hidden>上次查看 · 当前筛选没有匹配的素材</p>
      <div class="detail-top">
        <h2 class="detail-title" title="${escapeAttr(record.title || "")}">${escapeHtml(record.title || UNTITLED)}</h2>
        ${srcBar}
      </div>
      <p class="detail-meta">
        <span class="badge${mark ? " has-ico" : ""}"${badgeStyle}>${platMark}${escapeHtml(record.platformLabel || "")}</span>
        <span class="kind-badge">${escapeHtml(kindOf(record).label)}</span>
        ${metaBits.join(`<span class="meta-dot">·</span>`)}
      </p>
      <div class="detail-actions">
        <div class="detail-editor-group" role="group" aria-label="转成文稿">
          <button class="btn" data-act="article" title="用这条素材新建一篇长文，在新标签页打开">${ENTRY_ICONS.long}转成长文</button>
          <button class="btn" data-act="photo" title="用这条素材新建一篇图文（最多 ${PHOTO_LIMIT} 张图），在新标签页打开">${ENTRY_ICONS.photo}转成图文</button>
          ${hasVideos ? `<button class="btn" data-act="video" title="把这条视频和文案带进视频页，推到小红书、抖音、B 站、YouTube 等平台">${ENTRY_ICONS.video}发视频</button>` : ""}
        </div>
        ${downloadBtn}
        <span class="spacer"></span>
        <button class="btn detail-groups" type="button" data-act="groups" aria-haspopup="dialog"></button>
        <button class="btn icon-only shelf-star" type="button" data-act="favorite">${STAR}</button>
        <button class="btn btn-danger icon-only" data-act="delete" title="删除这条素材（5 秒内可撤销）" aria-label="删除这条素材">${ICON.trash}</button>
      </div>
    </div>
    <div class="detail-scroll">
      <details class="detail-converted"${wasOpen ? " open" : ""}></details>
      ${notesHtml(record, srcUrl)}
      <div class="detail-body${imageFirst ? " is-gallery" : ""}">${body || `<p class="detail-body-empty">这条素材没有可见正文，可打开原帖查看。</p>`}</div>
      ${sideVideos.length ? `<div class="detail-videos"><p class="detail-section-title">视频</p>${sideVideos.map((v, i) => videoBlock(v, `视频 ${i + 1}`)).join("")}</div>` : ""}
    </div>
  `;

  els.detail.querySelectorAll("[data-act]").forEach((btn) => {
    btn.addEventListener("click", () => onAction(btn.dataset.act, record, images, videos));
  });
  els.detail.querySelector(".detail-converted").addEventListener("click", (e) => {
    const button = e.target.closest("[data-doc]");
    if (!button) return;
    if (button.dataset.kind === "video") openAppPage("video.html");
    else openConvertedDoc(button.dataset.kind, button.dataset.doc);
  });

  const viewables = [];
  const viewIndex = new Map();
  els.detail.querySelectorAll("[data-img]").forEach((el) => {
    const asset = imgMap.get(el.dataset.img);
    if (!asset) return;
    let index = viewIndex.get(asset.id);
    if (index == null) {
      index = viewables.length;
      const img = el.tagName === "IMG" ? el : el.querySelector("img");
      viewables.push({ asset, url: (img && img.src) || assetUrl(asset) });
      viewIndex.set(asset.id, index);
    }
    el.addEventListener("click", () => openLightbox(viewables, index, el));
  });

  els.detail.querySelectorAll("video[data-vid]").forEach((el) => {
    const asset = videos.find((v) => v.id === el.dataset.vid);
    if (!asset || !asset.blob) return;
    const url = URL.createObjectURL(asset.blob);
    state.urls.push(url);
    el.src = url;
  });

  /* @dev-only */
  els.detail.querySelectorAll("[data-vdown]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const asset = videos.find((v) => v.id === btn.dataset.vdown);
      if (asset) downloadBlob(asset.blob, videoFileName(asset, 1));
    });
  });
  /* @end-dev-only */

  paintLastViewed();
  paintDetailTools();
  els.detail.querySelector(".detail-scroll").scrollTop = oldTop || 0;
  els.detail.scrollTop = paneTop || 0;
  if (reveal) showView("detail");
}

/**
 * UI-95：备注条。「没登录」的给「去登录」，有备注的都给「重新采集」（同一个链接再采一次，走「已更新这条素材」）
 */
function notesHtml(record, srcUrl) {
  const notes = Array.isArray(record.notes) ? record.notes.filter(Boolean) : [];
  if (!notes.length) return "";
  const loggedOut = notes.some((n) => LOGGED_OUT_RE.test(String(n)));
  const loginUrl = loggedOut ? safeHttpUrl(LOGIN_URL[record.platform] || "") : "";
  const name = (PLATFORMS[record.platform] && PLATFORMS[record.platform].label) || "这个平台";
  const acts = [];
  if (loginUrl) {
    acts.push(
      `<a class="btn tiny" href="${escapeAttr(loginUrl)}" target="_blank" rel="noreferrer noopener" title="在新标签页打开${escapeAttr(name)}，登录后回来点「重新采集」">去登录</a>`
    );
  }
  if (srcUrl) acts.push(`<button class="btn tiny" type="button" data-act="recollect" title="用原文链接再采一次，更新这条素材">重新采集</button>`);
  return `<div class="detail-note">
      <p class="detail-note-text">${notes.map(escapeHtml).join("<br>")}</p>
      ${acts.length ? `<span class="detail-note-actions">${acts.join("")}</span>` : ""}
    </div>`;
}

function paintDetailTools() {
  const id = state.currentId;
  const button = els.detail.querySelector('[data-act="groups"]');
  if (!id || !button) return;
  const names = state.library.groups.filter((g) => g.ids.has(id)).map((g) => g.name);
  button.title = names.length ? `整理合集（${names.join("、")}）` : "加入合集";
  button.setAttribute("aria-label", button.title);
  button.textContent = names.length ? `合集 · ${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ""}` : "加入合集";
  const star = els.detail.querySelector('[data-act="favorite"]');
  const favorite = state.library.favorites.has(id);
  star.setAttribute("aria-pressed", String(favorite));
  star.title = favorite ? "取消收藏" : "收藏这条素材";
  star.setAttribute("aria-label", star.title);
  const box = els.detail.querySelector(".detail-converted");
  if (state.usageData) paintUsage(box, state.usage.get(id));
  else box.innerHTML = "<summary>正在读取使用记录…</summary>";
}

/**
 * UI-40：转好的文稿在新标签页打开，素材库留在原地（列表位置、筛选、搜索都不丢）
 * @param {"article"|"photo"} kind
 * @param {string} id
 * @param {Record<string, any>} [extra]  例如 { trimmed: 12 }（C3：图文页据此提示超限张数）
 */
function openConvertedDoc(kind, id, extra = {}) {
  return openAppPage(kind === "photo" ? "photo.html" : "editor.html", {
    query: { doc: id, ...extra },
    reuse: false
  }).catch(() => {
    toast("没能打开新标签页，到首页「最近」里找这篇", { tone: "error" });
  });
}

/* ------------------------------------------------------------------ */
/* 图文排版                                                            */
/* ------------------------------------------------------------------ */

/** 图文：照片在上、说明在下（跟平台里的看图习惯一致）；单图也是一张同尺寸的图块 */
function galleryBody(record, images) {
  const caption = galleryCaption(record);
  const tiles = images.map(galleryTile).join("");

  return `
    <div class="gallery-grid">${tiles}</div>
    ${caption ? `<div class="gallery-caption">${caption}</div>` : ""}
  `;
}

function galleryTile(img, i) {
  const url = assetUrl(img);
  if (!url) return "";
  return `<button class="gallery-tile" type="button" data-img="${escapeAttr(img.id)}" title="点击放大" aria-label="第 ${i + 1} 张">
    <img src="${escapeAttr(url)}" alt="${escapeAttr(img.alt || "")}">
    <span class="gallery-idx">${i + 1}</span>
  </button>`;
}

/* ------------------------------------------------------------------ */
/* 视频排版                                                            */
/* ------------------------------------------------------------------ */

/**
 * 视频帖：播放器放在最上面当主角。
 * 视频帖通常只有一张封面图，这张图已经画在播放器上了，别再当配图重复一遍；
 * 没下到 poster 时就借第一张图当封面（也不重复展示）。
 */
function videoBody(record, images, videos) {
  const main = videos[0];
  const coverUrl = main.poster || (images[0] ? assetUrl(images[0]) : "");
  const extras = videoExtras(images, main);
  const caption = galleryCaption(record);
  const rest = videos.slice(1);

  return `
    ${videoBlock(main, "视频 1", coverUrl)}
    ${extras.length ? `<p class="detail-section-title media-title">配图</p><div class="gallery-grid">${extras.map(galleryTile).join("")}</div>` : ""}
    ${rest.map((v, i) => videoBlock(v, `视频 ${i + 2}`, v.poster || "")).join("")}
    ${caption ? `<div class="gallery-caption">${caption}</div>` : ""}
  `;
}

function videoExtras(images, main) {
  if (!images.length) return [];
  // 只有一张图：它要么已经是 poster，要么刚被借去当封面了
  if (images.length === 1) return [];
  return main.poster ? images : images.slice(1);
}

function videoBlock(video, label, coverUrl) {
  return `<div class="video-block">${videoStage(video, coverUrl)}${videoBar(video, label)}</div>`;
}

/** 有本体就给原生播放器；只有地址就给封面 + 播放按钮，点了回原站看 */
function videoStage(video, coverUrl) {
  if (video.blob) {
    return `<figure class="video-stage">
      <video data-vid="${escapeAttr(video.id)}" controls preload="metadata" playsinline${coverUrl ? ` poster="${escapeAttr(coverUrl)}"` : ""}></video>
    </figure>`;
  }

  const poster = coverUrl
    ? `<img src="${escapeAttr(coverUrl)}" alt="视频封面">`
    : `<span class="video-blank">${ICON.play}</span>`;

  // S12：非 http(s) 的地址当作没有地址，只画封面
  const videoUrl = safeHttpUrl(video.url);
  if (!videoUrl) return `<figure class="video-stage is-blank">${poster}</figure>`;
  return `<figure class="video-stage">
    <a class="video-cover" href="${escapeAttr(videoUrl)}" target="_blank" rel="noreferrer noopener" title="打开原视频">
      ${poster}<span class="video-play">${ICON.play}</span>
    </a>
  </figure>`;
}

function videoBar(video, label) {
  const bits = [];
  if (video.size) bits.push(`${(video.size / 1048576).toFixed(1)} MB`);
  if (!video.blob) bits.push(video.url ? "只存了地址" : "未备份视频文件，请打开原帖查看");
  // 单个视频的「下载」只在开发者版里有
  let vdown = "";
  /* @dev-only */
  if (video.blob) vdown = `<button class="btn" type="button" data-vdown="${escapeAttr(video.id)}">${ICON.download}下载</button>`;
  /* @end-dev-only */
  return `<div class="video-bar">
    <span class="video-name">${escapeHtml(label)}</span>
    ${bits.length ? `<span class="video-meta">${escapeHtml(bits.join(" · "))}</span>` : ""}
    <span class="spacer"></span>
    ${vdown}
  </div>`;
}

function galleryCaption(record) {
  const stripped = stripImageMarkdown(record.markdown || "");
  if (stripped) return md.render(stripped);

  // 没有 markdown 时退到纯文本：按空行分段，`#话题` 别被当成标题
  const text = String(record.text || "").trim();
  if (!text) return "";
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function stripImageMarkdown(markdown) {
  return String(markdown || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------------------------------------------ */
/* 原图查看器                                                          */
/* ------------------------------------------------------------------ */

const lb = { items: [], index: 0, opener: null };

function bindLightbox() {
  if (!els.lightbox) return;
  els.lbClose.addEventListener("click", closeLightbox);
  els.lbImg.addEventListener("click", closeLightbox);
  els.lbPrev.addEventListener("click", () => stepLightbox(-1));
  els.lbNext.addEventListener("click", () => stepLightbox(1));
  /* @dev-only：大图里的「下载图片」，商店版没有 */
  els.lbDownload.addEventListener("click", async () => {
    const item = lb.items[lb.index];
    if (!item) return;
    const blob = await assetBlob(item.asset);
    if (!blob) {
      toast("这张取不到原图", { tone: "error" });
      return;
    }
    downloadBlob(blob, item.asset.filename || "image.jpg");
    toast("已保存原图", { tone: "success" });
  });
  /* @end-dev-only */
  // UI-18：mousedown 和 click 都落在遮罩上才关（拖选时拖出去不会误关），刚打开的 300ms 内不算
  bindBackdropClose(els.lightbox, closeLightbox);
  document.addEventListener("keydown", onLightboxKey);
}

function openLightbox(items, index = 0, opener = null) {
  if (!els.lightbox || !items.length) return;
  // UI-85：记下是谁打开的，关掉时把焦点还回去
  const active = document.activeElement;
  lb.opener = opener || (active && active !== document.body ? active : null);
  lb.items = items;
  lb.index = Math.max(0, Math.min(items.length - 1, index));
  els.lbImg.src = items[lb.index].url;
  els.lightbox.classList.remove("hidden");
  renderLightbox();
  els.lbClose.focus({ preventScroll: true });
}

function closeLightbox() {
  if (!els.lightbox || els.lightbox.classList.contains("hidden")) return;
  els.lightbox.classList.add("hidden");
  els.lbImg.removeAttribute("src");
  lb.items = [];
  lb.index = 0;
  // UI-85：焦点还给打开它的缩略图（正文里的 <img> 本身不能聚焦，临时给个 tabindex=-1）
  const back = lb.opener;
  lb.opener = null;
  if (back && back.isConnected) {
    if (back.tabIndex < 0 && !back.hasAttribute("tabindex")) back.setAttribute("tabindex", "-1");
    try {
      back.focus({ preventScroll: true });
    } catch (e) {
      /* ignore */
    }
  }
}

function stepLightbox(delta) {
  const next = lb.index + delta;
  if (next < 0 || next >= lb.items.length) return;
  lb.index = next;
  els.lbImg.src = lb.items[lb.index].url;
  renderLightbox();
}

function renderLightbox() {
  const total = lb.items.length;
  els.lbCount.textContent = total > 1 ? `${lb.index + 1} / ${total}` : "";
  const atStart = lb.index <= 0;
  const atEnd = lb.index >= total - 1;
  // 到头的那一侧按钮是透明的：同时禁用，Tab 不会落到看不见的按钮上（UI-85）
  const lost = (atStart && document.activeElement === els.lbPrev) || (atEnd && document.activeElement === els.lbNext);
  els.lbPrev.classList.toggle("is-off", atStart);
  els.lbNext.classList.toggle("is-off", atEnd);
  els.lbPrev.disabled = atStart;
  els.lbNext.disabled = atEnd;
  if (lost) els.lbClose.focus({ preventScroll: true });
  [-1, 1].forEach((d) => {
    const item = lb.items[lb.index + d];
    if (item) new Image().src = item.url;
  });
}

function onLightboxKey(e) {
  if (!els.lightbox || els.lightbox.classList.contains("hidden")) return;
  if (e.key === "Escape") {
    e.preventDefault();
    closeLightbox();
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    stepLightbox(-1);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    stepLightbox(1);
  }
}

function assetUrl(asset) {
  if (!asset) return "";
  if (asset.dataUrl) return asset.dataUrl;
  if (asset.blob) {
    const url = URL.createObjectURL(asset.blob);
    state.urls.push(url);
    return url;
  }
  return "";
}



/* ------------------------------------------------------------------ */
/* 详情动作                                                            */
/* ------------------------------------------------------------------ */

/** 正在问「已经转过」的那一下：别让第二次点击再弹一个 */
let askingReuse = false;

async function onAction(act, record, images, videos) {
  if (act === "favorite") return toggleFavorite([record.id]);
  if (act === "groups") return organizeItems(state, [record.id], commitLibrary);
  if (act === "copy") {
    try {
      await navigator.clipboard.writeText(safeHttpUrl(record.url));
      toast("原文链接已复制", { tone: "success" });
    } catch (e) {
      toast("复制失败，手动选一下地址吧", { tone: "error" });
    }
    return;
  }

  if (act === "delete") {
    // U16：不再弹原生 confirm，直接删 + 5 秒内可撤销
    await deleteCollectWithUndo(record.id, record.title);
    return;
  }

  if (act === "recollect") {
    // UI-95：同一个链接再采一次，后台会更新这条（「已更新这条素材」）
    const url = safeHttpUrl(record.url);
    if (!url) return;
    if (state.busy) {
      toast("正在采集别的链接，等它读完再重新采集这条");
      return;
    }
    els.urlInput.value = url;
    renderGrab();
    await start(url);
    return;
  }

  // U12：进行中按钮改成「正在…」并禁用，重复点直接忽略；失败 toast 说原因
  const btn = els.detail.querySelector(`.detail-actions [data-act="${act}"]`);

  if (act === "video") {
    if (isBusy("video")) return;
    await runBusy("video", btn, "正在准备…", () => toVideoDraft(record, videos), toast);
    return;
  }

  /* @dev-only */
  if (act === "download") {
    await runBusy("download", btn, "正在打包…", () => downloadZip(record, images, videos), toast);
    return;
  }
  /* @end-dev-only */

  if (act === "article" || act === "photo") {
    const isArticle = act === "article";
    const kindLabel = isArticle ? "长文" : "图文";
    if (isBusy(act) || askingReuse) return;
    // 转过就先问：打开已有的那份，还是再建一份（问的时候按钮不进「正在转…」，免得一个动作三种说法）
    askingReuse = true;
    let choice = "new";
    try {
      const prior = await findConverted(record.id, act, state.usage.get(record.id)?.docs);
      if (prior) {
        choice = await askReuse({ kindLabel, kind: act, title: prior.title });
        if (choice === "open") await openConvertedDoc(act, prior.id);
      }
    } finally {
      askingReuse = false;
    }
    if (choice !== "new") return;
    await runBusy(
      act,
      btn,
      isArticle ? "正在转成长文…" : "正在转成图文…",
      async () => {
        if (isArticle) await toArticle(record, images);
        else await toPhoto(record, images);
      },
      toast
    );
  }
}

/**
 * 发视频：把这条素材的第一个视频和文案写进视频页的草稿（只有一份），再打开视频页。
 * 视频页里已经有别的视频时先问一句，免得把正在准备的那条覆盖掉。
 */
async function toVideoDraft(record, videos) {
  const video = (videos || []).find((v) => v && v.blob && v.blob.size);
  if (!video) {
    toast("这条素材没有存下视频文件，发不了", { tone: "error" });
    return;
  }
  const current = await loadVideoDraft().catch(() => null);
  if (current && current.file && !(current.source && current.source.collectId === record.id)) {
    const ok = await confirmDialog({
      title: "替换视频页里的视频？",
      text: `视频页里现在是「${current.file.name}」${current.title ? `（${current.title}）` : ""}。换成这条素材的视频和文案后，原来那条不会保留。`,
      confirmLabel: "替换",
      danger: false
    });
    if (!ok) return;
  }
  const title = String(record.title || "").trim();
  const body = String(record.text || "").trim();
  const ext = (String(video.mime || video.blob.type || "").split("/")[1] || "mp4").replace("quicktime", "mov");
  const name = `${(title || "视频").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40)}.${ext}`;
  const blob = video.blob.type ? video.blob : new Blob([video.blob], { type: videoMimeFor(name) });
  const draft = await saveVideoDraftFile(blob, name, {
    title: title.slice(0, 100),
    body: body.slice(0, 5000),
    source: { collectId: record.id, url: safeHttpUrl(record.url), platform: record.platform || "", author: record.author || "" }
  });
  rememberConverted(record.id, "video", draft.file.editId);
  refreshUsage();
  await openAppPage("video.html", { reuse: true });
  toast(videos.filter((v) => v && v.blob).length > 1 ? "已带进视频页（这条有多个视频，用的是第一个）" : "已带进视频页", { tone: "success" });
}

async function toArticle(record, images) {
  const id = await createArticleFromRecord(record, images);
  // UI-40：新标签页打开，素材库留在原地
  await openConvertedDoc("article", id);
  toast(`已转成长文《${titleOr(record.title, "article")}》，在新标签页打开了`, { tone: "success" });
  refreshUsage();
}

async function toPhoto(record, images) {
  const { id, dropped } = await createPhotoFromRecord(record, images);
  // UI-96 / C3：超过上限时带上 trimmed=被截掉的张数，由图文页自己提示
  await openConvertedDoc("photo", id, dropped ? { trimmed: dropped } : {});
  toast(
    `已转成图文《${titleOr(record.title, "photo")}》，在新标签页打开了` +
      (dropped ? `（图文最多 ${PHOTO_LIMIT} 张，只放进了前 ${PHOTO_LIMIT} 张）` : ""),
    { tone: "success" }
  );
  refreshUsage();
}

/* ------------------------------------------------------------------ */
/* 下载                                                                */
/* ------------------------------------------------------------------ */

/* @dev-only：下载到本地用的小工具，商店版没有调用方 */
function safeFileName(text) {
  return (
    String(text || "墨川")
      .replace(/[\\/:*?"<>|\n\r\t]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60) || "墨川"
  );
}

function videoFileName(video, index = 1) {
  const ext = /webm/i.test(video.mime || "") ? ".webm" : /quicktime/i.test(video.mime || "") ? ".mov" : ".mp4";
  return `video-${String(index).padStart(2, "0")}${ext}`;
}

function downloadBlob(blob, filename) {
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}

async function assetBlob(asset) {
  if (!asset) return null;
  if (asset.blob) return asset.blob;
  if (asset.dataUrl) {
    try {
      return await (await fetch(asset.dataUrl)).blob();
    } catch (e) {
      return null;
    }
  }
  return null;
}
/* @end-dev-only */


/* @dev-only：素材库「下载图片和视频」，商店版没有 */
/** 打包：原图 + 原视频 + post.md + meta.json */
async function downloadZip(record, images, videos) {
  const entries = [];
  const imageFiles = [];
  let i = 0;
  for (const img of images) {
    i += 1;
    const blob = img.blob || (img.dataUrl ? await (await fetch(img.dataUrl)).blob() : null);
    if (!blob) continue;
    const name = `images/${String(i).padStart(2, "0")}_${img.filename || "image.jpg"}`;
    entries.push({ name, blob });
    imageFiles.push({ id: img.id, name, src: img.srcUrl, width: img.width, height: img.height });
  }

  const videoFiles = [];
  let v = 0;
  for (const video of videos) {
    if (!video.blob) continue;
    v += 1;
    const name = `videos/${String(v).padStart(2, "0")}_${videoFileName(video, v)}`;
    entries.push({ name, blob: video.blob });
    videoFiles.push({ file: name, src: video.url, size: video.size, note: video.note });
  }

  const mdBody = buildArchiveMarkdown(record, images);
  entries.push({ name: "post.md", data: mdBody });
  entries.push({
    name: "meta.json",
    data: JSON.stringify(
      {
        title: record.title,
        platform: record.platform,
        platformLabel: record.platformLabel,
        url: record.url,
        author: record.author,
        authorUrl: record.authorUrl,
        publishedAt: record.publishedAt,
        collectedAt: new Date(record.collectedAt).toISOString(),
        images: imageFiles,
        videos: videoFiles,
        notes: record.notes
      },
      null,
      2
    )
  });

  if (!imageFiles.length && !videoFiles.length) {
    toast("这条还没有可下载的图片或视频");
    return;
  }

  // UI-41：「正在打包…」已经写在按钮上（runBusy），toast 只报结果
  const zip = await makeZip(entries);
  downloadBlob(zip, `${safeFileName(record.title)}.zip`);
  toast(`已导出 ${entries.length} 个文件`, { tone: "success" });
}

function buildArchiveMarkdown(record, images) {
  const byId = new Map(images.map((img, idx) => [img.id, `images/${String(idx + 1).padStart(2, "0")}_${img.filename || "image.jpg"}`]));
  const body = String(record.markdown || "").replace(/inkstream-img:([A-Za-z0-9_-]+)/g, (m, id) => byId.get(id) || "");
  // UI-60 / UI-51：写进用户文件的字也按术语和时间格式来（原帖；2026 年 11 月 28 日 13:35 这种写法）
  const published = formatPublished(record.publishedAt);
  const head = [
    `# ${record.title || UNTITLED}`,
    "",
    `> 来源：${record.platformLabel || ""}${record.author ? ` · ${record.author}` : ""}`,
    `> 原帖：${record.url}`,
    published ? `> 发布：${published}` : "",
    `> 采集：${formatWhen(record.collectedAt, { time: "always" })}`,
    ""
  ]
    .filter((line) => line !== "")
    .join("\n");
  return `${head}\n\n${body}\n`;
}

/* @end-dev-only */

/* ------------------------------------------------------------------ */
/* 素材整理和使用记录                                                   */
/* ------------------------------------------------------------------ */

function revealRow(id) {
  const index = visibleRows().findIndex((row) => row.id === id);
  if (index < 0) return;
  if (index >= shelfLimit()) {
    while (index >= shelfLimit()) showMoreShelf();
    renderShelf();
  }
  els.shelf.children[index]?.scrollIntoView?.({ block: "nearest" });
}

function filtersChanged() {
  // 筛选只改变左栏。右边阅读中的素材仍留在原位，不会被空结果或新入库的素材挤掉。
  resetShelfPage();
  els.shelf.scrollTop = 0;
  renderShelf();
}

function resetShelfFilters() {
  clearShelfSearch();
  state.filter = "all";
  state.filters = { ...EMPTY_FILTERS };
}

function setSelecting(enabled) {
  state.selecting = enabled;
  if (!enabled) {
    state.selected.clear();
    updateSelection([]);
  }
  els.shelfSelect.setAttribute("aria-pressed", String(enabled));
  els.shelfSelect.textContent = enabled ? "取消" : "多选";
  els.shelfSelect.title = enabled ? "退出多选（Esc）" : "多选素材";
  els.shelfBatch.hidden = !enabled;
  els.shelf.classList.toggle("is-selecting", enabled);
  if (state.items.length) renderShelf();
}

// 全选只影响已展开的行。批量操作从完整索引取已选素材，顺序与列表一致。
function shelfPage(rows = visibleRows()) {
  return rows.slice(0, shelfLimit());
}

function selectedRows(rows = state.items) {
  return rows.filter((row) => state.selected.has(row.id));
}

function selectedIds(rows) {
  return selectedRows(rows).map((row) => row.id);
}

function updateSelection(rows = visibleRows()) {
  const page = shelfPage(rows);
  const n = state.selected.size;
  const all = els.shelfCheckAll;
  all.disabled = !page.length;
  const visibleSelected = selectedRows(page).length;
  const hidden = n - visibleSelected;
  all.checked = page.length > 0 && visibleSelected === page.length;
  all.indeterminate = visibleSelected > 0 && visibleSelected < page.length;
  all.title = `${all.checked ? "取消选择" : "全选"}当前可见的 ${page.length} 条素材`;
  all.setAttribute("aria-label", all.title);
  const count = `已选 ${n} 条` + (hidden ? ` · 隐藏 ${hidden} 条` : "");
  if (els.shelfSelected.textContent !== count) els.shelfSelected.textContent = count;
  els.shelfKeepVisible.hidden = !hidden;
  els.shelfKeepVisible.textContent = hidden && !visibleSelected ? "取消全部勾选" : "只保留当前可见";
  els.shelfKeepVisible.title = `保留当前可见的 ${visibleSelected} 条已选素材，取消隐藏的 ${hidden} 条勾选`;
  els.shelfBatchScope.textContent = hidden ? `操作全部 ${n} 条` : "";
  els.batchFavorite.disabled = els.batchGroups.disabled = els.batchDelete.disabled = n === 0;
  els.batchFavorite.textContent = n && [...state.selected].every((id) => state.library.favorites.has(id)) ? "取消收藏" : "加入收藏";
  els.batchCompose.disabled = n < 2;
  els.batchCompose.title = n < 2 ? "至少选 2 条素材" : "按列表顺序合成一篇可编辑的长文";
}

function paintShelfTools(rows) {
  const { filters, library } = state;
  const count = els.shelfFilter.hidden || hasShelfQuery() || Object.values(filters).some(Boolean) ? String(rows.length) : "";
  if (els.shelfResult.textContent !== count) els.shelfResult.textContent = count;
  els.shelfFavorite.setAttribute("aria-pressed", String(filters.favorite));
  const options = '<option value="">合集</option>' + library.groups.map((g) =>
    `<option value="${escapeAttr(g.id)}">${escapeHtml(g.name)}</option>`).join("") + '<option value="@create">新建合集…</option>';
  if (els.shelfGroup.innerHTML !== options) els.shelfGroup.innerHTML = options;
  const eligible = filters.usage ? visibleRows({ ...filters, usage: "" }) : rows;
  for (const option of els.shelfUsage.options) {
    const value = option.value;
    if (!value) continue;
    const n = eligible.reduce((sum, it) => sum + Number(matchesUsage(state.usage.get(it.id), value)), 0);
    const label = `${USAGE_FILTERS[value]} · ${n}`;
    if (option.textContent !== label) option.textContent = label;
  }
  els.shelfUsage.disabled = !state.usageData && !!state.items.length;
  for (const [select, value] of [[els.shelfGroup, filters.group], [els.shelfKind, filters.kind], [els.shelfUsage, filters.usage]]) {
    select.value = value;
    select.classList.toggle("is-filtered", !!value);
    select.title = select.disabled ? "正在读取使用记录" : value ? select.selectedOptions[0]?.textContent || "" : select.getAttribute("aria-label");
  }
  if (state.selecting) updateSelection(rows);
}

function libraryChanged(library) {
  state.library = library;
  if (!library.groups.some((g) => g.id === state.filters.group)) state.filters.group = "";
  renderShelf();
  paintDetailTools();
}

function commitLibrary(change, { batch = false } = {}) {
  const live = new Set(state.items.map((item) => item.id));
  if (change.ids?.some((id) => !live.has(id))) throw new Error("有素材已被删除，请重新选择");
  try {
    const next = changeLibrary(change);
    // 写入成功再取消已移走的勾选。跨合集选择中不属于来源合集的素材未参与移动。
    const from = change.action === "remove" ? change.groupId : change.from;
    if (batch && from) {
      const origin = state.library.groups.find((g) => g.id === from);
      for (const id of change.ids) if (origin?.ids.has(id)) state.selected.delete(id);
    }
    libraryChanged(next);
  } catch (e) {
    if (e.name === "QuotaExceededError") throw new Error("本地存储空间不足，未能保存这次整理");
    throw e;
  }
}

function toggleFavorite(ids) {
  if (!ids.length) return;
  const remove = ids.every((id) => state.library.favorites.has(id));
  try {
    commitLibrary({ action: remove ? "unfavorite" : "favorite", ids });
  } catch (e) { toast(e.message, { tone: "error" }); }
}

async function composeSelected() {
  const rows = selectedRows();
  if (rows.length < 2) return;
  const group = state.library.groups.find((g) => g.id === state.filters.group && rows.every((row) => g.ids.has(row.id)));
  let docId;
  const choice = await composeDialog(rows, group?.name, async (title) => {
    if (rows.some((row) => !state.selected.has(row.id))) throw new Error("选择已变化，请重新确认素材");
    docId = await createOutlineFromRecords(rows.map((row) => row.id), title);
  });
  if (choice !== "save") return;
  setSelecting(false);
  els.shelfSelect.focus({ preventScroll: true });
  refreshUsage();
  await openConvertedDoc("article", docId);
  toast(`已将 ${rows.length} 条素材合成长文`, { tone: "success" });
}

function bindLibrary() {
  els.shelfFavorite.insertAdjacentHTML("afterbegin", STAR);
  els.shelfFavorite.addEventListener("click", () => {
    state.filters.favorite = !state.filters.favorite;
    filtersChanged();
  });
  els.shelfManage.addEventListener("click", () => manageGroups(state, commitLibrary));
  const recent = document.createElement("optgroup");
  recent.label = `推送 · 本机最近 ${MAX_ENTRIES} 条记录`;
  for (const [value, label] of Object.entries(USAGE_FILTERS)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    if (["unused", "converted"].includes(value)) els.shelfUsage.append(option);
    else recent.append(option);
  }
  els.shelfUsage.append(recent);
  for (const key of ["group", "kind", "usage"]) {
    const select = document.getElementById(`shelf-${key}`);
    select.addEventListener("change", () => {
      if (select.value === "@create") {
        select.value = state.filters.group;
        nameGroup(null, commitLibrary);
        return;
      }
      state.filters[key] = select.value;
      filtersChanged();
    });
  }
  els.shelfSelect.addEventListener("click", () => setSelecting(!state.selecting));
  els.shelfKeepVisible.addEventListener("click", () => {
    const rows = visibleRows();
    state.selected = new Set(selectedIds(shelfPage(rows)));
    updateSelection(rows);
    (els.shelfCheckAll.disabled ? els.shelfSelect : els.shelfCheckAll).focus({ preventScroll: true });
  });
  els.shelfCheckAll.addEventListener("change", () => {
    for (const row of shelfPage()) {
      if (els.shelfCheckAll.checked) state.selected.add(row.id);
      else state.selected.delete(row.id);
    }
    renderShelf();
  });
  els.batchFavorite.addEventListener("click", () => toggleFavorite(selectedIds()));
  els.batchGroups.addEventListener("click", async () => {
    await organizeItems(state, selectedIds(), (change) => commitLibrary(change, { batch: true }));
    if (!state.selected.size) els.shelfSelect.focus({ preventScroll: true });
  });
  els.batchCompose.addEventListener("click", composeSelected);
  els.batchDelete.addEventListener("click", deleteSelectedWithUndo);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || !state.selecting || modalOpen() || isFilterMenuOpen()) return;
    if (e.target.closest?.("input:not([type=checkbox]),select")) return e.target.blur();
    e.preventDefault();
    setSelecting(false);
    els.shelfSelect.focus({ preventScroll: true });
  });
  window.addEventListener("storage", (e) => {
    if (!e.key || e.key === COLLECT_LIBRARY_KEY) libraryChanged(readLibrary());
    if (!e.key || e.key === CONVERTED_KEY) refreshUsage();
  });
  globalThis.chrome?.storage?.onChanged?.addListener?.((changes, area) => {
    if (area === "local" && changes[PUSH_HISTORY_KEY]) refreshUsage();
  });
}

let usageRequest = 0;
let sourcesChanged = false;
async function refreshUsage(reset = false) {
  const request = ++usageRequest;
  const data = await loadUsageData(state.items, { reset: reset || sourcesChanged });
  if (request !== usageRequest) return;
  sourcesChanged = false;
  state.usageData = data;
  state.usage = usageByRecord(state.items, data);
  if (state.filters.usage) renderShelf();
  else paintShelfTools(visibleRows());
  paintDetailTools();
}

async function syncLibrary(reset = false) {
  if (reset) sourcesChanged = true;
  await syncShelf();
  if (!shelfReady || document.hidden) return;
  refreshUsage();
  renderTrashEntry();
}

/* ------------------------------------------------------------------ */
/* 同步                                                                */
/* ------------------------------------------------------------------ */

let syncChannel = null;
let shelfReady = false;
let syncPending = false;
try {
  syncChannel = new BroadcastChannel("inkstream:sync");
} catch (e) {
  syncChannel = null;
}

function notifySync() {
  if (!syncChannel) return;
  try {
    syncChannel.postMessage({ type: "collect" });
  } catch (e) {
    /* ignore */
  }
}

// 读库期间如果收到新行或其他操作改过列表，重新取一次，避免旧快照覆盖已显示的新素材。
async function reloadShelf({ preserveView = false } = {}) {
  const before = state.items;
  const rows = await getDoc(INDEX_KEY).catch(() => before);
  if (state.items !== before) return reloadShelf({ preserveView });
  const items = Array.isArray(rows) ? rows : [];
  if (!preserveView) {
    state.items = items;
    if (state.selected.size) state.selected = new Set(selectedIds());
    renderShelf();
    return;
  }
  const unchanged = items.length === before.length &&
    items.every((it, i) => it.id === before[i].id && it.collectedAt === before[i].collectedAt);
  if (!unchanged) await applyShelfUpdate(items);
}

// 可见窗口直接插入新行。首屏尚未读完或标签页在后台时，等页面就绪再补读一次索引。
function syncShelf(entry) {
  if (!shelfReady || document.hidden) {
    syncPending = true;
    return;
  }
  if (!entry || syncPending) {
    syncPending = false;
    return reloadShelf({ preserveView: true });
  }
  if (state.items.some((it) => it.id === entry.id && it.collectedAt === entry.collectedAt)) return;
  const kept = state.items.filter((it) => it.id !== entry.id && (!entry.url || it.url !== entry.url));
  const added = kept.length === state.items.length ? entry : null;
  return applyShelfUpdate([entry, ...kept], added);
}

function migrateLibrary(replacements) {
  try {
    state.library = replaceLibraryIds(replacements);
    if (state.usageData) state.usageData.converted = readConverted();
  } catch { toast("同链接素材已更新，未能迁移收藏和合集", { tone: "error" }); }
}

async function applyShelfUpdate(items, added = null) {
  if (!added) {
    // 兼容旧后台换编号的重采通知。不能把留在最近删除里的旧版悄悄并给新版。
    const ids = new Set(items.map((it) => it.id));
    const byUrl = new Map(items.filter((it) => it.url).map((it) => [it.url, it.id]));
    const replacements = new Map();
    for (const row of state.items) {
      if (ids.has(row.id) || !byUrl.has(row.url)) continue;
      replacements.set(row.id, byUrl.get(row.url));
    }
    if (replacements.size) {
      const before = state.items;
      const trash = await readCollectTrash();
      if (state.items !== before) return reloadShelf({ preserveView: true });
      for (const row of trash) replacements.delete(row.id);
      for (const [from, to] of replacements) if (state.selected.delete(from)) state.selected.add(to);
      if (replacements.size) migrateLibrary(replacements);
    }
  }
  const current = state.items.find((it) => it.id === state.currentId);
  // 仅在同步入库时保住已经展开的勾选。切换筛选后仍从第一页开始。
  const shown = state.selected.size && items.length > shelfLimit() ? new Set(selectedIds(shelfPage())) : null;
  state.items = items;
  if (!added && state.selected.size) state.selected = new Set(selectedIds());
  if (!added && state.usageData) state.usage = usageByRecord(items, state.usageData);
  // 在顶部直接看到新素材。翻到中间时，把第一条可见记录固定在原位置。
  const shelf = els.shelf;
  let anchor;
  if (shelf.scrollTop > 0) {
    const top = shelf.getBoundingClientRect().top;
    anchor = [...shelf.children].find((el) => el.dataset.id && el.getBoundingClientRect().bottom > top);
  }
  const y = anchor?.getBoundingClientRect().top;
  renderShelf(added, shown);
  if (anchor) {
    const row = anchor.isConnected ? anchor : [...shelf.children].find((el) => el.dataset.id === anchor.dataset.id);
    if (row) shelf.scrollTop += row.getBoundingClientRect().top - y;
  }

  // 不重开正在看的详情，以免打断视频、关掉大图或重置阅读位置。同链接重采可能换了编号。
  const next = current && state.items.find((it) => it.id === current.id || (current.url && it.url === current.url));
  if (next && next.id === current.id && next.collectedAt === current.collectedAt) return;
  const target = next || visibleRows()[0];
  if (target) openDetail(target.id, { scroll: !next });
  else if (current) showDetailEmpty("请选择素材", "从列表中选择一条素材查看详情。");
}

if (syncChannel) {
  syncChannel.addEventListener("message", (e) => {
    const msg = e.data;
    if (msg?.type === "collect" && msg.entry?.id) {
      syncShelf(msg.entry);
      return;
    }
    if (!els.shelf) return;
    if (msg?.type === "collect" || msg?.type === "restored") {
      syncLibrary(msg.type === "restored");
      return;
    }
    if (["saved", "deleted", "created", "trash"].includes(msg?.type) ||
        (msg?.type === "wiped" && ["articles", "photos"].includes(msg.scope))) {
      if (!document.hidden) refreshUsage(msg.type === "wiped");
      return;
    }
    if (msg?.type !== "wiped" || !["collect", "all"].includes(msg.scope)) return;
    usageRequest++;
    state.usageData = null;
    state.usage.clear();
    state.library = readLibrary();
    state.items = [];
    resetShelfFilters();
    resetShelfPage();
    setSelecting(false);
    renderShelf();
    renderTrashEntry();
    showDetailEmpty("素材库已清空", "贴一个链接，或者从别的平台再采一条。");
    refreshUsage(true);
    toast("素材库已被清空");
  });
}

/* ------------------------------------------------------------------ */
/* 列表渲染                                                            */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 平台筛选：一个按钮 + 浮层                                           */
/* ------------------------------------------------------------------ */

const FILTER_ICONS = {
  caret: `<svg class="caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9.5 6 6 6-6"/></svg>`,
  check: `<svg class="filter-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`,
  all: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/></svg>`
};

function filterMenuEl() {
  return els.shelfFilter.querySelector(".filter-menu");
}

function filterTriggerEl() {
  return els.shelfFilter.querySelector(".filter-trigger");
}

function isFilterMenuOpen() {
  const menu = filterMenuEl();
  return !!menu && !menu.classList.contains("hidden");
}

function positionFilterMenu() {
  const menu = filterMenuEl();
  const trigger = filterTriggerEl();
  if (!menu || !trigger) return;
  const rect = trigger.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  // 按钮在面板右上角，浮层就贴它的右边缘往左展开，别伸到详情区去
  const left = Math.min(Math.max(10, rect.right - w), window.innerWidth - w - 10);
  // 下面放不下就翻到按钮上方，平台再多、窗口再矮也不会被切掉
  const below = window.innerHeight - rect.bottom - 12;
  const top = h + 6 <= below ? rect.bottom + 6 : Math.max(10, rect.top - 6 - h);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.maxHeight = `${Math.min(320, window.innerHeight - 24)}px`;
}

/** UI-39：键盘交给 menu-keys.js（↑↓ / Home / End / Enter / Esc / Tab / 首字母），和其它下拉同一套 */
let detachFilterKeys = null;

function keyFilterMenu(focus) {
  if (detachFilterKeys) detachFilterKeys();
  detachFilterKeys = attachMenuKeys(filterMenuEl(), {
    itemSelector: ".filter-option",
    onClose: closeFilterMenu,
    returnFocus: filterTriggerEl(),
    focusFirst: focus ? "current" : false
  });
}

function openFilterMenu() {
  const menu = filterMenuEl();
  const trigger = filterTriggerEl();
  if (!menu || !trigger) return;
  menu.classList.remove("hidden");
  trigger.classList.add("menu-open");
  trigger.setAttribute("aria-expanded", "true");
  positionFilterMenu();
  // 打开时焦点落在当前那一项（没有就第一项）
  keyFilterMenu(true);
}

function closeFilterMenu() {
  const menu = filterMenuEl();
  const trigger = filterTriggerEl();
  if (menu) menu.classList.add("hidden");
  if (trigger) {
    trigger.classList.remove("menu-open");
    trigger.setAttribute("aria-expanded", "false");
  }
  if (detachFilterKeys) {
    detachFilterKeys();
    detachFilterKeys = null;
  }
}

function onFilterClick(e) {
  const option = e.target.closest("[data-filter]");
  if (option) {
    state.filter = option.dataset.filter;
    closeFilterMenu();
    filtersChanged();
    const trigger = filterTriggerEl();
    if (trigger) trigger.focus({ preventScroll: true });
    return;
  }
  if (!e.target.closest(".filter-trigger")) return;
  if (isFilterMenuOpen()) closeFilterMenu();
  else openFilterMenu();
}

function bindFilterMenu() {
  els.shelfFilter.addEventListener("click", onFilterClick);

  // 点到别处 / 列表滚动 / 改窗口大小就收起：浮层是 fixed 定位，不跟着连动会飘
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!isFilterMenuOpen()) return;
      if (e.target.closest("#shelf-filter")) return;
      closeFilterMenu();
    },
    true
  );
  window.addEventListener(
    "scroll",
    (e) => {
      // 菜单自己滚（键盘 ↑↓ 把条目滚进视野）不算
      if (e.target instanceof Element && e.target.closest(".filter-menu")) return;
      if (isFilterMenuOpen()) closeFilterMenu();
    },
    true
  );
  window.addEventListener("resize", () => {
    if (isFilterMenuOpen()) closeFilterMenu();
  });
  // Esc / Tab 由 attachMenuKeys 处理（关菜单、焦点回到按钮）
}

/**
 * 只列出「确实有素材」的平台；平台多于一个时才给筛选入口，
 * 平铺成一排标签的写法一旦加到七八个平台就会占掉半屏。
 */
function renderFilters() {
  const counts = new Map();
  state.items.forEach((it) => counts.set(it.platform, (counts.get(it.platform) || 0) + 1));

  const options = [{ id: "all", label: "全部", count: state.items.length }].concat(
    PLATFORM_LIST.filter((p) => counts.get(p.id)).map((p) => ({ id: p.id, label: p.label, count: counts.get(p.id) }))
  );

  if (!options.some((o) => o.id === state.filter)) state.filter = "all";

  // 只有一个平台（或还没有素材）时没什么可筛的，整行收掉
  if (counts.size <= 1) {
    closeFilterMenu();
    els.shelfFilter.innerHTML = "";
    els.shelfFilter.hidden = true;
    return;
  }
  els.shelfFilter.hidden = false;

  const cur = options.find((o) => o.id === state.filter) || options[0];
  const filtered = state.filter !== "all";
  const opened = isFilterMenuOpen();
  const focused = els.shelfFilter.contains(document.activeElement) ? document.activeElement : null;

  const rows = options.map(
    (o) => `<button class="filter-option${o.id === state.filter ? " is-active" : ""}" type="button" role="option"
          aria-selected="${o.id === state.filter}" data-filter="${escapeAttr(o.id)}">
          <span class="filter-option-ico">${o.id === "all" ? FILTER_ICONS.all : platformIcon(o.id, 15)}</span>
          <span class="filter-option-name">${escapeHtml(o.label)}</span>
          <span class="filter-option-count">${o.count}</span>
          ${FILTER_ICONS.check}
        </button>`
  );
  // 「全部」和平台之间留一条分隔：上面是「不筛」，下面是具体平台
  rows.splice(1, 0, `<span class="filter-menu-sep" role="presentation"></span>`);

  els.shelfFilter.innerHTML = `
    <button class="filter-trigger${filtered ? " is-filtered" : ""}${opened ? " menu-open" : ""}" type="button"
      aria-haspopup="listbox" aria-expanded="${opened}" title="按平台筛选">
      <span class="filter-trigger-label">${escapeHtml(cur.label)}</span>
      <span class="filter-trigger-count">${cur.count}</span>
      ${FILTER_ICONS.caret}
    </button>
    <div class="filter-menu${opened ? "" : " hidden"}" role="listbox" aria-label="按平台筛选">${rows.join("")}</div>
  `;

  // 重排后按钮宽度会变（「全部」→「Instagram」），浮层跟着重新贴一次；
  // 菜单和按钮都是新节点，键盘控制重新挂一次（焦点留在原地，不抢）
  if (opened) {
    positionFilterMenu();
    keyFilterMenu(false);
  }
  // 新素材入库时可能正用键盘选平台，重建菜单后仍定位到原来的选项。
  if (focused) {
    const option = [...els.shelfFilter.querySelectorAll("[data-filter]")].find((el) => el.dataset.filter === focused.dataset.filter);
    (option || filterTriggerEl()).focus({ preventScroll: true });
  }
}

/** 列表里此刻看得见的素材（筛选 + 搜索之后），删除后选相邻那条也按它算 */
function visibleRows(filters = state.filters) {
  return state.items.filter(
    (it) => (state.filter === "all" || it.platform === state.filter) && matchesShelfQuery(it) &&
      matchesLibrary(it, filters, state.library, state.usage)
  );
}

// 详情可能在筛选之后才异步打开。两边都只切换提示，保留正文、播放和阅读位置。
function paintLastViewed() {
  const detail = els.detail.querySelector(".detail-last-viewed");
  const empty = els.shelf.querySelector(".shelf-empty-last");
  if (detail) detail.hidden = !empty;
  if (empty) empty.hidden = !detail;
}

function renderShelf(added = null, shown = null) {
  const empty = !state.items.length;
  if (els.shelfLayout.hidden !== empty || els.shelfIntro.hidden === empty) {
    const editing = els.grab.contains(document.activeElement);
    els.shelfLayout.hidden = els.grabOpen.hidden = empty;
    els.shelfIntro.hidden = !empty;
    if (!closeGrab) els.grab.hidden = !empty;
    if (empty) {
      closeFilterMenu();
      els.shelfLayout.before(els.shelfTrash);
      resetShelfFilters();
      resetShelfPage();
      els.shelf.replaceChildren();
      if (state.selecting) setSelecting(false);
    } else {
      els.shelf.after(els.shelfTrash);
      if (!closeGrab) {
        els.collectMedia.checked = false;
        if (editing) els.grabOpen.focus();
      }
    }
  }
  if (empty) return;
  renderFilters();
  const rows = visibleRows();
  if (shown?.size && rows.length > shelfLimit()) {
    const last = rows.findLastIndex((it) => shown.has(it.id));
    while (last >= shelfLimit()) showMoreShelf();
  }
  paintShelfTools(rows);
  // 未命中的新增条目只影响数量。首次入库仍需更新「还没有素材」的提示。
  if (added && rows[0] !== added && state.items.length > 1) return;

  if (!rows.length) {
    const emptyText = hasShelfQuery() ? "没有匹配的素材" : "没有符合筛选条件的素材";
    const filtered = state.filter !== "all" || Object.values(state.filters).some(Boolean);
    const label = filtered ? "清除筛选" : "清除搜索";
    els.shelf.innerHTML = `<li class="shelf-empty"><span>${emptyText}</span>
      <span class="shelf-empty-last" hidden>详情中保留了上次查看的素材</span>
      <button type="button" class="btn tiny" data-empty-action="clear">${label}</button></li>`;
    paintLastViewed();
    return;
  }

  // R12：一次只画前一批，其余点「再显示」，上千条时不再一口气解码所有封面
  const limit = shelfLimit();
  const rest = rows.length - limit;
  const focused = els.shelf.contains(document.activeElement) ? document.activeElement : null;
  const focusId = focused?.closest("[data-id]")?.dataset.id;
  const top = els.shelf.scrollTop;
  if (added && els.shelf.querySelectorAll(".shelf-item").length + 1 >= Math.min(rows.length, limit)) {
    // 增量插入，保留旧行、封面和键盘焦点。超出当前页的末行收回「再显示」。
    els.shelf.querySelector(".shelf-empty, .shelf-more")?.remove();
    els.shelf.insertAdjacentHTML("afterbegin", shelfItemHtml(added));
    if (els.shelf.childElementCount > limit) els.shelf.lastElementChild.remove();
  } else {
    els.shelf.innerHTML = shelfPage(rows).map(shelfItemHtml).join("");
  }
  paintLastViewed();
  if (rest > 0) els.shelf.insertAdjacentHTML("beforeend", moreRowHtml(rest));
  if (focused && !focused.isConnected) {
    const row = [...els.shelf.children].find((el) => el.dataset.id === focusId);
    const control = focused.matches("button, input") ? row?.querySelector(`.${focused.classList[0]}`) : row;
    (control || row || els.shelf.querySelector(".shelf-item") || els.shelfSelect).focus({ preventScroll: true });
  }
  if (!added) els.shelf.scrollTop = top;
}

function shelfItemHtml(it) {
  const tone = PLATFORMS[it.platform] ? PLATFORMS[it.platform].tone : { bg: "rgba(55,53,47,.06)", ink: "#787774", text: "网" };
  const platIcon = platformIcon(it.platform, 13);
  // 没有头图时用平台图标占位，角标就不再画一遍。
  const thumbBody = it.cover
    ? `<img src="${escapeAttr(it.cover)}" alt="" loading="lazy" decoding="async">`
    : platIcon
      ? `<span class="shelf-thumb-plat">${platformIcon(it.platform, 24)}</span>`
      : `<span class="shelf-thumb-word" style="color:${tone.ink}">${escapeHtml(tone.text)}</span>`;
  const showBadge = !!platIcon && !!it.cover;
  const { entry, kindLabel, bits } = collectionMeta(it);
  bits.push(formatWhen(it.collectedAt));
  const favorite = state.library.favorites.has(it.id);
  const selected = state.selected.has(it.id);
  const favoriteLabel = favorite ? "取消收藏" : "收藏";
  return `
    <li class="shelf-item${it.id === state.currentId ? " active" : ""}${selected ? " is-checked" : ""}" data-id="${escapeAttr(it.id)}" tabindex="0">
      ${state.selecting ? `<input type="checkbox" class="shelf-check" aria-label="选择《${escapeAttr(it.title || UNTITLED)}》"${selected ? " checked" : ""} />` : ""}
      <span class="shelf-thumb-wrap">
        <span class="shelf-thumb">${thumbBody}</span>
        ${showBadge ? `<span class="shelf-badge" aria-hidden="true">${platIcon}</span>` : ""}
      </span>
      <span class="shelf-text">
        <span class="shelf-title">${escapeHtml(it.title || UNTITLED)}</span>
        <span class="shelf-meta">
          <span class="shelf-kind" data-entry="${entry}" role="img" aria-label="${escapeAttr(kindLabel)}" data-tip="${escapeAttr(kindLabel)}"></span>
          <span class="shelf-meta-text">${escapeHtml(bits.join(" · "))}</span>
        </span>
      </span>
      ${state.selecting ? "" : `<span class="shelf-row-actions">
        <button class="shelf-star" type="button" data-star aria-pressed="${favorite}" title="${favoriteLabel}" aria-label="${favoriteLabel}《${escapeAttr(it.title || UNTITLED)}》">${STAR}</button>
        <button class="shelf-del" type="button" data-del="${escapeAttr(it.id)}" title="删除这条素材（5 秒内可撤销）" aria-label="删除这条素材">${TRASH_ICON}</button>
      </span>`}
    </li>
  `;
}

function onShelfClick(e) {
  const action = e.target.closest("[data-empty-action]")?.dataset.emptyAction;
  if (action) {
    resetShelfFilters();
    filtersChanged();
    document.getElementById("shelf-search").focus({ preventScroll: true });
    return;
  }
  if (e.target.closest("[data-shelf-more]")) {
    const at = shelfLimit();
    const focus = e.target === document.activeElement;
    showMoreShelf();
    const top = els.shelf.scrollTop;
    renderShelf();
    if (focus) els.shelf.children[at]?.focus({ preventScroll: true });
    els.shelf.scrollTop = top;
    return;
  }
  const row = e.target.closest("[data-id]");
  const id = row?.dataset.id;
  if (!id) return;
  if (state.selecting) {
    const checked = !state.selected.has(id);
    if (checked) state.selected.add(id);
    else state.selected.delete(id);
    row.querySelector(".shelf-check").checked = checked;
    row.classList.toggle("is-checked", checked);
    updateSelection();
    return;
  }
  if (e.target.closest("[data-star]")) return toggleFavorite([id]);
  if (e.target.closest("[data-del]")) {
    const item = state.items.find((it) => it.id === id);
    if (item) deleteCollectWithUndo(id, item.title);
  } else if (id === state.currentId) showView("detail");
  else openDetail(id, { reveal: true });
}

/** 只挪动索引，不重新读取媒体。撤销和从最近删除恢复都保留收藏、合集和转稿关联。 */
async function deleteCollectWithUndo(id, title) {
  const name = titleOr(title, "collect");
  const wasCurrent = state.currentId === id;
  // 焦点在列表或详情里（键盘删的）：删完把焦点放到新选中的那一行，别掉回页面顶端
  const focusWasInside = !!(document.activeElement && (els.shelf.contains(document.activeElement) || els.detail.contains(document.activeElement)));
  const shown = visibleRows();
  const at = shown.findIndex((it) => it.id === id);
  const neighbor = at >= 0 ? shown[at + 1] || shown[at - 1] || null : shown[0];

  try {
    if (!await moveCollectionToTrash(id)) return;
  } catch (e) {
    toast(e.message || "删除失败", { tone: "error" });
    return;
  }
  if (wasCurrent) {
    state.urls.forEach((u) => URL.revokeObjectURL(u));
    state.urls = [];
    state.currentId = null;
  }
  await reloadShelf();
  if (wasCurrent) {
    if (neighbor && state.items.some((it) => it.id === neighbor.id)) await openDetail(neighbor.id);
    else showDetailEmpty("已删除", "粘贴帖子链接开始采集，或从列表选择一条素材。");
  }
  if (focusWasInside) focusActiveRow();
  notifySync();
  renderTrashEntry();
  refreshUsage();
  // 标题太长会把「5 秒内可撤销」挤出撤销条：只截标题
  const short = Array.from(name).length > 24 ? `${Array.from(name).slice(0, 23).join("")}…` : name;
  showUndoToast(`已移到最近删除《${short}》· 5 秒内可撤销`, {
    onUndo: async () => {
      await restoreItem(id, true);
      toast(`已恢复《${name}》`, { tone: "success" });
    }
  });
}

async function deleteSelectedWithUndo() {
  const targets = selectedIds();
  if (!targets.length) return;
  const targetSet = new Set(targets);
  const prevCurrentId = state.currentId;
  const wasCurrent = !!(prevCurrentId && targetSet.has(prevCurrentId));
  const shown = visibleRows();
  const neighbor = shown.find((it) => !targetSet.has(it.id)) || null;

  let moved = [];
  try {
    moved = await moveCollectionsToTrash(targets);
  } catch (e) {
    toast(e.message || "删除失败", { tone: "error" });
    return;
  }
  if (!moved.length) return;
  const movedIds = moved.map((it) => it.id);
  for (const id of movedIds) state.selected.delete(id);
  if (wasCurrent) {
    state.urls.forEach((u) => URL.revokeObjectURL(u));
    state.urls = [];
    state.currentId = null;
  }
  await reloadShelf();
  if (wasCurrent) {
    if (neighbor && state.items.some((it) => it.id === neighbor.id)) await openDetail(neighbor.id);
    else showDetailEmpty("已删除", "粘贴帖子链接开始采集，或从列表选择一条素材。");
  }
  notifySync();
  renderTrashEntry();
  refreshUsage();
  showUndoToast(`已将 ${moved.length} 条素材移到最近删除 · 5 秒内可撤销`, {
    onUndo: async () => {
      try {
        const restored = await restoreCollectionsFromTrash(movedIds);
        await reloadShelf();
        const backId = (wasCurrent && prevCurrentId) || restored[0]?.id;
        if (backId && state.items.some((it) => it.id === backId)) {
          await openDetail(backId);
        }
        notifySync();
        renderTrashEntry();
        refreshUsage();
        toast(`已恢复 ${restored.length} 条素材`, { tone: "success" });
      } catch (e) {
        toast(e.message || "恢复失败", { tone: "error" });
      }
    }
  });
}


/* ------------------------------------------------------------------ */
/* 最近删除（C）                                                       */
/* ------------------------------------------------------------------ */

function bindTrash() {
  els.shelfTrash?.addEventListener("click", openTrash);
  els.trashClose?.addEventListener("click", closeTrash);
  bindBackdropClose(els.trashModal, closeTrash);
  document.addEventListener("keydown", (e) => {
    if (els.trashModal.hidden || e.defaultPrevented || modalOpen(els.trashModal)) return;
    if (e.key === "Escape") closeTrash();
    else trapTab(e, els.trashModal);
  });
  els.trashEmpty?.addEventListener("click", emptyTrash);
}

async function restoreItem(id, select = false) {
  if (!await restoreCollectionFromTrash(id)) throw new Error("这条素材已不在最近删除中");
  await reloadShelf();
  await refreshUsage();
  if (select || !state.currentId) {
    revealRow(id);
    await openDetail(id);
  }
  notifySync();
  await renderTrashEntry();
  if (!els.trashModal.hidden) els.trashClose.focus();
}

function forgetItems(ids) {
  forgetConverted(ids);
  try {
    state.library = changeLibrary({ action: "forget", ids });
  } catch { toast("素材已删除，清理收藏和合集时出错", { tone: "error" }); }
  notifySync();
  refreshUsage();
}

/** 打开素材库时清一遍过期的（30 天），再把「最近删除」入口的数量画出来 */
async function prepareTrash() {
  await purgeCollectTrash({ onDrop: forgetItems }).catch(() => 0);
  renderTrashEntry();
}

async function renderTrashEntry() {
  if (!els.shelfTrash) return;
  const list = await readCollectTrash().catch(() => []);
  els.shelfTrash.hidden = !list.length;
  if (els.shelfTrashCount) els.shelfTrashCount.textContent = list.length ? `（${list.length}）` : "";
  if (!els.trashModal || els.trashModal.hidden) return;
  renderTrashList(list);
}

function daysLeft(deletedAt) {
  const left = COLLECT_TRASH_DAYS - Math.floor((Date.now() - (deletedAt || 0)) / 86400000);
  return Math.max(0, left);
}

function renderTrashList(list) {
  if (!els.trashList) return;
  els.trashList.innerHTML = "";
  if (!list.length) {
    els.trashList.innerHTML = '<li class="trash-empty">最近删除是空的</li>';
    if (els.trashEmpty) els.trashEmpty.disabled = true;
    return;
  }
  if (els.trashEmpty) els.trashEmpty.disabled = false;
  list.forEach((row) => {
    const li = document.createElement("li");
    li.className = "trash-row";
    const meta = [PLATFORMS[row.platform]?.label || row.platform, `${formatWhen(row.deletedAt, { time: "always" })} 删除`, `还剩 ${daysLeft(row.deletedAt)} 天`]
      .filter(Boolean)
      .join(" · ");
    li.innerHTML = `<div class="trash-row-main"><span class="trash-row-title">${escapeHtml(titleOr(row.title, "collect"))}</span><span class="trash-row-meta">${escapeHtml(meta)}</span></div>
      <div class="trash-row-actions"><button class="btn tiny" type="button" data-restore="${escapeAttr(row.id)}">恢复</button><button class="btn tiny danger" type="button" data-drop="${escapeAttr(row.id)}">彻底删除</button></div>`;
    els.trashList.appendChild(li);
  });
  els.trashList.querySelectorAll("[data-restore]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.restore;
      try {
        await restoreItem(id);
        toast("已恢复到素材列表", { tone: "success" });
      } catch (e) { toast(e.message || "恢复失败", { tone: "error" }); }
    });
  });
  els.trashList.querySelectorAll("[data-drop]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.drop;
      const ok = await confirmDialog({
        title: "彻底删除这条素材？",
        text: "正文、图片和视频都会删掉，删了找不回来。",
        confirmLabel: "彻底删除",
        danger: true
      }).catch(() => false);
      if (!ok) return;
      try {
        if (await dropCollectTrashItem(id)) {
          forgetItems([id]);
          toast("已彻底删除");
        }
        await renderTrashEntry();
        els.trashClose.focus();
      } catch (e) { toast(e.message || "删除失败", { tone: "error" }); }
    });
  });
}

async function openTrash() {
  if (!els.trashModal) return;
  els.trashModal.hidden = false;
  await renderTrashEntry();
  els.trashClose?.focus();
}

function closeTrash() {
  if (els.trashModal) els.trashModal.hidden = true;
  (els.shelfTrash.hidden ? els.shelfSelect : els.shelfTrash).focus({ preventScroll: true });
}

async function emptyTrash() {
  const list = await readCollectTrash().catch(() => []);
  if (!list.length) return;
  const ok = await confirmDialog({
    title: `清空最近删除（${list.length} 条）？`,
    text: "这些素材的正文、图片和视频会一起删掉，删了找不回来。",
    confirmLabel: "清空",
    danger: true
  }).catch(() => false);
  if (!ok) return;
  try {
    await purgeCollectTrash({ force: true, ids: new Set(list.map((row) => row.id)), onDrop: forgetItems });
    await renderTrashEntry();
    els.trashClose.focus();
    toast("已清空最近删除");
  } catch (e) { toast(e.message || "清空最近删除失败", { tone: "error" }); }
}

/** 详情区的空状态（没选中、刚删掉、库被清空） */
function showDetailEmpty(title, sub) {
  detailRequest++;
  state.currentId = null;
  clearStaleTarget();
  closeLightbox();
  state.urls.forEach((u) => URL.revokeObjectURL(u));
  state.urls = [];
  els.detail.innerHTML = `<div class="detail-empty pane-empty"><img src="home-art/collect.svg" width="104" height="90" alt="" /><p>${escapeHtml(title)}</p><span>${escapeHtml(sub)}</span></div>`;
  paintLastViewed();
}

// nav.js 复用同一地址时只会激活标签。离开目标后清掉旧编号，再点击同一条结果也能重新定位。
function clearStaleTarget(currentId) {
  const url = new URL(location.href);
  const id = url.searchParams.get("id");
  if (!id || currentId === id) return;
  url.searchParams.delete("id");
  window.history.replaceState(window.history.state, "", url);
}

/** 把焦点放到列表里当前那一行（a11y.js 给每行 tabindex=0） */
function focusActiveRow() {
  if (!state.items.length) return els.urlInput.focus();
  if (window.matchMedia?.("(max-width: 820px)").matches && !els.detail.classList.contains("view-inactive")) {
    els.shelfViews.querySelector('[aria-controls="detail"]').focus({ preventScroll: true });
    return;
  }
  const li = els.shelf.querySelector(".shelf-item.active") || els.shelf.querySelector(".shelf-item[data-id]");
  if (!li) return;
  if (li.tabIndex < 0) li.tabIndex = 0;
  li.focus({ preventScroll: true });
  li.scrollIntoView?.({ block: "nearest" });
}

/* ------------------------------------------------------------------ */
/* 窄屏：列表与详情切换                                                 */
/* ------------------------------------------------------------------ */

function bindShelfViews() {
  function setFormat(format) {
    for (const option of els.shelfFormat.children) option.setAttribute("aria-pressed", String(option.dataset.format === format));
    els.shelfLayout.classList.toggle("is-grid", format === "grid");
  }
  try {
    if (localStorage.getItem(SHELF_FORMAT_KEY) === "grid") setFormat("grid");
  } catch { /* 隐私模式下使用默认列表 */ }
  els.shelfFormat.addEventListener("click", (event) => {
    const button = event.target.closest("[data-format]");
    if (!button || button.getAttribute("aria-pressed") === "true") return;
    const shelf = els.shelf;
    const top = shelf.getBoundingClientRect().top;
    const anchor = shelf.scrollTop && [...shelf.children].find((row) => row.getBoundingClientRect().bottom > top);
    setFormat(button.dataset.format);
    try { localStorage.setItem(SHELF_FORMAT_KEY, button.dataset.format); } catch { /* 仅本次生效 */ }
    if (anchor) shelf.scrollTop += anchor.getBoundingClientRect().top - shelf.getBoundingClientRect().top;
  });
  // 网格方向键按实际列数移动；回车、空格及列表导航仍交给 a11y.js。
  els.shelf.addEventListener("keydown", (event) => {
    if (!els.shelfLayout.classList.contains("is-grid") || !event.target.matches(".shelf-item") ||
        event.altKey || event.ctrlKey || event.metaKey || !event.key.startsWith("Arrow")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const columns = window.getComputedStyle(els.shelf).gridTemplateColumns.split(" ").length;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key];
    const rows = els.shelf.children;
    const target = rows[Array.prototype.indexOf.call(rows, event.target) + step];
    if (target?.matches(".shelf-item")) target.focus();
  }, true);
  showView = bindViews(els.shelfViews);
  try {
    if (localStorage.getItem(LIST_COLLAPSED_KEY) === "1") showView("detail");
  } catch { /* 无法读取偏好时显示列表 */ }
  els.shelfViews.addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    closeFilterMenu();
    if (button.getAttribute("aria-controls") === "shelf-list") clearStaleTarget();
    try {
      if (button.getAttribute("aria-controls") === "detail") localStorage.setItem(LIST_COLLAPSED_KEY, "1");
      else localStorage.removeItem(LIST_COLLAPSED_KEY);
    } catch { /* 存不下就只管这一次 */ }
  });
}

/** 只切换列表里的选中态（openDetail 用），不重建列表 */
function markShelfActive(id) {
  if (!els.shelf) return;
  els.shelf.querySelectorAll(".shelf-item.active").forEach((li) => {
    if (li.dataset.id !== id) li.classList.remove("active");
  });
  const li = [...els.shelf.querySelectorAll(".shelf-item[data-id]")].find((n) => n.dataset.id === id);
  if (li) li.classList.add("active");
}

/* ------------------------------------------------------------------ */
/* 状态条                                                              */
/* ------------------------------------------------------------------ */

/**
 * 进度条 + 一行状态
 * @param {string} label
 * @param {number} ratio  0–1
 * @param {""|"ok"|"error"|"stopped"} [tone]  颜色语义：蓝进行中、红失败、灰已停止（docs/UI-SPEC.md §1）
 */
function setStatus(label, ratio, tone = "") {
  const kind = tone === true ? "error" : tone || "";
  els.grabStatus.classList.remove("hidden");
  els.grabStatus.classList.toggle("is-error", kind === "error");
  els.grabStatus.classList.toggle("is-stopped", kind === "stopped");
  els.grabDismiss.hidden = !kind;
  // UI-86：读屏播报；出错 role=alert
  setLiveNote(els.grabLabel, label, kind === "error" ? "error" : "", "grab-label");
  const pct = Math.round(Math.max(0, Math.min(1, ratio || 0)) * 100);
  els.grabBarFill.style.width = `${pct}%`;
  // 扫光只在「跑着」的时候开，跑完/失败/停下就静止
  els.grabBarFill.classList.toggle("is-live", !kind && pct < 100);
  els.grabBar.setAttribute("aria-valuenow", String(pct));
}

function hideStatus() {
  els.grabStatus.classList.add("hidden");
  els.grabBarFill.style.width = "0%";
  els.grabBar.setAttribute("aria-valuenow", "0");
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

/** 地址条只显示平台域名：instagram.com、mp.weixin.qq.com */
function hostLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch (e) {
    return String(url || "").replace(/^https?:\/\/(www\.)?/i, "").split("/")[0];
  }
}

/**
 * 平台给的发布时间：认得出日期就按全站写法（今天 / 昨天 / 11 月 28 日 / 2025 年 11 月 28 日，UI-51），
 * 认不出（「3 天前」这类平台原文）就原样
 */
function formatPublished(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  // 2026-11-28、2026-11-28T08:00:00Z、2026/11/28
  const ymd = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[T\s])/);
  if (ymd) {
    const d = /T/.test(raw) ? new Date(raw) : new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    if (!Number.isNaN(d.getTime())) return formatWhen(d, { time: false });
  }
  if (/^\d{10,13}$/.test(raw)) return formatWhen(Number(raw.length === 10 ? Number(raw) * 1000 : raw), { time: false });
  return raw;
}

