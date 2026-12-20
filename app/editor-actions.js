/** 三个编辑器共用的顶栏。工具仍由各编辑器原来的按钮处理。 */
import { PLAN_LIMITS } from "../shared/content-plan.js";
import { loadPushHistory } from "../shared/push-history.js";
import { localDay } from "./content-plan-calendar.js";
import { editContentItem, planSources } from "./content-plan-form.js";
import { toast } from "./delete-undo.js";
import { HOME_VIEWS } from "./entries.js";
import { attachMenuKeys, menuItems } from "./menu-keys.js";
import { openAppPage } from "./nav.js";
import { modalOpen } from "./push-dialog.js";

/** 让日历和推送记录能找到正在编辑这篇稿的标签页。切换稿件只更新地址，不导航。 */
export function syncEditorDocument(id) {
  const url = new URL(location.href);
  if (url.searchParams.get("doc") === id) return;
  if (id) url.searchParams.set("doc", id);
  else url.searchParams.delete("doc");
  try {
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  } catch {
    // 页面不可见或受限时即使无法更新地址，仍要完成稿件的读取和保存。
  }
}

function initTools(beforeOpen) {
  const trigger = document.getElementById("btn-editor-tools");
  const menu = document.getElementById("editor-tools-menu");
  let detach;

  function close() {
    if (!detach) return;
    detach();
    detach = null;
    menu.classList.add("hidden");
    trigger.setAttribute("aria-expanded", "false");
  }
  function open(last = false) {
    if (detach || modalOpen()) return;
    beforeOpen?.();
    const rect = trigger.getBoundingClientRect();
    menu.classList.remove("hidden");
    menu.style.left = `${Math.max(8, Math.min(rect.right, window.innerWidth - 8) - menu.offsetWidth)}px`;
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.maxHeight = `${Math.max(0, window.innerHeight - rect.bottom - 14)}px`;
    trigger.setAttribute("aria-expanded", "true");
    detach = attachMenuKeys(menu, { onClose: close, returnFocus: trigger, focusFirst: !last });
    if (last) menuItems(menu).at(-1)?.focus();
  }
  trigger.addEventListener("click", () => detach ? close() : open());
  trigger.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    open(event.key === "ArrowUp");
  });
  // 在工具打开弹窗前先还焦点，弹窗关闭时才能回到可见的按钮。
  menu.addEventListener("click", (event) => {
    if (!event.target.closest('[role="menuitem"]:enabled')) return;
    close();
    trigger.focus({ preventScroll: true });
  }, true);
  function outside(event) {
    if (detach && !trigger.contains(event.target) && !menu.contains(event.target)) close();
  }
  document.addEventListener("click", outside, true);
  document.addEventListener("focusin", outside);
  window.addEventListener("resize", () => {
    if (menu.contains(document.activeElement)) trigger.focus({ preventScroll: true });
    close();
  });
  window.addEventListener("blur", close);
  document.getElementById("btn-editor-history").addEventListener("click", () => {
    const history = HOME_VIEWS.find((view) => view.key === "history");
    openAppPage(history.href).catch(() => toast("未能打开推送记录", { tone: "error" }));
  });
}

// 原生输入框失焦会保留选区。富文本选区与弹窗共用 Selection，只在原来的节点仍在时恢复。
function rememberRichSelection() {
  const rich = document.activeElement;
  if (rich?.id !== "wysiwyg") return;
  const selection = window.getSelection();
  if (!selection?.rangeCount || !rich.contains(selection.anchorNode) || !rich.contains(selection.focusNode)) return;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  return () => {
    if (document.activeElement !== rich || !rich.contains(anchorNode) || !rich.contains(focusNode)) return;
    if (anchorOffset > (anchorNode.length ?? anchorNode.childNodes.length) ||
        focusOffset > (focusNode.length ?? focusNode.childNodes.length)) return;
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  };
}

/** readDraft 只返回当前稿件的编号、标题和时间。首次输入时，编号由编辑器自己的保存逻辑生成。 */
export function initEditorActions({ entry, readDraft, flush, pending, beforeOpen }) {
  initTools(beforeOpen);
  const button = document.getElementById("btn-add-plan");
  button.addEventListener("mousedown", (event) => {
    if (event.button === 0 && document.activeElement?.matches("#title-input, #body-input, #md-input, #wysiwyg")) {
      event.preventDefault(); // 鼠标打开时让 openModal 记住编辑位置，键盘打开时仍回到按钮。
    }
  });
  button.addEventListener("click", async () => {
    if (button.hasAttribute("aria-busy") || modalOpen()) return;
    beforeOpen?.();
    button.setAttribute("aria-busy", "true");
    try {
      const start = readDraft();
      if (!start) return toast(entry === "video" ? "先选择一个视频" : "先写点内容，再加入计划");
      const [history] = await Promise.all([loadPushHistory(), flush()]);
      if (modalOpen()) return;
      const draft = readDraft();
      if (!draft || ((start.id || entry === "video") && start.id !== draft.id)) return toast("当前稿件已更换，请重新加入计划");
      if (pending() || (!draft.id && entry !== "video")) return toast("稿件还没有保存好，请稍后重试");

      // planSources 同时把关旧版无编号的视频，只预填文字，不把草稿槽当成文件编号。
      const title = draft.title.slice(0, PLAN_LIMITS.title);
      const sources = planSources([{ ...draft, title, entry, source: "local" }]);
      const row = sources.values().next().value;
      const initial = { title, kind: row?.kind || "video", source: row?.source || null };
      const restore = rememberRichSelection();
      const saved = await editContentItem({ group: "schedules", day: localDay(Date.now()), sources, history, initial });
      restore?.();
      if (saved) toast("已加入内容计划", { tone: "success" });
    } catch (err) {
      toast(err.message || "未能加入内容计划，请重试", { tone: "error" });
    } finally {
      button.removeAttribute("aria-busy");
    }
  });
}
