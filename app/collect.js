/**
 * 墨川 inkstream — 采集页
 *
 * 采集本体在 background（shared/collect-core.js）里跑，这个页面只负责：
 * 贴链接、看进度、翻素材、转成长文/图文、把素材下载下来。
 * 弹窗里点「采集本页」和这里点「采集」走的是同一条链路。
 */

import { loadDoc, saveDoc } from "./store.js";
import { PLATFORM_LIST, PLATFORMS, extractUrl } from "../shared/platforms.js";
import { platformIcon } from "../shared/brand-icons.js";
import { readCollectIndex, loadCollection, deleteCollection, putDoc, recordKey } from "../shared/collect-db.js";
import { underlinePlugin } from "../shared/underline.js";
import { normalizeXhsTags } from "../shared/text.js";
import { makeZip } from "../shared/zip.js";
// 形态口径和首页「最近」共用一份，别在这里另写一套
import { kindOf } from "../shared/kinds.js";
import { TRASH_ICON } from "./entries.js";
import { getDefaultThemeId } from "./themes.js";

const PHOTO_LIMIT = 18;

/**
 * 详情用的小图标：24 网格、stroke 1.7，和页面其它图标同一套。
 * 原文地址挪到标题行右侧后，复制 / 打开原贴只剩图标，删除也收成垃圾桶。
 */
const ICON = {
  link: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1-1"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>`,
  open: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 16.5 16.5 7.5"/><path d="M9.5 7.5h7v7"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4l10.4-10.4a2 2 0 0 0 0-2.8l-1.2-1.2a2 2 0 0 0-2.8 0L4 16z"/><path d="m14.2 6.6 3.2 3.2"/></svg>`,
  download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10"/><path d="m7.8 10.2 4.2 4.2 4.2-4.2"/><path d="M5 18.5h14"/></svg>`,
  play: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.6 5.9v12.2a1 1 0 0 0 1.53.85l9.5-6.1a1 1 0 0 0 0-1.7l-9.5-6.1a1 1 0 0 0-1.53.85Z"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M6.1 7l.6 11.6A2 2 0 0 0 8.7 20.5h6.6a2 2 0 0 0 2-1.9L17.9 7"/><path d="M9.6 7V5.4A1.2 1.2 0 0 1 10.8 4.2h2.4a1.2 1.2 0 0 1 1.2 1.2V7"/><path d="M10 10.9v6.1"/><path d="M14 10.9v6.1"/></svg>`
};

const els = {};
const state = {
  items: [],
  filter: "all",
  currentId: null,
  job: null,
  busy: false,
  urls: []
};

const md = window.markdownit({ html: false, linkify: true, breaks: true });
md.use(underlinePlugin);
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
    "url-input", "btn-collect", "grab-status", "grab-bar", "grab-bar-fill", "grab-label",
    "shelf", "shelf-filter", "detail", "toast", "btn-settings",
    "lightbox", "lb-img", "lb-count", "lb-prev", "lb-next", "lb-close", "lb-download"
  ].forEach((id) => {
    els[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  });

  bindLightbox();
  bindFilterMenu();

  els.btnSettings.addEventListener("click", () => {
    window.open(chrome.runtime.getURL("app/settings.html"), "_blank");
  });

  els.btnCollect.addEventListener("click", () => start());
  els.urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      start();
    }
  });
  els.urlInput.addEventListener("paste", (e) => {
    const text = e.clipboardData ? e.clipboardData.getData("text") : "";
    const url = extractUrl(text);
    if (url) {
      e.preventDefault();
      els.urlInput.value = url;
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "inkstream:collect-job" && msg.job) onJob(msg.job);
  });

  renderFilters();

  const params = new URLSearchParams(location.search);
  const preset = params.get("url");
  const wanted = params.get("id");

  // 先把「该打开哪条」定下来再渲染：以前是先开第一条、再跳 ?id，不但闪一下，
  // 还会被后面的任务状态覆盖掉
  await loadList(wanted);

  if (preset) {
    els.urlInput.value = preset;
    start(preset);
  } else {
    els.urlInput.focus();
  }

  // 只恢复进度条/按钮，不动当前选中的记录——上次采集多半早就结束了，
  // 拿它跳一次等于把 ?id 指的这条顶掉（就是「点谁都是第一条」的来由）
  const st = await chrome.runtime.sendMessage({ type: "inkstream:collect-status" }).catch(() => null);
  if (st && st.ok && st.job) onJob(st.job, { restore: true });
}

/* ------------------------------------------------------------------ */
/* 列表                                                                */
/* ------------------------------------------------------------------ */

async function loadList(wanted) {
  state.items = await readCollectIndex();
  renderShelf();
  // 地址里带了 id 就开那一条，没带才退回第一条
  if (wanted && state.items.some((it) => it.id === wanted)) await openDetail(wanted);
  else if (!state.currentId && state.items.length) await openDetail(state.items[0].id);
  else if (state.currentId) await openDetail(state.currentId, { scroll: false });
}

/* ------------------------------------------------------------------ */
/* 采集（交给后台）                                                    */
/* ------------------------------------------------------------------ */

async function start(urlOverride) {
  if (state.busy) return;
  const url = extractUrl(urlOverride || els.urlInput.value);
  if (!url) {
    toast("没认出链接，粘贴完整的帖子地址试试");
    els.urlInput.focus();
    return;
  }

  state.busy = true;
  els.btnCollect.disabled = true;
  els.btnCollect.textContent = "采集中";
  setStatus("打开页面…", 0.03);

  const res = await chrome.runtime.sendMessage({ type: "inkstream:collect-start", url }).catch((e) => ({
    ok: false,
    error: String(e)
  }));

  if (!res || !res.ok) {
    state.busy = false;
    els.btnCollect.disabled = false;
    els.btnCollect.textContent = "采集";
    setStatus((res && res.error) || "没启动起来", 1, true);
    return;
  }
  onJob(res.job);
}

function onJob(job, { silent = false, restore = false } = {}) {
  state.job = job;
  if (!job) return;

  if (job.status === "running") {
    state.busy = true;
    els.btnCollect.disabled = true;
    els.btnCollect.textContent = "采集中";
    setStatus(job.label || "处理中", job.ratio || 0.05);
    return;
  }

  // 恢复旧状态：已经跑完/失败的任务跟这次打开无关，别改选中的记录
  if (restore) return;

  state.busy = false;
  els.btnCollect.disabled = false;
  els.btnCollect.textContent = "采集";

  if (job.status === "done") {
    setStatus(job.updated ? "已更新这条采集" : `已采集：${job.title || "完成"}`, 1);
    setTimeout(() => hideStatus(), 1800);
    els.urlInput.value = "";
    refresh(job.recordId);
    if (!silent) toast(job.updated ? "已更新这条采集" : "已存到素材库");
    return;
  }

  if (job.status === "error" || job.status === "stopped") {
    setStatus(job.error || job.label || "没读到内容", 1, true);
  }
}

async function refresh(selectId) {
  state.items = await readCollectIndex();
  renderShelf();
  if (selectId && state.items.some((it) => it.id === selectId)) await openDetail(selectId);
  else if (!state.currentId && state.items.length) await openDetail(state.items[0].id);
}

/* ------------------------------------------------------------------ */
/* 详情                                                                */
/* ------------------------------------------------------------------ */

async function openDetail(id, { scroll = true } = {}) {
  const bundle = await loadCollection(id).catch(() => null);
  if (!bundle) return;
  const { record, images, videos } = bundle;

  // 老记录里的小红书话题还带着 [话题]#，打开时顺手修正
  if (record.platform === "xhs") {
    const text = normalizeXhsTags(record.text);
    const markdown = normalizeXhsTags(record.markdown);
    if (text !== record.text || markdown !== record.markdown) {
      record.text = text;
      record.markdown = markdown;
      putDoc(recordKey(record.id), record).catch(() => {});
    }
  }

  state.currentId = id;
  closeLightbox();
  state.urls.forEach((u) => URL.revokeObjectURL(u));
  state.urls = [];

  renderShelf();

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
  if (record.publishedAt) metaBits.push(escapeHtml(formatPublished(record.publishedAt)));
  metaBits.push(`采集于 ${escapeHtml(formatWhen(record.collectedAt))}`);
  // 视频帖里那张图就是播放器上的封面，不单独展示，别报成「1 张图」让人去找
  if (record.imageCount) metaBits.push(isVideoPost && record.imageCount === 1 ? "封面" : `${record.imageCount} 张图`);
  if (record.videoCount) metaBits.push(`${record.videoCount} 个视频`);

  const hasMedia = images.length || videos.some((v) => v.blob);
  // 视频帖的视频已经在正文最上面了，只有长文/图文里额外嵌的视频才单列一块
  const sideVideos = isVideoPost ? [] : videos;

  // 原文地址放标题行右上角：链接图标 + 地址，后面跟复制 / 打开原贴两个图标按钮。
  // 地址只做展示（复制、打开各有按钮），太长的地址在 .src-url 上省略。
  const srcUrl = String(record.url || "");
  const srcBar = srcUrl
    ? `<div class="src-bar">
        <span class="src-link" title="${escapeAttr(srcUrl)}">${ICON.link}<span class="src-url">${escapeHtml(hostLabel(srcUrl))}</span></span>
        <button class="src-act" type="button" data-act="copy" title="复制原文链接" aria-label="复制原文链接">${ICON.copy}</button>
        <a class="src-act" href="${escapeAttr(srcUrl)}" target="_blank" rel="noreferrer noopener" title="打开原贴" aria-label="打开原贴">${ICON.open}</a>
      </div>`
    : "";

  els.detail.innerHTML = `
    <div class="detail-top">
      <h2 class="detail-title" title="${escapeAttr(record.title || "")}">${escapeHtml(record.title || "未命名采集")}</h2>
      ${srcBar}
    </div>
    <p class="detail-meta">
      <span class="badge${mark ? " has-ico" : ""}"${badgeStyle}>${platMark}${escapeHtml(record.platformLabel || "")}</span>
      <span class="kind-badge">${escapeHtml(kindOf(record).label)}</span>
      ${metaBits.join(`<span class="meta-dot">·</span>`)}
    </p>
    <div class="detail-actions">
      <button class="btn primary" data-act="article">${ICON.edit}长文编辑器</button>
      <button class="btn" data-act="photo">${ICON.edit}图文编辑器</button>
      ${hasMedia ? `<button class="btn" data-act="download">${ICON.download}下载素材</button>` : ""}
      <span class="spacer"></span>
      <button class="btn btn-danger icon-only" data-act="delete" title="删除这条采集" aria-label="删除这条采集">${ICON.trash}</button>
    </div>
    ${record.notes && record.notes.length ? `<p class="detail-note">${record.notes.map(escapeHtml).join("<br>")}</p>` : ""}
    <div class="detail-body${imageFirst ? " is-gallery" : ""}">${body || `<p style="color:var(--faint)">这条记录只有图片或视频，没有正文。</p>`}</div>
    ${sideVideos.length ? `<div class="detail-videos"><p class="detail-section-title">视频</p>${sideVideos.map((v, i) => videoBlock(v, `视频 ${i + 1}`)).join("")}</div>` : ""}
  `;

  els.detail.querySelectorAll("[data-act]").forEach((btn) => {
    btn.addEventListener("click", () => onAction(btn.dataset.act, record, images, videos));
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
    el.addEventListener("click", () => openLightbox(viewables, index));
  });

  els.detail.querySelectorAll("video[data-vid]").forEach((el) => {
    const asset = videos.find((v) => v.id === el.dataset.vid);
    if (!asset || !asset.blob) return;
    const url = URL.createObjectURL(asset.blob);
    state.urls.push(url);
    el.src = url;
  });

  els.detail.querySelectorAll("[data-vdown]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const asset = videos.find((v) => v.id === btn.dataset.vdown);
      if (asset) downloadBlob(asset.blob, videoFileName(asset, 1));
    });
  });

  if (scroll) els.detail.scrollTop = 0;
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

  if (!video.url) return `<figure class="video-stage is-blank">${poster}</figure>`;
  return `<figure class="video-stage">
    <a class="video-cover" href="${escapeAttr(video.url)}" target="_blank" rel="noreferrer noopener" title="打开原视频">
      ${poster}<span class="video-play">${ICON.play}</span>
    </a>
  </figure>`;
}

function videoBar(video, label) {
  const bits = [];
  if (video.size) bits.push(`${(video.size / 1048576).toFixed(1)} MB`);
  if (!video.blob) bits.push("只存了地址");
  return `<div class="video-bar">
    <span class="video-name">${escapeHtml(label)}</span>
    ${bits.length ? `<span class="video-meta">${escapeHtml(bits.join(" · "))}</span>` : ""}
    <span class="spacer"></span>
    ${video.blob ? `<button class="btn" type="button" data-vdown="${escapeAttr(video.id)}">${ICON.download}下载</button>` : ""}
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

const lb = { items: [], index: 0 };

function bindLightbox() {
  if (!els.lightbox) return;
  els.lbClose.addEventListener("click", closeLightbox);
  els.lbImg.addEventListener("click", closeLightbox);
  els.lbPrev.addEventListener("click", () => stepLightbox(-1));
  els.lbNext.addEventListener("click", () => stepLightbox(1));
  els.lbDownload.addEventListener("click", async () => {
    const item = lb.items[lb.index];
    if (!item) return;
    const blob = await assetBlob(item.asset);
    if (!blob) {
      toast("这张取不到原图");
      return;
    }
    downloadBlob(blob, item.asset.filename || "image.jpg");
    toast("已保存原图");
  });
  els.lightbox.addEventListener("click", (e) => {
    if (e.target === els.lightbox) closeLightbox();
  });
  document.addEventListener("keydown", onLightboxKey);
}

function openLightbox(items, index = 0) {
  if (!els.lightbox || !items.length) return;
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
  els.lbPrev.classList.toggle("is-off", lb.index <= 0);
  els.lbNext.classList.toggle("is-off", lb.index >= total - 1);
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

async function onAction(act, record, images, videos) {
  if (act === "copy") {
    try {
      await navigator.clipboard.writeText(record.url);
      toast("原文链接已复制");
    } catch (e) {
      toast("复制失败，手动选一下地址吧");
    }
    return;
  }

  if (act === "delete") {
    if (!confirm(`删除《${record.title}》这条采集？图片和视频也会一起删掉。`)) return;
    await deleteCollection(record.id);
    state.urls.forEach((u) => URL.revokeObjectURL(u));
    state.urls = [];
    state.currentId = null;
    state.items = await readCollectIndex();
    renderShelf();
    els.detail.innerHTML = `<div class="detail-empty"><p>已删除</p><span>贴一个链接，或者从左边挑一条。</span></div>`;
    toast("已删除");
    return;
  }

  if (act === "download") {
    await downloadZip(record, images, videos);
    return;
  }

  if (act === "article") {
    await toArticle(record, images);
    return;
  }

  if (act === "photo") {
    await toPhoto(record, images);
    return;
  }
}

async function toArticle(record, images) {
  const now = Date.now();
  const id = "a" + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const mdImages = [];
  for (const img of images) {
    const dataUrl = await assetDataUrl(img);
    if (!dataUrl) continue;
    mdImages.push({ id: img.id, filename: img.filename, path: img.filename, dataUrl });
  }
  await saveDoc(
    {
      title: record.title,
      markdown: record.markdown || "",
      theme: getDefaultThemeId(),
      updatedAt: now,
      source: { platform: record.platform, url: record.url, author: record.author }
    },
    "article:" + id
  );
  if (mdImages.length) await saveDoc(mdImages, "article-images:" + id);

  const index = (await loadDoc("article-index").catch(() => null)) || [];
  index.unshift({ id, title: record.title, updatedAt: now });
  await saveDoc(index, "article-index");
  notifySync();
  location.href = `editor.html?doc=${encodeURIComponent(id)}`;
}

async function toPhoto(record, images) {
  const now = Date.now();
  const id = "p" + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const picked = [];
  for (const img of images.slice(0, PHOTO_LIMIT)) {
    const dataUrl = await assetDataUrl(img);
    if (!dataUrl) continue;
    picked.push({ id: img.id, filename: img.filename, dataUrl, width: img.width, height: img.height });
  }
  await saveDoc(
    {
      title: record.title,
      body: record.text || "",
      updatedAt: now,
      source: { platform: record.platform, url: record.url, author: record.author }
    },
    "photo:" + id
  );
  if (picked.length) await saveDoc(picked, "photo-images:" + id);

  const index = (await loadDoc("photo-index").catch(() => null)) || [];
  index.unshift({ id, title: record.title, updatedAt: now, count: picked.length, cover: record.cover || null });
  await saveDoc(index, "photo-index");
  notifySync();
  if (images.length > PHOTO_LIMIT) toast(`图文最多 ${PHOTO_LIMIT} 张，只带了前 ${PHOTO_LIMIT} 张`);
  location.href = `photo.html?doc=${encodeURIComponent(id)}`;
}

/* ------------------------------------------------------------------ */
/* 下载                                                                */
/* ------------------------------------------------------------------ */

function safeFileName(text) {
  return (
    String(text || "inkstream")
      .replace(/[\\/:*?"<>|\n\r\t]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60) || "inkstream"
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

async function assetDataUrl(asset) {
  if (!asset) return "";
  if (asset.dataUrl) return asset.dataUrl;
  if (!asset.blob) return "";
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => resolve("");
    reader.readAsDataURL(asset.blob);
  });
}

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
    toast("这条还没有可下载的素材");
    return;
  }

  toast("正在打包…");
  const zip = await makeZip(entries);
  downloadBlob(zip, `${safeFileName(record.title)}.zip`);
  toast(`已导出 ${entries.length} 个文件`);
}

function buildArchiveMarkdown(record, images) {
  const byId = new Map(images.map((img, idx) => [img.id, `images/${String(idx + 1).padStart(2, "0")}_${img.filename || "image.jpg"}`]));
  const body = String(record.markdown || "").replace(/inkstream-img:([A-Za-z0-9_-]+)/g, (m, id) => byId.get(id) || "");
  const head = [
    `# ${record.title || "未命名采集"}`,
    "",
    `> 来源：${record.platformLabel || ""}${record.author ? ` · ${record.author}` : ""}`,
    `> 原贴：${record.url}`,
    record.publishedAt ? `> 发布：${record.publishedAt}` : "",
    `> 采集：${new Date(record.collectedAt).toLocaleString("zh-CN")}`,
    ""
  ]
    .filter((line) => line !== "")
    .join("\n");
  return `${head}\n\n${body}\n`;
}

/* ------------------------------------------------------------------ */
/* 同步                                                                */
/* ------------------------------------------------------------------ */

let syncChannel = null;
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

if (syncChannel) {
  syncChannel.addEventListener("message", async (e) => {
    const msg = e.data;
    if (!msg || msg.type !== "wiped") return;
    if (msg.scope !== "collect" && msg.scope !== "all") return;
    if (!els.shelf) return;
    state.items = [];
    state.currentId = null;
    state.filter = "all";
    renderShelf();
    els.detail.innerHTML = `<div class="detail-empty"><p>采集记录已清理</p><span>贴一个链接，或者从别的平台再收一条。</span></div>`;
    toast("采集记录已被清理");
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

function openFilterMenu() {
  const menu = filterMenuEl();
  const trigger = filterTriggerEl();
  if (!menu || !trigger) return;
  menu.classList.remove("hidden");
  trigger.classList.add("menu-open");
  trigger.setAttribute("aria-expanded", "true");
  positionFilterMenu();
  const active = menu.querySelector(".filter-option.is-active");
  if (active) active.focus({ preventScroll: true });
}

function closeFilterMenu() {
  const menu = filterMenuEl();
  const trigger = filterTriggerEl();
  if (menu) menu.classList.add("hidden");
  if (trigger) {
    trigger.classList.remove("menu-open");
    trigger.setAttribute("aria-expanded", "false");
  }
}

function onFilterClick(e) {
  const option = e.target.closest("[data-filter]");
  if (option) {
    state.filter = option.dataset.filter;
    closeFilterMenu();
    renderShelf();
    const trigger = filterTriggerEl();
    if (trigger) trigger.focus({ preventScroll: true });
    return;
  }
  if (!e.target.closest(".filter-trigger")) return;
  if (isFilterMenuOpen()) closeFilterMenu();
  else openFilterMenu();
}

function onFilterKeydown(e) {
  if (!isFilterMenuOpen()) return;
  const items = Array.from(els.shelfFilter.querySelectorAll(".filter-option"));
  if (!items.length) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
    e.preventDefault();
    const at = items.indexOf(document.activeElement);
    let next;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "ArrowDown") next = (at + 1) % items.length;
    else next = (at - 1 + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  }
}

function bindFilterMenu() {
  els.shelfFilter.addEventListener("click", onFilterClick);
  els.shelfFilter.addEventListener("keydown", onFilterKeydown);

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
    () => {
      if (isFilterMenuOpen()) closeFilterMenu();
    },
    true
  );
  window.addEventListener("resize", () => {
    if (isFilterMenuOpen()) closeFilterMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !isFilterMenuOpen()) return;
    closeFilterMenu();
    const trigger = filterTriggerEl();
    if (trigger) trigger.focus({ preventScroll: true });
  });
}

/**
 * 只列出「确实有记录」的平台；平台多于一个时才给筛选入口，
 * 平铺成一排标签的写法一旦加到七八个平台就会占掉半屏。
 */
function renderFilters() {
  const counts = new Map();
  state.items.forEach((it) => counts.set(it.platform, (counts.get(it.platform) || 0) + 1));

  const options = [{ id: "all", label: "全部", count: state.items.length }].concat(
    PLATFORM_LIST.filter((p) => counts.get(p.id)).map((p) => ({ id: p.id, label: p.label, count: counts.get(p.id) }))
  );

  if (!options.some((o) => o.id === state.filter)) state.filter = "all";

  // 只有一个平台（或还没有记录）时没什么可筛的，整行收掉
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

  // 重排后按钮宽度会变（「全部」→「Instagram」），浮层跟着重新贴一次
  if (opened) positionFilterMenu();
}

function renderShelf() {
  renderFilters();
  const rows = state.items.filter((it) => state.filter === "all" || it.platform === state.filter);

  if (!rows.length) {
    els.shelf.innerHTML = `<li class="shelf-empty">${state.items.length ? "这个平台还没有记录" : "还没有采集记录。<br>贴一个帖子链接开始。"}</li>`;
    return;
  }

  els.shelf.innerHTML = rows
    .map((it) => {
      const tone = PLATFORMS[it.platform] ? PLATFORMS[it.platform].tone : { bg: "rgba(55,53,47,.06)", ink: "#787774", text: "网" };
      // 平台图标做成头图左上角的小角标，轻微歪着压在图片边界上；尺寸保持 13px
      const platIcon = platformIcon(it.platform, 13);
      // 没有头图时直接用平台图标占位（以前是「微/小/IG」首字方块）；
      // 这时格子里已经是大图标了，角标就不再画一遍
      const thumbBody = it.cover
        ? `<img src="${escapeAttr(it.cover)}" alt="">`
        : platIcon
          ? `<span class="shelf-thumb-plat">${platformIcon(it.platform, 24)}</span>`
          : `<span class="shelf-thumb-word" style="color:${tone.ink}">${escapeHtml(tone.text)}</span>`;
      const showBadge = !!platIcon && !!it.cover;
      const bits = [];
      if (it.imageCount) bits.push(`${it.imageCount} 图`);
      // 单个视频不用再报数量，前面的类型标签已经说明是视频了；多视频才值得占宽度
      if (it.videoCount > 1) bits.push(`${it.videoCount} 视频`);
      bits.push(formatWhen(it.collectedAt));
      const kind = kindOf(it);
      return `
        <li class="shelf-item${it.id === state.currentId ? " active" : ""}" data-id="${escapeAttr(it.id)}">
          <span class="shelf-thumb-wrap">
            <span class="shelf-thumb">${thumbBody}</span>
            ${showBadge ? `<span class="shelf-badge" aria-hidden="true">${platIcon}</span>` : ""}
          </span>
          <span class="shelf-text">
            <span class="shelf-title">${escapeHtml(it.title || "未命名采集")}</span>
            <span class="shelf-meta"><span class="shelf-kind" data-kind="${escapeAttr(kind.kind)}">${escapeHtml(kind.label)}</span><span class="shelf-meta-text">${escapeHtml(bits.join(" · "))}</span></span>
          </span>
          <button class="shelf-del" type="button" data-del="${escapeAttr(it.id)}" title="删除这条" aria-label="删除这条">${TRASH_ICON}</button>
        </li>
      `;
    })
    .join("");

  els.shelf.querySelectorAll("[data-id]").forEach((li) => {
    li.addEventListener("click", () => openDetail(li.dataset.id));
  });

  els.shelf.querySelectorAll("[data-del]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const id = btn.dataset.del;
      const item = state.items.find((it) => it.id === id);
      if (!item) return;
      if (!confirm(`删除《${item.title || "未命名采集"}》这条采集？图片和视频也会一起删掉。`)) return;
      await deleteCollection(id);
      if (state.currentId === id) {
        state.urls.forEach((u) => URL.revokeObjectURL(u));
        state.urls = [];
        state.currentId = null;
        els.detail.innerHTML = `<div class="detail-empty"><p>已删除</p><span>贴一个链接，或者从左边挑一条。</span></div>`;
      }
      state.items = await readCollectIndex();
      renderShelf();
      toast("已删除");
    });
  });
}

/* ------------------------------------------------------------------ */
/* 状态条                                                              */
/* ------------------------------------------------------------------ */

function setStatus(label, ratio, isError = false) {
  els.grabStatus.classList.remove("hidden");
  els.grabStatus.classList.toggle("is-error", !!isError);
  els.grabLabel.textContent = label;
  const pct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
  els.grabBarFill.style.width = `${pct}%`;
  // 扫光只在「跑着」的时候开，跑完/失败就静止
  els.grabBarFill.classList.toggle("is-live", !isError && pct < 100);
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

function formatWhen(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const diff = now - d;
  if (diff < 60 * 1000) return "刚刚";
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

function formatPublished(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
  }
  return raw;
}

function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(text) {
  return escapeHtml(text).replace(/'/g, "&#39;");
}

let toastTimer = null;
function toast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 2600);
}
