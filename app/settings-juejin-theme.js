/** 墨川 — 设置页「排版主题 → 掘金」 */

import { JUEJIN_THEMES, getJuejinThemeId, setJuejinThemeId, juejinThemeCode } from "../shared/juejin-themes.js";
import { toast } from "./delete-undo.js";

const NO_THEME_LABEL = "不设置（掘金默认主题）";
const DEFAULT_THEME = "juejin";

// 和公众号主题卡的缩略预览用同一组元素：标题、正文（重点 / 链接 / 行内代码）、引用
const PREVIEW_SAMPLE = [
  "<h2>雷猴世界</h2>",
  '<p>正文示例：好的排版不抢内容，<strong>重点</strong>、<a href="#">链接</a>和 <code>code</code> 都跟着主题走。</p>',
  "<blockquote>引用：有人喜欢竖线，有人喜欢底色块。</blockquote>"
].join("");

let stylesPromise = null;
function loadThemeStyles() {
  if (!stylesPromise) {
    stylesPromise = import("../shared/juejin-theme-styles.js").then((mod) => mod.JUEJIN_THEME_STYLES);
  }
  return stylesPromise;
}

export function mountJuejinTheme() {
  const select = document.getElementById("juejin-theme-select");
  if (!select) return;
  const codeEl = document.getElementById("juejin-theme-code");
  const codeEmpty = document.getElementById("juejin-theme-code-empty");
  const previewBody = document.getElementById("juejin-theme-preview");

  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = NO_THEME_LABEL;
  select.replaceChildren(blank);
  for (const theme of JUEJIN_THEMES) {
    const option = document.createElement("option");
    option.value = theme.id;
    option.textContent = theme.id;
    if (theme.highlight) option.title = `theme: ${theme.id} · highlight: ${theme.highlight}`;
    select.append(option);
  }

  select.value = getJuejinThemeId();

  // 预览样式统一挂在一个 <style> 里；主题 CSS 全部限定在 .markdown-body 下，不会影响设置页
  const styleEl = document.createElement("style");
  styleEl.id = "juejin-theme-preview-style";
  document.head.appendChild(styleEl);

  let renderSeq = 0;
  async function renderPreview() {
    if (!previewBody) return;
    const seq = ++renderSeq;
    const themeId = select.value || DEFAULT_THEME;
    try {
      const styles = await loadThemeStyles();
      if (seq !== renderSeq) return;
      previewBody.innerHTML = PREVIEW_SAMPLE;
      styleEl.textContent = String(styles[themeId] || styles[DEFAULT_THEME] || "").replace(/^\s*@charset[^;]*;\s*/i, "");
    } catch (e) {
      if (seq === renderSeq) previewBody.innerHTML = PREVIEW_SAMPLE;
    }
  }

  const renderCode = () => {
    const code = juejinThemeCode(select.value);
    if (codeEl) {
      codeEl.textContent = code;
      codeEl.hidden = !code;
    }
    if (codeEmpty) codeEmpty.hidden = !!code;
  };

  renderCode();
  renderPreview();

  select.addEventListener("change", () => {
    setJuejinThemeId(select.value);
    renderCode();
    renderPreview();
    toast(
      select.value
        ? `已保存掘金主题「${select.value}」`
        : "已取消掘金主题，推送时使用掘金默认样式",
      select.value ? { tone: "success" } : undefined
    );
  });
}
