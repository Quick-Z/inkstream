/** 掘金沸点运营（开发者版）。广场的「最新」列表没有关键词参数，整条正文在本地匹配。 */
const feed = "https://juejin.cn/pins/new";

function pinUrl(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return url.origin === "https://juejin.cn" && !url.username && !url.password ? url : null;
}

export const juejinPinOperations = {
  label: "掘金沸点",
  homeUrl: () => feed,
  searchUrl: () => feed,
  localFilter: true,
  textLabel: "沸点正文",
  isSearch: url => /^\/pins\/new\/?$/.test(pinUrl(url)?.pathname),
  validCard({ url, key }) {
    return typeof key === "string" && /^\d+$/.test(key) && pinUrl(url)?.pathname.replace(/\/$/, "") === "/pin/" + key;
  },
  scan: juejinPinStep,
  step: juejinPinStep,
  checkDetail: juejinPinDetail
};

// Chrome 按源码序列化。扫描与点击前复查共用同一个卡片解析器，编号全程用字符串。
export async function juejinPinStep(_keyword, action = "scan", post = null) {
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden" &&
    !el.closest('[hidden], [aria-hidden="true"], [inert]');
  const text = el => (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
  const shown = selector => [...document.querySelectorAll(selector)].some(visible);
  const stop = reason => ({ status: "stop", reason });
  const skip = reason => ({ status: "skipped", reason });
  function blocked() {
    if (location.origin !== "https://juejin.cn" || !/^\/pins\/new\/?$/.test(location.pathname)) return stop("已离开最新沸点列表");
    if (shown('.captcha, .verify-modal, iframe[src*="captcha" i], input[autocomplete="one-time-code"]')) return stop("请先完成掘金验证");
    if (shown('.auth-modal, .login-modal, input[type="password"]') ||
        ((action === "like" || action === "preview") && shown(".main-header.unauthorized .login-button, .pin-editor .loginmask"))) {
      return stop("请先登录掘金，再重新开始");
    }
    if ([...document.querySelectorAll('.byte-message, .alert-list .alert, [role="alert"]')].some(el =>
      visible(el) && /频繁|受限|验证|失败|异常|稍后|登录|绑定手机/.test(text(el)))) return stop("掘金提示操作受限或失败，请检查页面");
    return null;
  }

  const list = () => [...document.querySelectorAll(".pin-list-wrap .pin-list > li > .pin[data-pin-id]")].filter(visible);
  function read(card) {
    const key = card.dataset.pinId;
    const links = card.querySelectorAll(":scope > .pin-header .meta-box a[href]");
    if (!/^\d+$/.test(key) || links.length !== 1 || card.querySelector(".pin[data-pin-id]")) return null;
    const link = links[0];
    if (link.origin !== location.origin || link.username || link.password || link.pathname.replace(/\/$/, "") !== "/pin/" + key) return null;
    const body = card.querySelector(":scope > .pin-content-row .content-box > .content");
    if (!visible(body)) return null;
    const title = text(body);
    if (!title) return null;
    return {
      key, url: location.origin + "/pin/" + key, title,
      author: text(card.querySelector(":scope > .pin-header .username")),
      ad: !!card.querySelector('.ad-tag, .advertisement, [aria-label="广告"], [data-ad-id]')
    };
  }
  const issue = blocked();
  if (issue) return issue;
  if (action === "guard" || action === "next") {
    if (action === "next") list().at(-1)?.scrollIntoView({ block: "end", behavior: "instant" });
    return { status: "ready", empty: !list().length && shown(".pin-list-view .common-empty, .pin-list-wrap .empty") };
  }
  if (action === "scan") return { cards: list().map(read).filter(Boolean) };

  // 沸点的点赞按钮和每条评论的点赞按钮各自独立。只在原卡片底部找前者。
  function locate() {
    const cards = list().filter(el => el.dataset.pinId === post.key);
    if (cards.length !== 1) return null;
    const data = read(cards[0]);
    if (!data || data.title !== post.title || data.ad) return null;
    const buttons = cards[0].querySelectorAll(":scope > .pin-action-row > .action-box > .like-action");
    const button = buttons[0];
    if (buttons.length !== 1 || !visible(button) || button.closest('a, [disabled], [aria-disabled="true"], .disabled') ||
        getComputedStyle(button).pointerEvents === "none") return null;
    const icons = button.querySelectorAll(".action-title-box > .icon");
    if (icons.length !== 1 || !visible(icons[0].parentElement)) return null;
    const active = button.classList.contains("active");
    const liked = icons[0].classList.contains("LikeActive");
    const plain = icons[0].classList.contains("Like");
    const pressed = button.getAttribute("aria-pressed");
    if (liked === plain || liked !== active || (pressed !== null && pressed !== String(liked))) return null;
    return { button: icons[0].parentElement, liked };
  }

  const target = locate();
  if (!target) return skip("无法确认沸点或点赞状态");
  if (target.liked) return skip("已经点过赞");
  if (action !== "like") return { status: "preview" };
  if (post.until && Date.now() >= post.until) return stop("工作时段已结束");
  target.button.click();
  let confirmed = false;
  for (let i = 0; i < 6; i++) {
    await new Promise(resolve => setTimeout(resolve, 600));
    const warning = blocked();
    if (warning) return { status: "failed", reason: warning.reason };
    const liked = locate()?.liked === true;
    if (confirmed && liked) return { status: "liked" };
    confirmed = liked;
  }
  return { status: "failed", reason: "沸点点赞结果未确认，请核对原帖" };
}

/** 详情页右侧也有推荐沸点，只读取正文区的唯一主帖。 */
export function juejinPinDetail({ key, title }) {
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden" &&
    !el.closest('[hidden], [aria-hidden="true"], [inert]');
  if (location.origin !== "https://juejin.cn" || location.pathname.replace(/\/$/, "") !== "/pin/" + key) {
    return { status: "stop", reason: "沸点详情页已切换" };
  }
  if ([...document.querySelectorAll('.captcha, .verify-modal, iframe[src*="captcha" i], .auth-modal, .login-modal, input[type="password"]')].some(visible)) {
    return { status: "stop", reason: "请在掘金登录或完成验证" };
  }
  const cards = [...document.querySelectorAll(".pin-view > .main-area > .pin-card[data-pin-id]")].filter(visible);
  if (!cards.length) return { status: "loading" };
  const card = cards[0];
  if (cards.length !== 1 || card.dataset.pinId !== key) return { status: "stop", reason: "未能确认当前沸点" };
  const body = card.querySelector(":scope > .pin-content-row .content-box > .content");
  if (!visible(body)) return { status: "loading" };
  if ((body.innerText || body.textContent || "").replace(/\s+/g, " ").trim() !== title) {
    return { status: "skipped", reason: "沸点正文已变化" };
  }
  if (card.querySelector('.ad-tag, .advertisement, [aria-label="广告"], [data-ad-id]')) return { status: "skipped", reason: "平台标记为广告" };
  return { status: "opened" };
}
