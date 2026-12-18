/** 抖音精选 / 搜索。由 chrome.scripting 序列化后注入，仅读取列表上的作品。 */
export function scanDouyinFeed() {
  const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  const wall = '[id^="login-pannel"], [class*="login-pannel"], #login-panel-new, [class*="loginContainer"], .login-modal, #captcha_container, [data-e2e="login-modal"]';
  if (/^\/(?:login|passport|verify|captcha)(?:\/|$)/.test(location.pathname) || document.querySelector(wall)) {
    return { cards: [], loginWall: true };
  }

  const likesOf = (s) => {
    const m = s.replace(/[,\s]/g, "").match(/^(?:点赞数?[:：]?)?(\d+(?:\.\d+)?)(万|w|千|k|亿)?\+?(?:个?赞|人?点赞|喜欢)?$/i);
    if (!m) return -1;
    const unit = { 亿: 1e8, 万: 1e4, w: 1e4, 千: 1e3, k: 1e3 };
    return Math.round(Number(m[1]) * (unit[m[2]?.toLowerCase()] || 1));
  };
  const adRe = /^(?:广告|赞助|推广|赞助内容|Sponsored|Ad|Promoted)$/i;
  const links = '[href*="/video/"], [href*="/note/"], [href*="/slides/"], [href*="modal_id="]';
  const items = '.discover-video-card-item, .video-card, [data-e2e="search-video-item"], [data-e2e="video-card"], [data-aweme-id]';
  const root = (location.pathname.startsWith("/search/") && document.querySelector("#search-content-area")) || document;
  const cards = [];
  const seen = new Set();
  // 精选把 href 放在 div.waterfall-videoCardContainer，外层的 id 是作品编号。
  // 搜索结果的封面和标题可能各有一个链接，编号太长，始终按字符串处理。
  for (const el of root.querySelectorAll(`${items}, ${links}`)) {
    if (el.closest('aside, nav, [role="navigation"], [hidden]')) continue;
    const box = el.closest("li, article") || el.parentElement;
    const card = el.closest(items) || (box?.matches("li, article, div") && box.querySelectorAll(links).length === 1 ? box : el);
    const link = el.hasAttribute("href") ? el : el.querySelector(links);
    const cardId = card.dataset.awemeId || (card.matches(items) ? card.id : "");
    let key = cardId;
    let kind = "";
    if (link) {
      let u;
      try {
        u = new URL(link.getAttribute("href"), location.href);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(u.protocol) || !/^(?:www\.)?(?:ies)?douyin\.com$/i.test(u.hostname)) continue;
      const m = u.pathname.match(/^\/(?:share\/)?(video|note|slides)\/(\d{8,})\/?$/);
      key = m?.[2] || u.searchParams.get("modal_id");
      if (/^\d{8,}$/.test(cardId) && cardId !== key) continue;
      kind = m?.[1] || "";
    }
    if (!/^\d{8,}$/.test(key) || seen.has(key)) continue;
    seen.add(key);

    // 精选的标题和作者有时只有动态类名，改从封面下的文字行读；不把时长、赞数和日期当标题。
    const lines = (card.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
    const author = text(card.querySelector('[data-e2e="video-author-name"], [data-e2e="video-card-author"], [data-e2e="user-name"], a[href*="/user/"]')) ||
      lines.find((s) => s.startsWith("@")) || "";
    const title = text(card.querySelector('[data-e2e="video-desc"], [data-e2e="video-card-title"], [data-e2e="search-card-title"], .video-title, h2, h3')) ||
      link?.getAttribute("title") ||
      lines.find((s) => !/^(?:@|·|图文$|\d+:\d+)/.test(s) && !adRe.test(s) && likesOf(s) < 0) ||
      card.querySelector("img[alt]")?.alt || (link && !link.childElementCount && text(link)) || "";
    const like = card.querySelector('[data-e2e$="like-count"], [data-e2e="video-like"], .like-count, [aria-label*="点赞"]') ||
      card.querySelector(".discover-video-card-item .semi-icon + span");
    let likes = Math.max(likesOf(text(like)), likesOf(like?.getAttribute("aria-label") || ""));
    let adLabel = "";
    let gallery = kind === "note" || kind === "slides" || !!card.querySelector('[data-e2e="note-container"]');
    for (const badge of [card, ...card.querySelectorAll("span, i, em, div, [aria-label]")]) {
      const label = badge.getAttribute("aria-label") || (badge.childElementCount ? "" : text(badge));
      if (adRe.test(label)) adLabel = label;
      if (likes < 0 && /赞|喜欢/.test(label)) likes = likesOf(label);
      if (label === "图文") gallery = true;
    }
    cards.push({
      key,
      url: `https://www.douyin.com/${gallery ? "note" : "video"}/${key}`,
      title: title.slice(0, 120),
      author: author.replace(/^@\s*/, "").replace(/\s*·.*$/, "").slice(0, 60),
      ad: !!adLabel,
      adLabel,
      likes,
      media: gallery ? "image" : kind === "video" || card.querySelector("video") ? "video" : ""
    });
  }
  const loginWall = !cards.length && /登录后即可搜索|登录后查看搜索结果|请完成安全验证/.test(document.body?.innerText || text(document.body));
  return { cards, loginWall };
}

export const douyinFeed = {
  label: "抖音",
  // 精选为可滚动的作品网格，推荐页为单个自动播放的播放器。
  homeUrl: () => "https://www.douyin.com/jingxuan",
  searchUrl: (kw) => `https://www.douyin.com/search/${encodeURIComponent(kw)}?type=video`,
  scan: scanDouyinFeed,
  cardSelector: '.discover-video-card-item, [data-e2e="search-video-item"], [data-aweme-id], [href*="/video/"], [href*="/note/"], [href*="/slides/"], [href*="modal_id="]',
  idOf(url) {
    try {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol) || !/^(?:www\.)?(?:ies)?douyin\.com$/i.test(u.hostname)) return "";
      return u.pathname.match(/^\/(?:share\/)?(?:video|note|slides)\/(\d{8,})\/?$/)?.[1] ||
        u.searchParams.get("modal_id")?.match(/^\d{8,}$/)?.[0] || "";
    } catch {
      return "";
    }
  }
};
