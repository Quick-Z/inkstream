/**
 * 墨川 — 墨川私有 Markdown 语法的注册表 + 推送前的降级层（PRD P0-3）
 *
 * 墨川在 CommonMark/GFM 之外加了几种自己的写法（目前是 `++下划线++`，后面还有
 * Callout、`==高亮==`、图注……）。这些写法只有墨川自己的 markdown-it 实例认识：
 *   - 编辑区、预览、公众号等 HTML 平台、卡片：markdown-it 插件把它渲染成 HTML（插件在这里统一注册）；
 *   - 掘金、思否、CSDN、博客园这类 Markdown 平台：推送前用 portableMarkdown() 降级成标准写法；
 *   - 下载 .md、导出 zip：保留原语法，不降级。
 *
 * ── 接入 ──────────────────────────────────────────────────────────────
 *   const md = window.markdownit({...});
 *   useInkstreamSyntax(md);              // 一次挂上所有已注册的语法（别再单独 use(xxxPlugin)）
 *   portableMarkdown(text, md);          // 推到 Markdown 平台前降级；app/pipeline.js 包了一层只传 text 的版本
 *   syntaxUsage(text, md, {portableOnly}) // 稿子里用到了哪些墨川语法（推送面板的灰字提示用）
 *
 * 这个模块不碰 window.markdownit（图文页没加载它），md 实例都由调用方传进来。
 *
 * ── 怎么加一种新语法（给 Callout / 高亮 / 待办 / 图注用）───────────────
 *   在本文件底部「内置语法」里 registerSyntax(def) 一条即可，所有实例自动生效
 *   （registerSyntax 也会补挂到已经 useInkstreamSyntax 过的实例上）。def 的形状：
 *   {
 *     id: "highlight",                  // 唯一 id；插件产出的 token 请设 token.meta = { inkSyntax: id }
 *     label: "高亮",                     // 设置页 / 推送面板里展示的名字
 *     hint: /==/,                       // 可选：源码里不含它就跳过解析（快速路径）。不写则每次都解析
 *     plugin(md) { ... },               // markdown-it 插件本体
 *     portable: {                       // 可选：推到 Markdown 平台时怎么降级；没有就是「原样保留」（如 GFM 待办）
 *       note: "转成加粗",                 // 可选：给人看的降级说明
 *       block(ctx) { ... }              // 可选：块级降级（Callout、图注），见下面 ctx
 *     }
 *   }
 *   行内成对标记（`++x++`、`==x==`）直接用工厂：
 *     registerSyntax(pairedInline({ id: "highlight", label: "高亮", marker: "==", tag: "mark",
 *                                   portable: ["**", "**"], tight: true }));
 *   工厂产出的规则会在解析时调用 markPortable() 记录「这两个标记换成什么」，降级层据此改写源码。
 *   自己写行内规则时也一样：在非 silent 分支里 markPortable(state, from, to, 替换文字)，
 *   from/to 是 state.src 里的下标；如果要对一段子串另起一次 inline.parse，用 parseNested()，
 *   别直接调 state.md.inline.parse（否则下标对不上）。最省事的是像链接规则那样就地
 *   tokenize（改 posMax 再调 state.md.inline.tokenize），下标天然就是 state.src 的。
 *
 *   portable.block(ctx) 的 ctx：
 *     ctx.src / ctx.md / ctx.env / ctx.tokens     降级用的源码（已统一成 \n 换行）和 md.parse 的块级 token
 *     ctx.lineStart(i) / ctx.lineEnd(i) / ctx.lineText(i)   源码第 i 行（0 起，对应 token.map）的起止下标 / 文字
 *     ctx.edit(from, to, text)                    按源码绝对下标替换（from === to 即插入）
 *     ctx.editInline(inlineToken, from, to, text) 按某个 inline token 的 content 下标替换，自动换算回源码；
 *                                                 换算不了（极少数 tab 缩进场景）返回 false 且不改
 *     ctx.sourceOffset(inlineToken, offset)       content 下标 → 源码下标（-1 表示换算不了）
 *     ctx.linePrefix(i)                           第 i 行正文前面的容器前缀原文（"> "、"- "、"> 1. " 等）
 *     ctx.continuationPrefix(i)                   在同一容器里另起一行要用的前缀（引用的 ">" 保留，列表标记换成等宽空格）
 *   例：Callout 把 `> [!TIP] 标题` 的首段 inline token 里 "[!TIP] 标题" 那段换成 "💡 **标题**"：
 *     ctx.editInline(firstInline, 0, markerEnd, "💡 **提示**");
 *   例：图注在图片所在段落后面另起一段（L = 段落最后一行，即 inline.map[1] - 1）：
 *     const p = ctx.continuationPrefix(L);
 *     ctx.edit(ctx.lineEnd(L), ctx.lineEnd(L), "\n" + p.trimEnd() + "\n" + p + 图注文字);
 *   同一处有两个 edit 重叠时，后加的那个会被丢弃（保证不会把源码改坏）。
 *
 * 边界：代码块、行内代码、链接地址、转义写法（`\+\+`）里的标记都由 markdown-it 自己的规则先吃掉，
 * 降级层只改真正被解析成墨川语法的那几个标记，所以这些地方原样保留。
 */

/** 只在降级扫描时挂到 env 上：{ base, edits: [{from, to, text}] } */
const TRACK_KEY = "__inkstreamPortable";

/** 推送时拿 payload.markdown 的平台（其余平台走 HTML segments，不受降级影响） */
export const MARKDOWN_PLATFORM_IDS = ["juejin", "segmentfault", "csdn", "cnblogs"];

const REGISTRY = [];
// 已经 useInkstreamSyntax 过的实例：之后再注册的语法也补挂上去（实例只有页面里那几个，强引用无妨）
const INSTANCES = new Set();

/* ------------------------------------------------------------------ */
/* 注册表                                                              */
/* ------------------------------------------------------------------ */

export function registerSyntax(def) {
  if (!def || !def.id || typeof def.plugin !== "function") {
    throw new TypeError("registerSyntax 需要 { id, plugin }");
  }
  const at = REGISTRY.findIndex((d) => d.id === def.id);
  if (at >= 0) REGISTRY.splice(at, 1, def);
  else REGISTRY.push(def);
  for (const md of INSTANCES) applyDef(md, def);
  return def;
}

/** 已注册的语法（只读副本） */
export function listSyntaxes() {
  return REGISTRY.slice();
}

function applyDef(md, def) {
  if (!md.__inkstreamSyntax) md.__inkstreamSyntax = new Set();
  if (md.__inkstreamSyntax.has(def.id)) return;
  md.__inkstreamSyntax.add(def.id);
  def.plugin(md, def);
}

/** 给一个 markdown-it 实例挂上墨川的全部私有语法；可以重复调用 */
export function useInkstreamSyntax(md) {
  if (!md) return md;
  INSTANCES.add(md);
  for (const def of REGISTRY) applyDef(md, def);
  return md;
}

/* ------------------------------------------------------------------ */
/* 给插件用的小工具                                                     */
/* ------------------------------------------------------------------ */

/**
 * 记录一处降级改写：把 state.src[from, to) 换成 text。只在 portableMarkdown 扫描时生效，平时是空操作。
 * 必须在规则的非 silent 分支里调用。
 */
export function markPortable(state, from, to, text) {
  const track = state && state.env && state.env[TRACK_KEY];
  if (!track) return;
  // markdown-it 自己另起的解析（例如图片 alt 文字）下标对不上，不记
  if (state.src !== track.expect) return;
  track.edits.push({ from: track.base + from, to: track.base + to, text: text == null ? "" : String(text) });
}

/** 对 state.src[from, to) 另起一次 inline.parse，降级用的下标会自动加上偏移 */
export function parseNested(state, from, to, outTokens = state.tokens) {
  const track = state.env && state.env[TRACK_KEY];
  const sub = state.src.slice(from, to);
  const prev = track ? { base: track.base, expect: track.expect } : null;
  if (track && state.src === track.expect) {
    track.base = prev.base + from;
    track.expect = sub;
  }
  try {
    state.md.inline.parse(sub, state.md, state.env, outTokens);
  } finally {
    if (track) Object.assign(track, prev);
  }
}

function isEscaped(src, pos) {
  let n = 0;
  for (let k = pos - 1; k >= 0 && src.charCodeAt(k) === 0x5c; k--) n++;
  return n % 2 === 1;
}

function isWhite(code) {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0xa0 || code === 0x3000;
}

/**
 * 行内成对标记的工厂（`++x++`、`==x==` 这一类）
 * @param {object} o
 * @param {string} o.id
 * @param {string} o.label
 * @param {string} o.marker   两个相同字符，如 "++"
 * @param {string} o.tag      渲染成的 HTML 标签，如 "u"、"mark"
 * @param {[string,string]} [o.portable]  降级时开、闭标记换成什么；默认 ["", ""]（只留文字）
 * @param {string} [o.note]   降级说明
 * @param {boolean} [o.tight] 要求内侧紧贴非空白（`a == b == c` 不算高亮）
 * @param {string} [o.before] 插在哪条行内规则前面，默认 emphasis
 */
export function pairedInline(o) {
  const marker = String(o.marker || "");
  if (marker.length !== 2 || marker[0] !== marker[1]) throw new TypeError("pairedInline 的 marker 要是两个相同字符");
  const code = marker.charCodeAt(0);
  const [openText, closeText] = o.portable || ["", ""];
  const tight = !!o.tight;

  // 找收尾标记：不能越过 posMax（E24：旧版 indexOf 不受 posMax 约束，嵌套解析时会吞掉后面的内容），跳过转义的
  function findCloser(src, from, max) {
    let i = from;
    while (i + 2 <= max) {
      const hit = src.indexOf(marker, i);
      if (hit < 0 || hit + 2 > max) return -1;
      if (isEscaped(src, hit)) {
        i = hit + 1;
        continue;
      }
      return hit;
    }
    return -1;
  }

  function rule(state, silent) {
    const start = state.pos;
    const max = state.posMax;
    const src = state.src;
    if (start + 5 > max) return false;
    if (src.charCodeAt(start) !== code || src.charCodeAt(start + 1) !== code) return false;
    if (src.charCodeAt(start + 2) === code) return false;
    const end = findCloser(src, start + 2, max);
    if (end <= start + 2) return false;
    if (tight && (isWhite(src.charCodeAt(start + 2)) || isWhite(src.charCodeAt(end - 1)))) return false;

    if (silent) {
      state.pos = end + 2;
      return true;
    }

    const open = state.push(`${o.id}_open`, o.tag, 1);
    open.markup = marker;
    open.meta = { inkSyntax: o.id };
    // 像链接规则那样就地 tokenize：里面的粗体斜体照常解析，下标也还是 state.src 的
    const oldMax = state.posMax;
    state.pos = start + 2;
    state.posMax = end;
    state.md.inline.tokenize(state);
    state.pos = end + 2;
    state.posMax = oldMax;
    const close = state.push(`${o.id}_close`, o.tag, -1);
    close.markup = marker;
    close.meta = { inkSyntax: o.id };

    markPortable(state, start, start + 2, openText);
    markPortable(state, end, end + 2, closeText);
    return true;
  }

  return {
    id: o.id,
    label: o.label || o.id,
    hint: o.hint || new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    portable: { note: o.note || "" },
    plugin(md) {
      md.inline.ruler.before(o.before || "emphasis", `inkstream_${o.id}`, rule);
    }
  };
}

/* ------------------------------------------------------------------ */
/* 源码 ↔ inline token 的下标换算                                       */
/* ------------------------------------------------------------------ */

function lineTable(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 0x0a) starts.push(i + 1);
  return starts;
}

/**
 * 给每个 inline token 算出「content 的每一行在源码里从哪个下标开始」。
 * - 段落 / 标题：content 的每一行都是对应源码行去掉容器前缀（"> "、列表缩进）后的后缀，
 *   首行去了前导空白、末行去了行尾空白，所以用 lastIndexOf 定位；
 * - 表格单元格：inline token 没有 map，取所在 tr 的行号，同一行里按顺序往后找。
 */
function buildMappings(src, tokens, starts) {
  const map = new Map();
  const lineEnd = (i) => (i + 1 < starts.length ? starts[i + 1] - 1 : src.length);
  const cursor = new Map();
  let rowLine = -1;
  for (const tok of tokens) {
    if (tok.type === "tr_open" && tok.map) rowLine = tok.map[0];
    if (tok.type !== "inline") continue;
    const inCell = !tok.map;
    const first = inCell ? rowLine : tok.map[0];
    if (first < 0) continue;
    const lines = String(tok.content || "").split("\n");
    const cols = [];
    let ok = true;
    for (let j = 0; j < lines.length; j++) {
      const L = first + j;
      if (L >= starts.length) {
        ok = false;
        break;
      }
      const text = src.slice(starts[L], lineEnd(L));
      const piece = lines[j];
      let at;
      if (inCell) {
        at = text.indexOf(piece, cursor.get(L) || 0);
        if (at >= 0) cursor.set(L, at + piece.length);
      } else {
        at = piece ? text.lastIndexOf(piece) : text.length;
      }
      if (at < 0) {
        ok = false;
        break;
      }
      cols.push(starts[L] + at);
    }
    if (ok) map.set(tok, { lines, cols });
  }
  return map;
}

function toSource(mapping, offset) {
  if (!mapping) return -1;
  let pos = 0;
  for (let j = 0; j < mapping.lines.length; j++) {
    const len = mapping.lines[j].length;
    if (offset <= pos + len) return mapping.cols[j] + (offset - pos);
    pos += len + 1; // "\n"
  }
  return -1;
}

/* ------------------------------------------------------------------ */
/* 降级                                                                */
/* ------------------------------------------------------------------ */

/** 行首的容器前缀：引用的 >，以及后面跟空白的列表标记 */
const CONTAINER_PREFIX = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$))[ \t]?)*[ \t]*/;

function hintHit(src, defs) {
  return defs.some((d) => !(d.hint instanceof RegExp) || d.hint.test(src));
}

function normalizeNewlines(s) {
  return String(s == null ? "" : s).replace(/\r\n?/g, "\n");
}

/**
 * 推到 Markdown 平台前，把墨川私有语法降成 CommonMark/GFM。
 * 代码块、行内代码、转义写法原样保留；没用到私有语法时原样返回（连换行都不动）。
 * @param {string} markdown
 * @param {object} md  调用过 useInkstreamSyntax 的 markdown-it 实例
 * @returns {string}
 */
export function portableMarkdown(markdown, md) {
  const raw = String(markdown == null ? "" : markdown);
  if (!raw || !md) return raw;
  const defs = REGISTRY.filter((d) => d.portable && md.__inkstreamSyntax && md.__inkstreamSyntax.has(d.id));
  if (!defs.length || !hintHit(raw, defs)) return raw;

  const src = normalizeNewlines(raw);
  const env = {};
  let tokens;
  try {
    tokens = md.parse(src, env);
  } catch (e) {
    console.warn("[inkstream] 降级解析失败，按原文推送", e);
    return raw;
  }
  const starts = lineTable(src);
  const mappings = buildMappings(src, tokens, starts);
  const edits = [];
  const pushEdit = (from, to, text) => {
    if (!(from >= 0) || !(to >= from) || to > src.length) return false;
    edits.push({ from, to, text: text == null ? "" : String(text), seq: edits.length });
    return true;
  };

  // 1) 行内：每个 inline token 再单独解析一遍，收集规则记下的改写，换算回源码下标
  for (const tok of tokens) {
    if (tok.type !== "inline" || !tok.content) continue;
    const track = { base: 0, expect: tok.content, edits: [] };
    env[TRACK_KEY] = track;
    try {
      md.inline.parse(tok.content, md, env, []);
    } catch (e) {
      track.edits = [];
    }
    delete env[TRACK_KEY];
    if (!track.edits.length) continue;
    const mapping = mappings.get(tok);
    const mapped = track.edits.map((e) => [toSource(mapping, e.from), toSource(mapping, e.to), e.text]);
    // 一个 token 里只要有一处换算不了，这个 token 整体不动（宁可留着标记，也不改坏）
    if (mapped.some(([a, b]) => a < 0 || b < a)) continue;
    mapped.forEach(([a, b, text]) => pushEdit(a, b, text));
  }

  // 2) 块级：交给各语法自己的 portable.block
  const blockDefs = defs.filter((d) => typeof d.portable.block === "function");
  if (blockDefs.length) {
    const lineEnd = (i) => (i + 1 < starts.length ? starts[i + 1] - 1 : src.length);
    const linePrefix = (i) => {
      if (i >= starts.length) return "";
      const m = CONTAINER_PREFIX.exec(src.slice(starts[i], lineEnd(i)));
      return m ? m[0] : "";
    };
    const ctx = {
      src,
      md,
      env,
      tokens,
      lineStart: (i) => starts[i] ?? src.length,
      lineEnd,
      lineText: (i) => (i < starts.length ? src.slice(starts[i], lineEnd(i)) : ""),
      linePrefix,
      continuationPrefix: (i) => linePrefix(i).replace(/[-+*]|\d{1,9}[.)]/g, (m) => " ".repeat(m.length)),
      edit: (from, to, text) => pushEdit(from, to, text),
      sourceOffset: (tok, offset) => toSource(mappings.get(tok), offset),
      editInline: (tok, from, to, text) => {
        const a = toSource(mappings.get(tok), from);
        const b = toSource(mappings.get(tok), to);
        if (a < 0 || b < a) return false;
        return pushEdit(a, b, text);
      }
    };
    for (const def of blockDefs) {
      try {
        def.portable.block(ctx);
      } catch (e) {
        console.warn(`[inkstream] ${def.id} 的降级规则出错，跳过`, e);
      }
    }
  }

  if (!edits.length) return raw;

  // 从前往后拼；重叠的后加 edit 丢掉，同一点的插入按添加顺序
  edits.sort((a, b) => a.from - b.from || a.to - b.to || a.seq - b.seq);
  let out = "";
  let pos = 0;
  for (const e of edits) {
    if (e.from < pos) continue;
    out += src.slice(pos, e.from) + e.text;
    pos = e.to;
  }
  return out + src.slice(pos);
}

/**
 * 稿子里用到了哪些墨川语法（按注册顺序去重）。
 * 插件产出的 token（块级或行内）带 meta.inkSyntax 才能被认出来。
 * @param {{portableOnly?: boolean}} [opts]  只要「推到 Markdown 平台时会被降级」的那些
 * @returns {Array<{id:string, label:string, note:string}>}
 */
export function syntaxUsage(markdown, md, opts = {}) {
  const src = String(markdown == null ? "" : markdown);
  if (!src || !md || !md.__inkstreamSyntax) return [];
  const defs = REGISTRY.filter((d) => md.__inkstreamSyntax.has(d.id) && (!opts.portableOnly || d.portable));
  if (!defs.length || !hintHit(src, defs)) return [];
  let tokens;
  try {
    tokens = md.parse(normalizeNewlines(src), {});
  } catch (e) {
    return [];
  }
  const seen = new Set();
  const walk = (list) => {
    for (const t of list || []) {
      const id = t.meta && t.meta.inkSyntax;
      if (id) seen.add(id);
      if (t.children) walk(t.children);
    }
  };
  walk(tokens);
  return defs
    .filter((d) => seen.has(d.id))
    .map((d) => ({ id: d.id, label: d.label || d.id, note: (d.portable && d.portable.note) || "" }));
}

/** 设置页用：会被降级的语法名（「下划线、高亮」） */
export function portableSyntaxLabels() {
  return REGISTRY.filter((d) => d.portable).map((d) => d.label || d.id);
}

/* ------------------------------------------------------------------ */
/* 内置语法（新语法往这里加）                                           */
/* ------------------------------------------------------------------ */

/**
 * 下划线 `++文字++`（原 shared/underline.js）
 * 编辑器里的 <u> 序列化成 ++文字++；渲染成 <u>；推到 Markdown 平台时只留文字。
 * 只处理同一个行内块里的成对标记，不跨段落；代码块、行内代码、`\+\+` 不受影响。
 */
export const UNDERLINE = registerSyntax(
  pairedInline({ id: "underline", label: "下划线", marker: "++", tag: "u", portable: ["", ""], note: "只留文字" })
);

/** 兼容旧的单独插件写法：md.use(underlinePlugin) 等价于只挂下划线（新代码请用 useInkstreamSyntax） */
export function underlinePlugin(md) {
  applyDef(md, UNDERLINE);
}

/* ---------------- 给降级用：普通文字写进 Markdown 前的转义 ---------------- */

/** 一段纯文字（图注、Callout 标题）写进 Markdown 正文：符号转义，行首的块标记也转义 */
export function escapeMarkdownText(text) {
  return String(text == null ? "" : text)
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_[\]<>~|]/g, "\\$&")
    .replace(/(\+\+|==)/g, (m) => "\\" + m[0] + "\\" + m[1])
    .replace(/^(\s*)([#>+-]|\d{1,9}[.)])(?=\s|$)/, "$1\\$2");
}

/**
 * 高亮 `==文字==`（P1-5）
 * 编辑区里是 <mark>，颜色跟着主题（themes.js 的 mark 样式）；推到公众号时 pipeline 把它换成带底色的 span，
 * 头条号、知乎、值得买、51CTO 先降成加粗；推到 Markdown 平台降成 `**文字**`。
 * 两侧必须紧贴非空白（`a == b == c` 不算高亮）；`\=\=` 是字面文字。
 */
export const HIGHLIGHT = registerSyntax(
  pairedInline({ id: "highlight", label: "高亮", marker: "==", tag: "mark", portable: ["**", "**"], tight: true, note: "转成加粗" })
);

/* ---------------- Callout 提示框（P1-4） ---------------- */

/**
 * 五种提示框：GitHub Alerts 的写法 `> [!TIP]`，后面可以跟一个自定义标题（Obsidian 风格 `> [!TIP] 划重点`）。
 * emoji + label 是默认标题；自定义标题替换 label，emoji 不变。
 */
export const CALLOUT_TYPES = [
  { id: "note", emoji: "ℹ️", label: "说明" },
  { id: "tip", emoji: "💡", label: "提示" },
  { id: "important", emoji: "📌", label: "重点" },
  { id: "warning", emoji: "⚠️", label: "注意" },
  { id: "caution", emoji: "❗", label: "警告" }
];

const CALLOUT_BY_ID = new Map(CALLOUT_TYPES.map((t) => [t.id, t]));

/** 类型 id 规范化：认大小写，不认识的返回 "" */
export function calloutType(id) {
  const key = String(id || "").trim().toLowerCase();
  return CALLOUT_BY_ID.has(key) ? key : "";
}

export function calloutInfo(id) {
  return CALLOUT_BY_ID.get(calloutType(id)) || CALLOUT_BY_ID.get("tip");
}

/** 提示框首行显示的文字：「💡 提示」或「💡 划重点」 */
export function calloutLabel(id, title) {
  const info = calloutInfo(id);
  const t = String(title || "").replace(/\s+/g, " ").trim();
  return `${info.emoji} ${t || info.label}`;
}

const CALLOUT_MARKER = /^\[!(note|tip|important|warning|caution)\][ \t]*([^\n]*)/i;

function calloutRule(state) {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length - 2; i++) {
    const open = tokens[i];
    if (open.type !== "blockquote_open") continue;
    const para = tokens[i + 1];
    const inl = tokens[i + 2];
    if (para.type !== "paragraph_open" || inl.type !== "inline") continue;
    const m = CALLOUT_MARKER.exec(inl.content || "");
    if (!m) continue;
    const type = m[1].toLowerCase();
    const title = m[2].trim();
    open.attrSet("data-callout", type);
    if (title) open.attrSet("data-callout-title", title);
    const nl = inl.content.indexOf("\n");
    const line = para.map ? para.map[0] : open.map ? open.map[0] : -1; // 标记所在的源码行（降级用）
    open.meta = { ...(open.meta || {}), inkSyntax: "callout", callout: { type, title, joined: nl >= 0, line } };
    if (nl >= 0) {
      // 标记行之后紧跟着的正文：去掉标记那一行，行号跟着下移，降级层的下标换算才对得上
      inl.content = inl.content.slice(nl + 1);
      if (inl.map) inl.map = [inl.map[0] + 1, inl.map[1]];
      if (para.map) para.map = [para.map[0] + 1, para.map[1]];
      continue;
    }
    inl.content = "";
    // 只有标记的首段：后面还有别的块就整段去掉；整个提示框只有标记时留一个空段落（编辑区要能放光标）
    const close = tokens[i + 3];
    const after = tokens[i + 4];
    if (close && close.type === "paragraph_close" && after && after.type !== "blockquote_close") {
      tokens.splice(i + 1, 3);
    }
  }
}

export const CALLOUT = registerSyntax({
  id: "callout",
  label: "提示框",
  hint: /\[!/,
  plugin(md) {
    md.core.ruler.after("block", "inkstream_callout", calloutRule);
  },
  portable: {
    note: "转成带图标的加粗首行 + 普通引用",
    // `> [!TIP] 标题` → `> 💡 **标题**`；标记行后面紧跟着正文时，中间补一个空的 `>`，标签自成一段
    block(ctx) {
      for (const tok of ctx.tokens) {
        if (tok.type !== "blockquote_open" || !tok.meta || !tok.meta.callout) continue;
        const L = tok.meta.callout.line;
        if (!(L >= 0)) continue;
        const prefix = ctx.linePrefix(L);
        const rest = ctx.lineText(L).slice(prefix.length);
        if (!CALLOUT_MARKER.test(rest)) continue;
        const { type, title, joined } = tok.meta.callout;
        const info = calloutInfo(type);
        let text = `${info.emoji} **${escapeMarkdownText(title || info.label)}**`;
        if (joined) text += "\n" + ctx.continuationPrefix(L).trimEnd();
        ctx.edit(ctx.lineStart(L) + prefix.length, ctx.lineEnd(L), text);
      }
    }
  }
});

/* ---------------- 待办（GFM 任务列表，P1-8） ---------------- */

const TASK_MARKER = /^\[([ xX])\](?:[ \t]+|$|(?=\n))/;

/**
 * 列表项第一段以 `[ ]` / `[x]` 开头：li 上标 data-checked="false|true"，正文里去掉这个标记。
 * 在 token 层识别，所以转义写的字面 `\[ \]` 不会被当成待办（E20）。
 * 推到 Markdown 平台原样保留（GFM 就认），所以没有 portable。
 */
function taskRule(state) {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    const inl = tokens[i];
    if (inl.type !== "inline") continue;
    if (tokens[i - 1].type !== "paragraph_open" || tokens[i - 2].type !== "list_item_open") continue;
    const m = TASK_MARKER.exec(inl.content || "");
    if (!m) continue;
    const kids = inl.children || [];
    const first = kids[0];
    if (!first || first.type !== "text" || !/^\[[ xX]\]/.test(first.content)) continue;
    first.content = first.content.replace(/^\[[ xX]\][ \t]*/, "");
    // 标记后面紧跟换行：把开头的软换行也去掉
    if (!first.content && kids[1] && kids[1].type === "softbreak") kids.splice(0, 2);
    else if (!first.content) kids.splice(0, 1);
    const li = tokens[i - 2];
    li.attrSet("data-checked", /x/i.test(m[1]) ? "true" : "false");
    li.meta = { ...(li.meta || {}), inkSyntax: "task" };
  }
}

export const TASK = registerSyntax({
  id: "task",
  label: "待办",
  hint: /\[[ xX]\]/,
  plugin(md) {
    md.core.ruler.after("inline", "inkstream_task", taskRule);
  }
});

/* ---------------- 图注（图片 title，P1-9） ---------------- */

/** 图片 title 就是图注：`![alt](src "图注")`。这里只给 token 打标记（推送面板提示用），渲染交给 pipeline */
function captionRule(state) {
  for (const tok of state.tokens) {
    if (tok.type !== "inline" || !tok.children) continue;
    for (const child of tok.children) {
      if (child.type !== "image") continue;
      const title = child.attrGet("title");
      if (title && title.trim()) child.meta = { ...(child.meta || {}), inkSyntax: "caption" };
    }
  }
}

/** 一个 inline token 里带图注的图片标题（按出现顺序） */
export function imageCaptions(inlineToken) {
  const out = [];
  const walk = (list) => {
    for (const c of list || []) {
      if (c.type === "image") {
        const t = String(c.attrGet("title") || "").trim();
        if (t) out.push(t);
      }
      if (c.children) walk(c.children);
    }
  };
  walk(inlineToken && inlineToken.children);
  return out;
}

export const CAPTION = registerSyntax({
  id: "caption",
  label: "图注",
  hint: /!\[[^\]]*\]\([^)\n]*\s["'(]/,
  plugin(md) {
    md.core.ruler.after("inline", "inkstream_caption", captionRule);
  },
  portable: {
    note: "图片下面另起一段文字",
    // 图片所在段落后面另起一段图注文字；title 原样保留（多数平台只当悬停提示）
    block(ctx) {
      for (let i = 1; i < ctx.tokens.length; i++) {
        const tok = ctx.tokens[i];
        if (tok.type !== "inline" || !tok.map || ctx.tokens[i - 1].type !== "paragraph_open") continue;
        const caps = imageCaptions(tok);
        if (!caps.length) continue;
        const L = tok.map[1] - 1;
        const p = ctx.continuationPrefix(L);
        ctx.edit(ctx.lineEnd(L), ctx.lineEnd(L), "\n" + p.trimEnd() + "\n" + p + escapeMarkdownText(caps.join(" / ")));
      }
    }
  }
});
