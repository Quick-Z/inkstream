/**
 * 墨川 — 图文页窄屏「编辑｜预览」切换（U18 / UI-43）
 *
 * ≤900px 时 photo.css 把预览卡片藏了；顶栏的「编辑｜预览」分段控件在两块之间二选一
 * （.photo-workspace.preview-open，样式在 photo-plus.css）。宽屏下控件不显示，状态自动复位。
 * 以前是一个「预览」开关，按下后变成墨色、文字又改成「编辑」，分不清是状态还是动作；
 * 现在两个选项都在，选中的那个是白块（app.css 的 .seg），和长文的「编辑 / 源码」一个样子。
 * 预览内容本来就由 photo.js 的 renderPreview 实时渲染，这里只管显示哪一块。
 * 独立模块，photo.html 直接用 <script type="module"> 引入，不碰 photo.js。
 */

import { modalOpen } from "./push-dialog.js";

const NARROW = "(max-width: 900px)";

function init() {
  const seg = document.getElementById("photo-view-switch");
  const workspace = document.getElementById("workspace");
  if (!seg || !workspace) return;
  const buttons = [...seg.querySelectorAll("button[data-view]")];
  const mq = window.matchMedia ? window.matchMedia(NARROW) : null;

  const set = (open) => {
    workspace.classList.toggle("preview-open", open);
    buttons.forEach((b) => {
      const on = (b.dataset.view === "preview") === open;
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  };

  seg.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-view]");
    if (!btn) return;
    const open = btn.dataset.view === "preview";
    if (open === workspace.classList.contains("preview-open")) return;
    set(open);
    if (open) {
      workspace.classList.remove("sidebar-open");
      const scroll = workspace.querySelector(".preview-card .preview-scroll");
      if (scroll) scroll.scrollTop = 0;
    }
  });

  // 回到宽屏：预览和编辑并排，开关复位
  if (mq) {
    const onChange = () => {
      if (!mq.matches) set(false);
    };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  // 窄屏预览时按 Esc 回到编辑（有任何弹窗开着时让给弹窗，UI-21）
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !workspace.classList.contains("preview-open")) return;
    if (modalOpen()) return;
    set(false);
  });

  set(false);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
