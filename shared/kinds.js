/**
 * 墨川 — 内容形态（长文 / 图文 / 视频 / 帖子）
 *
 * 采集库列表、详情、首页「最近」都显示同一篇内容的形态，
 * 口径只能有一份：以前散在 collect.js 里，首页再抄一遍就会两处对不上。
 */

export const KIND_LABEL = {
  article: "长文",
  gallery: "图文",
  video: "视频",
  post: "帖子"
};

/**
 * 帖子形态：采集时记在 kind 里，老记录没有就从媒体数量反推。
 * 列表和详情都走这一个口径，同一篇不会两处显示成不同类型。
 */
export function kindOf(it) {
  // 旧记录的图片可能只是视频封面。仅在没有明确类型时，优先按视频数量判断。
  const kind = it.kind || (it.videoCount ? "video" : it.imageCount ? "gallery" : "article");
  return { kind, label: KIND_LABEL[kind] || "内容" };
}

/** 素材库和首页「最近使用」共用的入口插画、类型提示和媒体数量。 */
export function collectionMeta(it) {
  const { kind, label } = kindOf(it);
  // 普通帖子按所含媒体选插画，保留明确标为长文的内容。
  let entry = "long";
  let kindLabel = label;
  if (kind === "video" || (kind === "post" && it.videoCount)) {
    entry = "video";
    if (kind === "post") kindLabel = "视频帖";
  } else if (kind === "gallery" || (kind === "post" && it.imageCount)) {
    entry = "photo";
    if (kind === "post") kindLabel = "图片帖";
  }
  const bits = [];
  // 视频的单张封面不单列为配图，多段视频才显示数量。
  const coverOnly = entry === "video" && it.videoCount > 0 && it.imageCount === 1;
  if (it.imageCount && !coverOnly) bits.push(`${it.imageCount} 张图`);
  if (it.videoCount > 1) bits.push(`${it.videoCount} 个视频`);
  return { entry, kindLabel, bits };
}
