/** 运营页持有本次任务，不给采集任务或 Agent 增加操作权限。 */
import { OPERATIONS, fold } from "./operations-rules.js";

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
        const waitText = result.status === "verify" ? "请在已打开的小红书搜索页完成安全验证" : "请在已打开的小红书搜索页完成扫码登录";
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
        if (!adapter.isSearch(tab.url, keyword)) throw new Error("未进入预期搜索页，请检查登录或验证提示");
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
export async function runOperations({ rules, preview, approved, signal, onStatus, onResult, loginWaitMs = LOGIN_WAIT_MS }, adapters = OPERATIONS) {
  let count = 0;
  for (const rule of rules) {
    signal.throwIfAborted();
    const platform = rule.platform;
    const adapter = adapters[platform];
    const scope = approved?.get(platform);
    if (approved && !scope?.size) continue;
    try {
      count += await runPlatform({
        rule, adapter, preview, approved: scope, signal, loginWaitMs,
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

/** 预览和执行共用筛选逻辑。确认预览后用编号和标题限定范围，搜索顺序变化也不会补入新帖子。 */
async function runPlatform({ rule, adapter, preview, approved, signal, loginWaitMs, onStatus, onResult }) {
  const session = { tabId: null };
  const seen = new Set();
  let matched = 0;
  let completed = false;
  const target = approved ? Math.min(approved.size, rule.limit) : rule.limit;
  try {
    for (const keyword of rule.keywords) {
      if (matched >= target) break;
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
            if (seen.has(card.key) || !adapter.validCard(card)) continue;
            if (approved && approved.get(card.key) !== card.title) continue;
            const title = fold(card.title);
            const hit = rule.keywords.find((word) => title.includes(fold(word)));
            if (!hit) continue;
            seen.add(card.key);
            const excluded = rule.exclude.find((word) => title.includes(fold(word)));
            const reason = card.ad ? "平台标记为广告" : excluded ? `标题含「${excluded}」` : "";
            const post = { key: card.key, title: card.title, url: card.url, author: card.author, keyword: hit };
            if (reason) {
              onResult({ ...post, status: "skipped", reason });
              continue;
            }
            onStatus(`${preview ? "正在预览" : "正在检查并点赞"}「${card.title}」`);
            const result = await step(preview ? "preview" : "like", { key: card.key, title: card.title });
            onResult({ ...post, ...result });
            if (result.status === "failed") throw new Error(result.reason);
            if (result.status === "liked" || result.status === "preview") matched++;
            if (matched >= target) return;
            if (result.status === "liked") await pause(2000, signal);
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
