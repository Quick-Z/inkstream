/**
 * 墨川 — 设置页「编辑器语法」
 *
 * 每个例子的「效果」都是现场渲染的：示例 Markdown 走编辑器同一套管线
 * （editorHtmlFromMarkdown + 主题内联样式），所以这里看到的就是编辑区里的样子；
 * 斜杠菜单也用的是真实的菜单条目和样式。改了语法或主题，这一页会跟着变。
 */

import { editorHtmlFromMarkdown } from "./richtext.js";
import { applyStyles, themeStyles } from "./themes.js";
import { SLASH_ITEMS, SLASH_GROUPS } from "./slash.js";
import { portableSyntaxLabels } from "../shared/md-syntax.js";
import { getPref, setPref } from "./editor-prefs.js";
// UI-52：快捷键按系统显示（Mac ⌘⌥⇧，Windows Ctrl / Alt / Shift；键名 Esc、Enter）；UI-53：块类型统一叫法
import { isMac, platformKey, keyLabel, platformKeysIn } from "./keys.js";
import { KIND_LABEL } from "./block-labels.js";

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
    el.textContent = tok.type === "plus" ? "+" : tok.type === "kbd" ? platformKey(tok.text) : tok.text;
    box.appendChild(el);
  });
  return box;
}

/** 说明文字里的组合键（「按 ⌘Z 退回」）在 Windows 上换成 Ctrl+Z；Mac 上原样 */
function keyText(text) {
  return isMac ? String(text) : platformKeysIn(text);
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
  keyText(text)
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
    name: KIND_LABEL.ul,
    keys: [c("-"), t("或"), c("*"), t("或"), c("+"), PLUS, k("空格")],
    note: "Tab 缩进成子项，Shift+Tab 退回一级；在空的一项上按回车结束列表。",
    md: "- 水果\n  - 苹果\n  - 香蕉\n- 蔬菜"
  },
  {
    name: KIND_LABEL.ol,
    keys: [c("1."), PLUS, k("空格")],
    note: "从几开始就写几：`3. ` 会从 3 开始编号。",
    md: "3. 准备素材\n4. 写初稿\n5. 配图排版"
  },
  {
    name: KIND_LABEL.todo,
    keys: [c("[ ]"), t("或"), c("[x]"), PLUS, k("空格")],
    note: "`[x]` 是已完成。先打 `- ` 变成列表、再打 `[ ] ` 也可以。在编辑区里直接点方框就能勾选 / 取消；推到公众号、知乎等平台显示成 ☐ / ☑。",
    md: "- [x] 写完初稿\n- [ ] 挑封面图\n- [ ] 推送到草稿"
  },
  {
    name: KIND_LABEL.quote,
    keys: [c(">"), t("或"), c('"'), PLUS, k("空格")],
    note: "引用里在空行上再按一次回车，就回到正文。",
    md: "> 写作不是为了写完，而是为了想清楚。"
  },
  {
    // P1-4
    name: KIND_LABEL.callout,
    keys: [c(">"), PLUS, k("空格"), t("后再打"), c("[!tip]"), PLUS, k("空格"), t("· 或"), c("/提示框")],
    note: "五种：`[!note]` 说明、`[!tip]` 提示、`[!important]` 重点、`[!warning]` 注意、`[!caution]` 警告。点框里的图标可以换类型、改标题，或转回普通引用。源码里写 `> [!TIP] 自定义标题`，下一行起每行以 `>` 开头。",
    md: "> [!TIP]\n> 推送前先在预览里看一眼排版。\n\n> [!WARNING] 划重点\n> 只存到草稿，发布要自己点。"
  },
  {
    name: KIND_LABEL.code,
    keys: [c("```js"), PLUS, k("空格"), t("或"), k("回车")],
    note: "三个反引号后面可以跟语言名，也可以不写。悬停代码块，右上角可以切换语言、复制代码。代码块是最后一块时，在代码末尾按 ↓ 跳出来。",
    md: "```js\nconst greet = (name) => `你好，${name}`;\n```"
  },
  {
    name: KIND_LABEL.hr,
    keys: [c("---"), t("立即生效；"), c("***"), t("或"), c("___"), PLUS, k("回车")],
    note: "用来分开前后两部分内容。",
    md: "上一节到这里结束。\n\n---\n\n下一节从这里开始。"
  },
  {
    name: KIND_LABEL.table,
    keys: [c("| 平台 | 状态 |"), PLUS, k("回车")],
    note: "按敲的表头生成表格，光标落在第一行内容格；Tab 跳到下一格，最后一格再按 Tab 新增一行。分隔行写 `:---:` 居中、`---:` 右对齐；悬停表格可以用行、列手柄插入、删除、移动和设置对齐。",
    md: "| 平台 | 状态 |\n| --- | :---: |\n| 公众号 | 已存草稿 |\n| 知乎 | 已存草稿 |"
  }
];

/*
 * INLINES / KEYS 是编辑器快捷键的唯一登记处：设置页这一页和编辑器里的快捷键面板（shortcut-panel.js）共用。
 * 新增快捷键只在这里加一行。KEYS 每项：
 *   keys  Mac 上的按键（⌘ ⌥ ⇧），面板在 Windows 上自动换成 Ctrl / Alt / Shift
 *   win   可选：Windows 上按法不同时单独写（如 ⌘⌥F → Ctrl+H）
 *   group 面板分组，取 KEY_GROUPS 的 id；不写归到「其他」
 */
export const KEY_GROUPS = [
  // UI-20：最常用的「格式」排第一，块操作其次
  { id: "format", label: "格式" },
  { id: "block", label: "块操作" },
  { id: "select", label: "选择" },
  { id: "paste", label: "粘贴" },
  { id: "find", label: "查找" },
  { id: "other", label: "其他" }
];

export const INLINES = [
  { name: "粗体", keys: [c("**重点**"), t("或"), c("__重点__")], md: "这是**重点**内容" },
  { name: "斜体", keys: [c("*倾斜*"), t("或"), c("_倾斜_")], md: "这是*倾斜*的字" },
  { name: "行内代码", keys: [c("`npm i`"), t("或"), k("⌘E")], md: "运行 `npm i` 安装依赖" },
  { name: "删除线", keys: [c("~~99~~"), t("或"), k("⌘⇧S")], md: "原价 ~~99~~ 现价 49 元" },
  { name: "下划线", keys: [k("⌘U"), t("；源码里写"), c("++下划线++")], md: "这是++下划线++的字" },
  // P1-5：颜色跟着主题（设置 → 主题里可以改「高亮底色」）
  { name: "高亮", keys: [c("==重点=="), t("或"), k("⌘⇧H")], md: "这句是==全文的重点==" },
  // P1-9
  { name: "图注", keys: [t("悬停图片点「图注」；源码里写"), c('![说明](图片 "图注")')], md: '![墨川](../assets/icon128.png "图 1：墨川的图标")', extra: "is-image" },
  { name: KIND_LABEL.link, keys: [c("[文字](网址)"), t("或"), k("⌘K")], md: "源码在 [GitHub](https://github.com/Quick-Z/inkstream)" },
  { name: KIND_LABEL.image, keys: [c("![说明](图片地址)")], md: "![墨川](../assets/icon128.png)", extra: "is-image" }
];

export const KEYS = [
  { group: "other", keys: [k("⌘Z")], when: "紧接在自动转换之后", what: "退回刚才敲的原文，比如标题变回 `# `、粗体变回 `**重点**`" },
  { group: "block", keys: [k("⌫")], when: "在块的开头", what: "标题、列表、引用先变回普通段落；空代码块变回段落" },
  { group: "block", keys: [k("Tab"), t("/"), k("⇧Tab")], when: "列表 · 表格 · 代码块", what: "列表缩进 / 取消缩进；表格里跳到下一格 / 上一格，最后一格再按加一行；代码块里缩进 / 减少两个空格，选中多行时每行一起处理" },
  { group: "block", keys: [k("回车")], when: "空列表项 · 引用空行", what: "结束列表、跳出引用；嵌套列表先退一级" },
  { group: "block", keys: [k("回车")], when: "代码块里", what: "换行并保持上一行的缩进；在末尾的空行上再按一次，跳出代码块" },
  { group: "block", keys: [k("↓")], when: "代码块末尾（且是最后一块）", what: "跳出代码块，在下面新起一段" },
  { group: "select", keys: [k("⌘A")], when: "代码块里", what: "第一次只选中这段代码，再按一次全选全文" },
  { group: "block", keys: [k("回车"), t("/"), k("⇧回车")], when: "表格单元格里", what: "跳到下一行同一列，在最后一行时自动加一行；⇧Enter 不换行（单元格里只能是一行）" },
  { group: "block", keys: [k("⌘⇧↑"), t("/"), k("⌘⇧↓")], when: "光标在表格单元格里", what: "整行上移 / 下移（光标在表格外时移动的是整个表格）；悬停表格时点行、列手柄还能插入、删除、对齐" },
  { group: "other", keys: [k("⌘Z"), t("/"), k("⇧⌘Z")], win: [k("Ctrl+Z"), t("/"), k("Ctrl+Y")], when: "任何时候", what: "撤销 / 重做；光标和滚动位置回到改动的地方" },
  { group: "block", keys: [k("⌘⇧↑"), t("/"), k("⌘⇧↓")], when: "光标在块里", what: "和上一块 / 下一块交换位置；列表项在列表里移动，到了首项 / 末项再按就移出列表" },
  { group: "block", keys: [k("⌘D")], when: "光标在块里", what: "在正下方创建当前块的副本，光标跟到副本里" },
  { group: "block", keys: [k("⌘⌥0"), t("–"), k("⌘⌥9")], win: [k("Ctrl+Shift+0"), t("–"), k("Ctrl+Shift+9")], when: "光标在块里", what: "转换块类型：0 正文、1–3 标题、4 待办、5 无序列表、6 有序列表、7 引用、8 代码块、9 提示框；已经是这个类型再按一次回到正文" },
  { group: "block", keys: [k("点 +"), t("/"), k("⌥+点 +")], win: [k("点 +"), t("/"), k("Alt+点 +")], when: "鼠标悬停在块上（块左侧出现 + ⋮⋮）", what: "在下方 / 上方插入新块并打开斜杠菜单；直接按 Esc 不留空行" },
  { group: "block", keys: [k("点 ⋮⋮"), t("或"), k("右键 ⋮⋮")], when: "鼠标悬停在块上", what: "打开块菜单：转换成、创建副本、上移 / 下移、复制为 Markdown、删除、出卡片；顶部可以直接打字搜索" },
  { group: "block", keys: [k("拖动 ⋮⋮"), t("/"), k("⌥+拖动 ⋮⋮")], win: [k("拖动 ⋮⋮"), t("/"), k("Alt+拖动 ⋮⋮")], when: "鼠标悬停在块上", what: "移动块，蓝线标出落点；按住 ⌥ 放下的是副本；拖到编辑区上下边缘会自动滚动；拖动中按 Esc 取消" },
  // P2-6 拖进上一项当子项 / 大纲里拖动整节；P2-2 折叠标题；P2-1「/转换」
  { group: "block", keys: [k("拖动 ⋮⋮ 往右")], when: "拖动列表项", what: "鼠标越过上一项文字起点 24px，蓝线向右缩进，松手后成为上一项的子项" },
  { group: "block", keys: [k("拖动大纲里的标题")], when: "右侧大纲", what: "整节移动：标题和它下面的内容（折叠着的也算）一起走，只算一步撤销" },
  { group: "block", keys: [k("⌘⌥T")], win: [k("Ctrl+Alt+T")], when: "编辑模式", what: "展开 / 收起全部折叠的标题；悬停 H1–H3 点手柄旁的 ▸ 折叠一节。只在编辑区折叠，不影响保存和推送" },
  { group: "block", keys: [c("/转换"), t("或"), c("/turn")], when: "斜杠菜单", what: "列出全部「转换成」；后面接类型名就地转换当前块，比如 `/转换 h2`" },
  { group: "format", keys: [k("⌘B"), t("/"), k("⌘I"), t("/"), k("⌘U")], when: "选中文字后", what: "加粗 / 斜体 / 下划线，再按一次取消；标题里的加粗也能存下来" },
  { group: "format", keys: [k("⌘E")], when: "选中文字后 · 光标处", what: "行内代码，再按一次取消；没选中时插入一段空的行内代码" },
  { group: "format", keys: [k("⌘⇧S"), t("或"), k("⌘⇧X")], when: "选中文字后", what: "删除线，再按一次取消" },
  { group: "format", keys: [k("⌘⇧H")], when: "选中文字后", what: "主题高亮 `==文字==`，再按一次取消；颜色跟着主题走" },
  { group: "block", keys: [k("点方框")], when: KIND_LABEL.todo, what: "勾选 / 取消勾选，光标不动；源码里在待办上回车续出 `- [ ] `，空待办上回车结束列表" },
  { group: "block", keys: [k("悬停图片")], when: "正文图片", what: "右上角出现「图注 / 替换 / 删除」：图注显示在图片下方，替换时位置和图注不变" },
  { group: "format", keys: [k("⌘K")], when: "选中文字后 · 光标处", what: "给选中的文字加链接；没选中时插入一个链接" },
  { group: "format", keys: [k("⌘B"), t("/"), k("⌘I"), t("/"), k("⌘U"), t("/"), k("⌘E"), t("/"), k("⌘K"), t("/"), k("⌘⇧S"), t("/"), k("⌘⇧H")], when: "源码模式，选中文字后", what: "包上对应的 Markdown 标记：`**`、`*`、`++`、反引号、`[](https://)`、`~~`、`==`" },
  // P0-9 / P1-2 粘贴与复制
  { group: "paste", keys: [k("⌥⇧⌘V")], win: [k("Ctrl+Shift+V")], when: "编辑区", what: "纯文本粘贴：每行一段，不识别 Markdown、不带格式" },
  { group: "paste", keys: [k("⌘V")], when: "选中文字后", what: "剪贴板里是单个网址时，把选中的文字变成链接，文字本身不变" },
  { group: "paste", keys: [k("⌘V")], when: "表格单元格里", what: "从 Excel / Numbers 复制的单元格从当前格开始按位置填入，行不够自动加行" },
  { group: "paste", keys: [k("⌘C"), t("/"), k("⌘X")], when: "编辑区", what: "复制 / 剪切出去的纯文本是 Markdown，粘到公众号后台带主题样式；在两篇文稿之间复制，图片一起带过去" },
  { group: "find", keys: [k("⌘⇧K")], when: "任意工作页", what: "搜索本地文稿、素材和功能" },
  { group: "find", keys: [k("⌘F")], when: "编辑区或标题框", what: "在正文里查找，所有匹配一起高亮" },
  { group: "find", keys: [k("⌘⌥F")], win: [k("Ctrl+H")], when: "编辑区或标题框", what: "查找并替换；「全部替换」只算一步撤销" },
  { group: "find", keys: [k("回车"), t("/"), k("⇧回车")], when: "查找框里", what: "下一个 / 上一个" },
  { group: "find", keys: [k("Esc")], when: "查找框里", what: "关闭查找条，并选中当前那一处" },
  // P1-1 块选择
  { group: "select", keys: [k("Esc")], when: "编辑中，且没有浮层", what: "选中光标所在的块（有文字选区时第一次先收起浮条）；再按一次取消选中" },
  { group: "select", keys: [k("↑"), t("/"), k("↓"), t("·"), k("⇧↑"), t("/"), k("⇧↓")], when: "块选中态", what: "选中上一块 / 下一块；按住 ⇧ 扩大或缩小选区" },
  { group: "select", keys: [k("⇧+点击"), t("/"), k("⌘⇧+点击")], win: [k("Shift+点击"), t("/"), k("Ctrl+Shift+点击")], when: "块选中态 · 正文里", what: "连续选到点的那一块 / 单独加选或减选一块" },
  { group: "select", keys: [k("从页边拖动")], when: "编辑区左右留白处", what: "画框选中碰到的块" },
  { group: "select", keys: [k("⌫"), t("·"), k("⌘C"), t("/"), k("⌘X"), t("·"), k("⌘V")], when: "块选中态", what: "删除所选块；复制 / 剪切（纯文本是 Markdown，HTML 带主题样式）；粘贴到最后一块之后" },
  { group: "select", keys: [k("⌘D"), t("·"), k("⌘⇧↑"), t("/"), k("⌘⇧↓"), t("·"), k("⌘⌥0"), t("–"), k("⌘⌥9")], win: [k("Ctrl+D"), t("·"), k("Ctrl+Shift+↑"), t("/"), k("Ctrl+Shift+↓"), t("·"), k("Ctrl+Shift+0"), t("–"), k("Ctrl+Shift+9")], when: "块选中态", what: "整组创建副本、移动、转换类型" },
  { group: "select", keys: [k("Tab"), t("/"), k("⇧Tab"), t("·"), k("⌘A"), t("·"), k("回车")], when: "块选中态", what: "所选列表项整组缩进 / 退回；选中全文所有块；回到编辑，光标放在第一块末尾" },
  { group: "select", keys: [k("⌘/")], when: "块选中态", what: "打开块菜单，底部显示「已选 n 块 · n 字」；标题的块菜单里有「选中本节」" },
  { group: "other", keys: [k("⌘/")], when: "任何时候（块选中态除外）", what: "在「编辑」和「源码」之间切换" },
  { group: "other", keys: [k("⌘S")], when: "任何时候", what: "立即保存" },
  { group: "other", keys: [k("⌘Enter")], when: "任何时候", what: "打开「推送」面板" },
  { group: "other", keys: [k("⌘⌥/")], when: "任何时候", what: "打开快捷键面板（也可以点编辑区右下角的 ?，或在斜杠菜单里选「快捷键」）" },
  { group: "other", keys: [k("⌘\\")], when: "任何时候", what: "显示 / 隐藏文稿列表" },
  { group: "other", keys: [k("⌘⇧\\")], when: "任何时候", what: "进入 / 退出专注模式；专注模式下按 Esc 也能退出（光标在正文里时，Esc 先用来选中块，再按会依次取消选中、退出专注）" }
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
  close.appendChild(el("span", "slash-hint", keyLabel("esc")));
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
        "在行首或空格后面输入 `/` 就会弹出。直接打字筛选，中文、英文、拼音都认（`/标题`、`/h2`、`/biaoti`）。在一行有字的地方选，会在下面新起一块；选带「· 转换成」的项，则把当前这行整个转换。`/目录` 按文中的二、三级标题插入一段目录，`/快捷键` 打开快捷键面板。"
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
  // P0-3：墨川自己的写法（列表来自 shared/md-syntax.js 的注册表，加了高亮等会自动出现在这里）
  root.appendChild(
    richText(
      "p",
      "syntax-tip",
      `${portableSyntaxLabels().join("、")}是墨川自己的写法：推到掘金、思否、CSDN、博客园这些 Markdown 平台时会自动降级成标准写法，代码里的符号原样保留；下载 .md 和导出 zip 保留原写法。`
    )
  );

  root.appendChild(section("编辑时的按键"));
  // 和快捷键面板同样按 KEY_GROUPS 分组、同样的顺序（UI-20：「格式」在前）；按键按这台电脑的系统显示（UI-52）
  const known = new Set(KEY_GROUPS.map((g) => g.id));
  KEY_GROUPS.forEach((g) => {
    const rows = KEYS.filter((item) => (known.has(item.group) ? item.group : "other") === g.id);
    if (!rows.length) return;
    root.appendChild(el("h3", "eyebrow syntax-key-group", g.label));
    const table = el("div", "syntax-keytable");
    rows.forEach((item) => {
      const line = el("div", "syntax-keyrow");
      // Windows 上按法不同的（如 ⌘⌥F → Ctrl+H）直接显示 Windows 的按法
      line.appendChild(keysEl(!isMac && item.win ? item.win : item.keys));
      line.appendChild(el("span", "syntax-when", keyText(item.when)));
      line.appendChild(richText("span", "syntax-what", item.what));
      table.appendChild(line);
    });
    root.appendChild(table);
  });

  root.appendChild(section("编辑器视图", "只影响这台电脑上的长文编辑器，随时可以改回来。"));
  root.appendChild(viewPrefs());
}

/* 右侧大纲、专注模式的两个可选项（存在 localStorage，编辑器那边实时跟着变） */
const VIEW_PREFS = [
  { name: "outline", title: "右侧大纲", desc: "文中有 2 个以上标题时，在编辑区右侧显示目录，悬停展开、点击跳转。" },
  { name: "typewriter", title: "专注模式 · 打字机滚动", desc: "专注模式下，正在写的那一行始终停在屏幕偏上的位置。" },
  { name: "dim", title: "专注模式 · 非当前段落变淡", desc: "专注模式下，只有光标所在的段落保持正常颜色（只在「编辑」模式生效）。" }
];

function viewPrefs() {
  const box = el("div", "syntax-view-prefs");
  VIEW_PREFS.forEach((p) => {
    const label = el("label", "about-switch");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = getPref(p.name);
    input.addEventListener("change", () => setPref(p.name, input.checked));
    const text = el("span");
    text.appendChild(el("b", "", p.title));
    text.appendChild(el("em", "", p.desc));
    label.append(input, text);
    box.appendChild(label);
  });
  return box;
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
