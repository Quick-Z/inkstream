/**
 * 墨川 — 在已开启悬浮按钮的平台，用户点击才转存单条帖子。
 * 跑在隔离世界，只发消息给后台，不在页面里做任何写操作。DOM 用 Shadow DOM 隔离，
 * 免得平台自己的样式把按钮挤变形。
 */
(() => {
  // 插件重载 / 补注入时别装两套；旧实例还连着扩展就只让它重读一次设置
  const prev = window.__inkstreamInlineButtons;
  if (prev && typeof prev.alive === "function" && prev.alive()) {
    try {
      prev.refresh();
    } catch (e) {
      /* ignore */
    }
    return;
  }

  const SETTINGS_KEY = "inkstream:inline-platforms";
  const HOST_ATTR = "data-inkstream-inline";

  function hostPlatform() {
    const host = location.hostname.toLowerCase();
    if (host.endsWith("instagram.com")) return "instagram";
    if (host.endsWith("xiaohongshu.com")) return "xhs";
    if (host === "x.com" || host.endsWith(".x.com") || host.endsWith("twitter.com")) return "x";
    if (host.endsWith("facebook.com")) return "facebook";
    if (host === "reddit.com" || host.endsWith(".reddit.com")) return "reddit";
    /* @dev-only */ if (host === "feishu.cn" || host.endsWith(".feishu.cn")) return "feishu"; /* @end-dev-only */
    return "";
  }

  const PLATFORM = hostPlatform();
  if (!PLATFORM) return;

  let enabled = false;
  let observer = null;
  let scanTimer = null;
  let sweepTimer = null;
  const tasks = new Map(); // 后台任务 id -> { panel, mode, timer }
  let toastTimer = null;
  let toastHost = null;

  function alive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  window.__inkstreamInlineButtons = { alive, refresh: loadSetting };

  /* ------------------------------------------------------------------ */
  /* 样式                                                                */
  /* ------------------------------------------------------------------ */

  const PANEL_CSS = `
    :host {
      all: initial;
    }
    .wrap {
      display: inline-flex;
      align-items: stretch;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 999px;
      background: rgba(18, 18, 18, 0.78);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.24);
      backdrop-filter: blur(14px) saturate(1.5);
      -webkit-backdrop-filter: blur(14px) saturate(1.5);
      overflow: hidden;
      opacity: 0;
      transform: translateY(-4px) scale(0.98);
      pointer-events: none;
      transition: opacity 0.16s ease, transform 0.16s ease;
    }
    :host(.is-visible) .wrap {
      opacity: 1;
      transform: translateY(0) scale(1);
      pointer-events: auto;
    }
    .btn {
      appearance: none;
      -webkit-appearance: none;
      border: 0;
      background: transparent;
      color: #fff;
      border-radius: 0;
      height: 28px;
      padding: 0 11px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      font-size: 12px;
      font-weight: 600;
      line-height: 1;
      letter-spacing: 0.01em;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.14s ease, opacity 0.14s ease;
    }
    .btn + .btn { box-shadow: inset 1px 0 0 rgba(255, 255, 255, 0.18); }
    .btn:hover { background: rgba(255, 255, 255, 0.14); }
    .btn:active { background: rgba(255, 255, 255, 0.2); }
    .btn:focus-visible { outline: 2px solid #4f9cf9; outline-offset: -2px; }
    .btn[disabled] { cursor: progress; opacity: 0.6; }
    .btn[data-state="done"] { background: rgba(15, 123, 108, 0.92); opacity: 1; }
    .btn[data-state="error"] { background: rgba(176, 59, 59, 0.94); opacity: 1; }
    .btn[data-state="running"] { background: rgba(35, 131, 226, 0.9); opacity: 1; }
    .ico { width: 12px; height: 12px; display: block; flex: 0 0 auto; }
    .stack {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 6px;
      pointer-events: none;
    }
    .notice {
      display: flex;
      align-items: center;
      gap: 4px;
      max-width: 280px;
      padding: 5px 9px;
      border-radius: 999px;
      background: rgba(15, 123, 108, 0.92);
      box-shadow: 0 3px 12px rgba(0, 0, 0, 0.2);
      color: #fff;
      font-size: 11.5px;
      font-weight: 600;
      line-height: 1.15;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      opacity: 0;
      transform: translateY(-3px);
      pointer-events: none;
      transition: opacity 0.2s ease, transform 0.2s ease;
    }
    .notice.show { opacity: 1; transform: translateY(0); }
    .notice[data-tone="warn"] { background: rgba(138, 93, 15, 0.94); }
    .notice .ico { width: 11px; height: 11px; }
  `;

  const TOAST_CSS = `
    :host { all: initial; }
    .toast {
      position: fixed;
      left: 50%;
      bottom: 34px;
      transform: translate(-50%, 10px);
      opacity: 0;
      pointer-events: none;
      max-width: min(420px, calc(100vw - 48px));
      padding: 9px 14px;
      border-radius: 10px;
      background: rgba(24, 24, 24, 0.94);
      color: #fff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 12.5px;
      line-height: 1.55;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.32);
      transition: opacity 0.2s ease, transform 0.2s ease;
      z-index: 2147483001;
    }
    .toast.show { opacity: 1; transform: translate(-50%, 0); }
    .toast[data-tone="error"] { background: rgba(176, 59, 59, 0.96); }
    .toast[data-tone="success"] { background: rgba(15, 123, 108, 0.96); }
  `;

  /** 用 constructable stylesheet，绕开页面 CSP 对 <style> 的限制；老浏览器退回 <style> */
  function applyShadowStyles(shadow, css) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [sheet];
      return;
    } catch (e) {
      /* 退回下面的 style 标签 */
    }
    const style = document.createElement("style");
    style.textContent = css;
    shadow.appendChild(style);
  }

  /* ------------------------------------------------------------------ */
  /* 帖子定位                                                            */
  /* ------------------------------------------------------------------ */

  function absoluteAnchor(a, node, hostRe, pathRe) {
    if (!a || !node.contains(a)) return null;
    let u = null;
    try {
      u = new URL(a.getAttribute("href"), location.origin);
    } catch (e) {
      return null;
    }
    if (u.protocol !== "https:") return null;
    if (!hostRe.test(u.hostname.toLowerCase())) return null;
    if (!pathRe.test(u.pathname)) return null;
    return u;
  }

  function instagramPostUrl(node) {
    const time = node.querySelector("time");
    const fromTime = time && absoluteAnchor(time.closest("a[href]"), node, /(^|\.)instagram\.com$/, /^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+/);
    if (fromTime) return `https://www.instagram.com${fromTime.pathname.match(/^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+/)[0]}/`;
    for (const a of node.querySelectorAll('a[href^="/p/"], a[href^="/reel/"], a[href^="/tv/"]')) {
      const u = absoluteAnchor(a, node, /(^|\.)instagram\.com$/, /^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+/);
      if (u) return `https://www.instagram.com${u.pathname.match(/^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+/)[0]}/`;
    }
    return "";
  }

  /* @dev-only */
  /** 飞书一页就是一篇文档，按钮指向当前知识库 / 云文档地址（去掉查询串和锚点，避免重复收藏） */
  function feishuDocUrl() {
    try {
      const u = new URL(location.href);
      const host = u.hostname.toLowerCase();
      if (host !== "feishu.cn" && !host.endsWith(".feishu.cn")) return "";
      if (!/^\/(?:wiki|docx|docs)\/[A-Za-z0-9]+/.test(u.pathname)) return "";
      return `${u.origin}${u.pathname}`;
    } catch (e) {
      return "";
    }
  }

  function feishuContainers() {
    if (!feishuDocUrl()) return [];
    const root =
      document.querySelector(".page-main") ||
      document.querySelector("#innerdocbody") ||
      document.querySelector(".docx-editor") ||
      document.querySelector(".etherpad-container");
    return root ? [root] : [];
  }

  /* @end-dev-only */

  function xhsPostUrl(node) {
    const hits = [];
    for (const a of node.querySelectorAll("a[href]")) {
      const u = absoluteAnchor(a, node, /(^|\.)xiaohongshu\.com$/, /^\/(?:explore|discovery\/item)\/[0-9a-z]+/i);
      if (u) hits.push(u);
    }
    // 首页里的笔记链接带 xsec_token，丢了可能会打不开；优先带 token 的那条
    const withToken = hits.find((u) => /[?&]xsec_token=/.test(u.search));
    const hit = withToken || hits[0];
    if (hit) return hit.href.split("#")[0];
    // 笔记详情页里没有指向自己的链接，直接用地址栏
    if (node.__inkstreamXhsDetail) return location.href.split("#")[0];
    return "";
  }

  function xPostUrl(node) {
    const time = node.querySelector("time");
    const fromTime = time && absoluteAnchor(time.closest("a[href]"), node, /(^|\.)(x\.com|twitter\.com)$/, /^\/[^/]+\/status\/\d+/);
    if (fromTime) return `https://x.com${fromTime.pathname}`;
    for (const a of node.querySelectorAll('a[href*="/status/"]')) {
      const u = absoluteAnchor(a, node, /(^|\.)(x\.com|twitter\.com)$/, /^\/[^/]+\/status\/\d+/);
      if (u) return `https://x.com${u.pathname}`;
    }
    return "";
  }

  function facebookPostUrl(node) {
    const selectors = [
      'a[href*="/posts/"]',
      'a[href*="permalink.php"]',
      'a[href*="story_fbid="]',
      'a[href*="/videos/"]',
      'a[href*="/reel/"]',
      'a[href*="/photo"]'
    ];
    for (const sel of selectors) {
      for (const a of node.querySelectorAll(sel)) {
        const u = absoluteAnchor(a, node, /(^|\.)facebook\.com$/, /.*/);
        if (u) return u.href.split("#")[0];
      }
    }
    return "";
  }

  /** shreddit-post 自己带着 permalink，不用在 shadow DOM 里找标题链接 */
  function redditPostUrl(node) {
    const permalink = node.getAttribute("permalink") || "";
    if (permalink) {
      try {
        return new URL(permalink, location.origin).href.split("#")[0];
      } catch (e) {
        /* 继续找内部的链接 */
      }
    }
    for (const a of node.querySelectorAll('a[href*="/comments/"]')) {
      const u = absoluteAnchor(a, node, /(^|\.)reddit\.com$/, /\/comments\/[a-z0-9]+/i);
      if (u) return u.href.split("#")[0];
    }
    return "";
  }

  /**
   * Reddit 的按钮要压在正文媒体（图片 / 视频 / 轮播）的右上角，
   * 不要盖住标题；纯文字帖就贴在正文顶部，没有正文时落在标题下方。
   */
  function redditButtonAt(article) {
    const pr = article.getBoundingClientRect();
    const media = article.querySelector('[slot="post-media-container"]');
    if (media) {
      const r = media.getBoundingClientRect();
      if (r.width > 40 && r.height > 40) {
        return {
          top: Math.max(8, r.top - pr.top + 12),
          right: Math.max(10, pr.right - r.right + 10)
        };
      }
    }
    const body = article.querySelector('[slot="text-body"]');
    const br = body && body.getBoundingClientRect();
    if (br && br.width > 40) return { top: Math.max(8, br.top - pr.top + 8), right: 18 };
    const title = article.querySelector('[slot="title"]');
    const tr = title && title.getBoundingClientRect();
    if (tr && tr.height > 1) return { top: Math.max(8, tr.top - pr.top + 8), right: 18 };
    return { top: 56, right: 18 };
  }

  /** 同一个容器可能有嵌套（例如 FB 的评论也在 role=article 里），只给最外层加按钮 */
  function outermost(nodes) {
    const list = [...nodes];
    const set = new Set(list);
    return list.filter((node) => {
      let p = node.parentElement;
      while (p) {
        if (set.has(p)) return false;
        p = p.parentElement;
      }
      return true;
    });
  }

  function xhsContainers() {
    let nodes = [...document.querySelectorAll("section.note-item, div.note-item")];
    if (/^\/(?:explore|discovery\/item)\//i.test(location.pathname)) {
      const detail = document.querySelector("#noteContainer, .note-container");
      if (detail) {
        detail.__inkstreamXhsDetail = true;
        nodes.push(detail);
      }
    }
    if (!nodes.length) {
      const set = new Set();
      document.querySelectorAll('a[href*="/explore/"], a[href*="/discovery/item/"]').forEach((a) => {
        const box = a.closest("section, li, article") || a.parentElement;
        if (box) set.add(box);
      });
      nodes = [...set];
    }
    return outermost(nodes);
  }

  const CONFIG = {
    instagram: { top: 64, containers: () => outermost(document.querySelectorAll("article")), postUrlOf: instagramPostUrl },
    xhs: { top: 8, containers: xhsContainers, postUrlOf: xhsPostUrl },
    x: {
      top: 54,
      containers: () => {
        let nodes = [...document.querySelectorAll('article[data-testid="tweet"]')];
        if (!nodes.length) nodes = [...document.querySelectorAll("article")];
        return outermost(nodes);
      },
      postUrlOf: xPostUrl
    },
    facebook: {
      top: 58,
      containers: () => outermost(document.querySelectorAll('div[role="article"]')),
      postUrlOf: facebookPostUrl
    },
    reddit: {
      top: 56,
      at: redditButtonAt,
      containers: () => outermost(document.querySelectorAll("shreddit-post")),
      postUrlOf: redditPostUrl
    },
    /* @dev-only */
    feishu: {
      top: 76,
      right: 24,
      fixed: true,
      always: true,
      containers: feishuContainers,
      postUrlOf: feishuDocUrl
    }
    /* @end-dev-only */
  }[PLATFORM];

  function ensurePositioned(node) {
    try {
      if (getComputedStyle(node).position === "static") {
        node.style.setProperty("position", "relative", "important");
      }
    } catch (e) {
      node.style.setProperty("position", "relative", "important");
    }
  }

  /* ------------------------------------------------------------------ */
  /* 按钮                                                                */
  /* ------------------------------------------------------------------ */

  const SAVE_ICON =
    '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5h12v17l-6-4.2-6 4.2z"/></svg>';
  /* @dev-only */
  const DOWN_ICON =
    '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4.5 20h15"/></svg>';
  /* @end-dev-only */
  const CHECK_ICON =
    '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

  function makeButton(mode, label, icon) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.dataset.mode = mode;
    btn.dataset.label = label;
    btn.title = "转存可见文字和来源到本地素材库";
    btn.setAttribute("aria-label", btn.title);
    /* @dev-only */
    btn.setAttribute("aria-label", mode === "save" ? "转存到墨川素材库" : "下载到本地");
    btn.title = mode === "save" ? "存入墨川素材库" : "打包成 zip 下载到本地，不占素材库";
    /* @end-dev-only */
    btn.innerHTML = `${icon}<span>${label}</span>`;
    return btn;
  }

  /** 鼠标进入帖子才显示按钮组，移开就收起来；键盘把焦点移进来时也显示 */
  function bindHover(host, article) {
    const show = () => {
      if (typeof host.__inkstreamPlace === "function") {
        try {
          host.__inkstreamPlace();
        } catch (e) {
          /* ignore */
        }
      }
      host.classList.add("is-visible");
    };
    const hide = () => hideIfIdle(host);
    const onFocusIn = () => host.classList.add("is-visible");
    const onFocusOut = () => {
      if (!article.matches(":hover")) hide();
    };
    article.addEventListener("pointerenter", show);
    article.addEventListener("pointerleave", hide);
    host.addEventListener("focusin", onFocusIn);
    host.addEventListener("focusout", onFocusOut);
    host.__inkstreamHoverCleanup = () => {
      article.removeEventListener("pointerenter", show);
      article.removeEventListener("pointerleave", hide);
      host.removeEventListener("focusin", onFocusIn);
      host.removeEventListener("focusout", onFocusOut);
    };
    if (article.matches(":hover")) show();
  }

  /** 任务进行中（或刚结束还在展示结果）时按钮一直留在原处，别因为鼠标移开就消失 */
  function hideIfIdle(host) {
    if (!host || CONFIG.always || host.__inkstreamHold || panelBusy(host)) return;
    if (host.matches(":focus-within")) return;
    const article = host.parentElement;
    if (article && article.matches(":hover")) return;
    host.classList.remove("is-visible");
  }

  function disposeHost(host) {
    if (!host) return;
    try {
      if (typeof host.__inkstreamHoverCleanup === "function") host.__inkstreamHoverCleanup();
    } catch (e) {
      /* ignore */
    }
    if (host.__noticeTimer) clearTimeout(host.__noticeTimer);
    host.remove();
  }

  /** 帖子旁边的小提示：只在按钮下方停 2 秒多，不用整屏 toast 抢视线 */
  function showNotice(host, text, tone = "success") {
    const box = host.shadowRoot && host.shadowRoot.querySelector(".notice");
    if (!box) return;
    const label = box.querySelector("span");
    if (label) label.textContent = text;
    box.title = text;
    box.dataset.tone = tone;
    box.classList.remove("show");
    void box.offsetWidth;
    box.classList.add("show");
    if (host.__noticeTimer) clearTimeout(host.__noticeTimer);
    host.__noticeTimer = setTimeout(() => {
      host.__noticeTimer = null;
      box.classList.remove("show");
    }, 2600);
  }

  function hideNotice(host) {
    if (!host) return;
    if (host.__noticeTimer) {
      clearTimeout(host.__noticeTimer);
      host.__noticeTimer = null;
    }
    const box = host.shadowRoot && host.shadowRoot.querySelector(".notice");
    if (box) box.classList.remove("show");
  }

  /** 每个平台可以给一个函数，按帖子当前的布局算按钮位置；没给就用固定的 top / 右边距 10 */
  function placeHost(host, article) {
    /* @dev-only */
    if (CONFIG.fixed) {
      // 飞书文档页没有多条帖子的列表：直接固定在视口右上角，滚动正文时也看得到
      host.style.setProperty("position", "fixed");
      host.style.setProperty("top", `${Math.max(0, Math.round(Number(CONFIG.top) || 0))}px`);
      host.style.setProperty("right", `${Math.max(0, Math.round(Number(CONFIG.right) || 24))}px`);
      host.__inkstreamPlace = () => {};
      return;
    }
    /* @end-dev-only */
    // Reddit 的 shreddit-post 会在水合后把 position 改回 static：每次定位都确认它是包含块，
    // 否则 absolute 的按钮会以 BODY 为参照，跑到页面右边去。
    ensurePositioned(article);
    const at = typeof CONFIG.at === "function" ? CONFIG.at(article) : { top: CONFIG.top, right: 10 };
    const top = Number(at && at.top);
    const right = Number(at && at.right);
    host.style.setProperty("top", `${Number.isFinite(top) ? Math.max(0, Math.round(top)) : 56}px`);
    host.style.setProperty("right", `${Number.isFinite(right) ? Math.max(0, Math.round(right)) : 10}px`);
    host.__inkstreamPlace = () => placeHost(host, article);
  }

  function decorate(article) {
    if (!enabled || !article) return;
    const url = CONFIG.postUrlOf(article);
    const existing = article.querySelector(`:scope > [${HOST_ATTR}]`);
    if (existing) {
      // 信息流复用了同一个容器、换成了另一条帖子：把按钮指向新的帖子
      if (!url) {
        if (!panelBusy(existing)) disposeHost(existing);
      } else if (existing.dataset.url !== url && !panelBusy(existing)) {
        existing.dataset.url = url;
        hideNotice(existing);
        resetButtons(existing);
        existing.__inkstreamHold = false;
        hideIfIdle(existing);
      }
      // 图片是懒加载的，媒体位置可能在按钮建好后才变：每次扫描 / 悬停都重新算一次
      if (url && existing.dataset.url === url) placeHost(existing, article);
      return;
    }
    if (!url) return;

    if (!CONFIG.fixed) ensurePositioned(article);

    const host = document.createElement("div");
    host.setAttribute(HOST_ATTR, "");
    host.dataset.url = url;
    host.style.setProperty("position", "absolute");
    host.style.setProperty("z-index", "2147483000");
    host.style.setProperty("pointer-events", "none");
    placeHost(host, article);

    const shadow = host.attachShadow({ mode: "open" });
    applyShadowStyles(shadow, PANEL_CSS);

    const wrap = document.createElement("div");
    wrap.className = "wrap";
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", "墨川页面采集按钮");

    const saveBtn = makeButton("save", "转存", SAVE_ICON);
    saveBtn.addEventListener("click", (ev) => onTaskClick(ev, host, "save"));
    wrap.append(saveBtn);
    /* @dev-only：「下载」按钮，商店版没有（docs/打包规范.md） */
    const downBtn = makeButton("download", "下载", DOWN_ICON);
    downBtn.addEventListener("click", (ev) => onTaskClick(ev, host, "download"));
    wrap.append(downBtn);
    /* @end-dev-only */

    const notice = document.createElement("div");
    notice.className = "notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    notice.innerHTML = `${CHECK_ICON}<span></span>`;

    const stack = document.createElement("div");
    stack.className = "stack";
    stack.append(wrap, notice);
    shadow.append(stack);

    // 别让点击冒泡到平台自己的帖子链接 / 手势层（用冒泡阶段，别拦掉按钮自己的点击）
    ["pointerdown", "mousedown", "touchstart", "click"].forEach((type) => {
      host.addEventListener(type, (ev) => ev.stopPropagation());
    });

    article.appendChild(host);
    bindHover(host, article);
    if (CONFIG.always) host.classList.add("is-visible");
  }

  function buttonOf(host, mode) {
    return host.shadowRoot ? host.shadowRoot.querySelector(`.btn[data-mode="${mode}"]`) : null;
  }

  function setLabel(btn, text, state) {
    if (!btn) return;
    const label = btn.querySelector("span");
    if (label) label.textContent = text;
    if (state) btn.dataset.state = state;
    else delete btn.dataset.state;
  }

  function resetButtons(host) {
    host.shadowRoot.querySelectorAll(".btn").forEach((btn) => {
      if (!btn) return;
      btn.disabled = false;
      delete btn.dataset.state;
      setLabel(btn, btn.dataset.label || "转存");
    });
  }

  function panelBusy(host) {
    for (const row of tasks.values()) {
      if (row.panel === host) return true;
    }
    return false;
  }

  function setBusy(host, mode, text) {
    host.shadowRoot.querySelectorAll(".btn").forEach((btn) => {
      if (!btn) return;
      btn.disabled = true;
      delete btn.dataset.state;
    });
    const active = buttonOf(host, mode);
    setLabel(active, text, "running");
  }

  async function onTaskClick(ev, host, mode) {
    ev.preventDefault();
    ev.stopPropagation();
    if (!ev.isTrusted || !enabled || panelBusy(host)) return;
    if (!alive()) {
      showToast("墨川刚更新过，刷新一下这个页面再试", "error");
      return;
    }

    const url = host.dataset.url || "";
    if (!url) {
      showToast("没找到这条帖子的链接", "error");
      return;
    }

    let busyText = "转存中…";
    /* @dev-only */ if (mode === "download") busyText = "下载中…"; /* @end-dev-only */
    setBusy(host, mode, busyText);
    // 从点下这一刻就锁住按钮：即使任务还没登记、鼠标已经移开，也不收起
    host.__inkstreamHold = true;

    let res = null;
    try {
      res = await chrome.runtime.sendMessage({ type: "inkstream:inline-task", url, mode });
    } catch (e) {
      host.__inkstreamHold = false;
      resetButtons(host);
      hideIfIdle(host);
      showToast("扩展连接断开了，刷新页面再试", "error");
      return;
    }

    if (!res || !res.ok) {
      host.__inkstreamHold = false;
      resetButtons(host);
      hideIfIdle(host);
      showToast((res && res.error) || "没有开始，再试一次", "error");
      return;
    }

    const active = buttonOf(host, mode);
    if (res.ahead > 0) setLabel(active, "排队中…", "running");

    const timer = setTimeout(() => {
      const row = tasks.get(res.id);
      if (!row) return;
      tasks.delete(res.id);
      row.panel.__inkstreamHold = false;
      resetButtons(row.panel);
      hideIfIdle(row.panel);
      showToast("这次等太久了，先停在这里；需要的话再点一次", "error");
    }, 5 * 60 * 1000);

    tasks.set(res.id, { panel: host, mode, timer });
  }

  function finishTask(id, msg) {
    const row = tasks.get(id);
    if (!row) return;
    tasks.delete(id);
    clearTimeout(row.timer);
    const btn = buttonOf(row.panel, row.mode);
    // 结果提示至少露个脸：通知和按钮一起停 2.6 秒，
    // 之后才交还给悬停逻辑；鼠标还停在帖子上就继续显示。
    setTimeout(() => {
      if (!row.panel || panelBusy(row.panel)) return;
      row.panel.__inkstreamHold = false;
      hideIfIdle(row.panel);
    }, 2600);

    if (msg.ok) {
      if (row.mode === "save") {
        setLabel(btn, "已转存", "done");
        showNotice(row.panel, "已存入素材库");
      }
      /* @dev-only */
      else {
        setLabel(btn, "已下载", "done");
        const name = String(msg.zipName || "").trim() || "帖子.zip";
        const failed = Number(msg.failed) || 0;
        showNotice(
          row.panel,
          failed ? `已下载 zip，有 ${failed} 个没拿到` : `已下载「${name}」`,
          failed ? "warn" : "success"
        );
      }
      /* @end-dev-only */
      setTimeout(() => {
        if (!row.panel || panelBusy(row.panel)) return;
        resetButtons(row.panel);
      }, 4200);
      return;
    }

    setLabel(btn, msg.needLogin ? "需登录" : "失败", "error");
    showToast(msg.needLogin ? "还没登录，先在这个浏览器里登录再试" : msg.error || "这次没成功", "error");
    setTimeout(() => {
      if (!row.panel || panelBusy(row.panel)) return;
      resetButtons(row.panel);
    }, 3600);
  }

  /* ------------------------------------------------------------------ */
  /* 提示                                                                */
  /* ------------------------------------------------------------------ */

  function ensureToast() {
    if (toastHost && toastHost.isConnected) return toastHost;
    toastHost = document.createElement("div");
    toastHost.style.setProperty("position", "fixed");
    toastHost.style.setProperty("inset", "0");
    toastHost.style.setProperty("z-index", "2147483001");
    toastHost.style.setProperty("pointer-events", "none");
    const shadow = toastHost.attachShadow({ mode: "open" });
    applyShadowStyles(shadow, TOAST_CSS);
    const box = document.createElement("div");
    box.className = "toast";
    shadow.append(box);
    document.body.appendChild(toastHost);
    return toastHost;
  }

  function showToast(text, tone = "") {
    try {
      const host = ensureToast();
      const box = host.shadowRoot.querySelector(".toast");
      box.textContent = text;
      box.dataset.tone = tone;
      // 先摘掉 show 再打开，连续点两次也能重新播放动画
      box.classList.remove("show");
      void box.offsetWidth;
      box.classList.add("show");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => box.classList.remove("show"), 3400);
    } catch (e) {
      /* 页面关闭时忽略 */
    }
  }

  /* ------------------------------------------------------------------ */
  /* 扫描与开关                                                          */
  /* ------------------------------------------------------------------ */

  function scan() {
    if (!enabled) return;
    CONFIG.containers().forEach(decorate);
  }

  function scheduleScan() {
    if (!enabled || scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, 220);
  }

  function scanVisible() {
    if (document.visibilityState === "visible") scan();
  }

  function start() {
    if (observer) return;
    observer = new MutationObserver(scheduleScan);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    sweepTimer = setInterval(scanVisible, 4000);
    document.addEventListener("visibilitychange", scanVisible);
    scan();
  }

  function cleanup() {
    if (!observer) return;
    observer.disconnect();
    observer = null;
    clearInterval(sweepTimer);
    clearTimeout(scanTimer);
    scanTimer = null;
    document.removeEventListener("visibilitychange", scanVisible);
    document.querySelectorAll(`[${HOST_ATTR}]`).forEach(disposeHost);
    tasks.forEach((row) => clearTimeout(row.timer));
    tasks.clear();
  }

  function apply() {
    if (enabled) start();
    else cleanup();
  }

  async function loadSetting() {
    let on = false;
    try {
      const stored = await chrome.storage.local.get(SETTINGS_KEY);
      const map = stored[SETTINGS_KEY];
      on = !!(map && map[PLATFORM] === true);
    } catch (e) {
      on = false;
    }
    const changed = on !== enabled;
    enabled = on;
    apply();
    if (changed) scheduleScan();
  }

  /* ------------------------------------------------------------------ */
  /* 消息                                                                */
  /* ------------------------------------------------------------------ */

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || msg.type !== "inkstream:inline-result" || !msg.id) return;
      finishTask(msg.id, msg);
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[SETTINGS_KEY]) return;
      const next = changes[SETTINGS_KEY].newValue;
      enabled = !!(next && next[PLATFORM] === true);
      apply();
      scheduleScan();
    });
  } catch (e) {
    /* 扩展上下文失效时忽略 */
  }

  loadSetting();
})();
