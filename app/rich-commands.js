/**
 * 墨川 — 长文编辑器（所见即所得）：链接、格式命令、回车拆块、块类型转换（从 app.js 拆出）
 */
import { isFoldHidden, unfoldAt } from "./fold.js";
import { toast } from "./delete-undo.js";
import { mergeAdjacentLists } from "./block-ops.js";
import { toggleInlineTag } from "./inline-ops.js";
import { platformKey } from "./keys.js";
import { makeCallout, setCallout, clearCallout } from "./editor-syntax.js";
import { codeEnter } from "./code-tools.js";
import { ZWSP_RE, applyTagStyle, blockOf, els, listItemHostOf, placeCaretEnd, placeCaretStart, syncFromRich } from "./app.js";
import { commitHistory } from "./edit-history.js";
import { cleanZwsp, outdentListItem, setZwspNode } from "./rich-markdown.js";

/* ------------------------------------------------------------------ */
/* 富文本编辑：命令与结构化回车                                        */
/* ------------------------------------------------------------------ */

export function replaceBlockTag(el, tag) {
  const next = document.createElement(tag);
  for (const attr of [...el.attributes]) next.setAttribute(attr.name, attr.value);
  next.innerHTML = el.innerHTML;
  el.replaceWith(next);
  applyTagStyle(next);
  placeCaretEnd(next);
  return next;
}

/* ---------------- 链接：文案和 URL 都能改 ---------------- */

export let linkDialog = null;
export let linkPill = null;
let linkPillAnchor = null;
export let linkPillTimer = null;
let linkPillShowTimer = null;
// UI-64：悬停约 300ms 才出（鼠标划过一串链接不会一个个弹出来），离开约 200ms 收起；指针挪进浮条就留着
const LINK_PILL_SHOW_MS = 300;
const LINK_PILL_HIDE_MS = 200;
// UI-55：「取消链接」在悬停条和链接面板里用同一个断链图标
const UNLINK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 15 7 17a3.5 3.5 0 0 1-5-5l2-2"/><path d="m15 9 2-2a3.5 3.5 0 0 1 5 5l-2 2"/><path d="M4 20 20 4"/></svg>';

export function linkElementAt(node) {
  const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
  return el && el.closest ? el.closest("a[href]") : null;
}

/** 当前选区是否落在同一个链接里（光标在链接里也算） */
function linkInSelection() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const anchor = linkElementAt(range.startContainer);
  if (!anchor) return null;
  if (range.collapsed) return anchor;
  return anchor.contains(range.endContainer) ? anchor : null;
}

export function safeLinkHref(raw) {
  let href = String(raw || "").trim();
  if (!href || /\s/.test(href)) return "";
  // 不允许脚本类链接；普通网址没写协议就补 https://
  if (/^(javascript|data|vbscript):/i.test(href)) return "";
  if (/^(https?:\/\/|mailto:|tel:|#|\/)/i.test(href)) {
    return /^https?:\/\/$/i.test(href) ? "" : href;
  }
  if (/^[\w.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(href)) return "https://" + href;
  return "";
}

/* ---------- 已有链接的悬停浮条（Notion 式：URL + 编辑） ---------- */

function ensureLinkPill() {
  if (linkPill) return linkPill;
  const el = document.createElement("div");
  el.className = "link-pill hidden";
  el.innerHTML = `
    <button type="button" class="link-pill-url" data-act="open" title="打开链接">
      <span></span>
    </button>
    <span class="link-pill-actions">
      <button type="button" class="link-pill-icon" data-act="edit" title="编辑链接（${platformKey("⌘K")}）" aria-label="编辑链接">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>
      </button>
      <button type="button" class="link-pill-icon" data-act="remove" title="取消链接（文字留着）" aria-label="取消链接">
        ${UNLINK_ICON}
      </button>
      <span class="link-pill-sep" aria-hidden="true"></span>
      <button type="button" class="link-pill-icon" data-act="copy" title="复制链接" aria-label="复制链接">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
      </button>
    </span>`;
  el.addEventListener("mouseenter", () => clearTimeout(linkPillTimer));
  // UI-64：离开浮条也等一下再收，挪回链接上还能接着用
  el.addEventListener("mouseleave", () => scheduleHideLinkPill());
  el.querySelector('[data-act="open"]').addEventListener("click", () => {
    const href = linkPillAnchor && linkPillAnchor.getAttribute("href");
    if (href) window.open(href, "_blank", "noopener");
  });
  el.querySelector('[data-act="edit"]').addEventListener("click", () => {
    const anchor = linkPillAnchor;
    hideLinkPill();
    if (anchor) openLinkDialog({ anchor });
  });
  el.querySelector('[data-act="remove"]').addEventListener("click", () => {
    const anchor = linkPillAnchor;
    if (!anchor) return;
    commitHistory();
    const parent = anchor.parentNode;
    // 只拆掉 <a>，里面的粗体、斜体留着（E11）
    anchor.replaceWith(...anchor.childNodes);
    parent.normalize();
    syncFromRich();
    hideLinkPill();
    toast("已取消链接");
  });
  el.querySelector('[data-act="copy"]').addEventListener("click", async () => {
    const href = linkPillAnchor && linkPillAnchor.getAttribute("href");
    if (!href) return;
    const ok = await copyLinkUrl(href);
    toast(ok ? "链接已复制" : "复制失败，请手动复制");
  });
  document.body.appendChild(el);
  linkPill = el;
  return el;
}

async function copyLinkUrl(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (err) {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

export function hideLinkPill() {
  clearTimeout(linkPillTimer);
  clearTimeout(linkPillShowTimer);
  dropLinkPill();
}

/** 只收起当前这条；不取消等着出的下一条（从链接 A 直接挪到相邻的链接 B 时，B 照常出） */
function dropLinkPill() {
  if (linkPill) linkPill.classList.add("hidden");
  linkPillAnchor = null;
}

export function linkPillShown(anchor) {
  return !!linkPill && !linkPill.classList.contains("hidden") && (!anchor || linkPillAnchor === anchor);
}

/** 选区浮条开着时不出链接条：两条都放在文字上方，会叠在一起 */
function bubbleShown() {
  return !!els.bubbleBar && !els.bubbleBar.classList.contains("hidden");
}

/**
 * point：悬停时的指针位置。链接折行时按指针所在那一行定位，不按整个链接的外框（会跨两行）。
 * UI-64：默认放在链接上方，不挡住下面正要读的那一行；上方贴到编辑区顶边放不下时才放下面。
 */
function showLinkPill(anchor, point = null) {
  if (!anchor || !anchor.isConnected || linkDialog || bubbleShown()) return;
  const el = ensureLinkPill();
  linkPillAnchor = anchor;
  const href = anchor.getAttribute("href") || "";
  el.querySelector("span").textContent = href || "链接";
  el.classList.remove("hidden");
  const lines = [...anchor.getClientRects()].filter((x) => x.width || x.height);
  const r =
    (point && lines.find((x) => point.y >= x.top - 1 && point.y <= x.bottom + 1)) || lines[0] || anchor.getBoundingClientRect();
  const w = el.offsetWidth || 240;
  const h = el.offsetHeight || 30;
  const left = Math.min(Math.max(12, r.left), window.innerWidth - w - 12);
  const minTop = Math.max(12, els.wysiwyg ? els.wysiwyg.getBoundingClientRect().top : 12);
  let top = r.top - h - 6;
  if (top < minTop) top = r.bottom + 6;
  if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 6);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

/** UI-64：悬停意图，停够 LINK_PILL_SHOW_MS 才出；期间移开就作罢 */
export function scheduleShowLinkPill(anchor, point) {
  clearTimeout(linkPillShowTimer);
  linkPillShowTimer = setTimeout(() => showLinkPill(anchor, point), LINK_PILL_SHOW_MS);
}

export function scheduleHideLinkPill(delay = LINK_PILL_HIDE_MS) {
  clearTimeout(linkPillShowTimer);
  clearTimeout(linkPillTimer);
  if (!linkPillShown()) return;
  linkPillTimer = setTimeout(dropLinkPill, delay);
}

/**
 * 链接面板的锚点：优先用选区矩形。
 * 空块 / <br> 上的折叠选区在 Chromium 里会量出 0×0（页面左上角），
 * 这时退回光标所在块的矩形，保证面板还在编辑器里、跟着光标走。
 */
function linkRangeRect(range) {
  if (!range) return null;
  const direct = range.getBoundingClientRect();
  if (direct && (direct.width || direct.height)) return direct;
  const rects = typeof range.getClientRects === "function" ? range.getClientRects() : null;
  if (rects && rects.length && (rects[0].width || rects[0].height)) return rects[0];
  const node = range.startContainer;
  const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
  const block = el && el.closest ? el.closest("p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th, div") : null;
  if (block) {
    const rect = block.getBoundingClientRect();
    if (rect.width || rect.height) return rect;
  }
  return null;
}

export function openLinkDialog(args = {}) {
  if (linkDialog) linkDialog.close();
  hideLinkPill();

  const sel = window.getSelection();
  const anchor = args.anchor || linkInSelection();
  let range = null;
  let selected = "";
  let originalHref = "";
  let originalText = "";
  let originalHtml = "";
  // 新建链接时原来选中的那段内容（带格式）：取消时原样放回（E10 / E11）
  let removedFrag = null;

  if (anchor) {
    originalHref = anchor.getAttribute("href") || "";
    originalText = anchor.textContent || "";
    originalHtml = anchor.innerHTML;
  } else {
    if (!sel || !sel.rangeCount || !els.wysiwyg.contains(sel.anchorNode)) {
      toast("先把光标放在正文里，或者选中一段文字");
      return null;
    }
    range = sel.getRangeAt(0).cloneRange();
    // E11：跨段的选区只取第一段，别把两段并成一段
    const startBlock = blockOf(range.startContainer);
    if (startBlock && !startBlock.contains(range.endContainer)) range.setEnd(startBlock, startBlock.childNodes.length);
    selected = range.toString().trim();
  }

  let created = null;
  let draftText = anchor ? originalText : selected || "链接文字";
  let draftHref = anchor ? originalHref : "";
  let historyDone = false;

  const pop = document.createElement("div");
  pop.className = "link-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", anchor ? "编辑链接" : "插入链接");
  // UI-55：字段叫「网址 / 显示文字」（「链接标题」改的其实是正文里显示的字）；取消链接和悬停条同一个断链图标
  pop.innerHTML = `
    <label class="link-pop-field">
      <span>网址</span>
      <input class="link-pop-input" data-field="url" type="text" maxlength="2000" spellcheck="false" placeholder="粘贴链接或输入网址" />
    </label>
    <label class="link-pop-field">
      <span>显示文字</span>
      <input class="link-pop-input" data-field="text" type="text" maxlength="200" spellcheck="false" placeholder="正文里显示的文字" />
    </label>
    <p class="link-pop-error" role="alert" hidden></p>
    <div class="link-pop-foot">
      <button type="button" class="link-pop-remove" title="去掉链接，文字留着">
        ${UNLINK_ICON}
        取消链接
      </button>
      <span class="link-pop-hint">Enter 保存 · Esc 取消</span>
    </div>`;
  document.body.appendChild(pop);

  const urlField = pop.querySelector('[data-field="url"]');
  const titleField = pop.querySelector('[data-field="text"]');
  const errorEl = pop.querySelector(".link-pop-error");
  const removeBtn = pop.querySelector(".link-pop-remove");
  urlField.value = draftHref;
  titleField.value = draftText;
  removeBtn.hidden = !anchor && !created;

  // UI-61：错误节点靠 hidden 属性收起（cards.css [hidden]{display:none}），原来只切 class，错误永远显示不出来
  const showError = (text) => {
    const was = !errorEl.hidden;
    errorEl.textContent = text || "";
    errorEl.hidden = !text;
    if (text) urlField.setAttribute("aria-invalid", "true");
    else urlField.removeAttribute("aria-invalid");
    // 面板高度变了：放在选区上方时要跟着挪，别盖住选区
    if (was !== !!text && !closed) position();
  };

  const touchHistory = () => {
    if (historyDone) return;
    commitHistory();
    historyDone = true;
  };

  const ensureCreated = () => {
    if (anchor) return anchor;
    if (created) return created;
    if (!range || !els.wysiwyg.contains(range.startContainer)) return null;
    const a = document.createElement("a");
    a.setAttribute("href", draftHref || "https://");
    applyTagStyle(a);
    removedFrag = range.extractContents();
    if (selected && draftText === selected) {
      // E11：标题没改过，就把选中的内容原样包进链接，粗体、斜体、首尾空格都保留
      const copy = removedFrag.cloneNode(true);
      copy.querySelectorAll("a").forEach((inner) => inner.replaceWith(...inner.childNodes));
      a.appendChild(copy);
    } else {
      a.textContent = draftText || draftHref || "链接文字";
    }
    range.insertNode(a);
    created = a;
    removeBtn.hidden = false;
    return a;
  };

  /** URL 改了才动 href；新链接在第一次拿到合法 URL 时才真正插入。quiet：不合法时不报错（边打字边应用时用） */
  const applyUrl = ({ quiet = false } = {}) => {
    const raw = urlField.value.trim();
    if (!raw) {
      if (!quiet) showError("请填写网址");
      return false;
    }
    // 已有链接的地址没动过（或改回原样）：照原样放行。导入的 ftp://、相对路径这类不在白名单里，也不该拦住只改文字的人
    if (anchor && raw === originalHref.trim()) {
      showError("");
      if (anchor.getAttribute("href") !== originalHref) {
        touchHistory();
        anchor.setAttribute("href", originalHref);
      }
      return true;
    }
    const href = safeLinkHref(raw);
    if (!href) {
      if (!quiet) showError("网址格式不对：可以填 https:// 开头的地址、example.com 这样的域名、mailto: 或 #锚点");
      return false;
    }
    showError("");
    draftHref = href;
    if (!anchor && !created) {
      const a = ensureCreated();
      if (!a) {
        showError("选区已经丢失，请关掉后重新选中文字。");
        return false;
      }
      a.setAttribute("href", href);
    } else {
      touchHistory();
      (anchor || created).setAttribute("href", href);
    }
    return true;
  };

  const applyText = () => {
    const text = titleField.value.trim();
    if (!text) return;
    draftText = text;
    const target = anchor || created;
    if (!target) return;
    if ((target.textContent || "").trim() === text) return;
    touchHistory();
    target.textContent = text;
  };

  urlField.addEventListener("input", () => {
    // 已有链接：合法就实时更新；新链接：合法时才插入。
    // UI-61：打字途中不报错（每敲一个字闪一次红字），只清掉旧错误；回车或失焦时才校验
    if (!errorEl.hidden) showError("");
    if (urlField.value.trim()) applyUrl({ quiet: true });
  });
  urlField.addEventListener("blur", () => {
    if (!closed && urlField.value.trim()) applyUrl();
  });
  titleField.addEventListener("input", applyText);

  const position = () => {
    const rect = anchor
      ? anchor.getBoundingClientRect()
      : linkRangeRect(range) || els.wysiwyg.getBoundingClientRect();
    const w = pop.offsetWidth || 340;
    const h = pop.offsetHeight || 170;
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - w - 12);
    let top = rect.bottom + 8;
    if (top + h > window.innerHeight - 12) top = Math.max(12, rect.top - h - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };

  let closed = false;
  const close = ({ cancel = false, commit = true } = {}) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey, true);
    if (cancel) {
      if (anchor) {
        anchor.setAttribute("href", originalHref);
        // 只在文字真被改过时才还原，别把链接里的粗体、斜体压平（E11）
        if (anchor.innerHTML !== originalHtml) anchor.innerHTML = originalHtml;
      } else if (created) {
        // 新建的链接取消：原来选中的内容原样放回；空光标插的占位字直接删掉（E10）
        if (removedFrag && removedFrag.childNodes.length) created.replaceWith(removedFrag);
        else created.remove();
        syncFromRich();
      }
    } else if (commit) {
      applyText();
      const raw = urlField.value.trim();
      // UI-61：点面板外面关掉时地址不对也要说一声（原来新链接悄悄没了，旧链接的改动也悄悄作废）
      if ((anchor || created || raw) && !applyUrl({ quiet: true })) {
        const why = !raw ? "没填网址" : safeLinkHref(raw) ? "选区已经丢失" : "链接地址不对";
        toast(anchor || created ? `${why}，链接还是原来的地址` : `${why}，没有添加`, { tone: "error" });
      }
    }
    pop.remove();
    hideLinkPill();
    if (linkDialog && linkDialog.pop === pop) linkDialog = null;
    if (!cancel) syncFromRich();
  };

  const onOutside = (e) => {
    if (pop.contains(e.target)) return;
    close();
  };

  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close({ cancel: true });
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && (e.target === urlField || e.target === titleField)) {
      e.preventDefault();
      const ok = applyUrl();
      applyText();
      // UI-61：地址不对就留着面板、亮出原因，焦点回到网址框去改
      if (!ok) {
        if (document.activeElement !== urlField) urlField.focus({ preventScroll: true });
        return;
      }
      close();
    }
  };

  pop.addEventListener("mousedown", (e) => e.stopPropagation());
  removeBtn.addEventListener("click", () => {
    const target = anchor || created;
    if (!target) return;
    touchHistory();
    // 移除链接只拆掉 <a>，里面的粗体、斜体留着（E11）
    target.replaceWith(...target.childNodes);
    close({ commit: false });
    syncFromRich();
  });
  document.addEventListener("mousedown", onOutside, true);
  document.addEventListener("keydown", onKey, true);

  linkDialog = { pop, close };
  position();
  requestAnimationFrame(() => {
    if (anchor) {
      titleField.focus({ preventScroll: true });
      titleField.select();
    } else {
      urlField.focus({ preventScroll: true });
      urlField.select();
    }
    position();
  });
  return linkDialog;
}

function toggleHeading(block, tag) {
  if (!block || block.tagName === "LI") return;
  if (block.tagName === tag) replaceBlockTag(block, "P");
  else replaceBlockTag(block, tag);
}

function toggleQuote(block) {
  if (!block) return;
  const quote = block.closest("blockquote");
  if (quote) {
    const frag = document.createDocumentFragment();
    [...quote.childNodes].forEach((n) => frag.appendChild(n));
    // 插进文档后 fragment 就空了，先记下第一个块
    const first = frag.firstElementChild;
    quote.replaceWith(frag);
    if (first && first.nodeType === Node.ELEMENT_NODE) {
      applyTagStyle(first);
      placeCaretEnd(first);
    }
    return first;
  }
  const wrap = document.createElement("blockquote");
  block.replaceWith(wrap);
  wrap.appendChild(block);
  applyTagStyle(wrap);
  placeCaretEnd(block);
  return block;
}

function makeCodeBlock(block) {
  if (!block) return;
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  const text = block.innerText.replace(/\n+$/, "");
  if (text) {
    code.textContent = text;
  } else {
    // 空的 inline 元素放不住光标，塞个 <br>，光标落在它前面
    code.appendChild(document.createElement("br"));
  }
  pre.appendChild(code);
  applyTagStyle(pre);
  applyTagStyle(code);
  block.replaceWith(pre);
  if (text) placeCaretEnd(code);
  else placeCaretStart(code);
  return code;
}

function makeList(block, tag) {
  if (!block) return null;
  if (block.tagName === "LI") {
    const list = block.parentElement;
    if (list && list.tagName !== tag) {
      const next = document.createElement(tag);
      while (list.firstChild) next.appendChild(list.firstChild);
      applyTagStyle(next);
      list.replaceWith(next);
      mergeAdjacentLists(next);
    }
    return block;
  }
  const li = document.createElement("li");
  li.innerHTML = block.innerHTML;
  if (!li.textContent.trim() && !li.querySelector("img")) li.innerHTML = "<br>";
  applyTagStyle(li);
  const list = document.createElement(tag);
  applyTagStyle(list);
  list.appendChild(li);
  block.replaceWith(list);
  // 紧挨着同类列表就并进去，视觉上是同一串，不会断成两个列表（合并逻辑和块移动共用，在 block-ops.js）
  mergeAdjacentLists(list);
  placeCaretEnd(li);
  return li;
}

function makeTodo(block) {
  if (!block) return;
  // 用 makeList 返回的那一项，别再按「文档里最后一个 li」去猜，会串到别的列表
  const li = makeList(block, "UL");
  if (li && li.tagName === "LI") {
    li.setAttribute("data-checked", "false");
    placeCaretEnd(li);
  }
  return li;
}

function insertHr(block) {
  const hr = document.createElement("hr");
  applyTagStyle(hr);
  const p = document.createElement("p");
  p.innerHTML = "<br>";
  applyTagStyle(p);
  if (block && block.isConnected) {
    // 把原来那个空块换成「分割线 + 新段落」，别在 hr 上面留一行空行
    block.after(hr);
    hr.after(p);
    block.remove();
  } else {
    els.wysiwyg.append(hr, p);
  }
  placeCaretStart(p);
  return p;
}

function makeTable(block, headers) {
  const typed = Array.isArray(headers) && headers.length > 0;
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  (typed ? headers : ["列 1", "列 2"]).forEach((text) => {
    const th = document.createElement("th");
    th.textContent = text;
    applyTagStyle(th);
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  const bodyRow = document.createElement("tr");
  (typed ? headers.map(() => "") : ["内容", "内容"]).forEach((text) => {
    const td = document.createElement("td");
    if (text) td.textContent = text;
    else td.innerHTML = "<br>";
    applyTagStyle(td);
    bodyRow.appendChild(td);
  });
  tbody.appendChild(bodyRow);
  table.appendChild(tbody);
  applyTagStyle(table);

  if (block && block.isConnected) {
    block.replaceWith(table);
  } else {
    els.wysiwyg.appendChild(table);
  }
  if (typed) {
    // 表头是自己敲的：光标直接进第一行内容
    const cell = table.querySelector("td");
    placeCaretStart(cell);
    return cell;
  }
  const first = table.querySelector("th");
  if (first) {
    // 选中占位文字，直接打字就替换（和 Notion 一样）
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(first);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return first;
}

export function applyToolRich(action) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  if (!els.wysiwyg.contains(sel.anchorNode)) return;

  const block = blockOf(sel.anchorNode);
  // 行内格式按选区起点所在的块处理（反向拖选时 anchor 在后面那块）
  const startBlock = blockOf(sel.getRangeAt(0).startContainer) || block;
  // P0-1：一次操作只占一步撤销（改之前提交一次，改完同步后再提交一次）
  commitHistory();
  // 标题 / 表头里的加粗不走 execCommand：主题本来就是粗体，execCommand 会生成 font-weight:normal 的 span，
  // 界面去粗了 Markdown 却没变（E15）。这里手动包上 / 拆掉 <strong>，存成 `## **x**`
  if (action === "bold" && startBlock && /^(H[1-6]|TH)$/.test(startBlock.tagName)) {
    cleanZwsp();
    afterInlineToggle(toggleInlineTag({ block: startBlock, tag: "strong", match: ["STRONG", "B"], applyTagStyle }));
    syncFromRich();
    commitHistory();
    return;
  }
  const exec = { bold: "bold", italic: "italic", underline: "underline", strike: "strikeThrough" }[action];
  if (exec) {
    document.execCommand(exec);
    syncFromRich();
    commitHistory();
    return;
  }

  switch (action) {
    case "code":
      toggleInlineCode(startBlock);
      break;
    case "highlight":
      // P1-5：⌘⇧H / 浮条荧光笔，再按一次取消；代码块里不处理
      if (startBlock && !startBlock.closest("pre")) {
        cleanZwsp();
        afterInlineToggle(toggleInlineTag({ block: startBlock, tag: "mark", match: ["MARK"], applyTagStyle }), "高亮不能跨段，只处理了第一段");
      }
      break;
    case "link":
      openLinkDialog();
      break;
    case "h1":
      toggleHeading(block, "H1");
      break;
    case "h2":
      toggleHeading(block, "H2");
      break;
    case "h3":
      toggleHeading(block, "H3");
      break;
    case "quote":
      toggleQuote(block);
      break;
    case "codeblock":
      makeCodeBlock(block);
      break;
    case "ul":
      makeList(block, "UL");
      break;
    case "ol":
      makeList(block, "OL");
      break;
    case "todo":
      makeTodo(block);
      break;
    case "hr":
      insertHr(block);
      break;
    default:
      break;
  }
  syncFromRich();
  commitHistory();
}

/** ⌘E / 浮条「行内代码」：选区在 code 里就去掉外壳，否则只在一个块里包 <code>；代码块里不处理（P0-4） */
function toggleInlineCode(block) {
  if (!block || block.closest("pre")) return;
  cleanZwsp();
  afterInlineToggle(toggleInlineTag({ block, tag: "code", match: ["CODE"], textOnly: true, applyTagStyle }), "行内代码不能跨段，只包了第一段");
}

function afterInlineToggle(res, crossedText = "格式不能跨段，只处理了第一段") {
  if (!res) return;
  // 光标后面垫的零宽空格交给 cleanZwsp：一打字就删掉
  if (res.zwsp) setZwspNode(res.zwsp);
  if (res.error) toast(res.error);
  else if (res.crossed) toast(crossedText);
}

/* ---------------- 回车：拆块 / 列表续行 ---------------- */

function splitListItem(li) {
  const list = li.parentElement;
  const empty = !li.textContent.replace(/\u200b/g, "").trim() && !li.querySelector("img");

  if (empty && list.parentElement && list.parentElement.tagName === "LI") {
    // 嵌套的空项再按回车：先退一级（Typora / Notion）
    outdentListItem(li);
    return;
  }

  if (empty) {
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    applyTagStyle(p);

    const rest = [];
    let node = li.nextElementSibling;
    while (node) {
      rest.push(node);
      node = node.nextElementSibling;
    }
    if (rest.length) {
      const tail = document.createElement(list.tagName);
      applyTagStyle(tail);
      rest.forEach((n) => tail.appendChild(n));
      list.after(p);
      p.after(tail);
    } else {
      list.after(p);
    }
    li.remove();
    if (!list.children.length) list.remove();
    placeCaretStart(p);
    return;
  }

  // 从光标处拆开：光标后面的字（连同子列表）带到新的一项里
  const sel = window.getSelection();
  const range = sel.getRangeAt(0);
  if (!range.collapsed) range.deleteContents();
  const tail = document.createRange();
  tail.setStart(range.startContainer, range.startOffset);
  tail.setEnd(li, li.childNodes.length);
  const frag = tail.extractContents();

  const next = document.createElement("li");
  if (li.getAttribute("data-checked") != null) next.setAttribute("data-checked", "false");
  next.appendChild(frag);
  const needsLine = (el) => {
    const first = el.firstChild;
    return !first || (first.nodeType === Node.ELEMENT_NODE && (first.tagName === "UL" || first.tagName === "OL"));
  };
  if (!next.textContent.replace(/\u200b/g, "").trim() && !next.querySelector("img, ul, ol")) next.innerHTML = "<br>";
  else if (needsLine(next)) next.prepend(document.createElement("br"));
  if (needsLine(li)) li.prepend(document.createElement("br"));
  applyTagStyle(next);
  li.after(next);
  placeCaretStart(next);
}

/** 列表项拆开后收拾里面的段落：拆空的 <p> 删掉（只剩它时垫 <br>），开头是子列表时垫一行 */
function tidyListItem(li) {
  if (!li || !li.isConnected || li.tagName !== "LI") return;
  [...li.children]
    .filter((c) => /^(P|DIV)$/.test(c.tagName) && isBlankBlock(c))
    .forEach((p) => {
      if (li.children.length > 1) p.remove();
      else p.innerHTML = "<br>";
    });
  const first = li.firstElementChild;
  if (!first) {
    if (!li.textContent.replace(ZWSP_RE, "").trim()) li.innerHTML = "<br>";
    return;
  }
  if (first.tagName !== "UL" && first.tagName !== "OL") return;
  for (let n = li.firstChild; n && n !== first; n = n.nextSibling) {
    if (n.nodeValue && n.nodeValue.replace(ZWSP_RE, "").trim()) return;
  }
  li.prepend(document.createElement("br"));
}

/** 松散列表项里按回车：和普通列表项一样拆成两项，光标放进新项的第一段 */
function splitLooseListItem(li) {
  const empty = !li.textContent.replace(ZWSP_RE, "").trim() && !li.querySelector("img");
  splitListItem(li);
  if (empty) return;
  const next = li.nextElementSibling;
  tidyListItem(li);
  tidyListItem(next);
  const first = next && next.firstElementChild;
  if (first && /^(P|DIV)$/.test(first.tagName) && listItemHostOf(first) === next) placeCaretStart(first);
}

export function splitRichBlock() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  const block = blockOf(range.startContainer);
  if (!block) return;

  if (block.tagName === "PRE") {
    // P1-6：新行继承上一行的缩进；最后一行是空行时再按回车，跳出代码块（code-tools.js）
    codeEnter(block);
    return;
  }
  if (block.tagName === "LI") {
    splitListItem(block);
    syncFromRich();
    return;
  }
  // 松散列表（li > p）：回车拆的是列表项，不在列表项里另起段落（R15 / P0-2）
  if (/^(P|DIV)$/.test(block.tagName) && block.parentElement && block.parentElement.tagName === "LI") {
    splitLooseListItem(block.parentElement);
    syncFromRich();
    return;
  }

  if (!range.collapsed) range.deleteContents();

  // 引用里的空行再按回车：跳出引用（和列表一样）
  const parent = block.parentElement;
  if (parent && parent.tagName === "BLOCKQUOTE" && isBlankBlock(block)) {
    splitContainerAfter(block);
    parent.after(block);
    block.innerHTML = "<br>";
    applyTagStyle(block);
    if (!parent.children.length) parent.remove();
    placeCaretStart(block);
    syncFromRich();
    return;
  }

  // 光标在有字的块最前面：在上方插一个空段落，原块（比如标题）保持不变
  const head = document.createRange();
  head.setStart(block, 0);
  head.setEnd(range.startContainer, range.startOffset);
  if (!isBlankBlock(block) && head.toString() === "" && !head.cloneContents().querySelector("img")) {
    const blank = document.createElement("p");
    blank.innerHTML = "<br>";
    applyTagStyle(blank);
    block.before(blank);
    placeCaretStart(block);
    syncFromRich();
    return;
  }

  const tail = document.createRange();
  tail.setStart(range.startContainer, range.startOffset);
  tail.setEnd(block, block.childNodes.length);
  const frag = tail.extractContents();
  // 被拆空的块要留一个 <br>，否则高度塌成 0，光标再也点不进去
  if (isBlankBlock(block)) block.innerHTML = "<br>";

  const tag = /^H[1-6]$/.test(block.tagName) ? "P" : block.tagName;
  const next = document.createElement(tag);
  next.appendChild(frag);
  if (!next.textContent.trim() && !next.querySelector("img")) next.innerHTML = "<br>";
  applyTagStyle(next);
  block.after(next);
  placeCaretStart(next);
  syncFromRich();
}

/** 块首按退格：并到上一块；空块直接删掉 */
export function mergeBackward() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  const block = blockOf(range.startContainer);
  if (!block || block.tagName === "PRE") return false;
  if (block.closest("table")) return false;

  const before = document.createRange();
  before.setStart(block, 0);
  before.setEnd(range.startContainer, range.startOffset);
  // 光标在文字节点开头时 cloneContents 会带出一个空文本节点，不能按 childNodes 判断（否则这里永远不生效，
  // 退格全交给浏览器）；行首之前真有东西的只有字、图片和换行
  if (before.toString().replace(ZWSP_RE, "") !== "" || before.cloneContents().querySelector("img, br")) return false;

  const empty = !block.textContent.trim() && !block.querySelector("img");
  const prev = block.previousElementSibling;
  // P2-2：上一块藏在折叠区里（光标在折叠标题下一节的开头）：先展开，别把字并进看不见的块里
  if (prev && isFoldHidden(prev)) unfoldAt(prev);

  if (block.tagName === "LI") {
    if (!empty) return false;
    const list = block.parentElement;
    const prevLi = block.previousElementSibling;
    const nextLi = block.nextElementSibling;
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    applyTagStyle(p);
    if (prevLi) {
      prevLi.appendChild(p.children[0] ? p.children[0] : document.createElement("br"));
      block.remove();
      placeCaretEnd(prevLi);
    } else if (nextLi) {
      list.before(p);
      block.remove();
      placeCaretStart(p);
    } else {
      list.replaceWith(p);
      placeCaretStart(p);
    }
    return true;
  }

  if (!prev) {
    if (!empty) return false;
    return false;
  }

  const mergeable = ["P", "H1", "H2", "H3", "H4", "H5", "H6"].includes(prev.tagName);
  if (!mergeable) {
    if (!empty) return false;
    block.remove();
    placeCaretEnd(prev);
    return true;
  }

  // 上一块是空段落：直接删掉它，光标留在当前块开头（E12：以前并出一行 <br>，要按两次）
  if (isBlankBlock(prev)) {
    prev.remove();
    placeCaretStart(block);
    return true;
  }
  // 当前块是空的：删掉它，光标回到上一块末尾，别把占位 <br> 带过去
  if (isBlankBlock(block)) {
    block.remove();
    placeCaretEnd(prev);
    return true;
  }
  // 上一块末尾的占位 <br> 先去掉，否则并过来的字会落到下一行
  if (prev.lastChild && prev.lastChild.nodeName === "BR") prev.lastChild.remove();

  const offset = prev.childNodes.length;
  while (block.firstChild) prev.appendChild(block.firstChild);
  block.remove();
  const caret = document.createRange();
  caret.setStart(prev, Math.min(offset, prev.childNodes.length));
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
  return true;
}

/* ---------------- 块内文字位置 ---------------- */

/** 块里第 index 个字落在哪个文本节点上；preferNext 时边界算到下一个节点开头 */
export function textPoint(block, index, preferNext = false) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let rest = Math.max(0, index);
  let last = null;
  let node;
  while ((node = walker.nextNode())) {
    const len = node.nodeValue.length;
    if (rest < len || (rest === len && !preferNext)) return { node, offset: rest };
    rest -= len;
    last = node;
  }
  return last ? { node: last, offset: last.nodeValue.length } : { node: block, offset: 0 };
}

export function textRange(block, start, end) {
  const a = textPoint(block, start, true);
  const b = textPoint(block, end, false);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  return range;
}

/** 光标在块文字里的位置；光标不在这个块里返回 -1 */
export function caretIndexIn(block) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return -1;
  const r = sel.getRangeAt(0);
  if (!block.contains(r.startContainer)) return -1;
  const pre = document.createRange();
  pre.selectNodeContents(block);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}

export function isBlankBlock(el) {
  return !el.textContent.replace(/\u200b/g, "") && !el.querySelector("img, hr, table, pre");
}

/* ---------------- 块类型转换（斜杠菜单、Markdown 快捷写法共用） ---------------- */

/** 把 child 后面的兄弟挪进一个同类的新容器、接在原容器后面，返回原容器 */
function splitContainerAfter(child) {
  const box = child.parentElement;
  const rest = [];
  for (let n = child.nextSibling; n; n = n.nextSibling) rest.push(n);
  // 只剩空白文字（markdown-it 留的换行）时不拆，免得多出一个空列表 / 空引用
  if (rest.some((n) => n.nodeType === Node.ELEMENT_NODE || (n.nodeValue || "").trim())) {
    const tail = box.cloneNode(false);
    // 有序列表断开后，后半截接着原来的序号往下数，别从 1 重来
    if (box.tagName === "OL") {
      let count = 0;
      for (let n = box.firstElementChild; n; n = n.nextElementSibling) {
        if (n.tagName === "LI") count += 1;
        if (n === child) break;
      }
      tail.setAttribute("start", String((parseInt(box.getAttribute("start"), 10) || 1) + count));
    }
    rest.forEach((n) => tail.appendChild(n));
    box.after(tail);
  }
  return box;
}

/** 列表项拆成独立的段落，原列表在它前后断开 */
export function liftListItem(li) {
  const list = li.parentElement;
  splitContainerAfter(li);
  let p = document.createElement("p");
  const nested = [];
  // 松散列表项（li > p、列表里的代码块 / 引用）：块原样搬出来，别把 <p> 套进 <p>
  const blocks = [];
  [...li.childNodes].forEach((n) => {
    const el = n.nodeType === Node.ELEMENT_NODE ? n : null;
    if (el && (el.tagName === "UL" || el.tagName === "OL")) nested.push(n);
    else if (el && LIFT_BLOCK_TAGS.has(el.tagName)) blocks.push(n);
    else if (!blocks.length) p.appendChild(n);
    else if (!(n.nodeType === Node.TEXT_NODE && !n.nodeValue.trim())) {
      const q = document.createElement("p");
      q.appendChild(n);
      blocks.push(q);
    }
  });
  const blankP = (el) => !el.textContent.replace(ZWSP_RE, "").trim() && !el.querySelector("img");
  if (blankP(p) && blocks.length && /^(P|DIV)$/.test(blocks[0].tagName)) p = blocks.shift();
  if (blocks.length ? blankP(p) : isBlankBlock(p)) p.innerHTML = "<br>";
  applyTagStyle(p);
  list.after(p);
  let ref = p;
  [...blocks, ...nested].forEach((n) => {
    if (/^(P|DIV)$/.test(n.tagName)) applyTagStyle(n);
    ref.after(n);
    ref = n;
  });
  li.remove();
  if (!list.children.length) list.remove();
  return p;
}

const LIFT_BLOCK_TAGS = new Set(["P", "DIV", "FIGURE", "PRE", "BLOCKQUOTE", "TABLE", "HR", "H1", "H2", "H3", "H4", "H5", "H6"]);

/** 在当前块下面插一个空段落；列表项、引用里的段落会先把容器断开 */
export function insertEmptyBlockAfter(block) {
  // 松散列表项（li > p）里的段落按列表项处理：新段落起在列表外面，不塞进列表项
  if (/^(P|DIV)$/.test(block.tagName) && block.parentElement && block.parentElement.tagName === "LI") {
    block = block.parentElement;
  }
  const parent = block.parentElement;
  const anchor =
    block.tagName === "LI" || (parent && parent.tagName === "BLOCKQUOTE") ? splitContainerAfter(block) : block;
  const p = document.createElement("p");
  p.innerHTML = "<br>";
  applyTagStyle(p);
  anchor.after(p);
  return p;
}

/** 把一个块变成指定类型（Notion 的 Turn into），返回之后光标该落的元素
 *  opts：start（有序列表起始序号）、checked（待办已勾）、lang（代码语言）、headers（表头） */
export function turnInto(block, key, opts = {}) {
  let el = block;
  if (el.tagName === "LI") el = liftListItem(el);
  const quote = el.parentElement && el.parentElement.tagName === "BLOCKQUOTE" ? el.parentElement : null;
  // 转成提示框时引用留着（makeCallout 把整个引用变成提示框）
  // opts.keepQuote：提示框 / 引用里打 `- ` 变列表时，列表留在框里
  if (quote && key !== "quote" && key !== "callout" && !opts.keepQuote && quote.children.length === 1) quote.replaceWith(el);

  switch (key) {
    case "text":
      if (el.tagName === "P") {
        placeCaretEnd(el);
        return el;
      }
      return replaceBlockTag(el, "P");
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return replaceBlockTag(el, key.toUpperCase());
    case "ul":
      return makeList(el, "UL");
    case "ol": {
      const li = makeList(el, "OL");
      // 新起的有序列表保留起始序号（"3. " 从 3 开始）；并进已有列表就跟着它编号
      if (li && opts.start > 1 && li.parentElement.children.length === 1) li.parentElement.setAttribute("start", String(opts.start));
      return li;
    }
    case "todo": {
      const li = makeTodo(el);
      if (li && opts.checked) li.setAttribute("data-checked", "true");
      return li;
    }
    case "quote":
      if (quote) {
        placeCaretEnd(el);
        return el;
      }
      return toggleQuote(el);
    case "code": {
      const code = makeCodeBlock(el);
      if (code && opts.lang) code.parentElement.setAttribute("data-lang", opts.lang);
      return code;
    }
    case "table":
      return makeTable(el, opts.headers);
    case "hr":
      return insertHr(el);
    case "callout":
      // P1-4：包成提示框（引用里的段落：整个引用变成提示框），默认 TIP
      return makeCallout(el, opts.type || "tip");
    default:
      return el;
  }
}

/* ---------------- ⌘⌥0–9 / 块菜单「转换成」（P0-5，经 block-ops.js 的 runBlockCommand 调用） ---------------- */

/** 块现在的类型（和 turnInto 的 key 同一套）；表格、分隔线、只有图片的段落转不了，返回 null */
export function turnKindOf(block) {
  if (!block || block.closest("table") || block.tagName === "HR") return null;
  if (block.tagName === "PRE") return "code";
  if (block.tagName === "LI") {
    if (block.hasAttribute("data-checked")) return "todo";
    return block.parentElement && block.parentElement.tagName === "OL" ? "ol" : "ul";
  }
  if (/^H[1-6]$/.test(block.tagName)) return block.tagName.toLowerCase();
  if (block.querySelector("img") && !block.textContent.replace(/[\s\u200b]/g, "")) return null;
  if (block.parentElement && block.parentElement.tagName === "BLOCKQUOTE") {
    return block.parentElement.hasAttribute("data-callout") ? "callout" : "quote";
  }
  return "text";
}

/** 代码块变回段落：一行一行用 <br> 接起来，内容不丢 */
function codeToParagraph(pre) {
  const text = (pre.querySelector("code") || pre).textContent.replace(/\n+$/, "");
  const p = document.createElement("p");
  text.split("\n").forEach((line, i) => {
    if (i) p.appendChild(document.createElement("br"));
    if (line) p.appendChild(document.createTextNode(line));
  });
  if (!text) p.innerHTML = "<br>";
  applyTagStyle(p);
  pre.replaceWith(p);
  return p;
}

/**
 * 把光标所在的块（或块菜单传进来的整块）转成 key 类型；已经是这个类型时回到正文（和 toggleHeading 一致）。
 * 返回转换后光标该在的元素；转不了（表格、分隔线、图片段）返回 null。光标位置由 block-ops 放回原来那个字后面。
 */
export function turnBlock(target, key) {
  if (!target || !target.isConnected || !els.wysiwyg.contains(target)) return null;
  let block = target;
  // 整块传进来的引用 / 列表：按第一段 / 第一项处理
  if (block.tagName === "BLOCKQUOTE") block = block.firstElementChild;
  else if (block.tagName === "UL" || block.tagName === "OL") block = block.querySelector("li");
  if (!block) return null;
  if (block.tagName !== "PRE" && block.closest("pre")) block = block.closest("pre");
  block = listItemHostOf(block);
  const kind = turnKindOf(block);
  if (!kind) return null;
  if (key === kind && key !== "text") key = "text";
  // 引用整体算一块：转回正文就把整个引用拆掉
  if (kind === "quote" && (key === "text" || key === "quote")) {
    toggleQuote(block);
    return block.isConnected ? block : null;
  }
  // P1-4 提示框和引用互转只改属性，内容不动；提示框转回正文同样拆掉整块
  if (kind === "callout" && key === "text") {
    toggleQuote(block);
    return block.isConnected ? block : null;
  }
  if (kind === "callout" && key === "quote") {
    clearCallout(block.parentElement);
    return block;
  }
  if (kind === "quote" && key === "callout") {
    setCallout(block.parentElement, "tip");
    return block;
  }
  if (kind === "code") {
    block = codeToParagraph(block);
    if (key === "text") return block;
  }
  return turnInto(block, key) || null;
}
