/**
 * 墨川 inkstream — 内容形态（长文 / 图文 / 视频 / 帖子）
 *
 * 素材库列表、详情、首页「最近」都显示同一篇内容的形态，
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
  const kind = it.kind || (it.videoCount && !it.imageCount ? "video" : it.imageCount ? "gallery" : "article");
  return { kind, label: KIND_LABEL[kind] || "内容" };
}
