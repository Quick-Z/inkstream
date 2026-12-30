/** 在本轮已有的后台列表页翻页。由 chrome.scripting 注入，不能引用模块变量。 */
export function advanceInstagramFeed() {
  if (!document.hidden || location.origin !== "https://www.instagram.com") return;
  const grid = /^\/explore\/search\/keyword\/?$/.test(location.pathname);
  if (!grid && location.pathname !== "/") return;
  // 搜索页的一整个网格可能都是一个 article。滚到已读的最后一格，触发下一批懒加载。
  const items = document.querySelectorAll(grid
    ? ':is(main, [role="main"]) a:is([href*="/p/"], [href*="/reel/"], [href*="/reels/"], [href*="/tv/"])'
    : 'main article, [role="main"] [role="article"]');
  const last = items[items.length - 1];
  if (last && last.getBoundingClientRect().bottom > window.innerHeight) last.scrollIntoView({ block: "end", behavior: "instant" });
  else window.scrollBy({ top: window.innerHeight, behavior: "instant" });
}

/**
 * 关键词页用虚拟网格。折叠时网页常已拿到 24 条，却始终只渲染第一行的 5 个链接。
 * 在主世界只沿本页作品链接的组件祖先找该网格已加载的 mediaItems，不读其他列表、
 * 不调用组件方法。返回最小的候选信息，详情、筛选、图片和去重仍走正常采集流程。
 * chrome.scripting 注入的函数需自包含。页面结构不匹配时留给 DOM 滚动/重读兜底。
 */
export function readInstagramSearchGrid(keyword, visibleKeys) {
  if (!keyword || !visibleKeys?.length || location.origin !== "https://www.instagram.com" ||
      !/^\/explore\/search\/keyword\/?$/.test(location.pathname) || new URLSearchParams(location.search).get("q") !== keyword) return null;
  const links = document.querySelectorAll(':is(main, [role="main"]) a[href]');
  const seed = [...links].find(link => link.origin === location.origin &&
    !link.closest('aside, nav, [role="navigation"]') &&
    link.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)\/?$/)?.[1] === visibleKeys[0]);
  if (!seed) return null;
  const key = Object.keys(seed).find(name => name.startsWith("__reactFiber$"));
  if (!key) return null;
  let node = seed[key];
  for (let depth = 0; node && depth < 48; depth++, node = node.return) {
    const props = node.memoizedProps;
    const items = props?.mediaItems;
    if (!Array.isArray(items) || !items.length || items.length > 2000) continue;
    const unique = new Map();
    for (const item of items) {
      const code = item?.code;
      if (typeof code !== "string" || !/^[\w-]{1,64}$/.test(code) || unique.has(code)) continue;
      unique.set(code, { code, mediaType: item.mediaType, ad: !!(item.is_ad || item.isAd || item.is_paid_partnership) });
    }
    // 路由切换时旧组件可能还在：所有本次 DOM 作品都须属于同一个列表。
    if (!visibleKeys.every(code => unique.has(code))) continue;
    return { items: [...unique.values()], exhausted: props.hasNextPage === false && props.isFetching === false && unique.size === items.length };
  }
  return null;
}

/**
 * 用首页自己下发的时间线游标读取下一页。由 chrome.scripting 注入主世界，
 * 不能引用模块变量。请求失败时返回 { ok: false }，由调用方回退到页面滚动。
 */
export async function fetchInstagramFeedPage(cursor) {
  const field = "xdt_api__v1__feed__timeline__connection";
  const fail = (error) => ({ ok: false, error });
  if (location.origin !== "https://www.instagram.com" || location.pathname !== "/") return fail("不在 Instagram 首页");

  // 没有传入游标时，从首页内嵌时间线里补找。
  let after = typeof cursor === "string" ? cursor : "";
  if (!after) {
    for (const script of document.querySelectorAll('script[type="application/json"]')) {
      const text = script.textContent || "";
      if (!text.includes(field)) continue;
      let found = "";
      try {
        JSON.parse(text, (key, value) => {
          if (key === field && typeof value?.page_info?.end_cursor === "string") found = value.page_info.end_cursor;
          return value;
        });
      } catch {
        continue;
      }
      if (found) {
        after = found;
        break;
      }
    }
  }
  if (!after) return fail("没有翻页游标");

  const cookie = document.cookie || "";
  const csrfMatch = cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]) : "";
  if (!csrf) return fail("缺少 CSRF 令牌");

  let dtsg = typeof window.fb_dtsg === "string" ? window.fb_dtsg : "";
  if (!dtsg) {
    try {
      if (typeof window.require === "function") dtsg = window.require("DTSGInitData")?.token || "";
    } catch {
      // 页面没有模块加载器时继续回退到 DOM 滚动。
    }
  }
  if (!dtsg) return fail("缺少 fb_dtsg 令牌");

  const html = document.documentElement?.innerHTML || "";
  const avMatch = html.match(/qeid\\?"?\s*:\s*\\?"?(\d+)/);
  const av = avMatch ? avMatch[1] : "";
  if (!av) return fail("缺少用户编号");

  let sum = 0;
  for (let i = 0; i < dtsg.length; i++) sum += dtsg.charCodeAt(i);
  const variables = JSON.stringify({
    after,
    before: null,
    first: 12,
    last: null,
    variant: "home",
    __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: true,
    __relay_internal__pv__PolarisProductTagIndicatorEnabledrelayprovider: true,
    __relay_internal__pv__PolarisLinksInMediaEnabledrelayprovider: true,
    __relay_internal__pv__PolarisMultiCaptionCarouselEnabledrelayprovider: true,
    __relay_internal__pv__PolarisFeaturesViewCountEnabledrelayprovider: true,
    __relay_internal__pv__PolarisThreadsStyleCommentsEnabledrelayprovider: false,
    __relay_internal__pv__PolarisReelsRecoDebugOverlayEnabledrelayprovider: false,
    __relay_internal__pv__PolarisIsMobileWebrelayprovider: false,
    __relay_internal__pv__PolarisLegalReportEnabledrelayprovider: false,
    __relay_internal__pv__PolarisAdDebugToolEnabledrelayprovider: false,
    __relay_internal__pv__PolarisSuggestedUserFeedUnitCardsEnabledrelayprovider: true,
    data: {}
  });
  const body = new URLSearchParams({
    av,
    fb_dtsg: dtsg,
    jazoest: `2${sum}`,
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: "PolarisFeedRootPaginationCachedQuery_subscribe",
    server_timestamps: "true",
    variables,
    doc_id: "29740928988852688"
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let status = 0;
  let text = "";
  try {
    const res = await fetch("/graphql/query", {
      method: "POST",
      credentials: "include",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-CSRFToken": csrf
      },
      body: body.toString()
    });
    status = res.status;
    text = await res.text();
  } catch (error) {
    return fail(error?.name === "AbortError" ? "请求超时" : "请求失败");
  } finally {
    clearTimeout(timer);
  }
  if (status < 200 || status >= 300) return fail(`HTTP ${status}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return fail("返回格式异常");
  }
  const connection = json?.data?.[field];
  if (!connection || !Array.isArray(connection.edges)) {
    return fail(String(json?.errors?.[0]?.message || json?.error || "没有返回时间线"));
  }

  const cards = [];
  const seen = new Set();
  for (const edge of connection.edges) {
    const node = edge?.node;
    const media = node?.media || node?.explore_story?.media;
    const key = media?.code;
    if (typeof key !== "string" || !/^[\w-]+$/.test(key) || seen.has(key)) continue;
    const author = typeof media.user?.username === "string" ? media.user.username : "";
    const caption = typeof media.caption?.text === "string" ? media.caption.text.trim() : "";
    const ad = !!(node.ad || node.ad4ad_in_webfeed || media.is_ad || media.is_paid_partnership);
    const video = media.media_type === 2 || media.product_type === "clips";
    cards.push({
      key,
      url: `https://www.instagram.com/p/${key}/`,
      title: (caption || author || key).slice(0, 120),
      author,
      ad,
      adLabel: ad ? "赞助内容" : "",
      likes: !media.like_and_view_counts_disabled && Number.isInteger(media.like_count) ? media.like_count : -1,
      media: video ? "video" : "image",
      ...(media.carousel_media?.length ? { imageCount: media.carousel_media.length } : {})
    });
    seen.add(key);
  }
  const info = connection.page_info || {};
  const next = typeof info.end_cursor === "string" ? info.end_cursor : "";
  const hasNext = info.has_next_page === true && !!next && next !== after;
  return { ok: true, cards, cursor: hasNext ? next : "", hasNext };
}
