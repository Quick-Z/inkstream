/** Instagram 首页在不可见的标签页中可能只渲染首屏。静音小窗只补读候选链接，
 * 不打开单帖、不写素材库。返回后由批量页按原来的筛选、去重和额度处理。 */
import { FEEDS, contentSkipReason } from "./feed-scan.js";

const feed = FEEDS.instagram;
const HOME = feed.homeUrl();
const MAX_MS = 45000;

// 跟随最后一张卡片滚动，避免短视频、轮播或不同视口高度让固定步长停在同一屏。
export function advanceInstagramFeed() {
  if (location.origin !== "https://www.instagram.com" || location.pathname !== "/") return;
  const items = document.querySelectorAll('main article, [role="main"] [role="article"]');
  const last = items[items.length - 1];
  if (last && last.getBoundingClientRect().bottom > window.innerHeight) last.scrollIntoView({ block: "end", behavior: "instant" });
  else window.scrollBy({ top: window.innerHeight, behavior: "instant" });
  return { hidden: document.hidden };
}

function options(bounds) {
  const opts = { type: "popup", focused: false, url: "about:blank", width: 460, height: 680 };
  if (Number.isInteger(bounds?.right) && Number.isInteger(bounds?.bottom)) {
    opts.left = bounds.right - opts.width;
    opts.top = bounds.bottom - opts.height;
  }
  return opts;
}

function isHome(url) {
  return typeof url === "string" && url.split(/[?#]/)[0] === HOME;
}

/** 用户移动、接管或导航小窗后不再操作它。超时、关页、停止都要收起仍归本轮所有的标签。 */
export async function readInstagramWindow({ bounds, exclude, needed, budget, rule }, signal, checkGroup) {
  const seen = new Set(exclude);
  const cards = [];
  let eligible = 0;
  let tabId, windowId, timer, waitTimer, documentId;
  let finished = false;
  let released = false;
  const pause = (ms) => new Promise((resolve) => { waitTimer = setTimeout(resolve, ms); });
  const interrupted = () => ({ ok: true, cards, note: "补采小窗已关闭或切换" });
  const loginUrl = (url) => /^https:\/\/www\.instagram\.com\/(accounts\/login|challenge|checkpoint)\b/.test(url);
  const owns = (tab) => tab?.windowId === windowId && tab.active && !tab.pinned &&
    [tab.url, tab.pendingUrl].every((url) => !url || url === "about:blank" || isHome(url) || loginUrl(url));

  async function close() {
    if (released || tabId == null) return;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!owns(tab)) return;
    const win = await chrome.windows.get(windowId).catch(() => null);
    if (win && !win.focused) await chrome.tabs.remove(tabId).catch(() => {});
  }

  async function run() {
    if (signal.aborted || !(await checkGroup()) || finished) return { ok: false, closed: true };
    const win = await chrome.windows.create(options(bounds));
    windowId = win.id;
    tabId = win.tabs?.[0]?.id ?? (await chrome.tabs.query({ windowId }))[0]?.id;
    if (tabId == null) throw new Error("无法创建 Instagram 补采页");
    if (finished) return close();
    if (!owns(await chrome.tabs.get(tabId))) return interrupted();
    if (finished) return;
    await chrome.tabs.update(tabId, { muted: true, autoDiscardable: false });
    if (finished) return;
    await chrome.tabs.update(tabId, { url: HOME });
    let idle = 0;
    let scroll = false;
    let hidden = false;
    while (!finished && idle < 5 && cards.length < budget && eligible < needed) {
      if (!(await checkGroup())) return { ok: false, closed: true };
      const tab = await chrome.tabs.get(tabId);
      if (!owns(tab) || !tab.mutedInfo?.muted || (await chrome.windows.get(windowId)).focused) {
        released = true;
        return interrupted();
      }
      if (loginUrl(tab.url) || loginUrl(tab.pendingUrl)) return { ok: true, cards: [], loginWall: true };
      if (tab.status !== "complete" || tab.pendingUrl || !isHome(tab.url)) {
        await pause(400);
        continue;
      }
      if (finished) return;
      if (scroll) {
        const [frame] = await chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, func: advanceInstagramFeed });
        if (finished) return;
        hidden = !!frame?.result?.hidden;
        scroll = false;
        await pause(1800);
        continue;
      }
      const target = documentId ? { tabId, documentIds: [documentId] } : { tabId };
      const [frame] = await chrome.scripting.executeScript({ target, func: feed.scan, world: "ISOLATED" });
      if (finished) return;
      if (!frame?.documentId || !Array.isArray(frame.result?.cards)) throw new Error("补采页没有返回推荐列表");
      documentId = frame.documentId;
      if (frame.result.loginWall) return { ok: true, cards: [], loginWall: true };
      const before = cards.length;
      for (const card of frame.result.cards) {
        if (!card?.key || seen.has(card.key) || feed.idOf(card.url) !== card.key ||
            !/^https:\/\/www\.instagram\.com\/(?:p|reel|tv)\/[\w-]+\/$/.test(card.url)) continue;
        seen.add(card.key);
        cards.push(card);
        if (!(rule.skipAds && card.ad) && !contentSkipReason(card, rule)) eligible++;
        if (cards.length >= budget || eligible >= needed) break;
      }
      idle = cards.length === before ? idle + 1 : 0;
      scroll = true;
    }
    if (idle >= 5 && hidden) return { ok: true, cards, note: "小窗处于隐藏状态，Instagram 没有继续加载推荐" };
    return { ok: true, cards };
  }

  let stop;
  const deadline = new Promise((resolve) => {
    stop = () => resolve({ ok: false, stopped: true });
    signal.addEventListener("abort", stop, { once: true });
    timer = setTimeout(() => resolve({ ok: true, cards, note: "小窗补采已到时间上限" }), MAX_MS);
  });
  try {
    return await Promise.race([run(), deadline]);
  } catch (error) {
    if (/No tab with id|Invalid tab ID|No document with id|Frame .*removed/i.test(error.message)) return interrupted();
    return { ok: true, cards, note: `小窗补采未完成，${error.message}` };
  } finally {
    finished = true;
    clearTimeout(timer);
    clearTimeout(waitTimer);
    signal.removeEventListener("abort", stop);
    await close();
  }
}
