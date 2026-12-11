/**
 * 墨川 — 编辑区里墨川私有语法的交互入口（P1-4 / P1-5 / P1-8 / P1-9）
 *
 * 长文编辑器（app.js 和从它拆出的 rich-commands.js / rich-markdown.js / slash-bubble.js）只 import 这一个模块：
 *   initEditorSyntax(hooks)  一次接上提示框类型选择器（callout.js）、待办点击勾选（todo.js）、图片工具条（image-tools.js）
 *   其余导出是转换块、回车续行、高亮按钮要用的小工具。
 *
 * hooks：{ root, commitHistory, syncFromRich, applyTagStyle, placeCaretEnd, toast, addImageFiles, isRich }
 * 语法本身（解析、降级）在 shared/md-syntax.js；序列化在 richtext.js；样式在 themes.js；推送渲染在 pipeline.js。
 */

import { initCallout, makeCallout, setCallout, clearCallout, calloutMarkerType, closeCalloutPicker } from "./callout.js";
import { initTodoToggle, toggleTodo, sourceListContinuation } from "./todo.js";
import { initImageTools, hideBar as hideImageTools, clearImageSelection, openCaption, setImageCaption } from "./image-tools.js";
import { closestTag } from "./inline-ops.js";

export {
  makeCallout,
  setCallout,
  clearCallout,
  calloutMarkerType,
  closeCalloutPicker,
  toggleTodo,
  sourceListContinuation,
  hideImageTools,
  clearImageSelection,
  openCaption,
  setImageCaption
};

/** 选区两头都在 <mark> 里：浮条上的荧光笔按钮亮起（再点一下取消） */
export function highlightActive(range, root) {
  if (!range || !root || !root.contains(range.startContainer)) return false;
  return !!closestTag(range.startContainer, ["MARK"], root) && !!closestTag(range.endContainer, ["MARK"], root);
}

/** 浮条上的荧光笔按钮（P1-5） */
export const HIGHLIGHT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>';

export function initEditorSyntax(hooks = {}) {
  initCallout(hooks);
  initTodoToggle(hooks);
  initImageTools(hooks);
}
