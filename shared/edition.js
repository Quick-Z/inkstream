/**
 * 墨川 — 当前是哪个版本（开发者版 / 商店版）
 *
 * 源码直接加载、npm run pack:dev 打出来的都是开发者版；
 * npm run pack:store 打包时下面那行「开发者版标记」会被删掉，这里就变成商店版（见 docs/打包规范.md）。
 * 只用来决定「界面上显示什么、要不要联网检查更新」；商店版不能有的功能代码直接用标记删掉，不靠这个开关藏。
 */

let edition = "store";
/* @dev-only */ edition = "dev"; /* @end-dev-only */

export const EDITION = edition;
export const IS_STORE = edition === "store";

/** 页面里写了 data-store-only 的元素：商店版才显示（开发者版保持 hidden） */
export function revealStoreOnly(root = document) {
  if (!IS_STORE || !root) return;
  root.querySelectorAll("[data-store-only]").forEach((el) => {
    el.hidden = false;
  });
}
