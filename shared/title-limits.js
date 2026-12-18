/**
 * 墨川 — 各平台标题字数上限（推送面板显示「标题 n/上限」用）
 *
 * 来源：
 *   - 「取自适配器」= content/adapter.js 里填标题时的 slice 值（2026-11 逐个核对）；
 *     适配器的 slice 保留作兜底，这里只负责在推送前提醒和让用户填短标题。
 *   - 「2026-11 实测」= 在平台编辑器里实际试过。
 * null = 没有标题栏或不限（Instagram / X / Facebook 的标题会并进正文第一行；Reddit 有独立的标题栏）。
 *
 * 平台改了上限时，这里和 adapter.js 对应的 slice 一起改。
 */

export const TITLE_LIMITS_CHECKED_AT = "2026-11";

export const TITLE_LIMITS = {
  /* ---- 长文 ---- */
  wechat: 64, // 取自适配器 slice(0, 64)
  juejin: 100, // 取自适配器 slice(0, 100)
  segmentfault: 100, // 取自适配器 slice(0, 100)
  csdn: 100, // 取自适配器 slice(0, 100)
  cnblogs: 100, // 取自适配器 slice(0, 100)
  cto51: 100, // 取自适配器 fillRichOneShot 默认 maxTitle 100
  zhihu: 100, // 取自适配器 slice(0, 100)
  toutiao: 30, // 取自适配器 slice(0, 30)
  smzdm: 100, // 取自适配器 fillRich 默认 maxTitle 100
  xhs_article: 64, // 2026-11 实测：长文标题 textarea 上限 64（适配器 slice(0, 64)）
  watcha: 32, // 2026-12 实测：观猹标题框按 32 字限（后端校验 64）

  /* ---- 图文 ---- */
  wechat_photo: 20, // 2026-12 实测：贴图标题框计数 n/20（适配器 slice 同值）
  xhs: 20, // 取自适配器 slice(0, 20)，与平台图文标题上限一致
  juejin_pin: null, // 标题和正文合计 1000 字
  instagram: null, // 没有标题栏
  x: null, // 没有标题栏
  facebook: null, // 没有标题栏
  reddit: 300 // 2026-12 实测：标题框 maxlength=300
};

/** 没有标题栏的平台：标题会并进正文第一行 */
export const NO_TITLE_FIELD = new Set(["juejin_pin", "instagram", "x", "facebook"]);

/** 每个上限的出处，界面上 hover 时可以显示 */
export const TITLE_LIMIT_SOURCE = {
  xhs_article: "2026-11 实测",
  wechat_photo: "2026-12 实测",
  reddit: "2026-12 实测",
  watcha: "2026-12 实测"
};

/** 平台标题上限；查不到或不限时返回 null */
export function titleLimit(platformId) {
  const v = TITLE_LIMITS[platformId];
  return typeof v === "number" && v > 0 ? v : null;
}

export function titleLimitSource(platformId) {
  if (titleLimit(platformId) == null) return "";
  return TITLE_LIMIT_SOURCE[platformId] || "取自适配器";
}

/** 按「字」计数（emoji、生僻字算一个），与图文页的 titleCount 口径一致 */
export function titleLength(text) {
  return [...String(text || "")].length;
}

/** 标题在这个平台会不会被截断 */
export function titleOver(platformId, text) {
  const limit = titleLimit(platformId);
  return limit != null && titleLength(text) > limit;
}
