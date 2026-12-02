/**
 * 墨川 — 平台登录探测（设置页「平台账号」与推送弹窗共用）
 *
 * 只问浏览器「这个平台有没有登录态 Cookie」，不发任何网络请求、不读 Cookie 的值以外的东西，
 * 结果只留在内存里。清单（probeUrl / cookies / openUrl）在 shared/accounts.js。
 *
 * 结果：{ status: "in" | "out" | "unknown", matched: Cookie 名 }
 *   unknown：这个环境读不到 Cookie（权限、非扩展页），当作「不知道」，界面不提示也不拦。
 */

import { ACCOUNT_PLATFORMS, accountById } from "./accounts.js";

/** 推送平台 id → 账号平台 id（同一个站点的不同入口共用一份登录态） */
const PUSH_TO_ACCOUNT = {
  wechat_photo: "wechat",
  xhs_article: "xhs"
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

function canReadCookies() {
  return typeof chrome !== "undefined" && !!chrome.cookies && typeof chrome.cookies.get === "function";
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

/** 探测一个账号平台（ACCOUNT_PLATFORMS 里的条目） */
export async function probeAccount(platform) {
  if (!platform || !canReadCookies()) return { status: "unknown", matched: "" };
  const names = Array.isArray(platform.cookies) ? platform.cookies : [];
  if (!names.length) return { status: "unknown", matched: "" };
  const cookies = await Promise.all(names.map((name) => getCookie(platform.probeUrl, name)));
  if (cookies.every((c) => c === undefined)) return { status: "unknown", matched: "" };
  const at = cookies.findIndex((c) => cookieHasLogin(c));
  return { status: at >= 0 ? "in" : "out", matched: at >= 0 ? names[at] : "" };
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
export async function probePushLogin(pushId) {
  const accId = accountIdForPush(pushId);
  const acc = accountById(accId);
  if (!acc) return { status: "unknown", matched: "" };
  const hit = cache.get(accId);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.result;
  if (inflight.has(accId)) return inflight.get(accId);
  const task = probeAccount(acc)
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
export async function probePushLogins(pushIds) {
  const ids = [...new Set(pushIds || [])];
  const results = await Promise.all(ids.map((id) => probePushLogin(id)));
  return new Map(ids.map((id, i) => [id, results[i].status]));
}

export { ACCOUNT_PLATFORMS };
