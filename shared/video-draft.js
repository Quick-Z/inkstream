/**
 * 墨川 — 视频发布：草稿存储与视频文件传输（视频页、素材库、后台共用）
 *
 * 草稿只有一份（第一版）：video-draft 存标题、正文、文件信息，视频本身单独存 video-draft-file（Blob）。
 * 分开存是为了改标题时不用把几百 MB 的视频再写一遍。
 *
 * 视频怎么到平台页面里：扩展消息只能传文字（上限 64MB），所以后台把视频切成 8MB 一块、
 * 转成 base64 一块块发给页面里的中继（content/bridge.js），中继拼回文件，再随推送指令交给页面脚本。
 */

import { getDoc, putDoc, delDoc } from "./collect-db.js";

export const VIDEO_DRAFT_KEY = "video-draft";
export const VIDEO_FILE_KEY = "video-draft-file";

/** 一次最多推多大的视频：浏览器要在内存里拼一份完整文件，太大会卡死标签页 */
export const VIDEO_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** 每块 8MB：base64 后约 11MB，离扩展消息 64MB 的上限还很远 */
export const VIDEO_CHUNK_BYTES = 8 * 1024 * 1024;

/** 视频发布的六个平台：推送 id、名字、标题上限、正文上限、说明 */
export const VIDEO_PLATFORMS = [
  { id: "xhs_video", name: "小红书", title: 20, body: 1000, desc: "视频笔记，填好标题和正文后存进草稿箱" },
  { id: "wechat_video", name: "公众号视频", title: 64, body: 120, desc: "视频消息，上传后填标题和介绍，保存草稿" },
  { id: "douyin_video", name: "抖音", title: 30, body: 1000, desc: "上传视频、填标题和简介；能暂存就暂存，否则停在发布前" },
  { id: "tiktok_video", name: "TikTok", title: 0, body: 4000, desc: "上传视频、填描述，存进 TikTok 草稿" },
  { id: "instagram_video", name: "Instagram Reels", title: 0, body: 2200, desc: "以 Reels 上传、填配文，停在分享前（网页版没有草稿箱）" },
  { id: "youtube_video", name: "YouTube", title: 100, body: 5000, desc: "上传到 YouTube 工作室，填标题和说明，自动存成草稿" }
];

export const VIDEO_PLATFORM_IDS = VIDEO_PLATFORMS.map((p) => p.id);

export async function loadVideoDraft() {
  const draft = await getDoc(VIDEO_DRAFT_KEY);
  return draft && typeof draft === "object" ? draft : null;
}

export async function saveVideoDraftMeta(meta) {
  const prev = (await loadVideoDraft()) || {};
  const next = { ...prev, ...meta, updatedAt: Date.now() };
  await putDoc(VIDEO_DRAFT_KEY, next);
  return next;
}

/** 换视频：文件和文件信息一起写 */
export async function saveVideoDraftFile(blob, name) {
  await putDoc(VIDEO_FILE_KEY, blob);
  return saveVideoDraftMeta({
    file: { name: String(name || "video.mp4").slice(0, 200), type: blob.type || "video/mp4", size: blob.size }
  });
}

export async function loadVideoDraftFile() {
  const blob = await getDoc(VIDEO_FILE_KEY);
  return blob instanceof Blob ? blob : null;
}

export async function clearVideoDraft() {
  await delDoc(VIDEO_FILE_KEY);
  await delDoc(VIDEO_DRAFT_KEY);
}

/** 文件名后缀 → MIME（素材库里有的视频没记类型） */
export function videoMimeFor(name, fallback = "video/mp4") {
  const ext = String(name || "").toLowerCase().split(".").pop();
  return { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", avi: "video/x-msvideo" }[ext] || fallback;
}

/** 切块：[{ index, start, end }]，end 不含 */
export function chunkRanges(size, chunk = VIDEO_CHUNK_BYTES) {
  const out = [];
  const n = Math.max(1, Math.ceil(size / chunk));
  for (let i = 0; i < n; i++) out.push({ index: i, start: i * chunk, end: Math.min(size, (i + 1) * chunk) });
  return out;
}

/** Uint8Array → base64（分段拼，避免一次塞太多参数给 fromCharCode） */
export function bytesToBase64(bytes) {
  let s = "";
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
  }
  return btoa(s);
}

export function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
