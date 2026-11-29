/** 墨川 inkstream — 文本清理 */

/**
 * 小红书网页版把话题渲染成 `#话题[话题]#`，直接发布时平台认不出这个标签。
 * 这里还原成标准的 `#话题`，并把连在一起的话题用空格分开。
 *
 * 只处理话题标记和多余空白，不动行尾的双空格（Markdown 的换行语法）。
 */
export function normalizeXhsTags(text) {
  let out = String(text || "");

  if (out.includes("[话题]")) {
    // #话题[话题]#  →  #话题
    out = out.replace(/#([^#\n]{1,60}?)\[话题\]#/g, (m, name) => `#${name.trim()} `);
    // 没带 # 的漏网标记（极少见）
    out = out.replace(/([^\s#])\[话题\]#/g, "$1 ");
  }

  out = out.replace(/[ \t]{2,}(?=\S)/g, " ");
  out = out.replace(/#[ \t]+#/g, "# #");
  // 小红书有时会在末尾多留一个孤零零的 #
  out = out.replace(/(^|\s)#[ \t]*$/gm, "$1");
  // 只清掉空行里的空白，不碰行尾
  out = out.replace(/\n[ \t]+\n/g, "\n\n");

  return out.replace(/[ \t]+$/, "").trim();
}
