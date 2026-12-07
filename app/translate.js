/**
 * 墨川 — 长文 / 图文的「翻译」
 *
 * 交互：
 *   1. 工具条点「翻译」→ 弹窗里选原文语言（默认自动识别）和目标语言；
 *   2. 点「开始翻译」：第一次某个语言对要先下语言包，弹窗里显示下载进度，然后逐段翻；
 *   3. 翻完直接覆盖当前这一篇（标题可选），下面 8 秒内可以点「撤销」退回原文。
 *
 * 长文的正文是 markdown：只翻文字，代码块、图片行、链接地址、行内代码和强调符号原样保留，
 * 逻辑在 shared/translate-core.js（纯函数，node 里能直接跑）。
 * 图文的正文是纯文本：一行一段；`#话题` 不翻（推小红书要靠它选真话题）。
 *
 * 模型跑在本机（浏览器内置），正文不出网，也不需要配置 Key。
 */

import { titleLimit } from "../shared/title-limits.js";
import { openModal } from "./push-dialog.js";
import { upgradeSelect } from "./select-menu.js";
import { showUndoToast } from "./delete-undo.js";
import {
  TRANSLATE_LANGS,
  guessLanguage,
  langName,
  hasTranslator,
  pairState,
  planLines,
  planMarkdown,
  translateSlots,
  usesSpaces
} from "../shared/translate-core.js";

const UNDO_MS = 8000;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/** 英文标题翻过来偶尔会带句号 / 引号，去掉手上好看点 */
function cleanTitle(text) {
  return String(text || "")
    .replace(/\s*\n\s*/g, " ")
    .trim()
    .replace(/^["'「『]+|["'」』]+$/g, "")
    .trim();
}

function errorTextOf(err) {
  const name = (err && err.name) || "";
  if (name === "NotAllowedError") return "浏览器要先拿到一次点击才肯下语言包，再点一次「开始翻译」。";
  if (name === "NotSupportedError") return "这个语言对浏览器不支持，换一个目标语言试试。";
  const msg = (err && err.message) || String(err || "");
  return msg ? `翻译失败：${msg}` : "翻译失败，再试一次。";
}

/* ------------------------------------------------------------------ */
/* 弹窗                                                                */
/* ------------------------------------------------------------------ */

function buildBody({ mode, guessed, hasTitle }) {
  const body = el("div", "tr-body");

  const grid = el("div", "tr-grid");

  const srcField = el("label", "tr-field");
  srcField.appendChild(el("span", "tr-label", "原文语言"));
  const srcSel = el("select");
  srcSel.id = "tr-src";
  srcSel.setAttribute("aria-label", "原文语言");
  srcSel.appendChild(new Option(`自动识别（${langName(guessed)}）`, "auto"));
  TRANSLATE_LANGS.forEach((lang) => srcSel.appendChild(new Option(`${lang.name} · ${lang.native}`, lang.code)));
  srcSel.value = "auto";
  srcField.appendChild(srcSel);

  const dstField = el("label", "tr-field");
  dstField.appendChild(el("span", "tr-label", "翻成"));
  const dstSel = el("select");
  dstSel.id = "tr-dst";
  dstSel.setAttribute("aria-label", "目标语言");
  TRANSLATE_LANGS.forEach((lang) => dstSel.appendChild(new Option(`${lang.name} · ${lang.native}`, lang.code)));
  // 中文的稿子默认翻成英文，别的语言默认翻成简体中文
  dstSel.value = guessed === "zh" || guessed === "zh-Hant" ? "en" : "zh";
  dstField.appendChild(dstSel);

  grid.append(srcField, dstField);
  body.appendChild(grid);

  let titleToggle = null;
  {
    const row = el("label", "tr-check");
    titleToggle = el("input");
    titleToggle.type = "checkbox";
    titleToggle.checked = hasTitle;
    titleToggle.disabled = !hasTitle;
    row.append(titleToggle, el("span", "", hasTitle ? "标题一起翻" : "还没有标题，只翻正文"));
    body.appendChild(row);
  }

  const state = el("p", "tr-state", "");
  state.setAttribute("role", "status");
  body.appendChild(state);

  const progress = el("div", "tr-progress");
  progress.hidden = true;
  const bar = el("div", "tr-bar");
  const fill = el("span");
  bar.appendChild(fill);
  progress.appendChild(bar);
  body.appendChild(progress);

  return { body, srcSel, dstSel, titleToggle, state, progress, fill };
}

/**
 * @param {{
 *   mode: "article"|"photo",
 *   getDoc: () => {title:string, text:string},
 *   applyDoc: (patch: {title?:string|null, text?:string}) => void,
 *   toast: (msg:string, opts?:object) => void
 * }} opts
 */
async function openDialog({ mode, getDoc, applyDoc, toast }) {
  const doc = getDoc();
  const text = String(doc.text || "");
  const title = String(doc.title || "").trim();
  const guessed = guessLanguage(`${title}\n${text.slice(0, 900)}`);

  const ui = buildBody({ mode, guessed, hasTitle: !!title });
  let running = false;
  let cancelled = false;
  let pending = null;

  const resolveSource = () => (ui.srcSel.value === "auto" ? guessed : ui.srcSel.value);

  const setState = (msg, tone) => {
    ui.state.textContent = msg;
    ui.state.classList.toggle("is-warn", tone === "warn");
    ui.state.classList.toggle("is-danger", tone === "danger");
  };

  async function refreshState() {
    if (running) return;
    const src = resolveSource();
    const dst = ui.dstSel.value;
    ui.progress.hidden = true;
    if (src === dst) {
      setState("原文和目标语言是同一个，换一个目标语言。", "warn");
      return;
    }
    if (!hasTranslator()) {
      setState("这个浏览器没有内置翻译：需要 Chrome 138 / Edge 148 以上的桌面版。", "danger");
      return;
    }
    const st = await pairState(src, dst);
    const head = ui.srcSel.value === "auto" ? `原文识别为${langName(src)}。` : "";
    if (st === "available") setState(`${head}${langName(src)} → ${langName(dst)}，语言包已在本机，可以直接开始。`);
    else if (st === "downloadable" || st === "downloading")
      setState(`${head}${langName(src)} → ${langName(dst)} 第一次用要下载语言包（只需一次，点开始后显示进度）。`);
    else if (st === "unsupported") setState("这个浏览器没有内置翻译：需要 Chrome 138 / Edge 148 以上的桌面版。", "danger");
    else setState(`${head}${langName(src)} → ${langName(dst)} 在这台机器上不可用，换一个语言试试。`, "warn");
  }

  function setProgress(done, total) {
    ui.progress.hidden = false;
    const ratio = total ? Math.min(1, done / total) : 0;
    ui.fill.style.width = `${Math.round(ratio * 100)}%`;
    ui.fill.style.opacity = "1";
    setState(`正在翻译 ${done} / ${total} 段…`);
  }

  async function run({ close }) {
    if (running) return false;
    const sourceLanguage = resolveSource();
    const targetLanguage = ui.dstSel.value;
    if (sourceLanguage === targetLanguage) {
      setState("原文和目标语言是同一个，换一个目标语言。", "warn");
      return false;
    }
    if (!hasTranslator()) {
      setState("这个浏览器没有内置翻译：需要 Chrome 138 / Edge 148 以上的桌面版。", "danger");
      return false;
    }

    const plan = mode === "article" ? planMarkdown(text) : planLines(text, { hashtags: true });
    const wantTitle = !!ui.titleToggle && ui.titleToggle.checked && !!title;
    if (!plan.slots.length && !wantTitle) {
      setState("这篇里没有能翻的文字。", "warn");
      return false;
    }

    const slots = [];
    if (wantTitle) slots.push({ text: title });
    plan.slots.forEach((slot) => slots.push(slot));

    running = true;
    ui.srcSel.disabled = true;
    ui.dstSel.disabled = true;
    if (ui.titleToggle) ui.titleToggle.disabled = true;
    setProgress(0, slots.length);

    try {
      const res = await translateSlots(slots, {
        sourceLanguage,
        targetLanguage,
        onDownload: (ratio) => {
          ui.progress.hidden = false;
          ui.fill.style.width = `${Math.round(ratio * 100)}%`;
          setState(`正在下载语言包 ${Math.round(ratio * 100)}%（只需要这一次）`);
        },
        onProgress: (done, total) => setProgress(done, total),
        shouldStop: () => cancelled
      });
      if (cancelled || res.stopped) return false;

      const titleOut = wantTitle ? cleanTitle(res.texts[0]) : null;
      const built = plan.build(res.texts.slice(wantTitle ? 1 : 0), { spaced: usesSpaces(targetLanguage) });
      pending = {
        title: titleOut && titleOut.trim() ? titleOut : null,
        text: built.text,
        skipped: built.skipped.length,
        softened: built.softened || 0,
        failed: res.failed,
        lang: langName(targetLanguage),
        before: { title, text }
      };
      close("go");
      return false;
    } catch (err) {
      running = false;
      ui.srcSel.disabled = false;
      ui.dstSel.disabled = false;
      if (ui.titleToggle) ui.titleToggle.disabled = !title;
      ui.progress.hidden = true;
      setState(errorTextOf(err), "danger");
      return false;
    }
  }

  const result = await openModal({
    title: mode === "article" ? "翻译这篇长文" : "翻译这篇图文",
    text:
      mode === "article"
        ? "在浏览器本机翻成另一种语言，覆盖当前这一篇。代码块、图片和链接地址不动。"
        : "在浏览器本机翻成另一种语言，覆盖当前的标题和正文。#话题 不翻。",
    body: ui.body,
    size: "m",
    buttons: [
      { id: "cancel", label: "取消" },
      { id: "go", label: "开始翻译", kind: "primary", onClick: run }
    ],
    initialFocus: "primary",
    footNote: "翻译用的是浏览器内置模型，正文不会上传；第一次用某个语言要下载语言包。",
    onOpen: ({ box }) => {
      upgradeSelect(ui.srcSel);
      upgradeSelect(ui.dstSel);
      ui.srcSel.addEventListener("change", refreshState);
      ui.dstSel.addEventListener("change", refreshState);
      refreshState();
      // 弹窗里把「开始翻译」设成默认焦点，别让下拉先抢
      const primary = box.querySelector('[data-id="go"]');
      if (primary) primary.focus({ preventScroll: true });
    },
    onClose: () => {
      if (!pending) cancelled = true;
    }
  });

  if (result !== "go" || !pending) return;

  applyDoc({ title: pending.title, text: pending.text });

  const notes = [`已翻译成${pending.lang}`];
  if (pending.skipped) notes.push(`${pending.skipped} 段带链接或代码的没动`);
  if (pending.softened) notes.push(`${pending.softened} 段的加粗或高亮没保住`);
  if (pending.failed) notes.push(`${pending.failed} 段没翻成功`);
  // 译文的标题往往比中文长：超过平台上限就提前说一句，别等推送时才发现被截
  const limit = titleLimit(mode === "photo" ? "wechat_photo" : "wechat");
  const titleLen = [...String(pending.title || pending.before.title || "")].length;
  if (limit && titleLen > limit) notes.push(`标题 ${titleLen} 字，超过 ${limit} 字上限，推送时会截断`);
  const msg = notes.join("，");
  if (typeof showUndoToast === "function") {
    showUndoToast(msg, {
      duration: UNDO_MS,
      onUndo: () => {
        applyDoc(pending.before);
        if (typeof toast === "function") toast("已退回翻译前的版本");
      }
    });
  } else if (typeof toast === "function") {
    toast(msg, { tone: "success" });
  }
}

/* ------------------------------------------------------------------ */
/* 接线                                                                */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   mode: "article"|"photo",
 *   button: HTMLElement|null,
 *   getDoc: () => {title:string, text:string},
 *   applyDoc: (patch: {title?:string|null, text?:string}) => void,
 *   guard?: () => string|null|undefined,
 *   toast?: (msg:string, opts?:object) => void
 * }} opts
 */
export function initTranslate(opts = {}) {
  const { button, toast } = opts;
  if (!button) return;
  let busy = false;
  const say = (msg) => {
    if (typeof toast === "function") toast(msg, { tone: "error" });
  };

  button.addEventListener("click", async () => {
    if (busy) return;
    if (typeof opts.guard === "function") {
      const why = opts.guard();
      if (why) {
        say(why);
        return;
      }
    }
    const doc = opts.getDoc();
    if (!String(doc.text || "").trim() && !String(doc.title || "").trim()) {
      say("这篇还没有文字，先写点东西再翻");
      return;
    }
    busy = true;
    try {
      await openDialog(opts);
    } catch (err) {
      say(errorTextOf(err));
    } finally {
      busy = false;
    }
  });
}
