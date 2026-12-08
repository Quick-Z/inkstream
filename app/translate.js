/**
 * 墨川 — 长文 / 图文的「翻译」
 *
 * 交互：
 *   1. 工具条点「翻译」→ 弹窗里选服务商、原文语言、目标语言、翻译范围（整篇 / 只翻标题 / 只翻正文）；
 *   2. 点「开始翻译」：走接口逐段翻，进度在弹窗里走；随时可以取消，关掉弹窗就立刻停；
 *   3. 翻完覆盖当前这一篇（按范围），8 秒内可以点「撤销」退回原文。
 *
 * 服务商在 app/translate-api.js：Google 免费接口，或者「设置 → AI 配置」里那套。
 * 长文的正文是 markdown：只翻文字，代码块、图片行、链接地址、行内代码和强调符号原样保留，
 * 逻辑在 shared/translate-core.js（纯函数，node 里能直接跑）。
 * 图文的正文是纯文本：一行一段；`#话题` 不翻（推小红书要靠它选真话题）。
 */

import { titleLimit } from "../shared/title-limits.js";
import { openModal } from "./push-dialog.js";
import { upgradeSelect } from "./select-menu.js";
import { showUndoToast } from "./delete-undo.js";
import {
  TRANSLATE_LANGS,
  guessLanguage,
  langName,
  planLines,
  planMarkdown,
  usesSpaces
} from "../shared/translate-core.js";
import { PROVIDERS, aiReady, primePermission, providerById, translateTexts } from "./translate-api.js";

const UNDO_MS = 8000;
const PREFS_KEY = "inkstream:translate";

const SCOPES = [
  { id: "all", label: "标题 + 正文" },
  { id: "title", label: "只翻标题" },
  { id: "body", label: "只翻正文" }
];

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") || {};
  } catch (e) {
    return {};
  }
}

function savePrefs(patch) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...patch }));
  } catch (e) {
    /* 存不上不影响翻译 */
  }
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
  if (name === "AbortError") return "";
  const msg = (err && err.message) || String(err || "");
  return msg ? `翻译失败：${msg}` : "翻译失败，再试一次。";
}

/* ------------------------------------------------------------------ */
/* 弹窗                                                                */
/* ------------------------------------------------------------------ */

function buildBody({ guessed, prefs }) {
  const body = el("div", "tr-body");
  // 范围按钮在 settle 之前要能触发提示刷新；真正的实现由 openDialog 装进来
  let refreshState = () => {};

  const row1 = el("div", "tr-grid");
  const provField = el("label", "tr-field");
  provField.appendChild(el("span", "tr-label", "翻译服务"));
  const provSel = el("select");
  provSel.id = "tr-provider";
  provSel.setAttribute("aria-label", "翻译服务");
  PROVIDERS.forEach((p) => provSel.appendChild(new Option(`${p.name}${p.needKey ? "（要 Key）" : "（免费）"}`, p.id)));
  provSel.value = prefs.provider && PROVIDERS.some((p) => p.id === prefs.provider) ? prefs.provider : "google";
  provField.appendChild(provSel);

  const srcField = el("label", "tr-field");
  srcField.appendChild(el("span", "tr-label", "原文语言"));
  const srcSel = el("select");
  srcSel.id = "tr-src";
  srcSel.setAttribute("aria-label", "原文语言");
  srcSel.appendChild(new Option(`自动识别（${langName(guessed)}）`, "auto"));
  TRANSLATE_LANGS.forEach((lang) => srcSel.appendChild(new Option(`${lang.name} · ${lang.native}`, lang.code)));
  srcSel.value = "auto";
  srcField.appendChild(srcSel);
  row1.append(provField, srcField);

  const row2 = el("div", "tr-grid");
  const dstField = el("label", "tr-field");
  dstField.appendChild(el("span", "tr-label", "翻成"));
  const dstSel = el("select");
  dstSel.id = "tr-dst";
  dstSel.setAttribute("aria-label", "目标语言");
  TRANSLATE_LANGS.forEach((lang) => dstSel.appendChild(new Option(`${lang.name} · ${lang.native}`, lang.code)));
  const guessTarget = guessed === "zh" || guessed === "zh-Hant" ? "en" : "zh";
  dstSel.value = prefs.target && TRANSLATE_LANGS.some((l) => l.code === prefs.target) ? prefs.target : guessTarget;
  dstField.appendChild(dstSel);

  const scopeField = el("div", "tr-field");
  scopeField.appendChild(el("span", "tr-label", "翻译范围"));
  const seg = el("div", "tr-seg");
  seg.setAttribute("role", "radiogroup");
  seg.setAttribute("aria-label", "翻译范围");
  let scope = SCOPES.some((s) => s.id === prefs.scope) ? prefs.scope : "all";
  const setScope = (id) => {
    scope = id;
    segButtons.forEach((btn) => {
      const on = btn.dataset.scope === id;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-checked", on ? "true" : "false");
      btn.tabIndex = on ? 0 : -1;
    });
  };
  const segButtons = SCOPES.map((item) => {
    const btn = el("button", "tr-seg-btn", item.label);
    btn.type = "button";
    btn.dataset.scope = item.id;
    btn.setAttribute("role", "radio");
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      setScope(item.id);
      refreshState();
    });
    btn.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const at = SCOPES.findIndex((s) => s.id === scope);
      const next = SCOPES[(at + (e.key === "ArrowRight" ? 1 : SCOPES.length - 1)) % SCOPES.length];
      setScope(next.id);
      segButtons.find((b) => b.dataset.scope === next.id).focus();
      refreshState();
    });
    seg.appendChild(btn);
    return btn;
  });
  setScope(scope);
  scopeField.appendChild(seg);
  row2.append(dstField, scopeField);

  body.append(row1, row2);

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

  return {
    body,
    srcSel,
    dstSel,
    provSel,
    segButtons,
    state,
    progress,
    fill,
    getScope: () => scope,
    setRefresh: (fn) => {
      refreshState = fn;
    }
  };
}

/**
 * @param {{
 *   mode: "article"|"photo",
 *   getDoc: () => {title:string, text:string},
 *   applyDoc: (patch: {title?:string|null, text?:string|null}) => void,
 *   toast: (msg:string, opts?:object) => void
 * }} opts
 */
async function openDialog({ mode, getDoc, applyDoc, toast }) {
  const prefs = loadPrefs();
  const doc = getDoc();
  const text = String(doc.text || "");
  const title = String(doc.title || "").trim();
  const guessed = guessLanguage(`${title}\n${text.slice(0, 900)}`);

  const ui = buildBody({ guessed, prefs });
  let running = false;
  let pending = null;
  let controller = null;

  const resolveSource = () => (ui.srcSel.value === "auto" ? guessed : ui.srcSel.value);

  const setState = (msg, tone) => {
    ui.state.textContent = msg;
    ui.state.classList.toggle("is-warn", tone === "warn");
    ui.state.classList.toggle("is-danger", tone === "danger");
  };

  /** 现在的范围会翻多少段（只用来提示，真正跑的时候再算一遍） */
  function scopeCounts() {
    const scope = ui.getScope();
    const wantTitle = scope !== "body" && !!title;
    const wantBody = scope !== "title";
    if (!wantBody) return { wantTitle, wantBody, bodySlots: 0 };
    const plan = mode === "article" ? planMarkdown(text) : planLines(text, { hashtags: true });
    return { wantTitle, wantBody, bodySlots: plan.slots.length };
  }

  function setProgress(done, total) {
    ui.progress.hidden = false;
    const ratio = total ? Math.min(1, done / total) : 0;
    ui.fill.style.width = `${Math.round(ratio * 100)}%`;
    setState(`正在翻译 ${done} / ${total} 段…`);
  }

  function refreshState() {
    if (running) return;
    const provider = providerById(ui.provSel.value);
    const src = resolveSource();
    const dst = ui.dstSel.value;
    const { wantTitle, wantBody, bodySlots } = scopeCounts();
    ui.progress.hidden = true;
    ui.fill.style.width = "0%";

    if (src === dst) {
      setState("原文和目标语言是同一个，换一个目标语言。", "warn");
      return;
    }
    if (provider.needKey && !aiReady()) {
      setState("还没配置 AI 服务商：去「设置 → AI 配置」填好接口、Key 和模型，或者换回 Google 翻译。", "danger");
      return;
    }
    if (ui.getScope() === "title" && !title) {
      setState("这篇还没有标题，选「只翻正文」或者先起个标题。", "warn");
      return;
    }
    const parts = [];
    if (wantTitle) parts.push("标题");
    if (wantBody && bodySlots) parts.push(`${bodySlots} 段正文`);
    const what = parts.filter(Boolean).join(" + ");
    if (!what) {
      setState("这一篇里没有能翻的文字。", "warn");
      return;
    }
    setState(`${langName(src)} → ${langName(dst)}，将翻译 ${what}。${provider.hint}。`);
  }
  ui.setRefresh(refreshState);

  /**
   * 点「开始翻译」：校验 + 起跑，然后立刻把控制权还给弹窗。
   * 关键：不要在这里 await 网络请求 —— 弹窗的 onClick 一进入 pending 状态，
   * Esc / × / 取消就都被挡住了（openModal 防双击那条规则），看起来就像「卡住不能关」。
   * 所以这里只负责开跑，真正等结果在下面 translateAndApply 里。
   */
  async function run({ close }) {
    if (running) return false;
    const providerId = ui.provSel.value;
    const provider = providerById(providerId);
    const sourceLanguage = resolveSource();
    const targetLanguage = ui.dstSel.value;
    const scope = ui.getScope();

    if (sourceLanguage === targetLanguage) {
      setState("原文和目标语言是同一个，换一个目标语言。", "warn");
      return false;
    }
    if (provider.needKey && !aiReady()) {
      setState("还没配置 AI 服务商：去「设置 → AI 配置」填好接口、Key 和模型，或者换回 Google 翻译。", "danger");
      return false;
    }
    if (scope === "title" && !title) {
      setState("这篇还没有标题，选「只翻正文」或者先起个标题。", "warn");
      return false;
    }

    // 权限申请要在点击里同步发起（不能先 await 别的）；没批也照样试
    const permP = primePermission(providerId);

    const wantTitle = scope !== "body" && !!title;
    const wantBody = scope !== "title";
    const plan = wantBody ? (mode === "article" ? planMarkdown(text) : planLines(text, { hashtags: true })) : null;
    const slots = [];
    if (wantTitle) slots.push({ text: title });
    if (wantBody && plan) plan.slots.forEach((slot) => slots.push(slot));
    if (!slots.length) {
      setState("这一篇里没有能翻的文字。", "warn");
      return false;
    }

    running = true;
    controller = new AbortController();
    const myController = controller;
    ui.srcSel.disabled = true;
    ui.dstSel.disabled = true;
    ui.provSel.disabled = true;
    ui.segButtons.forEach((btn) => {
      btn.disabled = true;
    });
    setProgress(0, slots.length);

    translateAndApply({
      close,
      controller: myController,
      providerId,
      sourceLanguage,
      targetLanguage,
      scope,
      wantTitle,
      wantBody,
      plan,
      slots,
      permP
    }).catch(() => {});
    return false;
  }

  /** 真正等结果：成功就 close("go")，被取消就静默收工 */
  async function translateAndApply(job) {
    const { close, controller: ctl, providerId, sourceLanguage, targetLanguage, scope } = job;
    const { wantTitle, wantBody, plan, slots, permP } = job;
    try {
      await permP.catch(() => false);
      const res = await translateTexts(
        slots.map((slot) => slot.text),
        {
          provider: providerId,
          sourceLanguage,
          targetLanguage,
          signal: ctl.signal,
          onProgress: (done, total) => setProgress(done, total)
        }
      );
      if (ctl.signal.aborted) return;

      const titleOut = wantTitle ? cleanTitle(res.texts[0]) : null;
      const bodyTexts = wantBody && plan ? res.texts.slice(wantTitle ? 1 : 0) : [];
      const built = plan ? plan.build(bodyTexts, { spaced: usesSpaces(targetLanguage) }) : null;

      if (!res.texts.some((t) => t != null && String(t).trim())) {
        throw new Error("接口没返回译文，换一个服务商试试");
      }

      pending = {
        title: wantTitle ? titleOut || null : null,
        text: wantBody && built ? built.text : null,
        skipped: built ? built.skipped.length : 0,
        softened: built ? built.softened || 0 : 0,
        failed: res.failed,
        lang: langName(targetLanguage),
        before: { title, text }
      };
      savePrefs({ provider: providerId, target: targetLanguage, scope });
      close("go");
    } catch (err) {
      if (ctl.signal.aborted || (err && err.name === "AbortError")) return;
      ui.progress.hidden = true;
      const msg = errorTextOf(err);
      if (msg) setState(msg, "danger");
    } finally {
      running = false;
      if (controller === ctl) controller = null;
      ui.srcSel.disabled = false;
      ui.dstSel.disabled = false;
      ui.provSel.disabled = false;
      ui.segButtons.forEach((btn) => {
        btn.disabled = false;
      });
    }
  }

  const result = await openModal({
    title: mode === "article" ? "翻译这篇长文" : "翻译这篇图文",
    text:
      mode === "article"
        ? "整篇或只翻标题 / 正文都行，翻完覆盖当前这一篇。代码块、图片和链接地址不动。"
        : "整篇或只翻标题 / 正文都行，翻完覆盖当前这一篇。#话题 不翻。",
    body: ui.body,
    size: "m",
    buttons: [
      { id: "cancel", label: "取消" },
      { id: "go", label: "开始翻译", kind: "primary", onClick: run }
    ],
    initialFocus: "primary",
    footNote: "译文来自翻译接口：Google 免费接口，或者你自己配的 AI 服务商。随时可以取消，关掉弹窗就停。",
    onOpen: ({ box }) => {
      upgradeSelect(ui.provSel);
      upgradeSelect(ui.srcSel);
      upgradeSelect(ui.dstSel);
      ui.provSel.addEventListener("change", refreshState);
      ui.srcSel.addEventListener("change", refreshState);
      ui.dstSel.addEventListener("change", refreshState);
      refreshState();
      const primary = box.querySelector('[data-id="go"]');
      if (primary) primary.focus({ preventScroll: true });
    },
    onClose: () => {
      // 关窗即停：请求立刻 abort，不用等它跑完
      if (controller) controller.abort();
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
  showUndoToast(msg, {
    duration: UNDO_MS,
    onUndo: () => {
      applyDoc(pending.before);
      if (typeof toast === "function") toast("已退回翻译前的版本");
    }
  });
}

/* ------------------------------------------------------------------ */
/* 接线                                                                */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   mode: "article"|"photo",
 *   button: HTMLElement|null,
 *   getDoc: () => {title:string, text:string},
 *   applyDoc: (patch: {title?:string|null, text?:string|null}) => void,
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
      const msg = errorTextOf(err);
      if (msg) say(msg);
    } finally {
      busy = false;
    }
  });
}
