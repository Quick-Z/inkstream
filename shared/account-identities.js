/**
 * 墨川 inkstream — 登录账号名
 *
 * 设置页「平台账号」在检测到某平台已登录后，再问一次「登的是哪个号」。
 * 两条路，先轻后重：
 *   1. RESOLVERS —— 接口 / 页面 HTML / Cookie 直接读（掘金、知乎、小红书、头条、
 *      公众号、CSDN、博客园），十几毫秒到一两秒，优先走这条。
 *   2. PAGE_READERS —— 接口带反爬、或者名字只渲染在页面里的（思否、什么值得买、
 *      Instagram），后台开一个标签页读 DOM，认出来马上关掉。
 *
 * 一律 `credentials: "include"`，靠浏览器里已有的登录态；不碰密码、不存 Cookie 值，
 * 只把昵称字符串交给调用方。读不到就返回 ""，绝不猜、不拼凑。
 */

/** 读一段响应体，够长就掐掉——公众号首页 400KB+，昵称在 12KB 处 */
async function fetchText(url, { limit = 120000, headers, timeout = 9000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, { credentials: "include", signal: ctl.signal, headers });
    if (!res.ok) return "";
    if (!res.body) return (await res.text()).slice(0, limit);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let out = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
      if (out.length >= limit) {
        try { await reader.cancel(); } catch (e) { /* 掐断失败也无所谓 */ }
        break;
      }
    }
    return out;
  } catch (e) {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, options) {
  const txt = await fetchText(url, options);
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch (e) {
    return null;
  }
}

/** 去掉空白 / 反转义 / 挡掉明显不是昵称的长串 */
function tidy(value) {
  if (typeof value !== "string") return "";
  const s = value
    .replace(/\\u([\da-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\+/g, "")
    .replace(/[\u0000-\u001f]/g, "")
    .trim();
  if (!s || s.length > 40) return "";
  return s;
}

function cookieValue(name, url) {
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.cookies || !chrome.cookies.get) {
      resolve("");
      return;
    }
    try {
      chrome.cookies.get({ url, name }, (cookie) => {
        resolve(chrome.runtime.lastError || !cookie ? "" : cookie.value || "");
      });
    } catch (e) {
      resolve("");
    }
  });
}

const RESOLVERS = {
  /** 公众号：根路径会 302 到带 token 的后台首页，昵称在 wx.commonData 里 */
  async wechat() {
    const html = await fetchText("https://mp.weixin.qq.com/", { limit: 80000 });
    const m = html.match(/nick_name\s*[:=]\s*["']([^"']{1,40})["']/);
    return m ? tidy(m[1]) : "";
  },

  /** 掘金：user_api 直接返回 user_name */
  async juejin() {
    const j = await fetchJson("https://api.juejin.cn/user_api/v1/user/get?aid=2608&uuid=0", { limit: 20000 });
    return tidy(j && j.data && j.data.user_name);
  },

  /** CSDN：昵称就写在 UserNick 里（URL 编码），没登录时退到 UserName */
  async csdn() {
    const nick = await cookieValue("UserNick", "https://blog.csdn.net/");
    if (nick) return tidy(decodeURIComponent(nick));
    return tidy(await cookieValue("UserName", "https://blog.csdn.net/"));
  },

  /** 博客园：后台 /api/user 里的 displayName（只取名字，其余字段一概不碰） */
  async cnblogs() {
    const j = await fetchJson("https://i.cnblogs.com/api/user", { limit: 20000 });
    return tidy(j && (j.displayName || j.loginName || j.blogApp));
  },

  /** 知乎：/api/v4/me 返回 name */
  async zhihu() {
    const j = await fetchJson("https://www.zhihu.com/api/v4/me?include=name", { limit: 20000 });
    return tidy(j && j.name);
  },

  /** 头条号：后台首页的内联 JSON 里有 display_name（约 45KB 处） */
  async toutiao() {
    const html = await fetchText("https://mp.toutiao.com/", { limit: 120000 });
    const m = html.match(/\\?"display_name\\?"\s*:\s*\\?"([^"\\]{2,40})\\?"/);
    return m ? tidy(m[1]) : "";
  },

  /** 小红书创作中心：/api/galaxy/user/info 返回 userName */
  async xhs() {
    const j = await fetchJson("https://creator.xiaohongshu.com/api/galaxy/user/info", { limit: 20000 });
    return tidy(j && j.data && j.data.userName);
  },

  /** Instagram：用 ds_user_id 查账号信息，需要带上网页端的 app id */
  async instagram() {
    const id = await cookieValue("ds_user_id", "https://www.instagram.com/");
    if (!id) return "";
    const j = await fetchJson(`https://www.instagram.com/api/v1/users/${encodeURIComponent(id)}/info/`, {
      limit: 40000,
      headers: { "x-ig-app-id": "936619743392459" }
    });
    return tidy(j && j.user && j.user.username);
  }
};

/* ------------------------------------------------------------------ */
/* 接口读不到时：后台开一个标签页，从页面里认人                          */
/* ------------------------------------------------------------------ */

/**
 * 每个平台一条：
 *   url  —— 在哪个页面认得出人（用最轻的首页，不碰账号设置页）
 *   read —— 在那个页面里跑的提取函数，只能碰 DOM，不能引用外面的变量
 *
 * 这个标签页是 `active: false` 后台开的，认出来立刻关掉，不抢焦点、不影响用户。
 * 万一中途出错，finally 和 pagehide 各再关一次，另有 20 秒兜底，不会留下孤儿标签。
 */
const PAGE_READERS = {
  segmentfault: {
    url: "https://segmentfault.com/",
    read: () => {
      // 登录后右上角头像的链接就是 /u/<用户名>
      const img = document.querySelector('img[alt="头像"]');
      const a = img && img.closest("a[href]");
      const href = a ? a.getAttribute("href") || "" : "";
      const m = href.match(/^\/u\/([A-Za-z0-9_-]{2,40})\/?$/);
      return m ? m[1] : "";
    }
  },
  smzdm: {
    url: "https://www.smzdm.com/",
    read: () => {
      // 顶栏的账号浮层里就放着昵称，页脚渲染完 DOM 里就有，不用真去悬停展开
      const el = document.querySelector(".header-user-panel__nickname");
      return el ? (el.textContent || "").trim() : "";
    }
  },
  instagram: {
    url: "https://www.instagram.com/",
    read: () => {
      // 登录后左侧导航的「个人主页」链接就是 /<用户名>/，没登录时这枚链接不存在
      const a = document.querySelector('a[aria-label="个人主页"], a[aria-label="Profile"]');
      const href = a ? a.getAttribute("href") || "" : "";
      const m = href.match(/^\/([A-Za-z0-9._]{2,30})\/?$/);
      return m ? m[1] : "";
    }
  }
};

const PENDING_TABS = new Set();
const TAB_READ_TIMEOUT = 13000;
const TAB_POLL = 700;
const TAB_HARD_TIMEOUT = 20000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function closeTab(tabId) {
  PENDING_TABS.delete(tabId);
  try {
    const p = chrome.tabs.remove(tabId);
    if (p && p.catch) p.catch(() => {});
  } catch (e) {
    /* 已经关掉了 */
  }
}

async function readInBackgroundTab(reader) {
  if (typeof chrome === "undefined" || !chrome.tabs || !chrome.scripting) return "";
  let tabId = 0;
  let watchdog = 0;
  try {
    const tab = await chrome.tabs.create({ url: reader.url, active: false });
    tabId = tab && tab.id ? tab.id : 0;
    if (!tabId) return "";
    PENDING_TABS.add(tabId);
    watchdog = setTimeout(() => closeTab(tabId), TAB_HARD_TIMEOUT);

    const deadline = Date.now() + TAB_READ_TIMEOUT;
    let loadedRounds = 0;
    while (Date.now() < deadline) {
      await delay(TAB_POLL);
      let status = "";
      try {
        const info = await chrome.tabs.get(tabId);
        status = info ? info.status : "";
      } catch (e) {
        break; // 标签没了（用户关了 / 被合并），别再等
      }
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: reader.read });
        const name = tidy(res && res.result);
        if (name) return name;
      } catch (e) {
        // 页面还在加载 / 正在跳转，下一轮再看
      }
      // 页面已经加载完、连着几轮都认不出人，就别耗满超时了
      loadedRounds = status === "complete" ? loadedRounds + 1 : 0;
      if (loadedRounds >= 3) break;
    }
    return "";
  } catch (e) {
    return "";
  } finally {
    clearTimeout(watchdog);
    if (tabId) closeTab(tabId);
  }
}

// 页面被关掉时兜底：把还没关的读取标签一并收走
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    PENDING_TABS.forEach((id) => closeTab(id));
  });
}

/** 这个平台是否支持回读账号名 */
export function hasIdentity(id) {
  return !!RESOLVERS[id] || !!PAGE_READERS[id];
}

/** 读当前登录的账号名；读不到返回 ""（不抛错） */
export async function resolveAccountName(id) {
  const run = RESOLVERS[id];
  if (run) {
    try {
      const name = (await run()) || "";
      if (name) return name;
    } catch (e) {
      /* 接口这条路不通，下面走开页面那条 */
    }
  }
  const reader = PAGE_READERS[id];
  return reader ? readInBackgroundTab(reader) : "";
}

/**
 * 同一个平台只允许一问一答：设置页重测、切窗口、Cookie 变化可能同时触发多次，
 * 没有这层的话会重复开标签页。
 */
const INFLIGHT = new Map();

export function resolveAccountNameOnce(id) {
  if (!INFLIGHT.has(id)) {
    const task = resolveAccountName(id).finally(() => INFLIGHT.delete(id));
    INFLIGHT.set(id, task);
  }
  return INFLIGHT.get(id);
}
