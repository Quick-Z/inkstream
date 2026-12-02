/**
 * 墨川 — 图片选中工具条与图注（P1-9）
 *
 *   - 悬停正文图片（停留 300ms，UI-64；和代码块、表格同一个节奏）：右上角浮出「图注 / 替换 / 删除」，离开 200ms 收起
 *   - 点击正文图片选中：蓝色半透明遮罩 + 右上角「图注 / 替换 / 复制 / 剪切 / 删除」工具条（选中后不随鼠标收起）
 *   - 图注：图片下方弹出单行输入框（浮层 input），Enter 保存、Esc 取消；只支持纯文本
 *       存在 img[title] 上，所在段落镜像一份 data-caption，CSS（editor-syntax.css）显示成居中灰字；
 *       Markdown 是 CommonMark 的 title：`![alt](inkstream-img:<id> "图注")`（richtext.js 序列化）
 *   - 替换：选一张新图，位置和图注都不变；旧图数据和现在一样留在 images 里
 *   - 删除：删掉图片，只剩空壳的段落一起删
 * 正文里不能直接编辑图注文字（它是伪元素），免得被混进序列化结果。
 *
 * 接入：app.js 在 initEditorEnhancements 里调用 initImageTools({ root, commitHistory, syncFromRich, toast,
 * addImageFiles, images })。
 */

import { markdownFromEditor } from "./richtext.js";
import { platformKey } from "./keys.js";
import { HOVER_SHOW_MS, HOVER_HIDE_MS } from "./block-ops.js";

const ctx = {
  root: null,
  commitHistory: () => {},
  syncFromRich: () => {},
  toast: () => {},
  /** (files: File[]) => Promise<Array<{id, filename, dataUrl}>> */
  addImageFiles: null,
  /** 当前文稿的图片数组，复制图片时用来补全文件名等元数据 */
  images: () => [],
  isRich: () => true
};

let bar = null; // { el, img }
let pop = null; // { el, input, img }
let fileInput = null;
let replacing = null;
let selectedImg = null;
let selectMask = null;
/* 悬停出现 / 收起的计时（UI-64） */
let hoverImg = null;
let hoverShowTimer = 0;
let hoverHideTimer = 0;

const ICON = {
  caption:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="7.5" rx="1.4"/><path d="M4.5 13.25h7"/></svg>',
  replace:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.75 6.5A5.25 5.25 0 0 1 12.4 4l.85 1"/><path d="M13.25 2.5V5h-2.5"/><path d="M13.25 9.5A5.25 5.25 0 0 1 3.6 12l-.85-1"/><path d="M2.75 13.5V11h2.5"/></svg>',
  copy:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.3"/><path d="M3 10.5V3.5a1 1 0 0 1 1-1h7"/></svg>',
  cut:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4" cy="4" r="1.8"/><circle cx="4" cy="12" r="1.8"/><path d="m5.4 5.4 8.6 8.6"/><path d="M14 2 5.4 10.6"/></svg>',
  remove:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10"/><path d="M6.25 4.5V3h3.5v1.5"/><path d="M4.25 4.5l.6 8.1a1.2 1.2 0 0 0 1.2 1.1h3.9a1.2 1.2 0 0 0 1.2-1.1l.6-8.1"/></svg>'
};

/* ------------------------------------------------------------------ */
/* 图注读写                                                            */
/* ------------------------------------------------------------------ */

function cleanCaption(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/** 图注镜像到段落：段落里有多张带图注的图时用「/」连起来（和推送时的图注段一致） */
function syncParagraphCaption(p) {
  if (!p) return;
  const caps = [...p.querySelectorAll("img[title]")].map((i) => cleanCaption(i.getAttribute("title"))).filter(Boolean);
  if (caps.length) p.setAttribute("data-caption", caps.join(" / "));
  else p.removeAttribute("data-caption");
}

function syncCaptionMirror(img) {
  syncParagraphCaption(img && img.closest ? img.closest("p") : null);
}

export function setImageCaption(img, text) {
  if (!img) return false;
  const next = cleanCaption(text);
  const cur = cleanCaption(img.getAttribute("title"));
  if (next === cur) return false;
  ctx.commitHistory();
  if (next) img.setAttribute("title", next);
  else img.removeAttribute("title");
  syncCaptionMirror(img);
  ctx.syncFromRich();
  ctx.commitHistory();
  return true;
}

/* ------------------------------------------------------------------ */
/* 工具条                                                              */
/* ------------------------------------------------------------------ */

function ensureBar() {
  if (bar) return bar.el;
  const el = document.createElement("div");
  el.className = "ink-img-bar";
  el.hidden = true;
  const make = (act, label, title) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ink-img-btn";
    btn.dataset.act = act;
    btn.title = title;
    btn.innerHTML = `${ICON[act]}<span>${label}</span>`;
    if (act === "copy" || act === "cut") btn.hidden = true;
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", () => onAction(act));
    return btn;
  };
  el.append(
    make("caption", "图注", "给图片加一行图注"),
    make("replace", "替换", "换一张图，位置和图注不变"),
    make("copy", "复制", `复制这张图片（${platformKey("⌘C")}）`),
    make("cut", "剪切", `剪切这张图片（${platformKey("⌘X")}）`),
    make("remove", "删除", "删除这张图片")
  );
  // 鼠标从图片挪到工具条上：别收；离开工具条（又没回到图片上）：200ms 后收起
  el.addEventListener("mouseenter", cancelHoverHide);
  el.addEventListener("mouseleave", (e) => {
    if (e.relatedTarget && imageAt(e.relatedTarget) === bar.img) return;
    scheduleHoverHide();
  });
  document.body.appendChild(el);
  bar = { el, img: null };
  return el;
}

function positionBar() {
  if (!bar || !bar.img) return;
  const img = bar.img;
  if (!img.isConnected) return hideBar();
  const r = img.getBoundingClientRect();
  const box = ctx.root ? ctx.root.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  // 图片已经滚出编辑区：收起
  if (r.bottom < box.top + 24 || r.top > box.bottom - 24) return hideBar();
  const el = bar.el;
  const w = el.offsetWidth || 180;
  const top = Math.max(box.top + 6, r.top + 8);
  const left = Math.max(8, Math.min(r.right - w - 8, window.innerWidth - w - 8));
  el.style.top = `${Math.round(top)}px`;
  el.style.left = `${Math.round(left)}px`;
}

/**
 * hover = true：悬停出来的轻量版，只有「图注 / 替换 / 删除」（复制 / 剪切要先点选图片，⌘C / ⌘X 跟着选中走）；
 * 否则是点选后的完整版。
 */
function showBar(img, { hover = false } = {}) {
  if (!img || pop) return;
  const el = ensureBar();
  cancelHoverHide();
  bar.img = img;
  const capBtn = el.querySelector('[data-act="caption"] span');
  if (capBtn) capBtn.textContent = img.getAttribute("title") ? "改图注" : "图注";
  el.querySelectorAll('[data-act="copy"], [data-act="cut"]').forEach((btn) => {
    btn.hidden = hover;
  });
  el.classList.toggle("is-selected", !hover);
  el.hidden = false;
  positionBar();
}

export function hideBar(force = false) {
  if (!bar) return;
  if (!force && selectedImg && bar.img === selectedImg) return;
  cancelHoverHide();
  bar.el.hidden = true;
  bar.img = null;
}

/* ---------------- 悬停出现（UI-64：文档一直写「悬停图片出现工具条」，以前实际要点击） ---------------- */

function cancelHoverShow() {
  clearTimeout(hoverShowTimer);
  hoverShowTimer = 0;
  hoverImg = null;
}

function cancelHoverHide() {
  clearTimeout(hoverHideTimer);
  hoverHideTimer = 0;
}

/** 悬停版工具条 200ms 后收起；点选出来的那份不收 */
function scheduleHoverHide() {
  if (!bar || bar.el.hidden || (selectedImg && bar.img === selectedImg)) return;
  cancelHoverHide();
  hoverHideTimer = setTimeout(() => {
    hoverHideTimer = 0;
    if (!selectedImg || bar.img !== selectedImg) hideBar();
  }, HOVER_HIDE_MS);
}

function onImageEnter(img) {
  cancelHoverHide();
  // 图注输入框开着、或者已经点选了一张图：悬停不打扰
  if (pop || selectedImg) return;
  // 工具条已经出来了（从一张图挪到另一张）：立刻跟过去
  if (bar && !bar.el.hidden && bar.img) {
    if (bar.img !== img) showBar(img, { hover: true });
    return;
  }
  if (hoverImg === img && hoverShowTimer) return;
  cancelHoverShow();
  hoverImg = img;
  hoverShowTimer = setTimeout(() => {
    hoverShowTimer = 0;
    const target = hoverImg;
    hoverImg = null;
    if (!target || !target.isConnected || pop || selectedImg) return;
    if (typeof ctx.isRich === "function" && !ctx.isRich()) return;
    showBar(target, { hover: true });
  }, HOVER_SHOW_MS);
}

function onImageLeave(img, to) {
  if (hoverImg === img) cancelHoverShow();
  // 挪到工具条上不收
  if (to && bar && bar.el.contains(to)) return;
  scheduleHoverHide();
}

/* ------------------------------------------------------------------ */
/* 图片选择：半透明遮罩 + 复制 / 剪切                                   */
/* ------------------------------------------------------------------ */

function ensureSelectMask() {
  if (selectMask) return selectMask;
  const el = document.createElement("div");
  el.className = "ink-img-select-mask";
  el.hidden = true;
  el.innerHTML = '<span class="ink-img-select-badge">已选中</span>';
  document.body.appendChild(el);
  selectMask = el;
  return el;
}

function positionSelectMask() {
  if (!selectedImg) return;
  if (!selectedImg.isConnected) return clearSelection();
  const r = selectedImg.getBoundingClientRect();
  const box = ctx.root ? ctx.root.getBoundingClientRect() : null;
  if (box && (r.bottom < box.top + 4 || r.top > box.bottom - 4)) return clearSelection();
  const m = ensureSelectMask();
  m.hidden = false;
  m.style.left = `${Math.round(r.left)}px`;
  m.style.top = `${Math.round(r.top)}px`;
  m.style.width = `${Math.round(r.width)}px`;
  m.style.height = `${Math.round(r.height)}px`;
}

function selectImage(img) {
  if (!img || !img.isConnected) return;
  if (selectedImg === img) {
    positionSelectMask();
    showBar(img);
    return;
  }
  clearSelection();
  selectedImg = img;
  img.classList.add("ink-img-selected");
  ensureSelectMask();
  positionSelectMask();
  showBar(img);
}

export function clearImageSelection() {
  if (selectedImg) selectedImg.classList.remove("ink-img-selected");
  selectedImg = null;
  if (selectMask) selectMask.hidden = true;
  hideBar(true);
}

function clearSelection() {
  clearImageSelection();
}

function copyImageMarkup(img) {
  const p = document.createElement("p");
  const clone = img.cloneNode(true);
  p.appendChild(clone);
  const box = document.createElement("div");
  box.appendChild(p);
  const markdown = markdownFromEditor(box, ctx.images(), "internal");
  const htmlImg = p.cloneNode(true);
  htmlImg.querySelectorAll("img").forEach((el) => {
    const id = img.getAttribute("data-img-id") || "";
    if (id) el.setAttribute("data-img-id", id);
    const name = img.getAttribute("alt") || "";
    if (name) el.setAttribute("data-img-name", name);
  });
  const wrap = document.createElement("div");
  wrap.setAttribute("data-inkstream", "1");
  wrap.appendChild(htmlImg);
  return { markdown, html: wrap.outerHTML };
}

async function copyImage(img, cut) {
  if (!img || !img.isConnected) return false;
  const { markdown, html } = copyImageMarkup(img);
  if (!markdown.trim()) return false;
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard || !navigator.clipboard.write) {
      throw new Error("浏览器不支持图片剪贴板");
    }
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([markdown], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" })
      })
    ]);
  } catch (e) {
    ctx.toast("复制图片失败，请再试一次");
    return false;
  }
  ctx.toast(cut ? "图片已剪切" : "图片已复制");
  if (cut) removeImage(img);
  return true;
}

function onAction(act) {
  const img = bar && bar.img;
  if (!img || !img.isConnected) return hideBar();
  if (act === "caption") {
    clearSelection();
    hideBar(true);
    openCaption(img);
    return;
  }
  if (act === "replace") {
    replacing = img;
    clearSelection();
    pickFile();
    return;
  }
  if (act === "copy") {
    copyImage(img, false);
    return;
  }
  if (act === "cut") {
    copyImage(img, true);
    return;
  }
  if (act === "remove") {
    clearSelection();
    removeImage(img);
  }
}

/* ------------------------------------------------------------------ */
/* 图注输入框                                                          */
/* ------------------------------------------------------------------ */

function closeCaption(save) {
  if (!pop) return;
  const { el, input, img } = pop;
  pop = null;
  document.removeEventListener("mousedown", onDocDown, true);
  el.remove();
  if (save && img.isConnected) setImageCaption(img, input.value);
  // 光标放回图片下面那一块（没有就留在原处）
  const p = img.isConnected ? img.closest("p") : null;
  const next = p && p.nextElementSibling;
  if (ctx.root) ctx.root.focus({ preventScroll: true });
  if (next) {
    const r = document.createRange();
    r.selectNodeContents(next);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

function onDocDown(e) {
  // 点在别处：按「保存」处理（和失焦一样，不丢已经敲的字）
  if (pop && !pop.el.contains(e.target)) closeCaption(true);
}

export function openCaption(img) {
  if (!img || !img.isConnected) return;
  closeCaption(true);
  const el = document.createElement("div");
  el.className = "ink-img-caption-pop";
  const input = document.createElement("input");
  input.type = "text";
  input.maxLength = 120;
  input.spellcheck = false;
  input.placeholder = "写一行图注（留空即删除）";
  input.value = img.getAttribute("title") || "";
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      closeCaption(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeCaption(false);
    }
  });
  const hint = document.createElement("span");
  hint.className = "ink-img-caption-hint";
  // UI-52：键名统一写 Enter / Esc
  hint.textContent = "Enter 保存 · Esc 取消";
  el.append(input, hint);
  document.body.appendChild(el);
  pop = { el, input, img };

  const r = img.getBoundingClientRect();
  const w = Math.min(420, Math.max(260, r.width * 0.8));
  el.style.width = `${Math.round(w)}px`;
  const h = el.offsetHeight || 40;
  let top = r.bottom + 8;
  if (top + h > window.innerHeight - 12) top = Math.max(12, r.bottom - h - 12);
  const left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 12));
  el.style.top = `${Math.round(top)}px`;
  el.style.left = `${Math.round(left)}px`;
  document.addEventListener("mousedown", onDocDown, true);
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

/* ------------------------------------------------------------------ */
/* 替换 / 删除                                                         */
/* ------------------------------------------------------------------ */

function pickFile() {
  if (!fileInput) {
    fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.hidden = true;
    fileInput.addEventListener("change", () => {
      const files = [...(fileInput.files || [])].filter((f) => (f.type || "").startsWith("image/"));
      fileInput.value = "";
      const img = replacing;
      replacing = null;
      if (files.length && img) replaceImage(img, files[0]);
    });
    document.body.appendChild(fileInput);
  }
  fileInput.click();
}

export async function replaceImage(img, file) {
  if (!img || !file || typeof ctx.addImageFiles !== "function") return false;
  let added;
  try {
    added = await ctx.addImageFiles([file]);
  } catch (e) {
    ctx.toast("图片没能读取：" + (e && e.message ? e.message : String(e)));
    return false;
  }
  const hit = added && added[0];
  if (!hit || !img.isConnected) return false;
  ctx.commitHistory();
  img.setAttribute("src", hit.dataUrl);
  img.setAttribute("data-img-id", hit.id);
  img.removeAttribute("data-img-missing");
  img.setAttribute("alt", String(hit.filename || "").replace(/\.[a-z0-9]+$/i, ""));
  // 图注（title）和位置原样保留
  ctx.syncFromRich();
  ctx.commitHistory();
  ctx.toast("图片已替换");
  return true;
}

export function removeImage(img) {
  if (!img || !img.isConnected) return false;
  if (selectedImg === img) clearSelection();
  ctx.commitHistory();
  const p = img.closest("p");
  img.remove();
  if (p) {
    syncParagraphCaption(p);
    if (!p.textContent.replace(/[\s\u200b\u00a0]/g, "") && !p.querySelector("img")) {
      const root = ctx.root;
      if (root && p.parentElement === root && root.children.length === 1) p.innerHTML = "<br>";
      else p.remove();
    }
  }
  ctx.syncFromRich();
  ctx.commitHistory();
  return true;
}

/* ------------------------------------------------------------------ */
/* 接入                                                                */
/* ------------------------------------------------------------------ */

function imageAt(target) {
  if (!target || target.tagName !== "IMG" || !ctx.root || !ctx.root.contains(target)) return null;
  return target;
}

/** hooks：{ root, commitHistory, syncFromRich, toast, addImageFiles, isRich } */
export function initImageTools(hooks = {}) {
  Object.keys(hooks).forEach((k) => {
    if (hooks[k] !== undefined) ctx[k] = hooks[k];
  });
  const root = ctx.root;
  if (!root || root.__inkImageTools) return;
  root.__inkImageTools = true;

  root.addEventListener("click", (e) => {
    if (typeof ctx.isRich === "function" && !ctx.isRich()) return;
    const img = imageAt(e.target);
    if (!img) return;
    e.preventDefault();
    selectImage(img);
  });
  root.addEventListener("input", () => {
    if (selectedImg) clearSelection();
  });
  // 悬停出现 / 离开收起（点击选中仍照旧）
  root.addEventListener("mouseover", (e) => {
    if (typeof ctx.isRich === "function" && !ctx.isRich()) return;
    const img = imageAt(e.target);
    if (img) onImageEnter(img);
  });
  root.addEventListener("mouseout", (e) => {
    const img = imageAt(e.target);
    if (img) onImageLeave(img, e.relatedTarget);
  });
  document.addEventListener(
    "mousedown",
    (e) => {
      if (!selectedImg) return;
      if (
        selectedImg === e.target ||
        (bar && bar.el.contains(e.target)) ||
        (pop && pop.el.contains(e.target)) ||
        (selectMask && selectMask === e.target)
      ) {
        return;
      }
      clearSelection();
    },
    true
  );
  document.addEventListener("keydown", onSelectedKeydown, true);
  root.addEventListener("scroll", () => {
    if (bar && bar.img) positionBar();
    if (selectedImg) positionSelectMask();
  }, { passive: true });
  // 一打字就收起，免得挡字
  root.addEventListener("keydown", () => {
    cancelHoverShow();
    hideBar();
  });
  window.addEventListener("resize", () => {
    hideBar();
    closeCaption(true);
    if (selectedImg) positionSelectMask();
  });
}

function onSelectedKeydown(e) {
  const img = selectedImg;
  if (!img) return;
  const mod = e.metaKey || e.ctrlKey;
  const key = String(e.key || "").toLowerCase();
  if (mod && key === "c") {
    e.preventDefault();
    copyImage(img, false);
    return;
  }
  if (mod && key === "x") {
    e.preventDefault();
    copyImage(img, true);
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    clearSelection();
    return;
  }
  if (e.key === "Backspace" || e.key === "Delete") {
    e.preventDefault();
    clearSelection();
    removeImage(img);
    return;
  }
  // 直接打字时退出图片选择，把输入交回正文
  if (!mod && !e.altKey && String(e.key || "").length === 1) clearSelection();
}
