/** Facebook 首页和帖子搜索结果。注入时没有参数，素材库查重时只跑相同的链接解析。 */
export function scanFacebookFeed(lookupUrl = null) {
  const postOf = (href) => {
    let u;
    try {
      u = new URL(href);
    } catch {
      return null;
    }
    if (!/^https?:$/.test(u.protocol) || !/^(?:(?:www|m|web|mbasic)\.)?facebook\.com$/i.test(u.hostname)) return null;
    const path = u.pathname.replace(/\/+$/, "");
    const q = u.searchParams;
    const post = (key, route, media = "") =>
      /^(?:\d+|pfbid[\w-]+)$/.test(key || "") ? { key, url: "https://www.facebook.com" + route, media } : null;
    // 搜索页本身有 /search/posts/，只有后面带具体帖子编号才算。
    let m = path.match(/^\/(?:[\w.-]+\/)?posts\/(?:[^/]+\/)?([^/]+)$/);
    if (m) return post(m[1], path);
    m = path.match(/^\/groups\/([\w.-]+)\/(?:posts|permalink)\/([^/]+)$/);
    if (m) return post(m[2], `/groups/${m[1]}/posts/${m[2]}`);
    if (/^\/(?:permalink|story)\.php$/.test(path)) {
      const key = q.get("story_fbid");
      const id = q.get("id");
      return post(key, `${path}?story_fbid=${key}` + (/^[\w.-]+$/.test(id || "") ? `&id=${id}` : ""));
    }
    if (/^\/(?:watch|video\.php)$/.test(path)) return post(q.get("v"), `/watch/?v=${q.get("v")}`, "video");
    if (/^\/photo(?:\.php)?$/.test(path)) return post(q.get("fbid"), `/photo/?fbid=${q.get("fbid")}`, "image");
    m = path.match(/^\/reel\/([^/]+)$/);
    if (m) return post(m[1], path, "video");
    m = path.match(/^\/(?:[\w.-]+\/)?(photos|videos)\/(?:[^/]+\/)?([^/]+)$/);
    return m && post(m[2], path, m[1] === "photos" ? "image" : "video");
  };
  if (lookupUrl !== null) return postOf(lookupUrl)?.key || "";

  if (
    /^\/(?:login(?:\.php)?|checkpoint|challenge|two_step_verification)(?:\/|$)/.test(location.pathname) ||
    /Facebook\s*[-–—|]\s*(?:登录或注册|登入或註冊|Log in or sign up)/i.test(document.title) ||
    document.querySelector('input[type="password"], form[action*="/login/"], #login_form')
  ) return { cards: [], loginWall: true };

  const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  const article = 'article, [role="article"]';
  const message = '[data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="story_message"], [data-testid="post_message"]';
  const root = document.querySelector('main, [role="main"]') || document;
  const posts = new Map();
  for (const a of root.querySelectorAll("a[href]")) {
    if (typeof a.href !== "string") continue;
    const hit = postOf(a.href);
    if (!hit || /[?&](?:reply_)?comment_id=/.test(a.search)) continue;
    if (a.closest('aside, nav, [hidden], [role="navigation"], [role="complementary"], blockquote, ' + message)) continue;
    // 评论和转发里还会嵌套 article。只取外层帖子，时间链接优先，其次是永久链接，最后才用附件地址。
    const art = a.closest(article);
    if (art?.parentElement?.closest(article)) continue;
    const card = art || a.closest('[data-pagelet^="FeedUnit_"], [role="feed"] > *, [role="listitem"]') || a;
    const rank = a.querySelector("time, abbr[data-utime]") ? 3 : !hit.media ? 2 : 1;
    const prev = posts.get(card);
    const media = prev?.media === "video" ? "video" : hit.media || prev?.media || "";
    const best = prev && prev.rank >= rank ? prev : { ...hit, rank, art };
    posts.set(card, { ...best, media });
  }

  const adRe = /^(?:Sponsored|Ad|Promoted|Paid partnership(?: with .+)?|广告|廣告|赞助|贊助|推广|推廣|赞助内容|贊助內容|赞助商广告|贊助商廣告)$/i;
  const reactions = /^(?:All reactions|Reactions?|Likes?|所有心情|心情|点赞|赞|讚)\s*[:：]?\s*/i;
  const likesOf = (label, value) => {
    // Facebook 把「所有心情」和数字放在同一行，或把标签放在 aria-label，数字放在按钮内。
    const raw = (label || value).replace(/,/g, "");
    const number = raw.replace(reactions, "").replace(/\s*(?:reactions?|likes?|个赞|次赞|个心情|個心情|次讚|人赞了|赞|讚)$/i, "");
    if (number === raw) return -1;
    const m = (number || value.replace(/,/g, "")).match(/^(\d+(?:\.\d+)?)\s*(万|萬|千|K|M)?$/i);
    if (!m) return -1;
    const unit = (m[2] || "").toUpperCase();
    return Math.round(Number(m[1]) * (unit === "M" ? 1000000 : /[万萬]/.test(unit) ? 10000 : /[千K]/.test(unit) ? 1000 : 1));
  };
  const cards = [];
  const seen = new Set();
  for (const [card, { key, url, media, art }] of posts) {
    if (seen.has(key)) continue;
    seen.add(key);
    const own = (el) => el.closest(article) === art && !el.closest("blockquote");
    const first = (sel) => [...card.querySelectorAll(sel)].find(own);
    const author = text(first('h2 a, h3 a, h4 a, strong a, [role="heading"] a, [data-ad-rendering-role="profile_name"]'));
    const pictures = [...card.querySelectorAll("img")].filter((img) => {
      if (!own(img) || img.closest('h2, h3, h4, [role="heading"]') || /avatar|profile picture|头像|頭像/i.test(img.alt)) return false;
      const width = Number(img.getAttribute("width")) || img.naturalWidth;
      if (width && width < 120) return false;
      return img.closest('a[href*="/photo"], [data-imgperflogname]') ||
        (!img.closest("a") && (width >= 120 || /^https:\/\/scontent[\w.-]*\.fbcdn\.net\//i.test(img.src)));
    });
    const image = pictures[0];
    const imageCount = new Set(pictures.map(img => img.closest('a[href*="/photo"]')?.href || img.currentSrc || img.src).filter(Boolean)).size;
    const video = media === "video" || first('video, [aria-label="Play video" i], [aria-label="播放视频"], [aria-label="播放影片"]');
    const body = first(message) || [...card.querySelectorAll('div[dir="auto"], p')].find((el) => {
      if (!own(el) || el.closest('a, button, [role="button"], header') || el.querySelector(article)) return false;
      const value = text(el);
      return value && value !== author && !adRe.test(value) && likesOf("", value) < 0;
    });
    const title = text(body) || image?.alt || (card.localName === "a" ? text(card) : "");
    let adLabel = "";
    let likes = -1;
    for (const el of [card, ...card.querySelectorAll('span, [aria-label], [role="button"], a, div')]) {
      const label = (el.getAttribute("aria-label") || "").trim();
      const value = reactions.test(label) || !el.childElementCount || el.localName === "span" ? text(el) : "";
      if ((!label && !value) || !own(el) || el.closest(message)) continue;
      if (adRe.test(label)) adLabel = label;
      else if (adRe.test(value)) adLabel = value;
      if (likes < 0) likes = likesOf(label, value);
      if (adLabel && likes >= 0) break;
    }
    cards.push({
      key, url, title: title.slice(0, 120), author: author.slice(0, 60),
      ad: !!adLabel, adLabel, likes,
      ...(imageCount > 1 ? { imageCount } : {}),
      media: video ? "video" : media || (image ? "image" : "text")
    });
  }
  return { cards, loginWall: !cards.length && !!document.querySelector('a[href*="/login/"], a[href*="/login.php"]') };
}

export const facebookFeed = {
  label: "Facebook",
  homeUrl: () => "https://www.facebook.com/",
  searchUrl: (kw) => `https://www.facebook.com/search/posts/?q=${encodeURIComponent(kw)}`,
  scan: scanFacebookFeed,
  cardSelector: '[role="feed"] [role="article"], [data-pagelet^="FeedUnit_"], main article, [role="main"] [role="article"]',
  idOf: (url) => scanFacebookFeed(String(url || ""))
};
