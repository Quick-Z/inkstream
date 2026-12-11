/** 墨川 — 可采集的平台定义（界面与采集器共用一份） */

export const PLATFORMS = {
  wechat: {
    id: "wechat",
    label: "公众号",
    full: "微信公众号",
    tone: { bg: "rgba(7, 193, 96, 0.13)", ink: "#0f7a45", text: "微" },
    hosts: ["mp.weixin.qq.com"]
  },
  xhs: {
    id: "xhs",
    label: "小红书",
    full: "小红书",
    tone: { bg: "rgba(255, 36, 66, 0.11)", ink: "#b3172f", text: "小" },
    hosts: ["www.xiaohongshu.com", "xiaohongshu.com", "xhslink.com", "www.xhslink.com"]
  },
  instagram: {
    id: "instagram",
    label: "Instagram",
    full: "Instagram",
    tone: { bg: "rgba(225, 48, 108, 0.12)", ink: "#a82a58", text: "IG" },
    hosts: ["www.instagram.com", "instagram.com"]
  },
  x: {
    id: "x",
    label: "X",
    full: "X（Twitter）",
    tone: { bg: "rgba(15, 20, 25, 0.08)", ink: "#0f1419", text: "X" },
    hosts: ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]
  },
  facebook: {
    id: "facebook",
    label: "Facebook",
    full: "Facebook",
    tone: { bg: "rgba(24, 119, 242, 0.12)", ink: "#0f5bbd", text: "f" },
    hosts: ["www.facebook.com", "facebook.com", "m.facebook.com", "web.facebook.com"]
  },
  reddit: {
    id: "reddit",
    label: "Reddit",
    full: "Reddit",
    tone: { bg: "rgba(255, 69, 0, 0.12)", ink: "#b23a00", text: "R" },
    hosts: ["reddit.com", "www.reddit.com", "old.reddit.com"]
  },
  douyin: {
    id: "douyin",
    label: "抖音",
    full: "抖音",
    tone: { bg: "rgba(22, 24, 35, 0.08)", ink: "#161823", text: "抖" },
    // v.douyin.com 是 App 分享出来的短链，打开后跳到 www.douyin.com/video/<id>；iesdouyin.com 是手机分享页
    hosts: ["www.douyin.com", "douyin.com", "v.douyin.com", "www.iesdouyin.com", "iesdouyin.com"]
  }
};

export const PLATFORM_LIST = Object.values(PLATFORMS);

/** 分享文案里的链接常常黏着中文标点，截断后再去掉句尾符号 */
function trimUrlTail(url) {
  return String(url || "").replace(/[.,;:!?)\]】》。，、；：！？…"']+$/g, "");
}

/** 从用户粘贴的内容里抠出链接（允许带说明文字或分享口令） */
export function extractUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  const hit = raw.match(/https?:\/\/[^\s"'<>（）【】[\]，。；：！？、…]+/i);
  if (hit) return trimUrlTail(hit[0]);
  // 没有协议头时补一个，例如 www.xiaohongshu.com/explore/xxx
  const bare = raw.match(/(?:^|\s)((?:www\.)?(?:mp\.weixin\.qq\.com|xiaohongshu\.com|xhslink\.com|instagram\.com|twitter\.com|x\.com|facebook\.com|reddit\.com|douyin\.com|v\.douyin\.com|iesdouyin\.com)\/[^\s"'<>（）【】[\]，。；：！？、…]+)/i);
  return bare ? trimUrlTail("https://" + bare[1]) : "";
}

export function platformOf(url) {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch (e) {
    return null;
  }
  return PLATFORM_LIST.find((p) => p.hosts.some((h) => host === h || host.endsWith("." + h))) || null;
}

export function platformById(id) {
  return PLATFORMS[id] || null;
}
