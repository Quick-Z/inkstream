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
import { advanceInstagramFeed, fetchInstagramFeedPage, readInstagramSearchGrid } from "./batch-instagram.js";
import { createQuietGroup, closeQuietGroup, quietWorkTab, openQuietTab, retryTabEdit } from "./quiet-tabs.js";
import { normalizeAIKeywords } from "./batch-config.js";
import { batchTopicSkipReason, batchExcludeReason } from "./batch-ai.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (min, max) => sleep(min + Math.random() * (max - min));

// 批量页持有本轮编号。后台重启后只接回这一轮的原标签页，不能靠网址猜窗口。
const windowKey = (runId) => `inkstream:batch-window:${runId}`;
const CLOSED = { ok: false, closed: true, error: "采集页已关闭、移出或标签组状态已改变" };
const collecting = new Map();
const opening = new Map();
const workTabs = new Map();
// 每个后台采集轮次在 Instagram 首页上的时间线游标。重载原页或结束本轮时清掉。
const instagramPages = new Map();
class FrozenPageError extends Error {
  constructor(page) {
    super(`浏览器暂停了后台${page}。若重新加载后仍无法读取，可关闭「后台采集」使用独立窗口`);
  }
}

// 在导航之前登记本次要用的标签页。新文档在 document_start 连接，比平台首页加载完再注入更早。
async function navigateWorkTab(win, tab, url, reuseOnly) {
  const origin = new URL(url).origin;
  // 补载和冻结恢复都只使用本轮的原页，用户已离开站点时不再接管。
  if (reuseOnly && !tab.url?.startsWith(origin + "/")) return false;
  if (win.groupId != null) {
    workTabs.get(tab.id)?.port?.disconnect();
    workTabs.set(tab.id, { group: win, origin, port: null });
  }
  if (reuseOnly) {
    await retryTabEdit(() => chrome.tabs.reload(tab.id));
    return true;
  }
  return !!await retryTabEdit(() => chrome.tabs.update(tab.id, { url }));
}

export async function connectBatchWorkPage(port) {
  if (port.name !== "inkstream:batch-work-page") return;
  const sender = port.sender;
  const id = sender?.tab?.id;
  const work = workTabs.get(id);
  if (!work || sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.origin !== work.origin) {
    port.disconnect();
    return;
  }
  const tab = await quietWorkTab(work.group, id).catch(() => null);
  if (!tab || workTabs.get(id) !== work) return port.disconnect();
  try {
    port.postMessage({ hold: true });
    work.port?.disconnect();
    work.port = port;
    port.onDisconnect.addListener(() => { if (work.port === port) work.port = null; });
  } catch { /* 导航期间旧文档可能已经断开 */ }
}

function releaseWorkTabs(runId) {
  for (const [id, work] of workTabs) {
    if (work.group.runId !== runId) continue;
    workTabs.delete(id);
    work.port?.disconnect();
  }
}

async function windowFor(runId) {
  const key = windowKey(runId);
  const win = (await chrome.storage.session.get(key))[key];
  return win && win.runId === runId ? win : null;
}

async function workTab(win, tabId = win?.tabId) {
  if (!win) return null;
  if (win.groupId != null) return quietWorkTab(win, tabId);
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab?.windowId === win.windowId ? tab : null;
  } catch (error) {
    if (/No tab with id|Invalid tab ID/i.test(error.message)) return null;
    throw error; // 临时查询失败不等于用户关窗
  }
}

async function readableTab(win, tabId = win?.tabId) {
  let tab = await workTab(win, tabId);
  if (win?.groupId == null) return tab;
  for (let i = 0; tab?.frozen && i < 6; i++) {
    await sleep(250);
    tab = await workTab(win, tabId);
  }
  if (tab?.frozen || tab?.discarded) {
    throw new FrozenPageError(tabId === win.detailId ? "详情页" : "列表页");
  }
  return tab;
}

async function waitTabLoaded(win, signal, tabId = win.tabId) {
  const detail = tabId === win.detailId;
  const timeout = detail ? 45000 : 15000;
  const start = Date.now();
  while (Date.now() - start < timeout) {
    signal.throwIfAborted();
    const tab = await workTab(win, tabId);
    if (!tab) return CLOSED;
    // 导航时旧文档（包括空白页）可能仍显示 frozen。只检查已提交的目标文档。
    if (!tab.pendingUrl && tab.url && tab.url !== "about:blank" && (tab.status === "complete" || tab.discarded)) {
      const ready = win.groupId != null && (tab.frozen || tab.discarded) ? await readableTab(win, tabId) : tab;
      if (!ready) return CLOSED;
      if (ready.status === "complete" && !ready.pendingUrl && ready.url === tab.url) return { ok: true, tab: ready };
    }
    await sleep(500);
  }
  // 单帖在时间上限内未就绪，只记这条失败，继续处理同一列表的后续帖子。
  if (detail) return { ok: false, error: "详情页加载超过 45 秒，请检查网络或帖子链接" };
  return { ok: false, timedOut: true, error: "列表页加载超过 15 秒，请检查网络或平台页面" };
}

async function pickWindowId() {
  try {
    const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    const regular = (windows || []).filter((win) => !win.incognito && Number.isInteger(win.id) && win.id >= 0);
    return (regular.find((win) => win.focused) || regular[0])?.id;
  } catch {
    return undefined;
  }
}

async function openPage(runId, source, windowId) {
  const controller = new AbortController();
  opening.set(runId, controller);
  try {
    // 批量运行器在隐藏的后台页面里时没有发送者标签页，改用当前普通浏览器窗口建折叠组。
    const targetWindow = Number.isInteger(windowId) && windowId >= 0 ? windowId : await pickWindowId();
    return await navigate(runId, source, targetWindow, controller.signal);
  } finally {
    if (opening.get(runId) === controller) opening.delete(runId);
    if (controller.signal.aborted) await closeWindow(runId);
  }
}

async function navigate(runId, source, windowId, signal) {
  // 整轮结束只需要一组有效的后台标签页。上个平台若超时被清理，用新编号建空白组。
  const syncOnly = source === null;
  const quiet = source?.quiet !== false;
  const platform = String(source?.platform || "");
  const keyword = String(source?.keyword || "").trim();
  const feed = FEEDS[platform];
  if (!syncOnly && !feed) return { ok: false, error: `暂不支持「${platform}」` };
  if (!syncOnly && platform === "instagram") instagramPages.delete(runId);
  const url = syncOnly ? null : keyword ? feed.searchUrl(keyword) : feed.homeUrl();
  let win = await windowFor(runId);
  signal.throwIfAborted();
  if (source?.reuseOnly && !win) return CLOSED;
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
    const tab = await workTab(win);
    if (!tab) return CLOSED;
    signal.throwIfAborted();
    if (syncOnly) return { ok: true, group: win };
    if (source.reuseOnly && platform === "instagram") {
      const issue = instagramSourceIssue(tab, keyword);
      if (issue?.closed) return issue;
      // 不对登录/验证页面重新发起导航。下一次扫描会按登录状态结束该来源。
      if (issue?.loginWall && !tab.frozen && !tab.discarded) return quiet ? { ok: true, group: win } : { ok: true };
    }
    // 冻结的是旧文档，浏览器仍可在同一标签页中导航。
    if (!await navigateWorkTab(win, tab, url, source.reuseOnly)) return CLOSED;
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
  const loaded = await waitTabLoaded(win, signal);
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

// tabs.get 后仍可能发生冻结，此时注入的读取/翻页脚本会一直等到文档恢复。
// 监听浏览器的生命周期事件，让控制页在同一轮内重载来源，并丢弃旧文档迟到的结果。
async function runListScript(win, options) {
  if (win.groupId == null) return chrome.scripting.executeScript(options);
  let changed;
  const paused = new Promise((_, reject) => {
    changed = (id, info) => {
      if (id === win.tabId && (info.frozen || info.discarded)) reject(new FrozenPageError("列表页"));
    };
    chrome.tabs.onUpdated.addListener(changed);
  });
  try {
    return await Promise.race([chrome.scripting.executeScript(options), paused]);
  } finally {
    chrome.tabs.onUpdated.removeListener(changed);
  }
}

// 搜索跳回首页、被切到其他关键词时，不能把错误的列表当成这次搜索的补充结果。
function instagramSourceIssue(tab, keyword) {
  if (typeof keyword !== "string") return null;
  const url = new URL(tab.url || "about:blank");
  if (url.origin !== "https://www.instagram.com") return CLOSED;
  if (/^\/(?:accounts\/login|challenge|checkpoint)(?:\/|$)/.test(url.pathname)) {
    return { ok: true, cards: [], loginWall: true, verification: !url.pathname.startsWith("/accounts/login") };
  }
  const matches = keyword ? /^\/explore\/search\/keyword\/?$/.test(url.pathname) && url.searchParams.get("q") === keyword
    : url.pathname === "/";
  return matches ? null : { ...CLOSED, error: "Instagram 列表已离开原首页或搜索结果，未采集其他页面" };
}

async function scanPage(runId, platform, scroll, keyword) {
  const feed = FEEDS[platform];
  if (!feed) return { ok: false, error: `暂不支持「${platform}」` };
  const win = await windowFor(runId);
  const tab = await readableTab(win);
  if (!tab) return CLOSED;
  const checkSource = current => !current ? CLOSED : platform === "instagram" ? instagramSourceIssue(current, keyword) : null;
  const issue = checkSource(tab);
  if (issue) return issue;
  // 页面返回的链接只允许指向当前平台的具体作品。尤其快手搜索在页面主世界读取。
  const accept = (list) => (Array.isArray(list) ? list : []).filter((card) => {
    if (!card?.key || typeof card.url !== "string" || !card.url.startsWith("https://")) return false;
    const info = collectableInfo(card.url);
    return info.collectable && info.platform.id === platform && feed.idOf(card.url) === card.key;
  });
  const instagramHome = platform === "instagram" && tab.url?.split(/[?#]/)[0] === feed.homeUrl();
  if (scroll && instagramHome) {
    const state = instagramPages.get(runId);
    // 首页内嵌时间线给了下一页游标时，直接按游标读取，不依赖后台标签页能否滚动懒加载。
    if (state && !state.failed) {
      if (!state.cursor || !state.hasNext) {
        return {
          ok: true, cards: [], loginWall: false, verification: false, deviceLimit: false,
          fromTimeline: true, apiPaged: true, exhausted: true
        };
      }
      let page;
      try {
        const results = await runListScript(win, {
          target: { tabId: win.tabId }, func: fetchInstagramFeedPage, args: [state.cursor], world: "MAIN"
        });
        const out = results?.[0]?.result;
        if (out?.ok === true && Array.isArray(out.cards)) page = out;
        else state.failed = true;
      } catch (error) {
        if (error instanceof FrozenPageError) throw error;
        state.failed = true;
      }
      if (page) {
        const next = typeof page.cursor === "string" ? page.cursor : "";
        const hasNext = page.hasNext === true && !!next && next !== state.cursor;
        state.cursor = hasNext ? next : "";
        state.hasNext = hasNext;
        return {
          ok: true, cards: accept(page.cards), loginWall: false, verification: false,
          deviceLimit: false, fromTimeline: true, apiPaged: true, exhausted: !hasNext
        };
      }
      // 接口失败时沿用原来的页面滚动；继续失败不再反复请求，等重载首页后重新获取游标。
      if (!(await readableTab(win))) return CLOSED;
    }
  }
  if (scroll) {
    const advance = win.groupId != null && platform === "instagram";
    await runListScript(win, {
      target: { tabId: win.tabId },
      func: advance ? advanceInstagramFeed : scrollFeed,
      args: advance ? [] : [0.6, 1.2, feed.cardSelector || ""]
    });
    await pause(1800, 4000);
    const changed = checkSource(await readableTab(win));
    if (changed) return changed;
  }
  const read = async () => (await runListScript(win, {
    target: { tabId: win.tabId }, func: feed.scan, world: feed.world || "ISOLATED", injectImmediately: true
  }))[0]?.result;
  let out = await read();
  // 登录状态可能晚于首屏到达。普通登录提示短暂复查一次，明确的验证或设备限制直接退出。
  if ((platform === "xhs" || platform === "instagram") && out?.loginWall && !out.verification && !out.deviceLimit) {
    await sleep(1200);
    const changed = checkSource(await readableTab(win));
    if (changed) return changed;
    out = await read();
  }
  if (!Array.isArray(out?.cards)) return { ok: false, error: "列表页没有返回扫描结果" };
  const cards = accept(out.cards);
  let searchExhausted = false;
  if (platform === "instagram" && keyword && cards.length && !out.loginWall && !out.verification) {
    const seen = new Set(cards.map(card => card.key));
    let grid;
    try {
      const results = await runListScript(win, {
        target: { tabId: win.tabId }, func: readInstagramSearchGrid, args: [keyword, [...seen]], world: "MAIN"
      });
      grid = results?.[0]?.result;
    } catch (error) {
      if (error instanceof FrozenPageError) throw error;
      // 组件改版或不可读时仍使用已验证的 DOM 链接。
    }
    const changed = checkSource(await readableTab(win));
    if (changed) return changed;
    if (Array.isArray(grid?.items)) {
      for (const item of grid.items) {
        const key = item?.code;
        if (typeof key !== "string" || !/^[\w-]{1,64}$/.test(key) || seen.has(key)) continue;
        seen.add(key);
        // 只接受编号，由后台构造站内永久链接，不能把网页提供的任意 URL 交给采集器。
        const ad = item.ad === true;
        const media = item.mediaType === 2 ? "video" : [1, 8].includes(item.mediaType) ? "image" : "";
        cards.push({ key, url: `https://www.instagram.com/p/${key}/`, title: key, author: "", likes: -1,
          ad, adLabel: ad ? "赞助内容" : "", media });
      }
      searchExhausted = grid.exhausted === true && seen.size === grid.items.length;
    }
  }
  // 等待后的原位复查不能重置已经前进或失败的游标。首屏只有空壳或缺游标时，仍允许滚动补载。
  const hasPage = out.timelineHasNext === true && typeof out.timelineCursor === "string" && out.timelineCursor.length > 0;
  const lastPage = out.fromTimeline && out.timelineHasNext === false;
  if (!scroll && instagramHome && !instagramPages.has(runId) && (hasPage || lastPage)) {
    const cursor = typeof out.timelineCursor === "string" ? out.timelineCursor : "";
    instagramPages.set(runId, { cursor, hasNext: out.timelineHasNext === true && !!cursor, failed: false });
  }
  return {
    ok: true, cards, loginWall: !!out.loginWall, verification: !!out.verification,
    ...(searchExhausted ? { exhausted: true } : {}),
    deviceLimit: platform === "xhs" && !!out.deviceLimit,
    fromTimeline: platform === "instagram" && !!out.fromTimeline
  };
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

async function collectOne(runId, { platform, url: rawUrl, filters, aiKeywords, aiExclude, minImages, imagesOnly }, loadAI) {
  const url = String(rawUrl || "");
  const topics = normalizeAIKeywords(aiKeywords);
  const exclude = normalizeAIKeywords(aiExclude);
  const mine = new AbortController();
  collecting.set(runId, mine);
  let started = false;
  let aiFailed = false;
  try {
    const win = await windowFor(runId);
    const tab = await workTab(win, win?.detailId ?? win?.tabId);
    if (!tab) return CLOSED;
    mine.signal.throwIfAborted();
    started = true;
    let preparedTab = null;
    if (win.groupId != null) {
      if (!await navigateWorkTab(win, tab, url)) return CLOSED;
      const loaded = await waitTabLoaded(win, mine.signal, win.detailId);
      if (!loaded.ok) return loaded;
      preparedTab = loaded.tab;
    }
    mine.signal.throwIfAborted();
    const res = await collectUrl(url, {
      imagesOnly: imagesOnly === true || filters?.media === "image",
      requiredImages: Number.isSafeInteger(minImages) && minImages > 0 ? minImages : 0,
      windowId: win.windowId,
      preparedTab,
      signal: mine.signal,
      async skipBeforeDownload(post) {
        if (!filters && !topics.length && !exclude.length) return "";
        if (platform && (post.platform !== platform || (post.url && FEEDS[platform].idOf(post.url) !== FEEDS[platform].idOf(url)))) {
          throw new Error("详情页与列表中的作品不一致，未保存");
        }
        const reason = filters ? contentSkipReason({
          title: post.title,
          likes: post.extras?.likes ?? -1,
          media: post.videos?.length || post.kind === "video" ? "video" : post.images?.length ? "image" : "text"
        }, filters) : "";
        if (reason || !topics.length) return reason;
        try {
          return await batchTopicSkipReason({ post, keywords: topics, loadAI, signal: mine.signal });
        } catch (error) {
          aiFailed = true;
          throw error;
        }
      },
      skipBeforeSave: exclude.length ? async (post, blobs) => {
        try {
          return await batchExcludeReason({ post, blobs, exclude, loadAI, signal: mine.signal });
        } catch (error) {
          aiFailed = true;
          throw error;
        }
      } : null,
      shouldStop: () => mine.signal.aborted
    });
    if (res?.ok && res.record?.id) notifyCollected(res.record);
    if (mine.signal.aborted) return { ok: false, stopped: true, error: "已停止" };
    if (aiFailed) return { ok: false, aiFailed: true, error: res.error };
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
    // 只有在 waitTabLoaded 确认冻结时才知道 collectUrl 尚未执行，可以重载同一详情。
    if (e instanceof FrozenPageError) return { ok: false, frozen: true, retryable: !mine.signal.aborted, error: e.message };
    // 其他异常沿用导航后不重试的约定，避免重复入库。
    return { ok: false, retryable: !started && !mine.signal.aborted, error: String(e?.message || e) };
  } finally {
    if (collecting.get(runId) === mine) collecting.delete(runId);
  }
}

async function closeWindow(runId) {
  opening.get(runId)?.abort();
  collecting.get(runId)?.abort();
  instagramPages.delete(runId);
  releaseWorkTabs(runId);
  const win = await windowFor(runId);
  if (!win) return { ok: true };
  if (win.groupId != null) await closeQuietGroup(win);
  else if (await workTab(win)) await chrome.windows.remove(win.windowId).catch(() => {});
  await chrome.storage.session.remove(windowKey(runId));
  return { ok: true };
}

async function showLoginWindow(runId) {
  const win = await windowFor(runId);
  if (win?.groupId != null) return { ok: false, error: "后台采集不会弹出登录窗口" };
  if (!(await workTab(win))) return CLOSED;
  // 这个窗口留给用户登录，后续平台换新窗口，收尾时也不要把登录页关掉。
  await chrome.storage.session.remove(windowKey(runId));
  await chrome.windows.update(win.windowId, { focused: true, state: "normal" });
  return { ok: true };
}

/** background.js 的 onMessage 里调用；不是批量采集的消息返回 false */
export function handleBatchMessage(msg, sendResponse, senderTab, loadAI) {
  const runId = msg.runId || "";
  const reply = (p) => p.then(sendResponse, (error) => sendResponse({
    ok: false, frozen: error instanceof FrozenPageError, error: String(error?.message || error)
  }));
  switch (msg.type) {
    case "inkstream:batch-ping":
      sendResponse({ ok: true });
      return false;
    case "inkstream:batch-open":
      reply(openPage(runId, msg, senderTab?.windowId));
      return true;
    case "inkstream:batch-sync-group":
      reply(openPage(runId, null, senderTab?.windowId));
      return true;
    case "inkstream:batch-scan":
      reply(scanPage(runId, String(msg.platform || ""), !!msg.scroll, msg.keyword));
      return true;
    case "inkstream:batch-collect":
      reply(collectOne(runId, msg, loadAI));
      return true;
    case "inkstream:batch-stop":
      opening.get(runId)?.abort();
      collecting.get(runId)?.abort();
      instagramPages.delete(runId);
      releaseWorkTabs(runId);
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
