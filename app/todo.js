/**
 * 墨川 — 待办（P1-8）
 *
 *   initTodoToggle(hooks)          编辑区里点勾选框（li[data-checked] 左侧 22px、第一行）切换勾选，光标不动
 *   sourceListContinuation(line)   源码模式回车续行：待办续出「- [ ] 」、空项结束列表、`1)` 编号和引用 `>` 也续行（E22）
 *
 * 勾选框本身是 CSS 伪元素（app.css 的 li[data-checked]::after），不在 contenteditable 的文字里；
 * Markdown 是 GFM 任务列表 `- [ ]` / `- [x]`，解析在 shared/md-syntax.js（token 层识别，E20）。
 * 推送时 pipeline 把它写成真实字符 ☐ / ☑。
 */

const HIT_WIDTH = 22;

const ctx = {
  root: null,
  commitHistory: () => {},
  syncFromRich: () => {},
  applyTagStyle: () => {}
};

/** 鼠标是不是落在这个待办的勾选框上：左侧 22px 以内、第一行的高度以内 */
function checkboxHit(e) {
  const t = e.target;
  const li = t && t.closest ? t.closest("li[data-checked]") : null;
  if (!li || !ctx.root || !ctx.root.contains(li)) return null;
  const r = li.getBoundingClientRect();
  const x = e.clientX - r.left;
  if (x < 0 || x > HIT_WIDTH) return null;
  const cs = getComputedStyle(li);
  const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 15) * 1.8;
  if (e.clientY - r.top > lh + 4) return null;
  return li;
}

export function toggleTodo(li) {
  if (!li || !li.hasAttribute("data-checked")) return false;
  ctx.commitHistory();
  const done = li.getAttribute("data-checked") === "true";
  li.setAttribute("data-checked", done ? "false" : "true");
  ctx.applyTagStyle(li);
  ctx.syncFromRich();
  ctx.commitHistory();
  return true;
}

/**
 * hooks：{ root, commitHistory, syncFromRich, applyTagStyle }
 * mousedown 走捕获阶段并拦下默认行为：光标留在原处，块手柄 / 块选择也不会把这一下当成别的操作。
 */
export function initTodoToggle(hooks = {}) {
  Object.keys(hooks).forEach((k) => {
    if (hooks[k] !== undefined) ctx[k] = hooks[k];
  });
  const root = ctx.root;
  if (!root || root.__inkTodo) return;
  root.__inkTodo = true;
  root.addEventListener(
    "mousedown",
    (e) => {
      if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const li = checkboxHit(e);
      if (!li) return;
      e.preventDefault();
      e.stopPropagation();
      toggleTodo(li);
    },
    true
  );
  // 悬停在勾选框上时给手形光标（伪元素拿不到事件，只能按位置判断）
  root.addEventListener(
    "mousemove",
    (e) => {
      const hit = !!checkboxHit(e);
      if (hit !== root.classList.contains("is-todo-hover")) root.classList.toggle("is-todo-hover", hit);
    },
    { passive: true }
  );
  root.addEventListener("mouseleave", () => root.classList.remove("is-todo-hover"));
}

/* ------------------------------------------------------------------ */
/* 源码模式：回车续行                                                   */
/* ------------------------------------------------------------------ */

/**
 * line：光标所在行从行首到光标的文字。
 * 返回：
 *   { insert: "\n- [ ] " }   在光标处插入（续一项）
 *   { replace: "> " }        把行首到光标这段换掉（空项 / 空引用行：结束列表或跳出引用）
 *   null                     不处理，交给默认回车
 */
export function sourceListContinuation(line) {
  const text = String(line || "");
  const quote = /^(?:[ \t]*>[ \t]?)*/.exec(text)[0];
  const rest = text.slice(quote.length);
  // 列表标记后面必须有空白（只打了一个「-」或「1.」还不算列表项）
  const m = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(?:\[([ xX])\](?:[ \t]+|$))?(.*)$/.exec(rest);
  if (m) {
    const [, indent, marker, task, body] = m;
    if (!body.trim()) {
      // 空的一项：结束列表（引用里的列表只退出列表，引用前缀留着）
      return { replace: quote ? quote.replace(/[ \t]*$/, " ") : "" };
    }
    const num = /^(\d+)([.)])$/.exec(marker);
    const next = num ? `${Number(num[1]) + 1}${num[2]}` : marker;
    return { insert: `\n${quote}${indent}${next} ${task != null ? "[ ] " : ""}` };
  }
  if (quote) {
    if (!rest.trim()) return { replace: "" };
    return { insert: `\n${quote.replace(/[ \t]*$/, " ")}` };
  }
  return null;
}
