/**
 * 墨川 — 长文的本地版本历史（P1-14）：什么时候记、「历史版本」弹窗
 *
 * 存储和容量在 versions-store.js（article-versions:<id>，每篇 50 份、合计约 20MB、加星不淘汰）。
 * 什么时候记一份（和最新一份完全相同就不记）：
 *   · 打开一篇、第一次改动后保存时，先把「打开时的样子」记一份 —— 误删一节之后总能回到这次编辑之前；
 *   · 有改动时每 10 分钟记一次（跟着 app.js 的 doSave 走：versionsAfterSave）；
 *   · 切换文稿、关闭页面之前，这次打开后改过才记（versionsBeforeLeave / pagehide）；
 *   · 大改动之前：find.js 的「全部替换」会发 document 事件 inkstream:before-big-change（detail.reason），
 *     其他模块（粘贴、块操作）以后发同一个事件即可；另外按 inkstream:doc-changed 前后两次的差别兜底：
 *     一次多出 2000 字以上（大段粘贴）、一次少了 5 块以上（批量删除），记改动前的那一份；
 *   · 从历史恢复之前。
 * 入口：文稿列表每行的「历史版本」按钮（app.js 侧栏），以及点击顶栏的保存状态（#save-state）。
 * 弹窗：左列时间列表（可命名、加星），右侧只读预览（和编辑区同一套渲染，由 app.js 传 renderPreview），
 *   底部「存一个版本」「复制全文」「恢复此版本」（恢复前先给当前稿记一份，恢复后 ⌘Z 也能撤回）。
 */

import { trapTab, CLOSE_ICON_SVG, bindBackdropClose } from "./push-dialog.js";
import { ensureDeleteCss } from "./delete-undo.js";
import { markdownWords } from "./word-stats.js";
import { formatWhen, untitledLabel } from "../shared/text.js";
import { platformKey } from "./keys.js";
import {
  readVersions,
  addVersion,
  patchVersion,
  REASON_LABEL,
  VERSIONS_PER_DOC
} from "./versions-store.js";

export { readVersions, addVersion };

/** 有改动时多久记一次 */
export const VERSION_INTERVAL_MS = 10 * 60 * 1000;
const BIG_PASTE_CHARS = 2000;
const BIG_DELETE_BLOCKS = 5;

/** 列表行里「历史版本」按钮的图标：24 网格、stroke 1.6，和 TRASH_ICON 同一套 */
export const HISTORY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 12a7.4 7.4 0 1 0 2.2-5.25"/><path d="M4.4 4.6v3.6H8"/><path d="M12 8.2V12l2.7 1.7"/></svg>`;

/**
 * app.js 传进来的回调
 * @type {{
 *   getDoc: () => { id: string|null, title: string, markdown: string },
 *   applyVersion: (v: { title: string, markdown: string }) => void,
 *   renderPreview: (markdown: string) => { html: string, style?: string },
 *   toast: (text: string) => void
 * } | null}
 */
let ctx = null;

/** 每篇在这次打开期间的状态：打开时的样子、有没有改过、上次记版本的时间 */
const sessions = new Map();

function canon(s) {
  return String(s || "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function differs(a, b) {
  if (!a || !b) return true;
  return String(a.title || "").trim() !== String(b.title || "").trim() || canon(a.markdown) !== canon(b.markdown);
}

function hasText(doc) {
  return !!(doc && (String(doc.markdown || "").trim() || String(doc.title || "").trim()));
}

function charsOf(markdown) {
  try {
    return markdownWords(markdown);
  } catch (e) {
    return String(markdown || "").replace(/\s+/g, "").length;
  }
}

function sessionFor(id, doc) {
  let s = sessions.get(id);
  if (!s) {
    s = {
      baseline: { title: (doc && doc.title) || "", markdown: (doc && doc.markdown) || "" },
      openedAt: Date.now(),
      baselineDone: false,
      edited: false,
      latestAt: 0,
      loaded: false,
      chain: Promise.resolve()
    };
    sessions.set(id, s);
  }
  return s;
}

/** 同一篇的记录动作排队执行，免得两次保存同时读到「还没有版本」 */
function queue(id, doc, task) {
  const s = sessionFor(id, doc);
  s.chain = s.chain.then(() => task(s)).catch(() => {});
  return s.chain;
}

async function ensureLoaded(id, s) {
  if (s.loaded) return;
  const list = await readVersions(id);
  s.latestAt = list.length ? list[0].at : 0;
  s.loaded = true;
}

async function record(id, doc, reason, s) {
  if (!hasText(doc)) return null;
  const added = await addVersion(id, {
    title: doc.title || "",
    markdown: doc.markdown || "",
    chars: charsOf(doc.markdown),
    reason
  }).catch(() => null);
  if (added && s) s.latestAt = added.at;
  return added;
}

/* ------------------------------------------------------------------ */
/* app.js 的钩子                                                       */
/* ------------------------------------------------------------------ */

/** openArticle 读完稿子后调用：记下「打开时的样子」 */
export function versionsOnOpen(id, doc) {
  if (!id) return;
  sessions.delete(id);
  sessionFor(id, doc);
  lastSeen = { id, markdown: (doc && doc.markdown) || "", title: (doc && doc.title) || "" };
}

/** doSave 写完之后调用（不用 await） */
export function versionsAfterSave(id, doc) {
  if (!id || !doc) return Promise.resolve();
  return queue(id, doc, async (s) => {
    if (differs(doc, s.baseline)) s.edited = true;
    if (!s.edited) return;
    await ensureLoaded(id, s);
    if (!s.baselineDone) {
      s.baselineDone = true;
      if (hasText(s.baseline)) await record(id, s.baseline, "open", s);
    }
    const from = Math.max(s.latestAt || 0, s.openedAt);
    if (Date.now() - from >= VERSION_INTERVAL_MS) await record(id, doc, "auto", s);
  });
}

/** 切换文稿 / 关闭页面之前调用：这次打开后改过才记 */
export function versionsBeforeLeave(id, doc, reason = "switch") {
  if (!id || !doc) return Promise.resolve();
  const s = sessions.get(id);
  if (!s) return Promise.resolve();
  if (!s.edited && !differs(doc, s.baseline)) return Promise.resolve();
  return queue(id, doc, async (sess) => {
    sess.edited = true;
    if (!sess.baselineDone) {
      sess.baselineDone = true;
      if (hasText(sess.baseline)) await record(id, sess.baseline, "open", sess);
    }
    await record(id, doc, reason, sess);
  });
}

/** 立刻给当前稿记一份（大改动前、手动） */
export function snapshotNow(reason = "manual") {
  if (!ctx) return Promise.resolve(null);
  const doc = ctx.getDoc();
  if (!doc || !doc.id) return Promise.resolve(null);
  let added = null;
  return queue(doc.id, doc, async (s) => {
    added = await record(doc.id, doc, reason, s);
  }).then(() => added);
}

/* ---------------- 大改动前自动记一份 ---------------- */

let lastSeen = { id: null, markdown: "", title: "" };
let bigAt = 0;

function blockCount(markdown) {
  return String(markdown || "")
    .split(/\n\s*\n/)
    .filter((b) => b.trim()).length;
}

function onBeforeBigChange(e) {
  const reason = (e && e.detail && e.detail.reason) || "big";
  bigAt = Date.now();
  snapshotNow(REASON_LABEL[reason] ? reason : "big");
}

/** inkstream:doc-changed 兜底：和上一次比，一下子多了 2000 字或少了 5 块，就把改之前的那份记下来 */
function onDocChanged(e) {
  if (!ctx) return;
  // 每次渲染都会发：这里只取 id，不去序列化编辑区
  const id = typeof ctx.getId === "function" ? ctx.getId() : ctx.getDoc().id;
  const detail = (e && e.detail) || {};
  const markdown = String(detail.markdown || "");
  const prev = lastSeen;
  lastSeen = { id, markdown, title: String(detail.title || "") };
  if (!id || prev.id !== id) return;
  if (Date.now() - bigAt < 3000) return; // 刚刚已经按事件记过
  let reason = "";
  if (markdown.length - prev.markdown.length >= BIG_PASTE_CHARS) reason = "paste";
  else if (blockCount(prev.markdown) - blockCount(markdown) >= BIG_DELETE_BLOCKS) reason = "delete-blocks";
  if (!reason) return;
  const s = sessions.get(id);
  const before = { title: prev.title != null ? prev.title : lastSeen.title, markdown: prev.markdown };
  queue(id, before, async (sess) => {
    sess.edited = true;
    await record(id, before, reason, s || sess);
  });
}

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

/**
 * @param {object} options 见上面 ctx 的类型
 * @param {HTMLElement} [options.saveStateEl] 顶栏保存状态，点它打开历史版本
 */
export function initVersions(options) {
  ctx = options;
  ensureDeleteCss();
  document.addEventListener("inkstream:before-big-change", onBeforeBigChange);
  document.addEventListener("inkstream:doc-changed", onDocChanged);
  window.addEventListener("pagehide", () => {
    const doc = ctx.getDoc();
    if (doc && doc.id) versionsBeforeLeave(doc.id, doc, "close");
  });
  const stateEl = options.saveStateEl;
  if (stateEl) {
    stateEl.classList.add("save-state-link");
    stateEl.setAttribute("role", "button");
    stateEl.tabIndex = 0;
    stateEl.title = "查看历史版本";
    stateEl.addEventListener("click", () => openVersions());
    stateEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openVersions();
      }
    });
  }
}

/* ------------------------------------------------------------------ */
/* 「历史版本」弹窗                                                    */
/* ------------------------------------------------------------------ */

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/** UI-51：全站同一个时间写法（shared/text.js）；历史版本要分清同一天的几份，更早的也带时刻 */
function timeText(ts) {
  return formatWhen(ts, { time: "always" });
}

function countText(n) {
  return `${Number(n || 0).toLocaleString("zh-CN")} 字`;
}

const STAR_ON = `<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="m12 3.8 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z"/></svg>`;
const STAR_OFF = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="m12 3.8 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z"/></svg>`;

let dialogOpen = false;

/** 打开当前文稿的「历史版本」 */
export async function openVersions() {
  if (!ctx || dialogOpen) return;
  const doc = ctx.getDoc();
  if (!doc || !doc.id) {
    ctx.toast("先写点内容，保存之后才有历史版本");
    return;
  }
  dialogOpen = true;
  ensureDeleteCss();
  const id = doc.id;
  const lastFocus = document.activeElement;

  const mask = el("div", "modal-mask ver-mask");
  // UI-17：预览类弹窗用 xl 档（1040）
  const box = el("div", "modal size-xl ver-modal");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", "ver-dialog-title");

  const head = el("div", "modal-head");
  const headText = el("div");
  const h2 = el("h2", "", "历史版本");
  h2.id = "ver-dialog-title";
  const sub = el(
    "p",
    "",
    `《${(doc.title || "").trim() || untitledLabel("article")}》· 编辑时每 10 分钟、切换文稿和大改动之前自动记一份。只存在这台电脑上，每篇最多 ${VERSIONS_PER_DOC} 份，加星的不会被自动清掉。`
  );
  headText.append(h2, sub);
  // UI-8：关闭键和其它弹窗一样是 16px 的 SVG ×
  const closeBtn = el("button", "icon-btn modal-close");
  closeBtn.type = "button";
  closeBtn.innerHTML = CLOSE_ICON_SVG;
  closeBtn.title = "关闭（Esc）";
  closeBtn.setAttribute("aria-label", "关闭");
  head.append(headText, closeBtn);

  const main = el("div", "ver-main");
  const listEl = el("div", "ver-list");
  listEl.setAttribute("role", "listbox");
  listEl.setAttribute("aria-label", "版本");
  const pane = el("section", "ver-pane");
  const paneHead = el("div", "ver-pane-head");
  const nameInput = el("input", "ver-name");
  nameInput.type = "text";
  nameInput.maxLength = 60;
  nameInput.placeholder = "给这个版本起个名字";
  nameInput.setAttribute("aria-label", "版本名称");
  const starBtn = el("button", "ver-star");
  starBtn.type = "button";
  const paneMeta = el("span", "ver-pane-meta");
  paneHead.append(nameInput, starBtn, paneMeta);
  const scroll = el("div", "ver-scroll");
  const pTitle = el("h1", "ver-preview-title");
  const pBody = el("div", "wysiwyg ver-preview-body");
  scroll.append(pTitle, pBody);
  pane.append(paneHead, scroll);
  main.append(listEl, pane);

  const foot = el("div", "modal-foot");
  const note = el("div", "push-summary ver-note");
  const actions = el("div", "modal-actions");
  const snapBtn = el("button", "btn", "存一个版本");
  snapBtn.type = "button";
  snapBtn.title = "把当前内容记成一个版本";
  const copyBtn = el("button", "btn", "复制全文");
  copyBtn.type = "button";
  const restoreBtn = el("button", "btn primary", "恢复此版本");
  restoreBtn.type = "button";
  actions.append(snapBtn, copyBtn, restoreBtn);
  foot.append(note, actions);

  box.append(head, main, foot);
  mask.appendChild(box);

  let versions = [];
  let selectedAt = "current";

  // 弹窗盖住了编辑区，开着时正文不会变：「当前内容」只序列化一次
  const curDoc = ctx.getDoc();
  const curRow = {
    at: "current",
    title: curDoc.title || "",
    markdown: curDoc.markdown || "",
    chars: charsOf(curDoc.markdown),
    current: true
  };
  const currentRow = () => curRow;
  const selected = () =>
    selectedAt === "current" ? currentRow() : versions.find((v) => v.at === selectedAt) || currentRow();

  function paintList() {
    listEl.innerHTML = "";
    const rows = [currentRow(), ...versions];
    rows.forEach((v) => {
      const item = el("button", "ver-item");
      item.type = "button";
      item.setAttribute("role", "option");
      item.dataset.at = String(v.at);
      const on = v.at === selectedAt;
      item.classList.toggle("active", on);
      item.setAttribute("aria-selected", on ? "true" : "false");
      item.tabIndex = on ? 0 : -1;
      const top = el("span", "ver-item-top");
      const time = el("span", "ver-item-time", v.current ? "当前内容" : timeText(v.at));
      top.appendChild(time);
      if (v.starred) {
        const star = el("span", "ver-item-star");
        star.setAttribute("aria-label", "已加星");
        star.innerHTML = STAR_ON;
        top.appendChild(star);
      }
      const label = v.current ? "还没存成版本的样子也在这里" : v.label || REASON_LABEL[v.reason] || "自动";
      const meta = el("span", "ver-item-meta", `${label} · ${countText(v.chars)}`);
      if (v.label) meta.classList.add("is-named");
      item.append(top, meta);
      item.addEventListener("click", () => select(v.at));
      listEl.appendChild(item);
    });
  }

  function paintPane() {
    const v = selected();
    const isCur = !!v.current;
    nameInput.value = isCur ? "" : v.label || "";
    nameInput.disabled = isCur;
    nameInput.placeholder = isCur ? "当前内容" : "给这个版本起个名字";
    starBtn.disabled = isCur;
    starBtn.innerHTML = v.starred ? STAR_ON : STAR_OFF;
    starBtn.classList.toggle("is-on", !!v.starred);
    starBtn.title = v.starred ? "取消加星" : "加星：不会被自动清掉";
    starBtn.setAttribute("aria-pressed", v.starred ? "true" : "false");
    paneMeta.textContent = isCur ? countText(v.chars) : `${timeText(v.at)} · ${REASON_LABEL[v.reason] || "自动"} · ${countText(v.chars)}`;
    restoreBtn.disabled = isCur;
    pTitle.textContent = (v.title || "").trim();
    pTitle.hidden = !pTitle.textContent;
    try {
      const out = ctx.renderPreview(v.markdown || "");
      pBody.innerHTML = (out && out.html) || "";
      if (out && out.style) pBody.setAttribute("style", out.style);
    } catch (e) {
      pBody.textContent = v.markdown || "";
    }
    if (!String(v.markdown || "").trim()) pBody.innerHTML = '<p class="ver-blank">（这个版本的正文是空的）</p>';
    scroll.scrollTop = 0;
    note.textContent = isCur
      ? versions.length
        ? `共 ${versions.length} 个版本`
        : "还没有历史版本：改动保存后会自动记录，也可以点「存一个版本」"
      : `恢复前会先把当前内容存成一个版本，恢复后也可以按 ${platformKey("⌘Z")} 撤回`;
  }

  function select(at) {
    selectedAt = at;
    paintList();
    paintPane();
    const active = listEl.querySelector(".ver-item.active");
    if (active) active.scrollIntoView({ block: "nearest" });
  }

  async function reload(keepAt = selectedAt) {
    versions = await readVersions(id).catch(() => []);
    selectedAt = keepAt === "current" || versions.some((v) => v.at === keepAt) ? keepAt : "current";
    paintList();
    paintPane();
  }

  let nameTimer = null;
  const saveName = async () => {
    clearTimeout(nameTimer);
    const v = selected();
    if (v.current) return;
    const label = nameInput.value.trim();
    if ((v.label || "") === label) return;
    await patchVersion(id, v.at, { label }).catch(() => null);
    v.label = label || undefined;
    paintList();
  };
  nameInput.addEventListener("input", () => {
    clearTimeout(nameTimer);
    nameTimer = setTimeout(saveName, 500);
  });
  nameInput.addEventListener("change", saveName);
  nameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      saveName();
      nameInput.blur();
    }
  });

  starBtn.addEventListener("click", async () => {
    const v = selected();
    if (v.current) return;
    await patchVersion(id, v.at, { starred: !v.starred }).catch(() => null);
    await reload(v.at);
  });

  snapBtn.addEventListener("click", async () => {
    snapBtn.disabled = true;
    const added = await snapshotNow("manual");
    snapBtn.disabled = false;
    if (added) {
      await reload(added.at);
      note.textContent = "已把当前内容存成一个版本";
    } else {
      note.textContent = "当前内容和最近一个版本一样，不用再存";
    }
  });

  copyBtn.addEventListener("click", async () => {
    const v = selected();
    try {
      await navigator.clipboard.writeText(v.markdown || "");
      note.textContent = "已复制这个版本的全文（Markdown）";
    } catch (e) {
      note.textContent = "复制失败，可以在预览里手动选中复制";
    }
  });

  restoreBtn.addEventListener("click", async () => {
    const v = selected();
    if (v.current) return;
    const cur = ctx.getDoc();
    if (!cur || cur.id !== id) {
      close();
      return;
    }
    restoreBtn.disabled = true;
    // 恢复前先给当前稿记一份（和这个版本一样就不重复记）
    await new Promise((resolve) => {
      queue(id, cur, async (s) => {
        s.edited = true;
        await record(id, cur, "restore", s);
      }).then(resolve, resolve);
    });
    close();
    ctx.applyVersion({ title: v.title || "", markdown: v.markdown || "" });
    ctx.toast(`已恢复到 ${timeText(v.at)} 的版本，恢复前的内容也存了一份`);
  });

  function close() {
    if (!dialogOpen) return;
    dialogOpen = false;
    saveName();
    window.removeEventListener("keydown", onKey, true);
    mask.remove();
    if (lastFocus && lastFocus.isConnected && typeof lastFocus.focus === "function") {
      try {
        lastFocus.focus();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function onKey(e) {
    if (document.querySelector(".push-dialog-mask")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Tab") {
      if (trapTab(e, box)) e.stopPropagation();
      return;
    }
    // 列表里上下键换版本
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && listEl.contains(document.activeElement)) {
      e.preventDefault();
      e.stopPropagation();
      const rows = ["current", ...versions.map((v) => v.at)];
      const i = rows.indexOf(selectedAt);
      const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      select(next);
      const active = listEl.querySelector(".ver-item.active");
      if (active) active.focus();
      return;
    }
    // 弹窗开着时别让编辑器的快捷键（⌘S、⌘Z、⌘F……）穿透
    if ((e.metaKey || e.ctrlKey) && !nameInput.contains(document.activeElement)) {
      const k = String(e.key || "").toLowerCase();
      if (k !== "c" && k !== "a") {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  }

  closeBtn.addEventListener("click", close);
  // 按下和松开都在遮罩上才关，在预览里拖选文字拖到外面松手不会误关（UI-17）
  bindBackdropClose(mask, close);
  window.addEventListener("keydown", onKey, true);
  document.body.appendChild(mask);

  await reload("current");
  // 有历史版本就默认选最近的一份，方便直接对照
  if (versions.length) select(versions[0].at);
  const active = listEl.querySelector(".ver-item.active");
  (active || closeBtn).focus();
}
