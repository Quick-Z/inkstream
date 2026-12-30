/**
 * 墨川 — 自动发布开关
 *
 * 默认全部关闭。只有用户在设置 →「自动发布」里单独打开某个平台，
 * 推送时才会在填好内容后继续点这个平台的发布按钮；没打开的平台仍然只存草稿。
 *
 * 公众号 / 公众号贴图发布要扫码，无法通过页面脚本完成，不在这里列出。
 */

export const AUTO_PUBLISH_KEY = "inkstream:auto-publish";

/** 可以直接在网页里点发布的平台；公众号相关入口不在此列 */
export const AUTO_PUBLISH_PLATFORMS = [
  { id: "juejin", name: "稀土掘金", desc: "长文填好后自动点「发布」" },
  { id: "juejin_pin", name: "掘金沸点", desc: "图文填好后自动点「发布」，与掘金长文分开设置" },
  { id: "segmentfault", name: "思否", desc: "填好后自动点「提交」" },
  { id: "csdn", name: "CSDN", desc: "填好后自动点「发布文章」" },
  { id: "cnblogs", name: "博客园", desc: "填好后自动点「发布」" },
  { id: "cto51", name: "51CTO", desc: "填好后自动点「发布」" },
  { id: "zhihu", name: "知乎", desc: "填好后自动点「发布」" },
  { id: "toutiao", name: "头条号", desc: "填好后自动走「预览并发布」" },
  { id: "smzdm", name: "什么值得买", desc: "填好后自动点「发布」" },
  { id: "xhs_article", name: "小红书写长文", desc: "填好后自动点「发布」" },
  { id: "xhs", name: "小红书", desc: "填好后自动点「发布」" },
  { id: "instagram", name: "Instagram", desc: "配文填好后自动点「分享」" },
  { id: "x", name: "X", desc: "文字和图片填好后自动点「发帖」" },
  { id: "facebook", name: "Facebook", desc: "内容和图片填好后自动点「发布」" },
  { id: "reddit", name: "Reddit", desc: "标题和正文填好后自动点「发帖」" },
  { id: "watcha", name: "观猹", desc: "图文、长文填好后自动点编辑器内的「发布」" }
];

const IDS = new Set(AUTO_PUBLISH_PLATFORMS.map((p) => p.id));

export function isAutoPublishPlatform(id) {
  return IDS.has(id);
}

export function autoPublishPlatform(id) {
  return AUTO_PUBLISH_PLATFORMS.find((p) => p.id === id) || null;
}

/** 读整份开关：{ [platformId]: true }。读不到按全关处理 */
export async function loadAutoPublishMap() {
  try {
    const stored = await chrome.storage.local.get(AUTO_PUBLISH_KEY);
    const map = stored && stored[AUTO_PUBLISH_KEY];
    if (!map || typeof map !== "object") return {};
    const out = {};
    for (const id of IDS) {
      if (map[id] === true) out[id] = true;
    }
    return out;
  } catch (e) {
    return {};
  }
}

export async function saveAutoPublishMap(map) {
  const out = {};
  for (const id of IDS) {
    if (map && map[id] === true) out[id] = true;
  }
  await chrome.storage.local.set({ [AUTO_PUBLISH_KEY]: out });
  return out;
}

export function autoPublishOn(map, id) {
  return !!(map && map[id] === true && isAutoPublishPlatform(id));
}
