/** Threads 首页和关键词搜索。注入页面执行，所有依赖都放在函数里。 */
export function scanThreadsFeed() {
  if (
    /^\/(?:login|accounts\/login|challenge|checkpoint)(?:\/|$)/.test(location.pathname) ||
    document.querySelector('input[type="password"], [role="dialog"] a[href*="/login"]')
  ) {
    return { cards: [], loginWall: true };
  }
  const root = document.querySelector('main, [role="main"]') || document;
  const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  const wrapper = '[data-pressable-container="true"], article, [role="article"], [data-testid="post"]';
  const quotes = 'blockquote, [data-testid="quote"], [data-testid="quoted-post"]';
  const posts = new Map();
  for (const link of root.querySelectorAll('a[href*="/post/"], a[href*="/t/"]')) {
    if (typeof link.href !== "string" || link.closest('aside, nav, [role="navigation"], [hidden]') || link.closest(quotes)) continue;
    const m = link.href.match(/^https?:\/\/(?:www\.)?threads\.(?:com|net)\/(?:@([\w.]+)\/post|t)\/([\w-]+)(?:\/media)?\/?(?:[?#]|$)/i);
    if (!m) continue;
    // 同一条的发帖时间、配图和正文都可能带链接，优先使用时间链接。
    const card = link.closest(wrapper) || link.closest('[role="listitem"], li') || link;
    if (posts.has(card) && (posts.get(card).timed || !link.querySelector("time"))) continue;
    posts.set(card, { owner: m[1], key: m[2], timed: !!link.querySelector("time") });
  }
  const adRe = /^(?:广告|廣告|赞助|贊助|推广|赞助内容|贊助商廣告|Ad|Sponsored|Promoted|Paid partnership(?: with .+)?)$/i;
  const heartRe = /^(?:likes?|unlike|表示心动|取消心动|表示心動|取消心動|赞|讚|点赞|按讚|取消赞|取消讚)$/i;
  const likesOf = (s, countOnly = false) => {
    const raw = s.replace(/,/g, "");
    const n = raw.replace(/^(?:likes?|赞|讚|点赞)\s*[:：]?\s*/i, "")
      .replace(/\s*(?:likes?|个赞|赞|個讚|讚|次点赞|次心动|次心動)$/i, "");
    if (!countOnly && n === raw) return -1;
    const m = n.match(/^(\d+(?:\.\d+)?)\s*(K|M|万|萬|千)?$/i);
    if (!m) return -1;
    const scale = { K: 1000, M: 1000000, 万: 10000, 萬: 10000, 千: 1000 };
    return Math.round(Number(m[1]) * (scale[m[2]?.toUpperCase()] || 1));
  };
  const cards = [];
  const seen = new Set();
  for (const [card, { owner, key }] of posts) {
    if (seen.has(key) || posts.has(card.parentElement?.closest(wrapper))) continue;
    seen.add(key);
    // 引用帖也有自己的时间、正文和互动栏。它的媒体、广告和点赞数不能计入外层。
    const own = (selector) => [...card.querySelectorAll(selector)].filter((el) => {
      const nested = el.closest(wrapper);
      return !el.closest(quotes) && (nested === card || !posts.has(nested));
    });
    const profile = own('a[href^="/@"]').find((a) => /^\/@[\w.]+\/?$/.test(a.pathname));
    const author = owner || profile?.pathname.split("/")[1].slice(1) || "";
    const caption = own('[data-testid="post-text"], [data-testid="postText"]')[0];
    let adLabel = card.getAttribute("aria-label") || "";
    if (!adRe.test(adLabel)) adLabel = "";
    let likes = -1;
    for (const el of own('[aria-label], svg title, span, div, button')) {
      if (caption?.contains(el)) continue;
      const label = el.getAttribute("aria-label") || "";
      const t = el.children.length ? "" : text(el);
      if (adRe.test(label)) adLabel = label;
      else if (adRe.test(t)) adLabel = t;
      if (likes >= 0) continue;
      likes = Math.max(likesOf(label), likesOf(t));
      // 网页版把「表示心动」放在 SVG 的 title 里，数字放在同一按钮的 span 里。
      // 隐藏赞数时不能越过按钮再取旁边的回复数。
      const name = label || (el.localName === "title" ? t : "");
      if (likes < 0 && heartRe.test(name)) {
        const button = el.closest('button, [role="button"]');
        if (button) likes = likesOf(text(button).replace(name, "").trim(), true);
      }
    }
    const video = own('video, [aria-label="Video" i], [aria-label="Play video" i], [aria-label="播放视频"], [aria-label="播放影片"]').length ||
      own("svg title").some((el) => /^(?:Play(?: video)?|Video|播放(?:视频|影片)?|视频|影片)$/i.test(text(el)));
    const pictures = own("img").filter((img) => {
      const path = img.closest("a[href]")?.pathname || "";
      return !/^\/@[\w.]+\/?$/.test(path) && !/profile picture|avatar|头像|頭像|大頭貼/i.test(img.alt) &&
        !(img.width && img.width < 50);
    });
    const image = pictures[0];
    const imageCount = new Set(pictures.map(img => img.currentSrc || img.src || img.dataset.src).filter(Boolean)).size;
    const body = caption ||
      own('span[dir="auto"], p').find((el) => {
        if (el.closest('time, button, [role="button"], a, header') || el.querySelector("time")) return false;
        const t = text(el);
        return t && t !== author && t !== "@" + author && !adRe.test(t) && likesOf(t) < 0 && !/^(?:[·•]|翻译|翻譯|Translate)$/i.test(t);
      });
    const path = owner ? "/@" + owner + "/post/" : "/t/";
    // 搜索结果刚出现时可能还只有链接，等单帖确认媒体类型。
    const incomplete = card.localName === "a" || own('a[href*="/media"]').length > 0;
    cards.push({
      key,
      url: "https://www.threads.com" + path + key,
      title: (text(body) || image?.alt || author || key).slice(0, 120),
      author: author.slice(0, 60),
      ad: !!adLabel,
      adLabel,
      likes,
      ...(imageCount > 1 ? { imageCount } : {}),
      media: video ? "video" : image ? "image" : incomplete ? "" : "text"
    });
  }
  // 未登录的公开首页也有登录入口，有帖子时仍然可读。
  const loginWall = !cards.length && !!document.querySelector('a[href*="/login"]');
  return { cards, loginWall };
}

export const threadsFeed = {
  label: "Threads",
  homeUrl: () => "https://www.threads.com/",
  searchUrl: (kw) => "https://www.threads.com/search?q=" + encodeURIComponent(kw),
  scan: scanThreadsFeed,
  cardSelector: '[data-pressable-container="true"], article, a[href*="/post/"]',
  idOf: (url) => String(url || "").match(/^https?:\/\/(?:www\.)?threads\.(?:com|net)\/(?:@[\w.]+\/post|t)\/([\w-]+)(?:\/media)?\/?(?:[?#]|$)/i)?.[1] || ""
};
