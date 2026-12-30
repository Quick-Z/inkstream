/**
 * 墨川 — 把素材转成长文 / 图文，或用多条素材整理本地提纲
 *
 * 只负责建文稿、写进索引、记下「这条素材转成过哪篇」，不开标签页、不弹提示；
 * 开页面和提示由调用方决定。
 */
import { saveDoc, updateDocs } from "./store.js";
import { getDefaultThemeId } from "./themes.js";
import { upsertPhotoEntry, notifyPhotoChange } from "./photo-index.js";
import { rememberConverted } from "./collect-library.js";
import { safeHttpUrl } from "./source-bar.js";
import { getDocsBatch, recordKey } from "../shared/collect-db.js";
import { PLATFORMS } from "../shared/platforms.js";
import { titleOr } from "../shared/text.js";

import { PHOTO_IMAGE_LIMIT } from "./photo-docs.js";

export const PHOTO_LIMIT = PHOTO_IMAGE_LIMIT;

export async function assetDataUrl(asset) {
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

function notifySync() {
  try {
    const ch = new BroadcastChannel("inkstream:sync");
    ch.postMessage({ type: "collect" });
    ch.close();
  } catch (e) {
    /* ignore */
  }
}

function sourceOf(record) {
  return { id: record.id, platform: record.platform, url: safeHttpUrl(record.url), author: record.author };
}

async function saveArticle(title, markdown, sources, images = []) {
  const now = Date.now();
  const id = "a" + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const doc = { title, markdown, theme: getDefaultThemeId(), updatedAt: now, convertedAt: now };
  const entry = { id, title, updatedAt: now, convertedAt: now };
  if (sources.length === 1) {
    doc.source = sources[0];
    entry.collectId = doc.source.id;
  } else doc.sources = sources;
  // 索引和新建的文稿一起提交。配额不足时重试不会留下同名副本。
  const keys = ["article-index", "article:" + id];
  if (images.length) keys.push("article-images:" + id);
  await updateDocs(keys, ([current]) => {
    const list = Array.isArray(current) ? current.filter((a) => a && a.id !== id) : [];
    return [[entry, ...list], doc, ...(images.length ? [images] : [])];
  });
  rememberConverted(sources.map((s) => s.id), "article", id, now);
  notifySync();
  return id;
}

/**
 * @param {object} record 素材
 * @param {Array} images 素材的图片
 * @returns {Promise<string>} 新长文的 id
 */
export async function createArticleFromRecord(record, images) {
  const mdImages = [];
  for (const img of images || []) {
    const dataUrl = await assetDataUrl(img);
    if (!dataUrl) continue;
    mdImages.push({ id: img.id, filename: img.filename, path: img.filename, dataUrl, srcUrl: img.srcUrl || "" });
  }
  // 采集结果里的图片通常已经以 inkstream-img:<id> 写进正文。个别平台正文里还是原图地址
  // （下载后没能替换、或只给了图片附件）：换成墨川本地图片引用，没出现的补到末尾，
  // 避免同步到公众号等长文平台时只剩文字。
  let markdown = String(record.markdown || "");
  for (const img of mdImages) {
    const ref = `inkstream-img:${img.id}`;
    if (markdown.includes(ref)) continue;
    if (img.srcUrl) markdown = markdown.split(`](${img.srcUrl})`).join(`](${ref})`);
    if (markdown.includes(ref)) continue;
    if (img.filename && markdown.includes(`](${img.filename})`)) continue;
    markdown = [markdown, `![](${ref})`].filter(Boolean).join("\n\n");
  }
  return saveArticle(record.title, markdown, [sourceOf(record)], mdImages);
}

// 采集来的文字按字面量写入，避免把原帖中的 Markdown 片段变成可加载的图片或伪造来源。
function literal(text) {
  return String(text || "").trim().replace(/[\\`*_[\]<>!#~|]/g, "\\$&");
}

/** 多选合成长文。按传入顺序每条一节，只取正文键，不打开或复制媒体。 */
export async function createOutlineFromRecords(ids, title) {
  const wanted = [...new Set(ids)];
  if (wanted.length < 2) throw new Error("请至少选择 2 条素材");
  const sources = [];
  const sections = [];
  // 分批释放封面、附件说明等提纲不需要的字段，避免大量素材同时驻留内存。
  for (let i = 0; i < wanted.length; i += 16) {
    const rows = await getDocsBatch(wanted.slice(i, i + 16).map(recordKey));
    for (const row of rows) {
      if (row?.id !== wanted[sources.length]) throw new Error("有素材已被删除，请重新选择");
      const source = sourceOf(row);
      sources.push(source);
      let text = String(row.text || "").trim();
      if (!text && row.markdown) {
        const { plainTextOf } = await import("./word-stats.js");
        text = plainTextOf(row.markdown).trim();
      }
      const heading = literal(titleOr(row.title, "collect").replace(/\s+/g, " "));
      const who = [PLATFORMS[row.platform]?.label, source.author].filter(Boolean).join(" · ");
      const url = source.url && `[原帖](<${source.url}>)`;
      const credit = [literal(who.replace(/\s+/g, " ")), url].filter(Boolean).join(" · ");
      sections.push([`## ${heading}`, literal(text), credit && `> 来源：${credit}`].filter(Boolean).join("\n\n"));
    }
  }
  return saveArticle(title.trim() || "素材提纲", sections.join("\n\n"), sources);
}

/**
 * @returns {Promise<{id: string, dropped: number}>} dropped：超过图文上限没放进去的张数
 */
export async function createPhotoFromRecord(record, images) {
  const now = Date.now();
  const id = "p" + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const list = images || [];
  const picked = [];
  for (const img of list.slice(0, PHOTO_LIMIT)) {
    const dataUrl = await assetDataUrl(img);
    if (!dataUrl) continue;
    picked.push({ id: img.id, filename: img.filename, dataUrl, width: img.width, height: img.height });
  }
  await saveDoc(
    {
      title: record.title,
      body: record.text || "",
      updatedAt: now,
      source: sourceOf(record),
      convertedAt: now
    },
    "photo:" + id
  );
  if (picked.length) await saveDoc(picked, "photo-images:" + id);

  // 同一事务里只加这一条，开着的图文页不会被覆盖
  await upsertPhotoEntry(
    { id, title: record.title, updatedAt: now, count: picked.length, cover: record.cover || null, collectId: record.id, convertedAt: now },
    { front: true }
  );
  rememberConverted(record.id, "photo", id, now);
  notifySync();
  notifyPhotoChange("created", id);
  return { id, dropped: Math.max(0, list.length - PHOTO_LIMIT) };
}
