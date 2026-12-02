/**
 * 墨川 — 页面侧中继（隔离世界）
 * 只做一件事：把扩展的消息转发给页面主世界的适配器，再把结果带回去。
 */
(() => {
  // 后台有时会主动补注入一次（页面脚本没跑到、或插件重载后旧标签页失联），别装两遍。
  // 标记是个「还连着扩展吗」的函数：插件重载后留下的孤儿实例不再挡住新实例（隔离世界的全局页面看不到）
  const prevBridge = window.__inkstreamBridgeLoaded;
  if (typeof prevBridge === "function" && prevBridge()) return;
  window.__inkstreamBridgeLoaded = () => {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  };

  // S1：协议 3。来源字符串换新名字，旧版适配器收不到；请求带后台给的一次性 req 密钥，
  // 回包必须带同一轮的 reply 密钥才算数（密钥由后台经 executeScript 直接交给主世界，不走 postMessage）
  const SRC_BRIDGE = "inkstream-run";
  const SRC_PAGE = "inkstream-result";
  const PROTOCOL = 3;
  // id -> { done, reply, platformId }
  const pending = new Map();
  let seq = 0;

  function randomId() {
    try {
      const a = new Uint32Array(2);
      crypto.getRandomValues(a);
      return a[0].toString(36) + a[1].toString(36);
    } catch (e) {
      return Math.random().toString(36).slice(2);
    }
  }

  // 向后台报到：后台据此判断这个标签页里的脚本是不是最新版
  try {
    chrome.runtime
      .sendMessage({ type: "inkstream:hello", protocol: PROTOCOL, url: location.href })
      .catch(() => {});
  } catch (e) {
    /* ignore */
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const data = ev.data;
    if (!data || data.source !== SRC_PAGE || typeof data.id !== "string") return;
    const entry = pending.get(data.id);
    if (!entry) return;
    if (typeof data.key === "string" && data.key === entry.reply) {
      pending.delete(data.id);
      const result = data.result && typeof data.result === "object" ? data.result : null;
      entry.done(result || { ok: false, error: "适配器没有返回结果" });
      return;
    }
    // 适配器说「还没上膛」（页面刚跳转、密钥对不上）：不带密钥，只能让后台重新上膛再发，不会被当成结果
    if (data.unarmed === true && !data.key) {
      pending.delete(data.id);
      entry.done({ ok: false, unarmed: true, error: "页面脚本没有对上本轮密钥" });
    }
    // 其余（没带密钥、密钥不对）一律当作伪造的回执丢掉
  });

  // 页面里的适配器会持续上报进度，转给扩展。只转正在跑的那一轮，平台 id 用自己记下的，不信页面给的
  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const data = ev.data;
    if (!data || data.source !== "inkstream-progress" || typeof data.id !== "string") return;
    const entry = pending.get(data.id);
    if (!entry) return;
    try {
      chrome.runtime
        .sendMessage({ type: "inkstream:progress", platformId: entry.platformId, info: data.info })
        .catch(() => {});
    } catch (e) {
      /* 扩展刷新时上下文可能失效，忽略 */
    }
  });

  /** 叫停主世界里的适配器。ids 为空时叫停当前那一轮（SW 重启后 pending 已对不上） */
  function postAbort(ids, reason) {
    try {
      window.postMessage({ source: "inkstream-abort", ids, reason: String(reason || "") }, "*");
    } catch (e) {
      /* ignore */
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "inkstream:ping") {
      sendResponse({ ok: true, protocol: PROTOCOL });
      return false;
    }
    // R8：后台取消任务 / 判超时：转给主世界的适配器，它会停在保存前、不再点任何按钮
    if (msg && msg.type === "inkstream:abort") {
      postAbort([...pending.keys()], msg.reason || "任务已取消");
      sendResponse({ ok: true, pending: pending.size });
      return false;
    }
    if (!msg || msg.type !== "inkstream:run") return;
    const keys = msg.keys && typeof msg.keys === "object" ? msg.keys : null;
    if (!keys || typeof keys.req !== "string" || typeof keys.reply !== "string" || !keys.req || !keys.reply) {
      sendResponse({ ok: false, error: "缺少本轮通道密钥：扩展和页面脚本版本不一致，刷新页面后再推" });
      return false;
    }
    const id = "r" + ++seq + "_" + randomId();
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      // 只回一个错误不够：适配器还在跑，会接着写完并点保存。先让它停手
      postAbort([id], "页面脚本执行超时");
      sendResponse({
        ok: false,
        timeout: true,
        error: "页面脚本执行超时（300 秒），墨川已让页面停手；有的平台会自动存草稿，请到草稿箱确认"
      });
    }, 300000);

    pending.set(id, {
      reply: keys.reply,
      platformId: msg.platformId,
      done: (result) => {
        clearTimeout(timer);
        sendResponse(result);
      }
    });

    window.postMessage(
      {
        source: SRC_BRIDGE,
        id,
        key: keys.req,
        platformId: msg.platformId,
        payload: msg.payload
      },
      "*"
    );
    return true;
  });
})();
