/**
 * 墨川 — 线性小图标（UI-8，规范见 docs/UI-SPEC.md §2）
 *
 * 和侧栏、设置导航的图标同一种画法：24 视框、线宽 1.7、圆头圆角、跟随文字颜色（currentColor）。
 * 关闭键一律用这里的 X，不再写文字「×」；设置页「备份 / 清理」行首也用这里的图标，不再用衬线汉字方块。
 *
 * 用法：
 *   import { ICON, icon, mountIcons } from "./icons.js";
 *   btn.innerHTML = ICON.close;                       // 16px 的 SVG 字符串
 *   row.innerHTML = icon("article", 20);              // 指定尺寸（CSS 里写了宽高时以 CSS 为准）
 *   mountIcons(document);                             // 把页面上 [data-icon="close"] 这类占位填成 SVG
 *
 * 只是装饰：SVG 一律 aria-hidden，按钮的可读名字写在按钮的 aria-label / title 上。
 */

/** 各图标的路径（只放 <svg> 里面的部分） */
const PATHS = {
  home: '<path d="m3 10 9-7 9 7v10H15v-7H9v7H3z"/>',
  enter: '<path d="M20 5v7a2 2 0 0 1-2 2H4m5-5-5 5 5 5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.75"/><path d="m16 16 5 5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  // 关闭：两条对角线
  close: '<path d="M6.5 6.5l11 11"/><path d="M17.5 6.5l-11 11"/>',
  // 勾：当前项、完成
  check: '<path d="m5 12.6 4.4 4.4L19 7.4"/>',
  // 更多：三个点（实心小圆，线宽不影响）
  more:
    '<circle cx="5.5" cy="12" r="1.35" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.35" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.35" fill="currentColor" stroke="none"/>',
  // 外链：方框 + 右上箭头
  external:
    '<path d="M13.5 4.5h6v6"/><path d="M19.5 4.5 11 13"/><path d="M18 14v3.5a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2H10"/>',
  calendar: '<rect x="3.5" y="5.5" width="17" height="15" rx="2.5"/><path d="M7.5 3v5M16.5 3v5M4 10.5h16M8 15h3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l3.5 2"/>',
  topics: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.3 1.5 1.3 2.4h5c0-.9.6-1.8 1.3-2.4A6 6 0 0 0 12 3Z"/>',
  // 备份（导出）：收纳盒 + 向下箭头——和设置导航「备份与恢复」同一个图形
  backup:
    '<path d="M4.5 8.5h15v10a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2z"/><path d="M3.5 4.5h17v4h-17z"/><path d="M12 11.5v6"/><path d="m9.5 15 2.5 2.5 2.5-2.5"/>',
  // 恢复（导入）：同一个收纳盒，箭头朝上
  restore:
    '<path d="M4.5 8.5h15v10a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2z"/><path d="M3.5 4.5h17v4h-17z"/><path d="M12 17.5v-6"/><path d="m9.5 14 2.5-2.5 2.5 2.5"/>',
  // 清理：垃圾桶——和设置导航「清理」同一个图形
  cleanup:
    '<path d="M4 7h16"/><path d="M9.5 7V5.4c0-.8.6-1.4 1.4-1.4h2.2c.8 0 1.4.6 1.4 1.4V7"/><path d="m6.5 7 .8 12.1c0 .8.7 1.4 1.5 1.4h6.4c.8 0 1.5-.6 1.5-1.4L17.5 7"/><path d="M10.2 11v6"/><path d="M13.8 11v6"/>',
  // 长文：折角文稿 + 两行正文（首页入口同款）
  article:
    '<path d="M6.4 3.4h6.4l4.8 4.8v12.4H6.4z"/><path d="M12.8 3.4v4.8h4.8"/><path d="M9.2 12.6h5.6"/><path d="M9.2 16h5.6"/>',
  // 图文：画框里一张图（首页入口同款）
  photo:
    '<rect x="3.4" y="4.9" width="17.2" height="14.2" rx="2.4"/><circle cx="8.9" cy="9.9" r="1.7"/><path d="M4.4 17.5l4.1-3.8a1.7 1.7 0 0 1 2.2 0l3 2.8 1.9-1.7a1.7 1.7 0 0 1 2.2 0l2.1 2"/>',
  // 采集库：箭头落进托盘（首页入口同款）
  collect:
    '<path d="M12 3.6v8.9"/><path d="m8.3 8.8 3.7 3.7 3.7-3.7"/><path d="M4.4 14.2v3a2.4 2.4 0 0 0 2.4 2.4h10.4a2.4 2.4 0 0 0 2.4-2.4v-3"/>',
  // 撤回 / 恢复默认：逆时针箭头
  reset: '<path d="M4.5 9.5A8 8 0 1 1 4 13.5"/><path d="M4.5 4.5v5h5"/>'
};

/**
 * 某个图标的 SVG 字符串。
 * @param {keyof typeof PATHS} name
 * @param {number} [size=16]  width / height 属性；外面 CSS 写了尺寸时以 CSS 为准
 * @returns {string} 不认识的名字返回空串
 */
export function icon(name, size = 16) {
  const body = PATHS[name];
  if (!body) return "";
  const n = Number(size) > 0 ? Number(size) : 16;
  return (
    `<svg viewBox="0 0 24 24" width="${n}" height="${n}" fill="none" stroke="currentColor" stroke-width="1.7" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`
  );
}

/** 现成的 16px 字符串：ICON.close、ICON.backup… */
export const ICON = Object.freeze(Object.fromEntries(Object.keys(PATHS).map((name) => [name, icon(name)])));

/** 认识的图标名字 */
export const ICON_NAMES = Object.freeze(Object.keys(PATHS));

/**
 * 把 root 里 [data-icon="名字"] 的占位换成对应的 SVG（可选 data-icon-size）。
 * 换过的会标上 data-icon-ready，重复调用不会重画；元素里原来的文字（比如兜底的「×」）会被替换掉。
 * @param {ParentNode} [root=document]
 */
export function mountIcons(root = document) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  root.querySelectorAll("[data-icon]:not([data-icon-ready])").forEach((el) => {
    const svg = icon(el.dataset.icon, el.dataset.iconSize || 16);
    if (!svg) return;
    el.innerHTML = svg;
    el.dataset.iconReady = "1";
  });
}
