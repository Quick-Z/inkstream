/**
 * 墨川 — 批量采集的后台部分（开发者版，跑在 service worker 里）
 *
 * 批量采集页（app/batch.html）一步一步地指挥这里：
 *   inkstream:batch-open     打开 / 复用采集窗口，跳到平台首页或搜索页
 *   inkstream:batch-scan     （可选先往下翻一屏）读出当前页面上的帖子卡片
 *   inkstream:batch-collect  用现有采集引擎把一条帖子存进素材库
 *   inkstream:batch-ping     批量页在运行期间定时发来，避免后台休眠
 *   inkstream:batch-stop     停下正在采的那条
 *   inkstream:batch-close    关掉采集窗口
 *   inkstream:batch-show     把采集窗口切到前台（要登录、要过验证码时）
 *
 * 只读页面、只用现有采集引擎，不点帖子里的任何按钮（不点赞、不评论、不关注）。
 */
import { collectUrl } from "./collect-core.js";
import { FEEDS, contentSkipReason, scrollFeed } from "./feed-scan.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (min, max) => sleep(min + Math.random() * (max - min));

let win = null; // { windowId, tabId }
let controller = null;

async function windowAlive() {
  if (!win) return false;
  const tab = await chrome.tabs.get(win.tabId).catch(() => null);
  if (!tab || tab.windowId !== win.windowId) {
    win = null;
    return false;
  }
  return true;
}

async function waitTabLoaded(tabId, timeout = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === "complete") return true;
    await sleep(500);
  }
  return false;
}

async function openPage(platform, keyword) {
  const feed = FEEDS[platform];
  if (!feed) return { ok: false, error: `暂不支持「${platform}」` };
  const url = keyword ? feed.searchUrl(keyword) : feed.homeUrl();
  if (await windowAlive()) {
    await chrome.tabs.update(win.tabId, { url });
  } else {
    // 单独一个普通窗口、不抢焦点：看得见墨川在干什么，随时可以关掉
    const w = await chrome.windows.create({ url, focused: false, type: "normal", width: 1200, height: 900 });
    const tab = w.tabs && w.tabs[0];
    if (!tab) return { ok: false, error: "没能打开采集窗口" };
    win = { windowId: w.id, tabId: tab.id };
  }
  if (!(await waitTabLoaded(win.tabId))) return { ok: false, error: "页面一直没打开，可能网络太慢" };
  await pause(2500, 4500);
  return { ok: true };
}

async function scanPage(platform, scroll) {
  const feed = FEEDS[platform];
  if (!feed) return { ok: false, error: `暂不支持「${platform}」` };
  if (!(await windowAlive())) return { ok: false, error: "采集窗口被关掉了", closed: true };
  if (scroll) {
    await chrome.scripting.executeScript({ target: { tabId: win.tabId }, func: scrollFeed, args: [0.6, 1.2] });
    await pause(1800, 4000);
  }
  const res = await chrome.scripting.executeScript({ target: { tabId: win.tabId }, func: feed.scan });
  const out = res && res[0] ? res[0].result : null;
  return { ok: true, cards: (out && out.cards) || [], loginWall: !!(out && out.loginWall) };
}

async function collectOne(url, filters) {
  if (!(await windowAlive())) return { ok: false, error: "采集窗口被关掉了", closed: true };
  controller = new AbortController();
  const mine = controller;
  try {
    const res = await collectUrl(url, {
      windowId: win.windowId,
      signal: mine.signal,
      skipBeforeDownload(post) {
        if (!filters || post.platform !== "instagram") return "";
        return contentSkipReason({
          title: post.title,
          likes: post.extras?.likes ?? -1,
          media: post.videos?.length ? "video" : "image"
        }, filters);
      },
      shouldStop: () => mine.signal.aborted
    });
    if (mine.signal.aborted) return { ok: false, stopped: true, error: "已停止" };
    if (res?.skipped) return res;
    if (res && res.ok) {
      const r = res.record || {};
      return {
        ok: true,
        recordId: res.recordId,
        updated: !!res.updated,
        record: {
          title: r.title || "",
          author: r.author || "",
          platform: r.platform || "",
          url: r.url || url,
          imageCount: r.imageCount || 0,
          videoCount: r.videoCount || 0
        }
      };
    }
    return { ok: false, error: (res && res.error) || "没读到内容", needLogin: !!(res && res.needLogin) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally {
    if (controller === mine) controller = null;
  }
}

async function closeWindow() {
  if (controller) controller.abort();
  if (win) await chrome.windows.remove(win.windowId).catch(() => {});
  win = null;
  return { ok: true };
}

async function showLoginWindow() {
  if (!(await windowAlive())) return { ok: false };
  // 这个窗口留给用户登录，后续平台换新窗口，收尾时也不要把登录页关掉。
  const { windowId } = win;
  win = null;
  await chrome.windows.update(windowId, { focused: true, state: "normal" });
  return { ok: true };
}

/** background.js 的 onMessage 里调用；不是批量采集的消息返回 false */
export function handleBatchMessage(msg, sendResponse) {
  const reply = (p) =>
    p.then((r) => sendResponse(r)).catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  switch (msg.type) {
    case "inkstream:batch-ping":
      sendResponse({ ok: true });
      return false;
    case "inkstream:batch-open":
      reply(openPage(String(msg.platform || ""), String(msg.keyword || "").trim()));
      return true;
    case "inkstream:batch-scan":
      reply(scanPage(String(msg.platform || ""), !!msg.scroll));
      return true;
    case "inkstream:batch-collect":
      reply(collectOne(String(msg.url || ""), msg.filters));
      return true;
    case "inkstream:batch-stop":
      if (controller) controller.abort();
      sendResponse({ ok: true });
      return false;
    case "inkstream:batch-close":
      reply(closeWindow());
      return true;
    case "inkstream:batch-show":
      reply(showLoginWindow());
      return true;
    default:
      return false;
  }
}
