/**
 * 墨川 — 批量采集的后台部分（开发者版，跑在 service worker 里）
 *
 * 批量采集页（app/batch.html）一步一步地指挥这里：
 *   inkstream:batch-open     打开 / 复用后台标签组或采集窗口，跳到平台首页或搜索页
 *   inkstream:batch-scan     （可选先往下翻一屏）读出当前页面上的帖子卡片
 *   inkstream:batch-collect  用现有采集引擎把一条帖子存进素材库
 *   inkstream:batch-ping     批量页在运行期间定时发来，避免后台休眠
 *   inkstream:batch-stop     停下正在采的那条
 *   inkstream:batch-close    关掉采集窗口
 *   inkstream:batch-show     把采集窗口切到前台（要登录、要过验证码时）
 *
 * 只读页面、只用现有采集引擎，不点帖子里的任何按钮（不点赞、不评论、不关注）。
 */
import { collectableInfo, collectUrl, indexEntry } from "./collect-core.js";
import { FEEDS, contentSkipReason, scrollFeed } from "./feed-scan.js";
import { readInstagramWindow } from "./batch-instagram.js";
import { createQuietGroup, closeQuietGroup, quietFeedTab, openQuietTab } from "./quiet-tabs.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (min, max) => sleep(min + Math.random() * (max - min));

// 批量页持有本轮编号。后台重启后只接回这一轮的原标签页，不能靠网址猜窗口。
const windowKey = (runId) => `inkstream:batch-window:${runId}`;
const CLOSED = { ok: false, closed: true, error: "采集页已关闭、移出或标签组状态已改变" };
const collecting = new Map();
const opening = new Map();
const assisting = new Map();
class FrozenPageError extends Error {}

async function windowFor(runId) {
  const key = windowKey(runId);
  const win = (await chrome.storage.session.get(key))[key];
  return win && win.runId === runId ? win : null;
}

async function feedTab(win) {
  if (!win) return null;
  if (win.groupId != null) {
    let tab = await quietFeedTab(win);
    if (!tab?.frozen) return tab;
    // Chromium 可能暂停折叠组里的脚本。只展开本轮的两个静音工作页，不激活、不切窗口。
    if (!win.expanded) {
      const members = await chrome.tabs.query({ groupId: win.groupId });
      if (members.length !== 2 || !members.every((item) => item.id === win.tabId || item.id === win.detailId)) {
        throw new FrozenPageError("标签组内有其他页面，无法恢复已冻结的采集页");
      }
      if (!(await windowFor(win.runId)) || !(await quietFeedTab(win))) return null;
      await chrome.tabGroups.update(win.groupId, { collapsed: false });
      win.expanded = true;
      await chrome.storage.session.set({ [windowKey(win.runId)]: win });
    }
    for (let i = 0; i < 6; i++) {
      await sleep(250);
      tab = await quietFeedTab(win);
      if (!tab?.frozen) return tab;
    }
    throw new FrozenPageError("浏览器冻结了采集页，请关闭「后台采集」后重试");
  }
  try {
    const tab = await chrome.tabs.get(win.tabId);
    return tab?.windowId === win.windowId ? tab : null;
  } catch (error) {
    if (/No tab with id|Invalid tab ID/i.test(error.message)) return null;
    throw error; // 临时查询失败不等于用户关窗
  }
}

async function waitTabLoaded(win, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const tab = await feedTab(win);
    if (!tab) return CLOSED;
    if (!tab.pendingUrl && tab.url && tab.url !== "about:blank" && tab.status === "complete") return { ok: true };
    await sleep(500);
  }
  return { ok: false, timedOut: true, error: "列表页加载超过 15 秒，请检查网络或平台页面" };
}

async function openPage(runId, platform, keyword, quiet, windowId) {
  const controller = new AbortController();
  opening.set(runId, controller);
  try {
    return await navigate(runId, platform, keyword, quiet, windowId, controller.signal);
  } finally {
    if (opening.get(runId) === controller) opening.delete(runId);
    if (controller.signal.aborted) await closeWindow(runId);
  }
}

async function navigate(runId, platform, keyword, quiet, windowId, signal) {
  // 整轮结束只需要一组有效的后台标签页。上个平台若超时被清理，用新编号建空白组。
  const syncOnly = platform === null && quiet;
  const feed = FEEDS[platform];
  if (!syncOnly && !feed) return { ok: false, error: `暂不支持「${platform}」` };
  const url = syncOnly ? null : keyword ? feed.searchUrl(keyword) : feed.homeUrl();
  let win = await windowFor(runId);
  signal.throwIfAborted();
  if (!win && quiet) {
    try {
      win = { runId, ...await createQuietGroup(windowId) };
      await chrome.storage.session.set({ [windowKey(runId)]: win });
    } catch (error) {
      if (win) await closeQuietGroup(win);
      return { ok: false, stopped: true, error: `后台采集未启动，未打开平台页面。${error.message}` };
    }
  }
  if (win) {
    signal.throwIfAborted();
    if ((win.groupId != null) !== quiet) return CLOSED;
    if (!(await feedTab(win))) return CLOSED;
    signal.throwIfAborted();
    if (syncOnly) return { ok: true, group: win };
    await chrome.tabs.update(win.tabId, { url });
  } else {
    // 单独一个普通窗口、不抢焦点：看得见墨川在干什么，随时可以关掉
    const w = await chrome.windows.create({ url, focused: false, type: "normal", width: 1200, height: 900 });
    const tab = w.tabs && w.tabs[0];
    win = { runId, windowId: w.id, tabId: tab?.id };
    try {
      if (!tab) throw new Error("没能打开采集窗口");
      await chrome.storage.session.set({ [windowKey(runId)]: win });
    } catch (error) {
      await chrome.windows.remove(w.id).catch(() => {});
      throw error;
    }
  }
  signal.throwIfAborted();
  const loaded = await waitTabLoaded(win);
  if (!loaded.ok) return loaded;
  await pause(2500, 4500);
  return quiet ? { ok: true, group: win } : { ok: true };
}

/** 自动推稿只能加入发起该任务的原标签组。停止后迟到的推送不能另开前台页面。 */
export async function openBatchDraft(runId, url) {
  const win = await windowFor(runId);
  if (win?.groupId == null) throw new Error("后台采集已结束");
  return openQuietTab(win, url);
}

async function scanPage(runId, platform, scroll) {
  const feed = FEEDS[platform];
  if (!feed) return { ok: false, error: `暂不支持「${platform}」` };
  const win = await windowFor(runId);
  if (!(await feedTab(win))) return CLOSED;
  if (scroll) {
    await chrome.scripting.executeScript({
      target: { tabId: win.tabId }, func: scrollFeed, args: [0.6, 1.2, feed.cardSelector || ""]
    });
    await pause(1800, 4000);
    if (!(await feedTab(win))) return CLOSED;
  }
  const read = async () => (await chrome.scripting.executeScript({
    target: { tabId: win.tabId }, func: feed.scan, world: feed.world || "ISOLATED", injectImmediately: true
  }))[0]?.result;
  let out = await read();
  // 登录状态可能晚于首屏到达。普通登录提示短暂复查一次，明确的验证或设备限制直接退出。
  if ((platform === "xhs" || platform === "instagram") && out?.loginWall && !out.verification && !out.deviceLimit) {
    await sleep(1200);
    if (!(await feedTab(win))) return CLOSED;
    out = await read();
  }
  if (!Array.isArray(out?.cards)) return { ok: false, error: "列表页没有返回扫描结果" };
  // 页面返回的链接只允许指向当前平台的具体作品。尤其快手搜索在页面主世界读取。
  const cards = out.cards.filter((card) => {
    if (!card?.key || typeof card.url !== "string" || !card.url.startsWith("https://")) return false;
    const info = collectableInfo(card.url);
    return info.collectable && info.platform.id === platform && feed.idOf(card.url) === card.key;
  });
  return {
    ok: true, cards, loginWall: !!out.loginWall, verification: !!out.verification,
    deviceLimit: platform === "xhs" && !!out.deviceLimit,
    fromTimeline: platform === "instagram" && !!out.fromTimeline
  };
}

// 仅允许当前的后台 Instagram 首页批次申请补采。小窗和普通采集页分开管理，
// 不把小窗当成详情页或草稿页，关闭批次时也能独立取消。
async function assistInstagram(runId, msg) {
  if (assisting.has(runId)) return { ok: false, error: "本轮正在补采" };
  const controller = new AbortController();
  assisting.set(runId, controller);
  const checkGroup = async () => {
    const win = await windowFor(runId);
    if (win?.groupId == null) return false;
    const tab = await quietFeedTab(win);
    return tab && !tab.pendingUrl && tab.url?.split(/[?#]/)[0] === FEEDS.instagram.homeUrl();
  };
  try {
    return await readInstagramWindow(msg, controller.signal, checkGroup);
  } finally {
    assisting.delete(runId);
  }
}

// collectUrl 成功后正文、媒体和索引都已经写完。只广播这一行索引，不传正文和媒体文件。
function notifyCollected(record) {
  try {
    const channel = new BroadcastChannel("inkstream:sync");
    channel.postMessage({ type: "collect", entry: indexEntry(record) });
    channel.close();
  } catch {
    // 通知失败不影响已入库的结果。素材库重新可见时会核对索引。
  }
}

async function collectOne(runId, platform, url, filters) {
  const mine = new AbortController();
  collecting.set(runId, mine);
  let started = false;
  try {
    const win = await windowFor(runId);
    if (!(await feedTab(win))) return CLOSED;
    mine.signal.throwIfAborted();
    started = true;
    // 后台只导航本轮的详情页，不能复用用户的标签页或在登录时切到前台。
    const preparedTab = win.groupId != null ? await chrome.tabs.update(win.detailId, { url }) : null;
    if (win.groupId != null && !preparedTab) return CLOSED;
    mine.signal.throwIfAborted();
    const res = await collectUrl(url, {
      windowId: win.windowId,
      preparedTab,
      signal: mine.signal,
      skipBeforeDownload(post) {
        if (!filters) return "";
        if (platform && (post.platform !== platform || (post.url && FEEDS[platform].idOf(post.url) !== FEEDS[platform].idOf(url)))) {
          throw new Error("详情页与列表中的作品不一致，未保存");
        }
        return contentSkipReason({
          title: post.title,
          likes: post.extras?.likes ?? -1,
          media: post.videos?.length || post.kind === "video" ? "video" : post.images?.length ? "image" : "text"
        }, filters);
      },
      shouldStop: () => mine.signal.aborted
    });
    if (res?.ok && res.record?.id) notifyCollected(res.record);
    if (mine.signal.aborted) return { ok: false, stopped: true, error: "已停止" };
    if (res?.skipped) return res;
    if (res && res.ok) {
      const r = res.record || {};
      return {
        ok: true,
        recordId: res.recordId,
        group: win.groupId != null ? win : undefined,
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
    if (e instanceof FrozenPageError) throw e;
    // 只有在详情页导航之前失败才能安全重试，防止重复入库。
    return { ok: false, retryable: !started && !mine.signal.aborted, error: String(e?.message || e) };
  } finally {
    if (collecting.get(runId) === mine) collecting.delete(runId);
  }
}

async function closeWindow(runId) {
  opening.get(runId)?.abort();
  collecting.get(runId)?.abort();
  assisting.get(runId)?.abort();
  const win = await windowFor(runId);
  if (!win) return { ok: true };
  if (win.groupId != null) await closeQuietGroup(win);
  else if (await feedTab(win)) await chrome.windows.remove(win.windowId).catch(() => {});
  await chrome.storage.session.remove(windowKey(runId));
  return { ok: true };
}

async function showLoginWindow(runId) {
  const win = await windowFor(runId);
  if (win?.groupId != null) return { ok: false, error: "后台采集不会弹出登录窗口" };
  if (!(await feedTab(win))) return CLOSED;
  // 这个窗口留给用户登录，后续平台换新窗口，收尾时也不要把登录页关掉。
  await chrome.storage.session.remove(windowKey(runId));
  await chrome.windows.update(win.windowId, { focused: true, state: "normal" });
  return { ok: true };
}

/** background.js 的 onMessage 里调用；不是批量采集的消息返回 false */
export function handleBatchMessage(msg, sendResponse, senderTab) {
  const runId = msg.runId || "";
  const reply = (p) => p.then(sendResponse, (error) => sendResponse({
    ok: false, frozen: error instanceof FrozenPageError, error: String(error?.message || error)
  }));
  switch (msg.type) {
    case "inkstream:batch-ping":
      sendResponse({ ok: true });
      return false;
    case "inkstream:batch-open":
      reply(openPage(runId, String(msg.platform || ""), String(msg.keyword || "").trim(), msg.quiet !== false, senderTab?.windowId));
      return true;
    case "inkstream:batch-sync-group":
      reply(openPage(runId, null, "", true, senderTab?.windowId));
      return true;
    case "inkstream:batch-scan":
      reply(scanPage(runId, String(msg.platform || ""), !!msg.scroll));
      return true;
    case "inkstream:batch-ig-more":
      reply(assistInstagram(runId, msg));
      return true;
    case "inkstream:batch-collect":
      reply(collectOne(runId, msg.platform, String(msg.url || ""), msg.filters));
      return true;
    case "inkstream:batch-stop":
      opening.get(runId)?.abort();
      collecting.get(runId)?.abort();
      assisting.get(runId)?.abort();
      sendResponse({ ok: true });
      return false;
    case "inkstream:batch-close":
      reply(closeWindow(runId));
      return true;
    case "inkstream:batch-show":
      reply(showLoginWindow(runId));
      return true;
    default:
      return false;
  }
}
