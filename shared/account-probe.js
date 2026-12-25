/**
 * 墨川 — 平台登录探测（设置页「平台账号」与推送弹窗共用）
 *
 * 默认检查指定的登录 Cookie。思否、观猹在临时后台标签页检查当前会话，
 * 结果只留在内存里。清单（probeUrl / cookies / openUrl）在 shared/accounts.js。
 *
 * 结果：{ status: "in" | "out" | "unknown", matched: Cookie 名 }
 *   unknown：这个环境读不到 Cookie（权限、非扩展页），当作「不知道」，界面不提示也不拦。
 */

import { ACCOUNT_PLATFORMS, accountById } from "./accounts.js";

/** 推送平台 id → 账号平台 id（同一个站点的不同入口共用一份登录态） */
const PUSH_TO_ACCOUNT = {
  wechat_photo: "wechat",
  juejin_pin: "juejin",
  xhs_article: "xhs",
  wechat_video: "wechat",
  xhs_video: "xhs",
  bilibili_video: "bilibili",
  instagram_video: "instagram"
};

export function accountIdForPush(pushId) {
  return PUSH_TO_ACCOUNT[pushId] || pushId;
}

/** 推送平台对应的账号条目（没有就是 null：这个平台不做登录探测） */
export function accountForPush(pushId) {
  return accountById(accountIdForPush(pushId));
}

/** 去登录的地址（没有账号条目时返回空串） */
export function loginUrlForPush(pushId) {
  const acc = accountForPush(pushId);
  return acc ? acc.openUrl : "";
}

/**
 * 「去登录」按钮上写的名字：用站点短名（公众号 / 小红书 / X），
 * 不用面板入口名（公众号贴图 / 小红书写长文）——后者读起来是「去登录小红书写长文」。
 */
export function loginNameForPush(pushId) {
  const acc = accountForPush(pushId);
  return (acc && (acc.short || acc.label)) || "";
}

function canReadCookies() {
  return typeof chrome !== "undefined" && !!chrome.cookies && typeof chrome.cookies.get === "function";
}

/** Cookie 名无法判定登录的站点。read 注入隔离环境，不能引用模块变量。 */
const PAGE_PROBES = {
  segmentfault: {
    url: accountById("segmentfault").probeUrl,
    read: () => {
      if (location.origin !== "https://segmentfault.com") return null;
      try {
        const data = JSON.parse(document.getElementById("__NEXT_DATA__")?.textContent || "null");
        const session = data?.props?.pageProps?.initialState?.global?.sessionUser;
        if (session === null) return false;
        const user = session?.user;
        if (!/^[1-9]\d*$/.test(String(user?.id))) return null;
        const name = typeof user.name === "string" ? user.name.trim().slice(0, 60) : "";
        return { loggedIn: true, name };
      } catch {
        return null;
      }
    }
  },
  watcha: {
    url: "https://watcha.cn/square/discuss",
    read: () => {
      try {
        return !!localStorage.getItem("watcha.accessToken");
      } catch (e) {
        return null;
      }
    }
  }
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 返回布尔值或带昵称的登录结果，无法确认时返回 null。 */
async function probePageLogin(probe, openTab) {
  if (typeof chrome === "undefined" || !chrome.tabs || !chrome.scripting) return null;
  let tabId = 0;
  try {
    const tab = openTab ? await openTab(probe.url) : await chrome.tabs.create({ url: probe.url, active: false });
    tabId = tab && tab.id ? tab.id : 0;
    if (!tabId) return null;
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      let status = "";
      try {
        const info = await chrome.tabs.get(tabId);
        status = info ? info.status : "";
      } catch (e) {
        return null; // 标签页被关了
      }
      if (status === "complete") {
        try {
          const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: probe.read });
          if (res?.result?.loggedIn === true || typeof res?.result === "boolean" || res?.result === null) return res.result;
        } catch (e) {
          /* 还在跳转，下一轮再看 */
        }
      }
      await sleep(400);
    }
    return null;
  } catch (e) {
    return null;
  } finally {
    if (tabId) {
      try {
        const p = chrome.tabs.remove(tabId);
        if (p && p.catch) p.catch(() => {});
      } catch (e) {
        /* ignore */
      }
    }
  }
}

/**
 * S9：按名字只问清单里那几个登录态 Cookie（chrome.cookies.get），不再 getAll 把整组 Cookie
 * （含 HttpOnly 的会话值）都取回来。返回 Cookie 对象 / null（没有）/ undefined（读不到：权限、环境）
 */
function getCookie(url, name) {
  return new Promise((resolve) => {
    try {
      chrome.cookies.get({ url, name }, (cookie) => {
        const err = chrome.runtime.lastError;
        resolve(err ? undefined : cookie || null);
      });
    } catch (e) {
      resolve(undefined);
    }
  });
}

/** 只有真的带着登录值的 Cookie 才算；空值、0、false 这类占位不算已登录 */
function cookieHasLogin(cookie) {
  if (!cookie) return false;
  const value = String(cookie.value == null ? "" : cookie.value).trim();
  if (!value) return false;
  return !/^(0|false|null|undefined|deleted|expired)$/i.test(value);
}

/**
 * 探测一个账号平台（ACCOUNT_PLATFORMS 里的条目）
 *
 * 有些站会给**游客**也发一个同名 Cookie（如小红书 web_session），
 * 只看有没有值会把这些站一律判成「已登录」——退出登录后面板不提示，用户直接推，
 * 白等半分钟才失败。所以清单里可以标 guestCookies：只有「登录后才会有的」才算数，
 * 只剩游客 Cookie 时如实返回 unknown（界面不提示也不拦，交给适配器认登录墙）。
 */
export async function probeAccount(platform, openTab) {
  if (!platform) return { status: "unknown", matched: "" };
  const pageProbe = PAGE_PROBES[platform.id];
  if (pageProbe) {
    const ok = await probePageLogin(pageProbe, openTab);
    if (ok?.loggedIn === true) return { status: "in", matched: "", name: ok.name };
    if (ok === true) return { status: "in", matched: "" };
    if (ok === false) return { status: "out", matched: "" };
    return { status: "unknown", matched: "" };
  }
  if (!canReadCookies()) return { status: "unknown", matched: "" };
  const names = Array.isArray(platform.cookies) ? platform.cookies : [];
  if (!names.length) return { status: "unknown", matched: "" };
  const guests = new Set(Array.isArray(platform.guestCookies) ? platform.guestCookies : []);
  const cookies = await Promise.all(names.map((name) => getCookie(platform.probeUrl, name)));
  if (cookies.every((c) => c === undefined)) return { status: "unknown", matched: "" };
  const strongAt = cookies.findIndex((c, i) => cookieHasLogin(c) && !guests.has(names[i]));
  if (strongAt >= 0) return { status: "in", matched: names[strongAt] };
  if (cookies.some((c) => cookieHasLogin(c))) return { status: "unknown", matched: "" };
  return { status: "out", matched: "" };
}

/* ---------------- 推送弹窗用：带短缓存的批量探测 ---------------- */

const CACHE_TTL = 15 * 1000;
const cache = new Map(); // 账号 id -> { at, result }
const inflight = new Map(); // 账号 id -> Promise

/** 让下次探测重新读（用户去登录后切回来时调用） */
export function invalidateLoginCache() {
  cache.clear();
}

/** 同步读缓存里的结果（没探测过返回 null） */
export function cachedLoginStatus(pushId) {
  const hit = cache.get(accountIdForPush(pushId));
  return hit ? hit.result.status : null;
}

/** 探测一个推送平台的登录态，15 秒内复用上次结果 */
export async function probePushLogin(pushId, openTab) {
  const accId = accountIdForPush(pushId);
  const acc = accountById(accId);
  if (!acc) return { status: "unknown", matched: "" };
  const hit = cache.get(accId);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.result;
  if (inflight.has(accId)) return inflight.get(accId);
  const task = probeAccount(acc, openTab)
    .catch(() => ({ status: "unknown", matched: "" }))
    .then((result) => {
      cache.set(accId, { at: Date.now(), result });
      inflight.delete(accId);
      return result;
    });
  inflight.set(accId, task);
  return task;
}

/** 批量探测：返回 Map(推送平台 id -> status) */
export async function probePushLogins(pushIds, openTab) {
  const ids = [...new Set(pushIds || [])];
  const results = await Promise.all(ids.map((id) => probePushLogin(id, openTab)));
  return new Map(ids.map((id, i) => [id, results[i].status]));
}

export { ACCOUNT_PLATFORMS };
