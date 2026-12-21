/**
 * 墨川 — 隐藏的下载组件（offscreen document）
 *
 * MV3 的 service worker 里没有 URL.createObjectURL。页面采集按钮把 zip 打好后，
 * 通过 BroadcastChannel 把 Blob 结构化克隆到这里，由这个页面生成 blob: 地址，
 * 再交回后台用 chrome.downloads 下载。这样文件名能正常用帖子标题。
 *
 * 同时为扩展后台读取本机 AI 配置，不转发给站点或内容脚本。
 */
import { loadAIConfig } from "./ai-config.js";

const CHANNEL = "inkstream-offscreen-download";
// 下载中的大 zip 可能要传一会儿，留足时间；页面关掉时浏览器也会自动回收
const KEEP_MS = 10 * 60 * 1000;

const channel = new BroadcastChannel(CHANNEL);
const urls = new Map();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "inkstream:operations-ai-config") {
    // 只经请求的响应通道回复同一扩展的后台，严禁把密钥广播到页面。
    if (sender.id !== chrome.runtime.id || sender.tab || (sender.url && sender.url !== chrome.runtime.getURL("background.js"))) return false;
    sendResponse(loadAIConfig());
    return false;
  }
  if (msg && msg.type === "inkstream:offscreen-ping") {
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

channel.addEventListener("message", (ev) => {
  const msg = ev.data;
  if (!msg || msg.type !== "zip" || !msg.id) return;

  let url = "";
  try {
    url = URL.createObjectURL(msg.blob);
  } catch (e) {
    channel.postMessage({
      type: "zip-error",
      id: msg.id,
      error: String((e && e.message) || e) || "生成下载地址失败"
    });
    return;
  }

  urls.set(msg.id, url);
  channel.postMessage({ type: "zip-ready", id: msg.id, url });

  setTimeout(() => {
    const old = urls.get(msg.id);
    if (!old) return;
    try {
      URL.revokeObjectURL(old);
    } catch (e) {
      /* ignore */
    }
    urls.delete(msg.id);
  }, KEEP_MS);
});
