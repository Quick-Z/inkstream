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

const md = window.markdownit({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false
});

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

function serializeBlock(node, index, mode) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue.replace(/\u00a0/g, " ").replace(/\u200b/g, "");
    return text.trim() ? text : null;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const tag = node.tagName;
  if (tag === "BR") return null;

  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const body = inline(node, index, mode).trim();
    if (!body) return null;
    return `${"#".repeat(level)} ${body}`;
  }

  if (tag === "P" || tag === "DIV" || tag === "FIGURE") {
    return inline(node, index, mode).trim() || null;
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
    return serializeList(node, index, mode, 0) || null;
  }

  if (tag === "PRE") {
    const lang = node.getAttribute("data-lang") || "";
    const code = (node.querySelector("code") || node).textContent.replace(/\n+$/, "");
    return "```" + lang + "\n" + code + "\n```";
  }

  if (tag === "HR") return "---";

  if (tag === "TABLE") return serializeTable(node, index, mode) || null;

  return inline(node, index, mode).trim() || null;
}

function serializeList(list, index, mode, depth) {
  const ordered = list.tagName === "OL";
  const pad = "  ".repeat(depth);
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

    const body = inline(contentNode, index, mode).trim();
    lines.push(pad + marker + body);

    for (const child of nested) lines.push(serializeList(child, index, mode, depth + 1));
  }

  return lines.join("\n");
}

function serializeTable(table, index, mode) {
  const rows = [...table.querySelectorAll("tr")].map((tr) =>
    [...tr.children]
      .filter((c) => c.tagName === "TH" || c.tagName === "TD")
      .map((c) =>
        inline(c, index, mode)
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
      // \u200b 是编辑器在行内格式后面垫的零宽空格，不进正文
      out += child.nodeValue.replace(/\u00a0/g, " ").replace(/\u200b/g, "");
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const tag = child.tagName;
    if (tag === "BR") {
      out += "\n";
      continue;
    }
    if (tag === "STRONG" || tag === "B") {
      const body = inline(child, index, mode);
      out += body.trim() ? `**${body}**` : body;
      continue;
    }
    if (tag === "EM" || tag === "I") {
      const body = inline(child, index, mode);
      out += body.trim() ? `*${body}*` : body;
      continue;
    }
    if (tag === "DEL" || tag === "S" || tag === "STRIKE") {
      out += `~~${inline(child, index, mode)}~~`;
      continue;
    }
    if (tag === "CODE") {
      if (child.closest("pre")) {
        out += inline(child, index, mode);
      } else {
        out += "`" + child.textContent + "`";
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
