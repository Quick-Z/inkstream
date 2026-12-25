/** 商店版仅接受帖子详情页和明确的站内分享短链。匹配路径及指定参数，不能从任意查询串里识别帖子。 */
import { platformOf } from "./platforms.js";

// 捕获的是帖子标识，落地页和请求页都能识别时必须一致。
const paths = {
  wechat: /^\/s\/([\w-]+)$/,
  xhs: /^\/(?:explore|discovery\/item)\/([a-z0-9]+)$/i,
  instagram: /^(?:\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)|\/share\/[\w-]+)$/,
  x: /^\/(?:[\w]+|i\/web)\/status\/(\d+)(?:\/(?:photo|video)\/\d+)?$/,
  facebook: /^(?:\/[\w.-]+){0,3}\/(?:posts|permalink|photos|videos|reel)\/(?:[^/]+\/)?([\w-]+)$/,
  reddit: /^\/(?:r\/[^/]+\/)?comments\/([a-z0-9]+)(?:\/[^/]+){0,2}$/i,
  douyin: /^\/(?:share\/)?(?:video|note|slides)\/(\d{8,})$/,
  tiktok: /^\/@[^/]+\/(?:video|photo)\/(\d{8,})$/,
  weibo: /^\/(?:\d+|detail|status)\/([A-Za-z0-9]{8,})$/,
  zhihu: /^\/(?:question\/\d+\/answer|answer|p|pin)\/(\d+)$/,
  kuaishou: /^\/(?:short-video|photo\/\d+)\/([\w-]+)$/,
  bilibili: /^\/(?:video\/(?:BV|av)|opus\/|read\/cv)([\w-]+)$/,
  toutiao: /^\/(?:article\/|w\/|group\/|item\/|a)(\d+)$/,
  douban: /^\/(?:note|review|(?:people\/[^/]+\/)?status)\/(\d+)$/,
  threads: /^\/(?:@[^/]+\/post|t)\/([\w-]+)$/,
  pinterest: /^\/pin\/(?:[^/?#]*--)?(\d+)$/,
  bluesky: /^\/profile\/([^/]+\/post\/[\w-]+)$/
};

// 只向当前选择的平台申请权限，不预先扩大安装时的主机范围。
const shareHosts = new Set(["xhslink.com", "www.xhslink.com", "b23.tv", "pin.it", "v.douyin.com", "v.kuaishou.com", "vm.tiktok.com", "vt.tiktok.com"]);
const destinations = {
  xhs: "www.xiaohongshu.com", bilibili: "www.bilibili.com", pinterest: "www.pinterest.com",
  douyin: "www.douyin.com", kuaishou: "www.kuaishou.com", tiktok: "www.tiktok.com",
  reddit: "www.reddit.com", toutiao: "www.toutiao.com", threads: "www.threads.com"
};
const mediaHosts = {
  wechat: ["qpic.cn"], xhs: ["xhscdn.com"], instagram: ["cdninstagram.com", "fbcdn.net"],
  facebook: ["fbcdn.net"], x: ["twimg.com"], reddit: ["redd.it", "redditmedia.com"],
  douyin: ["douyinpic.com", "douyinvod.com"], tiktok: ["tiktokcdn.com", "tiktokcdn-us.com", "tiktokv.com"],
  weibo: ["sinaimg.cn", "weibocdn.com"], zhihu: ["zhimg.com"], kuaishou: ["kwaicdn.com", "yximgs.com", "kwimgs.com"],
  bilibili: ["hdslb.com"], toutiao: ["toutiaoimg.com", "toutiaoimg.cn"], douban: ["doubanio.com"],
  threads: ["cdninstagram.com", "fbcdn.net"], pinterest: ["pinimg.com"], bluesky: ["cdn.bsky.app"]
};

function postId(site, u, path) {
  const query = u.searchParams;
  if (site === "douyin" && /^\d{8,}$/.test(query.get("modal_id"))) return query.get("modal_id");
  if (site === "wechat" && ["/s", "/mp/appmsg/show"].includes(path)) {
    return query.get("mid") && query.get("__biz") ? [query.get("__biz"), query.get("mid"), query.get("idx")].join("/") : "";
  }
  if (site === "facebook") {
    const key = { "/permalink.php": "story_fbid", "/story.php": "story_fbid", "/photo": "fbid", "/photo.php": "fbid", "/watch": "v", "/video.php": "v" }[path];
    if (key) return query.get(key)?.match(/^[\w-]+$/)?.[0];
  }
  if (site === "bilibili" && u.hostname === "t.bilibili.com") return path.match(/^\/(\d+)$/)?.[1];
  return path.match(paths[site])?.[1];
}

export function collectableInfo(raw) {
  const invalid = { platform: null, label: "", collectable: false, reason: "请打开受支持的 HTTPS 帖子详情页" };
  const platform = platformOf(raw);
  if (!platform || !paths[platform.id]) return invalid;
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.username || u.password || u.port) return invalid;
  const path = u.pathname.replace(/\/+$/, "");
  const site = platform.id;
  const short = shareHosts.has(u.hostname) ? /^\/(?:[\w-]+\/)?[\w-]+$/.test(path) :
    (site === "reddit" && /^\/r\/[^/]+\/s\/[\w-]+$/.test(path)) ||
    (site === "tiktok" && /^\/t\/[\w-]+$/.test(path)) ||
    (site === "kuaishou" && /^\/f\/[\w-]+$/.test(path)) ||
    (site === "toutiao" && /^\/is\/[\w-]+$/.test(path)) ||
    (site === "instagram" && /^\/share\/[\w-]+$/.test(path));
  const id = short || shareHosts.has(u.hostname) ? "" : postId(site, u, path);
  return { platform, label: platform.label, collectable: !!id || short, short, id, reason: id || short ? "" : "请打开具体的一条帖子" };
}

export function matchesPost(requested, landed) {
  const a = collectableInfo(requested);
  const b = collectableInfo(landed);
  return a.collectable && !!b.id && a.platform.id === b.platform.id && (a.short || a.id === b.id);
}

/** 保存长期可用的来源，去掉跟踪、临时授权参数与片段。 */
export function sourceLink(raw) {
  const u = new URL(raw);
  const site = platformOf(raw)?.id;
  const keep = { wechat: ["__biz", "mid", "idx", "sn"], douyin: ["modal_id"], facebook: ["story_fbid", "id", "fbid", "v"] }[site] || [];
  for (const key of [...u.searchParams.keys()]) if (!keep.includes(key)) u.searchParams.delete(key);
  u.hash = "";
  return u.href;
}

export function collectOrigins(url, includeMedia) {
  const info = collectableInfo(url);
  if (!info.collectable) return [];
  const site = info.platform.id;
  const hosts = new Set([new URL(url).hostname]);
  if ((info.short || site === "threads") && destinations[site]) hosts.add(destinations[site]);
  if (includeMedia) for (const host of mediaHosts[site]) hosts.add(`*.${host}`);
  return [...hosts].map((host) => `https://${host}/*`);
}

export function allowedMedia(site, raw) {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      !!mediaHosts[site]?.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}
