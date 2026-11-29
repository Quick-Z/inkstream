/**
 * 墨川 inkstream — 采集中继（隔离世界）
 *
 * 和 content/bridge.js 一样只做转发：扩展的消息 → 页面主世界的采集器 → 结果带回去。
 * 单独一份，免得采集和推送两条链路互相牵制。
 */
(() => {
  if (window.__inkstreamCollectBridge) return;
  window.__inkstreamCollectBridge = true;

  const SRC_IN = "inkstream-collect-page"; // 采集器发回来的
  const SRC_OUT = "inkstream-collect-bridge"; // 发给采集器的
  const VERSION = 3;

  const pending = new Map();
  let seq = 0;

  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    const data = ev.data;
    if (!data || data.source !== SRC_IN || !data.id) return;
    const done = pending.get(data.id);
    if (!done) return;
    pending.delete(data.id);
    done(data.result || { ok: false, error: "采集器没有返回结果" });
  });

  function ask(type, payload, timeout) {
    const id = "c" + ++seq + "_" + Date.now();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(null);
      }, timeout);
      pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      window.postMessage({ source: SRC_OUT, id, type, ...payload }, "*");
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "inkstream:collect-ping") {
      ask("ping", {}, 1600).then((res) => {
        sendResponse(
          res && res.ok
            ? { ok: true, version: res.version || VERSION, href: res.href || location.href }
            : { ok: false }
        );
      });
      return true;
    }

    if (msg.type === "inkstream:collect") {
      ask("collect", { url: msg.url }, 120000).then((res) => {
        sendResponse(res || { ok: false, error: "页面读取超时，可能是页面结构变了" });
      });
      return true;
    }
  });
})();
