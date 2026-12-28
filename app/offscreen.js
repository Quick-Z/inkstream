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
import { startRun } from "./batch-run.js";
import { installOffscreenBatchHost } from "./batch-host.js";
import { LIVE_KEY } from "../shared/batch-config.js";

installOffscreenBatchHost();

const CHANNEL = "inkstream-offscreen-download";
// 下载中的大 zip 可能要传一会儿，留足时间；页面关掉时浏览器也会自动回收
const KEEP_MS = 10 * 60 * 1000;

const channel = new BroadcastChannel(CHANNEL);
const urls = new Map();

// 只接受扩展后台发来的指令；页面（包括内容脚本）不能借 hidden 页面控制采集。
function fromBackground(sender) {
  return !!sender && sender.id === chrome.runtime.id && !sender.tab &&
    (!sender.url || sender.url === chrome.runtime.getURL("background.js"));
}

let batchTask = null;
let batchStarting = false;
let batchStopping = null;
// 上次浏览器被关掉或扩展重载后，隐藏页面重新创建时清理遗留的 running 状态，避免页面一直显示运行中。
const batchReady = (async () => {
  try {
    const got = await chrome.runtime.sendMessage({ type: "inkstream:batch-host-rpc", method: "storageGet", area: "local", keys: LIVE_KEY });
    const live = got?.ok ? got.value?.[LIVE_KEY] : null;
    if (live && live.running) {
      const status = "上次采集已中断（浏览器已关闭或扩展已重载）";
      await chrome.runtime.sendMessage({
        type: "inkstream:batch-host-rpc", method: "storageSet", area: "local",
        values: { [LIVE_KEY]: { ...live, running: false, phase: "done", platform: "", status, endedAt: Date.now() } }
      });
    }
  } catch {
    /* 读不到状态时不影响接下来的任务 */
  }
})();

async function startBatchFromHost(msg) {
  if (batchTask || batchStarting) return { ok: false, running: true, error: "已有批量采集任务在运行" };
  batchStarting = true;
  try {
    const task = startRun({
      config: msg.config,
      scheduledRun: msg.scheduled === true,
      onEnd: () => {
        if (batchTask === task) batchTask = null;
      }
    });
    batchTask = task;
    await task.ready;
    return { ok: true, batchId: task.batchId };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    batchStarting = false;
  }
}

async function stopBatchFromHost() {
  if (!batchTask) {
    // 没有运行器时的停止请求：清掉遗留的运行中状态，避免页面按钮卡在「停止」。
    try {
      const got = await chrome.runtime.sendMessage({ type: "inkstream:batch-host-rpc", method: "storageGet", area: "local", keys: LIVE_KEY });
      const live = got?.ok ? got.value?.[LIVE_KEY] : null;
      if (live?.running) {
        await chrome.runtime.sendMessage({
          type: "inkstream:batch-host-rpc", method: "storageSet", area: "local",
          values: { [LIVE_KEY]: { ...live, running: false, phase: "done", platform: "", status: "已停止", endedAt: Date.now() } }
        });
      }
    } catch { /* 忽略清理失败 */ }
    return { ok: true, stopped: false };
  }
  batchStopping ||= (async () => {
    const task = batchTask;
    task.stop();
    // 最多等 3 秒让运行器写完停止状态；页面随后通过 storage 看到 running=false。
    for (let i = 0; i < 60 && batchTask === task; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    return { ok: true, stopped: true, batchId: task.batchId };
  })().finally(() => { batchStopping = null; });
  return batchStopping;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "inkstream:operations-ai-config") {
    // 只经请求的响应通道回复同一扩展的后台，严禁把密钥广播到页面。
    if (!fromBackground(sender)) return false;
    sendResponse(loadAIConfig());
    return false;
  }
  if (msg?.type === "inkstream:batch-host") {
    if (!fromBackground(sender)) return false;
    const method = msg.method;
    if (method === "start") {
      startBatchFromHost(msg).then(sendResponse, (error) => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    if (method === "stop") {
      stopBatchFromHost().then(sendResponse, (error) => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    if (method === "status") {
      batchReady.then(() => sendResponse({ ok: true, running: !!batchTask, batchId: batchTask?.batchId || "" }));
      return true;
    }
    sendResponse({ ok: false, error: "不认识的批量采集指令" });
    return false;
  }
  if (msg && msg.type === "inkstream:offscreen-ping") {
    batchReady.then(() => sendResponse({ ok: true }));
    return true;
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
