/**
 * 墨川 — 读平台的信息流 / 搜索结果（开发者版：Agent 采集和批量采集共用）
 *
 * 每个平台一组：
 *   homeUrl()          首页推荐的地址
 *   searchUrl(kw)      按关键词搜索的地址（最新优先）
 *   scan               注入页面执行的函数，只读 DOM、不点任何东西，返回
 *                      { cards: [{ key, url, title, author, ad, adLabel, likes, media }], loginWall }
 *                      likes：认不出是 -1；media："video" | "image" | "text" | ""（认不出）
 *   idOf(url)          从帖子链接取出帖子编号（和 card.key 同一口径），用来认出素材库里已经有的帖子
 *
 * scan 函数会被 chrome.scripting 序列化后注入，不能引用外面的变量，工具函数都写在函数里面。
 */

/* ------------------------------------------------------------------ */
/* 小红书                                                              */
/* ------------------------------------------------------------------ */

export function scanXhsFeed() {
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
  // 没登录时小红书会盖一层登录框，卡片很少或没有
  const loginWall = !!document.querySelector(".login-container, .login-modal, [class*='login-container']") && out.length < 3;
  return { cards: out, loginWall };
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
      media
    });
  }
  const loginWall =
    /\/i\/flow\/login|\/login/.test(location.pathname) ||
    (!!document.querySelector('[data-testid="loginButton"], a[href="/login"]') && out.length < 3);
  return { cards: out, loginWall };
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
  }
};

/** 注入页面：往下翻 [min, max] 屏之间的随机距离 */
export function scrollFeed(minRatio, maxRatio) {
  const ratio = minRatio + Math.random() * (maxRatio - minRatio);
  window.scrollBy({ top: Math.round(window.innerHeight * ratio), behavior: "smooth" });
  return window.scrollY;
}
