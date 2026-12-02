/**
 * 墨川 — 富文本编辑层
 *
 * Markdown 始终是唯一的数据格式，这个模块只做两件事：
 *   1. Markdown → 可编辑的块结构（标题真的变大、加粗真的变粗）
 *   2. 编辑后的 DOM → Markdown（保存、预览、推送都用它）
 *
 * 之所以不在每次输入后整篇重渲染，是因为那会把光标弄丢；编辑时以 DOM 为准，
 * 只在需要保存/预览/撤销时序列化一次。
 */

const IMG_SCHEME = "inkstream-img:";

import { useInkstreamSyntax, calloutLabel, calloutType } from "../shared/md-syntax.js";

const md = window.markdownit({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false
});
// 墨川私有语法（下划线等）统一在 shared/md-syntax.js 注册
useInkstreamSyntax(md);

/* ------------------------------------------------------------------ */
/* 图片索引                                                            */
/* ------------------------------------------------------------------ */

function normalizePath(p) {
  return String(p || "")
    .replace(/^\.\//, "")
    .replace(/\\/g, "/")
    .trim();
}

function decodeSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return s;
  }
}

function imageIndex(images) {
  const byId = new Map();
  const byPath = new Map();
  const byName = new Map();
  for (const img of images || []) {
    if (img.id) byId.set(img.id, img);
    const path = normalizePath(img.path || img.filename);
    byPath.set(path.toLowerCase(), img);
    const base = path.split("/").pop().toLowerCase();
    if (!byName.has(base)) byName.set(base, img);
  }
  return { byId, byPath, byName };
}

function findImage(src, index) {
  const raw = String(src || "");
  if (raw.startsWith(IMG_SCHEME)) return index.byId.get(raw.slice(IMG_SCHEME.length)) || null;
  if (/^(https?:|data:|blob:)/i.test(raw)) return null;
  const clean = normalizePath(decodeSafe(raw)).replace(/^\/+/, "").toLowerCase();
  if (!clean) return null;
  if (index.byPath.has(clean)) return index.byPath.get(clean);
  const base = clean.split("/").pop();
  if (index.byName.has(base)) return index.byName.get(base);
  const suffix = [...index.byPath.keys()].find((k) => clean.endsWith(k) || k.endsWith(clean));
  return suffix ? index.byPath.get(suffix) : null;
}

/* ------------------------------------------------------------------ */
/* Markdown → 编辑区 HTML                                              */
/* ------------------------------------------------------------------ */

export function editorHtmlFromMarkdown(markdown, images) {
  const box = document.createElement("div");
  box.innerHTML = md.render(String(markdown || ""));
  const index = imageIndex(images);

  box.querySelectorAll("img").forEach((img) => {
    const raw = img.getAttribute("src") || "";
    const hit = findImage(raw, index);
    if (hit) {
      img.setAttribute("src", hit.dataUrl);
      img.setAttribute("data-img-id", hit.id);
      if (!img.getAttribute("alt")) img.setAttribute("alt", hit.filename || "");
    } else if (raw.startsWith(IMG_SCHEME)) {
      // 图片还没导入也要留住 id，否则再保存一次引用就丢了
      img.setAttribute("data-img-id", raw.slice(IMG_SCHEME.length));
      img.setAttribute("data-img-missing", "1");
      img.removeAttribute("src");
    }
  });

  box.querySelectorAll("pre").forEach((pre) => {
    const code = pre.querySelector("code");
    if (!code) return;
    const cls = [...code.classList].find((c) => c.startsWith("language-"));
    if (cls) pre.setAttribute("data-lang", cls.slice("language-".length));
  });

  // P1-7：列对齐记到 data-align 上（编辑区套主题样式时 style 会被整个换掉）；
  // 单元格里只能是一行：旧稿里的 <br>（含字面的 "<br>"）规整成空格，免得往返出差异
  box.querySelectorAll("th, td").forEach((cell) => {
    const align = String(cell.style.textAlign || cell.getAttribute("align") || "").toLowerCase();
    if (/^(left|center|right)$/.test(align)) cell.setAttribute("data-align", align);
    cell.querySelectorAll("br").forEach((br) => br.replaceWith(" "));
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const texts = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n);
    texts.forEach((t) => {
      if (t.parentElement && t.parentElement.closest("code")) return;
      if (/<br\s*\/?>/i.test(t.nodeValue)) t.nodeValue = t.nodeValue.replace(/\s*<br\s*\/?>\s*/gi, " ");
    });
  });

  // 待办（P1-8）：任务列表插件（shared/md-syntax.js）已经在 token 层给 li 标好 data-checked，
  // 转义写的字面 `\[ \]` 不会被误认（E20）

  // 提示框（P1-4）：图标和标题由 CSS ::before 显示（attr(data-callout-label)），不是 DOM 文字，不会被序列化
  box.querySelectorAll("blockquote[data-callout]").forEach((q) => {
    q.setAttribute("data-callout-label", calloutLabel(q.getAttribute("data-callout"), q.getAttribute("data-callout-title")));
  });

  // 图注（P1-9）：存在 img[title] 上，所在段落镜像一份 data-caption，CSS ::after 显示成居中灰字
  box.querySelectorAll("p").forEach((p) => {
    const caps = [...p.querySelectorAll("img[title]")].map((img) => (img.getAttribute("title") || "").trim()).filter(Boolean);
    if (caps.length) p.setAttribute("data-caption", caps.join(" / "));
  });

  // 空段落给个占位，否则在 contenteditable 里点不到
  box.querySelectorAll("p").forEach((p) => {
    if (!p.textContent.trim() && !p.querySelector("img")) p.innerHTML = "<br>";
  });

  return box.innerHTML;
}

/* ------------------------------------------------------------------ */
/* 编辑区 DOM → Markdown                                               */
/* ------------------------------------------------------------------ */

const BLOCK_TAGS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "BLOCKQUOTE",
  "PRE",
  "HR",
  "TABLE",
  "FIGURE",
  "DIV"
]);

export function markdownFromEditor(root, images, mode = "internal") {
  const index = imageIndex(images);
  const parts = [];
  for (const node of [...root.childNodes]) {
    const out = serializeBlock(node, index, mode);
    if (out == null) continue;
    const text = out.replace(/^\n+|\n+$/g, "");
    if (!text.trim()) continue;
    parts.push(text);
  }
  return parts.join("\n\n").trim();
}

function serializeBlocks(root, index, mode) {
  const parts = [];
  for (const node of [...root.childNodes]) {
    const out = serializeBlock(node, index, mode);
    if (out == null) continue;
    const text = out.replace(/^\n+|\n+$/g, "");
    if (!text.trim()) continue;
    parts.push(text);
  }
  return parts.join("\n\n");
}

/* 行内的 <br> 先记成一个占位符，到块这一层再决定怎么落：
 * 段落 / 列表项里是 Markdown 硬换行（"\" + 换行，渲染出来真的换行），首尾的（编辑器给空行垫的）直接去掉；
 * 标题和表格单元格里只能是一行，换成空格。 */
const BR_MARK = "\uE000";

function finishLines(text, joiner = "\\\n", escapeStarts = false) {
  const parts = text.replace(/^[\s\uE000]+|[\s\uE000]+$/g, "").split(/[ \t\n]*\uE000[ \t\n]*/);
  return parts.map((part) => (escapeStarts ? part.split("\n").map(escapeLineStart).join("\n") : part)).join(joiner);
}

/* ---------------- 转义：编辑区里是什么字，存下来就还是什么字 ---------------- */

/**
 * 字面的 `==`（P1-5 高亮的标记）：可能被当成高亮开头或结尾的才转义成 `\=\=`。
 * 两边都是空白的（`a == b`）怎么都凑不成高亮（要求紧贴非空白），原样留着，旧稿往返不变。
 */
function escapeEqRun(run, i, str) {
  const before = str[i - 1] || " ";
  const after = str[i + run.length] || " ";
  if (/\s/.test(before) && /\s/.test(after)) return run;
  return run.replace(/==/g, "\\=\\=");
}

/** 正文文字里的 Markdown 符号转义（* ` [ ] \\ ~~ ++ == 以及不在词中间的 _） */
function escapeText(s) {
  return s
    .replace(/[\\`*[\]]/g, "\\$&")
    .replace(/~~/g, "\\~\\~")
    .replace(/\+\+/g, "\\+\\+")
    .replace(/={2,}/g, escapeEqRun)
    .replace(/&(?=#?[a-z0-9]+;)/gi, "\\&")
    .replace(/_/g, (m, i, str) =>
      /[\p{L}\p{N}]/u.test(str[i - 1] || "") && /[\p{L}\p{N}]/u.test(str[i + 1] || "") ? "_" : "\\_"
    );
}

function textOut(raw) {
  // \u200b 是编辑器在行内格式后面垫的零宽空格，不进正文
  return escapeText(raw.replace(/\u00a0/g, " ").replace(/\u200b/g, ""));
}

/** 行首碰巧是块标记的文字（"- "、"1. "、"# "、"> "、"---"、"==="）：转义，免得被当成列表 / 标题 / 分隔线 */
function escapeLineStart(line) {
  if (/^\s*-(\s*-){2,}\s*$/.test(line) || /^\s*=+\s*$/.test(line)) return line.replace(/[-=]/, "\\$&");
  return line
    .replace(/^(\s*)(#{1,6}|[>+-])(?=\s|$)/, "$1\\$2")
    .replace(/^(\s*)(\d{1,9})([.)])(?=\s|$)/, "$1$2\\$3");
}

/**
 * 粗体 / 斜体 / 删除线：首尾的空白和标点挪到符号外面。
 * 「**注意：**后面」在 Markdown 里认不出来（收尾的 ** 前面是标点、后面紧跟着字），挪成「**注意**：后面」就稳了。
 */
function wrapMark(el, mark, index, mode) {
  const clone = el.cloneNode(true);
  let lead = "";
  let trail = "";
  const first = clone.firstChild;
  if (first && first.nodeType === Node.TEXT_NODE) {
    const m = first.nodeValue.match(/^[\s\p{P}\u00a0\u200b]+/u);
    if (m) {
      lead = m[0];
      first.nodeValue = first.nodeValue.slice(m[0].length);
    }
  }
  const last = clone.lastChild;
  if (last && last.nodeType === Node.TEXT_NODE) {
    const m = last.nodeValue.match(/[\s\p{P}\u00a0\u200b]+$/u);
    if (m) {
      trail = m[0];
      last.nodeValue = last.nodeValue.slice(0, last.nodeValue.length - m[0].length);
    }
  }
  const body = inline(clone, index, mode);
  const core = body.replace(/\uE000/g, "").trim() ? `${mark}${body}${mark}` : body;
  return textOut(lead) + core + textOut(trail);
}

function serializeBlock(node, index, mode) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = textOut(node.nodeValue).trim();
    return text ? escapeLineStart(text) : null;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const tag = node.tagName;
  if (tag === "BR") return null;

  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const body = finishLines(inline(node, index, mode), " ").replace(/\n/g, " ");
    if (!body) return null;
    return `${"#".repeat(level)} ${body}`;
  }

  if (tag === "P" || tag === "DIV" || tag === "FIGURE") {
    return finishLines(inline(node, index, mode), "\\\n", true) || null;
  }

  if (tag === "BLOCKQUOTE") {
    const inner = serializeBlocks(node, index, mode);
    // 提示框（P1-4）：首行 `> [!TIP]`（可带自定义标题），后面每行都以 `>` 起头；空的提示框也留着标记行
    const callout = calloutType(node.getAttribute("data-callout"));
    if (callout) {
      const title = (node.getAttribute("data-callout-title") || "").replace(/\s+/g, " ").trim();
      const head = `> [!${callout.toUpperCase()}]${title ? " " + title : ""}`;
      if (!inner.trim()) return head;
      const first = [...node.children].find(
        (c) => c.tagName !== "BR" && (c.textContent.replace(/[\s\u200b]/g, "") || c.querySelector("img, hr, table, pre"))
      );
      // 首块不是段落（列表、代码块、标题…）时空一行 `>`，免得被当成标记行的续行
      const sep = first && first.tagName === "P" ? "" : "\n>";
      return (
        head +
        sep +
        "\n" +
        inner
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n")
      );
    }
    if (!inner.trim()) return null;
    return inner
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
  }

  if (tag === "UL" || tag === "OL") {
    return serializeList(node, index, mode, "") || null;
  }

  if (tag === "PRE") {
    const lang = node.getAttribute("data-lang") || "";
    const code = (node.querySelector("code") || node).textContent.replace(/\n+$/, "");
    return "```" + lang + "\n" + code + "\n```";
  }

  if (tag === "HR") return "---";

  if (tag === "TABLE") return serializeTable(node, index, mode) || null;

  return finishLines(inline(node, index, mode), "\\\n", true) || null;
}

/* 列表项里可以直接出现的块：松散列表的段落（li > p）、列表里的代码块 / 引用 / 表格 / 标题 / 分隔线 */
const LI_PARA = new Set(["P", "DIV", "FIGURE"]);
const LI_BLOCK = new Set(["PRE", "BLOCKQUOTE", "TABLE", "HR", "H1", "H2", "H3", "H4", "H5", "H6"]);

/** 节点在列表项里算哪一段：list（子列表）/ para（段落）/ block（代码块等）/ null（行内） */
function liPartKind(node) {
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const tag = node.tagName;
  if (tag === "UL" || tag === "OL") return "list";
  if (LI_PARA.has(tag)) return "para";
  if (LI_BLOCK.has(tag)) return "block";
  return null;
}

/** 列表项的子节点按 DOM 顺序拆成几段：连续的行内节点并成一段 run，块各自一段 */
function liParts(nodes, stray) {
  const parts = [];
  let run = [];
  const flushRun = () => {
    if (run.length) parts.push({ kind: "run", nodes: run });
    run = [];
  };
  for (const node of nodes) {
    const kind = liPartKind(node);
    if (kind) {
      flushRun();
      parts.push(kind === "para" ? { kind, el: node, nodes: [...node.childNodes] } : { kind, el: node });
    } else if (stray) {
      // UL/OL 下面直接挂着的行内节点（旧版插图留下的 <img>、文字）：单独成段，别黏到上一项的文字里
      flushRun();
      parts.push({ kind: "para", nodes: [node] });
    } else {
      run.push(node);
    }
  }
  flushRun();
  return parts;
}

/** 子列表能不能紧跟在段落下一行（有序列表只有从 1 开始才能打断段落） */
function listCanInterrupt(list) {
  if (list.tagName !== "OL") return true;
  return (parseInt(list.getAttribute("start"), 10) || 1) === 1;
}

/** 列表项里两段之间空几行：松散列表一律空一行；紧凑列表尽量紧挨，只在会被并进上一段的地方空一行 */
function liPartSep(prev, cur, loose) {
  const prevTag = prev.el ? prev.el.tagName : "";
  const textual = (p) => p.kind === "run" || p.kind === "para";
  // 引用、表格后面紧跟一行会被当成它们的续行
  if (prevTag === "BLOCKQUOTE" || prevTag === "TABLE") return "\n\n";
  if (cur.kind === "list") return textual(prev) && !listCanInterrupt(cur.el) ? "\n\n" : "\n";
  if (loose) return "\n\n";
  // 子列表后面的文字不空行会并进子列表最后一项
  if (prev.kind === "list") return textual(cur) || cur.el.tagName === "TABLE" ? "\n\n" : "\n";
  return "\n";
}

const indentLines = (text, pad) => text.split("\n").map((line) => (line ? pad + line : line)).join("\n");

/** pad：这一层列表前面的缩进。子列表要缩到父项内容的起点（"- " 是 2 格，"10. " 是 4 格），
 *  否则有序列表下面的子项会被当成新列表。
 *  列表项里的段落、代码块、引用、表格逐块输出，续行缩进到 childPad（CommonMark 松散列表），不再拍成一行 */
function serializeList(list, index, mode, pad) {
  const ordered = list.tagName === "OL";
  // 有序列表保留起始序号（<ol start="3">）
  let seq = ordered ? Math.max(0, (parseInt(list.getAttribute("start"), 10) || 1) - 1) : 0;

  // UL/OL 下面混进来的非 LI 节点（旧版在列表里插图 / 粘贴留下的 <p>、Chrome 缩进出来的 <ul>）
  // 并到前一项后面输出，不能直接丢掉
  const items = [];
  for (const node of [...list.childNodes]) {
    if (node.nodeType === Node.ELEMENT_NODE && node.tagName === "LI") {
      items.push({ li: node, parts: liParts([...node.childNodes], false) });
      continue;
    }
    const stray =
      node.nodeType === Node.ELEMENT_NODE ? node.tagName !== "BR" : node.nodeType === Node.TEXT_NODE && node.nodeValue.trim();
    if (!stray) continue;
    if (!items.length) items.push({ li: null, parts: [] });
    items[items.length - 1].parts.push(...liParts([node], true));
  }

  // 松散列表（markdown-it 渲染成 li > p）：项与项、块与块之间都空一行，往返后仍是松散列表
  const loose = items.some((it) => it.parts.some((p) => p.kind === "para"));
  const out = [];

  for (const { li, parts } of items) {
    seq += 1;
    const checked = li ? li.getAttribute("data-checked") : null;
    let marker = ordered ? `${seq}. ` : "- ";
    if (checked != null) marker = `- [${checked === "true" ? "x" : " "}] `;

    const width = ordered && checked == null ? `${seq}. `.length : 2;
    const childPad = pad + " ".repeat(width);

    let text = "";
    let prev = null;
    for (const part of parts) {
      let body;
      if (part.kind === "list") {
        body = serializeList(part.el, index, mode, childPad);
      } else if (part.kind === "block") {
        // 列表项里的分隔线用 ***：--- 紧跟在文字下面会被当成二级标题
        body = part.el.tagName === "HR" ? "***" : serializeBlock(part.el, index, mode) || "";
        body = body.replace(/^\n+|\n+$/g, "");
      } else {
        // 第一段和旧版完全一样（硬换行续行缩进到 childPad），保证旧稿往返不变
        body = finishLines(inline({ childNodes: part.nodes }, index, mode), prev ? "\\\n" : "\\\n" + childPad, true);
      }
      if (!body.trim()) continue;

      if (!prev) {
        if (part.kind === "list") text = "\n" + body;
        else if (part.kind === "block") text = body.replace(/\n(?=.)/g, "\n" + childPad);
        else text = body;
      } else {
        const sep = liPartSep(prev, part, loose);
        text += sep + (part.kind === "list" ? body : indentLines(body, childPad));
      }
      prev = part;
    }

    out.push(pad + marker + text);
  }

  return out.join(loose ? "\n\n" : "\n");
}

function serializeTable(table, index, mode) {
  const rows = [...table.querySelectorAll("tr")].map((tr) =>
    [...tr.children]
      .filter((c) => c.tagName === "TH" || c.tagName === "TD")
      .map((c) =>
        finishLines(inline(c, index, mode), " ")
          .replace(/\n/g, " ")
          .replace(/\|/g, "\\|")
          .trim()
      )
  );
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const padRow = (row) => {
    const copy = [...row];
    while (copy.length < width) copy.push("");
    return copy;
  };
  const head = padRow(rows[0]);
  // P1-7：列对齐按首行单元格的 data-align（或 HTML 的 align）输出 :--- / :---: / ---:
  const firstRow = table.querySelector("tr");
  const headCells = firstRow ? [...firstRow.children].filter((c) => c.tagName === "TH" || c.tagName === "TD") : [];
  const SEP_BY_ALIGN = { left: ":---", center: ":---:", right: "---:" };
  const sep = head.map((_, i) => {
    const cell = headCells[i];
    const align = cell ? String(cell.getAttribute("data-align") || cell.getAttribute("align") || "").toLowerCase() : "";
    return SEP_BY_ALIGN[align] || "---";
  });
  return [head, sep, ...rows.slice(1).map(padRow)]
    .map((r) => `| ${r.join(" | ")} |`)
    .join("\n");
}

function inline(node, index, mode) {
  let out = "";
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += textOut(child.nodeValue);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const tag = child.tagName;
    if (tag === "BR") {
      out += BR_MARK;
      continue;
    }
    if (tag === "STRONG" || tag === "B") {
      out += wrapMark(child, "**", index, mode);
      continue;
    }
    if (tag === "U" || (tag === "SPAN" && /text-decoration[^;]*underline/i.test(child.getAttribute("style") || ""))) {
      // 空的下划线（拆掉格式、删光字留下的空壳）不输出标记，否则存成字面的 `++++`
      const body = inline(child, index, mode);
      out += body.split(BR_MARK).join("").trim() ? `++${body}++` : body;
      continue;
    }
    if (tag === "EM" || tag === "I") {
      out += wrapMark(child, "*", index, mode);
      continue;
    }
    if (tag === "MARK") {
      // 高亮（P1-5）：只把首尾空白挪到外面（`==` 要求两侧紧贴非空白），标点留在高亮里
      out += wrapTight(child, "==", index, mode);
      continue;
    }
    if (tag === "DEL" || tag === "S" || tag === "STRIKE") {
      out += wrapMark(child, "~~", index, mode);
      continue;
    }
    if (tag === "CODE") {
      if (child.closest("pre")) {
        out += child.textContent;
      } else {
        // 代码里本身有反引号：外面用两个，并且两头留空格
        const code = child.textContent.replace(/\u200b/g, "");
        // 空的行内代码（⌘E 刚插进去还没打字）不输出，否则存成一对字面反引号
        if (!code) continue;
        out += code.includes("`") ? "`` " + code + " ``" : "`" + code + "`";
      }
      continue;
    }
    if (tag === "A") {
      // 链接自带的 title（[文字](url "说明")）原样留着；「双击编辑链接」是编辑区给的悬停提示，不进正文
      out += `[${inline(child, index, mode)}](${child.getAttribute("href") || ""}${linkTitle(child)})`;
      continue;
    }
    if (tag === "IMG") {
      out += imageMarkdown(child, index, mode);
      continue;
    }
    out += inline(child, index, mode);
  }
  return out;
}

/** 高亮这类只要求「内侧紧贴非空白」的成对标记：首尾空白挪到外面，内容为空就只留文字 */
function wrapTight(el, mark, index, mode) {
  const body = inline(el, index, mode);
  const m = /^([\s\u00a0\u200b\uE000]*)([\s\S]*?)([\s\u00a0\u200b\uE000]*)$/.exec(body);
  const core = m[2];
  if (!core.replace(/\uE000/g, "").trim()) return body;
  return m[1] + mark + core + mark + m[3];
}

/** 图注（P1-9）：CommonMark 标准的 title，反斜杠和双引号转义，换行压成空格 */
function imageTitle(img) {
  const t = (img.getAttribute("title") || "").replace(/\s+/g, " ").trim();
  return t ? ` "${t.replace(/[\\"]/g, "\\$&")}"` : "";
}

const EDITOR_LINK_HINT = "双击编辑链接";

function linkTitle(a) {
  const t = (a.getAttribute("title") || "").replace(/\s+/g, " ").trim();
  if (!t || t === EDITOR_LINK_HINT) return "";
  return ` "${t.replace(/[\\"]/g, "\\$&")}"`;
}

function imageMarkdown(img, index, mode) {
  const id = img.getAttribute("data-img-id");
  const raw = img.getAttribute("src") || "";
  const alt = (img.getAttribute("alt") || "").replace(/[[\]]/g, "");
  const title = imageTitle(img);

  if (mode === "path") {
    const hit = id ? index.byId.get(id) : null;
    const path = hit ? String(hit.path || hit.filename || "") : "";
    return `![${alt}](${path ? path.replace(/ /g, "%20") : raw}${title})`;
  }
  if (id) return `![${alt}](${IMG_SCHEME}${id}${title})`;
  return `![${alt}](${raw}${title})`;
}

export { BLOCK_TAGS };
