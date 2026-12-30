/**
 * 墨川 — 从别的页面新建一篇图文（卡片、系列封面、长文拆卡共用）
 *
 * 存储格式照搬 photo.js 的 createPhoto / collect.js 的 toPhoto：
 *   photo:<id>         { title, body, updatedAt }
 *   photo-images:<id>  [{ id, filename, dataUrl, width, height }]（顺序即发布顺序，第一张是封面）
 *   photo-index        [{ id, title, updatedAt, count, cover }]（photo-index.js：同一事务里只加这一条）
 *
 * 打开用新标签页（window.open，被拦就退回 chrome.tabs.create），当前编辑器页不跳走。
 * v1 只新建、不追加到已打开的图文：图文页只在「本页没有未保存修改」时才套用别处的保存，
 * 往一篇正在编辑的图文里塞图，那边下次保存仍会用内存里的 images 覆盖掉新图。
 */

import { saveDoc } from "./store.js";
import { upsertPhotoEntry, notifyPhotoChange } from "./photo-index.js";
import { PHOTO_CLIP_LIMITS } from "./photo-clip.js";

const PHOTO_PREFIX = "photo:";
const IMAGES_PREFIX = "photo-images:";

/** 文稿容量按支持图片最多的平台设置，各平台仍独立检查。 */
export const PHOTO_IMAGE_LIMIT = PHOTO_CLIP_LIMITS.wechat_photo.images;

/** 各平台一篇最多带几张图：拆成卡片的上限条、图文编辑区的上限条（UI-98）共用这一份 */
export const PLATFORM_IMAGE_LIMITS = Object.freeze([
  { id: "xhs", name: "小红书", limit: 18 },
  { id: "wechat_photo", name: "公众号贴图", limit: 20 },
  { id: "juejin_pin", name: "掘金沸点", limit: 9 },
  { id: "instagram", name: "Instagram", limit: 10 },
  { id: "x", name: "X", limit: 4 },
  { id: "facebook", name: "Facebook", limit: 10 },
  { id: "watcha", name: "观猹", limit: 18 }
]);

/**
 * 「各平台张数上限」条的 HTML（样式在 card-split.css 的 .split-platforms / .split-limit）。
 * 超出某平台上限 = 推过去只带前 n 张，仍能推 → .is-over 琥珀（UI-76）。
 * @param {number} count 一共几张
 * @param {{ label?: string, overTitle?: (p:{name:string,limit:number}) => string }} [opts]
 */
export function platformLimitsHtml(count, { label = "各平台张数上限", overTitle = null } = {}) {
  const n = Math.max(0, Number(count) || 0);
  const chips = PLATFORM_IMAGE_LIMITS.map((p) => {
    const over = n > p.limit;
    const tip = over && typeof overTitle === "function" ? ` title="${overTitle(p)}"` : "";
    return `<span class="split-limit${over ? " is-over" : ""}"${tip}>${p.name} ≤ ${p.limit} · ${
      over ? `超出 ${n - p.limit} 张` : "够用"
    }</span>`;
  });
  return `<span class="split-limits-label">${label}</span>${chips.join("")}`;
}

/** 只提示本次受影响的平台。单独选过图的目标按平台稿检查，原稿变动后需要重新核对。 */
export function photoLimitSummary(images, ids, edits) {
  if (!ids.length) return "尚未选择推送平台";
  const notes = [];
  let adjusted = false;
  for (const { id, name, limit } of PLATFORM_IMAGE_LIMITS) {
    if (!ids.includes(id)) continue;
    const edit = edits[id];
    if (edit?.imageIds) {
      adjusted = true;
      if (edit.sourceIds.length !== images.length || images.some((img, i) => img.id !== edit.sourceIds[i]) || edit.imageIds.length > limit) {
        notes.push(`${name}需复核选图`);
      }
    } else if (images.length > limit) notes.push(`${name}只带前 ${limit} 张`);
  }
  if (ids.includes("reddit")) notes.push("Reddit 仅推送文字");
  if (notes.length) return `<span class="split-limit is-over">${notes.join(" · ")}</span>`;
  if (adjusted) return "已按平台选图，张数未超限";
  const target = ids.length === 1 ? PLATFORM_IMAGE_LIMITS.find(p => p.id === ids[0])?.name : null;
  return `${target || "所选平台"}可带上全部 ${images.length} 张图`;
}

function newPhotoId() {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function newImageId(index = 0) {
  return `img_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 6)}`;
}

function photoTitle(title) {
  return (title && String(title).trim()) || "未命名图文";
}

function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/**
 * 把一张图（Blob 或 dataURL）整理成 photo.js 的图片对象
 * @param {Blob|string} source
 * @param {{ filename?: string, width?: number, height?: number, index?: number }} [meta]
 * @returns {Promise<{id, filename, dataUrl, width, height}>}
 */
export async function makePhotoImage(source, meta = {}) {
  const dataUrl = typeof source === "string" ? source : await readAsDataUrl(source);
  let width = Number(meta.width) || 0;
  let height = Number(meta.height) || 0;
  if (!width || !height) {
    try {
      const img = await loadImage(dataUrl);
      width = img.naturalWidth;
      height = img.naturalHeight;
    } catch (e) {
      /* 读不出尺寸就留 0，photo.js 也是这么处理的 */
    }
  }
  const isPng = /^data:image\/png/i.test(dataUrl);
  const base = String(meta.filename || "card").replace(/\.[a-z0-9]+$/i, "") || "card";
  return {
    id: newImageId(meta.index || 0),
    filename: base + (isPng ? ".png" : ".jpg"),
    dataUrl,
    width,
    height
  };
}

/** 侧栏 / 首页用的小封面，和 photo.js 的 makeCover 一致 */
async function makeCover(images) {
  const first = images[0];
  if (!first || !first.dataUrl) return null;
  try {
    const img = await loadImage(first.dataUrl);
    const w = 180;
    const h = Math.round((img.naturalHeight / img.naturalWidth) * w) || 240;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = Math.min(320, h);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch (e) {
    return null;
  }
}

function notifyCreated(id) {
  // 注意：不能带 articles 字段，长文编辑器收到 created + articles 会把它当成长文列表；
  // 也不再带整份列表，图文页收到后自己从库里重读
  notifyPhotoChange("created", id);
}

/**
 * 新建一篇图文草稿
 * @param {{ title?: string, body?: string, images?: Array<{id?, filename?, dataUrl, width?, height?, blob?}> }} data
 *   images 里的元素：photo.js 的图片对象；也接受 { blob } 或只有 dataUrl 的对象，会自动补齐字段
 * @returns {Promise<string>} 新图文的 id
 */
export async function createPhotoDoc({ title = "", body = "", images = [] } = {}) {
  const id = newPhotoId();
  const now = Date.now();

  const list = [];
  const picked = (images || []).filter(Boolean).slice(0, PHOTO_IMAGE_LIMIT);
  for (let i = 0; i < picked.length; i += 1) {
    const img = picked[i];
    if (img.dataUrl && img.id && img.filename) {
      list.push({
        id: img.id,
        filename: img.filename,
        dataUrl: img.dataUrl,
        width: Number(img.width) || 0,
        height: Number(img.height) || 0
      });
      continue;
    }
    const src = img.dataUrl || img.blob || (img instanceof Blob ? img : null);
    if (!src) continue;
    list.push(await makePhotoImage(src, { filename: img.filename, width: img.width, height: img.height, index: i }));
  }

  await saveDoc({ title: String(title || ""), body: String(body || ""), updatedAt: now }, PHOTO_PREFIX + id);
  if (list.length) await saveDoc(list, IMAGES_PREFIX + id);

  const cover = await makeCover(list);
  // 同一个事务里读最新索引、只加这一条（photo-index.js），别的窗口刚改过也不会被覆盖
  await upsertPhotoEntry({ id, title: photoTitle(title), updatedAt: now, count: list.length, cover }, { front: true });
  notifyCreated(id);
  return id;
}

/** 图文页地址：photo.html 启动时认 ?doc=<id>，直接选中这篇 */
export function photoDocUrl(id) {
  const url = new URL("./photo.html", import.meta.url);
  if (id) url.searchParams.set("doc", id);
  return url.href;
}

/** 在新标签页打开某篇图文，不跳走当前页 */
export function openPhotoDoc(id) {
  const url = photoDocUrl(id);
  let win = null;
  try {
    win = window.open(url, "_blank");
  } catch (e) {
    win = null;
  }
  if (win) return true;
  // 异步保存后再开窗口，可能已经过了用户手势的有效期而被拦；扩展页可以直接开标签
  try {
    if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url });
      return true;
    }
  } catch (e) {
    /* 忽略 */
  }
  return false;
}
