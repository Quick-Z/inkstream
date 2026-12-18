/** Pinterest 首页和关键词搜索。注入页面执行，所有依赖都放在函数里。 */
export function scanPinterestFeed() {
  if (
    /^\/(?:login|signup|challenge|checkpoint)(?:\/|$)/.test(location.pathname) ||
    document.querySelector('input[type="password"], [data-test-id="login-modal"], [data-test-id="signup-modal"], [role="dialog"][data-test-id="giftWrap"]')
  ) {
    return { cards: [], loginWall: true };
  }

  const root = document.querySelector('main, [role="main"]') || document;
  const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  const pinKey = (link) => {
    // 搜索页也有 /pin/标题--编号/，保留完整的数字串，避免长编号损失精度。
    const m = String(link.href).match(/^https?:\/\/(?:[\w-]+\.)*pinterest\.com\/pin\/(?:[^/?#]*--)?(\d+)\/?(?:[?#]|$)/i);
    return m?.[1] || "";
  };
  const pinLinks = 'a[href*="/pin/"]';
  const boxOf = (link, key) => {
    const box = link.closest('[data-test-id="pinWrapper"], [data-grid-item]') ||
      link.closest('[data-test-id="pin"], [data-test-pin-id], article, li, [role="listitem"]') || link.parentElement;
    if (!box || box === root || box === document.body) return link;
    // 有的网格里一个外框包含多张作品，不把其他格的标题、广告等算在这一张上。
    for (const other of box.querySelectorAll(pinLinks)) {
      const id = pinKey(other);
      if (id && id !== key) return link;
    }
    return box;
  };
  const adRe = /^(?:广告|廣告|推广|推廣|赞助|贊助|赞助内容|贊助商廣告|Ad|Sponsored|Promoted|Paid partnership)(?: (?:by|with) .+)?$/i;
  const videoRe = /^(?:Play(?: video)?|Video(?: player)?|播放(?:视频|影片)?|视频|影片)$/i;
  const videoSelector = 'video, [data-test-id*="video" i], [data-test-id="duration"], img[src*="/videos/thumbnails/"], img[srcset*="/videos/thumbnails/"]';
  const likesOf = (s) => {
    // Pinterest 更多展示收藏量。只采明确标为「赞」的数字。
    const raw = s.replace(/,/g, "");
    const n = raw.replace(/^(?:likes?|赞|讚|点赞)\s*[:：]?\s*/i, "")
      .replace(/\s*(?:likes?|个赞|赞|個讚|讚|次点赞)$/i, "");
    if (n === raw) return -1;
    const m = n.match(/^(\d+(?:\.\d+)?)\s*(K|M|万|萬|千)?$/i);
    if (!m) return -1;
    const scale = { K: 1000, M: 1000000, 万: 10000, 萬: 10000, 千: 1000 };
    return Math.round(Number(m[1]) * (scale[m[2]?.toUpperCase()] || 1));
  };
  const cards = [];
  const seen = new Set();
  for (const link of root.querySelectorAll(pinLinks)) {
    if (link.closest('nav, aside, [role="navigation"], [hidden], [role="dialog"]')) continue;
    const key = pinKey(link);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const box = boxOf(link, key);
    const caption = box.querySelector('[data-test-id="pin-title"], [data-test-id="pinTitle"], [data-test-id="pinrep-pin-title"], h2, h3') ||
      box.querySelector('[data-test-id="pinrep-footer"] a[href*="/pin/"]');
    const img = link.querySelector("img") || box.querySelector('a[href*="/pin/"] img, [data-test-id="pinrep-image"] img');
    const title = text(caption) || img?.alt || link.title || text(link) || link.getAttribute("aria-label") || key;
    const byline = box.querySelector('[data-test-id="pin-creator"], [data-test-id="pinrep-user"], [data-test-id="pinner-name"]');
    const profile = [...box.querySelectorAll("a[href]")].find((a) =>
      /^https?:\/\/(?:[\w-]+\.)*pinterest\.com\/[\w.-]+\/?$/i.test(a.href) && !!text(a));
    const author = text(byline) || text(profile);
    let adLabel = box.querySelector('[data-test-id="promoted-pin"], [data-test-id="promoted-label"]') ? "Promoted" : "";
    let video = box.matches(videoSelector) || !!box.querySelector(videoSelector);
    let likes = -1;
    for (const el of [box, ...box.querySelectorAll("[aria-label], span, div, svg title")]) {
      if (caption?.contains(el)) continue;
      const label = el.getAttribute("aria-label") || "";
      const t = el.children.length ? "" : text(el);
      if (adRe.test(label)) adLabel = label;
      else if (adRe.test(t)) adLabel = t;
      if (videoRe.test(label) || (el.localName === "title" && videoRe.test(t))) video = true;
      // 视频还未加载时，预览区可能只有封面和时长角标。
      if (/^(?:\d{1,2}:)?\d{1,2}:[0-5]\d$/.test(t) &&
        (link.contains(el) || el.closest('[data-test-id="one-tap-desktop"]'))) video = true;
      if (likes < 0) likes = Math.max(likesOf(label), likesOf(t));
    }
    cards.push({
      key,
      url: "https://www.pinterest.com/pin/" + key + "/",
      title: title.trim().slice(0, 120),
      author: author.slice(0, 60),
      ad: !!adLabel,
      adLabel,
      likes,
      media: video ? "video" : img ? "image" : ""
    });
  }
  const loginWall = !cards.length && !!document.querySelector('a[href*="/login"], [data-test-id="login-button"]');
  return { cards, loginWall };
}

export const pinterestFeed = {
  label: "Pinterest",
  homeUrl: () => "https://www.pinterest.com/",
  searchUrl: (kw) => "https://www.pinterest.com/search/pins/?q=" + encodeURIComponent(kw),
  scan: scanPinterestFeed,
  cardSelector: '[data-test-id="pin"], [data-grid-item] a[href*="/pin/"], a[href^="/pin/"]',
  idOf: (url) => String(url || "").match(/^https?:\/\/(?:[\w-]+\.)*pinterest\.com\/pin\/(?:[^/?#]*--)?(\d+)\/?(?:[?#]|$)/i)?.[1] || ""
};
