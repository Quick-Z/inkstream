/**
 * 墨川 — 首页与工具栏入口的唯一定义
 *
 * 首页卡片、工具栏弹窗都从这里取图标和名称：
 * 同一个去处，图形、叫法、字号必须是同一套，别在页面里另抄一份。
 *
 * 图标统一 24 网格、stroke 1.6、圆角端点，视觉重量才一致。
 */

/** 卡片右上/标题行末尾那个箭头，两处共用 */
const ARROW = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13"/><path d="m12.5 5.5 6.5 6.5-6.5 6.5"/></svg>`;

/** 列表行尾的删除垃圾桶：采集库、长文、图文三处列表共用同一个图形 */
export const TRASH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M6.1 7l.6 11.6A2 2 0 0 0 8.7 20.5h6.6a2 2 0 0 0 2-1.9L17.9 7"/><path d="M9.6 7V5.4A1.2 1.2 0 0 1 10.8 4.2h2.4a1.2 1.2 0 0 1 1.2 1.2V7"/><path d="M10 10.9v6.1"/><path d="M14 10.9v6.1"/></svg>`;

export const ENTRY_ICONS = {
  // 采集库：箭头落进托盘 —— 从网页收进库里
  collect: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.6v8.9"/><path d="m8.3 8.8 3.7 3.7 3.7-3.7"/><path d="M4.4 14.2v3a2.4 2.4 0 0 0 2.4 2.4h10.4a2.4 2.4 0 0 0 2.4-2.4v-3"/></svg>`,
  // 长文：折角文稿加两行正文
  long: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6.4 3.4h6.4l4.8 4.8v12.4H6.4z"/><path d="M12.8 3.4v4.8h4.8"/><path d="M9.2 12.6h5.6"/><path d="M9.2 16h5.6"/></svg>`,
  // 图文：画框里一张图
  photo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.4" y="4.9" width="17.2" height="14.2" rx="2.4"/><circle cx="8.9" cy="9.9" r="1.7"/><path d="M4.4 17.5l4.1-3.8a1.7 1.7 0 0 1 2.2 0l3 2.8 1.9-1.7a1.7 1.7 0 0 1 2.2 0l2.1 2"/></svg>`,
  // 视频：画框里一个播放三角
  video: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.4" y="4.9" width="17.2" height="14.2" rx="2.4"/><path d="M10.2 9.2v5.6l4.6-2.8z"/></svg>`
};

/**
 * href  —— 首页直接跳这个地址
 * fresh —— 弹窗里点它是「新开一篇」，要带 ?new=1
 * freshLabel —— 弹窗里的名字（UI-35）：同名的「长文 / 图文」一处新建、一处打开上次，弹窗这边写成动作
 * note  —— 卡片第一行：这个入口干什么
 * plats —— 卡片最下一行：去哪些平台。写平台 id（图形见 shared/brand-icons.js，
 *          名字见 shared/accounts.js），由 platformIcon() 画成官方图标，
 *          不再写平台名文字，一排放得下
 */
export const ENTRIES = [
  {
    key: "collect",
    label: "素材库",
    note: "贴链接采集",
    plats: ["wechat", "xhs", "instagram", "x", "facebook", "reddit" /* @dev-only */, "feishu" /* @end-dev-only */],
    href: "collect.html",
    /* @dev-only */
    // 卡片右上角再挂一个小入口（首页用）
    extra: { label: "批量采集", href: "batch.html" },
    /* @end-dev-only */
    fresh: false
  },
  {
    key: "long",
    label: "长文",
    note: "Markdown 排版",
    // 与 app/app.js 里长文页的推送目标一一对应（小红书写长文用小红书的图标）
    plats: [
      "wechat",
      "juejin",
      "segmentfault",
      "csdn",
      "cnblogs",
      "cto51",
      "zhihu",
      "toutiao",
      "smzdm",
      "xhs",
      "reddit",
      "watcha"
    ],
    href: "editor.html",
    fresh: true,
    freshLabel: "写长文"
  },
  {
    key: "photo",
    label: "图文",
    note: "图配文",
    plats: ["xhs", "wechat", "juejin", "instagram", "x", "facebook", "reddit", "watcha"],
    href: "photo.html",
    fresh: true,
    freshLabel: "发图文"
  },
  {
    key: "video",
    label: "视频",
    note: "传视频",
    plats: ["xhs", "wechat", "douyin", "tiktok", "instagram", "youtube"],
    href: "video.html",
    fresh: false,
    freshLabel: "发视频"
  }
];

export function arrowIcon() {
  return ARROW;
}
