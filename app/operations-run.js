/** 开发者版运营执行器。后台调度器每次只传入本轮额度。 */
import { OPERATIONS, dwellSeconds, matchText } from "./operations-rules.js";

// 小红书的搜索结果页需要人完成扫码 / 安全验证；保持同一张搜索页等待，避免每次重开后重复扫码。
const LOGIN_WAIT_MS = 120000;

function pause(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve) => {
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

async function activateSearchTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (chrome.windows?.update && tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
}

async function closeSearchTab(tabId) {
  if (tabId == null) return;
  await chrome.tabs.remove(tabId).catch(() => {});
}

/**
 * 每个平台复用一张搜索页。遇到登录 / 验证时把这张页切到前台并等待，扫码完成后自动继续。
 * 用户切走地址或关闭标签页时停止；出错时保留页面，方便查看平台提示。
 */
async function withSearch(adapter, keyword, signal, visit, { session, onStatus = () => {}, loginWaitMs = LOGIN_WAIT_MS } = {}) {
  signal.throwIfAborted();
  const url = adapter.searchUrl(keyword);
  let tabId = session.tabId || null;
  if (tabId != null) {
    try {
      await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { url, active: false });
    } catch (error) {
      if (!/No tab with id|Invalid tab ID/i.test(String(error?.message || error))) throw error;
      session.tabId = null;
      tabId = null;
    }
  }
  if (tabId == null) {
    const created = await chrome.tabs.create({ url, active: false });
    tabId = created.id;
    session.tabId = tabId;
  }
  let documentId = "";

  async function inject(func, ...args) {
    signal.throwIfAborted();
    const target = documentId ? { tabId, documentIds: [documentId] } : { tabId };
    const [frame] = await chrome.scripting.executeScript({ target, world: "ISOLATED", func, args });
    if (!frame?.result || !frame.documentId) throw new Error("未能读取搜索结果，请检查搜索页");
    documentId = frame.documentId;
    const result = frame.result;
    // login / verify 是可恢复状态，交给 waitUntilReady；其他 stop 才是本轮错误。
    if (result.status === "stop") throw new Error(result.reason);
    return result;
  }

  const step = (action, post = null) => inject(adapter.step, keyword, action, post);
  let prompted = "";
  const waitUntilReady = async (initial = null) => {
    let result = initial || (await step("guard"));
    while (result.status === "login" || result.status === "verify") {
      if (loginWaitMs <= 0) throw new Error(result.reason);
      if (!prompted || prompted !== result.status) {
        prompted = result.status;
        await activateSearchTab(tabId);
        const waitText = `请在已打开的${adapter.label}搜索页完成${result.status === "verify" ? "安全验证" : "登录"}`;
        onStatus(`${waitText}，完成后会自动继续（最多等待 2 分钟）`);
      }
      const until = Date.now() + loginWaitMs;
      while (Date.now() < until) {
        await pause(1000, signal);
        result = await step("guard");
        if (result.status !== "login" && result.status !== "verify") return result;
      }
      throw new Error(result.reason + "，等待超时，请完成后再重试");
    }
    return result;
  };
  const guardedStep = async (action, post = null) => {
    const result = await step(action, post);
    if (result.status !== "login" && result.status !== "verify") return result;
    // 点赞动作中途掉登录不能继续下一条，避免在登录弹窗下误报或重复互动。
    if (action === "like") throw new Error(result.reason);
    return waitUntilReady(result);
  };

  try {
    const deadline = Date.now() + 30000;
    for (;;) {
      signal.throwIfAborted();
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "complete" && !tab.pendingUrl && tab.url !== "about:blank") {
        if (!adapter.isSearch(tab.url, keyword)) {
          if (adapter.isLoginWall?.(tab.url)) {
            await activateSearchTab(tabId);
            throw new Error("请在已打开的页面登录或完成验证后重新开始");
          }
          throw new Error("未进入预期搜索页，请检查登录或验证提示");
        }
        break;
      }
      if (Date.now() > deadline) throw new Error("搜索页加载超时，请检查网络");
      await pause(400, signal);
    }
    await visit(guardedStep, () => inject(adapter.scan));
  } catch (error) {
    if (/No tab with id|Invalid tab ID|No document with id|Frame .*removed/i.test(String(error?.message || error))) {
      session.tabId = null;
      throw new Error(/No document|Frame .*removed/i.test(String(error?.message || error)) ? "搜索页已关闭或刷新" : "搜索页已关闭");
    }
    throw error;
  }
}

/** 各平台依次执行。编号和预览范围按平台隔离，预览中没有命中的平台不能回退到普通运行。 */
export async function runOperations({ rules, preview, approved, signal, onStatus, onResult, loginWaitMs = LOGIN_WAIT_MS,
  seenKeys = [], beforeLike, until = Infinity, maxPosts = Infinity }, adapters = OPERATIONS) {
  let count = 0;
  for (const rule of rules) {
    signal.throwIfAborted();
    const platform = rule.platform;
    const adapter = adapters[platform];
    const scope = approved?.get(platform);
    if (approved && !scope?.size) continue;
    try {
      count += await runPlatform({
        rule, adapter, preview, approved: scope, signal, loginWaitMs, seenKeys, beforeLike, until, maxPosts,
        onStatus: (text) => onStatus(`${adapter.label} · ${text}`),
        onResult: (item) => onResult({ ...item, platform })
      });
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(`${adapter.label} · ${error.message}`);
    }
  }
  signal.throwIfAborted();
  return count;
}

// 小红书能在搜索页读标题和点赞。只有开启浏览才打开临时详情页，停留前后核对同一文档。
async function browseDetail(adapter, post, seconds, signal) {
  const { id: tabId } = await chrome.tabs.create({ url: post.url, active: false });
  let documentId;
  let finished = false;
  async function check() {
    signal.throwIfAborted();
    const tab = await chrome.tabs.get(tabId);
    if (tab.pendingUrl || tab.status !== "complete" || tab.url === "about:blank") {
      if (documentId) throw new Error("详情页已关闭或刷新");
      return { status: "loading" };
    }
    if (!adapter.validCard({ key: post.key, url: tab.url })) throw new Error("未进入预期帖子，请检查详情页");
    signal.throwIfAborted();
    const target = documentId ? { tabId, documentIds: [documentId] } : { tabId };
    const [frame] = await chrome.scripting.executeScript({
      target, world: "ISOLATED", func: adapter.checkDetail, args: [{ key: post.key, title: post.title }]
    });
    if (!frame?.documentId || !frame.result) throw new Error("无法确认帖子详情");
    documentId = frame.documentId;
    if (frame.result.status === "stop") throw new Error(frame.result.reason);
    return frame.result;
  }
  try {
    for (let i = 0; i < 50; i++) {
      let result = await check();
      if (result.status === "loading") {
        await pause(400, signal);
        continue;
      }
      if (result.status === "opened") {
        await pause(seconds * 1000, signal);
        result = await check();
      }
      signal.throwIfAborted();
      if (result.status === "loading") throw new Error("详情页已变化");
      finished = true;
      return result.status === "opened" ? { status: "browsed" } : result;
    }
    throw new Error("读取帖子详情超时");
  } finally {
    // 异常时保留现场。用户切到其他地址后，不关闭已接管的标签页。
    if (finished || signal.aborted) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && adapter.validCard({ key: post.key, url: tab.pendingUrl || tab.url })) await closeSearchTab(tabId);
    }
  }
}

/** 两个额度独立消耗。已经点过赞的帖子也可浏览，不会因此再点一次。 */
async function processPost({ card, adapter, rule, approved, preview, browse, like, step, signal, onResult, onStatus, beforeLike, until }) {
  const { key, title, url, author } = card;
  if (!title || (approved && approved.get(key) !== title)) return;
  const match = matchText(rule, title);
  if (!match) return;
  const { keyword, excluded } = match;
  const post = { key, title, url, author, keyword };
  if (card.ad || excluded) {
    const reason = card.ad ? "平台标记为广告" : `${adapter.requiresDetail ? "配文" : "标题"}含「${excluded}」`;
    onResult({ ...post, status: "skipped", reason });
    return;
  }
  const summary = title.length > 48 ? title.slice(0, 48) + "…" : title;
  if (browse) {
    const seconds = dwellSeconds(rule);
    if (Date.now() + seconds * 1000 > until) throw new Error("本轮工作时间不足");
    onStatus(`正在浏览「${summary}」· ${seconds} 秒`);
    let result;
    if (adapter.requiresDetail) {
      // Instagram 筛选时已打开详情，直接复用，避免重复访问。
      await pause(seconds * 1000, signal);
      result = await step("browse", { key, title });
    } else {
      // 浏览上一条期间搜索页可能已被关闭、跳转，或出现了验证提示。
      await step("guard");
      signal.throwIfAborted();
      result = await browseDetail(adapter, post, seconds, signal);
    }
    if (result.status !== "browsed") {
      onResult({ ...post, ...result });
      return;
    }
    post.browsed = true;
  }
  if (!like) {
    if (post.browsed) onResult({ ...post, status: "browsed" });
    return;
  }
  onStatus(`${preview ? "正在预览" : "正在检查并点赞"}「${summary}」`);
  let result;
  try {
    signal.throwIfAborted();
    if (!preview && beforeLike) await beforeLike(key);
    signal.throwIfAborted();
    if (Date.now() >= until) throw new Error("工作时段已结束");
    result = await step(preview ? "preview" : "like", { key, title, until: Number.isFinite(until) ? until : null });
  } catch (error) {
    if (post.browsed) onResult({ ...post, status: "browsed", reason: "点赞未完成" });
    throw error;
  }
  onResult({ ...post, ...result });
  if (result.status === "failed") throw new Error(result.reason);
  return result.status === "liked";
}

async function runPlatform({ rule, adapter, preview, approved, signal, loginWaitMs, onStatus, onResult, seenKeys, beforeLike, until, maxPosts }) {
  const session = { tabId: null };
  const seen = new Set(seenKeys);
  const browseTarget = preview || approved ? 0 : rule.browseLimit;
  const likeTarget = approved ? Math.min(approved.size, rule.likeLimit) : rule.likeLimit;
  let browsed = 0, liked = 0, matched = 0;
  let completed = false;
  const done = () => matched >= maxPosts || (browsed >= browseTarget && liked >= likeTarget);
  function report(item) {
    const hit = item.status === "liked" || item.status === "preview";
    if (item.browsed) browsed++;
    if (hit) liked++;
    if (hit || item.browsed) matched++;
    onResult(item);
  }
  try {
    for (const keyword of rule.keywords) {
      if (done() || Date.now() >= until) break;
      onStatus(`正在搜索「${keyword}」`);
      await withSearch(adapter, keyword, signal, async (step, scan) => {
        let cards = [];
        for (let attempt = 0; attempt < 20; attempt++) {
          const page = await step("guard");
          if (page.empty) return;
          cards = (await scan()).cards;
          if (cards.length) break;
          await pause(500, signal);
        }
        if (!cards.length) throw new Error("没有读到内容，请检查搜索结果和登录状态");
        for (let page = 0; page < 4; page++) {
          if (page) {
            await step("next");
            await pause(1500, signal);
            cards = (await scan()).cards;
          }
          for (const card of cards) {
            signal.throwIfAborted();
            if (Date.now() >= until) throw new Error("工作时段已结束");
            if (seen.has(card.key) || !adapter.validCard(card)) continue;
            if (approved && !approved.has(card.key)) continue;
            seen.add(card.key);
            let post = card;
            if (adapter.requiresDetail) {
              // Instagram 网格只有缩略图。先打开详情，再回到运营页做筛选和停止检查。
              if (card.ad) continue;
              onStatus(`正在查看「${keyword}」的搜索结果，已检查 ${seen.size} 条`);
              const detail = await step("open", { key: card.key, readOnly: liked >= likeTarget });
              if (detail.status !== "opened") continue;
              post = { ...card, title: detail.title, author: detail.author, ad: detail.ad };
            }
            signal.throwIfAborted();
            const clicked = await processPost({
              card: post, adapter, rule, approved, preview, step, signal, onResult: report, onStatus, beforeLike, until,
              browse: browsed < browseTarget, like: liked < likeTarget
            });
            if (done()) return;
            if (adapter.requiresDetail) await step("back", { key: card.key });
            if (clicked) await pause(2000, signal);
          }
        }
      }, { session, onStatus, loginWaitMs });
    }
    completed = true;
    return matched;
  } finally {
    // 成功或用户停止才收起任务页；平台报错时保留它，用户可以直接看提示或完成登录。
    if ((completed || signal.aborted) && session.tabId != null) {
      await closeSearchTab(session.tabId);
      session.tabId = null;
    }
  }
}
