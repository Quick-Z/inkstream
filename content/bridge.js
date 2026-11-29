/**
 * 墨川 inkstream — 页面侧中继（隔离世界）
 * 只做一件事：把扩展的消息转发给页面主世界的适配器，再把结果带回去。
 */
(() => {
  // 后台有时会主动补注入一次（页面脚本没跑到、或插件重载后旧标签页失联），别装两遍
  if (window.__inkstreamBridgeLoaded) return;
  window.__inkstreamBridgeLoaded = true;

  const SRC_BRIDGE = "inkstream-bridge";
  const SRC_PAGE = "inkstream-page";
  const pending = new Map();
  let seq = 0;

  // 向后台报到：后台据此判断这个标签页里的脚本是不是最新版
  try {
    chrome.runtime
      .sendMessage({ type: "inkstream:hello", protocol: 2, url: location.href })
      .catch(() => {});
  } catch (e) {
    /* ignore */
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    const data = ev.data;
    if (!data || data.source !== SRC_PAGE || !data.id) return;
    const done = pending.get(data.id);
    if (!done) return;
    pending.delete(data.id);
    done(data.result || { ok: false, error: "适配器没有返回结果" });
  });

  // 页面里的适配器会持续上报进度，直接转给扩展
  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    const data = ev.data;
    if (!data || data.source !== "inkstream-progress") return;
    try {
      chrome.runtime
        .sendMessage({ type: "inkstream:progress", platformId: data.platformId, info: data.info })
        .catch(() => {});
    } catch (e) {
      /* 扩展刷新时上下文可能失效，忽略 */
    }
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "inkstream:ping") {
      sendResponse({ ok: true, protocol: 2 });
      return false;
    }
    if (!msg || msg.type !== "inkstream:run") return;
    const id = "r" + ++seq + "_" + Date.now();
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      sendResponse({ ok: false, error: "页面脚本执行超时（300 秒）" });
    }, 300000);

    pending.set(id, (result) => {
      clearTimeout(timer);
      sendResponse(result);
    });

    window.postMessage(
      {
        source: SRC_BRIDGE,
        id,
        platformId: msg.platformId,
        payload: msg.payload
      },
      "*"
    );
    return true;
  });
})();
