/**
 * 墨川 inkstream — 斜杠菜单的条目与搜索
 *
 * 对照 Notion（中文版）的 / 菜单：
 *   - 没有搜索词：「建议」（最近用过的）+「基本区块 / 媒体 / 行内」分组，右侧灰字是行首快捷写法
 *   - 有搜索词：只有一组「筛选后的结果」，按匹配度排；后面再列一遍「· 转换成」（把当前块整个转换）
 * 搜索认中文名、英文名和常见缩写（/h1、/#、/todo、/to do…），另外认拼音，方便输入法拼字时就能筛。
 * 这里只放数据和匹配逻辑，块怎么变由 app.js 负责。
 */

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

export const SLASH_GROUPS = [
  { id: "basic", label: "基本区块" },
  { id: "media", label: "媒体" },
  { id: "inline", label: "行内" }
];

const SUGGEST_GROUP = { id: "suggest", label: "建议" };
const FILTER_GROUP = { id: "filtered", label: "筛选后的结果" };

/** 能「转换成」的块：和 Notion 一样，只有文字类的块 */
const TURNABLE = new Set(["h1", "h2", "h3", "h4", "ul", "ol", "todo", "quote", "code"]);

/**
 * hint：右侧灰字，Notion 写的是「行首直接敲」的快捷方式
 * md：源码模式下替换掉 "/xxx" 的文本；caret 是插入后光标相对插入起点的位置
 */
export const SLASH_ITEMS = [
  {
    key: "text",
    group: "basic",
    label: "文本",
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
    label: "项目符号列表",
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
    label: "待办事项",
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
    label: "代码",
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
  }
];

SLASH_ITEMS.forEach((item, idx) => {
  item.id = item.key;
  item.icon = ICONS[item.key] || "";
  item.order = idx;
});

const BY_KEY = new Map(SLASH_ITEMS.map((item) => [item.key, item]));

/** 「· 转换成」版本：同一个块类型，选中后转换当前块而不是在下面新起一块 */
const TURN_ITEMS = SLASH_ITEMS.filter((item) => TURNABLE.has(item.key)).map((item) => ({
  ...item,
  id: `${item.key}:turn`,
  turn: true,
  hint: "",
  sub: "转换成"
}));

/* ------------------------------------------------------------------ */
/* 最近使用（「建议」分组）                                            */
/* ------------------------------------------------------------------ */

const RECENT_KEY = "inkstream:slash-recent";
const RECENT_SHOW = 2;

function readRecent() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(list) ? list.filter((k) => BY_KEY.has(k)) : [];
  } catch (e) {
    return [];
  }
}

export function rememberSlash(key) {
  if (!BY_KEY.has(key)) return;
  const list = [key, ...readRecent().filter((k) => k !== key)].slice(0, 6);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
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
export function searchSlash(query, { turnInto = true } = {}) {
  const q = String(query || "").trim();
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
  if (turnInto) items.push(...ranked(TURN_ITEMS, q));
  return items.length ? [{ group: FILTER_GROUP, items }] : [];
}
