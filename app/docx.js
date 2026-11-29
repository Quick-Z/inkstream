/**
 * 墨川 inkstream — Word（.docx）导入
 *
 * 编辑器只认自己那一套 Markdown 语法，Word 进来也一样：这里把 .docx 拆开读出「结构」——
 * 标题、段落、列表、待办、引用、代码、表格、图片、链接、粗体 / 斜体 / 删除线、脚注——
 * 搭成和编辑区同构的 DOM，再交给 richtext.js 的 markdownFromEditor 统一序列化。
 * 字体、字号、颜色、对齐、缩进这些排版信息一律不要：排版交给主题。
 *
 * 不依赖第三方库：.docx 就是 zip，用浏览器自带的 DecompressionStream 解压；XML 用 DOMParser 读。
 * 老的 .doc（Word 97-2003 二进制格式）不在这里处理。
 */

/* ------------------------------------------------------------------ */
/* zip                                                                 */
/* ------------------------------------------------------------------ */

async function openZip(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 .docx 文件");

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const entries = new Map();
  const decoder = new TextDecoder();
  for (let n = 0; n < count && p + 46 <= bytes.length; n += 1) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name.toLowerCase(), { name, method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  async function read(path) {
    const entry = entries.get(String(path || "").toLowerCase());
    if (!entry) return null;
    const lo = entry.localOffset;
    if (view.getUint32(lo, true) !== 0x04034b50) return null;
    const start = lo + 30 + view.getUint16(lo + 26, true) + view.getUint16(lo + 28, true);
    const data = bytes.subarray(start, start + entry.compSize);
    if (entry.method === 0) return data;
    if (entry.method !== 8) throw new Error("文档用了不支持的压缩方式");
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function xml(path) {
    const raw = await read(path);
    if (!raw) return null;
    const utf16 = raw[0] === 0xff && raw[1] === 0xfe;
    const text = new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(raw);
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) return null;
    return doc;
  }

  return { read, xml, has: (path) => entries.has(String(path || "").toLowerCase()) };
}

/* ------------------------------------------------------------------ */
/* XML 小工具                                                          */
/* ------------------------------------------------------------------ */

const kid = (el, tag) => (el ? [...el.children].find((c) => c.tagName === tag) || null : null);
const kids = (el, tag) => (el ? [...el.children].filter((c) => c.tagName === tag) : []);
const val = (el, name = "w:val") => (el ? el.getAttribute(name) : null);

/** <w:b/>、<w:b w:val="1"/> 是开，<w:b w:val="0"/> / "false" / "none" 是关 */
function isOn(el) {
  if (!el) return false;
  const v = el.getAttribute("w:val") ?? el.getAttribute("w14:val");
  return v == null || !/^(0|false|off|none)$/i.test(v);
}

function dirOf(path) {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

function resolvePath(baseDir, target) {
  if (target.startsWith("/")) return target.slice(1);
  const out = [];
  for (const part of `${baseDir ? `${baseDir}/` : ""}${target}`.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

async function readRels(zip, partPath) {
  const rels = new Map();
  const doc = await zip.xml(`${dirOf(partPath) ? `${dirOf(partPath)}/` : ""}_rels/${partPath.split("/").pop()}.rels`);
  if (!doc) return rels;
  for (const r of doc.getElementsByTagName("Relationship")) {
    const target = r.getAttribute("Target") || "";
    const external = r.getAttribute("TargetMode") === "External";
    rels.set(r.getAttribute("Id"), {
      type: r.getAttribute("Type") || "",
      target: external ? target : resolvePath(dirOf(partPath), target),
      external
    });
  }
  return rels;
}

/* ------------------------------------------------------------------ */
/* 样式与编号                                                          */
/* ------------------------------------------------------------------ */

const MONO_FONT = /consolas|courier|menlo|monaco|mono|source code|fira code|jetbrains|inconsolata|lucida console|andale|cascadia|^hack$|等宽/i;

function readRunProps(rPr) {
  const p = {};
  if (!rPr) return p;
  const b = kid(rPr, "w:b");
  if (b) p.bold = isOn(b);
  const i = kid(rPr, "w:i");
  if (i) p.italic = isOn(i);
  const st = kid(rPr, "w:strike") || kid(rPr, "w:dstrike");
  if (st) p.strike = isOn(st);
  const f = kid(rPr, "w:rFonts");
  if (f) {
    const font = f.getAttribute("w:ascii") || f.getAttribute("w:hAnsi") || f.getAttribute("w:cs") || "";
    if (font) p.mono = MONO_FONT.test(font);
  }
  const vanish = kid(rPr, "w:vanish");
  if (vanish && isOn(vanish)) p.hidden = true;
  const sz = kid(rPr, "w:sz");
  if (sz && Number(val(sz)) > 0) p.size = Number(val(sz));
  const rs = kid(rPr, "w:rStyle");
  if (rs) p.rStyle = val(rs);
  return p;
}

function readNumPr(numPr) {
  if (!numPr) return null;
  const numId = val(kid(numPr, "w:numId"));
  if (numId == null) return null;
  return { numId, ilvl: Number(val(kid(numPr, "w:ilvl")) || 0) };
}

function parseStyles(doc) {
  const map = new Map();
  let defaultPara = null;
  let defaultSize = null;
  if (!doc) return { map, defaultPara, defaultSize };
  const defaults = doc.getElementsByTagName("w:rPrDefault")[0];
  const defSz = defaults && defaults.getElementsByTagName("w:sz")[0];
  if (defSz && Number(val(defSz)) > 0) defaultSize = Number(val(defSz));
  for (const s of doc.getElementsByTagName("w:style")) {
    const id = s.getAttribute("w:styleId");
    if (!id) continue;
    const type = s.getAttribute("w:type") || "paragraph";
    const pPr = kid(s, "w:pPr");
    const outline = pPr ? val(kid(pPr, "w:outlineLvl")) : null;
    map.set(id, {
      id,
      type,
      name: (val(kid(s, "w:name")) || id).trim(),
      basedOn: val(kid(s, "w:basedOn")),
      outline: outline != null ? Number(outline) : null,
      numPr: pPr ? readNumPr(kid(pPr, "w:numPr")) : null,
      rPr: readRunProps(kid(s, "w:rPr"))
    });
    if (type === "paragraph" && /^(1|true|on)$/i.test(s.getAttribute("w:default") || "")) defaultPara = id;
  }
  return { map, defaultPara, defaultSize };
}

function styleChain(styles, id) {
  const out = [];
  const seen = new Set();
  let cur = id;
  while (cur && styles.map.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    const s = styles.map.get(cur);
    out.push(s);
    cur = s.basedOn;
  }
  return out;
}

function parseNumbering(doc) {
  const abstracts = new Map();
  const nums = new Map();
  if (!doc) return { abstracts, nums };
  for (const a of doc.getElementsByTagName("w:abstractNum")) {
    const levels = new Map();
    for (const lvl of kids(a, "w:lvl")) {
      levels.set(Number(lvl.getAttribute("w:ilvl") || 0), {
        fmt: val(kid(lvl, "w:numFmt")) || "decimal",
        text: val(kid(lvl, "w:lvlText")) ?? "%1.",
        start: Number(val(kid(lvl, "w:start")) || 1),
        suff: val(kid(lvl, "w:suff")) || "tab"
      });
    }
    abstracts.set(a.getAttribute("w:abstractNumId"), levels);
  }
  for (const n of doc.getElementsByTagName("w:num")) {
    const overrides = new Map();
    for (const o of kids(n, "w:lvlOverride")) {
      const so = kid(o, "w:startOverride");
      if (so) overrides.set(Number(o.getAttribute("w:ilvl") || 0), Number(val(so)));
    }
    nums.set(n.getAttribute("w:numId"), { abstractId: val(kid(n, "w:abstractNumId")), overrides });
  }
  return { abstracts, nums };
}

/* ---------------- 编号格式：Word 的「一、」「（1）」「a.」「①」都照原样出字 ---------------- */

const CN_DIGITS = "零一二三四五六七八九";
const CN_LEGAL = "零壹贰叁肆伍陆柒捌玖";

function chineseNumber(n, digits = CN_DIGITS, ten = "十") {
  if (n <= 0) return String(n);
  if (n < 10) return digits[n];
  if (n < 100) {
    const t = Math.floor(n / 10);
    const o = n % 10;
    return `${t === 1 ? "" : digits[t]}${ten}${o ? digits[o] : ""}`;
  }
  return String(n);
}

function roman(n) {
  const table = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
  ];
  let out = "";
  let rest = n;
  for (const [v, s] of table) {
    while (rest >= v) {
      out += s;
      rest -= v;
    }
  }
  return out;
}

function letters(n) {
  let out = "";
  let rest = n;
  while (rest > 0) {
    rest -= 1;
    out = String.fromCharCode(65 + (rest % 26)) + out;
    rest = Math.floor(rest / 26);
  }
  return out;
}

function formatNumber(n, fmt) {
  switch (fmt) {
    case "decimalZero":
      return n < 10 ? `0${n}` : String(n);
    case "upperLetter":
      return letters(n);
    case "lowerLetter":
      return letters(n).toLowerCase();
    case "upperRoman":
      return roman(n);
    case "lowerRoman":
      return roman(n).toLowerCase();
    case "chineseCounting":
    case "chineseCountingThousand":
    case "japaneseCounting":
    case "taiwaneseCounting":
    case "taiwaneseCountingThousand":
    case "ideographDigital":
      return chineseNumber(n);
    case "chineseLegalSimplified":
    case "ideographLegalTraditional":
      return chineseNumber(n, CN_LEGAL, "拾");
    case "ideographTraditional":
      return "甲乙丙丁戊己庚辛壬癸"[(n - 1) % 10];
    case "ideographZodiac":
      return "子丑寅卯辰巳午未申酉戌亥"[(n - 1) % 12];
    case "decimalEnclosedCircle":
    case "decimalEnclosedCircleChinese":
      return n >= 1 && n <= 20 ? String.fromCharCode(0x245f + n) : String(n);
    case "decimalFullWidth":
    case "decimalFullWidth2":
      return String(n).replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d)));
    default:
      return String(n);
  }
}

const DECIMAL_FMTS = new Set(["decimal", "decimalZero", "decimalHalfWidth", "decimalFullWidth", "decimalFullWidth2"]);

/** 推进一个列表项的计数，返回它的编号信息 */
function nextNumber(ctx, numPr) {
  const num = ctx.numbering.nums.get(numPr.numId);
  if (!num) return null;
  const levels = ctx.numbering.abstracts.get(num.abstractId);
  if (!levels) return null;
  const lvl = levels.get(numPr.ilvl) || levels.get(0);
  if (!lvl || lvl.fmt === "none") return null;

  let counters = ctx.counters.get(numPr.numId);
  if (!counters) {
    counters = new Map();
    ctx.counters.set(numPr.numId, counters);
  }
  const startOf = (i) => (num.overrides.has(i) ? num.overrides.get(i) : (levels.get(i) || { start: 1 }).start);
  counters.set(numPr.ilvl, counters.has(numPr.ilvl) ? counters.get(numPr.ilvl) + 1 : startOf(numPr.ilvl));
  // 上一级出现新项，下面各级重新数
  for (const key of [...counters.keys()]) if (key > numPr.ilvl) counters.delete(key);

  const label = lvl.text.replace(/%(\d)/g, (_, d) => {
    const i = Number(d) - 1;
    const n = counters.has(i) ? counters.get(i) : startOf(i);
    return formatNumber(n, (levels.get(i) || lvl).fmt);
  });
  const own = lvl.text.match(/%(\d)/g) || [];
  // 只有「%N.」「%N)」这种单级阿拉伯数字能变成 Markdown 有序列表；「一、」「（1）」「1.1」照原样留字
  const simpleDecimal =
    DECIMAL_FMTS.has(lvl.fmt) && own.length === 1 && own[0] === `%${numPr.ilvl + 1}` && /^%\d[.)．]?$/.test(lvl.text.trim());
  return {
    bullet: lvl.fmt === "bullet",
    ordered: simpleDecimal,
    number: counters.get(numPr.ilvl),
    label,
    sep: lvl.suff === "nothing" || /[、．。：:）)\]】]$/.test(label) ? "" : " "
  };
}

/* ------------------------------------------------------------------ */
/* 段落类型                                                            */
/* ------------------------------------------------------------------ */

function paragraphKind(pPr, ctx) {
  const styleId = val(kid(pPr, "w:pStyle")) || ctx.styles.defaultPara;
  const chain = styleChain(ctx.styles, styleId);
  const names = chain.map((s) => s.name.toLowerCase());
  const kind = {};

  if (names.some((n) => /^toc[ \d]|^toc heading$|^目录/.test(n))) {
    kind.skip = true;
    return kind;
  }

  const direct = pPr ? val(kid(pPr, "w:outlineLvl")) : null;
  let level = direct != null && Number(direct) < 9 ? Number(direct) + 1 : null;
  if (level == null) {
    for (const name of names) {
      const m = name.match(/^(?:heading|标题)\s*([1-9])$/);
      if (m) {
        level = Number(m[1]);
        break;
      }
    }
  }
  if (level == null) {
    const withOutline = chain.find((s) => s.outline != null);
    if (withOutline && withOutline.outline < 9) level = withOutline.outline + 1;
  }
  if (names[0] === "title" || styleId === "Title") kind.title = true;
  else if (level != null) kind.heading = Math.min(level, 6);

  if (names.some((n) => /^(quote|intense quote|block text|引用|明显引用)$/.test(n))) kind.quote = true;
  if (names.some((n) => /code|代码|html preformatted|plain text|macro text/.test(n))) kind.code = true;

  const numPr = readNumPr(kid(pPr, "w:numPr")) || (chain.find((s) => s.numPr) || {}).numPr || null;
  if (numPr && numPr.numId !== "0") kind.numPr = numPr;
  const sized = chain.find((s) => s.rPr.size);
  kind.size = sized ? sized.rPr.size : ctx.styles.defaultSize || 21;
  kind.bold = !!(chain.find((s) => s.rPr.bold != null) || { rPr: {} }).rPr.bold;
  return kind;
}

/** 一个 run 的格式 = 字符样式（含继承）+ 直接格式；段落样式里的粗体不算（标题本来就粗） */
function runFormat(rPr, ctx) {
  const direct = readRunProps(rPr);
  const fmt = {};
  if (direct.rStyle) {
    const chain = styleChain(ctx.styles, direct.rStyle).reverse();
    for (const s of chain) {
      Object.assign(fmt, s.rPr);
      const n = s.name.toLowerCase();
      if (/^(strong|要点|明显强调)$/.test(n)) fmt.bold = true;
      if (/^(emphasis|强调|subtle emphasis|不明显强调)$/.test(n)) fmt.italic = true;
      if (/code|代码|html typewriter|html keyboard/.test(n)) fmt.mono = true;
    }
  }
  Object.assign(fmt, direct);
  delete fmt.rStyle;
  return fmt;
}

/* ------------------------------------------------------------------ */
/* 行内内容                                                            */
/* ------------------------------------------------------------------ */

const CHECK_OFF = "☐□▢";
const CHECK_ON = "☑☒✅";

/** Wingdings 里的勾选框字符（Word「插入符号」常用） */
function symChar(el) {
  const font = (el.getAttribute("w:font") || "").toLowerCase();
  let code = parseInt(el.getAttribute("w:char") || "", 16);
  if (!Number.isFinite(code)) return "";
  if (code >= 0xf000) code -= 0xf000;
  if (font === "wingdings") return { 0x6f: "☐", 0xa8: "☐", 0xfe: "☑", 0xfd: "☒", 0x78: "☒" }[code] || "";
  if (font === "wingdings 2") return { 0xa3: "☐", 0x2a: "☐", 0x52: "☑", 0x54: "☒", 0x53: "☒", 0x51: "☒" }[code] || "";
  return "";
}

function makeEl(tag) {
  return document.createElement(tag);
}

/** 往当前容器里加一段文字；粗斜体会把首尾的空白和标点挪到外面，免得 Markdown 认不出 **…** */
function appendText(st, text, fmt) {
  if (!text) return;
  const target = st.target;
  if (fmt.mono) {
    const last = target.lastChild;
    if (last && last.nodeType === Node.ELEMENT_NODE && last.tagName === "CODE") last.textContent += text;
    else {
      const code = makeEl("code");
      code.textContent = text;
      target.appendChild(code);
    }
    return;
  }
  const marks = [fmt.bold && "strong", fmt.italic && "em", fmt.strike && "del"].filter(Boolean);
  if (!marks.length) {
    target.appendChild(document.createTextNode(text));
    return;
  }
  const m = text.match(/^([\s\p{P}]*)([\s\S]*?)([\s\p{P}]*)$/u);
  const [, lead, core, trail] = m || ["", "", text, ""];
  if (lead) target.appendChild(document.createTextNode(lead));
  if (core) {
    const key = marks.join("+");
    const last = target.lastChild;
    if (last && last.nodeType === Node.ELEMENT_NODE && last.__fmt === key) {
      last.__inner.appendChild(document.createTextNode(core));
    } else {
      const outer = makeEl(marks[0]);
      let inner = outer;
      for (const tag of marks.slice(1)) {
        const next = makeEl(tag);
        inner.appendChild(next);
        inner = next;
      }
      inner.appendChild(document.createTextNode(core));
      outer.__fmt = key;
      outer.__inner = inner;
      target.appendChild(outer);
    }
  }
  if (trail) target.appendChild(document.createTextNode(trail));
}

function appendBreak(st) {
  st.target.appendChild(makeEl("br"));
}

/** 图片：登记 media，正文里放一个占位 <img data-media>，导入时再换成编辑器里的图片 */
function addImage(ctx, st, rid, alt) {
  const rel = rid && ctx.rels.get(rid);
  if (!rel) return;
  if (rel.external) {
    if (/^https?:/i.test(rel.target)) {
      const img = makeEl("img");
      img.setAttribute("src", rel.target);
      img.setAttribute("alt", alt || "");
      st.target.appendChild(img);
    }
    return;
  }
  const ext = (rel.target.split(".").pop() || "").toLowerCase();
  const mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp", svg: "image/svg+xml" }[ext];
  if (!mime) {
    ctx.stats.skippedImages += 1; // emf / wmf / tiff：浏览器显示不了
    return;
  }
  if (!ctx.mediaIndex.has(rel.target)) {
    const n = ctx.mediaIndex.size + 1;
    ctx.mediaIndex.set(rel.target, { path: rel.target, name: `${String(n).padStart(2, "0")}.${ext === "jpeg" ? "jpg" : ext}`, mime });
  }
  const img = makeEl("img");
  img.setAttribute("data-media", rel.target);
  img.setAttribute("alt", alt || "");
  st.target.appendChild(img);
}

/** <w:drawing> / <w:pict>：图片，或者文本框（文本框里的段落接在当前段后面） */
function drawing(el, ctx, st) {
  const blip = el.getElementsByTagName("a:blip")[0];
  const imageData = el.getElementsByTagName("v:imagedata")[0];
  if (blip || imageData) {
    const docPr = el.getElementsByTagName("wp:docPr")[0];
    const alt = docPr ? docPr.getAttribute("descr") || docPr.getAttribute("title") || "" : "";
    const rid = blip ? blip.getAttribute("r:embed") || blip.getAttribute("r:link") : imageData.getAttribute("r:id");
    addImage(ctx, st, rid, alt.replace(/[\r\n]+/g, " ").trim());
  } else if (el.getElementsByTagName("c:chart").length || el.getElementsByTagName("dgm:relIds").length) {
    ctx.stats.skippedCharts += 1;
  }
  for (const box of el.getElementsByTagName("w:txbxContent")) walkBlocks(box, ctx, st.extra);
}

/* ---------------- 域（Word 的超链接常常是域代码） ---------------- */

function fieldHidden(ctx) {
  return ctx.fields.some((f) => !f.result || f.hide);
}

function fieldChar(el, ctx, st) {
  const type = el.getAttribute("w:fldCharType");
  if (type === "begin") {
    ctx.fields.push({ instr: "", result: false, hide: false, link: null, prevTarget: null });
  } else if (type === "separate") {
    const f = ctx.fields[ctx.fields.length - 1];
    if (!f) return;
    f.result = true;
    const instr = f.instr.trim();
    const m = instr.match(/^HYPERLINK\s+"([^"]+)"/i);
    if (m && /^(https?:|mailto:|ftp:)/i.test(m[1])) {
      const a = makeEl("a");
      a.setAttribute("href", m[1]);
      f.link = a;
      f.prevTarget = st.target;
      st.target = a;
    } else if (/^(TOC|PAGEREF|PAGE|NUMPAGES|SECTIONPAGES)\b/i.test(instr)) {
      f.hide = true; // 目录、页码：结果不要
    }
  } else if (type === "end") {
    const f = ctx.fields.pop();
    if (f && f.link) closeLink(st, f);
  }
}

function closeLink(st, f) {
  st.target = f.prevTarget || st.root;
  if (f.link.textContent.trim() || f.link.querySelector("img")) st.target.appendChild(f.link);
  f.link = null;
}

/* ---------------- run 与段落内容 ---------------- */

function run(r, ctx, st) {
  const fmt = runFormat(kid(r, "w:rPr"), ctx);
  for (const c of r.children) {
    const tag = c.tagName;
    if (tag === "w:rPr") continue;
    if (tag === "w:fldChar") {
      fieldChar(c, ctx, st);
      continue;
    }
    if (tag === "w:instrText") {
      const f = ctx.fields[ctx.fields.length - 1];
      if (f && !f.result) f.instr += c.textContent;
      continue;
    }
    if (fieldHidden(ctx) || fmt.hidden) continue;
    switch (tag) {
      case "w:t": {
        const text = c.textContent;
        appendText(st, text, fmt);
        const chars = text.replace(/\s+/g, "").length;
        if (chars) {
          const size = fmt.size || st.paraSize;
          st.sizes.set(size, (st.sizes.get(size) || 0) + chars);
          ctx.sizeHist.set(size, (ctx.sizeHist.get(size) || 0) + chars);
          st.chars += chars;
          if (fmt.bold ?? st.paraBold) st.boldChars += chars;
        }
        break;
      }
      case "w:tab":
      case "w:ptab":
        // 先留成制表符：「1⇥标题」「•⇥条目」这种手打编号要靠它认；收尾时统一换成空格
        appendText(st, "\t", fmt);
        break;
      case "w:br":
      case "w:cr": {
        const type = c.getAttribute("w:type");
        if (!type || type === "textWrapping") appendBreak(st);
        break;
      }
      case "w:noBreakHyphen":
        appendText(st, "-", fmt);
        break;
      case "w:sym":
        appendText(st, symChar(c), fmt);
        break;
      case "w:drawing":
      case "w:pict":
      case "w:object":
        drawing(c, ctx, st);
        break;
      case "mc:AlternateContent": {
        const choice = kid(c, "mc:Choice") || kid(c, "mc:Fallback");
        if (choice) [...choice.children].forEach((x) => (x.tagName === "w:drawing" || x.tagName === "w:pict" ? drawing(x, ctx, st) : null));
        break;
      }
      case "w:footnoteReference":
      case "w:endnoteReference": {
        const note = (tag === "w:footnoteReference" ? ctx.footnotes : ctx.endnotes).get(c.getAttribute("w:id"));
        if (note) {
          ctx.notes.push(note);
          appendText(st, `[${ctx.notes.length}]`, {});
        }
        break;
      }
      default:
        break;
    }
  }
}

function inlineChildren(el, ctx, st) {
  for (const c of el.children) {
    switch (c.tagName) {
      case "w:r":
        run(c, ctx, st);
        break;
      case "w:hyperlink": {
        const rel = ctx.rels.get(c.getAttribute("r:id"));
        const href = rel && rel.external ? rel.target : null;
        if (href && /^(https?:|mailto:|ftp:)/i.test(href) && !fieldHidden(ctx)) {
          const a = makeEl("a");
          a.setAttribute("href", href);
          const prev = st.target;
          st.target = a;
          inlineChildren(c, ctx, st);
          st.target = prev;
          if (a.textContent.trim() || a.querySelector("img")) prev.appendChild(a);
        } else {
          inlineChildren(c, ctx, st); // 文内书签跳转之类：只要文字
        }
        break;
      }
      case "w:fldSimple": {
        const instr = (c.getAttribute("w:instr") || "").trim();
        const m = instr.match(/^HYPERLINK\s+"([^"]+)"/i);
        if (m && /^(https?:|mailto:|ftp:)/i.test(m[1])) {
          const a = makeEl("a");
          a.setAttribute("href", m[1]);
          const prev = st.target;
          st.target = a;
          inlineChildren(c, ctx, st);
          st.target = prev;
          if (a.textContent.trim()) prev.appendChild(a);
        } else if (!/^(TOC|PAGEREF|PAGE|NUMPAGES|SECTIONPAGES)\b/i.test(instr)) {
          inlineChildren(c, ctx, st);
        }
        break;
      }
      case "w:sdt": {
        // 勾选框内容控件（Word「开发工具 → 复选框」）
        const pr = kid(c, "w:sdtPr");
        const box = pr && [...pr.children].find((x) => x.tagName === "w14:checkbox");
        if (box) {
          st.todo = isOn(kid(box, "w14:checked"));
          break;
        }
        const content = kid(c, "w:sdtContent");
        if (content) inlineChildren(content, ctx, st);
        break;
      }
      case "w:ins":
      case "w:moveTo":
      case "w:smartTag":
      case "w:customXml":
      case "w:dir":
      case "w:bdo":
        inlineChildren(c, ctx, st);
        break;
      case "m:oMath":
      case "m:oMathPara":
        appendText(st, [...c.getElementsByTagName("m:t")].map((t) => t.textContent).join(""), {});
        break;
      default:
        break; // w:del / w:moveFrom（修订里删掉的）、书签、批注锚点
    }
  }
}

/** 代码段落：保留原样的制表符和换行 */
function plainText(node) {
  let s = "";
  const walk = (el) => {
    for (const c of el.children) {
      const t = c.tagName;
      if (["w:del", "w:moveFrom", "w:instrText", "w:rPr", "w:pPr"].includes(t)) continue;
      if (t === "w:t") s += c.textContent;
      else if (t === "w:tab") s += "\t";
      else if (t === "w:br" || t === "w:cr") {
        const type = c.getAttribute("w:type");
        if (!type || type === "textWrapping") s += "\n";
      } else walk(c);
    }
  };
  walk(node);
  return s;
}

function firstText(frag) {
  const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) if (node.nodeValue.trim()) return node;
  return null;
}

/* ------------------------------------------------------------------ */
/* 块                                                                  */
/* ------------------------------------------------------------------ */

function paragraph(p, ctx, out) {
  const pPr = kid(p, "w:pPr");
  const kind = paragraphKind(pPr, ctx);
  if (kind.skip) return;

  if (kind.code && !kind.heading) {
    const text = plainText(p);
    out.push({ type: "code", text });
    return;
  }

  const frag = document.createDocumentFragment();
  const st = newState(frag, kind);
  inlineChildren(p, ctx, st);
  // 跨段落的超链接域：这一段先收尾
  ctx.fields.forEach((f) => {
    if (f.link && st.target === f.link) closeLink(st, f);
  });

  const hasImg = !!frag.querySelector("img");
  const textNode = firstText(frag);
  const blank = !textNode && !hasImg;

  // 行首的 ☐ / ☑：当成待办
  if (st.todo == null && textNode && textNode === firstText(frag)) {
    const lead = textNode.nodeValue.match(/^\s*([☐□▢☑☒✅])\s*/u);
    if (lead && !kind.heading) {
      st.todo = CHECK_ON.includes(lead[1]);
      textNode.nodeValue = textNode.nodeValue.slice(lead[0].length);
    }
  }

  if (!blank) {
    if (kind.title && !ctx.title) {
      ctx.title = frag.textContent.trim();
    } else if (kind.heading || kind.title) {
      const number = kind.numPr ? nextNumber(ctx, kind.numPr) : null;
      if (number && !number.bullet && number.label) frag.prepend(document.createTextNode(number.label + number.sep));
      out.push({ type: "h", level: kind.heading || 1, frag });
    } else if (st.todo != null) {
      const level = kind.numPr ? kind.numPr.ilvl : 0;
      out.push({ type: "li", level, ordered: false, todo: st.todo, frag });
    } else if (kind.numPr) {
      const number = nextNumber(ctx, kind.numPr);
      if (!number) out.push({ type: kind.quote ? "quote" : "p", frag });
      else if (number.bullet || number.ordered) {
        out.push({ type: "li", level: kind.numPr.ilvl, ordered: number.ordered, number: number.number, todo: null, frag });
      } else {
        // 「一、」「（1）」「1.1」：Markdown 表达不了，按原样把编号写进段落
        frag.prepend(document.createTextNode(number.label + number.sep));
        out.push({ type: kind.quote ? "quote" : "p", frag });
      }
    } else if (!kind.quote && manualList(frag)) {
      out.push({ type: "li", ...manualList(frag, true), todo: null, frag });
    } else {
      const block = { type: kind.quote ? "quote" : "p", frag };
      // 没用标题样式、只是「字大」的短行：先记下来，全文读完再决定是不是标题
      const text = frag.textContent.trim();
      if (!kind.quote && !hasImg && text.length <= 60 && !/[。，；,;]$/.test(text) && st.chars) {
        const size = [...st.sizes.entries()].sort((a, b) => b[1] - a[1])[0][0];
        block.cand = { size, text };
      }
      out.push(block);
    }
  }
  out.push(...st.extra);
}

function newState(frag, kind = {}) {
  return {
    root: frag,
    target: frag,
    todo: null,
    extra: [],
    paraSize: kind.size || 21,
    paraBold: !!kind.bold,
    sizes: new Map(),
    chars: 0,
    boldChars: 0
  };
}

/**
 * 手打的列表：「• 条目」「● 条目」「- 条目」→ 无序；「1. 条目」「1) 条目」「1⇥条目」→ 有序。
 * 「1.5 倍」「2024.12」不算；「1、」「（1）」按原样留字。strip=true 时顺手把标记删掉。
 */
function manualList(frag, strip = false) {
  frag.normalize(); // Word 常把「⇥•⇥正文」拆成好几段文字，先并起来
  const first = frag.firstChild;
  if (!first || first.nodeType !== Node.TEXT_NODE) return null;
  const s = first.nodeValue;
  let m = s.match(/^[\s]*(?:[•●○◦▪■◆◇▶►·*]|-)[\s\t]+(?=\S)/u);
  if (m) {
    if (strip) first.nodeValue = s.slice(m[0].length);
    return { level: 0, ordered: false };
  }
  m = s.match(/^[\s]*(\d{1,3})(?:[.)．]\s*|\t+)(?=[^\d\s])/u);
  if (m) {
    if (strip) first.nodeValue = s.slice(m[0].length);
    return { level: 0, ordered: true, number: Number(m[1]) };
  }
  return null;
}

/**
 * 很多文档不用「标题」样式，标题就是「字号大一号的粗体」。全文没有任何标题样式时：
 * 比正文（出现最多的字号）大至少 1 磅的短行当标题，按字号从大到小排一级、二级……；
 * 开头第一行如果就是最大的字，当文章标题。
 */
function headingsFromSizes(blocks, ctx) {
  if (blocks.some((b) => b.type === "h")) return;
  const hist = [...ctx.sizeHist.entries()].sort((a, b) => b[1] - a[1]);
  const body = hist.length ? hist[0][0] : 21;
  const cands = blocks.filter((b) => b.cand && b.cand.size >= body + 2);
  if (!cands.length) return;
  let sizes = [...new Set(cands.map((b) => b.cand.size))].sort((a, b) => b - a);

  const first = blocks.find((b) => b.frag || b.type === "table" || b.type === "code");
  if (!ctx.title && first && first.cand && first.cand.size === sizes[0] && cands.includes(first)) {
    ctx.title = first.cand.text;
    blocks.splice(blocks.indexOf(first), 1);
    if (!blocks.some((b) => b.cand && b.cand.size === sizes[0])) sizes = sizes.slice(1);
  }
  for (const b of blocks) {
    if (!b.cand || b.cand.size < body + 2 || b.type !== "p") continue;
    b.type = "h";
    b.level = Math.min(sizes.indexOf(b.cand.size) + 1, 6);
  }
}

function cellFragment(blocks) {
  const frag = document.createDocumentFragment();
  blocks.forEach((b, i) => {
    if (i > 0 && frag.childNodes.length) frag.appendChild(document.createTextNode(" "));
    if (b.frag) frag.appendChild(b.frag);
    else if (b.type === "code") {
      const code = makeEl("code");
      code.textContent = b.text.replace(/\s*\n\s*/g, " ");
      frag.appendChild(code);
    } else if (b.type === "table") {
      // 表格套表格：拍平成文字
      b.rows.forEach((row) =>
        row.forEach((cell) => {
          if (frag.childNodes.length) frag.appendChild(document.createTextNode(" "));
          frag.appendChild(cell);
        })
      );
    }
  });
  frag.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode(" ")));
  return frag;
}

function table(tbl, ctx, out) {
  const rows = [];
  const rowEls = [];
  const collectRows = (el) => {
    for (const c of el.children) {
      if (c.tagName === "w:tr") rowEls.push(c);
      else if (c.tagName === "w:sdt") collectRows(kid(c, "w:sdtContent") || c);
      else if (c.tagName === "w:customXml") collectRows(c);
    }
  };
  collectRows(tbl);
  for (const tr of rowEls) {
    const cells = [];
    const cellEls = [];
    for (const c of tr.children) {
      if (c.tagName === "w:tc") cellEls.push(c);
      else if (c.tagName === "w:sdt") cellEls.push(...kids(kid(c, "w:sdtContent"), "w:tc"));
    }
    for (const tc of cellEls) {
      const tcPr = kid(tc, "w:tcPr");
      const span = Number(val(kid(tcPr, "w:gridSpan"))) || 1;
      const vm = kid(tcPr, "w:vMerge");
      const merged = !!vm && val(vm) !== "restart"; // 纵向合并的下半截：留空
      const blocks = [];
      if (!merged) walkBlocks(tc, ctx, blocks);
      cells.push(blocks);
      for (let i = 1; i < span; i += 1) cells.push([]);
    }
    rows.push(cells);
  }
  if (!rows.length) return;
  const cols = Math.max(...rows.map((r) => r.length));

  // 1×1 的表格在 Word 里常被当成「提示框」：变成引用
  if (rows.length === 1 && cols === 1) {
    rows[0][0].forEach((b) => {
      if (b.frag && b.type !== "table") out.push({ type: "quote", frag: b.frag });
      else out.push(b);
    });
    return;
  }
  out.push({ type: "table", rows: rows.map((r) => r.map((blocks) => cellFragment(blocks))), cols });
}

function isTocSdt(sdt) {
  const pr = kid(sdt, "w:sdtPr");
  const gallery = pr && pr.getElementsByTagName("w:docPartGallery")[0];
  return !!gallery && /table of contents/i.test(val(gallery) || "");
}

function walkBlocks(parent, ctx, out) {
  for (const el of parent.children) {
    switch (el.tagName) {
      case "w:p":
        paragraph(el, ctx, out);
        break;
      case "w:tbl":
        table(el, ctx, out);
        break;
      case "w:sdt": {
        if (isTocSdt(el)) break; // 目录
        const content = kid(el, "w:sdtContent");
        if (content) walkBlocks(content, ctx, out);
        break;
      }
      case "w:customXml":
      case "w:ins":
      case "w:moveTo":
        walkBlocks(el, ctx, out);
        break;
      case "mc:AlternateContent": {
        const choice = kid(el, "mc:Choice") || kid(el, "mc:Fallback");
        if (choice) walkBlocks(choice, ctx, out);
        break;
      }
      default:
        break;
    }
  }
}

/* ------------------------------------------------------------------ */
/* 拼成编辑区同构的 DOM                                                */
/* ------------------------------------------------------------------ */

function assemble(blocks) {
  const root = makeEl("div");
  let lists = []; // [{ level, el, lastLi }]
  let quote = null;
  let codeLines = null;

  const flushCode = () => {
    if (!codeLines) return;
    const pre = makeEl("pre");
    const code = makeEl("code");
    code.textContent = codeLines.join("\n").replace(/\n+$/, "");
    pre.appendChild(code);
    root.appendChild(pre);
    codeLines = null;
  };

  for (const b of blocks) {
    if (b.type !== "code") flushCode();
    if (b.type !== "quote") quote = null;
    if (b.type !== "li") lists = [];

    switch (b.type) {
      case "p": {
        const p = makeEl("p");
        p.appendChild(b.frag);
        root.appendChild(p);
        break;
      }
      case "h": {
        const h = makeEl(`h${b.level}`);
        h.appendChild(b.frag);
        h.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode(" ")));
        // 标题本来就是粗的，里面再套 **…** 是多余的
        h.querySelectorAll("strong, b").forEach((el) => el.replaceWith(...el.childNodes));
        root.appendChild(h);
        break;
      }
      case "quote": {
        if (!quote) {
          quote = makeEl("blockquote");
          root.appendChild(quote);
        }
        const p = makeEl("p");
        p.appendChild(b.frag);
        quote.appendChild(p);
        break;
      }
      case "code":
        (codeLines || (codeLines = [])).push(b.text);
        break;
      case "hr":
        root.appendChild(makeEl("hr"));
        break;
      case "table": {
        const t = makeEl("table");
        const thead = makeEl("thead");
        const tbody = makeEl("tbody");
        b.rows.forEach((row, ri) => {
          const tr = makeEl("tr");
          for (let ci = 0; ci < b.cols; ci += 1) {
            const cell = makeEl(ri === 0 ? "th" : "td");
            if (row[ci]) cell.appendChild(row[ci]);
            tr.appendChild(cell);
          }
          (ri === 0 ? thead : tbody).appendChild(tr);
        });
        t.append(thead, tbody);
        root.appendChild(t);
        break;
      }
      case "li": {
        const tag = b.todo != null || !b.ordered ? "UL" : "OL";
        while (lists.length && lists[lists.length - 1].level > b.level) lists.pop();
        let top = lists[lists.length - 1];
        const newList = () => {
          const list = makeEl(tag);
          if (tag === "OL" && b.number > 1) list.setAttribute("start", String(b.number));
          return list;
        };
        if (top && top.level === b.level && top.el.tagName !== tag) {
          // 同一级换了列表类型：另起一个，接在原列表后面
          const list = newList();
          top.el.after(list);
          lists.pop();
          top = { level: b.level, el: list, lastLi: null };
          lists.push(top);
        } else if (!top || top.level < b.level) {
          const list = newList();
          if (top && top.lastLi) top.lastLi.appendChild(list);
          else root.appendChild(list);
          top = { level: b.level, el: list, lastLi: null };
          lists.push(top);
        }
        const li = makeEl("li");
        if (b.todo != null) li.setAttribute("data-checked", b.todo ? "true" : "false");
        li.appendChild(b.frag);
        top.el.appendChild(li);
        top.lastLi = li;
        break;
      }
      default:
        break;
    }
  }
  flushCode();
  return root;
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

async function readNotes(zip, path, rels, tag) {
  const map = new Map();
  const doc = path ? await zip.xml(path) : null;
  if (!doc) return map;
  for (const note of doc.getElementsByTagName(tag)) {
    const type = note.getAttribute("w:type");
    if (type && type !== "normal") continue; // 分隔符之类
    map.set(note.getAttribute("w:id"), { el: note, rels });
  }
  return map;
}

/**
 * @param {ArrayBuffer} buffer .docx 文件内容
 * @returns {Promise<{ root: HTMLElement, title: string, media: Array<{path, name, mime, blob}>, stats }>}
 *   root：编辑区同构的 DOM（图片是 <img data-media="word/media/…">）；media：按出现顺序的图片
 */
export async function docxToDom(buffer) {
  const zip = await openZip(buffer);

  let mainPath = "word/document.xml";
  const pkgRels = await zip.xml("_rels/.rels");
  if (pkgRels) {
    const main = [...pkgRels.getElementsByTagName("Relationship")].find((r) =>
      /\/officeDocument$/.test(r.getAttribute("Type") || "")
    );
    if (main) mainPath = resolvePath("", main.getAttribute("Target") || mainPath);
  }
  const doc = await zip.xml(mainPath);
  if (!doc) throw new Error("文档里找不到正文，可能不是 Word 文档");
  const body = doc.getElementsByTagName("w:body")[0];
  if (!body) throw new Error("文档里找不到正文");

  const rels = await readRels(zip, mainPath);
  const partOf = (suffix, fallback) => {
    const hit = [...rels.values()].find((r) => r.type.endsWith(suffix));
    return hit ? hit.target : zip.has(fallback) ? fallback : null;
  };
  const stylesPath = partOf("/styles", "word/styles.xml");
  const numberingPath = partOf("/numbering", "word/numbering.xml");
  const footnotesPath = partOf("/footnotes", "word/footnotes.xml");
  const endnotesPath = partOf("/endnotes", "word/endnotes.xml");

  const ctx = {
    rels,
    styles: parseStyles(stylesPath ? await zip.xml(stylesPath) : null),
    numbering: parseNumbering(numberingPath ? await zip.xml(numberingPath) : null),
    sizeHist: new Map(),
    footnotes: await readNotes(zip, footnotesPath, footnotesPath ? await readRels(zip, footnotesPath) : new Map(), "w:footnote"),
    endnotes: await readNotes(zip, endnotesPath, endnotesPath ? await readRels(zip, endnotesPath) : new Map(), "w:endnote"),
    counters: new Map(),
    fields: [],
    notes: [],
    mediaIndex: new Map(),
    title: "",
    stats: { skippedImages: 0, skippedCharts: 0 }
  };

  const blocks = [];
  walkBlocks(body, ctx, blocks);
  headingsFromSizes(blocks, ctx);

  // 脚注 / 尾注：正文里是 [1]，文末用分隔线隔开列出来
  if (ctx.notes.length) {
    blocks.push({ type: "hr" });
    const docRels = ctx.rels;
    ctx.notes.forEach((note, i) => {
      ctx.rels = note.rels;
      const frag = document.createDocumentFragment();
      const st = newState(frag);
      kids(note.el, "w:p").forEach((p, pi) => {
        if (pi > 0) appendText(st, " ", {});
        inlineChildren(p, ctx, st);
      });
      frag.normalize();
      if (frag.firstChild && frag.firstChild.nodeType === Node.TEXT_NODE) frag.firstChild.nodeValue = frag.firstChild.nodeValue.replace(/^\s+/, "");
      frag.prepend(document.createTextNode(`[${i + 1}] `));
      blocks.push({ type: "p", frag });
    });
    ctx.rels = docRels;
  }

  const root = assemble(blocks);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeValue.includes("\t") && !n.parentElement.closest("pre")) n.nodeValue = n.nodeValue.replace(/[ \t]*\t[ \t]*/g, " ");
  }

  const media = [];
  for (const m of ctx.mediaIndex.values()) {
    const bytes = await zip.read(m.path);
    if (!bytes) continue;
    media.push({ ...m, blob: new Blob([bytes], { type: m.mime }) });
  }
  return { root, title: ctx.title, media, stats: ctx.stats };
}
