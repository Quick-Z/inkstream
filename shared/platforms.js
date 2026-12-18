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
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    full: "TikTok",
    tone: { bg: "rgba(254, 44, 85, 0.1)", ink: "#c8143e", text: "TT" },
    // vm. / vt.tiktok.com 是 App 分享短链，www.tiktok.com/t/<码> 是网页分享短链
    hosts: ["www.tiktok.com", "tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"]
  },
  weibo: {
    id: "weibo",
    label: "微博",
    full: "新浪微博",
    tone: { bg: "rgba(230, 22, 45, 0.1)", ink: "#b3121f", text: "博" },
    // m.weibo.cn 是手机版
    hosts: ["weibo.com", "www.weibo.com", "m.weibo.cn", "weibo.cn"]
  },
  zhihu: {
    id: "zhihu",
    label: "知乎",
    full: "知乎",
    tone: { bg: "rgba(23, 114, 246, 0.1)", ink: "#0d5bc6", text: "知" },
    // 回答、专栏文章、想法
    hosts: ["www.zhihu.com", "zhihu.com", "zhuanlan.zhihu.com"]
  },
  feishu: {
    id: "feishu",
    label: "飞书",
    full: "飞书文档",
    tone: { bg: "rgba(51, 112, 255, 0.1)", ink: "#245bdb", text: "飞" },
    // 企业子域名 <tenant>.feishu.cn；新版云文档 /wiki/、/docx/，旧版 /docs/
    hosts: [/* @dev-only */ "feishu.cn" /* @end-dev-only */]
  },
  kuaishou: {
    id: "kuaishou",
    label: "快手",
    full: "快手",
    tone: { bg: "rgba(255, 80, 0, 0.1)", ink: "#c23d00", text: "快" },
    // v.kuaishou.com 是 App 分享短链
    hosts: ["www.kuaishou.com", "kuaishou.com", "v.kuaishou.com"]
  },
  bilibili: {
    id: "bilibili",
    label: "B 站",
    full: "哔哩哔哩",
    tone: { bg: "rgba(251, 114, 153, 0.12)", ink: "#c2185b", text: "B" },
    // b23.tv 是分享短链；t.bilibili.com 是动态
    hosts: ["www.bilibili.com", "bilibili.com", "m.bilibili.com", "t.bilibili.com", "b23.tv"]
  },
  toutiao: {
    id: "toutiao",
    label: "头条",
    full: "今日头条",
    tone: { bg: "rgba(240, 65, 66, 0.1)", ink: "#b8282a", text: "头" },
    // 文章和微头条
    hosts: ["www.toutiao.com", "toutiao.com", "m.toutiao.com"]
  },
  douban: {
    id: "douban",
    label: "豆瓣",
    full: "豆瓣",
    tone: { bg: "rgba(0, 114, 41, 0.1)", ink: "#0b6b2c", text: "豆" },
    // 日记、影评 / 书评、广播
    hosts: ["www.douban.com", "douban.com", "movie.douban.com", "book.douban.com", "music.douban.com", "m.douban.com"]
  },
  threads: {
    id: "threads",
    label: "Threads",
    full: "Threads",
    tone: { bg: "rgba(15, 20, 25, 0.08)", ink: "#0f1419", text: "@" },
    // 2025 年起主域名换成 threads.com，旧的 threads.net 仍能打开
    hosts: ["www.threads.net", "threads.net", "www.threads.com", "threads.com"]
  },
  pinterest: {
    id: "pinterest",
    label: "Pinterest",
    full: "Pinterest",
    tone: { bg: "rgba(230, 0, 35, 0.1)", ink: "#b3001b", text: "P" },
    // 各国的 xx.pinterest.com 也算；pin.it 是分享短链
    hosts: ["www.pinterest.com", "pinterest.com", "pin.it"]
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    full: "YouTube",
    tone: { bg: "rgba(255, 0, 0, 0.1)", ink: "#b30000", text: "YT" },
    // 采集只在开发者版里有（商店版打包时去掉，hosts 变空 = 不认 YouTube 链接）；视频发布用的是 youtube_video，不受影响
    hosts: [/* @dev-only */ "www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be" /* @end-dev-only */]
  },
  bluesky: {
    id: "bluesky",
    label: "Bluesky",
    full: "Bluesky",
    tone: { bg: "rgba(16, 131, 254, 0.1)", ink: "#0a62c4", text: "bs" },
    // 帖子数据走公开接口
    hosts: ["bsky.app"]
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
  const bare = raw.match(
    /(?:^|\s)((?:[a-z0-9-]+\.)*(?:weixin\.qq\.com|xiaohongshu\.com|xhslink\.com|instagram\.com|twitter\.com|x\.com|facebook\.com|reddit\.com|douyin\.com|iesdouyin\.com|tiktok\.com|weibo\.com|weibo\.cn|zhihu\.com|feishu\.cn|kuaishou\.com|bilibili\.com|b23\.tv|toutiao\.com|douban\.com|threads\.net|threads\.com|pinterest\.com|pin\.it|youtube\.com|youtu\.be|bsky\.app)\/[^\s"'<>（）【】[\]，。；：！？、…]+)/i
  );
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
