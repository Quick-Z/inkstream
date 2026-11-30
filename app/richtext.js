/**
 * 墨川 inkstream — 富文本编辑层
 *
 * Markdown 始终是唯一的数据格式，这个模块只做两件事：
 *   1. Markdown → 可编辑的块结构（标题真的变大、加粗真的变粗）
 *   2. 编辑后的 DOM → Markdown（保存、预览、推送都用它）
 *
 * 之所以不在每次输入后整篇重渲染，是因为那会把光标弄丢；编辑时以 DOM 为准，
 * 只在需要保存/预览/撤销时序列化一次。
 */

const IMG_SCHEME = "inkstream-img:";

import { underlinePlugin } from "../shared/underline.js";

const md = window.markdownit({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false
});
md.use(underlinePlugin);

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

  // 待办：markdown-it 不认 GFM 任务列表，这里把 "- [ ] xxx" 还原成勾选框
  box.querySelectorAll("li").forEach((li) => {
    const m = (li.textContent || "").match(/^\[([ xX])\]\s+([\s\S]*)$/);
    if (!m) return;
    li.setAttribute("data-checked", m[1].toLowerCase() === "x" ? "true" : "false");
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode();
    if (first) first.nodeValue = first.nodeValue.replace(/^\[[ xX]\]\s+/, "");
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

/** 正文文字里的 Markdown 符号转义（* ` [ ] \\ ~~ 以及不在词中间的 _） */
function escapeText(s) {
  return s
    .replace(/[\\`*[\]]/g, "\\$&")
    .replace(/~~/g, "\\~\\~")
    .replace(/\+\+/g, "\\+\\+")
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

/** pad：这一层列表前面的缩进。子列表要缩到父项内容的起点（"- " 是 2 格，"10. " 是 4 格），
 *  否则有序列表下面的子项会被当成新列表 */
function serializeList(list, index, mode, pad) {
  const ordered = list.tagName === "OL";
  const lines = [];
  // 有序列表保留起始序号（<ol start="3">）
  let seq = ordered ? Math.max(0, (parseInt(list.getAttribute("start"), 10) || 1) - 1) : 0;

  for (const li of [...list.children]) {
    if (li.tagName !== "LI") continue;
    seq += 1;

    const nested = [...li.children].filter((c) => c.tagName === "UL" || c.tagName === "OL");
    let contentNode = li;
    if (nested.length) {
      contentNode = li.cloneNode(true);
      [...contentNode.children]
        .filter((c) => c.tagName === "UL" || c.tagName === "OL")
        .forEach((c) => c.remove());
    }

    const checked = li.getAttribute("data-checked");
    let marker = ordered ? `${seq}. ` : "- ";
    if (checked != null) marker = `- [${checked === "true" ? "x" : " "}] `;

    const width = ordered && checked == null ? `${seq}. `.length : 2;
    const childPad = pad + " ".repeat(width);
    const body = finishLines(inline(contentNode, index, mode), "\\\n" + childPad, true);
    lines.push(pad + marker + body);

    for (const child of nested) lines.push(serializeList(child, index, mode, childPad));
  }

  return lines.join("\n");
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
  const sep = head.map(() => "---");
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
      out += `++${inline(child, index, mode)}++`;
      continue;
    }
    if (tag === "EM" || tag === "I") {
      out += wrapMark(child, "*", index, mode);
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
        out += code.includes("`") ? "`` " + code + " ``" : "`" + code + "`";
      }
      continue;
    }
    if (tag === "A") {
      out += `[${inline(child, index, mode)}](${child.getAttribute("href") || ""})`;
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

function imageMarkdown(img, index, mode) {
  const id = img.getAttribute("data-img-id");
  const raw = img.getAttribute("src") || "";
  const alt = (img.getAttribute("alt") || "").replace(/[[\]]/g, "");

  if (mode === "path") {
    const hit = id ? index.byId.get(id) : null;
    const path = hit ? String(hit.path || hit.filename || "") : "";
    return `![${alt}](${path ? path.replace(/ /g, "%20") : raw})`;
  }
  if (id) return `![${alt}](${IMG_SCHEME}${id})`;
  return `![${alt}](${raw})`;
}

export { BLOCK_TAGS };
