/** 三个推送面板共用的平台内容。原稿、平台差异、固定文案和长度限制按这个顺序处理。 */
import { readPlatformEdits } from "../shared/platform-edits.js";
import { titleLimit, NO_TITLE_FIELD } from "../shared/title-limits.js";
import { wrapText } from "../shared/body-wrap.js";
import { escapeHtml } from "../shared/text.js";
import { VIDEO_PLATFORMS } from "../shared/video-draft.js";
import { clipCombined, composedText, photoClipPlan, PHOTO_CLIP_LIMITS, PHOTO_BODY_LIMIT, xWeightedLength } from "./photo-clip.js";

export function platformLimits(moduleKey, id) {
  if (moduleKey === "video") {
    const video = VIDEO_PLATFORMS.find(p => p.id === id);
    return { title: video?.title || null, body: video?.body, combined: video?.title === 0 };
  }
  if (moduleKey === "photo") {
    const rule = PHOTO_CLIP_LIMITS[id] || {};
    return { title: titleLimit(id), body: rule.text || rule.body || PHOTO_BODY_LIMIT,
      combined: NO_TITLE_FIELD.has(id), images: rule.images || 0 };
  }
  return id === "reddit" ? { title: titleLimit(id), body: 40000 } : { title: titleLimit(id) };
}

// Reddit 只粘贴排版后的文字段落。已去掉的图片、Markdown 标记和图片编号都不占正文字数。
function redditArticle(built, limit) {
  const segments = [];
  let count = 0;
  for (const part of built.segments) {
    if (part.type !== "html") continue;
    const text = part.text.trim();
    const available = limit - count;
    count += [...text].length;
    if (!text || available <= 0) continue;
    if (count <= limit) segments.push({ ...part, html: part.html.replace(/<img\b[^>]*>/gi, "") });
    else {
      const kept = [...text].slice(0, available).join("");
      segments.push({ text: kept, type: "html", html: `<p>${escapeHtml(kept)}</p>` });
    }
  }
  return { count, segments, skippedImages: built.usedImages.length };
}

function sameIds(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// B 站标题的 maxlength 和简介计数都按 UTF-16 长度计算，表情可能占两格。
export function platformFieldLength(value, id) {
  return id === "bilibili_video" ? value.length : [...value].length;
}

/** 只覆盖实际调整的字段。用户改过图片顺序或选图后，按稳定 ID 追踪选中的图片。 */
export function platformPlan(source, id, edit = {}, wrap = null) {
  const { moduleKey, images = [] } = source;
  const shortTitle = String(source.shortTitle || "").trim();
  const shortText = String(source.shortText || "").trim();
  const limits = platformLimits(moduleKey, id);
  const issues = [];
  const blocks = [];
  const rawTitle = String(source.title || "").trim();
  const originalTitle = rawTitle || (limits.combined ? "" : source.fallbackTitle || "");
  const editedText = edit.title != null || edit.body != null;
  const lengthOf = value => platformFieldLength(value, id);
  const useShortTitle = edit.title == null && limits.title && lengthOf(originalTitle) > limits.title && shortTitle;
  let title = (edit.title ?? (useShortTitle || originalTitle)).trim();
  const body = edit.body ?? source.body ?? "";
  let text = wrapText(moduleKey === "article" ? body : body.trim(), wrap);
  let selected = images;
  let clip = null;
  let usingShortText = false;
  if (moduleKey === "photo") {
    if (edit.imageIds && limits.images) {
      const byId = new Map(images.map(img => [img.id, img]));
      selected = edit.imageIds.map(key => byId.get(key)).filter(Boolean);
      if (selected.length !== edit.imageIds.length || !sameIds(images.map(img => img.id), edit.sourceIds || [])) {
        blocks.push("原稿图片已变动，请打开「单独调整」复核选图并保存。");
      }
    }
    if (limits.images && !selected.length) blocks.push("至少选一张图片。");
    if (limits.images && (selected.some(img => !img.id) || new Set(selected.map(img => img.id)).size !== selected.length)) {
      blocks.push("图片编号缺失或重复，请在原稿里重新添加图片。");
    }
    if (edit.imageIds && selected.length > limits.images) blocks.push(`最多选 ${limits.images} 张图片。`);
    clip = photoClipPlan(id, { title, body, wrap, imageCount: selected.length, shortText: editedText ? "" : shortText });
    if (id === "x" && !editedText && clip?.textOver && shortText) {
      title = "";
      text = wrapText(shortText, wrap);
      usingShortText = true;
    }
    if (limits.images && selected.length > limits.images) issues.push(`只会带前 ${limits.images} 张图，可自行选图`);
    if (!title && !text.trim() && id === "juejin_pin") blocks.push("请填写标题或正文。");
  }
  if (id === "reddit" && !title) blocks.push("Reddit 需要标题。");
  if (moduleKey === "article" && !body.trim()) blocks.push("长文正文不能为空。");
  if (moduleKey === "article" && source.checkArticle) {
    const reason = source.checkArticle(text, id, edit);
    if (reason) blocks.push(reason);
  }
  if (edit.title != null && !limits.combined && !title && id !== "reddit") blocks.push("请填写该平台的标题，或恢复跟随原稿。");
  const titleLength = lengthOf(title);
  const titleCut = limits.title && titleLength > limits.title;
  if (titleCut) issues.push(`标题超出 ${titleLength - limits.title} 字`);
  const full = limits.combined ? composedText(title, text) : text;
  const article = moduleKey === "article" && id === "reddit" && source.buildArticle
    ? redditArticle(source.buildArticle(text), limits.body) : null;
  // X、Instagram、沸点和短视频配文按合并值截断，其余按正文截断。
  const count = article?.count ?? (id === "x" ? xWeightedLength(full) : limits.combined && id !== "facebook" ? full.length : lengthOf(text));
  const over = limits.body && count > limits.body;
  const clipField = (value, limit) => id === "bilibili_video" ? clipCombined(value, limit) : [...value].slice(0, limit).join("");
  let finalTitle = titleCut ? clipField(title, limits.title) : title;
  let finalBody = text;
  if (over) {
    issues.push(`${id === "x" ? "X 加权计数" : limits.combined && id !== "facebook" ? "合计" : "正文"} ${count} / ${limits.body}，超出部分会截断`);
    if (limits.combined && id !== "facebook") {
      finalTitle = "";
      finalBody = clipCombined(full, limits.body, id === "x");
    } else if (!article) finalBody = clipField(text, limits.body);
  }
  return {
    id, limits, editedText, usingShortText, usingShortTitle: !!useShortTitle, titleCut: !!titleCut, titleLength, clip, title, text, count, issues, blocks, edit,
    article, finalTitle, finalBody, previewText: limits.combined ? composedText(finalTitle, finalBody) : finalBody,
    images: moduleKey === "photo" ? selected.slice(0, limits.images) : selected
  };
}

export function savedPlan(source, id, wrap) {
  const edits = source.edits ?? readPlatformEdits(source.moduleKey, source.docId);
  return platformPlan(source, id, edits[id], wrap);
}

/** 共用图片只打包一份，平台稿里只放有序编号。 */
export function mediaVariants(payload, variants, plans) {
  const out = { ...variants };
  for (const plan of plans) {
    if (plan.blocks.length) throw new Error(plan.blocks[0]);
    const patch = { ...out[plan.id] };
    if (plan.finalTitle !== payload.title) patch.title = plan.finalTitle;
    else delete patch.title;
    if (plan.finalBody !== payload.body) patch.body = plan.finalBody;
    if (payload.kind === "photo") {
      const ids = plan.images.map(img => img.id);
      if (!sameIds(ids, payload.images.map(img => img.id))) patch.imageIds = ids;
      if (plan.id === "reddit") patch.skippedImages = plan.clip?.skippedImages || payload.images.length;
    }
    if (Object.keys(patch).length) out[plan.id] = patch;
    else delete out[plan.id];
  }
  return Object.keys(out).length ? out : null;
}
