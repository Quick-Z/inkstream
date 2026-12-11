/**
 * 墨川 — 斜杠菜单的条目与搜索
 *
 * 对照 Notion（中文版）的 / 菜单：
 *   - 没有搜索词：「建议」（常用的 3 项，按使用次数和最近使用加权，P2-1）+「基础块 / 媒体 / 行内 / 工具」分组，右侧灰字是行首快捷写法
 *   - 有搜索词：只有一组「搜索结果」，按匹配度排；后面再列一遍「· 转换成」（把当前块整个转换）
 *   - 「/转换」「/zhuanhuan」「/turn」：只列「转换成」；后面接类型名就地转换（「/转换 h2」，P2-1）
 * 搜索认中文名、英文名和常见缩写（/h1、/#、/todo、/to do…），另外认拼音，方便输入法拼字时就能筛。
 * 这里只放数据和匹配逻辑，块怎么变由长文编辑器（slash-bubble.js / rich-commands.js）负责。
 *
 * 块类型的名字统一从 block-labels.js 的 KIND_LABEL 取（UI-53：「正文 / 无序列表 / 待办 / 代码块」），
 * 旧名字（文本、项目符号列表、待办事项、代码…）由 kindAliases 补进 aliases，照样能搜到。
 * 快捷键提示一律经 keys.js 的 platformKey / keyFor（UI-52），Windows 上显示 Ctrl / Alt。
 *
 * 菜单键盘约定（UI-39，斜杠菜单、块菜单、浮条「转换成」、代码语言这类「焦点留在输入处」的菜单共用）：
 *   ↑↓ 移动，Enter 和 Tab 都是确认当前项（像输入补全一样），Esc 关闭；⇧Tab 不作为菜单键。
 *   读屏：输入处（编辑区 / 搜索框）带 aria-controls 和 aria-activedescendant 指向高亮的那一行。
 */

import { kindLabel, kindAliases } from "./block-labels.js";
import { platformKey, platformKeysIn, keyFor } from "./keys.js";

/* 图标：20×20 线性图标，风格对齐 Notion（细线、标题是 H 加下标数字） */
const svg = (body) =>
  `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const digit = (n, x = 11.4, y = 15.5, size = 9) =>
  `<text x="${x}" y="${y}" font-size="${size}" font-weight="500" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" fill="currentColor" stroke="none">${n}</text>`;

const heading = (n) => svg(`<path d="M2.75 4.75v10.5"/><path d="M9.5 4.75v10.5"/><path d="M2.75 10h6.75"/>${digit(n)}`);

const ICONS = {
  text: svg('<path d="M4.75 6.25v-1.5h10.5v1.5"/><path d="M10 4.75v10.5"/><path d="M8 15.25h4"/>'),
  h1: heading(1),
  h2: heading(2),
  h3: heading(3),
  h4: heading(4),
  ul: svg(
    '<circle cx="4.4" cy="6.5" r="1.15" fill="currentColor" stroke="none"/><circle cx="4.4" cy="13.5" r="1.15" fill="currentColor" stroke="none"/><path d="M8.25 6.5h8.5"/><path d="M8.25 13.5h8.5"/>'
  ),
  ol: svg(`${digit(1, 2.4, 9, 6.4)}${digit(2, 2.4, 16.4, 6.4)}<path d="M8.25 6.5h8.5"/><path d="M8.25 13.5h8.5"/>`),
  todo: svg(
    '<path d="m2.6 6 1.5 1.5 2.9-3.4"/><rect x="2.75" y="11.25" width="4.5" height="4.5" rx="1"/><path d="M9.5 6.25h7.25"/><path d="M9.5 13.5h7.25"/>'
  ),
  quote: svg(
    '<circle cx="6.1" cy="11.6" r="2.35" fill="currentColor" stroke="none"/><path d="M4 11.4c0-2.8 1.4-4.5 3.6-5" stroke-width="1.5"/><circle cx="13.6" cy="11.6" r="2.35" fill="currentColor" stroke="none"/><path d="M11.5 11.4c0-2.8 1.4-4.5 3.6-5" stroke-width="1.5"/>'
  ),
  table: svg('<rect x="2.75" y="4.25" width="14.5" height="11.5" rx="2"/><path d="M2.75 8.1h14.5"/><path d="M2.75 11.9h14.5"/><path d="M10 4.25v11.5"/>'),
  hr: svg('<path d="M3.5 10h13"/>'),
  image: svg(
    '<rect x="2.75" y="4.25" width="14.5" height="11.5" rx="2"/><circle cx="13" cy="8.1" r="1.3"/><path d="m3 14.4 4.4-4.2 3.4 3 2.1-1.8 4.1 3.4"/>'
  ),
  code: svg('<path d="M7 6.2 3.2 10 7 13.8"/><path d="M13 6.2 16.8 10 13 13.8"/>'),
  link: svg(
    '<path d="M8.6 11.4a3.1 3.1 0 0 0 4.4 0l2.5-2.5a3.1 3.1 0 0 0-4.4-4.4l-.9.9"/><path d="M11.4 8.6a3.1 3.1 0 0 0-4.4 0l-2.5 2.5a3.1 3.1 0 0 0 4.4 4.4l.9-.9"/>'
  )
};

/* UI-55：分组名改成口语中文（以前是 Notion 直译的「基本区块」「筛选后的结果」）；
 * help 组放的是不插入内容、只打开功能的条目（快捷键、查找、专注…），叫「工具」，id 不变 */
export const SLASH_GROUPS = [
  { id: "basic", label: "基础块" },
  { id: "media", label: "媒体" },
  { id: "inline", label: "行内" },
  { id: "ai", label: "AI" },
  { id: "help", label: "工具" }
];

const SUGGEST_GROUP = { id: "suggest", label: "建议" };
const FILTER_GROUP = { id: "filtered", label: "搜索结果" };

/** 能「转换成」的块：和 Notion 一样，只有文字类的块 */
const TURNABLE = new Set(["text", "h1", "h2", "h3", "h4", "ul", "ol", "todo", "quote", "code", "callout"]);

/**
 * hint：右侧灰字，Notion 写的是「行首直接敲」的快捷方式
 * md：源码模式下替换掉 "/xxx" 的文本；caret 是插入后光标相对插入起点的位置
 */
export const SLASH_ITEMS = [
  {
    key: "text",
    group: "basic",
    label: "正文",
    hint: "",
    md: "",
    aliases: ["text", "plain", "paragraph", "p", "wenben", "zhengwen", "duanluo", "正文", "段落", "纯文本"]
  },
  {
    key: "h1",
    group: "basic",
    label: "标题 1",
    hint: "#",
    md: "# ",
    aliases: ["heading 1", "h1", "#", "title", "biaoti1", "bt1", "一级标题", "大标题", "标题"]
  },
  {
    key: "h2",
    group: "basic",
    label: "标题 2",
    hint: "##",
    md: "## ",
    aliases: ["heading 2", "h2", "##", "subtitle", "biaoti2", "bt2", "二级标题", "标题"]
  },
  {
    key: "h3",
    group: "basic",
    label: "标题 3",
    hint: "###",
    md: "### ",
    aliases: ["heading 3", "h3", "###", "biaoti3", "bt3", "三级标题", "小标题", "标题"]
  },
  {
    key: "h4",
    group: "basic",
    label: "标题 4",
    hint: "####",
    md: "#### ",
    aliases: ["heading 4", "h4", "####", "biaoti4", "bt4", "四级标题", "标题"]
  },
  {
    key: "ul",
    group: "basic",
    label: "无序列表",
    hint: "-",
    md: "- ",
    aliases: ["bulleted list", "bullet", "ul", "unordered list", "list", "-", "xiangmufuhao", "liebiao", "无序列表", "列表"]
  },
  {
    key: "ol",
    group: "basic",
    label: "有序列表",
    hint: "1.",
    md: "1. ",
    aliases: ["numbered list", "number", "num", "ol", "ordered list", "list", "1.", "youxu", "liebiao", "编号列表", "数字列表", "列表"]
  },
  {
    key: "todo",
    group: "basic",
    label: "待办",
    hint: "[]",
    md: "- [ ] ",
    aliases: ["to-do list", "todo", "to do", "checkbox", "check", "task", "[]", "daiban", "待办清单", "任务", "复选框"]
  },
  {
    key: "quote",
    group: "basic",
    label: "引用",
    hint: '"',
    md: "> ",
    aliases: ["quote", "blockquote", "citation", '"', ">", "yinyong", "引述"]
  },
  {
    // P1-4：GitHub Alerts 写法 `> [!TIP]`；富文本里包成带底色的提示框，点图标可以换类型和标题
    key: "callout",
    group: "basic",
    label: "提示框",
    hint: "> [!tip]",
    md: "> [!TIP]\n> ",
    aliases: [
      "callout",
      "tip",
      "note",
      "warning",
      "caution",
      "important",
      "alert",
      "admonition",
      "tishi",
      "tishikuang",
      "zhuyi",
      "提示",
      "注意",
      "说明",
      "警告",
      "重点"
    ]
  },
  {
    // P2-3：按文中的二、三级标题生成一段「目录」+ 普通有序列表（静态文字，不带链接；slash-bubble.js 按 action 分派给 toc.js）
    key: "toc",
    group: "basic",
    label: "目录",
    hint: "",
    action: "toc",
    aliases: ["toc", "table of contents", "contents", "outline", "mulu", "ml", "目錄", "大纲", "提纲"]
  },
  {
    key: "table",
    group: "basic",
    label: "表格",
    hint: "",
    md: "| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |\n",
    aliases: ["table", "simple table", "grid", "biaoge"]
  },
  {
    key: "hr",
    group: "basic",
    label: "分隔线",
    hint: "---",
    md: "\n---\n",
    aliases: ["divider", "div", "hr", "horizontal rule", "line", "separator", "---", "fengexian", "分割线", "横线"]
  },
  {
    key: "image",
    group: "media",
    label: "图片",
    hint: "",
    action: "image",
    aliases: ["image", "img", "picture", "photo", "upload", "tupian", "照片", "图像", "插图"]
  },
  {
    key: "code",
    group: "media",
    label: "代码块",
    hint: "```",
    md: "```\n\n```\n",
    caret: 4,
    aliases: ["code", "code block", "codeblock", "snippet", "```", "daima", "代码块"]
  },
  {
    key: "link",
    group: "inline",
    label: "链接",
    hint: "",
    md: "[](https://)",
    caret: 1,
    aliases: ["link", "url", "href", "web link", "lianjie", "超链接", "网址"]
  },
  {
    // AI 续写：删掉 "/xxx" 后按光标位置调用 ai-writer；只在所见即所得模式出现
    key: "ai-continue",
    group: "ai",
    label: "AI 续写",
    hint: "",
    action: "ai-continue",
    richOnly: true,
    aliases: [
      "ai",
      "continue",
      "continue writing",
      "ai continue",
      "xuxie",
      "接着写",
      "往下写",
      "续写",
      "ai 续写",
      "帮我续写"
    ]
  },
  {
    // P1-15：不插入任何内容，只打开快捷键面板（slash-bubble.js 里按 action 分派）
    key: "shortcuts",
    group: "help",
    label: "快捷键",
    hint: platformKey("⌘⌥/"),
    action: "shortcuts",
    aliases: ["shortcuts", "keyboard", "keys", "hotkey", "help", "?", "kuaijiejian", "kjj", "按键", "帮助", "键盘"]
  },
  /*
   * UI-66：查找、专注、历史版本、全部折叠以前只能靠快捷键打开。下面几项和「快捷键」一样不插入内容，
   * 只删掉 "/xxx" 再按 action 打开对应功能（分派在 slash-bubble.js 的两处斜杠菜单 chooseSlash / chooseSlashRich）。
   * action：find / replace / focus / versions / fold-all；hint 是对应的快捷键（没有快捷键的留空）。
   */
  {
    key: "find",
    group: "help",
    label: "查找",
    hint: platformKey("⌘F"),
    action: "find",
    aliases: ["find", "search", "chazhao", "cz", "sousuo", "搜索", "找"]
  },
  {
    key: "replace",
    group: "help",
    label: "查找与替换",
    hint: keyFor("⌘⌥F", "Ctrl+H"),
    action: "replace",
    aliases: ["replace", "find and replace", "tihuan", "th", "chazhaotihuan", "替换", "批量替换"]
  },
  {
    key: "focus",
    group: "help",
    label: "专注模式",
    hint: platformKey("⌘⇧\\"),
    action: "focus",
    aliases: ["focus", "zen", "focus mode", "typewriter", "zhuanzhu", "zz", "专注", "打字机", "沉浸"]
  },
  {
    key: "versions",
    group: "help",
    label: "历史版本",
    hint: "",
    action: "versions",
    aliases: ["versions", "history", "version history", "lishi", "lishibanben", "banben", "lsbb", "版本", "历史", "恢复"]
  },
  {
    key: "fold-all",
    group: "help",
    label: "全部折叠 / 展开",
    hint: platformKey("⌘⌥T"),
    action: "fold-all",
    aliases: ["fold", "fold all", "collapse", "expand", "zhedie", "zd", "quanbuzhedie", "zhankai", "折叠", "展开", "收起"]
  }
];

ICONS.callout = svg(
  '<rect x="2.75" y="4.25" width="14.5" height="11.5" rx="2"/><path d="M6.25 8h.01"/><path d="M8.75 8h5"/><path d="M8.75 11.5h5"/>'
);

ICONS.shortcuts = svg(
  '<rect x="2.75" y="5.25" width="14.5" height="9.5" rx="2"/><path d="M5.5 8.25h.01"/><path d="M8.5 8.25h.01"/><path d="M11.5 8.25h.01"/><path d="M14.5 8.25h.01"/><path d="M6.5 11.75h7"/>'
);

ICONS.find = svg('<circle cx="8.75" cy="8.75" r="4.75"/><path d="m12.25 12.25 4 4"/>');

ICONS.replace = svg(
  '<path d="M3.75 7.25h10.5"/><path d="m11.5 4.5 2.75 2.75-2.75 2.75"/><path d="M16.25 12.75H5.75"/><path d="m8.5 10-2.75 2.75 2.75 2.75"/>'
);

ICONS.focus = svg(
  '<path d="M3.25 7V4.75a1.5 1.5 0 0 1 1.5-1.5H7"/><path d="M13 3.25h2.25a1.5 1.5 0 0 1 1.5 1.5V7"/><path d="M16.75 13v2.25a1.5 1.5 0 0 1-1.5 1.5H13"/><path d="M7 16.75H4.75a1.5 1.5 0 0 1-1.5-1.5V13"/><path d="M7.5 10h5"/>'
);

ICONS.versions = svg('<path d="M3.85 10a6.15 6.15 0 1 0 1.85-4.4"/><path d="M3.65 3.85v3h3"/><path d="M10 6.85V10l2.25 1.4"/>');

ICONS["fold-all"] = svg('<path d="m6 7.25 4 4 4-4"/><path d="M4.25 15.25h11.5"/><path d="M4.25 3.75h11.5"/>');

ICONS.toc = svg(
  '<path d="M3.5 5.25h.01"/><path d="M6.5 5.25h10"/><path d="M6.5 10h.01"/><path d="M9.25 10h7.25"/><path d="M6.5 14.75h.01"/><path d="M9.25 14.75h7.25"/>'
);

ICONS["ai-continue"] = svg(
  '<path d="M10 2.9 11.6 7.4 16.1 9l-4.5 1.6L10 15.1 8.4 10.6 3.9 9l4.5-1.6Z"/><path d="M15.3 2.9v2.2M14.2 4h2.2"/>'
);

/**
 * P2-1：悬停 / 键盘停留 400ms 出现的预览卡：desc 一句说明，demo 是示例 Markdown（用当前主题渲染，素材对齐设置页「编辑器语法」）。
 * 没有 demo 的条目只显示说明。
 */
const DETAILS = {
  text: { desc: "普通正文段落。", demo: "写作不是为了写完，而是为了想清楚。" },
  h1: { desc: "一级标题，用作大章节。", demo: "# 一级标题" },
  h2: { desc: "二级标题；大纲和「/目录」都按它分节。", demo: "## 二级标题" },
  h3: { desc: "三级标题，二级标题下面的小节。", demo: "### 三级标题" },
  h4: { desc: "四级标题。", demo: "#### 四级标题" },
  ul: { desc: "无序列表；Tab 缩进成子项。", demo: "- 水果\n  - 苹果\n- 蔬菜" },
  ol: { desc: "有序列表，从几开始就写几。", demo: "1. 准备素材\n2. 写初稿\n3. 配图排版" },
  todo: { desc: "待办清单：点方框勾选；推到平台显示成 ☐ / ☑。", demo: "- [x] 写完初稿\n- [ ] 挑封面图" },
  quote: { desc: "引用一段话。", demo: "> 写作不是为了写完，而是为了想清楚。" },
  callout: { desc: "带底色的提示框，点图标可以换类型和标题；不支持的平台降级成引用。", demo: "> [!TIP]\n> 推送前先在预览里看一眼排版。" },
  toc: { desc: "按文中的二、三级标题生成一份目录（普通列表，不带链接）；标题改了再执行一次刷新。", demo: "目录\n\n1. 为什么要写\n   1. 先想清楚\n2. 怎么开始" },
  table: { desc: "简单表格；Tab 跳到下一格。", demo: "| 平台 | 状态 |\n| --- | --- |\n| 公众号 | 已存草稿 |" },
  hr: { desc: "分隔线，用来分开前后两部分内容。", demo: "上一节到这里结束。\n\n---\n\n下一节从这里开始。" },
  image: { desc: "从电脑选图片插进来；也可以直接拖进编辑区或粘贴。" },
  code: { desc: "代码块，可以选语言。", demo: "```js\nconst greet = (name) => `你好，${name}`;\n```" },
  link: { desc: platformKeysIn("插入链接；选中文字后按 ⌘K 也可以。"), demo: "源码在 [GitHub](https://github.com)" },
  "ai-continue": { desc: "从光标位置往下写一段，AI 会读前后文，让续写自然接到后文；生成后先预览再接受。" },
  shortcuts: { desc: "打开快捷键面板，查看全部快捷键。" },
  find: { desc: "在正文里查找；标题里的命中也会提示。" },
  replace: { desc: "查找并替换；「全部替换」只算一步撤销。" },
  focus: { desc: "只留编辑区，隐藏列表和预览；可开打字机滚动、非当前段落变淡。按 Esc 退出。" },
  versions: { desc: "查看这篇的本地历史版本，可以对照、复制或恢复。" },
  "fold-all": { desc: "把所有标题下的内容一起折叠，再执行一次全部展开（只在编辑区，不影响保存和推送）。" }
};

SLASH_ITEMS.forEach((item, idx) => {
  // UI-53：块类型的显示名以 KIND_LABEL 为准，旧名字进 aliases（「/文本」「/待办事项」照样能搜到）
  if (!item.action || item.action === "image" || item.action === "toc") {
    const label = kindLabel(item.key);
    if (label && label !== item.key) item.label = label;
    const old = kindAliases(item.key).filter((name) => !item.aliases.includes(name));
    item.aliases.push(...old);
  }
  item.id = item.key;
  item.icon = ICONS[item.key] || "";
  item.order = idx;
  const d = DETAILS[item.key];
  if (d) {
    item.desc = d.desc || "";
    item.demo = d.demo || "";
  }
});

const BY_KEY = new Map(SLASH_ITEMS.map((item) => [item.key, item]));

/** 按 key 取条目（预览卡用）；turn 为 true 时取「· 转换成」版本 */
export function slashItemByKey(key, turn = false) {
  if (turn) return TURN_BY_KEY.get(key) || null;
  return BY_KEY.get(key) || null;
}

/** 「转换成」的快捷键（P0-5 的 ⌘⌥0–9；Windows 是 Ctrl+Shift+0–9），斜杠菜单和块菜单（P0-7）右侧灰字共用 */
const TURN_DIGIT = { text: 0, h1: 1, h2: 2, h3: 3, todo: 4, ul: 5, ol: 6, quote: 7, code: 8, callout: 9 };

export function turnHint(key) {
  const n = TURN_DIGIT[key];
  if (n == null) return "";
  // Windows 上换的是别的修饰键（Ctrl+Shift，不是 Ctrl+Alt），所以分开写
  return keyFor(`⌘⌥${n}`, `Ctrl+Shift+${n}`);
}

/** 「· 转换成」版本：同一个块类型，选中后转换当前块而不是在下面新起一块 */
const TURN_ITEMS = SLASH_ITEMS.filter((item) => TURNABLE.has(item.key)).map((item) => ({
  ...item,
  id: `${item.key}:turn`,
  turn: true,
  hint: turnHint(item.key),
  sub: "转换成"
}));
const TURN_BY_KEY = new Map(TURN_ITEMS.map((item) => [item.key, item]));

/* ------------------------------------------------------------------ */
/* 常用（「建议」分组，P2-1：按使用次数和最近使用加权）                  */
/* ------------------------------------------------------------------ */

/**
 * localStorage `inkstream:slash-recent`：{ [key]: { n, last, s } }
 *   n    累计使用次数；last  最近一次的时间戳
 *   s    加权分：每用一次，所有条目的分先乘 DECAY，再给用到的这一项 +1（用得多、用得近的分高）。
 *        连续用同一项 5 次，它的分一定比别的项高（别的项最多 1/(1-DECAY) × DECAY^5 ≈ 1.6）。
 * 旧版是最近使用的 key 数组（新的在前），读的时候自动迁移。
 */
const RECENT_KEY = "inkstream:slash-recent";
const RECENT_SHOW = 3;
const DECAY = 0.8;

function migrateRecent(list) {
  const now = Date.now();
  const out = {};
  list.forEach((k, i) => {
    if (BY_KEY.has(k) && !out[k]) out[k] = { n: 1, last: now - i * 1000, s: Math.pow(DECAY, i) };
  });
  return out;
}

function readUsage() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || "{}");
    if (Array.isArray(raw)) return migrateRecent(raw);
    if (!raw || typeof raw !== "object") return {};
    const out = {};
    Object.keys(raw).forEach((k) => {
      const v = raw[k];
      if (!BY_KEY.has(k) || !v || typeof v !== "object") return;
      const n = Math.max(0, Number(v.n) || 0);
      const last = Number(v.last) || 0;
      // 只有 n / last 的记录（手写或别处写的）：分按次数给
      const s = Number.isFinite(Number(v.s)) ? Number(v.s) : n;
      if (n || s) out[k] = { n, last, s };
    });
    return out;
  } catch (e) {
    return {};
  }
}

/** 按加权分排好的常用条目 key（分相同按最近使用） */
function readRecent() {
  const usage = readUsage();
  return Object.keys(usage)
    .filter((k) => usage[k].s > 0)
    .sort((a, b) => usage[b].s - usage[a].s || usage[b].last - usage[a].last);
}

export function rememberSlash(key) {
  if (!BY_KEY.has(key)) return;
  const usage = readUsage();
  Object.keys(usage).forEach((k) => {
    usage[k].s = Math.round(usage[k].s * DECAY * 1e4) / 1e4;
  });
  const cur = usage[key] || { n: 0, last: 0, s: 0 };
  usage[key] = { n: cur.n + 1, last: Date.now(), s: Math.round((cur.s + 1) * 1e4) / 1e4 };
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(usage));
  } catch (e) {
    // 存不下就算了，不影响菜单
  }
}

/* ------------------------------------------------------------------ */
/* 搜索                                                                */
/* ------------------------------------------------------------------ */

/** 去掉空格和拼音输入法里的分隔符，"Heading 1" 和 "heading1"、"biao'ti" 和 "biaoti" 都能对上 */
function squash(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\s'’]+/g, "");
}

function words(s) {
  return String(s || "")
    .toLowerCase()
    .split(/[\s\-_/]+/)
    .filter(Boolean);
}

/** "bul li" → "bulleted list"、"1" → "标题 1"：每个词依次是候选词里某个词的前缀 */
function wordPrefixMatch(queryWords, termWords) {
  let i = 0;
  for (const w of termWords) {
    if (i < queryWords.length && w.startsWith(queryWords[i])) i += 1;
  }
  return i === queryWords.length;
}

function scoreTerm(term, q, qWords) {
  const t = squash(term);
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  if (wordPrefixMatch(qWords, words(term))) return 70;
  if (t.includes(q)) return 50;
  return 0;
}

function scoreItem(item, query) {
  const q = squash(query);
  const qWords = words(query);
  // 主名称比别名高一档：「/1」先出「标题 1」，再出别名是 "1." 的「有序列表」
  let best = scoreTerm(item.label, q, qWords);
  if (best) best += 10;
  for (const alias of item.aliases) best = Math.max(best, scoreTerm(alias, q, qWords));
  return best;
}

/**
 * 任意条目按搜索词打分排序（块菜单 P0-7 的搜索框也用这一套）：条目要有 label，可选 aliases；
 * 返回原条目对象，分数相同按传进来的顺序；空搜索词原样返回。
 */
export function rankItems(items, query) {
  const list = [...(items || [])];
  const q = String(query || "").trim();
  if (!q) return list;
  return list
    .map((item, i) => ({ item, i, score: scoreItem({ label: item.label, aliases: item.aliases || [] }, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.item);
}

function ranked(items, query) {
  return items
    .map((item) => ({ item, score: scoreItem(item, query) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.item.order - b.item.order)
    .map((x) => x.item);
}

/**
 * 返回分组后的结果：[{ group, items }]
 * turnInto：是否附带「· 转换成」（源码模式用不上）
 */
/**
 * P2-1：「/转换」「/zhuanhuan」「/turn」列出全部「· 转换成」；后面再跟词就在转换项里筛（「/转换 h2」「/turn quote」）。
 * 返回 null 表示不是转换指令；返回字符串是转换项的筛选词（可以是空串）。
 */
const TURN_WORDS = ["转换成", "转换为", "转换", "转成", "zhuanhuancheng", "zhuanhuan", "zhuancheng", "turninto", "turn into", "turn"];
const TURN_PARTIAL = ["zhuanhuan", "turninto"];

export function turnQuery(query) {
  const raw = String(query || "").trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  for (const w of TURN_WORDS) {
    if (lower === w) return "";
    if (lower.startsWith(w)) {
      const rest = raw.slice(w.length);
      // 英文前缀后面要隔一个空格（「/turnip」不算）；中文前缀可以直接接（「/转换h2」）
      if (/^[a-z]/.test(w) && !/^[\s:：]/.test(rest)) continue;
      return rest.replace(/^[\s:：]+/, "").trim();
    }
  }
  return null;
}

/** 只打了转换指令的一部分（「/zhuan」「/tur」）：普通结果后面先把全部转换项列出来，拼字过程中菜单不空 */
function partialTurn(query) {
  const sq = squash(query);
  return sq.length >= 3 && TURN_PARTIAL.some((w) => w.startsWith(sq));
}

export function searchSlash(query, { turnInto = true } = {}) {
  const q = String(query || "").trim();
  const tq = turnInto ? turnQuery(q) : null;
  if (tq != null) {
    const turns = tq ? ranked(TURN_ITEMS, tq) : [...TURN_ITEMS];
    if (turns.length) return [{ group: { id: "turn", label: "转换成" }, items: turns }];
  }
  if (!q) {
    const groups = [];
    const recent = readRecent()
      .slice(0, RECENT_SHOW)
      .map((k) => BY_KEY.get(k));
    if (recent.length) groups.push({ group: SUGGEST_GROUP, items: recent });
    SLASH_GROUPS.forEach((g) => {
      const items = SLASH_ITEMS.filter((item) => item.group === g.id);
      if (items.length) groups.push({ group: g, items });
    });
    return groups;
  }
  const items = ranked(SLASH_ITEMS, q);
  if (turnInto) {
    const turns = partialTurn(q) ? [...TURN_ITEMS] : ranked(TURN_ITEMS, q);
    items.push(...turns.filter((t) => !items.includes(t)));
  }
  return items.length ? [{ group: FILTER_GROUP, items }] : [];
}
