/**
 * 墨川 — 读平台的信息流 / 搜索结果（开发者版：Agent 采集和批量采集共用）
 *
 * 每个平台一组：
 *   homeUrl()          首页推荐的地址
 *   searchUrl(kw)      按关键词搜索的地址（顺序由平台决定）
 *   scan               注入页面执行的函数，只读 DOM、不点任何东西，返回
 *                      { cards: [{ key, url, title, author, ad, adLabel, likes, media }], loginWall }
 *                      likes：认不出是 -1；media："video" | "image" | "text" | ""（认不出）
 *   idOf(url)          从帖子链接取出帖子编号（和 card.key 同一口径），用来认出素材库里已经有的帖子
 *   cardSelector       可选，用作品卡片定位页面内的滚动容器
 *   world              默认隔离环境。快手搜索需要读取已渲染卡片对应的组件属性。
 *
 * scan 函数会被 chrome.scripting 序列化后注入，不能引用外面的变量，工具函数都写在函数里面。
 */
import { facebookFeed } from "./feed-facebook.js";
import { pinterestFeed } from "./feed-pinterest.js";
import { threadsFeed } from "./feed-threads.js";
import { douyinFeed } from "./feed-douyin.js";
import { kuaishouFeed } from "./feed-kuaishou.js";

/* ------------------------------------------------------------------ */
/* 小红书                                                              */
/* ------------------------------------------------------------------ */

export function scanXhsFeed() {
  // 首页即使被登录框盖住也会预渲染几十张卡片。优先检查可见的遮挡层，忽略隐藏的登录模板。
  const visible = (el) => {
    if (el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = node.ownerDocument.defaultView.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    }
    return el.getClientRects().length > 0 || el.classList.contains("reds-modal-open");
  };
  if (/^\/(?:captcha|verify|website-login\/captcha)(?:\/|$)/.test(location.pathname) ||
      [...document.querySelectorAll('.captcha, #captcha, .verify-modal, iframe[src*="captcha" i], iframe[src*="verify" i]')].some(visible)) {
    return { cards: [], loginWall: true, verification: true };
  }
  // 导航中的登录入口、关闭后留在 DOM 里的登录模板都不能代表当前账号状态。
  for (const el of document.querySelectorAll(".login-modal, .login-container")) {
    if (!visible(el)) continue;
    const message = el.innerText || el.textContent || "";
    const modal = el.closest('.reds-modal-open, [role="dialog"], [aria-modal="true"]');
    if (!modal && !el.contains(document.elementFromPoint?.(innerWidth / 2, innerHeight / 2))) continue;
    if (/电脑设备登录超限|登录设备数量已达上限/.test(message)) {
      return { cards: [], loginWall: true, deviceLimit: true };
    }
    if (!/登录后|扫码|手机号登录|重新登录|验证码/.test(message) && !el.querySelector("input")) continue;
    return { cards: [], loginWall: true };
  }
  const AD_RE = /^(广告|赞助|推广|赞助内容|Sponsored|Ad|Promoted)$/i;
  const text = (el) => (el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "");
  const num = (s) => {
    const m = String(s || "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(万|w|千|k)?/i);
    if (!m) return -1;
    const unit = (m[2] || "").toLowerCase();
    const mul = unit === "万" || unit === "w" ? 10000 : unit === "千" || unit === "k" ? 1000 : 1;
    return Math.round(parseFloat(m[1]) * mul);
  };
  const noteUrl = (card) => {
    const hits = [];
    for (const a of card.querySelectorAll("a[href]")) {
      let u;
      try {
        u = new URL(a.getAttribute("href"), location.href);
      } catch (e) {
        continue;
      }
      if (!/(^|\.)xiaohongshu\.com$/i.test(u.hostname)) continue;
      if (!/^\/(?:explore|discovery\/item|search_result)\/[0-9a-z]+/i.test(u.pathname)) continue;
      hits.push(u);
    }
    // 链接带 xsec_token，丢了可能打不开；优先带 token 的
    const hit = hits.find((u) => /[?&]xsec_token=/.test(u.search)) || hits[0];
    if (!hit) return "";
    // 搜索结果页的卡片链接是 /search_result/<id>，换成正常的帖子地址
    hit.pathname = hit.pathname.replace(/^\/search_result\//, "/explore/");
    return hit.href.split("#")[0];
  };
  const adLabelOf = (card) => {
    for (const el of card.querySelectorAll("span, div, i, em, p")) {
      if (el.children.length > 1) continue;
      const t = text(el);
      // 只认整段文字正好是标签的小元素（AD_RE 首尾锚定）
      if (t && t.length <= 12 && AD_RE.test(t)) return t;
    }
    const aria = card.querySelector('[aria-label="广告"], [aria-label="Sponsored"], [aria-label="Ad"]');
    return aria ? aria.getAttribute("aria-label") : "";
  };

  let cards = [...document.querySelectorAll("section.note-item, div.note-item")];
  if (!cards.length) {
    const set = new Set();
    document.querySelectorAll('a[href*="/explore/"], a[href*="/discovery/item/"], a[href*="/search_result/"]').forEach((a) => {
      const box = a.closest("section, li, article") || a.parentElement;
      if (box) set.add(box);
    });
    cards = [...set];
  }
  const out = [];
  const seen = new Set();
  for (const card of cards) {
    const url = noteUrl(card);
    if (!url) continue;
    const m = url.match(/\/(?:explore|discovery\/item)\/([0-9a-z]+)/i);
    const key = m ? m[1] : url;
    if (seen.has(key)) continue;
    seen.add(key);
    const adLabel = adLabelOf(card);
    const likeEl = card.querySelector(".like-wrapper .count, .like-wrapper span:last-child, [class*='like'] .count");
    out.push({
      key,
      url,
      title: text(card.querySelector(".footer .title, a.title, .title")).slice(0, 120),
      author: text(card.querySelector(".author .name, .author-wrapper .name, .name")).slice(0, 60),
      ad: !!adLabel,
      adLabel,
      likes: likeEl ? num(text(likeEl)) : -1,
      media: card.querySelector(".play-icon, [class*='play-icon'], svg.play") ? "video" : "image"
    });
  }
  return { cards: out, loginWall: false };
}

/* ------------------------------------------------------------------ */
/* X                                                                   */
/* ------------------------------------------------------------------ */

export function scanXFeed() {
  const AD_RE = /^(Ad|Promoted|广告|推广)$/i;
  const text = (el) => (el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "");
  const num = (s) => {
    const m = String(s || "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(万|K|M)?/i);
    if (!m) return -1;
    const unit = (m[2] || "").toUpperCase();
    const mul = unit === "万" ? 10000 : unit === "K" ? 1000 : unit === "M" ? 1000000 : 1;
    return Math.round(parseFloat(m[1]) * mul);
  };
  const out = [];
  const seen = new Set();
  for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
    // 帖子自己的链接是包着发帖时间的那个 <a>；引用的帖子在里层，不取
    const timeLink = [...art.querySelectorAll('a[href*="/status/"]')].find((a) => a.querySelector("time"));
    if (!timeLink) continue;
    let u;
    try {
      u = new URL(timeLink.getAttribute("href"), location.href);
    } catch (e) {
      continue;
    }
    const m = u.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
    if (!m) continue;
    const key = m[2];
    if (seen.has(key)) continue;
    seen.add(key);
    let adLabel = "";
    for (const el of art.querySelectorAll("span")) {
      if (el.children.length) continue;
      const t = text(el);
      if (t && t.length <= 10 && AD_RE.test(t)) {
        adLabel = t;
        break;
      }
    }
    const likeBtn = art.querySelector('[data-testid="like"], [data-testid="unlike"]');
    const likeLabel = likeBtn ? likeBtn.getAttribute("aria-label") || text(likeBtn) : "";
    const media = art.querySelector('[data-testid="videoPlayer"], video')
      ? "video"
      : art.querySelector('[data-testid="tweetPhoto"]')
        ? "image"
        : "text";
    out.push({
      key,
      url: `https://x.com/${m[1]}/status/${key}`,
      title: text(art.querySelector('[data-testid="tweetText"]')).slice(0, 120),
      author: text(art.querySelector('[data-testid="User-Name"]')).slice(0, 60),
      ad: !!adLabel,
      adLabel,
      likes: likeBtn ? num(likeLabel) : -1,
      ...(media === "image" ? { imageCount: art.querySelectorAll('[data-testid="tweetPhoto"]').length } : {}),
      media
    });
  }
  const loginWall =
    /\/i\/flow\/login|\/login/.test(location.pathname) ||
    (!!document.querySelector('[data-testid="loginButton"], a[href="/login"]') && out.length < 3);
  return { cards: out, loginWall };
}

/* ------------------------------------------------------------------ */
/* Instagram                                                          */
/* ------------------------------------------------------------------ */

export function scanInstagramFeed() {
  // 首页未登录时可能直接在 / 显示表单，搜索页则会重定向到 /accounts/login/。
  const hasLoginForm = [...document.querySelectorAll('input[type="password"], form[action*="/accounts/login"]')].some((el) => {
    if (el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = node.ownerDocument.defaultView.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  });
  if (
    /^\/(?:accounts\/login|challenge|checkpoint)(?:\/|$)/.test(location.pathname) ||
    hasLoginForm
  ) {
    return { cards: [], loginWall: true };
  }
  const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  const root = document.querySelector('main, [role="main"]') || document;
  const grid = location.pathname.startsWith("/explore/");
  const posts = new Map();
  for (const link of root.querySelectorAll("a[href]")) {
    if (typeof link.href !== "string" || link.closest('aside, nav, [role="navigation"]')) continue;
    const match = link.href.match(/^https:\/\/(?:(?:www|m)\.)?instagram\.com\/(?:([\w.]+)\/)?(p|reels?|tv)\/([\w-]+)\/?(?:[?#]|$)/);
    if (!match) continue;
    // 首页一篇里会有时间、评论等多个链接，优先用时间指向的原帖。
    // 搜索结果常把整片网格放在同一个 article 内，每个缩略图都是一篇。
    const card = grid ? link : link.closest('article, [role="article"]') || link;
    if (posts.has(card) && !link.querySelector("time")) continue;
    const [, owner, kind, key] = match;
    posts.set(card, { owner, kind: kind === "reels" ? "reel" : kind, key });
  }

  const adRe = /^(?:广告|廣告|赞助|贊助|推广|赞助内容|贊助商廣告|Sponsored|Ad|Paid partnership(?: with .+)?)$/i;
  const videoRe = /^(?:Reels?|Clip|Video(?: player)?|视频|影片|短视频|短片|連續短片)$/i;
  const heartRe = /^(?:likes?|unlike|赞|讚|点赞|取消赞|收回赞|取消讚)$/i;
  const likesOf = (value, countOnly = false) => {
    if (!value || !/\d/.test(value)) return -1;
    const raw = value.trim().replace(/,/g, "");
    const number = raw
      .replace(/^(?:likes?|赞|讚|点赞)\s*[:：]?\s*/i, "")
      .replace(/\s*(?:likes?|次点赞|次赞|个赞|人点赞|人赞了|赞|個讚|次讚|讚)$/i, "");
    if (!countOnly && number === raw) return -1;
    const m = number.match(/^(\d+(?:\.\d+)?)\s*(万|萬|千|K|M)?$/i);
    if (!m) return -1;
    const unit = (m[2] || "").toUpperCase();
    const mul = unit === "M" ? 1000000 : /[万萬]/.test(unit) ? 10000 : /[千K]/.test(unit) ? 1000 : 1;
    return Math.round(Number(m[1]) * mul);
  };
  // 赞和评论图标可能分别包了好几层，数字在图标容器的下一个兄弟节点。
  // 只读相邻的一个数，隐藏赞数时不能越过评论图标取到评论数。
  const heartCount = (icon, card) => {
    for (let el = icon; el && el !== card; el = el.parentElement) {
      const next = el.nextElementSibling;
      if (!next) continue;
      if (next.matches("svg, [aria-label]") || next.querySelector("svg")) break;
      return likesOf(text(next), true);
    }
    return -1;
  };
  // 列表缩略图：跳过头像，src 是 data 占位时从 srcset 里取最大的一张。
  const coverOf = (card) => {
    const imgs = [...card.querySelectorAll("img")].filter((img) =>
      !img.closest("header") && !/profile picture|头像/i.test(img.getAttribute("alt") || ""));
    for (const img of imgs) {
      for (const raw of [img.currentSrc, img.getAttribute("src")]) {
        if (/^https:\/\//i.test(raw || "")) return raw;
      }
      const srcset = img.getAttribute("srcset") || img.getAttribute("data-srcset") || "";
      let best = "", score = -1;
      for (const part of srcset.split(/,\s*(?=https?:|\/\/)/)) {
        const [raw, desc = ""] = part.trim().split(/\s+/);
        if (!/^https?:\/\//i.test(raw || "")) continue;
        const m = /(\d+(?:\.\d+)?)(w|x)\b/i.exec(desc);
        const s = m ? Number(m[1]) * (m[2].toLowerCase() === "x" ? 1000 : 1) : 0;
        if (s > score) {
          best = raw;
          score = s;
        }
      }
      if (best) return best;
    }
    return "";
  };
  const coverOfMedia = (media) => {
    const slides = Array.isArray(media?.carousel_media) && media.carousel_media.length ? media.carousel_media : [media];
    for (const slide of slides) {
      const list = slide?.image_versions2?.candidates || [];
      let best = "", score = -1;
      for (const c of list) {
        if (!c || !/^https?:\/\//i.test(c.url || "")) continue;
        const s = (Number(c.width) || 0) * (Number(c.height) || 0);
        if (s > score) {
          best = c.url;
          score = s;
        }
      }
      if (best) return best;
    }
    return "";
  };
  const titleOf = (card, author) => {
    const caption = text(card.querySelector('h1, [data-testid="post-caption"], [data-testid="caption"]'));
    if (caption) return caption;
    // 首页配文紧跟互动栏。栏上方的用户名、时间分隔点、推荐理由和地点也都用 dir=auto。
    const body = card.querySelector("section + div") || card;
    for (const el of body.querySelectorAll('span[dir="auto"]')) {
      if (el.closest('a, header, button, [role="button"], time')) continue;
      if (el.querySelector('span[dir="auto"]') && el.querySelector('[role="button"]')) continue;
      const t = text(el);
      if (t && t !== author && !/^(?:[•·…]|为你推荐|Suggested for you)$/i.test(t) && !adRe.test(t) && likesOf(t, true) < 0) return t;
    }
    // 搜索页常只有缩略图和替代文字。
    const img = card.querySelector('img[alt]:not(header img):not([alt*="profile picture" i]):not([alt*="头像"])');
    return img?.alt || card.getAttribute("aria-label") || author;
  };
  const cards = [];
  const seen = new Set();
  for (const [card, { owner, kind, key }] of posts) {
    if (seen.has(key)) continue;
    seen.add(key);
    const profile = [...card.querySelectorAll('a[href^="/"]')].find((a) => /^\/[\w.]+\/?$/.test(a.pathname));
    const author = owner || profile?.pathname.replaceAll("/", "") || "";
    const cardLabel = card.getAttribute("aria-label") || "";
    let adLabel = adRe.test(cardLabel) ? cardLabel : "";
    let video = kind !== "p" || videoRe.test(cardLabel) || !!card.querySelector("video");
    // 没有显示赞数时保留 -1，不能把隐藏赞数当成 0。
    let likes = likesOf(cardLabel);
    for (const el of card.querySelectorAll('a[href*="/liked_by"], span, div, [aria-label], svg title')) {
      const label = el.getAttribute("aria-label") || "";
      const likedBy = el.localName === "a" && /\/liked_by\/?$/.test(el.pathname);
      const t = likedBy || !el.children.length || (el.children.length <= 2 && !el.querySelector("div, svg")) ? text(el) : "";
      if (adRe.test(label)) adLabel = label;
      else if (adRe.test(t)) adLabel = t;
      if (videoRe.test(label) || (el.localName === "title" && videoRe.test(t))) video = true;
      if (likes < 0) likes = Math.max(likesOf(label), likesOf(t, likedBy));
      if (likes < 0 && heartRe.test(label)) likes = heartCount(el, card);
    }
    const cover = coverOf(card);
    cards.push({
      key,
      url: `https://www.instagram.com/${kind}/${key}/`,
      title: (titleOf(card, author).trim() || key).slice(0, 120),
      author,
      ad: !!adLabel,
      adLabel,
      likes,
      media: video ? "video" : "image",
      ...(cover ? { cover } : {})
    });
  }
  const loginWall = !cards.length && !!document.querySelector('a[href*="/accounts/login"]') &&
    !document.querySelector('a[href*="/direct/inbox"]');
  if (loginWall) return { cards: [], loginWall: true };

  // 后台首页可能只挂载导航栏，帖子链接要等切到前台才渲染。只取当前首页随页面下发
  // 的时间线顶层作品，不把轮播子图、用户推荐或其他模块里的媒体当作独立帖子。
  let fromTimeline = false;
  let timelineCursor = "";
  let timelineHasNext = false;
  let timelinePage = false;
  if (location.origin === "https://www.instagram.com" && location.pathname === "/" && (document.hidden || !document.defaultView.scrollY)) {
    const field = "xdt_api__v1__feed__timeline__connection";
    for (const script of document.querySelectorAll('script[type="application/json"]')) {
      const json = script.textContent || "";
      if (!json.includes(field)) continue;
      let connection;
      try {
        JSON.parse(json, (key, value) => {
          if (key === field && Array.isArray(value?.edges)) connection = value;
          return value;
        });
      } catch {
        continue;
      }
      if (!connection) continue;
      const page = connection.page_info;
      if (page) {
        timelinePage = true;
        timelineCursor = typeof page.end_cursor === "string" ? page.end_cursor : "";
        timelineHasNext = page.has_next_page === true;
      }
      for (const edge of connection.edges) {
        const node = edge?.node;
        const media = node?.media || node?.explore_story?.media;
        const key = media?.code;
        if (typeof key !== "string" || !/^[\w-]+$/.test(key) || seen.has(key)) continue;
        const author = typeof media.user?.username === "string" ? media.user.username : "";
        const caption = typeof media.caption?.text === "string" ? media.caption.text.trim() : "";
        const ad = !!(node.ad || node.ad4ad_in_webfeed || media.is_ad || media.is_paid_partnership);
        const video = media.media_type === 2 || media.product_type === "clips";
        const cover = coverOfMedia(media);
        cards.push({
          key, url: `https://www.instagram.com/p/${key}/`,
          title: (caption || author || key).slice(0, 120), author, ad, adLabel: ad ? "赞助内容" : "",
          likes: !media.like_and_view_counts_disabled && Number.isInteger(media.like_count) ? media.like_count : -1,
          media: video ? "video" : "image",
          ...(media.carousel_media?.length ? { imageCount: media.carousel_media.length } : {}),
          ...(cover ? { cover } : {})
        });
        seen.add(key);
        fromTimeline = true;
      }
    }
  }
  return {
    cards, loginWall: false,
    ...(fromTimeline ? { fromTimeline: true } : {}),
    ...(timelinePage ? { timelineCursor, timelineHasNext } : {})
  };
}

/* ------------------------------------------------------------------ */
/* 平台表                                                              */
/* ------------------------------------------------------------------ */

export const FEEDS = {
  xhs: {
    label: "小红书",
    homeUrl: () => "https://www.xiaohongshu.com/explore",
    searchUrl: (kw) =>
      `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(kw)}&source=web_explore_feed`,
    scan: scanXhsFeed,
    idOf: (url) => {
      const m = String(url || "").match(/xiaohongshu\.com\/(?:explore|discovery\/item)\/([0-9a-z]+)/i);
      return m ? m[1] : "";
    }
  },
  x: {
    label: "X",
    homeUrl: () => "https://x.com/home",
    // f=live：按最新排，同一个关键词隔天再搜能看到新帖子
    searchUrl: (kw) => `https://x.com/search?q=${encodeURIComponent(kw)}&src=typed_query&f=live`,
    scan: scanXFeed,
    idOf: (url) => {
      const m = String(url || "").match(/(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i);
      return m ? m[1] : "";
    }
  },
  instagram: {
    label: "Instagram",
    homeUrl: () => "https://www.instagram.com/",
    searchUrl: (kw) => `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(kw)}`,
    scan: scanInstagramFeed,
    idOf: (url) => {
      // 同一条的 /p/ 和 /reel/ 链接共用 shortcode，带用户名、轮播页码或分享参数也算同一条。
      const m = String(url || "").match(/^https?:\/\/(?:(?:www|m)\.)?instagram\.com\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)\/?(?:[?#]|$)/i);
      return m ? m[1] : "";
    }
  },
  facebook: facebookFeed,
  pinterest: pinterestFeed,
  threads: threadsFeed,
  douyin: douyinFeed,
  kuaishou: kuaishouFeed
};

/** 列表和单帖共用的内容筛选。平台隐藏赞数时，沿用未知值 -1，不按零赞处理。 */
export function contentSkipReason(card, rule) {
  const title = String(card.title || "");
  const hit = rule.blockWords.find((w) => title.toLowerCase().includes(w.toLowerCase()));
  if (hit) return `标题含屏蔽词「${hit}」`;
  if (rule.minLikes > 0 && card.likes >= 0 && card.likes < rule.minLikes) return `点赞 ${card.likes}，不到 ${rule.minLikes}`;
  if (rule.media === "video" && card.media && card.media !== "video") return "不是视频";
  if (rule.media === "image" && card.media === "video") return "是视频";
  return "";
}

/** 注入页面：往下翻 [min, max] 屏之间的随机距离 */
export function scrollFeed(minRatio, maxRatio, cardSelector) {
  const ratio = minRatio + Math.random() * (maxRatio - minRatio);
  // 窗口失焦或不在前台时，平滑滚动动画会被节流甚至不执行，直接跳到目标位置。
  const behavior = "instant";
  // 抖音精选、快手搜索等页面滚动的是中间的作品区，window 本身可能固定不动。
  let box = cardSelector && document.querySelector(cardSelector)?.parentElement;
  while (box && box !== document.body && box !== document.documentElement) {
    if (box.clientHeight && box.scrollHeight > box.clientHeight && /^(auto|scroll|overlay)$/.test(getComputedStyle(box).overflowY)) {
      box.scrollBy({ top: Math.round(box.clientHeight * ratio), behavior });
      return box.scrollTop;
    }
    box = box.parentElement;
  }
  window.scrollBy({ top: Math.round(window.innerHeight * ratio), behavior });
  return window.scrollY;
}
