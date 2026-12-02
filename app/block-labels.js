/**
 * 墨川 — 块类型与块操作的统一叫法（UI-53，术语见 docs/UI-SPEC.md §5）
 *
 * 斜杠菜单、块菜单「转换成」、选中浮条、快捷键面板、设置页「编辑器语法」都从这里取名字，
 * 不再各写一套（以前斜杠菜单叫「文本 / 项目符号列表 / 待办事项 / 代码」，浮条叫「正文 / 无序列表 / 待办 / 代码」）。
 * 旧叫法留作搜索别名：用户照旧输入「/文本」「/待办事项」也能搜到。
 *
 * key 和 slash.js 的 SLASH_ITEMS[].key、block-ops.js 的块类型（blockKind）同一套：
 *   text / h1–h6 / ul / ol / todo / quote / callout / code / table / hr / image / toc / link / other
 *
 * 用法：
 *   import { KIND_LABEL, kindLabel, kindAliases, BLOCK_ACTION_LABEL } from "./block-labels.js";
 *   item.label = kindLabel(item.key);                                  // 「正文」
 *   item.aliases = [...item.aliases, ...kindAliases(item.key)];        // 加上「文本」「段落」
 *   btn.textContent = BLOCK_ACTION_LABEL.duplicate;                    // 「创建副本」
 */

/** 块类型的规范名字 */
export const KIND_LABEL = Object.freeze({
  text: "正文",
  h1: "标题 1",
  h2: "标题 2",
  h3: "标题 3",
  h4: "标题 4",
  h5: "标题 5",
  h6: "标题 6",
  ul: "无序列表",
  ol: "有序列表",
  todo: "待办",
  quote: "引用",
  callout: "提示框",
  code: "代码块",
  table: "表格",
  // 全仓库（slash.js、settings-syntax.js、注释）一直写「分隔线」，「分割线」留作别名
  hr: "分隔线",
  image: "图片",
  toc: "目录",
  link: "链接",
  other: "其他"
});

/**
 * 旧叫法 / 常见说法（只放中文名字；拼音、英文别名仍由 slash.js 自己维护）。
 * 搜索时和规范名一起匹配，界面上不显示。
 */
const OLD_NAMES = Object.freeze({
  text: ["文本", "段落", "纯文本"],
  h1: ["一级标题", "大标题"],
  h2: ["二级标题"],
  h3: ["三级标题", "小标题"],
  h4: ["四级标题"],
  h5: ["五级标题"],
  h6: ["六级标题"],
  ul: ["项目符号列表", "列表"],
  ol: ["编号列表", "数字列表", "列表"],
  todo: ["待办事项", "待办清单", "任务", "复选框"],
  quote: ["引述"],
  callout: ["提示", "注意", "说明"],
  code: ["代码"],
  table: [],
  hr: ["分割线", "横线"],
  image: ["照片", "图像", "插图"],
  toc: ["目錄", "大纲", "提纲"],
  link: ["超链接", "网址"],
  other: []
});

/**
 * 块类型的显示名；不认识的 key 原样返回（别让界面出现 undefined）。
 * @param {string} kind
 * @returns {string}
 */
export function kindLabel(kind) {
  return KIND_LABEL[kind] || String(kind == null ? "" : kind);
}

/**
 * 某个块类型的旧名字 / 别名（中文），给搜索用；不含规范名本身。
 * @param {string} kind
 * @returns {string[]} 新数组，调用方可以随便改
 */
export function kindAliases(kind) {
  const label = KIND_LABEL[kind];
  return (OLD_NAMES[kind] || []).filter((name) => name !== label);
}

/**
 * 块操作的统一叫法（UI-53 / §5 术语「复制」）：
 * 「复制」只指写进剪贴板；在原地多一份叫「创建副本」。
 */
export const BLOCK_ACTION_LABEL = Object.freeze({
  turnInto: "转换成",
  duplicate: "创建副本",
  duplicateRow: "创建行副本",
  copy: "复制",
  copyMarkdown: "复制为 Markdown",
  moveUp: "上移",
  moveDown: "下移",
  delete: "删除",
  card: "出卡片"
});
