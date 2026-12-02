/**
 * 墨川 — 公众号主题
 *
 * 一套主题 = 一组排版参数（字号/行高/颜色/引用样式/圆角…），
 * 由 buildStyles() 生成公众号能吃的内联样式。
 *
 * 内置三套（墨川 / 素笺 / 杂志）也可以改参数，存在 localStorage 里；
 * 自定义主题和内置主题同构，只是多了一个可删除的标记。
 */

const STORE_KEY = "inkstream:themes:v1";

const FONT_SANS =
  "-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif";
const FONT_SERIF =
  "'Songti SC','Noto Serif SC','Source Han Serif SC',Georgia,'Times New Roman',serif";

/** 结构骨架：决定标题层级关系、代码块与表格的形态 */
export const STRUCTURES = {
  ink: { label: "墨川（竖线小标题）", short: "墨川版式" },
  plain: { label: "素笺（极简）", short: "素笺版式" },
  magazine: { label: "杂志（居中大标题）", short: "杂志版式" }
};

export const QUOTE_STYLES = {
  bar: "竖线 + 浅底",
  line: "细竖线",
  block: "底色块"
};

export const FONTS = {
  sans: "黑体",
  serif: "宋体"
};

export const DEFAULT_THEMES = [
  {
    id: "ink",
    name: "墨川",
    structure: "ink",
    note: "深墨标题 + 竖线引用，适合技术长文",
    font: "sans",
    size: 15,
    lineHeight: 1.9,
    text: "#37352f",
    heading: "#1d1d1b",
    accent: "#2383e2",
    quote: "bar",
    align: "left",
    radius: 4,
    codeDark: true
  },
  {
    id: "plain",
    name: "素笺",
    structure: "plain",
    note: "几乎没有装饰，字号克制",
    font: "sans",
    size: 15,
    lineHeight: 1.85,
    text: "#2f2f2f",
    heading: "#111111",
    accent: "#2b5d8a",
    quote: "line",
    align: "left",
    radius: 0,
    codeDark: false
  },
  {
    id: "magazine",
    name: "杂志",
    structure: "magazine",
    note: "大标题、居中、图片圆角",
    font: "sans",
    size: 15.5,
    lineHeight: 1.95,
    text: "#2c2a27",
    heading: "#111111",
    accent: "#111111",
    quote: "block",
    align: "center",
    radius: 10,
    codeDark: true
  }
];

const HEADING_OFFSETS = {
  ink: [7, 4, 2, 0],
  plain: [6, 3, 1, 0],
  magazine: [8.5, 4.5, 1.5, 0]
};

/* ------------------------------------------------------------------ */
/* 参数归一化                                                          */
/* ------------------------------------------------------------------ */

const clamp = (v, min, max, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

function cleanHex(value, fallback) {
  const raw = String(value || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    const [r, g, b] = raw.slice(1).split("");
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function normalize(cfg, base) {
  const fallback = base || DEFAULT_THEMES[0];
  const structure = STRUCTURES[cfg?.structure] ? cfg.structure : fallback.structure;
  const out = {
    id: String(cfg?.id || fallback.id),
    name: String(cfg?.name || fallback.name).slice(0, 24) || fallback.name,
    structure,
    note: String(cfg?.note ?? fallback.note ?? "").slice(0, 60),
    font: FONTS[cfg?.font] ? cfg.font : fallback.font,
    size: clamp(cfg?.size, 12, 20, fallback.size),
    lineHeight: clamp(cfg?.lineHeight, 1.4, 2.4, fallback.lineHeight),
    text: cleanHex(cfg?.text, fallback.text),
    heading: cleanHex(cfg?.heading, fallback.heading),
    accent: cleanHex(cfg?.accent, fallback.accent),
    quote: QUOTE_STYLES[cfg?.quote] ? cfg.quote : fallback.quote,
    align: cfg?.align === "center" ? "center" : "left",
    radius: clamp(cfg?.radius, 0, 20, fallback.radius),
    codeDark: cfg?.codeDark == null ? fallback.codeDark : !!cfg.codeDark,
    // 高亮底色（P1-5）：空串 = 跟随强调色的浅色版
    mark: cleanHex(cfg?.mark, ""),
    custom: !!cfg?.custom
  };
  return out;
}

/* ------------------------------------------------------------------ */
/* 存储                                                                */
/* ------------------------------------------------------------------ */

export function themeStoreKey() {
  return STORE_KEY;
}

/* 新建文稿默认用哪套主题：单独存一个 id，删掉主题后自动落回第一套内置 */
const DEFAULT_KEY = "inkstream:default-theme";

export function getDefaultThemeId() {
  let raw = "";
  try {
    raw = localStorage.getItem(DEFAULT_KEY) || "";
  } catch (err) {
    raw = "";
  }
  return raw && findTheme(raw) ? raw : DEFAULT_THEMES[0].id;
}

export function isDefaultTheme(id) {
  return !!id && getDefaultThemeId() === id;
}

export function setDefaultThemeId(id) {
  let target = id;
  if (!target || !findTheme(target)) target = DEFAULT_THEMES[0].id;
  try {
    localStorage.setItem(DEFAULT_KEY, target);
  } catch (err) {
    // 隐私模式下写不进去，下次按内置第一套走
  }
  return target;
}

function readStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch (err) {
    return [];
  }
}

/** 全部主题：内置三套在前（可被覆盖），自定义按创建顺序在后 */
export function listThemes() {
  const stored = readStore().filter((t) => t && t.id);
  const byId = new Map(stored.map((t) => [t.id, t]));
  const out = [];

  DEFAULT_THEMES.forEach((preset) => {
    const hit = byId.get(preset.id);
    // 内置主题的 id 和骨架不跟着存储走，避免改坏后找不回来
    const merged = hit ? { ...preset, ...hit, id: preset.id, structure: preset.structure, custom: false } : preset;
    out.push(normalize(merged, preset));
  });

  stored.forEach((t) => {
    if (DEFAULT_THEMES.some((preset) => preset.id === t.id)) return;
    out.push(normalize({ ...t, custom: true }, DEFAULT_THEMES[0]));
  });

  return out;
}

export function findTheme(id) {
  return listThemes().find((t) => t.id === id) || null;
}

export function isThemeModified(id) {
  const preset = DEFAULT_THEMES.find((t) => t.id === id);
  if (!preset) return false;
  const hit = readStore().find((t) => t.id === id);
  if (!hit) return false;
  const a = normalize({ ...preset, ...hit, structure: preset.structure, id }, preset);
  const b = normalize(preset, preset);
  return JSON.stringify(a) !== JSON.stringify(b);
}

export function newThemeId() {
  return `theme_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/** 写入（新增或覆盖）一个主题，返回规范化后的配置 */
export function saveTheme(cfg) {
  const preset = DEFAULT_THEMES.find((t) => t.id === cfg.id);
  const withId = !preset && !cfg.id ? { ...cfg, id: newThemeId() } : cfg;
  const next = normalize({ ...withId, id: withId.id, custom: !preset }, preset || DEFAULT_THEMES[0]);
  const all = listThemes().map((t) => normalize(t, DEFAULT_THEMES.find((d) => d.id === t.id) || DEFAULT_THEMES[0]));
  const idx = all.findIndex((t) => t.id === next.id);
  if (idx >= 0) all[idx] = next;
  else all.push(next);
  localStorage.setItem(
    STORE_KEY,
    JSON.stringify(all.map((t) => ({ ...t, custom: undefined })))
  );
  clearThemeCache();
  return next;
}

export function deleteTheme(id) {
  if (DEFAULT_THEMES.some((t) => t.id === id)) return false;
  const all = listThemes().filter((t) => t.id !== id);
  localStorage.setItem(STORE_KEY, JSON.stringify(all));
  // 删掉的正好是默认主题：落回内置第一套，别留一个空指
  try {
    if (localStorage.getItem(DEFAULT_KEY) === id) localStorage.removeItem(DEFAULT_KEY);
  } catch (err) {
    // 忽略
  }
  clearThemeCache();
  return true;
}

/** 内置主题恢复默认：把覆盖记录删掉 */
export function resetTheme(id) {
  if (!DEFAULT_THEMES.some((t) => t.id === id)) return false;
  const all = listThemes().filter((t) => t.id !== id);
  localStorage.setItem(STORE_KEY, JSON.stringify(all));
  clearThemeCache();
  return true;
}

/* ------------------------------------------------------------------ */
/* 内联样式                                                            */
/* ------------------------------------------------------------------ */

function styleMap(theme) {
  if (theme && typeof theme === "object") return theme;
  return themeStyles(theme);
}

const TAG_STYLE_KEY = {
  H1: "h1",
  H2: "h2",
  H3: "h3",
  H4: "h4",
  H5: "h4",
  H6: "h4",
  P: "p",
  BLOCKQUOTE: "blockquote",
  UL: "ul",
  OL: "ol",
  LI: "li",
  A: "a",
  STRONG: "strong",
  B: "strong",
  EM: "em",
  I: "em",
  DEL: "del",
  S: "del",
  STRIKE: "del",
  HR: "hr",
  TABLE: "table",
  TH: "th",
  TD: "td",
  IMG: "img",
  MARK: "mark"
};

/** 提示框（P1-4）各类型的样式 key：callout + 类型首字母大写 */
const CALLOUT_STYLE_KEY = {
  note: "calloutNote",
  tip: "calloutTip",
  important: "calloutImportant",
  warning: "calloutWarning",
  caution: "calloutCaution"
};

/** 元素自身属性决定的样式：提示框按类型上底色，待办去掉项目符号、已完成变灰。没有特殊样式返回 null */
function specialStyle(el, theme) {
  if (!el || !el.getAttribute) return null;
  if (el.tagName === "BLOCKQUOTE" && el.hasAttribute("data-callout")) {
    const key = CALLOUT_STYLE_KEY[String(el.getAttribute("data-callout")).toLowerCase()] || "calloutTip";
    return theme[key] || theme.blockquote || "";
  }
  if (el.tagName === "LI" && el.hasAttribute("data-checked")) {
    return (theme.li || "") + (theme.taskItem || "") + (el.getAttribute("data-checked") === "true" ? theme.taskDone || "" : "");
  }
  return null;
}

/**
 * 单个标签在当前主题下的内联样式（编辑区新增块时用）
 * opts.el：传了元素就按它的属性取样式（提示框、待办），见 specialStyle
 */
export function styleFor(tag, themeId, opts = {}) {
  const theme = styleMap(themeId);
  const name = String(tag || "").toUpperCase();
  if (name === "PRE") return theme.pre || "";
  if (name === "CODE") return opts.inPre ? theme.preCode || "" : theme.code || "";
  const special = opts.el ? specialStyle(opts.el, theme) : null;
  if (special != null) return special;
  const key = TAG_STYLE_KEY[name];
  return (key && theme[key]) || "";
}

/** 给一段 HTML 打上内联样式（公众号只认内联样式） */
export function applyStyles(html, themeId) {
  const box = document.createElement("div");
  box.innerHTML = html;
  const theme = styleMap(themeId);

  box.querySelectorAll("*").forEach((el) => {
    const tag = el.tagName;
    if (tag === "PRE") {
      el.setAttribute("style", theme.pre);
      return;
    }
    if (tag === "CODE") {
      const inPre = el.parentElement && el.parentElement.tagName === "PRE";
      el.setAttribute("style", inPre ? theme.preCode : theme.code);
      return;
    }
    const special = specialStyle(el, theme);
    if (special != null) {
      el.setAttribute("style", special + (el.getAttribute("style") || ""));
      return;
    }
    const key = TAG_STYLE_KEY[tag];
    if (key && theme[key]) {
      const existing = el.getAttribute("style") || "";
      el.setAttribute("style", theme[key] + (tag === "P" ? listParagraphMargin(el) : "") + existing);
    }
  });
  return box.innerHTML;
}

/**
 * 松散列表（markdown-it 渲染成 li > p）：列表项里的段落去掉段落外边距，否则公众号上列表项间距会变大；
 * 同一项里还有下一块（第二段、代码块）时留一点间隔。不在列表项里返回空串。
 */
function listParagraphMargin(p) {
  const li = p.parentElement;
  if (!li || li.tagName !== "LI") return "";
  const next = p.nextElementSibling;
  return next && next.tagName !== "UL" && next.tagName !== "OL" ? "margin:0 0 8px;" : "margin:0;";
}


/* ------------------------------------------------------------------ */
/* 生成样式                                                            */
/* ------------------------------------------------------------------ */

const cache = new Map();

export function clearThemeCache() {
  cache.clear();
}

export function makeDraftTheme(partial = {}) {
  return normalize(
    {
      ...DEFAULT_THEMES[0],
      id: newThemeId(),
      name: "新主题",
      note: "",
      custom: true,
      ...partial
    },
    DEFAULT_THEMES[0]
  );
}

function withAlpha(hex, alpha) {
  const h = cleanHex(hex, "#000000").slice(1);
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const round1 = (n) => Math.round(n * 10) / 10;

/** 两个颜色按比例混合，输出 #rrggbb（公众号对 rgba 底色支持不稳，用实色） */
function mixHex(a, b, t) {
  const ha = cleanHex(a, "#000000").slice(1);
  const hb = cleanHex(b, "#ffffff").slice(1);
  const ch = (h, i) => parseInt(h.slice(i, i + 2), 16);
  const out = [0, 2, 4].map((i) => Math.round(ch(ha, i) * (1 - t) + ch(hb, i) * t));
  return "#" + out.map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** 高亮底色（P1-5）：主题里填了就用；没填就是强调色的浅色版 */
export function markColor(cfg) {
  const own = cleanHex(cfg && cfg.mark, "");
  if (own) return own;
  const accent = cleanHex(cfg && cfg.accent, "#2383e2");
  // 很深的强调色（杂志的近黑）冲淡得更多，免得高亮成一块灰
  const h = accent.slice(1);
  const lum = (0.299 * parseInt(h.slice(0, 2), 16) + 0.587 * parseInt(h.slice(2, 4), 16) + 0.114 * parseInt(h.slice(4, 6), 16)) / 255;
  return mixHex(accent, "#ffffff", lum < 0.25 ? 0.86 : 0.8);
}

/** 提示框（P1-4）五种类型的浅底色和左侧色条（色条只在编辑区用，推送样式里不带边框） */
const CALLOUT_TINTS = {
  note: "#eef4fb",
  tip: "#edf7f0",
  important: "#f3effa",
  warning: "#fdf5e6",
  caution: "#fdeeee"
};

function calloutStyles(cfg) {
  const size = round1(cfg.size - 0.5);
  const radius = Math.max(6, Math.min(12, cfg.radius || 6));
  const base = `margin:0 0 20px;padding:14px 18px;border:none;border-radius:${radius}px;color:${cfg.text};font-size:${size}px;line-height:${round1(
    cfg.lineHeight - 0.05
  )};`;
  return {
    callout: base,
    calloutNote: base + `background:${CALLOUT_TINTS.note};`,
    calloutTip: base + `background:${CALLOUT_TINTS.tip};`,
    calloutImportant: base + `background:${CALLOUT_TINTS.important};`,
    calloutWarning: base + `background:${CALLOUT_TINTS.warning};`,
    calloutCaution: base + `background:${CALLOUT_TINTS.caution};`,
    calloutLabel: `margin:0 0 6px;font-size:${size}px;line-height:${round1(cfg.lineHeight - 0.05)};color:${cfg.heading};`
  };
}

function quoteStyle(cfg) {
  const size = round1(cfg.size - 1);
  if (cfg.quote === "line") {
    return `margin:0 0 18px;padding:2px 0 2px 14px;border-left:2px solid #d8d3c8;color:#6f6a60;font-size:${size}px;line-height:1.8;`;
  }
  if (cfg.quote === "block") {
    return `margin:0 0 22px;padding:18px 20px;background:#faf8f4;border-radius:6px;color:#5f594f;font-size:${size}px;line-height:1.9;`;
  }
  return `margin:0 0 20px;padding:14px 16px;background:#f7f7f5;border-left:3px solid #d9d9d6;color:#6b6b6b;font-size:${size}px;line-height:1.85;`;
}

function codeTokens(cfg) {
  if (cfg.codeDark) {
    return {
      inline: "background:rgba(135, 131, 120, 0.15);color:#eb5757;",
      pre: `background:${cfg.structure === "magazine" ? "#16181c" : "#1e2126"};color:#e6edf3;`,
      preCode: "color:#e6edf3;",
      codeSize: 13
    };
  }
  return {
    inline:
      cfg.structure === "magazine"
        ? "background:#f2efe8;color:#a3422f;"
        : "background:#f4f3f0;color:#444;",
    pre: "background:#f7f6f3;color:#333;",
    preCode: "color:#333;",
    codeSize: 12.5
  };
}

function tableStyle(cfg) {
  if (cfg.structure === "magazine") {
    return {
      table: "width:100%;border-collapse:collapse;margin:0 0 24px;font-size:13.5px;",
      th: `border-bottom:2px solid ${cfg.heading};padding:8px 10px;text-align:left;font-weight:700;`,
      td: "border-bottom:1px solid #eae5da;padding:8px 10px;"
    };
  }
  if (cfg.structure === "plain") {
    return {
      table: "width:100%;border-collapse:collapse;margin:0 0 20px;font-size:13.5px;",
      th: "border:1px solid #e6e2d9;padding:7px 9px;text-align:left;font-weight:600;background:#faf9f6;",
      td: "border:1px solid #e6e2d9;padding:7px 9px;"
    };
  }
  return {
    table: "width:100%;border-collapse:collapse;margin:0 0 22px;font-size:13.5px;",
    th: "border:1px solid #e9e9e7;background:#f7f7f5;padding:8px 10px;text-align:left;font-weight:600;",
    td: "border:1px solid #e9e9e7;padding:8px 10px;"
  };
}

function linkStyle(cfg) {
  if (cfg.structure === "plain") return `color:${cfg.accent};text-decoration:underline;`;
  if (cfg.structure === "magazine")
    return `color:${cfg.accent};text-decoration:none;border-bottom:1px solid ${cfg.accent};`;
  return `color:${cfg.accent};text-decoration:none;border-bottom:1px solid ${withAlpha(cfg.accent, 0.35)};`;
}

function horizontalRule(cfg) {
  const color = cfg.structure === "plain" ? "#e6e2d9" : cfg.structure === "magazine" ? "#e8e2d7" : "#e9e9e7";
  return `border:none;border-top:1px solid ${color};margin:${cfg.structure === "ink" ? 30 : 28}px 0;`;
}

/** 各骨架的间距/字重细节：默认值刻意和原来手写的三套保持一致 */
const STRUCT_SPEC = {
  ink: {
    bodyLs: ".4px",
    h1: { weight: 700, margin: "34px 0 18px", lh: 1.5, ls: ".2px" },
    h2: { weight: 700, margin: "32px 0 16px" },
    h3: { weight: 700, margin: "26px 0 12px", lh: 1.6 },
    h4: { weight: 700, margin: "22px 0 10px" },
    strong: 700,
    p: { margin: "0 0 18px", ls: ".4px" },
    list: { margin: "0 0 18px", pad: "1.45em" },
    code: { pad: "2px 5px", radius: 3 },
    pre: { margin: "0 0 22px", pad: "16px 18px", radius: 6 },
    img: { margin: "24px auto" },
    hr: 30
  },
  plain: {
    bodyLs: ".3px",
    h1: { weight: 600, margin: "30px 0 16px", lh: 1.5, ls: "" },
    h2: { weight: 600, margin: "28px 0 14px" },
    h3: { weight: 600, margin: "24px 0 10px", lh: "" },
    h4: { weight: 600, margin: "20px 0 8px" },
    strong: 700,
    p: { margin: "0 0 16px", ls: "" },
    list: { margin: "0 0 16px", pad: "1.4em" },
    code: { pad: "1px 4px", radius: 2 },
    pre: { margin: "0 0 20px", pad: "14px 16px", radius: 4 },
    img: { margin: "20px auto" },
    hr: 26
  },
  magazine: {
    bodyLs: ".5px",
    h1: { weight: 800, margin: "36px 0 22px", lh: 1.4, ls: "1px" },
    h2: { weight: 800, margin: "34px 0 18px" },
    h3: { weight: 700, margin: "28px 0 12px", lh: "" },
    h4: { weight: 700, margin: "22px 0 10px" },
    strong: 800,
    p: { margin: "0 0 20px", ls: "" },
    list: { margin: "0 0 20px", pad: "1.5em" },
    code: { pad: "2px 6px", radius: 3 },
    pre: { margin: "0 0 24px", pad: "18px 20px", radius: 10 },
    img: { margin: "26px auto" },
    hr: 32
  }
};

/**
 * 由配置生成完整的样式表（每个 key 都是可以直接写进 style="" 的字符串）
 */
export function buildStyles(input) {
  const cfg = normalize(input, DEFAULT_THEMES[0]);
  const spec = STRUCT_SPEC[cfg.structure] || STRUCT_SPEC.ink;
  const s = cfg.size;
  const lh = cfg.lineHeight;
  const font = cfg.font === "serif" ? FONT_SERIF : FONT_SANS;
  const [d1, d2, d3] = HEADING_OFFSETS[cfg.structure] || HEADING_OFFSETS.ink;
  const code = codeTokens(cfg);
  const table = tableStyle(cfg);
  const h1 = round1(s + d1);
  const h2 = round1(s + d2);
  const h3 = round1(s + d3);
  const centerHeadings = cfg.structure === "magazine" || cfg.align === "center";

  return {
    id: cfg.id,
    name: cfg.name,
    note: cfg.note,
    accent: cfg.accent,
    textColor: cfg.text,
    body: `font-size:${s}px;line-height:${lh};color:${cfg.text};letter-spacing:${spec.bodyLs};font-family:${font};`,
    h1: `font-size:${h1}px;font-weight:${spec.h1.weight};color:${cfg.heading};margin:${spec.h1.margin};${
      centerHeadings ? "text-align:center;" : ""
    }line-height:${spec.h1.lh};${spec.h1.ls ? `letter-spacing:${spec.h1.ls};` : ""}`,
    h2: `font-size:${h2}px;font-weight:${spec.h2.weight};color:${cfg.heading};margin:${spec.h2.margin};${
      cfg.structure === "ink" && cfg.align !== "center"
        ? `padding-left:11px;border-left:4px solid ${cfg.heading};`
        : ""
    }${centerHeadings ? "text-align:center;" : ""}line-height:1.5;`,
    h3:
      cfg.structure === "magazine"
        ? `font-size:${h3}px;font-weight:${spec.h3.weight};color:${cfg.heading};margin:${spec.h3.margin};padding-bottom:6px;border-bottom:2px solid ${cfg.heading};display:inline-block;`
        : `font-size:${h3}px;font-weight:${spec.h3.weight};color:${
            cfg.structure === "plain" ? cfg.heading : cfg.text
          };margin:${spec.h3.margin};${spec.h3.lh ? `line-height:${spec.h3.lh};` : ""}`,
    h4: `font-size:${s}px;font-weight:${spec.h4.weight};color:${
      cfg.structure === "plain" ? cfg.heading : cfg.text
    };margin:${spec.h4.margin};`,
    p: `margin:${spec.p.margin};font-size:${s}px;line-height:${lh};color:${cfg.text};${
      spec.p.ls ? `letter-spacing:${spec.p.ls};` : ""
    }`,
    blockquote: quoteStyle(cfg),
    ul: `margin:${spec.list.margin};padding-left:${spec.list.pad};`,
    ol: `margin:${spec.list.margin};padding-left:${spec.list.pad};`,
    li: `margin:6px 0;font-size:${s}px;line-height:${round1(lh - 0.05)};color:${cfg.text};`,
    a: linkStyle(cfg),
    strong: `font-weight:${spec.strong};color:${cfg.heading};`,
    em: `font-style:italic;${cfg.structure === "ink" ? "color:#5f5e5b;" : ""}`,
    del: `color:${
      cfg.structure === "plain" ? "#999999" : cfg.structure === "magazine" ? "#9a948a" : "#9b9a97"
    };`,
    code: `${code.inline}padding:${spec.code.pad};border-radius:${spec.code.radius}px;font-size:${
      code.codeSize
    }px;font-family:'SFMono-Regular',Consolas,Menlo,monospace;`,
    pre: `margin:${spec.pre.margin};padding:${spec.pre.pad};${code.pre}border-radius:${spec.pre.radius}px;overflow-x:auto;font-size:13px;line-height:1.7;`,
    preCode: `background:none;${code.preCode}padding:0;font-size:13px;line-height:1.7;font-family:'SFMono-Regular',Consolas,Menlo,monospace;white-space:pre-wrap;word-break:break-word;`,
    img: `display:block;max-width:100%;height:auto;margin:${spec.img.margin};${
      cfg.radius ? `border-radius:${cfg.radius}px;` : ""
    }`,
    hr: `border:none;border-top:1px solid ${
      cfg.structure === "plain" ? "#e6e2d9" : cfg.structure === "magazine" ? "#e8e2d7" : "#e9e9e7"
    };margin:${spec.hr}px 0;`,
    table: table.table,
    th: table.th,
    td: table.td,
    // P1-5 高亮：跟随主题的一种底色
    markColor: markColor(cfg),
    mark: `background-color:${markColor(cfg)};color:inherit;padding:0 2px;border-radius:2px;`,
    // P1-9 图注：图片下面居中的灰色小字
    caption: `margin:0 0 ${spec.p.margin.split(" ")[2] || "18px"};text-align:center;font-size:13px;line-height:1.6;color:#888888;`,
    // P1-8 待办：项目符号去掉（推送时前面写 ☐ / ☑），已完成变灰加删除线
    taskItem: "list-style:none;",
    taskDone: `color:${cfg.structure === "plain" ? "#999999" : "#9b9a97"};text-decoration:line-through;`,
    // P1-4 提示框
    ...calloutStyles(cfg)
  };
}

/** 编辑器/预览/推送统一从这里取当前主题的样式（带缓存） */
export function themeStyles(id) {
  const key = String(id || "ink");
  if (cache.has(key)) return cache.get(key);
  const cfg = findTheme(key) || findTheme("ink") || DEFAULT_THEMES[0];
  const styles = buildStyles(cfg);
  cache.set(key, styles);
  return styles;
}

/** 没有写说明时，用版式和字号兜底 */
export function describeTheme(t) {
  if (t.note) return t.note;
  const s = STRUCTURES[t.structure];
  return `${s ? s.short : "自定义"} · ${t.size}px`;
}

/* ------------------------------------------------------------------ */
/* 主题码：inkstream-theme:v1:<base64(UTF-8 JSON)>                     */
/* ------------------------------------------------------------------ */

export const THEME_CODE_PREFIX = "inkstream-theme:v1:";

/** 主题码只带排版参数，不带 id / custom（导入时一律换新 id） */
const THEME_CODE_FIELDS = [
  "name",
  "note",
  "structure",
  "font",
  "size",
  "lineHeight",
  "text",
  "heading",
  "accent",
  "quote",
  "align",
  "radius",
  "codeDark",
  "mark"
];

function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64) {
  const clean = String(b64 || "")
    .replace(/[\s]/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const padded = clean + "===".slice((clean.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** 把一套主题编码成主题码（中文名先转 UTF-8 字节再 base64） */
export function encodeThemeCode(theme) {
  const preset = DEFAULT_THEMES.find((t) => t.id === theme?.id);
  const cfg = normalize(theme, preset || DEFAULT_THEMES[0]);
  const data = {};
  THEME_CODE_FIELDS.forEach((key) => {
    data[key] = cfg[key];
  });
  return THEME_CODE_PREFIX + bytesToBase64(new TextEncoder().encode(JSON.stringify(data)));
}

/**
 * 解析主题码。允许前后夹着别的文字（比如从公众号回复里整段复制）。
 * 返回经过 normalize() 清洗、去掉 id / custom 的配置；解析失败抛出带中文说明的 Error。
 */
export function decodeThemeCode(input) {
  const raw = String(input || "").slice(0, 8000);
  const at = raw.indexOf(THEME_CODE_PREFIX);
  if (at < 0) {
    if (/inkstream-theme:v\d+:/.test(raw)) throw new Error("这个主题码来自更新的版本，先把墨川更新到最新版再导入");
    throw new Error("没有找到主题码：应以 inkstream-theme:v1: 开头");
  }
  const body = (raw.slice(at + THEME_CODE_PREFIX.length).match(/^[A-Za-z0-9+/=_-]+/) || [""])[0];
  if (!body.trim()) throw new Error("主题码不完整，复制时可能少了一截");

  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(base64ToBytes(body)));
  } catch (e) {
    throw new Error("主题码不完整或已损坏，复制时可能少了一截");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("主题码内容不对");

  const picked = {};
  THEME_CODE_FIELDS.forEach((key) => {
    if (key in data) picked[key] = data[key];
  });
  // 没写说明就留空，别从内置第一套继承一句不相干的说明
  const cfg = normalize({ note: "", ...picked, id: "imported" }, DEFAULT_THEMES[0]);
  delete cfg.id;
  delete cfg.custom;
  return cfg;
}

/** 给选择器用：不带样式字符串，只有元信息 */
export function themeOptions() {
  return listThemes().map((t) => ({
    id: t.id,
    name: t.name,
    note: describeTheme(t),
    structure: t.structure,
    accent: t.accent,
    text: t.text,
    custom: !!t.custom
  }));
}
