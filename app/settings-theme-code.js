/**
 * 墨川 — 设置页「主题码」
 *
 * 复制：每行主题的「复制主题码」→ inkstream-theme:v1:<base64(UTF-8 JSON)>
 * 导入：列表上方「粘贴导入」→ 弹窗里粘贴 → 解码 + normalize() 清洗 → 预览 → 确认后 saveTheme（一律新 id）
 */

import {
  encodeThemeCode,
  decodeThemeCode,
  saveTheme,
  newThemeId,
  listThemes,
  buildStyles,
  applyStyles,
  describeTheme,
  STRUCTURES,
  QUOTE_STYLES,
  FONTS
} from "./themes.js";
// UI-19：提示统一走 delete-undo.js；UI-18：点遮罩判定统一；UI-52：快捷键按系统写
import { toast } from "./delete-undo.js";
import { bindBackdropClose, modalOpen } from "./push-dialog.js";
import { platformKey } from "./keys.js";

const $ = (id) => document.getElementById(id);

const SAMPLE = [
  "<h2>把复杂的事情写简单</h2>",
  "<p>这一段是正文示例，用来感受字号、行高和文字颜色。<strong>重点</strong>和 <a href=\"#\">链接</a> 也会跟着主题变。</p>",
  "<blockquote>引用：有人喜欢竖线，有人喜欢底色块。</blockquote>",
  "<pre><code>git commit -m \"hello\"</code></pre>"
].join("");

const els = {};
let pending = null;
let onImported = () => {};
let lastFocus = null;

/* ------------------------------------------------------------------ */
/* 复制                                                                */
/* ------------------------------------------------------------------ */

async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    // 兜底：老办法
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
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

/** 复制某套主题的主题码 */
export async function copyThemeCode(theme) {
  const code = encodeThemeCode(theme);
  const ok = await writeClipboard(code);
  if (ok) toast(`已复制「${theme.name}」的主题码，发给别人粘贴导入即可`, { tone: "success" });
  else toast("复制失败，浏览器没给剪贴板权限", { tone: "error" });
}

/* ------------------------------------------------------------------ */
/* 导入弹窗                                                            */
/* ------------------------------------------------------------------ */

function uniqueName(name) {
  const used = new Set(listThemes().map((t) => t.name));
  if (!used.has(name)) return name;
  for (let i = 1; i < 100; i += 1) {
    const suffix = i === 1 ? "（导入）" : `（导入 ${i}）`;
    const candidate = name.slice(0, 24 - suffix.length) + suffix;
    if (!used.has(candidate)) return candidate;
  }
  return name;
}

function swatch(color, label) {
  const item = document.createElement("span");
  item.className = "ti-swatch";
  const dot = document.createElement("i");
  dot.style.background = color;
  const text = document.createElement("span");
  text.textContent = `${label} ${color}`;
  item.append(dot, text);
  return item;
}

function showError(text) {
  pending = null;
  els.preview.classList.add("hidden");
  els.save.disabled = true;
  if (text) {
    els.error.textContent = text;
    els.error.classList.remove("hidden");
  } else {
    els.error.classList.add("hidden");
  }
}

function parseInput() {
  const raw = els.input.value.trim();
  if (!raw) {
    showError("");
    return;
  }
  let cfg;
  try {
    cfg = decodeThemeCode(raw);
  } catch (e) {
    showError((e && e.message) || "主题码读不出来");
    return;
  }
  pending = { ...cfg, name: uniqueName(cfg.name) };
  els.error.classList.add("hidden");

  els.name.textContent = pending.name;
  els.note.textContent = describeTheme(pending);
  els.swatches.textContent = "";
  els.swatches.append(
    swatch(pending.text, "正文"),
    swatch(pending.heading, "标题"),
    swatch(pending.accent, "强调")
  );
  const structure = STRUCTURES[pending.structure];
  els.specs.textContent = [
    structure ? structure.label : pending.structure,
    FONTS[pending.font] || pending.font,
    `${pending.size}px / ${pending.lineHeight}`,
    `引用：${QUOTE_STYLES[pending.quote] || pending.quote}`,
    pending.codeDark ? "深色代码块" : "浅色代码块"
  ].join(" · ");

  const styles = buildStyles({ ...pending, id: "preview" });
  els.sample.setAttribute("style", styles.body);
  els.sample.innerHTML = applyStyles(SAMPLE, styles);

  els.preview.classList.remove("hidden");
  els.save.disabled = false;
}

function openModal() {
  lastFocus = document.activeElement;
  els.input.value = "";
  showError("");
  els.modal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  requestAnimationFrame(() => els.input.focus({ preventScroll: true }));
}

function closeModal() {
  if (els.modal.classList.contains("hidden")) return;
  els.modal.classList.add("hidden");
  document.body.classList.remove("modal-open");
  pending = null;
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
}

function onSave() {
  if (!pending) return;
  // 一律换新 id，不覆盖任何已有主题（包括内置三套）
  const saved = saveTheme({ ...pending, id: newThemeId() });
  closeModal();
  onImported(saved);
  toast(`已导入主题「${saved.name}」，在编辑器右上角的主题下拉里就能用`, { tone: "success" });
}

/**
 * @param {{ onImported?: (theme) => void }} opts 导入成功后的回调（设置页用来刷新列表）
 */
export function mountThemeCode(opts = {}) {
  if (typeof opts.onImported === "function") onImported = opts.onImported;
  els.open = $("btn-import-theme");
  els.modal = $("theme-import-modal");
  els.input = $("ti-input");
  els.error = $("ti-error");
  els.preview = $("ti-preview");
  els.name = $("ti-name");
  els.note = $("ti-note");
  els.swatches = $("ti-swatches");
  els.specs = $("ti-specs");
  els.sample = $("ti-sample");
  els.save = $("ti-save");
  els.cancel = $("ti-cancel");
  els.close = $("ti-close");
  if (!els.open || !els.modal) return;

  els.input.placeholder = `把主题码粘贴到这里（${platformKey("⌘V")}）`;
  els.save.title = `导入这套主题（${platformKey("⌘Enter")}）`;
  els.open.addEventListener("click", openModal);
  els.input.addEventListener("input", parseInput);
  els.save.addEventListener("click", onSave);
  els.cancel.addEventListener("click", closeModal);
  els.close.addEventListener("click", closeModal);
  // UI-13 / UI-18：粘了主题码以后点遮罩不关（Esc / × / 取消照常关：主题码还在剪贴板里，重新粘一下就回来）
  bindBackdropClose(els.modal, closeModal, { guard: () => !els.input.value.trim() });
  document.addEventListener("keydown", (e) => {
    if (els.modal.classList.contains("hidden") || modalOpen(els.modal)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeModal();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && pending) {
      e.preventDefault();
      onSave();
    }
  });
}
