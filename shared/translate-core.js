/**
 * 墨川 — 本地翻译（浏览器内置 Translator API）
 *
 * 为什么走浏览器：翻译只是把手上这篇稿子换个语言，正文不该出网。Chrome 138 起
 * 内置设备端翻译模型，扩展页面里直接能用，免费、离线、不花 Key。
 *
 * ⚠️ 限制（都来自官方文档，改之前先看一遍）：
 *   - Chrome 138+ / Edge 148+，只有桌面端；移动端、Firefox、Safari 都没有；
 *   - 不在 Worker / Service Worker 里，所以要放在 app 页面里跑，别引进 background.js；
 *   - 某个语言对第一次用要下语言包，下载必须由用户手势触发（点「开始翻译」）；
 *   - 语言对不保证齐全，必须先问 availability()，别硬来。
 *
 * 这个文件只管「翻什么、怎么拼回去」，不碰 DOM，方便 node 里直接跑。
 * 除了正文文字，别的都不动：代码块、图片行、分隔线、HTML、链接地址、行内代码、强调符号。
 * 强调符号用 {{n}} 占位符保住位置，翻完再放回去；占位符被模型吃掉就宁可这一小段不翻，
 * 也不吐出一段坏 markdown。
 */

/** 目标语言：code 是 BCP 47，name 给人看，native 给「能认但不确定」的人看 */
export const TRANSLATE_LANGS = [
  { code: "zh", name: "简体中文", native: "简体中文" },
  { code: "zh-Hant", name: "繁体中文", native: "繁體中文" },
  { code: "en", name: "英语", native: "English" },
  { code: "ja", name: "日语", native: "日本語" },
  { code: "ko", name: "韩语", native: "한국어" },
  { code: "es", name: "西班牙语", native: "Español" },
  { code: "fr", name: "法语", native: "Français" },
  { code: "de", name: "德语", native: "Deutsch" },
  { code: "pt", name: "葡萄牙语", native: "Português" },
  { code: "ru", name: "俄语", native: "Русский" },
  { code: "it", name: "意大利语", native: "Italiano" },
  { code: "ar", name: "阿拉伯语", native: "العربية" },
  { code: "hi", name: "印地语", native: "हिन्दी" },
  { code: "th", name: "泰语", native: "ไทย" },
  { code: "vi", name: "越南语", native: "Tiếng Việt" },
  { code: "id", name: "印度尼西亚语", native: "Bahasa Indonesia" },
  { code: "tr", name: "土耳其语", native: "Türkçe" },
  { code: "nl", name: "荷兰语", native: "Nederlands" },
  { code: "pl", name: "波兰语", native: "Polski" },
  { code: "sv", name: "瑞典语", native: "Svenska" },
  { code: "da", name: "丹麦语", native: "Dansk" },
  { code: "no", name: "挪威语", native: "Norsk" },
  { code: "fi", name: "芬兰语", native: "Suomi" },
  { code: "cs", name: "捷克语", native: "Čeština" },
  { code: "sk", name: "斯洛伐克语", native: "Slovenčina" },
  { code: "hu", name: "匈牙利语", native: "Magyar" },
  { code: "ro", name: "罗马尼亚语", native: "Română" },
  { code: "bg", name: "保加利亚语", native: "Български" },
  { code: "uk", name: "乌克兰语", native: "Українська" },
  { code: "el", name: "希腊语", native: "Ελληνικά" },
  { code: "hr", name: "克罗地亚语", native: "Hrvatski" },
  { code: "lt", name: "立陶宛语", native: "Lietuvių" },
  { code: "sl", name: "斯洛文尼亚语", native: "Slovenščina" },
  { code: "he", name: "希伯来语", native: "עברית" },
  { code: "bn", name: "孟加拉语", native: "বাংলা" },
  { code: "ta", name: "泰米尔语", native: "தமிழ்" },
  { code: "te", name: "泰卢固语", native: "తెలుగు" },
  { code: "kn", name: "卡纳达语", native: "ಕನ್ನಡ" },
  { code: "mr", name: "马拉地语", native: "मराठी" }
];

const LANG_BY_CODE = new Map(TRANSLATE_LANGS.map((l) => [l.code, l]));

// 不用空格分词的语言：译文里不该被塞进空格
const NO_SPACE_LANGS = new Set(["zh", "zh-Hant", "ja", "ko", "th"]);

/** 目标语言是否用空格分词（决定强调符号外侧要不要补空格） */
export function usesSpaces(code) {
  return !NO_SPACE_LANGS.has(code);
}

/** 语言代码 → 中文名；不认识的代码原样返回 */
export function langName(code) {
  const hit = LANG_BY_CODE.get(code);
  return hit ? hit.name : String(code || "");
}

/* ------------------------------------------------------------------ */
/* 能力探测                                                             */
/* ------------------------------------------------------------------ */

/** 这个浏览器有没有内置翻译（只是「有接口」，不代表语言对可用） */
export function hasTranslator() {
  try {
    return typeof self !== "undefined" && "Translator" in self && !!self.Translator;
  } catch (e) {
    return false;
  }
}

/**
 * 语言对的状态：available / downloadable / downloading / unavailable。
 * 没有接口时返回 unsupported，调用方据此给不同的提示。
 */
export async function pairState(sourceLanguage, targetLanguage) {
  if (!hasTranslator()) return "unsupported";
  try {
    return await self.Translator.availability({ sourceLanguage, targetLanguage });
  } catch (e) {
    return "unavailable";
  }
}

/* ------------------------------------------------------------------ */
/* 语言识别                                                             */
/* ------------------------------------------------------------------ */

// 简体里几乎不会出现、繁体里很常见的字，用来区分 zh / zh-Hant
const HANT_CHARS = "們這個說時對學國會來為麼現發點樣語隻與並無還沒讓給應該歡經濟歷開關問題質變處務員動區間聲車書見覺傳讀寫經濟樂觀點線張總結紅綠藍黃頭條頁網絡資訊電視電話號碼";

/** 拉丁字母语言的常见词：够把英/西/法/德/葡/意分清，不追求精确 */
const LATIN_HINTS = {
  es: ["el", "la", "los", "las", "que", "y", "una", "para", "con", "por", "pero", "como", "más", "esto", "también"],
  fr: ["le", "la", "les", "des", "une", "et", "que", "pour", "avec", "dans", "sur", "mais", "comme", "nous", "vous", "cette"],
  de: ["der", "die", "das", "und", "ist", "nicht", "mit", "für", "auf", "auch", "sich", "wird", "eine", "einen", "aber"],
  pt: ["o", "a", "os", "as", "que", "e", "uma", "para", "com", "por", "não", "como", "mais", "isso", "você"],
  it: ["il", "lo", "la", "gli", "le", "che", "e", "una", "per", "con", "non", "come", "più", "questo", "anche"],
  nl: ["de", "het", "een", "en", "van", "niet", "met", "voor", "dat", "zijn", "maar", "ook"],
  en: ["the", "and", "of", "to", "in", "is", "that", "for", "with", "this", "you", "are", "but", "not", "have"]
};

/**
 * 猜原文语言（拿不准就用它当默认值，对话框里还能手动改）。
 * 先用字符集把 CJK / 西里尔 / 阿拉伯 / 泰文分开，拉丁字母再按常用词打分。
 */
export function guessLanguage(text) {
  const s = String(text || "");
  if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(s)) return "ko";
  if (/[\u3040-\u30FF]/.test(s)) return "ja";
  if (/[\u0400-\u04FF]/.test(s)) return "ru";
  if (/[\u0600-\u06FF]/.test(s)) return "ar";
  if (/[\u0E00-\u0E7F]/.test(s)) return "th";
  if (/[\u0900-\u097F]/.test(s)) return "hi";

  // 中文稿子里常常夹着英文品牌名、代码；反过来英文稿子也可能留着中文 #话题。
  // 所以不比「有没有」，比谁的字多：汉字占不到正文的三分之一就按拉丁语言判。
  const han = (s.match(/[\u4E00-\u9FFF]/g) || []).length;
  const latin = (s.match(/[A-Za-z]/g) || []).length;
  if (han && han >= latin * 0.6) {
    let hant = 0;
    for (const ch of s) if (HANT_CHARS.includes(ch)) hant += 1;
    return hant >= 3 ? "zh-Hant" : "zh";
  }
  if (!latin) return "en";

  const words = s.toLowerCase().match(/[a-zà-ÿ']+/g) || [];
  if (!words.length) return "en";
  const score = {};
  Object.keys(LATIN_HINTS).forEach((code) => (score[code] = 0));
  for (const w of words) {
    for (const code of Object.keys(LATIN_HINTS)) {
      if (LATIN_HINTS[code].includes(w)) score[code] += 1;
    }
  }
  let best = "en";
  let top = 0;
  Object.keys(score).forEach((code) => {
    if (score[code] > top) {
      top = score[code];
      best = code;
    }
  });
  return best;
}

/* ------------------------------------------------------------------ */
/* 占位符：把不该翻的东西换成 {{n}}，翻完放回去                          */
/* ------------------------------------------------------------------ */

const INLINE_PROTECT_SRC = [
  "(!\\[[^\\]]*\\]\\([^)]*\\))", // 图片（整块，图注也不翻）
  "(`{1,3}[^`]*`{1,3})", // 行内代码
  "(\\]\\([^)]*\\))", // 链接地址（含 title）
  "(<(?:https?:\\/\\/|mailto:)[^>\\s]*>)", // 自动链接
  "(\\*\\*\\*|\\*\\*|\\*|___|__|_|~~|\\+\\+|==)" // 加粗 / 斜体 / 下划线 / 高亮 / 删除线
].join("|");

function tokenRe({ hashtags = false } = {}) {
  // #话题 只在图文里保护（小红书的话题要原样留着，翻了就对不上）
  const src = hashtags ? `${INLINE_PROTECT_SRC}|(#\\p{L}[\\p{L}\\p{N}_]{0,60})` : INLINE_PROTECT_SRC;
  return new RegExp(src, hashtags ? "gu" : "g");
}

function protectInline(text, opts) {
  const tokens = [];
  const re = tokenRe(opts);
  // 同一行里成对的强调符号：第 1、3、5… 个是开标记，第 2、4… 个是闭标记
  const seen = new Map();
  let out = "";
  let last = 0;
  for (;;) {
    const m = re.exec(text);
    if (!m) break;
    out += text.slice(last, m.index);
    const raw = m[0];
    let open = null;
    if (MARKER_TOKEN_RE.test(raw)) {
      const n = seen.get(raw) || 0;
      seen.set(raw, n + 1);
      open = n % 2 === 0;
    }
    tokens.push({ raw, open });
    out += `{{${tokens.length - 1}}}`;
    last = m.index + raw.length;
  }
  out += text.slice(last);
  return { text: out, tokens };
}

const MARKER_TOKEN_RE = /^(\*{1,3}|_{1,3}|~~|\+\+|==)$/;

/**
 * 模型偶尔会把 {{0}} 啃掉一个花括号（{0}}、{{0}、｛｛0｝｝）。先修一遍再核对，
 * 不然一个字的小损伤就整段白翻。
 */
function repairTokens(text, count) {
  let out = String(text || "").replace(/｛/g, "{").replace(/｝/g, "}");
  for (let i = 0; i < count; i += 1) {
    out = out.replace(new RegExp(`\\{\\{?\\s*${i}\\s*\\}?\\}`, "g"), `{{${i}}}`);
  }
  return out;
}

/**
 * 放回占位符。
 * - 链接地址、行内代码、图片这类丢了就整段不用（宁可留原文，也不弄坏链接）；
 * - 加粗 / 高亮这类强调符号丢了，就把这一种符号全部摘掉、照样用译文（少个加粗，好过整段不翻）。
 * @param {{spaced?:boolean}} [opts] spaced = 目标语言用空格分词（英法德西…），
 *        这时要在强调符号外侧补回空格：中文原文没有空格，翻成英文就会粘成 but**film**is
 * @returns {{ok:boolean, text:string, softened?:boolean}}
 */
function restoreInline(text, tokens, opts = {}) {
  const spaced = !!opts.spaced;
  let out = repairTokens(text, tokens.length);

  const broken = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (out.split(`{{${i}}}`).length - 1 !== 1) broken.push(i);
  }
  if (broken.some((i) => !MARKER_TOKEN_RE.test(tokens[i].raw))) return { ok: false, text: "" };

  let softened = false;
  if (broken.length) {
    softened = true;
    const dropTypes = new Set(broken.map((i) => tokens[i].raw));
    for (let i = 0; i < tokens.length; i += 1) {
      if (!dropTypes.has(tokens[i].raw)) continue;
      out = out.split(`{{${i}}}`).join("");
    }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!out.includes(`{{${i}}}`)) continue;
    // 链接地址永远紧跟正文：`[文字](url)` 的 `]` 和前面的字之间不该有空格
    if (tok.raw.startsWith("]")) {
      out = out.replace(new RegExp(`\\s+${escapeRe(`{{${i}}}`)}`, "g"), `{{${i}}}`);
      continue;
    }
    if (!MARKER_TOKEN_RE.test(tok.raw)) continue;
    const token = `{{${i}}}`;
    const esc = escapeRe(token);
    if (tok.open === true) {
      // 开标记：里面贴紧，外面（拉丁字母前）补一个空格
      out = out.replace(new RegExp(`${esc}\\s+`, "g"), token);
      if (spaced) out = out.replace(new RegExp(`([A-Za-z0-9])${esc}`, "g"), `$1 ${token}`);
    } else if (tok.open === false) {
      // 闭标记：里面贴紧，外面（拉丁字母后）补一个空格
      out = out.replace(new RegExp(`\\s+${esc}`, "g"), token);
      if (spaced) out = out.replace(new RegExp(`${esc}([A-Za-z0-9])`, "g"), `${token} $1`);
    }
  }
  for (let i = 0; i < tokens.length; i += 1) {
    out = out.split(`{{${i}}}`).join(tokens[i].raw);
  }
  // 模型可能把一行拆成两行；这里每段本来就是同一行
  return { ok: true, text: out.replace(/\s*\n\s*/g, " "), softened };
}

function escapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* ------------------------------------------------------------------ */
/* 拆分：markdown / 纯文本                                              */
/* ------------------------------------------------------------------ */

function makePlan(pieces, slots) {
  return {
    /** 要送翻译的片段：{ index, text }（text 已经用 {{n}} 遮好） */
    slots: slots.map((s) => ({ index: s.index, text: s.text })),
    /**
     * @param {string[]} texts 按 slots 顺序的回包
     * @returns {{ text: string, skipped: number[] }} skipped 是没敢用译文的那几段
     */
    build(texts, opts = {}) {
      const skipped = [];
      let softened = 0;
      let out = "";
      for (const piece of pieces) {
        if (piece.raw != null) {
          out += piece.raw;
          continue;
        }
        const slot = piece.slot;
        const got = restoreInline(texts[slot.index], slot.tokens, opts);
        const body = got.ok && String(got.text).trim() ? got.text : null;
        if (body == null) {
          skipped.push(slot.index);
          out += piece.prefix + slot.original + piece.suffix;
        } else {
          if (got.softened) softened += 1;
          out += piece.prefix + body + piece.suffix;
        }
      }
      return { text: out, skipped, softened };
    }
  };
}

/** 一行的前缀（缩进 + 列表符号 / 标题井号 / 引用尖括号）和后面要翻的正文 */
function splitBlockPrefix(line) {
  const m = line.match(/^(\s{0,3}(?:#{1,6}\s+|>\s*(?:>\s*)*(?:#{1,6}\s+)?|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?))(.*)$/);
  if (!m) return null;
  return { prefix: m[1], body: m[2] };
}

/**
 * 把 markdown 拆成「要翻的文字」和「原样保留的结构」。
 * 只拆到「一行一段」这一层：墨川自己导出的 markdown 就是一行的块，够用；
 * 从别处导入的硬换行段落会被当成两段分别翻（语义上略糙，但结构绝不会坏）。
 */
export function planMarkdown(markdown) {
  const src = String(markdown == null ? "" : markdown);
  const pieces = [];
  const slots = [];
  const lines = src.split("\n");

  const pushRaw = (text) => {
    if (text) pieces.push({ raw: text });
  };
  const pushSlot = (original, prefix, suffix) => {
    const guarded = protectInline(original);
    const slot = { index: slots.length, text: guarded.text, tokens: guarded.tokens, original };
    slots.push(slot);
    pieces.push({ prefix, suffix, slot });
  };

  let fence = null; // 正在代码块里：记录 ``` 的长度和字符
  let front = false; // 文首 YAML
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const nl = i === lines.length - 1 ? "" : "\n";

    const fenceHit = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      pushRaw(line + nl);
      if (fenceHit && fenceHit[1][0] === fence[0] && fenceHit[1].length >= fence.length) fence = null;
      continue;
    }
    if (fenceHit) {
      fence = fenceHit[1];
      pushRaw(line + nl);
      continue;
    }

    if (!front && i === 0 && /^---\s*$/.test(line)) {
      front = true;
      pushRaw(line + nl);
      continue;
    }
    if (front) {
      pushRaw(line + nl);
      if (/^(---|\.\.\.)\s*$/.test(line)) front = false;
      continue;
    }

    if (!line.trim()) {
      pushRaw(line + nl);
      continue;
    }
    // 分隔线、图片行、HTML 行、引用式链接定义：整行不动
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      pushRaw(line + nl);
      continue;
    }
    if (/^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(line) || /^\s*<img\b/i.test(line)) {
      pushRaw(line + nl);
      continue;
    }
    if (/^\s*</.test(line)) {
      pushRaw(line + nl);
      continue;
    }
    if (/^\s*\[[^\]]+\]:\s*\S+/.test(line)) {
      pushRaw(line + nl);
      continue;
    }

    // 表格：分隔行不动，其余逐格翻（竖线和空格原样保留）
    if (/^\s*\|/.test(line)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) {
        pushRaw(line + nl);
        continue;
      }
      const cells = line.split("|");
      cells.forEach((cell, idx) => {
        if (idx > 0) pieces.push({ raw: "|" });
        const core = cell.trim();
        if (!core) {
          pushRaw(cell);
          return;
        }
        const lead = cell.slice(0, cell.indexOf(core));
        const trail = cell.slice(cell.indexOf(core) + core.length);
        pushSlot(core, lead, trail);
      });
      pushRaw(nl);
      continue;
    }

    const marked = splitBlockPrefix(line);
    if (marked && marked.body.trim()) {
      pushSlot(marked.body.trim(), marked.prefix, nl);
      continue;
    }
    if (!marked) {
      // 普通段落：整行都是正文（前后的空格原样留着，末尾两个空格在 markdown 里是硬换行）
      const core = line.trim();
      const lead = line.slice(0, line.indexOf(core));
      const trail = line.slice(line.indexOf(core) + core.length) + nl;
      pushSlot(core, lead, trail);
      continue;
    }
    pushRaw(line + nl);
  }

  return makePlan(pieces, slots);
}

/**
 * 纯文本（图文正文）：一行算一段，空行原样留着。
 * @param {string} text
 * @param {{hashtags?:boolean}} [opts] 保护 #话题（图文推小红书要靠它选真话题）
 */
export function planLines(text, opts = {}) {
  const src = String(text == null ? "" : text);
  const pieces = [];
  const slots = [];
  const lines = src.split("\n");
  lines.forEach((line, i) => {
    const nl = i === lines.length - 1 ? "" : "\n";
    const core = line.trim();
    if (!core) {
      pieces.push({ raw: line + nl });
      return;
    }
    const lead = line.slice(0, line.indexOf(core));
    const trail = line.slice(line.indexOf(core) + core.length) + nl;
    const guarded = protectInline(core, { hashtags: !!opts.hashtags });
    const slot = { index: slots.length, text: guarded.text, tokens: guarded.tokens, original: core };
    slots.push(slot);
    pieces.push({ prefix: lead, suffix: trail, slot });
  });
  return makePlan(pieces, slots);
}

/* ------------------------------------------------------------------ */
/* 调模型                                                               */
/* ------------------------------------------------------------------ */

/** 长段落切成句子再翻，避免一次塞太长的文本（模型会掉内容） */
function splitLong(text, max) {
  const out = [];
  let rest = String(text || "");
  while (rest.length > max) {
    let cut = Math.max(
      rest.lastIndexOf("。", max),
      rest.lastIndexOf("！", max),
      rest.lastIndexOf("？", max),
      rest.lastIndexOf("；", max),
      rest.lastIndexOf(". ", max),
      rest.lastIndexOf("! ", max),
      rest.lastIndexOf("? ", max),
      rest.lastIndexOf("; ", max),
      rest.lastIndexOf("\n", max)
    );
    if (cut < max * 0.4) cut = max;
    else cut += 1;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out;
}

async function translateOne(translator, text) {
  const body = String(text == null ? "" : text);
  if (body.length <= 900) return translator.translate(body);
  let out = "";
  for (const part of splitLong(body, 900)) out += await translator.translate(part);
  return out;
}

/**
 * 逐段翻译。整篇共用一个 Translator 实例（官方要求串行，模型本来就是排队跑的）。
 *
 * @param {{text:string}[]} slots planMarkdown / planLines 给出的 slots
 * @param {{
 *   sourceLanguage: string,
 *   targetLanguage: string,
 *   onProgress?: (done:number, total:number)=>void,
 *   onDownload?: (ratio:number)=>void,
 *   shouldStop?: () => boolean
 * }} opts
 * @returns {Promise<{texts:(string|null)[], failed:number, stopped:boolean}>}
 */
export async function translateSlots(slots, opts) {
  const { sourceLanguage, targetLanguage, onProgress, onDownload, shouldStop } = opts || {};
  const texts = new Array((slots || []).length).fill(null);
  if (!slots || !slots.length) return { texts, failed: 0, stopped: false };
  if (!hasTranslator()) throw new Error("这个浏览器没有内置翻译（需要 Chrome 138 以上的桌面版）");

  const translator = await self.Translator.create({
    sourceLanguage,
    targetLanguage,
    monitor(m) {
      if (typeof onDownload !== "function") return;
      m.addEventListener("downloadprogress", (e) => {
        const ratio = Math.max(0, Math.min(1, Number(e.loaded) || 0));
        onDownload(ratio);
      });
    }
  });

  let failed = 0;
  let stopped = false;
  try {
    for (let i = 0; i < slots.length; i += 1) {
      if (typeof shouldStop === "function" && shouldStop()) {
        stopped = true;
        break;
      }
      try {
        texts[i] = await translateOne(translator, slots[i].text);
      } catch (e) {
        texts[i] = null;
        failed += 1;
      }
      if (typeof onProgress === "function") onProgress(i + 1, slots.length);
    }
  } finally {
    try {
      if (translator && typeof translator.destroy === "function") translator.destroy();
    } catch (e) {
      /* 释放失败不影响结果 */
    }
  }
  return { texts, failed, stopped };
}
