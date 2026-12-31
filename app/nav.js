/**
 * 墨川 — 页面之间怎么跳（UI-26）
 *
 * 规则：墨川自己的页面（设置、采集库、首页…）先找已经开着的同类标签，切过去；没有才新开。
 * 外链（原文、平台后台、GitHub）照旧 window.open(url, "_blank", "noopener") 新开，不走这里。
 *
 * 新开时优先用 window.open(url, "inkstream-<页名>")：新标签能拿到 opener，
 * 设置页据此显示「返回上一页」（关掉自己露出原页，见 settings.js 顶部的「卫星标签」说明）。
 * 工具栏弹窗里调用要传 { opener: false }（走 chrome.tabs.create，弹窗马上会关，别让设置页把它当来源页），
 * 并且 await 之后再 window.close()。
 *
 * 有意新开、不该复用的入口传 { reuse: false }：
 *   · 拆成卡片 / 新建图文（photo-docs.js：每次都是一篇新稿，不能把别的图文标签导走）；
 *   · 弹窗里的「写长文 / 发图文」（?new=1，要新起一篇）。
 *
 * 复用已开的标签时（§6 C6「卫星标签」的返回按钮要继续成立）：
 *   · 同一窗口里复用：把它的 openerTabId 改成调用方，关掉它时 Chrome 回到调用方，不是旁边随便哪个标签；
 *   · 只在给了 query / hash 时才跳，并且在它现有地址上改：保留它自己的参数（例如 from=popup），
 *     只换 hash 时是同页跳转、不重新载入；from 这类「只给新标签用」的参数不往已开的标签上加（加了会整页重载）。
 * 还剩的限制（要设置页配合，见 settings.js 顶部「返回」）：
 *   · 设置页的「返回上一页 / 回到首页」是载入时按 window.opener / ?from=popup 定的，复用后不会变：
 *     从弹窗开的设置标签被别的页复用后，按钮仍写「回到首页」；
 *   · window.opener 永远是第一次打开它的那页，关掉自己能回到调用方靠的是上面改的 openerTabId（跨窗口复用时改不了）。
 *
 * 用法：
 *   import { openAppPage } from "./nav.js";
 *   openAppPage("settings.html", { hash: "themes" });                 // 齿轮：复用已开的设置页并切到「排版主题」
 *   openAppPage("editor.html", { query: { doc: id } });               // 打开某篇长文
 *   await openAppPage("settings.html", { query: "from=popup", opener: false }); window.close(); // 工具栏弹窗
 *   openAppPage("photo.html", { query: { doc: id }, reuse: false });   // 一定新开
 */

/** 墨川页面的绝对地址：本文件就在 app/ 下，按它解析（扩展里等于 chrome.runtime.getURL("app/…")，沙箱里也能用） */
function pageFile(path) {
  return String(path || "index.html")
    .trim()
    .replace(/^(\.\/|\/)+/, "")
    .replace(/^app\//, "");
}

function queryString(query) {
  if (!query) return "";
  if (typeof query === "string") return query.replace(/^\?/, "");
  const params = new URLSearchParams();
  Object.entries(query).forEach(([k, v]) => {
    if (v != null && v !== "") params.set(k, String(v));
  });
  return params.toString();
}

/**
 * 拼出墨川页面的完整地址。
 * @param {string} path   "settings.html"、"app/settings.html"、"editor.html?doc=1#x" 都行
 * @param {{query?: string|Record<string,any>, hash?: string}} [opts]
 * @returns {string}
 */
export function appPageUrl(path, { query = "", hash = "" } = {}) {
  const url = new URL(pageFile(path), import.meta.url);
  const extra = queryString(query);
  if (extra) {
    new URLSearchParams(extra).forEach((v, k) => url.searchParams.set(k, v));
  }
  const h = String(hash || "").replace(/^#/, "");
  if (h) url.hash = h;
  return url.href;
}

/** 去掉 ?query 和 #hash 的页面地址，用来判断「是不是同一个页面」 */
function pageBase(href) {
  return String(href || "").split(/[?#]/)[0];
}

function hasTabsApi() {
  return typeof chrome !== "undefined" && !!chrome.tabs && typeof chrome.tabs.query === "function";
}

async function currentTab() {
  try {
    if (chrome.tabs.getCurrent) return (await chrome.tabs.getCurrent()) || null;
  } catch (e) {
    /* 弹窗、后台里没有「当前标签」 */
  }
  return null;
}

/** 只给新开的标签用的参数：复用已开的标签时不加（加了会整页重载，还会改掉它的返回按钮） */
const NEW_TAB_ONLY = new Set(["from"]);

/**
 * 复用的标签要跳到哪：在它现有地址上改——保留它自己的参数，覆盖 query 里给的，hash 给了才换。
 * @returns {string} 新地址；和现有地址一样时不用跳
 */
function reuseTarget(tab, query, hash) {
  const cur = new URL(tab.url || tab.pendingUrl);
  new URLSearchParams(query).forEach((v, k) => {
    if (!NEW_TAB_ONLY.has(k)) cur.searchParams.set(k, v);
  });
  const h = String(hash || "").replace(/^#/, "");
  if (h) cur.hash = h;
  return cur.href;
}

async function focusTab(tab, url, me) {
  const patch = { active: true };
  if (url && url !== tab.url) patch.url = url;
  // 同一窗口里复用：调用方成为它的 opener，设置页「返回上一页」关掉自己时 Chrome 回到调用方
  const sameWindow = me && me.id != null && me.id !== tab.id && me.windowId === tab.windowId;
  if (sameWindow) {
    try {
      await chrome.tabs.update(tab.id, { ...patch, openerTabId: me.id });
    } catch (e) {
      // 老版本不认 openerTabId，或调用方刚换了窗口：不带它再来一次
      await chrome.tabs.update(tab.id, patch);
    }
  } else {
    await chrome.tabs.update(tab.id, patch);
  }
  if (chrome.windows && chrome.windows.update && tab.windowId != null) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
}

/**
 * 打开墨川自己的页面：有同类标签就切过去，没有就新开。
 * @param {string} path            页面文件名，例如 "settings.html"（可带 ?query / #hash）
 * @param {object} [opts]
 * @param {boolean} [opts.reuse=true]   false = 一定新开
 * @param {string|Record<string,any>} [opts.query]  附加的查询参数；给了 query 或 hash 时，复用的标签会跳到新地址（会重新载入，hash 变化除外）
 * @param {string} [opts.hash]          例如 "themes"
 * @param {boolean} [opts.opener=true]  新开时用 window.open（新页能拿到 opener）；false = 用 chrome.tabs.create
 * @param {(url: URL, tab: chrome.tabs.Tab) => boolean} [opts.match]  自定义「哪个标签算同类」，例如只复用打开着同一篇的编辑器
 * @returns {Promise<{ reused: boolean, tabId: number|null, url: string }>}
 */
export async function openAppPage(path, opts = {}) {
  const { reuse = true, query = "", hash = "", opener = true, match = null } = opts || {};
  // path 里自带的 ?query / #hash 也算数
  const [filePart, inlineHash = ""] = pageFile(path).split("#");
  const [file, inlineQuery = ""] = filePart.split("?");
  const mergedQuery = [inlineQuery, queryString(query)].filter(Boolean).join("&");
  const target = appPageUrl(file, { query: mergedQuery, hash: hash || inlineHash });
  const base = pageBase(target);
  const navigate = !!(mergedQuery || hash || inlineHash);

  if (reuse && hasTabsApi()) {
    try {
      const me = await currentTab();
      const all = await chrome.tabs.query({ url: base.replace(/[^/]+$/, "") + "*" });
      const same = (all || []).filter((t) => {
        if (!t || t.id == null || (me && t.id === me.id)) return false;
        if (pageBase(t.url || t.pendingUrl) !== base) return false;
        if (typeof match === "function") {
          try {
            return !!match(new URL(t.url || t.pendingUrl), t);
          } catch (e) {
            return false;
          }
        }
        return true;
      });
      if (same.length) {
        // 同一窗口里的优先，其次最近用过的
        const winId = me ? me.windowId : null;
        same.sort((a, b) => {
          const wa = a.windowId === winId ? 1 : 0;
          const wb = b.windowId === winId ? 1 : 0;
          if (wa !== wb) return wb - wa;
          return (b.lastAccessed || 0) - (a.lastAccessed || 0);
        });
        const tab = same[0];
        // 在它现有地址上改（保留 from=popup 这类自己的参数）；算出来和现在一样就只切过去
        const to = navigate ? reuseTarget(tab, mergedQuery, hash || inlineHash) : "";
        const url = to && to !== tab.url ? to : "";
        await focusTab(tab, url, me);
        return { reused: true, tabId: tab.id, url: url || tab.url || target };
      }
    } catch (e) {
      /* 查不到标签（权限、沙箱）就退回新开 */
    }
  }

  if (opener && typeof window !== "undefined" && typeof window.open === "function") {
    let win = null;
    try {
      // 命名窗口：同一来源页连点两次也只会有一个（没有 chrome.tabs 的环境靠它复用）；
      // 指定了 match 且未命中已开标签时用 _blank，避免覆盖编辑其他文稿的同名窗口。
      win = window.open(target, reuse && !match ? `inkstream-${file.replace(/\.html$/, "")}` : "_blank");
    } catch (e) {
      win = null;
    }
    if (win) {
      try {
        win.focus();
      } catch (e) {
        /* ignore */
      }
      return { reused: false, tabId: null, url: target };
    }
  }
  // window.open 被拦（异步之后用户手势过期）或调用方要求不带 opener：扩展页可以直接开标签
  if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.create) {
    const me = hasTabsApi() ? await currentTab() : null;
    const created = await chrome.tabs.create({
      url: target,
      ...(me ? { openerTabId: me.id, index: me.index + 1, windowId: me.windowId } : {})
    });
    return { reused: false, tabId: created ? created.id : null, url: target };
  }
  if (typeof location !== "undefined") location.href = target;
  return { reused: false, tabId: null, url: target };
}
