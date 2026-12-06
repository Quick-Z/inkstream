/* 设置页的滚动发生在卡片里（见 app.css 的 .settings-pane > .settings-card / .about-stack），
   页面本身 overflow: hidden，window.scrollTo 滚不动。
   切分栏、跳分栏之后要把卡片滚回顶部——各分栏各自记着滚动位置，不重置的话切过去像从半截开始。
   调用点：settings.js 点侧栏、settings-about.js「去备份与恢复」、settings-cleanup.js 清理后转备份。 */
export function scrollSettingsTop() {
  const scrollers = document.querySelectorAll(
    ".settings-body .settings-pane > .settings-card, .settings-body .about-stack, .settings-body"
  );
  scrollers.forEach((el) => {
    if (el.scrollTop) el.scrollTop = 0;
  });
}
