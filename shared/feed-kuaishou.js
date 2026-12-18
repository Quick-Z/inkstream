/** 快手发现 / 搜索。在页面主世界执行，只读取已渲染的作品。 */
export function scanKuaishouFeed() {
  if (
    /^\/(?:login|passport|verify|captcha)(?:\/|$)/.test(location.pathname) ||
    document.querySelector(".login-modal, .login-dialog, .captcha-container, #captcha_container")
  ) {
    return { cards: [], loginWall: true };
  }
  const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  // 搜索页 .photo-card 没有作品链接或编号。Vue 把对应的作品传给卡片组件，
  // 按渲染出的同一个元素匹配，不依赖数组顺序，也不收集页面里未展示的推荐数据。
  const feeds = new Map();
  if (document.querySelector(".photo-card")) {
    const stack = [document.querySelector("#app")?._vnode];
    const visited = new Set();
    while (stack.length && visited.size < 10000) {
      const node = stack.pop();
      if (!node || typeof node !== "object" || visited.has(node)) continue;
      visited.add(node);
      if (node.el?.classList?.contains("photo-card") && node.props?.feed?.photo) {
        feeds.set(node.el, node.props.feed);
      }
      if (node.component?.subTree) stack.push(node.component.subTree);
      if (Array.isArray(node.children)) {
        for (const child of node.children) stack.push(child);
      }
    }
  }

  const likesOf = (value) => {
    const raw = String(value ?? "").replace(/[,\s]/g, "").replace(/^⭐️?/, "");
    const m = raw.match(/^(?:(?:点赞数?|喜欢)[:：]?)?(\d+(?:\.\d+)?)(万|w|千|k|亿)?\+?(?:个?赞|人?点赞|人?喜欢)?$/i);
    if (!m) return -1;
    const unit = { 亿: 1e8, 万: 1e4, w: 1e4, 千: 1e3, k: 1e3 };
    return Math.round(Number(m[1]) * (unit[m[2]?.toLowerCase()] || 1));
  };
  const adRe = /^(?:广告|赞助|推广|赞助内容|Sponsored|Ad|Promoted)$/i;
  const links = 'a[href*="/short-video/"], a[href*="/photo/"], a[href*="photoId="]';
  const cards = [];
  const seen = new Set();
  for (const el of document.querySelectorAll(`.photo-card, .video-card[data-photo-id], ${links}`)) {
    if (el.closest('aside, nav, [role="navigation"], [hidden]')) continue;
    const box = el.closest("li, article") || el.parentElement;
    const card = el.closest(".photo-card, .video-card, .video-card-container") ||
      (box?.matches("li, article, div") && box.querySelectorAll(links).length === 1 ? box : el);
    const link = el.matches(links) ? el : el.querySelector(links);
    const feed = feeds.get(card);
    const photo = feed?.photo;
    const cardId = String(card.dataset.photoId || photo?.id || "");
    let key = cardId;
    if (link) {
      if (!/^https?:$/.test(link.protocol) || !/^(?:www\.)?kuaishou\.com$/i.test(link.hostname)) continue;
      key = link.pathname.match(/^\/(?:short-video|photo\/\d+)\/([\w-]+)\/?$/)?.[1] ||
        new URL(link.href).searchParams.get("photoId") || "";
      if (cardId && cardId !== key) continue;
    }
    if (!/^[\w-]+$/.test(key) || seen.has(key)) continue;
    seen.add(key);

    const title = text(card.querySelector(".video-info-title, .caption, .video-card-title, h5")) ||
      photo?.caption || card.querySelector("img.cover-img, img[alt]")?.alt || link?.title || text(link);
    const author = text(card.querySelector('.user .name, .author-name, .profile-user-name-title, .user-name, a[href*="/profile/"]')) ||
      feed?.author?.name || "";
    // 发现页还有播放量，只取喜欢图标旁的数字。搜索页优先用未按「万」取整的赞数。
    const like = card.querySelector('.like-icon + .info-text, .like-count, .like, [aria-label*="喜欢"], [aria-label*="点赞"]');
    let likes = [photo?.realLikeCount, photo?.likeCount, card.dataset.likeCount, text(like), like?.getAttribute("aria-label")]
      .map(likesOf).find((n) => n >= 0) ?? -1;
    let adLabel = feed?.isAd || photo?.isAd ? "广告" : "";
    for (const badge of [card, ...card.querySelectorAll("span, i, em, div, [aria-label]")]) {
      const label = badge.getAttribute("aria-label") || (badge.childElementCount ? "" : text(badge));
      if (adRe.test(label)) adLabel = label;
      if (likes < 0 && /赞|喜欢/.test(label)) likes = likesOf(label);
    }
    cards.push({
      key,
      url: `https://www.kuaishou.com/short-video/${key}`,
      title: String(title).trim().slice(0, 120),
      author: String(author).trim().replace(/^@\s*/, "").slice(0, 60),
      ad: !!adLabel,
      adLabel,
      likes,
      media: "video"
    });
  }
  // 公开搜索结果底部也有「想看更多视频，快去登录吧」的提示。
  const loginWall = !cards.length && (!!document.querySelector(".login-container, input[type=password]") ||
    /登录后(?:即可|才能|可)?(?:搜索|查看)|扫码登录|请完成安全验证/.test(document.body?.innerText || text(document.body)));
  return { cards, loginWall };
}

export const kuaishouFeed = {
  label: "快手",
  // 直接访问 / 会跳到单条播放的 /new-reco。发现页是可以翻页的作品网格。
  homeUrl: () => "https://www.kuaishou.com/?isHome=1",
  searchUrl: (kw) => `https://www.kuaishou.com/search/${encodeURIComponent(kw)}`,
  scan: scanKuaishouFeed,
  world: "MAIN",
  cardSelector: '.video-card, .photo-card, a[href*="/short-video/"], a[href*="/photo/"]',
  idOf(url) {
    try {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol) || !/^(?:www\.)?kuaishou\.com$/i.test(u.hostname)) return "";
      return u.pathname.match(/^\/(?:short-video|photo\/\d+)\/([\w-]+)\/?$/)?.[1] ||
        u.searchParams.get("photoId")?.match(/^[\w-]+$/)?.[0] || "";
    } catch {
      return "";
    }
  }
};
