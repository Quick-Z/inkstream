/**
 * 墨川 inkstream — 从别的页面新建一篇图文（卡片、系列封面、长文拆卡共用）
 *
 * 存储格式照搬 photo.js 的 createPhoto / collect.js 的 toPhoto：
 *   photo:<id>         { title, body, updatedAt }
 *   photo-images:<id>  [{ id, filename, dataUrl, width, height }]（顺序即发布顺序，第一张是封面）
 *   photo-index        [{ id, title, updatedAt, count, cover }]（read-merge-write，不整份覆盖）
 *
 * 打开用新标签页（window.open，被拦就退回 chrome.tabs.create），当前编辑器页不跳走。
 * v1 只新建、不追加到已打开的图文：photo.js 的同步频道只处理 wiped，
 * 往一篇开着的图文里塞图，那边下次保存会用内存里的旧 images 把新图覆盖掉。
 */

import { loadDoc, saveDoc } from "./store.js";

const PHOTO_PREFIX = "photo:";
const IMAGES_PREFIX = "photo-images:";
const INDEX_KEY = "photo-index";

/** 与 photo.js 的 LIMIT.images 一致（小红书 18 张） */
export const PHOTO_IMAGE_LIMIT = 18;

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

/** 侧栏 / 主页用的小封面，和 photo.js 的 makeCover 一致 */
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

function notifyCreated(id, photos) {
  try {
    const channel = new BroadcastChannel("inkstream:sync");
    // 注意：不能带 articles 字段，长文编辑器收到 created + articles 会把它当成长文列表
    channel.postMessage({ type: "created", kind: "photo", id, photos });
    setTimeout(() => channel.close(), 1000);
  } catch (e) {
    /* 没有 BroadcastChannel 就靠各页面 focus 时自己刷新 */
  }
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
  // read-merge-write：别的窗口可能刚改过索引
  const index = (await loadDoc(INDEX_KEY).catch(() => null)) || [];
  const next = [
    { id, title: photoTitle(title), updatedAt: now, count: list.length, cover },
    ...index.filter((p) => p && p.id !== id)
  ];
  await saveDoc(next, INDEX_KEY);
  notifyCreated(id, next);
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
