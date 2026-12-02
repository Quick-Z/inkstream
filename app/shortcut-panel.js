/**
 * 墨川 — 快捷键面板（P1-15）
 *
 * 三个入口打开同一个面板：编辑区右下角的「?」、斜杠菜单里的「快捷键」、⌘⌥/（Windows：Ctrl+Alt+/）。
 * 数据和设置页「编辑器语法」共用：settings-syntax.js 导出的 KEYS / INLINES / KEY_GROUPS，新增快捷键只在那里登记。
 * 按平台自动显示 ⌘ 或 Ctrl（keys.js 的 platformKey，键名统一写 Esc / Enter，UI-52）。Esc 关闭，焦点回到编辑区原来的位置。
 * 面板挂在 body 下（.card 有 backdrop-filter）。
 *
 * UI-20：外壳就是标准弹窗骨架 .modal-mask > .modal.size-l > .modal-head（19px 宋体标题 + 右上角 16px SVG ×），
 * 遮罩、圆角、深色都跟 app.css / dark.css 的 .modal 走；这里只保留自己的两列内容和底部说明（shortcut-panel.css）。
 * 遮罩同时挂 [hidden] 和 .hidden：按 .modal-mask:not(.hidden) 判断「有没有弹窗」的地方不会把关着的面板算进去。
 */

import { KEYS, INLINES, KEY_GROUPS } from "./settings-syntax.js";
import { platformKey, isMac as IS_MAC } from "./keys.js";
import { CLOSE_ICON_SVG, bindBackdropClose } from "./push-dialog.js";
import { openAppPage } from "./nav.js";

// app.js 从这里 import platformKey，保留这个出口
export { platformKey };

let mask = null;
let lastFocus = null;
let fab = null;

function setMaskShown(shown) {
  mask.hidden = !shown;
  mask.classList.toggle("hidden", !shown);
}

function tokenEl(tok) {
  if (tok.type === "plus") {
    const s = document.createElement("span");
    s.className = "syntax-plus";
    s.textContent = "+";
    return s;
  }
  const tag = tok.type === "kbd" ? "kbd" : tok.type === "code" ? "code" : "span";
  const el = document.createElement(tag);
  el.className = `syntax-${tok.type}`;
  el.textContent = tok.type === "kbd" ? platformKey(tok.text) : tok.text;
  return el;
}

function keysEl(tokens) {
  const box = document.createElement("span");
  box.className = "ink-keys-keys";
  (tokens || []).forEach((tok) => box.appendChild(tokenEl(tok)));
  return box;
}

/** 说明里的 `代码` 渲染成小代码块 */
function richText(className, text) {
  const node = document.createElement("span");
  node.className = className;
  String(text || "")
    .split(/(`[^`]+`)/)
    .forEach((part) => {
      if (/^`[^`]+`$/.test(part)) {
        const c = document.createElement("code");
        c.className = "syntax-code";
        c.textContent = part.slice(1, -1);
        node.appendChild(c);
      } else if (part) node.appendChild(document.createTextNode(part));
    });
  return node;
}

function groupEl(label) {
  const sec = document.createElement("section");
  sec.className = "ink-keys-group";
  const h = document.createElement("h3");
  h.textContent = label;
  sec.appendChild(h);
  return sec;
}

function build() {
  mask = document.createElement("div");
  mask.className = "modal-mask ink-keys-mask";
  setMaskShown(false);

  const panel = document.createElement("div");
  panel.className = "modal size-l ink-keys-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-labelledby", "ink-keys-title");
  panel.tabIndex = -1;

  const head = document.createElement("div");
  head.className = "modal-head ink-keys-head";
  const headText = document.createElement("div");
  const title = document.createElement("h2");
  title.id = "ink-keys-title";
  title.textContent = "快捷键";
  const sub = document.createElement("p");
  sub.className = "ink-keys-sub";
  sub.textContent = IS_MAC ? "按 Mac 键位显示" : "按 Windows / Linux 键位显示";
  headText.append(title, sub);
  // UI-8 / UI-17：关闭键和其它弹窗一样，16px SVG ×（.modal-head > .icon-btn 负责 34px 热区和位置）
  const close = document.createElement("button");
  close.type = "button";
  close.className = "icon-btn modal-close ink-keys-close";
  close.setAttribute("aria-label", "关闭");
  close.title = "关闭（Esc）";
  close.innerHTML = CLOSE_ICON_SVG;
  close.addEventListener("click", closeShortcutPanel);
  head.append(headText, close);

  const body = document.createElement("div");
  body.className = "ink-keys-body";

  const known = new Set(KEY_GROUPS.map((g) => g.id));
  KEY_GROUPS.forEach((g) => {
    const rows = KEYS.filter((k) => (known.has(k.group) ? k.group : "other") === g.id);
    if (!rows.length) return;
    const sec = groupEl(g.label);
    rows.forEach((item) => {
      const row = document.createElement("div");
      row.className = "ink-keys-row";
      row.appendChild(keysEl(!IS_MAC && item.win ? item.win : item.keys));
      const text = document.createElement("span");
      text.className = "ink-keys-text";
      text.appendChild(richText("ink-keys-what", item.what));
      if (item.when) {
        const when = document.createElement("span");
        when.className = "ink-keys-when";
        when.textContent = item.when;
        text.appendChild(when);
      }
      row.appendChild(text);
      sec.appendChild(row);
    });
    body.appendChild(sec);
  });

  // 行内写法：打出收尾符号的那一下生效
  if (INLINES && INLINES.length) {
    const sec = groupEl("行内写法");
    INLINES.forEach((item) => {
      const row = document.createElement("div");
      row.className = "ink-keys-row";
      row.appendChild(keysEl(item.keys));
      const text = document.createElement("span");
      text.className = "ink-keys-text";
      text.appendChild(richText("ink-keys-what", item.name));
      row.appendChild(text);
      sec.appendChild(row);
    });
    body.appendChild(sec);
  }

  const foot = document.createElement("div");
  foot.className = "ink-keys-foot";
  foot.appendChild(
    document.createTextNode(`${platformKey("⌘/")} 平时是切换「编辑 / 源码」，在块选中态下是打开块菜单。行首写法、斜杠菜单的完整说明在 `)
  );
  const link = document.createElement("a");
  link.href = "settings.html#syntax";
  link.target = "_blank";
  link.textContent = "设置 → 编辑器语法";
  // UI-26：设置页已经开着就切过去，没有才新开（新开的能拿到 opener，设置页显示「返回上一页」）；
  // 以前 rel=noreferrer 每次都新开一个、还拿不到来源页。⌘ / 中键点击照浏览器默认新开
  link.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    closeShortcutPanel();
    openAppPage("settings.html", { hash: "syntax" }).catch(() => {
      window.open(link.href, "_blank");
    });
  });
  foot.appendChild(link);
  foot.appendChild(document.createTextNode("。"));

  panel.append(head, body, foot);
  mask.appendChild(panel);
  document.body.appendChild(mask);

  // 按下和松开都落在遮罩上才关：在面板里拖选文字拖到外面松手不会误关（UI-17，和其它弹窗同一个判定）
  bindBackdropClose(mask, closeShortcutPanel);
  // 捕获阶段：面板开着时 Esc 只关面板，不落到编辑区（块选择、专注模式）
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !isShortcutPanelOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      closeShortcutPanel();
    },
    true
  );
}

function rememberFocus() {
  const active = document.activeElement;
  lastFocus = null;
  if (!active || active === document.body) return;
  const sel = window.getSelection();
  if (active.isContentEditable && sel && sel.rangeCount) {
    lastFocus = { el: active, range: sel.getRangeAt(0).cloneRange() };
  } else if (active.tagName === "TEXTAREA" || active.tagName === "INPUT") {
    lastFocus = { el: active, start: active.selectionStart, end: active.selectionEnd };
  } else {
    lastFocus = { el: active };
  }
}

function restoreFocus() {
  const f = lastFocus;
  lastFocus = null;
  if (!f || !f.el || !f.el.isConnected) return;
  f.el.focus({ preventScroll: true });
  if (f.range && f.el.contains(f.range.startContainer)) {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(f.range);
  } else if (f.start != null && typeof f.el.setSelectionRange === "function") {
    try {
      f.el.setSelectionRange(f.start, f.end);
    } catch (_) {
      /* type=button 之类不支持选区 */
    }
  }
}

export function isShortcutPanelOpen() {
  return !!mask && !mask.hidden;
}

export function openShortcutPanel() {
  if (!mask) build();
  if (!mask.hidden) return;
  rememberFocus();
  setMaskShown(true);
  mask.querySelector(".ink-keys-panel").focus({ preventScroll: true });
}

export function closeShortcutPanel() {
  if (!mask || mask.hidden) return;
  setMaskShown(false);
  restoreFocus();
}

export function toggleShortcutPanel() {
  if (isShortcutPanelOpen()) closeShortcutPanel();
  else openShortcutPanel();
}

/**
 * 编辑区右下角的「?」按钮
 * @param {{card: HTMLElement}} options
 */
export function initShortcutPanel(options = {}) {
  if (fab || !options.card) return;
  fab = document.createElement("button");
  fab.type = "button";
  fab.className = "ink-keys-fab";
  fab.textContent = "?";
  fab.title = `快捷键（${platformKey("⌘⌥/")}）`;
  fab.setAttribute("aria-label", "快捷键");
  // 不抢编辑区焦点，关面板时才能回到原来的光标
  fab.addEventListener("mousedown", (e) => e.preventDefault());
  fab.addEventListener("click", toggleShortcutPanel);
  options.card.appendChild(fab);
}
