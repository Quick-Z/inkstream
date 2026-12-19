/**
 * 墨川 — 和「墨川连接器」的连线（跑在 service worker 里）
 *
 * 墨川连接器是用户电脑上的一个小程序（connector/inkstream-connector.mjs），由 Agent 客户端
 * （Claude Code、Codex、Cursor、WorkBuddy…）按 MCP 协议启动。它在本机 127.0.0.1:52830 开一个 WebSocket，
 * 墨川作为客户端连上去，收到请求就交给 agent-tasks.js 执行，再把结果送回去。
 *
 * 安全：
 *   - 设置页「允许 Agent 控制」默认关闭；关着时不连。
 *   - 只连本机地址。
 *   - 配对口令只存在本机：双方各出一个随机数，用口令算 HMAC 互相证明，口令本身不在线上传。
 *     口令不对的连接器什么都调不了；墨川也不会把请求发给没证明自己的一方。
 *   - Agent 只能调 agent-tasks.js 里那几个采集方法，没有通用的点击 / 输入 / 执行脚本。
 *
 * 保活：Chrome 116 起，WebSocket 有收发就能让 service worker 不被回收，这里每 20 秒发一次 ping。
 * 断线后按 1s → 2s → 5s → 10s → 30s 重试；service worker 被回收后由每分钟一次的闹钟拉起来重连。
 */

import { agentStatus, agentCollectFeed, agentCollectUrls, agentJob, agentStopJob } from "./agent-tasks.js";
import { AGENT_CONFIG_KEY, AGENT_STATUS_KEY, AGENT_ALARM, CONNECTOR_PORT } from "./agent-keys.js";
const PROTOCOL = 1;
const PING_MS = 20000;
const PROBE_TIMEOUT_MS = 2500;
const BACKOFF = [1000, 2000, 5000, 10000, 30000];

const METHODS = {
  status: agentStatus,
  collect_feed: agentCollectFeed,
  collect_urls: agentCollectUrls,
  job: agentJob,
  stop_job: agentStopJob
};

let ws = null;
let probe = null;
let pingTimer = null;
let retryTimer = null;
let retries = 0;
let wanted = false;
let token = "";

/* ------------------------------------------------------------------ */
/* 配置和状态                                                          */
/* ------------------------------------------------------------------ */

export async function readAgentConfig() {
  const got = await chrome.storage.local.get(AGENT_CONFIG_KEY);
  const cfg = got[AGENT_CONFIG_KEY] || {};
  return { enabled: !!cfg.enabled, token: String(cfg.token || "") };
}

function setStatus(state, extra = {}) {
  chrome.storage.local
    .set({ [AGENT_STATUS_KEY]: { state, at: Date.now(), ...extra } })
    .catch(() => {});
}

/* ------------------------------------------------------------------ */
/* HMAC                                                                */
/* ------------------------------------------------------------------ */

const enc = new TextEncoder();

async function hmac(key, text) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHex(bytes = 16) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 比较两个十六进制串，不因为前几位不同就提前返回 */
function sameHex(a, b) {
  a = String(a || "");
  b = String(b || "");
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ------------------------------------------------------------------ */
/* 连线                                                                */
/* ------------------------------------------------------------------ */

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function clearTimers() {
  if (pingTimer) clearInterval(pingTimer);
  pingTimer = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

function scheduleRetry() {
  if (!wanted || retryTimer) return;
  const delay = BACKOFF[Math.min(retries, BACKOFF.length - 1)];
  retries += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, delay);
}

// 连接器只在 Agent 客户端运行时在线。直接拨离线的 WebSocket 即便处理了
// onerror，Chromium 仍会在扩展管理页记录错误。先用无凭据的 GET 探测本机端口。
async function connectorAvailable(signal) {
  try {
    const res = await fetch(`http://127.0.0.1:${CONNECTOR_PORT}/health`, {
      mode: "no-cors",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal
    });
    // 未授予本机站点权限时只能判断端口有响应，身份仍由后续双向配对验证。
    if (res.type === "opaque") return true;
    return res.ok && (await res.json()).app === "inkstream-connector";
  } catch {
    return false;
  }
}

async function connect() {
  if (!wanted || !token || ws || probe || retryTimer) return;
  const current = new AbortController();
  probe = current;
  const timeout = setTimeout(() => current.abort(), PROBE_TIMEOUT_MS);
  const available = await connectorAvailable(current.signal);
  clearTimeout(timeout);
  if (probe !== current) return; // 探测期间关闭了连接或更换了口令
  probe = null;
  if (!available || current.signal.aborted) {
    scheduleRetry();
    return;
  }
  let sock;
  try {
    sock = new WebSocket(`ws://127.0.0.1:${CONNECTOR_PORT}/inkstream`);
  } catch (e) {
    setStatus("waiting");
    scheduleRetry();
    return;
  }
  ws = sock;
  let authed = false;
  let myNonce = "";

  sock.onmessage = async (ev) => {
    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch (e) {
      return;
    }
    if (sock !== ws) return;

    if (!authed) {
      if (msg.t === "hello" && msg.nonce) {
        myNonce = randomHex();
        send({
          t: "auth",
          role: "extension",
          protocol: PROTOCOL,
          proof: await hmac(token, `ext:${msg.nonce}`),
          nonce: myNonce,
          version: chrome.runtime.getManifest().version
        });
        return;
      }
      if (msg.t === "welcome") {
        // 连接器也要证明自己知道口令，不然别把任何东西交给它
        if (!sameHex(msg.proof, await hmac(token, `hub:${myNonce}`))) {
          setStatus("bad_token");
          sock.close(4001, "bad proof");
          return;
        }
        authed = true;
        retries = 0;
        setStatus("connected", { connectorVersion: String(msg.version || "") });
        pingTimer = setInterval(() => send({ t: "ping" }), PING_MS);
        return;
      }
      if (msg.t === "denied") {
        setStatus("bad_token", { reason: String(msg.reason || "") });
        return;
      }
      return;
    }

    if (msg.t === "req" && msg.id != null) {
      const fn = METHODS[msg.method];
      if (!fn) {
        // 连接器比插件新：它会了插件还不会的功能
        send({
          t: "res",
          id: msg.id,
          ok: false,
          error: `墨川插件版本太旧，还不支持这个功能（${msg.method}）：请把墨川插件更新到最新版后再试`
        });
        return;
      }
      try {
        const result = await fn(msg.params || {});
        send({ t: "res", id: msg.id, ok: true, result });
      } catch (e) {
        send({ t: "res", id: msg.id, ok: false, error: String((e && e.message) || e) });
      }
    }
  };

  sock.onclose = (ev) => {
    if (sock !== ws) return;
    ws = null;
    clearTimers();
    if (!wanted) return;
    // 口令不对就别一直撞：等用户在设置页换口令 / 重新配对（storage 变化会再拉起来）
    if (ev.code === 4001 || ev.code === 4003) {
      setStatus("bad_token");
      return;
    }
    setStatus("waiting");
    scheduleRetry();
  };

  sock.onerror = () => {
    // 连不上（连接器没在跑）时浏览器会先报 error 再 close，统一在 onclose 里处理
  };
}

function disconnect() {
  clearTimers();
  probe?.abort();
  probe = null;
  retries = 0;
  if (ws) {
    const s = ws;
    ws = null;
    try {
      s.close(1000, "off");
    } catch (e) {
      /* ignore */
    }
  }
}

/** 按存储里的配置连 / 断。service worker 启动、闹钟、设置变化时都调它 */
export async function syncAgentLink() {
  const cfg = await readAgentConfig();
  const changed = cfg.token !== token;
  wanted = cfg.enabled && !!cfg.token;
  token = cfg.token;
  if (!wanted) {
    disconnect();
    chrome.alarms.clear(AGENT_ALARM).catch(() => {});
    setStatus("off");
    return;
  }
  chrome.alarms.create(AGENT_ALARM, { periodInMinutes: 1 });
  if (changed) disconnect();
  if (!ws && !probe && !retryTimer) {
    setStatus("waiting");
    await connect();
  }
}

/** 在 background.js 里调用一次：挂上设置变化和闹钟 */
export function initAgentLink() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[AGENT_CONFIG_KEY]) syncAgentLink().catch(() => {});
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === AGENT_ALARM) {
      syncAgentLink().catch(() => {});
    }
  });
  syncAgentLink().catch(() => {});
}
