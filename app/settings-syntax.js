/**
 * 墨川 inkstream — 设置页「编辑器语法」
 *
 * 每个例子的「效果」都是现场渲染的：示例 Markdown 走编辑器同一套管线
 * （editorHtmlFromMarkdown + 主题内联样式），所以这里看到的就是编辑区里的样子；
 * 斜杠菜单也用的是真实的菜单条目和样式。改了语法或主题，这一页会跟着变。
 */

import { editorHtmlFromMarkdown } from "./richtext.js";
import { applyStyles, themeStyles } from "./themes.js";
import { SLASH_ITEMS, SLASH_GROUPS } from "./slash.js";

const THEME = "ink";

/* ---------------- 写法里的小零件：`代码` [按键] + ---------------- */

const c = (text) => ({ type: "code", text });
const k = (text) => ({ type: "kbd", text });
const t = (text) => ({ type: "text", text });
const PLUS = { type: "plus" };

function keysEl(tokens) {
  const box = document.createElement("div");
  box.className = "syntax-keys";
  tokens.forEach((tok) => {
    const el = document.createElement(tok.type === "kbd" ? "kbd" : tok.type === "code" ? "code" : "span");
    el.className = `syntax-${tok.type}`;
    el.textContent = tok.type === "plus" ? "+" : tok.text;
    box.appendChild(el);
  });
  return box;
}

/** 示例 Markdown → 编辑区同款的渲染结果 */
function rendered(md, extraClass = "") {
  const box = document.createElement("div");
  box.className = `wysiwyg syntax-render ${extraClass}`.trim();
  box.setAttribute("style", themeStyles(THEME).body);
  box.innerHTML = applyStyles(editorHtmlFromMarkdown(md, []), THEME);
  return box;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** 一段说明文字里允许出现 `代码`，渲染成小代码块 */
function richText(tag, className, text) {
  const node = el(tag, className);
  String(text)
    .split(/(`[^`]+`)/)
    .forEach((part) => {
      if (/^`[^`]+`$/.test(part)) node.appendChild(el("code", "syntax-code", part.slice(1, -1)));
      else if (part) node.appendChild(document.createTextNode(part));
    });
  return node;
}

/* ---------------- 内容 ---------------- */

const BLOCKS = [
  {
    name: "标题",
    keys: [c("#"), c("##"), c("###"), t("…"), c("######"), PLUS, k("空格")],
    note: "几个 `#` 就是几级标题，最多六级。",
    md: "# 一级标题\n\n## 二级标题\n\n### 三级标题"
  },
  {
    name: "无序列表",
    keys: [c("-"), t("或"), c("*"), t("或"), c("+"), PLUS, k("空格")],
    note: "Tab 缩进成子项，Shift+Tab 退回一级；在空的一项上按回车结束列表。",
    md: "- 水果\n  - 苹果\n  - 香蕉\n- 蔬菜"
  },
  {
    name: "有序列表",
    keys: [c("1."), PLUS, k("空格")],
    note: "从几开始就写几：`3. ` 会从 3 开始编号。",
    md: "3. 准备素材\n4. 写初稿\n5. 配图排版"
  },
  {
    name: "待办事项",
    keys: [c("[ ]"), t("或"), c("[x]"), PLUS, k("空格")],
    note: "`[x]` 是已完成。先打 `- ` 变成列表、再打 `[ ] ` 也可以。",
    md: "- [x] 写完初稿\n- [ ] 挑封面图\n- [ ] 推送到草稿"
  },
  {
    name: "引用",
    keys: [c(">"), t("或"), c('"'), PLUS, k("空格")],
    note: "引用里在空行上再按一次回车，就回到正文。",
    md: "> 写作不是为了写完，而是为了想清楚。"
  },
  {
    name: "代码块",
    keys: [c("```js"), PLUS, k("空格"), t("或"), k("回车")],
    note: "三个反引号后面可以跟语言名，也可以不写。代码块是最后一块时，在代码末尾按 ↓ 跳出来。",
    md: "```js\nconst greet = (name) => `你好，${name}`;\n```"
  },
  {
    name: "分隔线",
    keys: [c("---"), t("立即生效；"), c("***"), t("或"), c("___"), PLUS, k("回车")],
    note: "用来分开前后两部分内容。",
    md: "上一节到这里结束。\n\n---\n\n下一节从这里开始。"
  },
  {
    name: "表格",
    keys: [c("| 平台 | 状态 |"), PLUS, k("回车")],
    note: "按敲的表头生成表格，光标落在第一行内容格；Tab 跳到下一格，最后一格再按 Tab 新增一行。",
    md: "| 平台 | 状态 |\n| --- | --- |\n| 公众号 | 已存草稿 |\n| 知乎 | 已存草稿 |"
  }
];

const INLINES = [
  { name: "粗体", keys: [c("**重点**"), t("或"), c("__重点__")], md: "这是**重点**内容" },
  { name: "斜体", keys: [c("*倾斜*"), t("或"), c("_倾斜_")], md: "这是*倾斜*的字" },
  { name: "行内代码", keys: [c("`npm i`")], md: "运行 `npm i` 安装依赖" },
  { name: "删除线", keys: [c("~~99~~")], md: "原价 ~~99~~ 现价 49 元" },
  { name: "链接", keys: [c("[文字](网址)")], md: "源码在 [GitHub](https://github.com/Quick-Z/inkstream)" },
  { name: "图片", keys: [c("![说明](图片地址)")], md: "![墨川](../assets/icon128.png)", extra: "is-image" }
];

const KEYS = [
  { keys: [k("⌘Z")], when: "紧接在自动转换之后", what: "退回刚才敲的原文，比如标题变回 `# `、粗体变回 `**重点**`" },
  { keys: [k("⌫")], when: "在块的开头", what: "标题、列表、引用先变回普通段落；空代码块变回段落" },
  { keys: [k("Tab"), t("/"), k("⇧Tab")], when: "列表 · 表格 · 代码块", what: "列表缩进 / 取消缩进；表格里跳到下一格 / 上一格；代码块里插入两个空格" },
  { keys: [k("回车")], when: "空列表项 · 引用空行", what: "结束列表、跳出引用；嵌套列表先退一级" },
  { keys: [k("↓")], when: "代码块末尾（且是最后一块）", what: "跳出代码块，在下面新起一段" },
  { keys: [k("⌘B"), t("/"), k("⌘I")], when: "选中文字后", what: "加粗 / 斜体" },
  { keys: [k("⌘/")], when: "任何时候", what: "在「编辑」和「源码」之间切换" },
  { keys: [k("⌘S")], when: "任何时候", what: "立即保存" },
  { keys: [k("⌘Enter")], when: "任何时候", what: "打开「推送到草稿」" }
];

/* ---------------- 斜杠菜单的样子（真实条目 + 真实样式，静态摆出来） ---------------- */

function slashDemo() {
  const wrap = el("div", "syntax-slash-demo");

  const line = el("div", "syntax-slash-line");
  line.setAttribute("style", themeStyles(THEME).body);
  const token = el("span", "syntax-slash-token");
  token.appendChild(document.createTextNode("/"));
  token.appendChild(el("span", "syntax-slash-hint", "输入以搜索"));
  line.appendChild(token);
  wrap.appendChild(line);

  const menu = el("div", "slash-menu is-static");
  const list = el("div", "slash-list has-more");
  const basic = SLASH_GROUPS[0];
  const section = el("div", "slash-section");
  section.appendChild(el("div", "slash-group", basic.label));
  SLASH_ITEMS.filter((item) => item.group === basic.id)
    .slice(0, 6)
    .forEach((item, i) => {
      const row = el("div", `slash-item${i === 0 ? " active" : ""}`);
      row.innerHTML = `<span class="slash-icon">${item.icon}</span>`;
      row.appendChild(el("span", "slash-label", item.label));
      if (item.hint) row.appendChild(el("span", "slash-hint", item.hint));
      section.appendChild(row);
    });
  list.appendChild(section);
  menu.appendChild(list);
  const foot = el("div", "slash-foot");
  const close = el("div", "slash-item");
  close.appendChild(el("span", "slash-label", "关闭菜单"));
  close.appendChild(el("span", "slash-hint", "esc"));
  foot.appendChild(close);
  menu.appendChild(foot);
  wrap.appendChild(menu);
  return wrap;
}

/* ---------------- 拼页面 ---------------- */

function section(title, desc) {
  const head = el("div", "syntax-section");
  head.appendChild(el("h2", "syntax-h2", title));
  if (desc) head.appendChild(richText("p", "syntax-section-desc", desc));
  return head;
}

function row(meta, demo) {
  const r = el("div", "syntax-row");
  r.appendChild(meta);
  const right = el("div", "syntax-demo");
  right.appendChild(demo);
  r.appendChild(right);
  return r;
}

function meta(name, keys, note) {
  const m = el("div", "syntax-meta");
  m.appendChild(el("div", "syntax-name", name));
  m.appendChild(keysEl(keys));
  if (note) m.appendChild(richText("p", "syntax-note", note));
  return m;
}

function build(root) {
  root.appendChild(section("斜杠菜单", "不记得写法也没关系，打个 `/` 从菜单里挑。"));
  root.appendChild(
    row(
      meta(
        "调出块菜单",
        [c("/"), t("然后"), k("↑"), k("↓"), k("回车"), t("·"), k("Esc"), t("关闭")],
        "在行首或空格后面输入 `/` 就会弹出。直接打字筛选，中文、英文、拼音都认（`/标题`、`/h2`、`/biaoti`）。在一行有字的地方选，会在下面新起一块；选带「· 转换成」的项，则把当前这行整个转换。"
      ),
      slashDemo()
    )
  );

  root.appendChild(section("段落开头的写法", "在一行的最开头输入，按下空格（或回车）的那一下就变成对应的块。"));
  BLOCKS.forEach((b) => root.appendChild(row(meta(b.name, b.keys, b.note), rendered(b.md))));

  root.appendChild(
    section("行内写法", "在一行中间任意位置使用，打出收尾符号的那一下生效，接着打的字不会被带进格式里。")
  );
  const grid = el("div", "syntax-inline-grid");
  INLINES.forEach((item) => {
    const card = el("div", "syntax-inline");
    const top = el("div", "syntax-inline-top");
    top.appendChild(el("span", "syntax-name", item.name));
    top.appendChild(keysEl(item.keys));
    card.appendChild(top);
    const result = el("div", "syntax-inline-result");
    result.appendChild(el("span", "syntax-arrow", "→"));
    result.appendChild(rendered(item.md, `is-inline ${item.extra || ""}`));
    card.appendChild(result);
    grid.appendChild(card);
  });
  root.appendChild(grid);
  root.appendChild(
    richText(
      "p",
      "syntax-tip",
      "不想让符号变成格式：在符号前面加个反斜杠，比如 `\\*`；或者变完之后立刻按 ⌘Z 退回原文。"
    )
  );

  root.appendChild(section("编辑时的按键"));
  const table = el("div", "syntax-keytable");
  KEYS.forEach((item) => {
    const line = el("div", "syntax-keyrow");
    line.appendChild(keysEl(item.keys));
    line.appendChild(el("span", "syntax-when", item.when));
    line.appendChild(richText("span", "syntax-what", item.what));
    table.appendChild(line);
  });
  root.appendChild(table);
}

let mounted = false;

/** 第一次切到这一页时再渲染 */
export function onSyntaxShown() {
  if (mounted) return;
  const root = document.getElementById("syntax-root");
  if (!root) return;
  mounted = true;
  build(root);
}
