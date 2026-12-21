/** 小红书运营（开发者版）。搜索地址和只读扫描沿用采集器，只有运营页会注入下面的交互函数。 */
import { FEEDS } from "./feed-scan.js";

export const xhsOperations = {
  label: FEEDS.xhs.label,
  homeUrl: FEEDS.xhs.homeUrl,
  searchUrl: FEEDS.xhs.searchUrl,
  scan: FEEDS.xhs.scan,
  isSearch(url, keyword) {
    if (!URL.canParse(url)) return false;
    const u = new URL(url);
    return u.origin === "https://www.xiaohongshu.com" && !u.username && !u.password && /^\/search_result\/?$/.test(u.pathname) &&
      u.searchParams.get("keyword") === keyword;
  },
  validCard({ url, key }) {
    if (!URL.canParse(url) || !/^[a-z0-9]+$/i.test(key)) return false;
    const u = new URL(url);
    const path = u.pathname.replace(/\/$/, "");
    return u.origin === "https://www.xiaohongshu.com" && !u.username && !u.password &&
      (path === `/explore/${key}` || path === `/discovery/item/${key}`);
  },
  step: xhsLikeStep,
  checkDetail: xhsBrowseDetail
};

/** 临时详情页只核对原帖与标题，既不读取点赞按钮，也不执行点击。 */
export function xhsBrowseDetail({ key, title }) {
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden" &&
    !el.closest('[hidden], [aria-hidden="true"], [inert]');
  const shown = selector => [...document.querySelectorAll(selector)].some(visible);
  const id = location.pathname.match(/^\/(?:explore|discovery\/item)\/([a-z0-9]+)\/?$/i)?.[1];
  if (location.origin !== "https://www.xiaohongshu.com" || id !== key) return { status: "stop", reason: "帖子已切换" };
  if (shown('.captcha, #captcha, .verify-modal, [class*="captcha" i], iframe[src*="captcha" i], .reds-modal-open.login-modal, .login-modal .login-container')) {
    return { status: "stop", reason: "请在详情页登录或完成验证" };
  }
  if (shown(".error-page, .access-denied")) return { status: "stop", reason: "详情页不可用，请检查页面提示" };
  const heading = [...document.querySelectorAll("#detail-title")].find(visible);
  if (!heading) return { status: "loading" };
  if (heading.textContent.replace(/\s+/g, " ").trim() !== title) return { status: "skipped", reason: "详情标题已变化" };
  return { status: "opened" };
}

/** 由 Chrome 单独序列化到搜索页的隔离环境。每次最多点一张卡，点击后只观察，不重试。 */
export async function xhsLikeStep(keyword, action, post) {
  const visible = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const shown = (selector) => [...document.querySelectorAll(selector)].some(visible);
  const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  function blocked() {
    const url = new URL(location.href);
    if (url.origin !== "https://www.xiaohongshu.com" || !/^\/search_result\/?$/.test(url.pathname) ||
        url.searchParams.get("keyword") !== keyword) return { status: "stop", reason: "搜索页已切换" };
    if (shown('.captcha, #captcha, .verify-modal, [class*="captcha" i], iframe[src*="captcha" i], iframe[src*="verify" i]')) {
      return { status: "verify", reason: "请在小红书完成安全验证后重新开始" };
    }
    // 只认真正打开的登录弹窗。普通页面上的「登录」按钮不是登录失败，不能再用它判定登录状态。
    const loginModal = [...document.querySelectorAll(".login-modal, .reds-modal.login-modal")].find((el) => {
      if (!visible(el)) return false;
      return el.classList.contains("reds-modal-open") || !!el.querySelector(".login-container");
    });
    const loginText = text(loginModal || document.querySelector(".login-container"));
    if (loginModal && /登录后查看搜索结果|可用.*扫码|手机号登录|我已阅读并同意/.test(loginText)) {
      return { status: "login", reason: "请在已打开的小红书搜索页完成扫码登录" };
    }
    const tips = document.querySelectorAll('.reds-toast, .toast, [role="alert"], .error-page');
    if ([...tips].some((el) => visible(el) && /频繁|受限|验证|异常|失败|稍后再试/.test(text(el)))) {
      return { status: "stop", reason: "小红书提示操作受限或失败，请检查搜索页" };
    }
    return null;
  }
  const reason = blocked();
  if (reason) return reason;
  if (action === "guard" || action === "next") {
    if (action === "next") {
      const cards = document.querySelectorAll("section.note-item, div.note-item");
      const last = cards[cards.length - 1];
      if (last) last.scrollIntoView({ block: "end", behavior: "instant" });
    }
    return { status: "ready", empty: shown(".search-empty, .empty-result, .no-result") };
  }

  // 虚拟列表可能复用同一个 DOM 节点。每次都按站内链接和完整标题重新定位，排除广告和嵌套卡片。
  function buttonForPost() {
    for (const card of document.querySelectorAll("section.note-item, div.note-item")) {
      if (text(card.querySelector(".footer .title, a.title, .title")) !== post.title) continue;
      const ids = new Set();
      for (const a of card.querySelectorAll("a[href]")) {
        if (a.origin !== location.origin) continue;
        const match = a.pathname.match(/^\/(?:search_result|explore|discovery\/item)\/([a-z0-9]+)\/?$/i);
        if (match) ids.add(match[1]);
      }
      if (ids.size !== 1 || !ids.has(post.key)) continue;
      if (card.querySelector('.note-item, [aria-label="广告"], [aria-label="Sponsored" i], [aria-label="Ad" i]') ||
          [...card.querySelectorAll("span, div, i, em, p")].some((el) => /^(广告|赞助|推广|赞助内容|Sponsored|Ad|Promoted)$/i.test(text(el)))) return null;
      const buttons = card.querySelectorAll(".footer .like-wrapper");
      const btn = buttons[0];
      if (buttons.length === 1 && visible(btn) && getComputedStyle(btn).pointerEvents !== "none" &&
          !btn.closest('a, [hidden], [inert], [disabled], [aria-disabled="true"]')) return btn;
    }
    return null;
  }
  function state(btn) {
    if (!btn) return "unknown";
    // 未点赞的空心图标也有 like-active 类，只有明确的图标或按下状态才可信。
    const use = btn.querySelector(".like-icon use") || btn.querySelector("svg use");
    const icon = use?.getAttribute("href") || use?.getAttribute("xlink:href");
    if (icon && !["#liked", "#like_b", "#like"].includes(icon)) return "unknown";
    const pressed = btn.getAttribute("aria-pressed");
    const label = btn.getAttribute("aria-label") || "";
    const liked = icon === "#liked" || pressed === "true" || /取消赞|取消点赞|已点赞|unlike/i.test(label);
    const unliked = icon === "#like_b" || icon === "#like" || pressed === "false" || /^(点赞|赞|like)$/i.test(label);
    if (liked === unliked) return "unknown";
    return liked ? "liked" : "unliked";
  }
  const btn = buttonForPost();
  const before = state(btn);
  if (before === "liked") return { status: "skipped", reason: "已经点过赞" };
  if (before !== "unliked") return { status: "skipped", reason: "无法确认帖子或点赞状态" };
  if (action !== "like") return { status: "preview" };

  if (post.until && Date.now() >= post.until) return { status: "stop", reason: "工作时段已结束" };
  btn.click();
  // 等待页面更新，避免将点击事件本身当成成功。登录弹窗及失败提示优先于心形图标。
  let lastLiked = false;
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const error = blocked();
    if (error) return error.status === "stop" ? { status: "failed", reason: error.reason } : error;
    const liked = state(buttonForPost()) === "liked";
    if (lastLiked && liked) return { status: "liked" };
    lastLiked = liked;
  }
  return { status: "failed", reason: "未确认点赞结果，请检查原帖" };
}
