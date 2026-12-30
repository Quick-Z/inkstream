/**
 * 墨川 — 采集引擎
 *
 * 跑在 service worker 里：开/复用标签页 → 让页面里的采集器读内容 →
 * 下载图片视频 → 写进 IndexedDB。弹窗、素材库、后台任务共用这一份。
 *
 * 素材尽量取「原图」：小红书去掉 `!xxx` 展示后缀并优先 ci.xiaohongshu.com，
 * Instagram / Facebook 去掉 stp 缩放参数，X 用 name=orig —— 取的都是网页里原始画质的那一份。
 */

import { platformOf, PLATFORMS } from "./platforms.js";
import { normalizeXhsTags } from "./text.js";
import { updateDoc, INDEX_KEY, recordKey, imagesKey, videosKey, indexEntryOf } from "./collect-db.js";
import { armMainWorld, probeMainWorld, COLLECTOR_ARM_EVENT, COLLECTOR_PROBE_EVENT } from "./msg-guard.js";
import { acquireMediaReferer, releaseMediaReferer } from "./media-referer.js";
import { muxAudioVideo } from "./mp4-mux.js";
import { MAX_VIDEO_BYTES } from "./media-limits.js";

export const MAX_IMAGES = 30;
export { MAX_VIDEO_BYTES };
const IMG_MAX_EDGE = 2400;
const IMG_KEEP_BYTES = 3 * 1024 * 1024;
const READ_TIMEOUT = 120000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* 链接判断                                                            */
/* ------------------------------------------------------------------ */

const POST_PATTERNS = {
  wechat: [/\/s\/[\w-]+/, /\/s\?/, /\/mp\/appmsg\/show/],
  xhs: [/\/explore\/[0-9a-z]+/i, /\/discovery\/item\//i, /xhslink\.com\//i],
  instagram: [/^https?:\/\/(?:[\w-]+\.)*instagram\.com\/(?:[\w.]+\/)?(?:p|reels?|tv)\/[\w-]+\/?(?:[?#]|$)/i],
  x: [/\/status\/\d+/],
  facebook: [/\/posts\//, /permalink\.php/, /story_fbid=/, /\/photo/, /\/videos\//, /\/reel\//, /\/watch\/?\?v=/],
  reddit: [/\/comments\/[a-z0-9]+/i, /\/r\/[^/]+\/s\/[a-z0-9_-]+/i],
  // 作品页 /video/<id>、图文 /note/<id>；首页 / 精选 / 主页里点开的弹窗是 ?modal_id=<id>；App 分享短链 v.douyin.com/<码>
  douyin: [/\/(video|note|slides)\/\d{8,}/, /[?&]modal_id=\d{8,}/, /v\.douyin\.com\/[A-Za-z0-9_-]+/i, /\/share\/(video|note|slides)\/\d{8,}/],
  // /@用户/video/<id>、图文 /@用户/photo/<id>；分享短链 vm. / vt.tiktok.com/<码>、www.tiktok.com/t/<码>；老的 m.tiktok.com/v/<id>.html
  weibo: [/weibo\.com\/\d+\/[A-Za-z0-9]{8,}/, /weibo\.com\/detail\/\d+/, /weibo\.cn\/(detail|status)\/[A-Za-z0-9]+/, /weibo\.cn\/\d+\/[A-Za-z0-9]{8,}/],
  zhihu: [/\/question\/\d+\/answer\/\d+/, /zhihu\.com\/answer\/\d+/, /zhuanlan\.zhihu\.com\/p\/\d+/, /zhihu\.com\/pin\/\d+/],
  // 飞书知识库 /wiki/<token>、新版文档 /docx/<token>、旧版文档 /docs/<token>
  feishu: [/feishu\.cn\/(?:wiki|docx|docs)\/[A-Za-z0-9]+/i],
  kuaishou: [/\/short-video\/[A-Za-z0-9_-]+/, /v\.kuaishou\.com\/[A-Za-z0-9_-]+/, /kuaishou\.com\/f\/[A-Za-z0-9_-]+/, /\/photo\/\d+\/[A-Za-z0-9_-]+/],
  bilibili: [/\/video\/(BV[0-9A-Za-z]{10}|av\d+)/i, /bilibili\.com\/opus\/\d+/, /\/read\/cv\d+/i, /t\.bilibili\.com\/\d+/, /b23\.tv\/[A-Za-z0-9]+/],
  toutiao: [/toutiao\.com\/(?:article\/|w\/|group\/|item\/|a)\d+/, /m\.toutiao\.com\/is\/[A-Za-z0-9_-]+/],
  douban: [/douban\.com\/note\/\d+/, /douban\.com\/review\/\d+/, /douban\.com\/(?:people\/[^/]+\/)?status\/\d+/],
  threads: [/\/@[^/]+\/post\/[A-Za-z0-9_-]+/, /threads\.(?:net|com)\/t\/[A-Za-z0-9_-]+/],
  pinterest: [/\/pin\/(?:[^/?#]*--)?\d+\/?(?:[?#]|$)/, /pin\.it\/[A-Za-z0-9]+/],
  /* @dev-only */ youtube: [/youtube\.com\/watch\?(?:.*&)?v=[A-Za-z0-9_-]{6,}/, /youtu\.be\/[A-Za-z0-9_-]{6,}/, /youtube\.com\/(?:shorts|live)\/[A-Za-z0-9_-]{6,}/], /* @end-dev-only */
  bluesky: [/bsky\.app\/profile\/[^/]+\/post\/[A-Za-z0-9]+/],
  tiktok: [/\/@[^/]+\/(video|photo)\/\d{8,}/, /\/\/(vm|vt)\.tiktok\.com\/[A-Za-z0-9_-]+/i, /tiktok\.com\/t\/[A-Za-z0-9_-]+/i, /\/v\/\d{8,}/, /\/embed\/(v2\/)?\d{8,}/]
};

export function collectableInfo(url) {
  const platform = platformOf(url);
  if (!platform) return { platform: null, label: "", collectable: false, reason: "这个页面还不在支持列表里" };
  const patterns = POST_PATTERNS[platform.id] || [];
  const collectable = patterns.some((re) => re.test(String(url)));
  return {
    platform,
    label: platform.label,
    collectable,
    reason: collectable ? "" : "当前页面看起来不是一条帖子，先打开具体的那一条"
  };
}

/* ------------------------------------------------------------------ */
/* 标签页                                                              */
/* ------------------------------------------------------------------ */

async function waitTabComplete(tabId, timeout = 45000) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab && tab.status === "complete" && !tab.pendingUrl) return tab;
  return new Promise((resolve) => {
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve(await chrome.tabs.get(tabId).catch(() => null));
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") setTimeout(finish, 350);
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeout);
  });
}

async function settleTab(tabId) {
  let tab = await waitTabComplete(tabId);
  for (let i = 0; i < 3; i += 1) {
    if (!tab) return null;
    const before = tab.url;
    await sleep(800);
    const now = await chrome.tabs.get(tabId).catch(() => null);
    if (!now) return null;
    if (now.status === "loading" || now.pendingUrl || now.url !== before) {
      tab = await waitTabComplete(tabId, 30000);
      continue;
    }
    return now;
  }
  return tab;
}

/** 同一个帖子：主机名和路径一致就行，查询串 / 锚点 / 末尾斜杠不算不同页面 */
function samePage(a, b) {
  try {
    const ua = new URL(String(a || ""));
    const ub = new URL(String(b || ""));
    const path = (value) => (value.replace(/\/+$/, "") || "/").toLowerCase();
    if (ua.hostname.toLowerCase() !== ub.hostname.toLowerCase()) return false;
    if (path(ua.pathname) !== path(ub.pathname)) return false;
    // Facebook 的帖子 id 在查询串里（story_fbid / fbid / v），这些必须一致；
    // utm / 分享参数不影响是不是同一条帖子，忽略。
    for (const key of ["story_fbid", "fbid", "v", "id", "modal_id"]) {
      const va = ua.searchParams.get(key);
      const vb = ub.searchParams.get(key);
      if ((va || vb) && va !== vb) return false;
    }
    return true;
  } catch (e) {
    return String(a || "") === String(b || "");
  }
}

/** 同一个站点：Reddit 的 www / old / new 子域共用一套登录态和 JSON 接口，可以互相代读 */
function siteKey(host) {
  const h = String(host || "").toLowerCase();
  if (h === "reddit.com" || /^(www|old|new|sh|m)\.reddit\.com$/.test(h)) return "reddit.com";
  return h;
}

/**
 * 有些平台不需要停在帖子页也能读到目标帖子：Reddit 的采集器直接请求同源
 * /comments/<id>.json，所以首页、社区页、搜索页的标签页都能代读。
 * 返回 true 时 resolveTab 会复用这个标签页，不再为采集单开一个页面。
 */
function canReadFromTab(tabUrl, target, info) {
  const platform = info && info.platform ? info.platform.id : "";
  if (platform !== "reddit") return false;
  try {
    const a = new URL(String(tabUrl || ""));
    const b = new URL(String(target || ""));
    if (!/^https?:$/.test(a.protocol) || !/^https?:$/.test(b.protocol)) return false;
    if (siteKey(a.hostname) !== siteKey(b.hostname)) return false;
    return /\/comments\/[a-z0-9]+/i.test(b.pathname);
  } catch (e) {
    return false;
  }
}

async function resolveTab(url, tabId, info, windowId = null) {
  const target = String(url || "").split("#")[0];
  // 调用方给了标签页：只有它真的停在这条帖子上（或能代读）才复用，别把信息流 / 别页当成帖子读
  if (tabId) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab && tab.url && (samePage(tab.url, target) || canReadFromTab(tab.url, target, info))) {
      return { tab, owned: false };
    }
  }
  const hit = await chrome.tabs.query({ url: target }).catch(() => []);
  if (hit && hit.length) return { tab: hit[0], owned: false };
  // 已经开着同一条帖子、只是地址带了 utm / 锚点 / 末尾斜杠：别再开一个新标签页
  const all = await chrome.tabs.query({}).catch(() => []);
  const near = (all || []).find(
    (tab) =>
      tab &&
      /^https?:\/\//i.test(tab.url || "") &&
      (samePage(tab.url, target) || canReadFromTab(tab.url, target, info))
  );
  if (near) return { tab: near, owned: false };
  // windowId：Agent 任务在自己的窗口里开帖子，不往用户正在用的窗口里塞标签页
  const tab = await chrome.tabs.create(windowId != null ? { url, active: true, windowId } : { url, active: false });
  return { tab, owned: true };
}

/* ------------------------------------------------------------------ */
/* 页面脚本                                                            */
/* ------------------------------------------------------------------ */

const COLLECTOR_VERSION = 17; // 与 content/collector.js 里的 VERSION 保持一致
// content/collect-bridge.js 的 BRIDGE_PROTOCOL：4 起请求 / 回包都带一次性密钥（S5）
const BRIDGE_PROTOCOL = 4;

/** 隔离世界的中继在不在（它自己回答，不经过页面消息） */
async function pingBridge(tabId) {
  try {
    const res = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: "inkstream:collect-ping" }),
      sleep(2500).then(() => null)
    ]);
    return res && res.ok && (res.bridge || 0) >= BRIDGE_PROTOCOL ? res : null;
  } catch (e) {
    return null;
  }
}

/** 主世界采集器的版本：后台直接用 executeScript 派发私有探测事件去问，页面伪造不了 postMessage 回包来冒充 */
function collectorVersion(tabId) {
  return probeMainWorld(tabId, COLLECTOR_PROBE_EVENT);
}

/** 老标签页里可能没有采集脚本、或者还是旧版，直接补注入，不用刷新用户的页面 */
async function ensureBridge(tabId) {
  const [pong, version] = await Promise.all([pingBridge(tabId), collectorVersion(tabId)]);
  if (pong && version >= COLLECTOR_VERSION) return true;
  if (version < COLLECTOR_VERSION) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content/collector.js"],
        world: "MAIN"
      });
    } catch (e) {
      /* 受限页面注入不了，下面再探测一次 */
    }
  }
  if (!pong) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content/collect-bridge.js"]
      });
    } catch (e) {
      /* ignore */
    }
  }
  for (let i = 0; i < 10; i += 1) {
    await sleep(250);
    const [p, v] = await Promise.all([pingBridge(tabId), collectorVersion(tabId)]);
    if (p && v >= COLLECTOR_VERSION) return true;
  }
  return false;
}

function sendTab(tabId, message, timeout) {
  return Promise.race([
    chrome.tabs.sendMessage(tabId, message),
    sleep(timeout).then(() => {
      throw new Error("页面读得太久，先停在这里");
    })
  ]);
}

async function readPage(tabId, url) {
  if (!(await ensureBridge(tabId))) {
    throw new Error("这个页面读不了，可能不是普通网页，或者需要先登录");
  }
  let lastError = null;
  for (let i = 0; i < 3; i += 1) {
    try {
      // S5：每一轮先给主世界的采集器上膛（一次性密钥），同一对密钥交给中继；只收密钥对得上的回包
      const keys = await armMainWorld(tabId, COLLECTOR_ARM_EVENT);
      if (!keys) throw new Error("页面里的采集脚本没有响应");
      const res = await sendTab(
        tabId,
        { type: "inkstream:collect", url, keys: { req: keys.req, reply: keys.reply } },
        READ_TIMEOUT
      );
      if (res && res.unarmed) {
        lastError = new Error("页面里的采集脚本没有对上密钥，再试一次");
        await sleep(500);
        continue;
      }
      if (res) return res;
      lastError = new Error("页面没有返回内容");
    } catch (e) {
      lastError = e;
      await sleep(1000);
      await ensureBridge(tabId);
    }
  }
  throw lastError || new Error("没读到内容");
}

/* ------------------------------------------------------------------ */
/* 原始画质素材地址                                                    */
/* ------------------------------------------------------------------ */

function xhsImageToken(url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const spectrum = parts.indexOf("spectrum");
    let raw = "";
    if (spectrum >= 0) raw = parts[spectrum + 1] || "";
    else if (parts.length >= 3) raw = parts.slice(2).join("/");
    else if (parts.length === 2) raw = parts[1];
    const token = raw.split("!")[0].replace(/^\/+/, "");
    return token && !token.includes(".") ? token : "";
  } catch (e) {
    return "";
  }
}

/** 小红书：去掉 !nd_dft_wlteh 这类展示变体，优先原图服务 */
function xhsCandidates(url) {
  const out = [];
  let clean = url;
  try {
    const u = new URL(url);
    u.pathname = u.pathname.split("!")[0];
    for (const key of [...u.searchParams.keys()]) {
      if (/^(wm|watermark|crd_wm)$/i.test(key)) u.searchParams.delete(key);
    }
    clean = u.href;
  } catch (e) {
    /* keep url */
  }
  const token = xhsImageToken(clean);
  if (token) out.push(`https://ci.xiaohongshu.com/${token}?imageView2/format/jpg`);
  out.push(clean);
  if (url && url !== clean) out.push(url);
  return [...new Set(out.filter(Boolean))];
}

/** Instagram / Facebook：去掉 stp 的缩放/裁剪参数，拿原图 */
function noStp(url) {
  try {
    const u = new URL(url);
    if (!u.searchParams.has("stp")) return "";
    u.searchParams.delete("stp");
    return u.href;
  } catch (e) {
    return "";
  }
}

function twimgOrig(url) {
  try {
    const u = new URL(url);
    if (!/twimg\.com$/i.test(u.hostname)) return "";
    u.searchParams.set("name", "orig");
    return u.href;
  } catch (e) {
    return "";
  }
}

export function mediaCandidates(url, platform) {
  const raw = String(url || "");
  if (!raw) return [];
  const out = [];
  const push = (u) => {
    if (u && !out.includes(u)) out.push(u);
  };
  if (platform === "xhs") xhsCandidates(raw).forEach(push);
  else if (platform === "pinterest") {
    // 采集器给的是 /originals/ 原图；个别老图没有原图，退回 736 宽
    push(raw);
    push(raw.replace("/originals/", "/736x/"));
  }
  else if (platform === "instagram") {
    // scontent 的参数是签名绑死的，动 stp 一律 403，采集器给什么就用什么
    push(raw);
  } else if (platform === "facebook") {
    push(noStp(raw));
    push(raw);
  } else if (platform === "x") {
    push(twimgOrig(raw));
    push(raw);
  } else {
    push(raw);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 下载                                                                */
/* ------------------------------------------------------------------ */

// R10：每个请求都能被中断；超过这么久没有收到新字节就当传输卡死
const FETCH_IDLE_MS = 60000;

function abortedError() {
  const e = new Error("已停止");
  e.aborted = true;
  return e;
}

function tooLargeError(bytes, maxBytes) {
  const e = new Error(`文件超过 ${Math.round(maxBytes / 1048576)}MB`);
  e.tooLarge = true;
  e.bytes = bytes || 0;
  return e;
}

/**
 * 下载一个地址：AbortController + 空闲超时；流式读取并累计字节数，超过 maxBytes 立刻中止，
 * 不用把几百 MB 的视频整段拉进内存才发现太大。外部 signal 中止时抛 aborted。
 */
async function fetchOnce(url, credentials, { signal = null, maxBytes = 0, cache = "force-cache", onBytes = null } = {}) {
  if (signal && signal.aborted) throw abortedError();
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort();
  if (signal) signal.addEventListener("abort", onOuterAbort, { once: true });
  let idleTimer = null;
  let stalled = false;
  const kick = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      stalled = true;
      ctrl.abort();
    }, FETCH_IDLE_MS);
  };
  try {
    kick();
    const res = await fetch(url, { credentials, referrerPolicy: "no-referrer", cache, signal: ctrl.signal });
    if (!res.ok) return { res, blob: null };
    const declared = Number(res.headers.get("content-length")) || 0;
    if (maxBytes && declared > maxBytes) {
      ctrl.abort();
      throw tooLargeError(declared, maxBytes);
    }
    const type = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!res.body || typeof res.body.getReader !== "function") {
      const blob = await res.blob();
      if (maxBytes && blob.size > maxBytes) throw tooLargeError(blob.size, maxBytes);
      return { res, blob };
    }
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      kick();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      size += value.byteLength;
      if (maxBytes && size > maxBytes) {
        ctrl.abort();
        throw tooLargeError(declared || size, maxBytes);
      }
      chunks.push(value);
      if (onBytes) {
        try {
          onBytes(size, declared);
        } catch (e) {
          /* 进度回调出错不影响下载 */
        }
      }
    }
    return { res, blob: new Blob(chunks, { type }) };
  } catch (e) {
    if (e && e.tooLarge) throw e;
    if (signal && signal.aborted) throw abortedError();
    if (stalled) {
      const err = new Error(`下载超过 ${FETCH_IDLE_MS / 1000} 秒没有进展，已中止`);
      err.stalled = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(idleTimer);
    if (signal) signal.removeEventListener("abort", onOuterAbort);
  }
}

/* S5：素材地址来自页面（采集器回包），后台不能替页面带着 Cookie 去拉任意地址。
 * 只有 https、且在各平台媒体 CDN 白名单里的地址，omit 失败后才带凭据再试一次；
 * 其它 http(s) 地址只做不带 Cookie 的请求；非 http(s) 一律不拉。白名单和 DNR 补 Referer 的五个 CDN 一致，
 * 外加小红书原图服务 ci.xiaohongshu.com（xhsCandidates 会优先用它）和飞书云文档原图服务 feishu.cn。 */
const MEDIA_CRED_HOSTS = ["qpic.cn", "xhscdn.com", "ci.xiaohongshu.com", "cdninstagram.com", "fbcdn.net", "twimg.com", "douyin.com", "tiktok.com", "feishu.cn"];

export function credentialModesFor(url) {
  let u = null;
  try {
    u = new URL(String(url || ""));
  } catch (e) {
    return [];
  }
  if (u.username || u.password) return [];
  if (u.protocol === "http:") return ["omit"];
  if (u.protocol !== "https:") return [];
  const host = u.hostname.toLowerCase();
  const trusted = MEDIA_CRED_HOSTS.some((d) => host === d || host.endsWith("." + d));
  return trusted ? ["omit", "include"] : ["omit"];
}

async function fetchBinary(candidates, opts = {}) {
  let lastError = null;
  for (const url of candidates) {
    const modes = credentialModesFor(url);
    if (!modes.length) {
      lastError = new Error("图片或视频地址不是 http(s)，没有下载");
      continue;
    }
    for (const credentials of modes) {
      try {
        const { res, blob } = await fetchOnce(url, credentials, opts);
        if (!res.ok || !blob) {
          lastError = new Error(`HTTP ${res.status}`);
          continue;
        }
        if (!blob.size) {
          lastError = new Error("空文件");
          continue;
        }
        // 防盗链常常返回 200 的 HTML，别把它当素材存下来
        if (/^(text\/|application\/(json|xml))/i.test(blob.type || "")) {
          lastError = new Error("返回的不是图片或视频");
          continue;
        }
        return { blob, url };
      } catch (e) {
        // 取消、太大：换地址换凭据也一样，直接抛出去
        if (e && (e.aborted || e.tooLarge)) throw e;
        lastError = e;
        // 传输卡死：同一个地址带凭据再试多半也卡，换下一个候选
        if (e && e.stalled) break;
      }
    }
  }
  throw lastError || new Error("下载失败");
}

function guessMime(url) {
  const clean = String(url).split("?")[0].toLowerCase();
  if (/\.png$/.test(clean)) return "image/png";
  if (/\.gif$/.test(clean)) return "image/gif";
  if (/\.webp$/.test(clean)) return "image/webp";
  if (/\.(mp4|m4v)$/.test(clean)) return "video/mp4";
  return "image/jpeg";
}

function fileNameFor(url, type, index) {
  let base = "";
  try {
    base = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
  } catch (e) {
    base = "";
  }
  base = base.replace(/[^\w\u4e00-\u9fa5.-]/g, "").slice(0, 40);
  if (!base || /^\d+$/.test(base)) base = `image-${index}`;
  if (!/\.[a-z0-9]{2,5}$/i.test(base)) {
    const ext = /png/i.test(type) ? ".png" : /gif/i.test(type) ? ".gif" : /webp/i.test(type) ? ".webp" : ".jpg";
    base += ext;
  }
  return base;
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function escapeLeadingHash(text) {
  return String(text || "").replace(/^(\s*)#/gm, "$1\\#");
}


async function toImageAsset(hit, sourceUrl, alt, index) {
  const { blob, url } = hit;
  const type = /^image\//i.test(blob.type || "") ? blob.type : guessMime(url);

  let outBlob = blob;
  let width = 0;
  let height = 0;
  try {
    const bmp = await createImageBitmap(blob);
    width = bmp.width;
    height = bmp.height;
    const toJpeg = /webp/i.test(type);
    const tooBig = Math.max(width, height) > IMG_MAX_EDGE || blob.size > IMG_KEEP_BYTES;
    if (toJpeg || tooBig) {
      const scale = Math.min(1, IMG_MAX_EDGE / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bmp, 0, 0, w, h);
      outBlob = await canvas.convertToBlob({
        type: /png/i.test(type) ? "image/png" : "image/jpeg",
        quality: 0.9
      });
      width = w;
      height = h;
    }
    if (bmp.close) bmp.close();
  } catch (e) {
    /* 解码不了就按原文件存 */
  }

  return {
    id: newId("ci"),
    filename: fileNameFor(url, outBlob.type || type, index),
    blob: outBlob,
    width,
    height,
    srcUrl: sourceUrl || url,
    fetchUrl: url,
    alt: alt || ""
  };
}

async function blobToDataUrl(blob) {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < buffer.length; i += chunk) {
    binary += String.fromCharCode.apply(null, buffer.subarray(i, i + chunk));
  }
  return `data:${blob.type || "application/octet-stream"};base64,${btoa(binary)}`;
}

async function makeCover(source) {
  if (!source) return "";
  let bmp;
  try {
    bmp = await createImageBitmap(source);
    const w = 180;
    const h = Math.min(320, Math.round((bmp.height / bmp.width) * w) || 240);
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.72 });
    return await blobToDataUrl(blob);
  } catch (e) {
    return "";
  } finally {
    bmp?.close?.();
  }
}

async function downloadImages(list, platform, onProgress, shouldStop, signal = null, retry = false) {
  const seen = new Set();
  const queue = (list || [])
    .map((img) => ({ url: img.url, alt: img.alt || "" }))
    .filter((img) => {
      if (!img.url || seen.has(img.url)) return false;
      seen.add(img.url);
      return true;
    });

  const picked = queue.slice(0, MAX_IMAGES);
  const out = [];
  for (let i = 0; i < picked.length; i += 1) {
    if ((shouldStop && shouldStop()) || (signal && signal.aborted)) throw new Error("已停止");
    onProgress({
      step: "images",
      label: `下载图片 ${i + 1} / ${picked.length}`,
      ratio: 0.3 + 0.6 * ((i + 1) / Math.max(1, picked.length))
    });
    try {
      const candidates = mediaCandidates(picked[i].url, platform);
      const hit = await fetchBinary(candidates, { signal }).catch(async error => {
        if (!retry || error.aborted || error.tooLarge || error.stalled) throw error;
        await sleep(500);
        signal?.throwIfAborted();
        return fetchBinary(candidates, { signal });
      });
      out.push(await toImageAsset(hit, picked[i].url, picked[i].alt, i + 1));
    } catch (e) {
      if (e && e.aborted) throw e;
      /* 单张失败不影响整条记录 */
    }
  }

  if (queue.length > MAX_IMAGES) out.truncated = true;
  const failed = picked.length - out.length;
  if (failed > 0) out.failed = failed;
  return out;
}

/**
 * 按 Range 分块下载（有的视频服务器对一次拉整个文件会限速到接近播放速度，分块就快）。
 * 每块最多重试 3 次；服务器不认 Range、直接给整份（200）时就用整份。
 */
async function fetchRanged(url, total, { signal = null, onBytes = null } = {}) {
  const CHUNK = 8 * 1024 * 1024;
  if (!Number.isFinite(total) || total <= 0) throw new Error("视频分块大小无效");
  if (total > MAX_VIDEO_BYTES) throw tooLargeError(total, MAX_VIDEO_BYTES);
  const parts = [];
  let got = 0;
  for (let start = 0; start < total; start += CHUNK) {
    const end = Math.min(total, start + CHUNK) - 1;
    let done = false;
    let lastError = null;
    for (let attempt = 0; attempt < 3 && !done; attempt += 1) {
      if (signal && signal.aborted) throw abortedError();
      const ctrl = new AbortController();
      const onOuter = () => ctrl.abort();
      if (signal) signal.addEventListener("abort", onOuter, { once: true });
      const timer = setTimeout(() => ctrl.abort(), FETCH_IDLE_MS);
      try {
        const res = await fetch(url, {
          headers: { Range: `bytes=${start}-${end}` },
          credentials: "omit",
          referrerPolicy: "no-referrer",
          cache: "no-store",
          signal: ctrl.signal
        });
        if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`);
        const buf = new Uint8Array(await res.arrayBuffer());
        if (res.status === 200) {
          if (buf.length > MAX_VIDEO_BYTES) throw tooLargeError(buf.length, MAX_VIDEO_BYTES);
          if (onBytes) onBytes(buf.length, total);
          return buf;
        }
        parts.push(buf);
        got += buf.length;
        done = true;
        if (onBytes) onBytes(got, total);
      } catch (e) {
        if (signal && signal.aborted) throw abortedError();
        lastError = e;
        await sleep(800);
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onOuter);
      }
    }
    if (!done) throw lastError || new Error("分块下载失败");
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * 画面、声音分开的视频（DASH 格式的高清视频常这样）：两份都下下来，在本地合成一个 mp4。
 * 失败返回 null，调用方退回单文件地址。
 */
async function downloadMuxed(video, label, onProgress, signal) {
  const vp = video.parts.video;
  const ap = video.parts.audio;
  const sum = (Number(vp.size) || 0) + (Number(ap.size) || 0);
  if (!sum || sum > MAX_VIDEO_BYTES) return null;
  let lastTick = 0;
  const tick = (bytes) => {
    const now = Date.now();
    if (now - lastTick < 1000) return;
    lastTick = now;
    onProgress({ step: "videos", label: `${label} · ${(bytes / 1048576).toFixed(1)}MB / ${(sum / 1048576).toFixed(1)}MB`, ratio: 0.92 });
  };
  const vBytes = await fetchRanged(vp.url, Number(vp.size), { signal, onBytes: (b) => tick(b) });
  const aBytes = await fetchRanged(ap.url, Number(ap.size), { signal, onBytes: (b) => tick(Number(vp.size) + b) });
  onProgress({ step: "videos", label: `${label} · 合成画面和声音`, ratio: 0.95 });
  const merged = muxAudioVideo(vBytes, aBytes, { durationSeconds: Number(video.duration) || 0 });
  if (merged.length > MAX_VIDEO_BYTES) throw tooLargeError(merged.length, MAX_VIDEO_BYTES);
  return new Blob([merged], { type: "video/mp4" });
}

async function downloadVideos(list, platform, onProgress, shouldStop, signal = null, posters = []) {
  const out = [];
  let cover = "";
  const items = (list || []).slice(0, 4);
  for (let i = 0; i < items.length; i += 1) {
    if ((shouldStop && shouldStop()) || (signal && signal.aborted)) throw new Error("已停止");
    const video = items[i];
    onProgress({ step: "videos", label: `处理视频 ${i + 1} / ${items.length}`, ratio: 0.92 });
    const asset = {
      id: newId("cv"),
      // pageUrl：下载地址会过期的平台，素材里记原视频页
      url: video.pageUrl || video.url || "",
      kind: video.kind || "video",
      poster: "",
      note: video.note || "",
      blob: null,
      mime: "",
      size: 0
    };
    if (video.poster) {
      try {
        const poster = posters[i] || await fetchBinary(mediaCandidates(video.poster, platform), { signal });
        if (/^image\//i.test(poster.blob.type)) {
          asset.poster = await blobToDataUrl(poster.blob);
          // 直接用已下载的封面生成索引小图，列表无需再读取整条视频。
          if (!cover) cover = await makeCover(poster.blob);
        }
      } catch (e) {
        if (e && e.aborted) throw e;
        /* 封面拿不到就用正文第一张图 */
      }
    }
    if (video.parts && video.parts.video && video.parts.audio) {
      try {
        const blob = await downloadMuxed(video, `下载视频 ${i + 1} / ${items.length}`, onProgress, signal);
        if (blob) {
          asset.blob = blob;
          asset.mime = "video/mp4";
          asset.size = blob.size;
          out.push(asset);
          continue;
        }
      } catch (e) {
        if (e && e.aborted) throw e;
        asset.note = video.url ? "高清版没合成成功，改存了低清版" : "高清版没合成成功，只存了封面和原链接";
      }
    }
    if (video.url && /^https?:/i.test(video.url)) {
      try {
        // R10：视频不走 force-cache；流式累计字节，超过上限立刻中止；下载中持续报进度，免得被判卡死
        let lastTick = 0;
        const hit = await fetchBinary(mediaCandidates(video.url, platform), {
          signal,
          maxBytes: MAX_VIDEO_BYTES,
          cache: "no-store",
          onBytes: (bytes, total) => {
            const now = Date.now();
            if (now - lastTick < 1000) return;
            lastTick = now;
            const mb = (n) => (n / 1048576).toFixed(1) + "MB";
            const amount = total ? `${mb(bytes)} / ${mb(total)}` : mb(bytes);
            onProgress({ step: "videos", label: `下载视频 ${i + 1} / ${items.length} · ${amount}`, ratio: 0.92 });
          }
        });
        asset.blob = hit.blob;
        asset.mime = hit.blob.type || "video/mp4";
        asset.size = hit.blob.size;
      } catch (e) {
        if (e && e.aborted) throw e;
        if (e && e.tooLarge) {
          const limitMb = Math.round(MAX_VIDEO_BYTES / 1048576);
          asset.note = e.bytes
            ? `视频约 ${(e.bytes / 1048576).toFixed(0)}MB，超过 ${limitMb}MB 只保留地址`
            : `视频超过 ${limitMb}MB，只保留地址`;
        } else {
          asset.note = asset.note || "视频直链下载失败，只保留地址";
        }
      }
    }
    out.push(asset);
  }
  return { videos: out, cover };
}

/* ------------------------------------------------------------------ */
/* 记录                                                                */
/* ------------------------------------------------------------------ */

/** S12：入库的原文 / 视频地址只认 http(s)，别的协议当作没有 */
function httpOnly(url) {
  try {
    const raw = String(url || "").trim();
    const u = new URL(raw);
    // 原样返回（不用 u.href），saveCollection 按 url 全等去重，别因为规范化多出一条
    return u.protocol === "https:" || u.protocol === "http:" ? raw : "";
  } catch (e) {
    return "";
  }
}

function buildRecord(res, platform, href, images, videos, cover) {
  for (const v of videos) {
    if (v && v.url && !httpOnly(v.url)) v.url = "";
  }
  let markdown = String(res.markdown || "");
  let text = String(res.text || "");
  if (platform === "xhs") {
    markdown = normalizeXhsTags(markdown);
    text = normalizeXhsTags(text);
  }
  for (const asset of images) {
    if (!asset.srcUrl) continue;
    markdown = markdown.split(`](${asset.srcUrl})`).join(`](inkstream-img:${asset.id})`);
  }

  const notes = [];
  // 登录状态的说法见 docs/UI-SPEC.md §5（没检测到登录 · 去登录）；素材库据此在提示条上放「去登录 / 重新采集」（UI-95）
  if (res.loggedOut) notes.push("没检测到这个平台的登录，读到的是公开摘要；登录后重新采集可以拿到完整内容");
  if (images.failed) notes.push(`${images.failed} 张图片没下载下来，原文里仍保留了地址`);
  if (images.truncated) notes.push(`图片超过 ${MAX_IMAGES} 张，只取了前 ${MAX_IMAGES} 张`);
  videos.forEach((v) => v.note && notes.push(v.note));
  if (videos.some((v) => !v.blob && v.url)) notes.push("视频只存了地址和封面，源站链接可能会过期");

  return {
    id: newId("c"),
    platform,
    platformLabel: PLATFORMS[platform] ? PLATFORMS[platform].label : "网页",
    kind: res.kind || "article",
    url: httpOnly(res.url) || httpOnly(href),
    canonicalUrl: httpOnly(res.canonicalUrl) || httpOnly(res.url) || httpOnly(href),
    title: res.title || "未命名素材",
    author: res.author || "",
    authorUrl: res.authorUrl || "",
    publishedAt: res.publishedAt || "",
    collectedAt: Date.now(),
    text,
    markdown,
    cover: cover || "",
    imageCount: images.length,
    videoCount: videos.length,
    extras: res.extras || {},
    notes: [...new Set(notes)]
  };
}

export { indexEntryOf as indexEntry };

async function saveCollection(record, images, videos) {
  // 与单篇采集共用编号规则。同链接重采沿用在库的编号，保证收藏、合集、文稿回链继续有效。
  // 只替换在库素材；最近删除里的旧版本仍可恢复。媒体、正文、索引必须一起提交或回滚。
  let old;
  await updateDoc(INDEX_KEY, (current, docs) => {
    const index = Array.isArray(current) ? current : [];
    old = record.url && index.find((it) => it?.url === record.url);
    if (old?.id) record.id = old.id;
    docs.put(images, imagesKey(record.id));
    if (videos.length) docs.put(videos, videosKey(record.id));
    else if (old) docs.delete(videosKey(record.id));
    docs.put(record, recordKey(record.id));
    return [indexEntryOf(record), ...index.filter((it) => it && it.id !== record.id)];
  });
  return !!old;
}

/* ------------------------------------------------------------------ */
/* X 补全                                                              */
/* ------------------------------------------------------------------ */

async function enrichX(res) {
  const m = String(res.url || "").match(/\/status\/(\d+)/);
  if (!m) return null;
  try {
    const r = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${m[1]}&lang=en&token=0`, {
      credentials: "omit",
      // 补全只是锦上添花，卡住就别等了（R10）
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(20000) : undefined
    });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || !j.text) return null;

    const images = [];
    const videos = [];
    (j.mediaDetails || []).forEach((item) => {
      const base = item.media_url_https || "";
      if (item.type === "photo" && base) {
        images.push({ url: twimgOrig(base) || base, alt: "" });
      }
      if (item.type === "video" && item.video_info) {
        const mp4 = (item.video_info.variants || [])
          .filter((v) => /video\/mp4/i.test(v.content_type || ""))
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        videos.push({ url: mp4 ? mp4.url : "", kind: "video", poster: base, note: mp4 ? "" : "只拿到封面地址" });
      }
    });

    const text = String(j.text || "").replace(/\s*https:\/\/t\.co\/\w+\s*$/, "").trim();
    // 补充接口可能只有配文，不能覆盖详情页上更完整的媒体。
    if (!text || images.length < (res.images?.length || 0) || videos.length < (res.videos?.length || 0)) return null;

    return {
      ...res,
      kind: videos.length ? "video" : images.length > 1 ? "gallery" : "post",
      title: text.split("\n")[0].slice(0, 120),
      author: (j.user && j.user.name) || res.author,
      authorUrl: j.user && j.user.screen_name ? `https://x.com/${j.user.screen_name}` : res.authorUrl,
      publishedAt: j.created_at || res.publishedAt,
      text,
      markdown: [escapeLeadingHash(text), images.map((img) => `![](${img.url})`).join("\n\n")].filter(Boolean).join("\n\n"),
      images: images.map((img, i) => ({ ...img, order: i })),
      videos,
      loggedOut: false,
      full: true
    };
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

export async function collectUrl(url, options = {}) {
  // signal：外部取消（后台 cancelCollect / 判卡死时 abort），会立刻中断正在进行的下载
  // mode = "download"：只读页面拿到原图 / 视频地址，不写素材库，交给后台下载到本地
  const {
    tabId = null,
    onProgress = () => {},
    shouldStop = () => false,
    signal = null,
    mode = "save",
    windowId = null
  } = options;
  const downloadMode = mode === "download";
  const info = collectableInfo(url);
  let tab = null;
  let owned = false;
  let keepTab = false;
  // S8：补 Referer 的会话规则只在「X 补全 + 下载素材」这一段启用，结束（含失败 / 取消）就撤
  let refererHeld = false;
  const dropReferer = () => {
    if (!refererHeld) return;
    refererHeld = false;
    releaseMediaReferer();
  };

  try {
    onProgress({ step: "open", label: "打开页面", ratio: 0.04 });
    // 批量页已在折叠组内导航好专用标签页，由调用方负责复用和关闭，包括需要登录时。
    const resolved = options.preparedTab
      ? { tab: options.preparedTab, owned: false }
      : await resolveTab(url, tabId, info, windowId);
    tab = resolved.tab;
    owned = resolved.owned;
    // 墨川自己开的后台标签页：抖音这类会自动播放的视频别突然出声
    if (owned) chrome.tabs.update(tab.id, { muted: true }).catch(() => {});

    const ready = await settleTab(tab.id);
    if (!ready) throw new Error("页面一直没加载完，可能网络太慢或者链接打不开");
    if (shouldStop()) throw new Error("已停止");

    onProgress({ step: "read", label: "读取页面内容", ratio: 0.2 });
    // 复用「能代读」的标签页（Reddit 首页 / 社区页）时，必须把目标帖子地址交给采集器；
    // 用标签页自己的地址会读成当前信息流。正常打开 / 跳转过的页面仍用落点地址，保留短链跳转后的 canonical。
    // 这些采集器会比对目标编号和实际落点，避免链接失效跳回首页时误收推荐帖。
    // 分享短链本身没有作品编号，仍然使用落点地址。
    const checkPost = info.collectable &&
      ["instagram", "facebook", "pinterest", "threads", "douyin", "kuaishou"].includes(info.platform.id) &&
      !/^https?:\/\/(?:pin\.it|v\.(?:douyin|kuaishou)\.com|(?:www\.)?kuaishou\.com\/f)\//i.test(url);
    const readUrl = checkPost || canReadFromTab(ready.url, url, info) ? url : ready.url || url;
    let res = await readPage(tab.id, readUrl);
    /* @dev-only */
    // 搜索跳入详情后，摘要、首图可能先于轮播数据到达。筛选、下载之前只补读一次。
    const requiredImages = options.requiredImages == null ? null : Math.max(options.requiredImages,
      res?.extras?.expectedImages || 0, res?.kind === "gallery" || res?.platform === "instagram" ? 1 : 0);
    if (res?.ok && requiredImages != null && !res.videos?.length && res.kind !== "video" &&
        (res.images?.length || 0) < Math.max(requiredImages, options.imagesOnly ? 1 : 0)) {
      await sleep(1200);
      if (shouldStop() || signal?.aborted) throw new Error("已停止");
      const later = await readPage(tab.id, readUrl);
      if (later?.ok && later.platform === res.platform && later.url === res.url &&
          (later.images?.length || 0) > (res.images?.length || 0)) {
        res = later;
      }
    }
    /* @end-dev-only */
    if (!res || !res.ok) {
      const error = new Error((res && res.error) || "没读到内容");
      error.needLogin = !!(res && res.needLogin);
      throw error;
    }

    // 批量采集：缩略图上看不到的配文、赞数等，到单帖页才能筛。先筛再下载和入库。
    if (shouldStop() || signal?.aborted) throw new Error("已停止");
    const reason = await options.skipBeforeDownload?.(res);
    if (shouldStop() || signal?.aborted) throw new Error("已停止");
    if (reason) return { ok: false, skipped: true, reason, title: res.title };

    refererHeld = true;
    await acquireMediaReferer();
    if (res.platform === "x") {
      const full = await enrichX(res);
      if (full) res = full;
    }
    /* @dev-only */
    // 列表可能只有文字摘要。等单帖补读、X 补全之后再执行「只要图文」，不能退回纯文字长文。
    if (options.imagesOnly && (res.kind === "video" || res.videos?.length || (!res.images?.length && !requiredImages))) {
      return { ok: false, skipped: true, reason: res.kind === "video" || res.videos?.length ? "是视频" : "只要图文：未读到图片，未同步", title: res.title };
    }
    /* @end-dev-only */

    const platform = res.platform && PLATFORMS[res.platform] ? res.platform : info.platform ? info.platform.id : "generic";
    if (shouldStop() || (signal && signal.aborted)) throw new Error("已停止");

    /* @dev-only：页面按钮「下载」用，商店版没有 */
    if (downloadMode) {
      // 只把原图和视频地址带回后台，由 chrome.downloads 直接下载；不占素材库、不压缩画质
      const record = buildRecord(res, platform, ready.url || url, [], [], "");
      record.imageCount = (res.images || []).length;
      record.videoCount = (res.videos || []).length;
      dropReferer();
      return {
        ok: true,
        mode: "download",
        record,
        media: {
          images: (res.images || []).map((img) => ({ url: img.url, alt: img.alt || "" })),
          videos: (res.videos || []).map((video) => ({
            url: video.url || "",
            kind: video.kind || "video",
            poster: video.poster || "",
            note: video.note || ""
          }))
        },
        platform,
        tabId: tab.id
      };
    }
    /* @end-dev-only */

    const images = await downloadImages(res.images || [], platform, onProgress, shouldStop, signal, options.requiredImages != null);
    /* @dev-only */
    // 批量同步不能把部分下载成功的帖子入库并标成「已采过」。单篇仍允许保留部分素材。
    if (requiredImages != null && !res.videos?.length && res.kind !== "video") {
      const expected = Math.max(requiredImages, res.kind === "gallery" ? 1 : 0,
        res.extras?.expectedImages || 0, new Set((res.images || []).map(img => img.url)).size);
      if (images.length < expected) throw new Error(`图片不完整：仅取得 ${images.length}/${expected} 张，未入库、未同步，请重新采集`);
    }
    /* @end-dev-only */
    const posters = [];
    if (options.skipBeforeSave) {
      // 只临时读取图片和封面。判定通过再下载视频，复用同一份已审核的封面。
      const clips = (res.videos || []).slice(0, 4);
      if (images.failed || images.truncated || (res.videos?.length || 0) > clips.length ||
          (res.kind === "video" && !clips.length && !images.length)) {
        return { ok: false, skipped: true, reason: "无法完整检查帖子图片或封面", title: res.title };
      }
      for (const clip of clips) {
        signal?.throwIfAborted();
        const poster = clip.poster && await fetchBinary(mediaCandidates(clip.poster, platform), { signal }).catch(() => null);
        signal?.throwIfAborted();
        if (!poster) return { ok: false, skipped: true, reason: "缺少可供 AI 判断的视频封面", title: res.title };
        posters.push(poster);
      }
      const skip = await options.skipBeforeSave(res, [...images, ...posters].map(asset => asset.blob));
      if (shouldStop() || signal?.aborted) throw new Error("已停止");
      if (skip) return { ok: false, skipped: true, reason: skip, title: res.title };
    }
    const { videos, cover: poster } = await downloadVideos(res.videos || [], platform, onProgress, shouldStop, signal, posters);
    dropReferer();
    const cover = poster || await makeCover(images[0]?.blob);

    if (shouldStop()) throw new Error("已停止");
    onProgress({ step: "save", label: "写入素材库", ratio: 0.98 });
    const record = buildRecord(res, platform, ready.url || url, images, videos, cover);
    const updated = await saveCollection(record, images, videos);

    return { ok: true, record, recordId: record.id, updated, tabId: tab.id };
  } catch (e) {
    keepTab = !!(e && e.needLogin);
    return {
      ok: false,
      error: String((e && e.message) || e),
      needLogin: !!(e && e.needLogin),
      tabId: tab ? tab.id : null
    };
  } finally {
    dropReferer();
    // 复用用户的标签页就留着；自己开的，成功后关掉，需要登录则留在前台
    if (tab && owned) {
      if (keepTab) {
        chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      } else {
        chrome.tabs.remove(tab.id).catch(() => {});
      }
    }
  }
}

export { saveCollection, fetchBinary, blobToDataUrl };
