/**
 * 墨川界面主题。紧跟 dark.css 同步执行。link 保留 blocking="render"，
 * 这样即使系统是浅色、用户指定深色，浏览器也会等深色样式就绪再绘制。
 * 默认沿用 link 的媒体查询，系统切换时由浏览器自动更新，不用保存解析出的颜色。
 */
(() => {
  const key = "inkstream:appearance";
  const sheet = document.querySelector('link[href="dark.css"]');
  const systemMedia = sheet.media;
  let group;
  let trigger;

  function refresh() {
    let mode = "system";
    try {
      const stored = localStorage.getItem(key);
      if (stored === "light" || stored === "dark") mode = stored;
    } catch {
      // 本机存储不可用时仍能跟随系统。
    }
    const media = mode === "system" ? systemMedia : mode === "dark" ? "all" : "not all";
    if (sheet.media !== media) sheet.media = media;
    if (!group) return;
    const selected = group.querySelector(`[value="${mode}"]`);
    if (!trigger) {
      selected.checked = true;
      return;
    }
    for (const item of group.querySelectorAll('[role="menuitemradio"]')) {
      item.setAttribute("aria-checked", String(item === selected));
    }
    trigger.replaceChildren(selected.querySelector("svg").cloneNode(true));
    trigger.dataset.tip = `界面主题 · ${selected.textContent.trim()}`;
    trigger.setAttribute("aria-label", trigger.dataset.tip);
  }

  refresh();
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) refresh();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) refresh();
  });

  // 首页菜单和设置页的预览卡片共用同一个偏好，首屏配色无需等待菜单脚本。
  document.addEventListener("DOMContentLoaded", () => {
    group = document.getElementById("appearance-picker");
    if (!group) return;
    trigger = document.getElementById("appearance-trigger");
    refresh();
    group.addEventListener(trigger ? "click" : "change", async (event) => {
      const option = event.target.closest("button[value], input[name=appearance]");
      if (!option) return;
      try {
        localStorage.setItem(key, option.value);
      } catch {
        refresh();
        const { toast } = await import("./delete-undo.js");
        toast("无法保存界面主题，请检查浏览器的本地存储。", { tone: "error" });
        return;
      }
      refresh();
    });
    // 同一页导入备份不会收到 storage 事件。
    document.addEventListener("inkstream:settings-restored", refresh);
  });
})();
