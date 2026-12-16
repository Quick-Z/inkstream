/**
 * 墨川 — 本地导流扫描
 *
 * 小红书、公众号对「站外导流」很敏感：网址、域名、微信号、二维码字样、
 * 别的平台名、「关注我 / 私信 / 阅读原文」这类引导词，都可能让笔记被限流。
 * 这里只做提示，不拦截、不联网，纯函数，不依赖 DOM（后台和页面都能 import）。
 *
 *   scanDrainage(text) → [{ kind, match, index }]，按 index 升序，互不重叠
 *   kind ∈ "url" | "domain" | "wechat-id" | "qrcode" | "platform" | "cta"
 */

export const DRAINAGE_LABEL = {
  url: "网址",
  domain: "域名 / 邮箱",
  "wechat-id": "疑似微信号 / 手机号",
  qrcode: "二维码 / 扫码字样",
  platform: "其他平台名",
  cta: "引导词"
};

/** 网址替换的统一说法（卡片、公众号外链转引用等都用这一句） */
export const LINK_PLACEHOLDER = "（链接见原文）";

/* ------------------------------------------------------------------ */
/* 规则                                                                */
/* ------------------------------------------------------------------ */

// 网址：协议开头或 www. 开头，遇到空白、中文、全角标点、引号、尖括号就停
const URL_RE = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"'`，。；：！？、（）【】《》「」『』\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+/gi;

// 裸域名：只认常见顶级域，避开 index.js、README.md、run.sh、lib.so 这类文件名
const TLDS = [
  "com",
  "cn",
  "net",
  "org",
  "io",
  "dev",
  "me",
  "co",
  "ai",
  "xyz",
  "top",
  "site",
  "info",
  "cc",
  "tv",
  "link",
  "blog",
  "tech",
  "gg",
  "ly",
  "fm",
  "im",
  "pub",
  "club",
  "wiki",
  "vip",
  "ink",
  "biz",
  "online",
  "store",
  "shop",
  "work",
  "life",
  "fun",
  "icu",
  "ltd",
  "group",
  "cloud",
  "live",
  "news",
  "hk",
  "tw",
  "jp",
  "us",
  "uk"
];
const DOMAIN_RE = new RegExp(
  "(?<![\\w@./-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:" +
    TLDS.join("|") +
    ")(?![a-z0-9-])(?:\\/[^\\s<>\"'`，。；：！？、（）【】《》「」『』\\u4e00-\\u9fff]*)?",
  "gi"
);

// 微信号：中文关键词后面可以直接跟号；英文缩写（vx / wx / wechat）要隔一个冒号或空格，免得把 wxWidgets 当成微信号
const WECHAT_ID_RE = new RegExp(
  "(?:" +
    "(?:微信|威信|薇信|徽信|微x|微X|[vV]信|[vV]❤|加[vV]|➕[vV])(?:号|ID|id)?\\s*[:：]?\\s*" +
    "|(?<![A-Za-z0-9])(?:vx|VX|Vx|vX|wx|WX|Wx|wechat|WeChat|Wechat|weixin|Weixin|WEIXIN)(?:号|ID|id)?\\s*[:：\\s]\\s*" +
    ")" +
    "[a-zA-Z][-_a-zA-Z0-9]{5,19}(?![-_a-zA-Z0-9])" +
    "|(?:微信|[vV]信|vx|VX|wx|WX)(?:号)?\\s*[:：]?\\s*1[3-9]\\d{9}(?!\\d)",
  "g"
);

// 邮箱：归到「域名 / 邮箱」一类
const EMAIL_RE = /[\w.+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}(?![a-z0-9-])/gi;

// 单独出现的手机号也算（微信号常常就是手机号）
const PHONE_RE = /(?<![\d.])1[3-9]\d{9}(?![\d.])/g;

const QRCODE_RE = /二维码|扫码|扫一扫|扫描.{0,3}码|长按识别|长按图片|识别图中|QR\s?code|qrcode/gi;

// 平台名：长的放前面，正则会先试长的（「微信公众号」整体算一处，而不是「微信」+「公众号」）
const PLATFORM_NAMES = [
  "微信公众号",
  "公众号",
  "服务号",
  "订阅号",
  "视频号",
  "企业微信",
  "微信群",
  "朋友圈",
  "微信",
  "小红书",
  "抖音",
  "快手",
  "哔哩哔哩",
  "微博",
  "知乎",
  "今日头条",
  "头条号",
  "西瓜视频",
  "豆瓣",
  "淘宝",
  "天猫",
  "闲鱼",
  "拼多多",
  "京东",
  "得物",
  "知识星球",
  "钉钉群",
  /* @dev-only */ "飞书群", /* @end-dev-only */
  "电报群",
  "油管",
  "推特",
  "脸书"
];
// 前面紧贴英文字母时不算（web站点、PQQ 之类）
const PLATFORM_LEFT_BOUNDED = ["B站", "b站", "QQ群", "qq群", "QQ"];
const PLATFORM_LATIN = ["bilibili", "Bilibili", "Weibo", "Douyin", "TikTok", "Tiktok", "YouTube", "Youtube", "Telegram", "Discord", "Instagram", "Twitter", "Facebook"];
const PLATFORM_RE = new RegExp(
  PLATFORM_NAMES.map(escapeRe).join("|") +
    "|(?<![A-Za-z])(?:" +
    PLATFORM_LEFT_BOUNDED.map(escapeRe).join("|") +
    ")" +
    "|(?<![A-Za-z])(?:" +
    PLATFORM_LATIN.map(escapeRe).join("|") +
    ")(?![A-Za-z])",
  "g"
);

// 引导词
const CTA_WORDS = [
  "阅读原文",
  "点击原文",
  "原文链接",
  "戳原文",
  "关注公众号",
  "关注我",
  "关注一下",
  "点个关注",
  "点关注",
  "求关注",
  "加关注",
  "私信我",
  "私信",
  "私我",
  "滴滴我",
  "进群",
  "拉你进群",
  "评论区留言",
  "评论区回复",
  "后台回复",
  "回复关键词",
  "回复关键字",
  "戳链接",
  "点击链接",
  "链接在评论区",
  "主页领取",
  "主页有",
  "见主页",
  "看主页",
  "免费领",
  "领取资料",
  "全网同名",
  "同名公众号",
  "找我领"
];
const CTA_RE = new RegExp(
  CTA_WORDS.sort((a, b) => b.length - a.length)
    .map(escapeRe)
    .join("|") +
    // 「参加我们」「增加微服务」「追加群组」不算
    "|(?<![参增追附施叠添])加(?:我|微|群)" +
    "|评论区?扣(?:\\s?\\d+)?|扣\\s?1(?!\\d)|回复\\s?[「“\"'][^」”\"'\\n]{1,12}[」”\"']",
  "g"
);

/** 顺序就是优先级：前面的命中会占住位置，后面的不再重复报 */
const RULES = [
  ["url", URL_RE],
  ["wechat-id", WECHAT_ID_RE],
  ["domain", EMAIL_RE],
  ["domain", DOMAIN_RE],
  ["wechat-id", PHONE_RE],
  ["qrcode", QRCODE_RE],
  ["cta", CTA_RE],
  ["platform", PLATFORM_RE]
];

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 网址结尾常带的英文标点不算网址本身（"见 https://a.com/x." 里的句点） */
function trimUrlTail(text) {
  let out = text;
  for (;;) {
    const last = out[out.length - 1];
    if (!last) return out;
    if (/[.,;:!?'"]/.test(last)) {
      out = out.slice(0, -1);
      continue;
    }
    // 右括号只有在没有配对左括号时才去掉（维基百科式 URL 里的括号要留着）
    if (last === ")" || last === "]") {
      const open = last === ")" ? "(" : "[";
      const opens = out.split(open).length - 1;
      const closes = out.split(last).length - 1;
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    return out;
  }
}

/* ------------------------------------------------------------------ */
/* 扫描                                                                */
/* ------------------------------------------------------------------ */

/**
 * @param {string} text
 * @returns {Array<{kind: string, match: string, index: number}>}
 */
export function scanDrainage(text) {
  const src = String(text || "");
  if (!src.trim()) return [];
  const taken = [];
  const hits = [];

  const overlaps = (start, end) => taken.some(([s, e]) => start < e && end > s);

  for (const [kind, re] of RULES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) {
      let match = m[0];
      if (!match) {
        re.lastIndex += 1;
        continue;
      }
      if (kind === "url" || kind === "domain") match = trimUrlTail(match);
      // 「wechat-id」整段都算（关键词 + 号），用户删除时一起删掉
      const start = m.index;
      const end = start + match.length;
      if (!match.trim() || overlaps(start, end)) continue;
      taken.push([start, end]);
      hits.push({ kind, match, index: start });
    }
  }

  return hits.sort((a, b) => a.index - b.index);
}

/** 只要有一处就返回 true（不关心具体位置时用） */
export function hasDrainage(text) {
  return scanDrainage(text).length > 0;
}

/** 署名、角标这类短文本：除了导流词，还要把「@」也算上 */
export function scanSignature(text) {
  const src = String(text || "");
  const hits = scanDrainage(src);
  const at = /[@＠]/g;
  let m;
  while ((m = at.exec(src))) {
    const index = m.index;
    if (hits.some((h) => index >= h.index && index < h.index + h.match.length)) continue;
    hits.push({ kind: "platform", match: m[0], index });
  }
  return hits.sort((a, b) => a.index - b.index);
}
