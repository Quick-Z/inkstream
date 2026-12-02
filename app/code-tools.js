/**
 * 墨川 — 代码块增强（P1-6）
 *
 *   - 悬停代码块：右上角浮出「语言名 ▾」和「复制」两个小按钮（挂在 body 下，不进 contenteditable）；
 *     停留 300ms 出现、离开 200ms 收起，和表格手柄、图片工具条一个节奏（UI-64）
 *   - 键盘（UI-68）：块菜单（Esc 选中代码块后 ⌘/，或点 ⋮⋮）里有「代码」一组：「代码语言…」「复制代码」
 *   - 点语言名：可搜索的语言列表（常用 20 种 + 纯文本 + 直接输入任意值），写进 pre[data-lang]，统一小写、去空格；
 *     搜索框里 ↑↓ 移动、Enter / Tab 确认、Esc 关闭（输入式菜单的约定见 slash.js 顶部），读屏走 aria-activedescendant
 *   - 点复制：code 的原文写进剪贴板（去掉末尾空行，和存下来的 Markdown 一致），按钮变「已复制」1.5 秒
 *   - 回车：新行继承上一行的前导空白；在最后一行的空行上再按回车，删掉这行、跳出代码块新起一段
 *   - Tab / ⇧Tab：没选区时插入 / 删除 2 个空格；选区跨行时每行行首统一加 / 减，选区跟着走
 *   - ⌘A：第一次只选中这段代码，再按一次才全选全文
 *
 * 存储不变：仍是 ```lang 围栏，语言名来自 pre[data-lang]（richtext.js 序列化）。
 *
 * 接入：app.js 在 initEditorEnhancements 里调用 initCodeTools({ root, applyTagStyle, syncFromRich, isRich, toast })；
 * onRichKeydown 里 Tab 分支调 codeTab()、⌘A 调 codeSelectAll()，splitRichBlock 的代码块分支调 codeEnter()。
 * 历史：结构性改动（跳出代码块、多行缩进、改语言）走 block-ops.js 的 withBlockHistory，一次一步撤销；
 * 单纯的换行 / 插空格和打字一样只同步，由定时提交合并进历史。
 */

import { withBlockHistory, placeCaretIn, caretIn, IS_MAC, HOVER_SHOW_MS, HOVER_HIDE_MS } from "./block-ops.js";
import { registerBlockMenuEntry } from "./block-menu.js";

const ZWSP_RE = /\u200b/g;
export const CODE_INDENT = "  ";

/** 常用 20 种（id 就是写进围栏的值）；alias 只用于搜索 */
export const CODE_LANGS = [
  { id: "javascript", label: "JavaScript", alias: ["js", "jsx", "node", "ecmascript"] },
  { id: "typescript", label: "TypeScript", alias: ["ts", "tsx"] },
  { id: "python", label: "Python", alias: ["py", "python3"] },
  { id: "java", label: "Java", alias: [] },
  { id: "go", label: "Go", alias: ["golang"] },
  { id: "rust", label: "Rust", alias: ["rs"] },
  { id: "c", label: "C", alias: ["h"] },
  { id: "cpp", label: "C++", alias: ["c++", "cc", "cxx", "hpp"] },
  { id: "csharp", label: "C#", alias: ["c#", "cs", "dotnet"] },
  { id: "php", label: "PHP", alias: [] },
  { id: "ruby", label: "Ruby", alias: ["rb"] },
  { id: "swift", label: "Swift", alias: [] },
  { id: "kotlin", label: "Kotlin", alias: ["kt"] },
  { id: "sql", label: "SQL", alias: ["mysql", "postgresql", "sqlite"] },
  { id: "bash", label: "Bash", alias: ["sh", "shell", "zsh", "终端", "命令行"] },
  { id: "json", label: "JSON", alias: [] },
  { id: "yaml", label: "YAML", alias: ["yml"] },
  { id: "html", label: "HTML", alias: ["xml", "vue", "svg"] },
  { id: "css", label: "CSS", alias: ["scss", "less", "样式"] },
  { id: "markdown", label: "Markdown", alias: ["md"] }
];
const PLAIN = { id: "", label: "纯文本", alias: ["plain", "text", "txt", "plaintext", "无"] };

/** 围栏里的语言名：小写、去掉空白和反引号，最长 32 个字 */
export function normalizeLang(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[\s`~]+/g, "")
    .slice(0, 32);
}

export function langLabel(id) {
  const v = normalizeLang(id);
  if (!v) return PLAIN.label;
  const hit = CODE_LANGS.find((l) => l.id === v || l.alias.includes(v));
  return hit && hit.id === v ? hit.label : v;
}

/* ------------------------------------------------------------------ */
/* 纯文本层：都只处理字符串和位置，方便单测                              */
/* ------------------------------------------------------------------ */

export function lineStartAt(text, i) {
  return text.lastIndexOf("\n", Math.max(0, i) - 1) + 1;
}

export function lineEndAt(text, i) {
  const n = text.indexOf("\n", i);
  return n < 0 ? text.length : n;
}

/**
 * 代码块里按回车。返回 { text, caret }，或者 { exit: true, text }（最后一行是空行：删掉它，跳出代码块）。
 * 新行的缩进 = 当前行的前导空白（光标在缩进中间时只取光标前那段）。
 */
export function enterInCode(text, start, end = start) {
  const ls = lineStartAt(text, start);
  const le = lineEndAt(text, start);
  const line = text.slice(ls, le);
  const isLast = text.slice(le).replace(/\n/g, "") === "";
  if (start === end && ls > 0 && isLast && !line.trim()) {
    return { exit: true, text: text.slice(0, ls - 1) };
  }
  const lead = (line.match(/^[ \t]*/) || [""])[0];
  const indent = lead.slice(0, Math.max(0, Math.min(lead.length, start - ls)));
  const insert = "\n" + indent;
  return { text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length };
}

/**
 * Tab（dir = 1）/ ⇧Tab（dir = -1）。
 *   - 没选区 + Tab：在光标处插入 2 个空格
 *   - 其余情况：选区覆盖的每一行行首加 / 减 2 个空格（行首不足 2 个空格的按实际数删；行首是 \t 删一个 \t；空行不加）
 *   - 选区终点正好在某行行首时，那一行不算
 * 返回 { text, start, end, changed }。
 */
export function shiftCodeLines(text, start, end, dir, unit = CODE_INDENT) {
  if (dir > 0 && start === end) {
    return { text: text.slice(0, start) + unit + text.slice(end), start: start + unit.length, end: start + unit.length, changed: true };
  }
  const lines = text.split("\n");
  const starts = [];
  let acc = 0;
  lines.forEach((l) => {
    starts.push(acc);
    acc += l.length + 1;
  });
  const lineIndex = (p) => {
    let i = 0;
    while (i + 1 < starts.length && starts[i + 1] <= p) i += 1;
    return i;
  };
  const first = lineIndex(start);
  let last = lineIndex(end);
  if (end > start && last > first && starts[last] === end) last -= 1;

  const deltas = lines.map(() => 0);
  const out = lines.map((line, i) => {
    if (i < first || i > last) return line;
    if (dir > 0) {
      if (!line.length) return line;
      deltas[i] = unit.length;
      return unit + line;
    }
    const n = line.startsWith("\t") ? 1 : Math.min(unit.length, (line.match(/^ */) || [""])[0].length);
    deltas[i] = -n;
    return line.slice(n);
  });
  const map = (p) => {
    const i = lineIndex(p);
    const col = p - starts[i];
    let shift = 0;
    for (let j = 0; j < i; j++) shift += deltas[j];
    let ncol = col;
    if (deltas[i] > 0) ncol = col === 0 ? 0 : col + deltas[i];
    else if (deltas[i] < 0) ncol = Math.max(0, col + deltas[i]);
    return starts[i] + shift + ncol;
  };
  return { text: out.join("\n"), start: map(start), end: map(end), changed: deltas.some(Boolean) };
}

/* ------------------------------------------------------------------ */
/* DOM 层                                                              */
/* ------------------------------------------------------------------ */

const ctx = {
  root: null,
  applyTagStyle: () => {},
  syncFromRich: () => {},
  isRich: () => true,
  toast: () => {}
};

function codeOf(pre) {
  return (pre && pre.querySelector("code")) || pre;
}

function codeText(code) {
  return (code ? code.textContent : "").replace(ZWSP_RE, "");
}

/**
 * 把代码整段写回去，光标 / 选区放到 sel（文字位置）。
 * 光标在最后一行且这行是空的：末尾补一个 \n 垫住，否则空的最后一行显示不出来（序列化时末尾空行会去掉）。
 */
function writeCode(code, text, sel) {
  let t = text;
  if (sel && sel.end >= t.length && (t === "" || t.endsWith("\n"))) t += "\n";
  if (!t) code.innerHTML = "<br>";
  else code.textContent = t;
  if (sel) placeCaretIn(code, sel);
}

function selectionIn(code) {
  const pos = caretIn(code);
  if (!pos) return null;
  const sel = window.getSelection();
  // 选区终点跑出了这段代码：按光标处理，别动代码外面的内容
  if (sel && sel.rangeCount && !code.contains(sel.getRangeAt(0).endContainer)) return { start: pos.start, end: pos.start };
  return pos;
}

/** 代码块里按回车（splitRichBlock 的代码块分支） */
export function codeEnter(pre) {
  const code = codeOf(pre);
  const pos = selectionIn(code);
  if (!pos) {
    document.execCommand("insertText", false, "\n");
    ctx.syncFromRich();
    return;
  }
  const res = enterInCode(codeText(code), pos.start, pos.end);
  if (res.exit) {
    withBlockHistory(() => {
      writeCode(code, res.text, null);
      const p = document.createElement("p");
      p.innerHTML = "<br>";
      ctx.applyTagStyle(p);
      pre.after(p);
      placeCaretIn(p, { start: 0, end: 0 });
      return true;
    });
    return;
  }
  writeCode(code, res.text, { start: res.caret, end: res.caret });
  ctx.syncFromRich();
}

/** 代码块里的 Tab / ⇧Tab（调用方已经 preventDefault） */
export function codeTab(pre, shift) {
  const code = codeOf(pre);
  const pos = selectionIn(code);
  if (!pos) return;
  const text = codeText(code);
  const res = shiftCodeLines(text, pos.start, pos.end, shift ? -1 : 1);
  if (!res.changed) return;
  if (!shift && pos.start === pos.end) {
    // 没选区的 Tab 就是打两个空格，和打字一样合进定时提交的那一步
    writeCode(code, res.text, { start: res.start, end: res.end });
    ctx.syncFromRich();
    return;
  }
  withBlockHistory(() => {
    writeCode(code, res.text, { start: res.start, end: res.end });
    return true;
  });
}

/** ⌘A：光标在代码块里时第一次只选中这段代码；已经全选了这段代码就返回 false，交给浏览器全选全文 */
export function codeSelectAll(e, pre) {
  if (!e || !pre || e.shiftKey || e.altKey || e.isComposing) return false;
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || !(e.code === "KeyA" || String(e.key).toLowerCase() === "a")) return false;
  const code = codeOf(pre);
  const text = codeText(code).replace(/\n+$/, "");
  const sel = window.getSelection();
  if (sel && sel.rangeCount) {
    const r = sel.getRangeAt(0);
    if (code.contains(r.startContainer) && code.contains(r.endContainer)) {
      const pos = caretIn(code);
      if (pos && pos.start === 0 && pos.end >= text.length) return false;
    } else if (!code.contains(r.startContainer)) {
      return false;
    }
  }
  e.preventDefault();
  const range = document.createRange();
  range.selectNodeContents(code);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

/* ------------------------------------------------------------------ */
/* 悬停按钮：语言 ▾ / 复制                                              */
/* ------------------------------------------------------------------ */

const ui = {
  bar: null,
  langBtn: null,
  langText: null,
  copyBtn: null,
  pre: null,
  hideTimer: 0,
  showTimer: 0,
  pendingPre: null,
  copyTimer: 0,
  menu: null,
  menuPre: null,
  menuCaret: null,
  raf: 0,
  lastTarget: null
};

const CARET_SVG =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9.5 6 6 6-6"/></svg>';
const COPY_SVG =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/></svg>';
const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

function buildBar() {
  const bar = document.createElement("div");
  bar.className = "ink-code-bar";
  bar.hidden = true;

  const langBtn = document.createElement("button");
  langBtn.type = "button";
  langBtn.className = "ink-code-btn ink-code-lang";
  langBtn.title = "代码语言";
  const langText = document.createElement("span");
  langText.className = "ink-code-lang-text";
  langBtn.appendChild(langText);
  langBtn.insertAdjacentHTML("beforeend", CARET_SVG);

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "ink-code-btn ink-code-copy";
  copyBtn.title = "复制代码";
  copyBtn.innerHTML = `${COPY_SVG}<span>复制</span>`;

  bar.append(langBtn, copyBtn);
  // 按住按钮不抢编辑区的焦点和选区
  bar.addEventListener("mousedown", (e) => e.preventDefault());
  bar.addEventListener("mouseenter", cancelHide);
  bar.addEventListener("mouseleave", () => scheduleHide());
  langBtn.addEventListener("click", () => {
    if (ui.menu && !ui.menu.hidden && ui.menuPre === ui.pre) closeLangMenu();
    else if (ui.pre) openLangMenu(ui.pre);
  });
  copyBtn.addEventListener("click", () => {
    if (ui.pre) copyCode(ui.pre);
  });
  document.body.appendChild(bar);
  ui.bar = bar;
  ui.langBtn = langBtn;
  ui.langText = langText;
  ui.copyBtn = copyBtn;
}

function cancelHide() {
  clearTimeout(ui.hideTimer);
  ui.hideTimer = 0;
}

function cancelShow() {
  clearTimeout(ui.showTimer);
  ui.showTimer = 0;
  ui.pendingPre = null;
}

function scheduleHide(delay = HOVER_HIDE_MS) {
  if (ui.menu && !ui.menu.hidden) return;
  if (ui.hideTimer) return;
  ui.hideTimer = setTimeout(() => {
    ui.hideTimer = 0;
    hideBar();
  }, delay);
}

function hideBar() {
  cancelHide();
  cancelShow();
  if (ui.bar) ui.bar.hidden = true;
  ui.pre = null;
}

/** 切到源码模式等场合：语言菜单和悬停按钮一起收起 */
export function hideCodeTools() {
  closeLangMenu(false);
  hideBar();
}

function setLangText(pre) {
  if (!ui.langText) return;
  ui.langText.textContent = langLabel(pre.getAttribute("data-lang") || "");
}

function resetCopy() {
  clearTimeout(ui.copyTimer);
  if (ui.copyBtn) {
    ui.copyBtn.classList.remove("is-done");
    const label = ui.copyBtn.querySelector("span");
    if (label) label.textContent = "复制";
  }
}

function showBar(pre) {
  if (!ui.bar) buildBar();
  cancelHide();
  if (ui.pre !== pre) {
    resetCopy();
    if (ui.menu && !ui.menu.hidden) closeLangMenu();
  }
  ui.pre = pre;
  setLangText(pre);
  ui.bar.hidden = false;
  positionBar();
}

function positionBar() {
  const pre = ui.pre;
  if (!ui.bar || ui.bar.hidden || !pre) return;
  if (!pre.isConnected || !ctx.isRich()) {
    hideBar();
    return;
  }
  const r = pre.getBoundingClientRect();
  const box = ctx.root.getBoundingClientRect();
  // 代码块顶上滚出了编辑区：按钮贴着编辑区顶边；整块都看不见了就收起
  if (r.bottom < box.top + 24 || r.top > box.bottom - 12) {
    hideBar();
    return;
  }
  const top = Math.max(r.top, box.top) + 6;
  ui.bar.style.top = `${Math.round(top)}px`;
  ui.bar.style.left = `${Math.round(Math.min(r.right, box.right) - 6)}px`;
}

function onPointerMove(e) {
  ui.lastTarget = e.target;
  if (ui.raf) return;
  ui.raf = requestAnimationFrame(() => {
    ui.raf = 0;
    const t = ui.lastTarget;
    if (!t || !t.nodeType) return;
    const el = t.nodeType === Node.ELEMENT_NODE ? t : t.parentElement;
    if (!el) return;
    if ((ui.bar && ui.bar.contains(el)) || (ui.menu && ui.menu.contains(el))) {
      cancelHide();
      return;
    }
    const pre = ctx.isRich() && ctx.root && ctx.root.contains(el) ? el.closest("pre") : null;
    if (pre && ctx.root.contains(pre)) {
      // 已经出来了（同一块或换到另一块）：立刻跟过去；还没出来：停留 300ms 再出（UI-64），划过代码块不闪
      if (ui.pre && ui.bar && !ui.bar.hidden) {
        showBar(pre);
        return;
      }
      cancelHide();
      ui.pendingPre = pre;
      if (!ui.showTimer) {
        ui.showTimer = setTimeout(() => {
          const target = ui.pendingPre;
          ui.showTimer = 0;
          ui.pendingPre = null;
          if (target && target.isConnected && ctx.isRich()) showBar(target);
        }, HOVER_SHOW_MS);
      }
    } else {
      cancelShow();
      if (ui.pre) scheduleHide();
    }
  });
}

/* ---------------- 复制 ---------------- */

async function writeClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) {
    /* 落到下面的老办法 */
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
  document.body.appendChild(ta);
  const sel = window.getSelection();
  const saved = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (e) {
    ok = false;
  }
  ta.remove();
  if (saved && sel) {
    sel.removeAllRanges();
    sel.addRange(saved);
  }
  return ok;
}

async function copyCode(pre) {
  const text = codeText(codeOf(pre)).replace(/\n+$/, "");
  const ok = await writeClipboard(text);
  if (!ok) {
    ctx.toast("复制失败，请手动选中代码复制");
    return false;
  }
  if (!ui.copyBtn || ui.pre !== pre) return true;
  const label = ui.copyBtn.querySelector("span");
  if (label) label.textContent = "已复制";
  ui.copyBtn.classList.add("is-done");
  clearTimeout(ui.copyTimer);
  ui.copyTimer = setTimeout(resetCopy, 1500);
  return true;
}

/* ---------------- 语言菜单 ---------------- */

function matchLangs(query) {
  const q = normalizeLang(query);
  const all = [PLAIN, ...CODE_LANGS];
  if (!q) return all;
  const score = (l) => {
    const names = [l.id, l.label.toLowerCase(), ...l.alias];
    if (names.some((n) => n === q)) return 0;
    if (names.some((n) => n.startsWith(q))) return 1;
    if (names.some((n) => n.includes(q))) return 2;
    return -1;
  };
  return all
    .map((l, i) => ({ l, s: score(l), i }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.l);
}

function buildMenu() {
  const menu = document.createElement("div");
  menu.className = "ink-code-menu";
  menu.hidden = true;
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", "代码语言");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "ink-code-search";
  input.placeholder = "搜索或输入语言";
  input.spellcheck = false;
  input.setAttribute("autocomplete", "off");
  // UI-39：输入式菜单，焦点留在搜索框；高亮行经 aria-activedescendant 报给读屏
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-label", "搜索或输入语言");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", "ink-code-list");
  const list = document.createElement("div");
  list.className = "ink-code-list";
  list.id = "ink-code-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "代码语言");
  menu.append(input, list);
  // 点列表项不让输入框失焦
  list.addEventListener("mousedown", (e) => e.preventDefault());
  input.addEventListener("input", () => renderMenu(input.value));
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    const items = [...list.querySelectorAll(".ink-code-item")];
    const cur = items.findIndex((it) => it.classList.contains("active"));
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      const next = (cur + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      setActiveItem(items[next]);
      items[next].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
      // Tab 和 Enter 一样是确认（UI-39，和斜杠菜单、块菜单一致）
      e.preventDefault();
      const it = items[cur >= 0 ? cur : 0];
      if (it) chooseLang(it.dataset.lang);
    } else if (e.key === "Tab") {
      e.preventDefault();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeLangMenu(true);
    }
  });
  document.body.appendChild(menu);
  ui.menu = menu;
}

/** 高亮一项（键盘 / 悬停共用），同步 aria-selected 和搜索框的 aria-activedescendant */
function setActiveItem(it) {
  if (!ui.menu) return;
  const input = ui.menu.querySelector(".ink-code-search");
  ui.menu.querySelectorAll(".ink-code-item").forEach((x) => {
    const on = x === it;
    x.classList.toggle("active", on);
    x.setAttribute("aria-selected", on ? "true" : "false");
  });
  if (input) {
    if (it) input.setAttribute("aria-activedescendant", it.id);
    else input.removeAttribute("aria-activedescendant");
  }
}

function renderMenu(query) {
  const list = ui.menu.querySelector(".ink-code-list");
  const current = normalizeLang(ui.menuPre ? ui.menuPre.getAttribute("data-lang") : "");
  const q = normalizeLang(query);
  const hits = matchLangs(query);
  list.innerHTML = "";
  const add = (lang, label, hint) => {
    const it = document.createElement("button");
    it.type = "button";
    it.className = "ink-code-item";
    it.setAttribute("role", "option");
    it.id = `ink-code-opt-${list.children.length}`;
    // 焦点一直在搜索框里：列表项不进 Tab 顺序
    it.tabIndex = -1;
    it.dataset.lang = lang;
    const name = document.createElement("span");
    name.className = "ink-code-item-name";
    name.textContent = label;
    it.appendChild(name);
    if (hint) {
      const h = document.createElement("span");
      h.className = "ink-code-item-hint";
      h.textContent = hint;
      it.appendChild(h);
    }
    if (lang === current) {
      it.classList.add("is-current");
      it.insertAdjacentHTML("beforeend", CHECK_SVG);
    }
    it.addEventListener("click", () => chooseLang(lang));
    it.addEventListener("mousemove", () => {
      if (!it.classList.contains("active")) setActiveItem(it);
    });
    list.appendChild(it);
    return it;
  };
  hits.forEach((l) => add(l.id, l.label, l.id && l.id !== l.label.toLowerCase() ? l.id : ""));
  // 直接输入任意值：列表里没有一模一样的 id 时给一项「使用 xxx」
  if (q && !hits.some((l) => l.id === q || l.label.toLowerCase() === q)) add(q, `使用「${q}」`, "自定义");
  setActiveItem(list.querySelector(".ink-code-item"));
}

function openLangMenu(pre) {
  if (!ui.menu) buildMenu();
  ui.menuPre = pre;
  // 关菜单时光标回到原处（原来不在这段代码里就放到代码末尾）
  ui.menuCaret = caretIn(codeOf(pre));
  cancelHide();
  const input = ui.menu.querySelector(".ink-code-search");
  input.value = "";
  renderMenu("");
  ui.menu.hidden = false;
  positionMenu();
  ui.langBtn.classList.add("is-open");
  input.focus({ preventScroll: true });
  const cur = ui.menu.querySelector(".ink-code-item.is-current");
  if (cur) cur.scrollIntoView({ block: "nearest" });
}

function positionMenu() {
  if (!ui.menu || ui.menu.hidden || !ui.langBtn) return;
  const b = ui.langBtn.getBoundingClientRect();
  const w = ui.menu.offsetWidth || 240;
  const h = ui.menu.offsetHeight || 320;
  let left = Math.min(b.right - w, window.innerWidth - w - 8);
  left = Math.max(8, left);
  let top = b.bottom + 6;
  if (top + h > window.innerHeight - 8 && b.top - h - 6 > 8) top = b.top - h - 6;
  ui.menu.style.left = `${Math.round(left)}px`;
  ui.menu.style.top = `${Math.round(top)}px`;
}

function closeLangMenu(refocus = false) {
  if (!ui.menu || ui.menu.hidden) return;
  ui.menu.hidden = true;
  if (ui.langBtn) ui.langBtn.classList.remove("is-open");
  const pre = ui.menuPre;
  ui.menuPre = null;
  const caret = ui.menuCaret;
  ui.menuCaret = null;
  if (refocus && pre && pre.isConnected) {
    const code = codeOf(pre);
    const end = codeText(code).replace(/\n+$/, "").length;
    ctx.root.focus({ preventScroll: true });
    placeCaretIn(code, caret || { start: end, end });
  }
}

/** 把代码块的语言改成 value（空 = 纯文本），一步撤销 */
export function setCodeLang(pre, value) {
  if (!pre || !pre.isConnected) return false;
  const lang = normalizeLang(value);
  const code = codeOf(pre);
  if ((pre.getAttribute("data-lang") || "") === lang) return false;
  const res = withBlockHistory(() => {
    if (lang) pre.setAttribute("data-lang", lang);
    else pre.removeAttribute("data-lang");
    // markdown-it 给 code 的 language-xxx 已经过时了：语言以 pre[data-lang] 为准
    if (code !== pre) {
      [...code.classList].filter((c) => c.startsWith("language-")).forEach((c) => code.classList.remove(c));
      if (!code.classList.length) code.removeAttribute("class");
    }
    return true;
  });
  return res !== false;
}

function chooseLang(lang) {
  const pre = ui.menuPre;
  closeLangMenu(true);
  if (!pre) return;
  setCodeLang(pre, lang);
  if (ui.pre === pre) setLangText(pre);
}

/** 从块菜单（键盘）打开：先把右上角按钮放出来，语言列表贴着它弹出，焦点进搜索框 */
function openLangFor(pre) {
  if (!pre || !pre.isConnected || !ctx.isRich()) return;
  cancelShow();
  showBar(pre);
  if (!ui.bar || ui.bar.hidden) return;
  openLangMenu(pre);
}

/* 块菜单「代码」组的图标：20 网格、线宽 1.25，和块菜单其余图标一套 */
const svg20 = (body) =>
  `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const MENU_ICON_LANG = svg20('<path d="M7 6.2 3.2 10 7 13.8"/><path d="M13 6.2 16.8 10 13 13.8"/>');
const MENU_ICON_COPY = svg20(
  '<rect x="6.75" y="6.75" width="9.5" height="9.5" rx="1.6"/><path d="M13.25 6.75V5.4a1.6 1.6 0 0 0-1.6-1.65H5.4a1.6 1.6 0 0 0-1.65 1.6v6.25a1.6 1.6 0 0 0 1.6 1.65h1.4"/>'
);

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

let inited = false;

export function initCodeTools(hooks = {}) {
  Object.keys(hooks).forEach((k) => {
    if (hooks[k] !== undefined) ctx[k] = hooks[k];
  });
  if (inited || !ctx.root) return;
  inited = true;

  document.addEventListener("mousemove", onPointerMove, { passive: true });
  // UI-68：键盘入口。块菜单里给单个代码块加一组「代码」：改语言、复制
  registerBlockMenuEntry((units) => {
    const pre = units && units.length === 1 ? units[0] : null;
    if (!pre || pre.tagName !== "PRE" || !ctx.isRich()) return null;
    return [
      {
        group: "code",
        id: "code-lang",
        label: "代码语言…",
        icon: MENU_ICON_LANG,
        hint: langLabel(pre.getAttribute("data-lang") || ""),
        title: "换这段代码的语言（影响高亮和推送时的标注）",
        aliases: ["language", "lang", "yuyan", "daimayuyan", "语言", "高亮", "代码语言"],
        run: (list) => openLangFor(list[0])
      },
      {
        group: "code",
        id: "code-copy",
        label: "复制代码",
        icon: MENU_ICON_COPY,
        title: "把这段代码的原文写进剪贴板",
        aliases: ["copy code", "copy", "fuzhi", "fuzhidaima", "复制"],
        run: (list) => {
          copyCode(list[0]).then((ok) => {
            if (ok) ctx.toast("已复制代码");
          });
        }
      }
    ];
  });
  ctx.root.addEventListener("scroll", () => {
    positionBar();
    if (ui.menu && !ui.menu.hidden) closeLangMenu();
  }, { passive: true });
  window.addEventListener("resize", () => {
    positionBar();
    closeLangMenu();
  });
  // 打字可能让代码块变高 / 挪位置，按钮跟着走
  ctx.root.addEventListener("input", () => {
    if (ui.pre) requestAnimationFrame(positionBar);
  });
  document.addEventListener(
    "mousedown",
    (e) => {
      const t = e.target;
      if (ui.menu && !ui.menu.hidden && !ui.menu.contains(t) && !(ui.bar && ui.bar.contains(t))) closeLangMenu();
      if (ui.pre && !(ui.bar && ui.bar.contains(t)) && !ui.pre.contains(t) && !(ui.menu && ui.menu.contains(t))) hideBar();
    },
    true
  );
}
