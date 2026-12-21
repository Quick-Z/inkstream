/** Instagram 运营（开发者版）。批量采集和 Agent 只共享只读网格扫描器。 */
import { FEEDS } from "./feed-scan.js";

function instagramUrl(value) {
  if (!URL.canParse(value)) return null;
  const u = new URL(value);
  return u.origin === "https://www.instagram.com" && !u.username && !u.password ? u : null;
}

export const instagramOperations = {
  label: FEEDS.instagram.label,
  homeUrl: FEEDS.instagram.homeUrl,
  searchUrl: FEEDS.instagram.searchUrl,
  scan: FEEDS.instagram.scan,
  requiresDetail: true,
  isSearch(url, keyword) {
    const u = instagramUrl(url);
    return !!u && /^\/explore\/search\/keyword\/?$/.test(u.pathname) && u.searchParams.get("q") === keyword;
  },
  isLoginWall(url) {
    const u = instagramUrl(url);
    return !!u && /^\/(?:accounts\/login|challenge|checkpoint)(?:\/|$)/.test(u.pathname);
  },
  validCard({ url, key }) {
    const u = instagramUrl(url);
    return !!u && !!key && u.pathname.match(/^\/(?:p|reel|tv)\/([\w-]+)\/?$/)?.[1] === key;
  },
  step: instagramLikeStep
};

/** Chrome 将整个函数序列化到搜索页的隔离环境。打开帖子与实际点击分两次注入，期间可停止。 */
export async function instagramLikeStep(keyword, action, post) {
  const visible = (el) => !!el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden" &&
    !el.closest('[hidden], [inert], [aria-hidden="true"]');
  const text = (el) => (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const stop = (reason) => ({ status: "stop", reason });
  const skip = (reason) => ({ status: "skipped", reason });
  const onGrid = () => /^\/explore\/search\/keyword\/?$/.test(location.pathname) &&
    new URL(location.href).searchParams.get("q") === keyword;
  const keyOf = (link) => link.origin === location.origin && !link.username && !link.password &&
    link.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)\/?$/)?.[1];
  const dialogs = () => [...document.querySelectorAll('[role="dialog"]')].filter(visible);
  const gridLinks = () => [...document.querySelectorAll('main a[href], [role="main"] a[href]')]
    .filter((a) => keyOf(a) && !a.closest('aside, nav, [role="navigation"], [role="dialog"]'));
  function blocked() {
    if (location.origin !== "https://www.instagram.com") return stop("页面已切换");
    if (/^\/(?:challenge|checkpoint|accounts\/suspended)(?:\/|$)/.test(location.pathname) ||
        [...document.querySelectorAll('iframe[src*="captcha" i], input[autocomplete="one-time-code"]')].some(visible)) {
      return stop("请在 Instagram 完成验证后重新开始");
    }
    if (/^\/accounts\/login(?:\/|$)/.test(location.pathname) ||
        [...document.querySelectorAll('input[type="password"], form[action*="/accounts/login"]')].some(visible)) {
      return stop("请先登录 Instagram，再重新开始");
    }
    const tips = [...document.querySelectorAll('[role="alert"], [role="alertdialog"], [role="status"], [role="dialog"]')];
    for (const el of tips) {
      if (!visible(el) || el.querySelector("article")) continue;
      if (/稍后再试|稍後再試|操作受限|限制.*频率|限制.*頻率|操作被阻止|无法点赞|请重试|安全验证|try again later|action blocked|we restrict|couldn.t like|please wait a few minutes|confirm your identity/i.test(text(el))) {
        return stop("Instagram 提示操作受限或失败，请检查页面");
      }
    }
    return null;
  }

  // 帖子详情有很多评论的爱心。用当前地址和帖子的时间链接交叉确认，再限定在正文的互动栏。
  function articleForPost() {
    if (keyOf(location) !== post.key) return null;
    const layers = dialogs();
    if (layers.length !== 1) return null;
    const articles = [...layers[0].querySelectorAll("article")].filter(visible);
    if (articles.length !== 1) return null;
    const article = articles[0];
    const ids = new Set([...article.querySelectorAll("a[href]")].filter((link) => link.querySelector("time")).map(keyOf).filter(Boolean));
    return ids.size === 1 && ids.has(post.key) ? article : null;
  }
  function readPost(article) {
    const header = article.querySelector("header");
    const author = [...(header?.querySelectorAll("a[href]") || [])].find((a) =>
      a.origin === location.origin && /^\/[\w.]+\/?$/.test(a.pathname))?.pathname.replaceAll("/", "") || "";
    const caption = article.querySelector('h1, [data-testid="post-caption"]');
    const promo = /^(?:广告|廣告|赞助|贊助|推广|赞助内容|贊助商廣告|Sponsored|Ad|Paid partnership(?: with .+)?|.*付费合作.*|.*付費合作.*)$/i;
    const ad = [...article.querySelectorAll("header, header span, header div, [aria-label]")].some((el) =>
      promo.test(el.getAttribute("aria-label") || "") || (el.closest("header") && promo.test(text(el))));
    return { title: visible(caption) ? text(caption) : "", author, ad };
  }
  function heart(article) {
    if (!article) return null;
    const found = [];
    for (const icon of article.querySelectorAll("section svg[aria-label]")) {
      if (icon.closest('li, ul, [role="listitem"], header, a') || !visible(icon)) continue;
      const label = icon.getAttribute("aria-label").trim();
      const liked = /^(?:unlike|取消赞|取消点赞|收回赞|已点赞|取消讚|收回讚)$/i.test(label);
      if (!liked && !/^(?:like|赞|讚|点赞|按讚)$/i.test(label)) continue;
      const button = icon.closest('button, [role="button"]');
      if (!button || !button.closest("section") || !visible(button) || button.closest('[disabled], [aria-disabled="true"]') ||
          getComputedStyle(button).pointerEvents === "none") return null;
      const pressed = button.getAttribute("aria-pressed");
      if (pressed !== null && pressed !== String(liked)) return null;
      found.push({ button, liked });
    }
    return found.length === 1 ? found[0] : null;
  }

  const issue = blocked();
  if (issue) return issue;
  if (action === "guard" || action === "next" || action === "open") {
    if (!onGrid() || dialogs().length) return stop("搜索页已切换或出现弹窗，请检查页面");
    if (action === "guard") {
      const root = document.querySelector('main, [role="main"]');
      return { status: "ready", empty: !gridLinks().length && /未找到结果|没有找到结果|找不到结果|no results found/i.test(text(root)) };
    }
    if (action === "next") {
      gridLinks().at(-1)?.scrollIntoView({ block: "end", behavior: "instant" });
      return { status: "ready" };
    }
    const link = gridLinks().find((a) => keyOf(a) === post.key && visible(a) && (!a.target || a.target === "_self"));
    if (!link) return skip("搜索结果已变化");
    link.click();
    for (let i = 0; i < 24; i++) {
      await wait(250);
      const error = blocked();
      if (error) return error;
      if (!onGrid() && keyOf(location) !== post.key) return stop("帖子已切换");
      const article = articleForPost();
      if (!article) continue;
      const detail = readPost(article);
      if ((detail.title && (post.readOnly || heart(article))) || i >= 8) return { status: "opened", ...detail };
    }
    return stop("未能确认帖子详情，请检查页面或登录状态");
  }

  if (action === "back") {
    if (!articleForPost()) return stop("帖子已切换，已停止");
    history.back();
    for (let i = 0; i < 20; i++) {
      await wait(200);
      const error = blocked();
      if (error) return error;
      if (onGrid() && !dialogs().length) return { status: "ready" };
    }
    return stop("未能返回原搜索页");
  }

  const article = articleForPost();
  if (!article) return stop("未能确认当前帖子，已停止");
  const detail = readPost(article);
  if (!detail.title || detail.title !== post.title) return skip("配文已变化");
  if (detail.ad) return skip("平台标记为广告");
  if (action === "browse") return { status: "browsed" };
  const before = heart(article);
  if (!before) return skip("无法确认帖子或点赞状态");
  if (before.liked) return skip("已经点过赞");
  if (action !== "like") return { status: "preview" };

  if (post.until && Date.now() >= post.until) return stop("工作时段已结束");
  before.button.click();
  // 只点击一次。等待界面稳定，遇到登录提示、操作受限或结果不明时不继续。
  let lastLiked = false;
  for (let i = 0; i < 5; i++) {
    await wait(700);
    const error = blocked();
    if (error) return { status: "failed", reason: error.reason };
    const liked = heart(articleForPost())?.liked === true;
    if (lastLiked && liked) return { status: "liked" };
    lastLiked = liked;
  }
  return { status: "failed", reason: "未确认点赞结果，请检查原帖" };
}
