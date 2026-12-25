/** 商店版单篇采集。只读取用户指定的可见页面，不从接口、页面脚本或网络日志补全。 */
import { readVisiblePost } from "./visible-post.js";
import { allowedMedia, collectableInfo, matchesPost, sourceLink } from "./single-sites.js";
import { saveSinglePost } from "./collect-db.js";
import { MAX_VIDEO_BYTES } from "./media-limits.js";
export { collectableInfo };

const MB = 1024 * 1024;
const images = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };
const videos = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" };

/** 仅接受页面直接给出的受支持媒体，不带登录凭据，不跟随跳转。 */
async function readAsset(url, video, limit, signal) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, 25000);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const response = await fetch(url, {
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: controller.signal
    });
    const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const formats = video ? videos : images;
    if (response.status !== 200 || !Object.hasOwn(formats, mime) || Number(response.headers.get("content-length")) > limit) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
    if (!size) return null;
    const id = (video ? "cv_" : "ci_") + crypto.randomUUID();
    return { id, filename: `${id}.${formats[mime]}`, blob: new Blob(chunks, { type: mime }), mime, size };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    stop();
  }
}

async function makeCover(asset) {
  if (!asset) return "";
  try {
    const bmp = await createImageBitmap(asset.blob);
    asset.width = bmp.width;
    asset.height = bmp.height;
    const canvas = new OffscreenCanvas(180, Math.min(320, Math.max(1, Math.round(180 * bmp.height / bmp.width))));
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const cover = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
    return `data:image/jpeg;base64,${btoa(String.fromCharCode(...new Uint8Array(await cover.arrayBuffer())))}`;
  } catch {
    return "";
  }
}

export async function collectMedia(site, post, { signal, onProgress }) {
  const result = { images: [], videos: [], notes: [] };
  const seen = new Set();
  let remaining = MAX_VIDEO_BYTES;
  for (const type of ["images", "videos"]) {
    const video = type === "videos";
    const list = post[type] || [];
    const limit = video ? 1 : 18;
    for (const { url } of list.slice(0, limit)) {
      if (signal?.aborted) throw new Error("已停止");
      if (!allowedMedia(site, url) || seen.has(url) || !remaining) continue;
      seen.add(url);
      onProgress({ step: type, label: video ? "保存视频" : "保存配图", ratio: video ? 0.85 : 0.4 + result.images.length * 0.02 });
      const asset = await readAsset(url, video, Math.min(remaining, video ? MAX_VIDEO_BYTES : 10 * MB), signal).catch(() => null);
      if (asset) {
        remaining -= asset.size;
        result[type].push(asset);
      }
    }
    if (result[type].length < list.length) result.notes.push(video ? "部分视频受限、过大或不支持直接保存，请回原帖查看" : "部分配图未能保存，请回原帖查看");
  }
  if (!post.images?.length && !post.videos?.length) result.notes.push("没有找到可直接保存的图片或视频，请回原帖查看");
  return result;
}

async function waitForPost(id, signal) {
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    if (signal?.aborted) throw new Error("已停止");
    const tab = await chrome.tabs.get(id);
    if (tab.status === "complete" && !tab.pendingUrl) return tab;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("页面加载超时，请打开帖子后再试");
}

export async function collectUrl(url, { tabId, includeMedia = false, signal, onProgress = () => {} } = {}) {
  const info = collectableInfo(url);
  if (!info.collectable) return { ok: false, error: info.reason };
  let ownedTab;
  try {
    const platform = info.platform.id;
    let tab = tabId ? await chrome.tabs.get(tabId).catch(() => null) : null;
    if (signal?.aborted) throw new Error("已停止");
    if (!tab || !matchesPost(url, tab.url) || info.short) {
      tab = await chrome.tabs.create({ url, active: false });
      ownedTab = tab.id;
      await chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
    }
    const ready = await waitForPost(tab.id, signal);
    if (!matchesPost(url, ready.url)) throw new Error("没有打开指定帖子，请确认能正常查看后，在该帖详情页点「采集本页」");
    if (signal?.aborted) throw new Error("已停止");
    onProgress({ step: "read", label: "读取可见内容", ratio: 0.25 });
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, world: "ISOLATED", func: readVisiblePost,
      args: [platform, ready.url, includeMedia === true]
    });
    const post = frame?.result;
    if (!post?.ok) return { ok: false, error: post?.error || "没有读到这条帖子的可见内容", needLogin: !!post?.needLogin };
    if (signal?.aborted) throw new Error("已停止");
    const media = includeMedia === true ? await collectMedia(platform, post, { signal, onProgress }) : { images: [], videos: [], notes: [] };
    const text = String(post.text || "").trim();
    const record = {
      id: "c_" + crypto.randomUUID(), platform, platformLabel: info.label,
      title: post.title || text.slice(0, 60) || `${info.label}帖子`, author: post.author || "", text,
      url: sourceLink(ready.url), collectedAt: Date.now(), notes: media.notes, cover: await makeCover(media.images[0])
    };
    if (signal?.aborted) throw new Error("已停止");
    onProgress({ step: "save", label: "写入素材库", ratio: 0.98 });
    const saved = await saveSinglePost(record, media, signal);
    return { ok: true, ...saved, recordId: saved.record.id };
  } catch (error) {
    return { ok: false, error: error.message || "保存失败，请在原帖页面重试" };
  } finally {
    if (ownedTab != null) await chrome.tabs.remove(ownedTab).catch(() => {});
  }
}
