/**
 * 墨川 — 导出为 zip
 *
 * 长文和图文都用「一个文件夹」的形式打包：
 *   文章名/
 *     文章名.md
 *     01.png  02.jpg  03.webp …
 *
 * Markdown 里的图片引用会被改写成 01.png 这样的相对路径，
 * 所以解压出来直接就是一个能用的本地文章（Typora / Obsidian 都能打开）。
 */

import { makeZip } from "../shared/zip.js";
import { untitledLabel } from "../shared/text.js";

const MIME_EXT = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
  "image/heic": ".heic"
};

/** 文件夹 / 文件名：去掉系统不允许的字符，留中文 */
export function safeFileName(text, fallback = untitledLabel("article")) {
  const name = String(text || "")
    .replace(/[\\/:*?"<>|\n\r\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 60)
    .trim();
  return name || fallback;
}

function mimeOf(asset) {
  const raw = String((asset && asset.dataUrl) || "");
  const hit = /^data:([^;,]+)/i.exec(raw);
  return hit ? hit[1].toLowerCase() : "";
}

function extOf(asset) {
  const byMime = MIME_EXT[mimeOf(asset)];
  if (byMime) return byMime;
  const hit = /\.([a-z0-9]{2,5})$/i.exec(String((asset && asset.filename) || ""));
  if (hit) {
    const ext = "." + hit[1].toLowerCase();
    if (ext !== ".jpeg") return ext;
    return ".jpg";
  }
  return ".jpg";
}

/** dataURL → Blob（不用 fetch，避免扩展页里被 CSP 拦） */
export function dataUrlToBlob(dataUrl) {
  const raw = String(dataUrl || "");
  const comma = raw.indexOf(",");
  if (comma < 0) throw new Error("图片数据不完整");
  const head = raw.slice(0, comma);
  const mime = (/^data:([^;,]+)/i.exec(head) || [])[1] || "application/octet-stream";
  const body = raw.slice(comma + 1);
  if (!/;base64/i.test(head)) {
    return new Blob([decodeURIComponent(body)], { type: mime });
  }
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** 图片按 01、02 … 顺序命名，返回条目 + id→文件名 的映射 */
function buildImageEntries(images) {
  const entries = [];
  const nameById = new Map();
  let n = 0;
  for (const img of images || []) {
    if (!img) continue;
    let blob;
    try {
      blob = dataUrlToBlob(img.dataUrl);
    } catch (e) {
      continue;
    }
    n += 1;
    const name = `${String(n).padStart(2, "0")}${extOf(img)}`;
    entries.push({ name, blob });
    if (img.id) nameById.set(img.id, name);
  }
  return { entries, nameById, count: n };
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function normalizeBody(text) {
  return String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/^\n+/, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n+$/, "");
}

/** 正文第一行已经是 # 标题 时不再插一个，避免出现两个大标题 */
function withTitleHeading(title, markdown) {
  const t = String(title || "").trim();
  const body = normalizeBody(markdown);
  if (!t) return body;
  const firstLine = (body.split("\n").find((line) => line.trim()) || "").trim();
  if (/^#{1,6}\s+\S/.test(firstLine)) return body;
  return `${`# ${t}`}\n\n${body}`.trim();
}

/**
 * 长文导出。
 * 顺序 = 图片在正文里出现的顺序，正文没引用到的排在后面。
 */
export async function exportArticleZip({ title, markdown, images, theme = "ink" } = {}) {
  // pipeline 依赖页面里的 markdown-it，图文页没有，所以按需加载
  const { scanImages } = await import("./pipeline.js");
  const scanned = scanImages(markdown || "", images || []);

  const usedIds = new Set(scanned.usedImages.map((img) => img.id));
  const ordered = [
    ...scanned.usedImages,
    ...(images || []).filter((img) => img && !usedIds.has(img.id))
  ];

  const { entries, nameById, count } = buildImageEntries(ordered);
  // 图注（P1-9）是图片的 title：`![alt](inkstream-img:id "图注")`，换成文件名时原样保留
  const body = scanned.markdown.replace(
    /!\[([^\]]*)\]\(\s*inkstream-img:([^\s)]+)(\s+"(?:[^"\\\n]|\\.)*")?\s*\)/g,
    (whole, alt, id, title) => {
      const name = nameById.get(id);
      return name ? `![${alt}](${name}${title || ""})` : whole;
    }
  );

  const folder = safeFileName(title, untitledLabel("article"));
  const md = withTitleHeading(title, body);
  const zipEntries = [{ name: `${folder}/${folder}.md`, data: md }, ...entries.map((e) => ({ name: `${folder}/${e.name}`, blob: e.blob }))];

  const zip = await makeZip(zipEntries);
  downloadBlob(zip, `${folder}.zip`);
  return { folder, count: zipEntries.length, images: count };
}

/** 图文导出：标题 + 正文 + 按顺序排好的图片 */
export async function exportPhotoZip({ title, body, images } = {}) {
  const { entries, count } = buildImageEntries(images || []);
  const folder = safeFileName(title, "未命名图文");

  const paragraphs = [withTitleHeading(title, body)];
  entries.forEach((entry) => {
    paragraphs.push(`![](${entry.name})`);
  });
  const md = paragraphs.filter((part) => part !== "").join("\n\n") + "\n";

  const zipEntries = [{ name: `${folder}/${folder}.md`, data: md }, ...entries.map((e) => ({ name: `${folder}/${e.name}`, blob: e.blob }))];
  const zip = await makeZip(zipEntries);
  downloadBlob(zip, `${folder}.zip`);
  return { folder, count: zipEntries.length, images: count };
}
