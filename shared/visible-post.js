/** 由 scripting.executeScript 序列化到当前标签页的隔离世界。调用方已校验平台、单帖地址和落地地址。 */
export async function readVisiblePost(platformId, expectedURL, includeMedia = false) {
  const moved = { ok: false, error: "页面已跳转，请在目标帖子上重试" };
  if (location.href !== expectedURL) return moved;
  const page = new URL(expectedURL);
  const path = page.pathname;
  const article = 'article, [role="article"]';
  // card 是可重复出现的单帖边界。独立详情页没有外框时，只允许使用各站明确的详情字段。
  const sites = {
    xhs: {
      card: "#noteContainer, .note-container", standalone: true,
      id: /\/(?:explore|discovery\/item)\/([\w-]+)/, attr: "data-note-id",
      title: "#detail-title", body: "#detail-desc", author: ".author-wrapper .username, .author-container .username, #noteContainer .username",
      player: ".note-slider, .media-container", media: ".note-slider img, .swiper-slide img, .media-container img, .media-container video, #noteContainer video, .note-container video"
    },
    douyin: {
      card: '[data-e2e="detail-page"], [data-e2e="video-detail"], [data-aweme-id]', standalone: true,
      id: /\/(?:video|note|slides)\/(\d+)/, attr: "data-aweme-id", param: "modal_id",
      body: '[data-e2e="video-desc"], [data-e2e="detail-video-info"] h1',
      author: '[data-e2e="video-author-name"], [data-e2e="user-info"] [data-e2e="user-name"]',
      player: '[data-e2e="video-player"], [data-e2e="note-container"]', media: '[data-e2e="note-container"] img, .swiper-slide img, video'
    },
    instagram: {
      card: article, id: /\/(?:p|reels?|tv)\/([\w-]+)\/?$/, links: true,
      body: 'h1, [data-testid="post-caption"]', author: 'header a[href], header h2', media: "img, video"
    },
    x: {
      card: article, id: /^\/(?:\w+|i\/web)\/status\/(\d+)(?:\/|$)/, links: true,
      body: '[data-testid="tweetText"]', author: '[data-testid="User-Name"] a, [data-testid="User-Name"]:not(:has(a))',
      media: '[data-testid="tweetPhoto"] img, video'
    },
    facebook: {
      card: article, id: /\/(?:posts|permalink|photos|videos|reel)\/(?:[^/]+\/)?([\w-]+)\/?$/, links: true,
      body: '[data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="story_message"], [data-testid="post_message"]',
      author: 'h2 a, h3 a, h4 a, [role="heading"] a, [data-ad-rendering-role="profile_name"]',
      media: 'a[href*="/photo"] img, [data-imgperflogname] img, img[data-imgperflogname], video'
    },
    reddit: {
      card: "shreddit-post, .thing.link", id: /\/comments\/([a-z0-9]+)/i, links: true,
      title: '[slot="title"], h1, a.title', body: '[slot="text-body"], .md[property="schema:articleBody"], .usertext-body .md',
      author: '[slot="authorName"], a[href*="/user/"], a.author', media: '[slot="post-media-container"] img, [slot="post-media-container"] video'
    },
    wechat: {
      title: "#activity-name, .rich_media_title", body: "#js_content", author: "#js_name, .profile_nickname",
      media: "#js_image_content img"
    },
    zhihu: path.includes("/answer/") ? {
      card: ".AnswerItem", id: /\/answer\/(\d+)/, attr: "data-answer-id", links: true,
      pageTitle: "h1.QuestionHeader-title", body: ".RichContent-inner, .RichText", author: ".AuthorInfo-name"
    } : {
      title: "h1.Post-Title", body: path.startsWith("/pin/") ? ".PinItem .RichText, .PinItem-content" : ".Post-RichText",
      author: ".AuthorInfo-name"
    },
    pinterest: {
      card: '[data-test-id="closeup-container"], [data-test-id="pin-closeup"], [data-test-id="pin"]:not([data-test-id="closeup-container"] *)',
      id: /\/pin\/(?:[^/]*--)?(\d+)/, attr: "data-test-pin-id", links: true,
      title: 'h1, [data-test-id="pin-title"]', body: '[data-test-id="truncated-description"], [data-test-id="pin-description"], [data-test-id="description"]',
      author: '[data-test-id="pin-creator"], [data-test-id="pinner-name"]', media: "img, video"
    },
    threads: {
      card: `${article}, [data-pressable-container="true"], [data-testid="post"]`, id: /\/(?:post|t)\/([\w-]+)(?:\/media)?\/?$/, links: true,
      body: '[data-testid="post-text"], [data-testid="postText"]', author: 'a[href^="/@"]:not([href*="/post/"])', media: "img, video"
    },
    kuaishou: {
      card: ".video-detail, .short-video-detail, [data-photo-id]", standalone: true,
      id: /\/(?:short-video|photo\/\d+)\/([\w-]+)/, attr: "data-photo-id", param: "photoId",
      body: '[class*="video-info-title"]', author: '[class*="profile-user-name"]', media: "video, .swiper-slide img"
    },
    tiktok: {
      card: '[data-e2e="browse-video"], [data-e2e="video-detail"], [data-video-id]', standalone: true,
      id: /\/(?:video|photo|v)\/(\d+)/, attr: "data-video-id",
      body: '[data-e2e="browse-video-desc"], [data-e2e="video-desc"]', author: '[data-e2e="browse-username"], [data-e2e="video-author-uniqueid"]',
      player: '[data-e2e="browse-video-player"], [class*="DivPhotoVideoContainer"]', media: 'video, [class*="DivPhotoVideoContainer"] img, .swiper-slide img'
    },
    bluesky: {
      card: '[data-testid^="postThreadItem"], [data-testid^="feedItem-"], article', id: /^\/profile\/([^/]+\/post\/[\w-]+)/, links: true,
      body: '[data-testid="postText"]', author: '[data-testid="postAuthor"], [data-testid="profileHeaderDisplayName"], a[href^="/profile/"]:not([href*="/post/"])',
      media: 'img[src*="/feed_"], [data-testid="imageGallery"] img, video'
    },
    weibo: {
      card: "article, .weibo-main", standalone: true, id: /^\/(?:status|detail|\d+)\/(\w+)/, links: true,
      body: '[class*="detail_wbtext"], .weibo-text', author: '[class*="head_name"], .m-text-cut',
      media: 'img[class*="woo-picture-img"], .weibo-media img, video'
    },
    bilibili: path.startsWith("/video/") ? {
      title: "h1.video-title", body: ".desc-info-text", author: ".up-name", player: "#bilibili-player", media: "#bilibili-player video, .bpx-player-video-wrap video"
    } : {
      title: ".opus-module-title, h1.title, .article-title", body: ".opus-module-content, #read-article-holder, .article-content, .bili-rich-text",
      author: ".opus-module-author__name, .up-name, .author-name", media: ".opus-module-top__album img, .bili-album img"
    },
    toutiao: {
      title: ".article-content h1, h1.article-title", body: path.startsWith("/w/") ? '.weitoutiao-html, [class*="wtt-content"]' : ".article-content article, article.syl-article-base",
      author: ".article-meta .name, .author-info .name", media: ".weitoutiao-content .image-list img"
    },
    douban: path.includes("/status/") ? {
      card: ".status-item", id: /\/status\/(\d+)/, attr: "data-sid", links: true,
      body: ".status-saying, .text", author: '.hd a[href*="/people/"], a.lnk-people', media: ".attachments-saying img, .pics-wrapper img"
    } : {
      title: 'h1 span[property="v:summary"], .article h1, .note-header h1', body: path.includes("/review/") ? ".review-content" : "#link-report .note, .note-container .note",
      author: 'span[property="v:reviewer"], .main-hd a[href*="/people/"], .note-header .note-author'
    }
  };
  if (!Object.hasOwn(sites, platformId)) return { ok: false, error: "不支持这个平台" };
  const site = sites[platformId];
  const ignore = `script, style, template, noscript, svg, iframe, form, textarea, nav, aside, footer, [role="navigation"], [role="complementary"],
    [role="comment"], shreddit-comment, [class*="comment" i]:not(.comments-page), [id^="comment" i], [data-testid*="comment" i],
    [data-test-id*="comment" i], [data-e2e*="comment" i], [class*="replies" i], .reply, [class*="recommend" i], [class*="related" i],
    [data-testid*="recommend" i], [data-test-id*="related" i], [data-testid*="quote" i], [class*="repost" i], .retweet,
    .video-card, .photo-card, [data-grid-item], [contenteditable="true"], [aria-expanded="false"]` +
    (platformId === "x" ? ', div[role="link"]:has([data-testid="User-Name"])' : "");
  const nested = site.card || article;
  let visibility;
  function visible(el) {
    if (!el) return true;
    if (visibility.has(el)) return visibility.get(el);
    let ok = !el.matches('[hidden], [inert], [aria-hidden="true" i], dialog:not([open]), details:not([open]), .sr-only, .visually-hidden') && visible(el.parentElement);
    if (ok) {
      const css = getComputedStyle(el);
      const clipped = /hidden|clip/.test(css.overflowY || css.overflow) && el !== document.body && el !== document.documentElement &&
        (css.maxHeight === "0px" || css.height === "0px" || el.scrollHeight > el.clientHeight + 1);
      ok = !clipped && css.display !== "none" && !/hidden|collapse/.test(css.visibility) && css.opacity !== "0" &&
        css.contentVisibility !== "hidden" && !/blur\(|opacity\(0\)/.test(css.filter) && !/inset\((50|100)%/.test(css.clipPath) &&
        (css.display === "contents" || el.checkVisibility?.({ contentVisibilityAuto: true }) !== false) &&
        !(parseInt(css.webkitLineClamp) > 0 && (!el.clientHeight || el.scrollHeight > el.clientHeight));
    }
    visibility.set(el, ok);
    return ok;
  }
  const all = (root, selector) => selector ? [...root.querySelectorAll(selector)] : [];
  function own(root, selector, area = root) {
    return all(area, selector).filter((el) => !el.closest(ignore) && visible(el) &&
      (!site.card || (el.closest(site.card) === root.closest(site.card) && !el.closest("blockquote"))) &&
      (area === root || el.closest(article) === area.closest(article)));
  }
  // 只拼接通过可见性检查的文本节点，不能对父节点直接取 textContent（可能包含折叠正文）。
  function words(el, limit, prompt = false) {
    let value = "";
    function walk(node) {
      if (node.matches(ignore) || !visible(node) || node.matches("video, audio, select") ||
          (!prompt && node.matches('button, [role="button"]')) ||
          (node !== el && (node.matches(nested) || (site.card && node.matches("blockquote"))))) return;
      const line = /^(BR|P|DIV|LI|H[1-6]|SECTION|PRE|TR)$/.test(node.tagName);
      if (line) value += "\n";
      for (const child of node.childNodes) {
        if (value.length >= limit) break;
        if (child.nodeType === 1) walk(child);
        if (child.nodeType === 3) {
          const css = getComputedStyle(node);
          if (css.fontSize !== "0px" && !/transparent|rgba\([^)]*, 0\)$/.test(css.color)) value += child.data.slice(0, limit - value.length);
        }
      }
      if (line) value += "\n";
    }
    if (el) walk(el);
    return value.replace(/[ \t\u00a0]+/g, " ").replace(/ *\n[ \n]*/g, "\n").trim();
  }

  function postId(url) {
    if (platformId === "facebook") {
      const key = { "/permalink.php": "story_fbid", "/story.php": "story_fbid", "/photo": "fbid", "/photo.php": "fbid", "/watch": "v", "/video.php": "v" }[url.pathname.replace(/\/+$/, "")];
      if (key) return url.searchParams.get(key);
    }
    return (site.param && url.searchParams.get(site.param)) || url.pathname.match(site.id)?.[1] || "";
  }
  function cardId(card) {
    const id = site.attr && card.getAttribute(site.attr);
    if (id) return id;
    if (!site.links) return "";
    if (platformId === "reddit") {
      const key = card.getAttribute("permalink")?.match(site.id)?.[1] || card.id.match(/^t3_(\w+)$/)?.[1];
      if (key) return key;
    }
    // 时间链接优先。引用帖、正文内链、评论链接均不能证明卡片属于目标帖。
    const keys = new Set();
    const domain = (host) => host.replace(/^(?:www|m|mobile|web|old)\./, "").replace(/^twitter\.com$/, "x.com").replace(/^threads\.net$/, "threads.com");
    for (const link of own(card, "a[href]")) {
      if (link.closest(site.body)) continue;
      let url;
      try { url = new URL(link.href); } catch { continue; }
      if (url.protocol !== "https:" || domain(url.hostname) !== domain(page.hostname)) continue;
      const key = postId(url);
      if (!key) continue;
      if (/[?&](?:reply_)?comment_id=/.test(url.search)) return "!";
      if (link.querySelector("time")) return key;
      if (platformId !== "facebook" || !link.querySelector("img") || /\/photo/.test(path)) keys.add(key);
    }
    return [...keys].join("|");
  }
  function findPost() {
    if (!site.card) return document.body;
    const cards = all(document, site.card).filter((el) => !el.parentElement.closest(site.card) && !el.closest(ignore) && visible(el));
    if (!cards.length && site.standalone) return document.body;
    if (!cards.length && platformId === "facebook") {
      const panels = own(document.body, 'main, [role="main"], [role="dialog"]').filter((el) =>
        own(el, site.body).length === 1 || (/\/(?:reel|watch|videos?)(?:[./]|$)/.test(path) && own(el, "video").length === 1));
      if (panels.length === 1) cards.push(panels[0]);
    }
    const target = postId(page);
    const matches = cards.filter((card) => {
      const id = cardId(card);
      return id ? id === target : cards.length === 1;
    });
    return matches.length === 1 ? matches[0] : null;
  }

  function mediaURL(el) {
    const video = el.localName === "video";
    if (el.closest('[controlslist~="nodownload" i], [data-drm], [data-encrypted], [data-protected], [data-downloadable="false"], [data-allow-download="false"]') ||
        (video && (el.mediaKeys || el.srcObject || el.error || el.duration === Infinity))) return "";
    const src = el.currentSrc || el.getAttribute("src");
    if (!src || src.length > 8192 || !/^https:\/\//i.test(src)) return "";
    let url;
    try { url = new URL(src); } catch { return ""; }
    if (url.username || url.password || /\.(?:m3u8?|mpd|m4s|ism)(?:[/?#&]|$)/i.test(src)) return "";
    if (video && (!/\.(?:mp4|webm|mov)$/i.test(url.pathname) || /(?:^|[/?&._-])(?:drm|encrypted|widevine|dash|hls|manifest|segment|byterange|bytestart|byteend)(?:[/?&=._-]|$)/i.test(src))) return "";
    return src;
  }
  const login = { ok: false, needLogin: true, error: "请先在原页面登录或完成验证" };
  const paid = { ok: false, error: "页面有付费或订阅限制，无法读取" };
  function wall() {
    if (all(document, `input[type="password"], form[action*="/login"], [role="dialog"] a[href*="/login"], .signFlowModal, .SignFlow,
      [class*="login-modal" i], [class*="login-wall" i], [class*="loginWall" i], [class*="loginContainer" i], .login-dialog, .login-container,
      [id^="login-pannel"], #login-panel-new, #captcha_container, [data-e2e="login-modal"], [data-test-id="login-modal"],
      [data-test-id="signup-modal"], [data-testid="loginModal"], [data-testid="login-wall"]`).some(visible)) return login;
    if (all(document, '[class*="paywall" i], [id*="paywall" i], [data-paywall], [data-testid*="paywall" i], .pay-wall, .subscribe-wall, .PaidContent').some(visible)) return paid;
    for (const el of all(document, 'dialog[open], [role="dialog"], [aria-modal="true"], [role="alert"]')) {
      if (!visible(el)) continue;
      const prompt = words(el, 300, true);
      if (/登录|登入|注册|log\s*in|sign\s*(?:in|up)|安全验证/i.test(prompt)) return login;
      if (/付费|订阅|开通会员|subscribe|members only/i.test(prompt)) return paid;
    }
  }

  function read() {
    if (!document.body) return;
    visibility = new WeakMap();
    const blocked = wall();
    if (blocked) return blocked;
    const root = findPost();
    if (!root) return;
    let bodies = own(root, site.body).filter((el) => !el.parentElement.closest(site.body));
    if (!bodies.length && platformId === "threads") {
      bodies = own(root, 'span[dir="auto"], p').filter((el) => !el.closest('header, a, button, [role="button"]') && !el.querySelector("time"));
    }
    if (bodies.length > 1) return;
    const body = bodies[0];
    const text = words(body, 100000);
    const heading = site.pageTitle ? own(document.body, site.pageTitle)[0] : own(root, site.title)[0];
    const title = words(heading, 240);
    if (/请先登录|登录后(?:即可|才能|可)?(?:查看|阅读)|(?:log|sign) in to (?:read|continue|view)/i.test(text + title)) return login;
    if (/付费(?:后)?(?:查看|阅读)|订阅后(?:查看|阅读)|开通会员(?:后)?(?:查看|阅读)|subscribe to (?:read|continue)/i.test(text + title)) return paid;
    const area = root === document.body ? (body || heading)?.closest('article, main, [role="main"], [role="dialog"]') || root : root;
    const byline = own(root, site.author, area).find((el) => !body?.contains(el));
    const author = words(byline, 120);
    const images = [], videos = [];
    let mediaTitle = "";
    if (includeMedia === true || !(title || text)) {
      // 独立详情页只检查正文内部和已知的作品展示区。无外框时，播放器必须与详情字段同区且唯一。
      let extra = own(root, site.media, area);
      if (area === document.body) {
        const players = own(root, site.player).filter((el) => !el.parentElement.closest(site.player));
        const detail = (body || heading)?.parentElement;
        extra = extra.filter((el) => !el.closest(article) && (players.length === 1 ? players[0].contains(el) :
          !players.length && detail && (detail !== root ? detail.contains(el) : el.localName !== "video")));
      }
      const ambiguous = root === document.body && extra.filter((el) => el.localName === "video").length > 1;
      const items = new Set([...(body ? own(root, "img, video", body) : []), ...extra]);
      const seen = new Set();
      for (const el of items) {
        const video = el.localName === "video";
        if (video && ambiguous && !body?.contains(el)) continue;
        if (!el.matches('[src]:not([src=""]), [srcset], video[poster], picture img, video:has(source[src])') && !(includeMedia === true && el.currentSrc)) continue;
        const css = getComputedStyle(el);
        if (css.width === "0px" || css.height === "0px" || byline?.contains(el) ||
            el.closest('header, [class*="avatar" i], [class*="emoji" i], [class*="icon" i], [data-testid*="avatar" i], .swiper-slide-duplicate') ||
            (!video && (el.matches('[alt*="头像"], [alt*="頭像"], [alt*="profile picture" i], [alt*="avatar" i]') ||
              (el.width && el.width < 48) || (el.height && el.height < 48) || (el.complete && !el.naturalWidth)))) continue;
        const slide = el.closest(".swiper-slide");
        if (slide && !slide.matches(".swiper-slide-active, .swiper-slide-visible") && slide.parentElement.querySelector(".swiper-slide-active")) continue;
        mediaTitle ||= video ? "视频帖" : "图片帖";
        if (includeMedia !== true) break;
        const url = mediaURL(el);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        if (video && videos.length < 4) videos.push({ url });
        if (!video && images.length < 30) images.push({ url, alt: el.alt.slice(0, 300) });
      }
    }
    if (title || text || mediaTitle) return { ok: true, title: title || text.split("\n")[0].slice(0, 120) || author || mediaTitle, author, text, images, videos };
  }

  // SPA 的标题、正文和播放器可能分批挂载。每次等待后复核完整地址，包括查询串和锚点。
  for (const delay of [0, 100, 250, 500, 800, 1200, 1600]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (location.href !== expectedURL) return moved;
    const result = read();
    if (location.href !== expectedURL) return moved;
    if (!result) continue;
    if (!result.ok || delay >= 500) return result;
    if (delay && result.text && (includeMedia !== true || result.images.length || result.videos.length)) return result;
  }
  return { ok: false, error: "未找到这条帖子的可见内容，请确认页面已加载并可直接阅读" };
}
