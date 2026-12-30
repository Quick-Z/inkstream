/**
 * 墨川 — 消息鉴权（S1 / S3 / S5）
 *
 * 只在 service worker 里用（后台和页面消息）。三件事：
 *
 * 1. 认来源（S3）：特权指令只收扩展自己页面发来的；hello / progress 只收内容脚本（顶层框架、网页地址）发来的。
 *
 * 2. 给主世界脚本「上膛」（S1 / S5）：推送适配器、采集器都跑在页面主世界，和页面共用 window，
 *    靠 window.postMessage 和隔离世界的 bridge 说话，页面能看见、也能伪造这些消息。
 *    所以每一轮请求之前，后台用 chrome.scripting.executeScript(world: MAIN) 直接在页面里派发一个私有事件，
 *    把两段一次性随机串 { req, reply } 交给主世界脚本（不经过 postMessage，页面的 message 监听看不到）；
 *    同一对密钥再随 chrome.tabs.sendMessage 交给 bridge。bridge 发请求带 req，主世界脚本只认 req 对得上的请求；
 *    主世界脚本回包带 reply，bridge 只收 reply 对得上的回包。密钥用一次就作废。
 *    主世界脚本在捕获阶段拦下这个事件（stopImmediatePropagation），之后才挂上的页面监听拿不到密钥。
 *    局限：主世界和页面共用一套 JS 环境，抢在扩展之前就改写了 dispatchEvent / postMessage 的页面脚本
 *    仍然可以截到密钥，这是 MAIN world 的天花板；这里挡的是「监听 message、照着来源字符串回一个假结果」这类伪造。
 *
 * 3. 校验页面回来的指令（S1）：navigate 只许跳到该平台自己的 https 域名，waitMs 封顶，进度字段只留已知的几项。
 */

/* ------------------------------------------------------------------ */
/* 来源                                                                */
/* ------------------------------------------------------------------ */

/** 扩展自己的页面（主页、编辑器、图文、采集库、设置、工具栏弹窗……），不是内容脚本 */
export function isFromExtensionPage(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const base = chrome.runtime.getURL("");
  const url = typeof sender.url === "string" ? sender.url : "";
  if (!url.startsWith(base)) return false;
  // 内容脚本的 origin 是网页；扩展页的 origin 是 chrome-extension://<id>
  if (typeof sender.origin === "string" && sender.origin && sender.origin !== "null" && !base.startsWith(sender.origin)) {
    return false;
  }
  return true;
}

/** 墨川自己的内容脚本：在标签页的顶层框架、网页地址上 */
export function isFromContentScript(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (!sender.tab || typeof sender.tab.id !== "number" || sender.tab.id < 0) return false;
  if (sender.frameId != null && sender.frameId !== 0) return false;
  const url = typeof sender.url === "string" ? sender.url : "";
  return /^https?:\/\//i.test(url);
}

/* ------------------------------------------------------------------ */
/* 主世界一次性密钥                                                    */
/* ------------------------------------------------------------------ */

export const ADAPTER_ARM_EVENT = "inkstream:adapter-arm-v4";
export const COLLECTOR_ARM_EVENT = "inkstream:collector-arm";
export const COLLECTOR_PROBE_EVENT = "inkstream:collector-probe";

export function randomKey() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// 下面两个函数会被 executeScript 序列化后注入页面主世界执行：必须自包含，不能引用模块里的任何东西
function dispatchArmInPage(eventName, req, reply) {
  const box = { req, reply, ok: false, version: 0 };
  try {
    window.dispatchEvent(new CustomEvent(eventName, { detail: box }));
  } catch (e) {
    /* ignore */
  }
  return { ok: box.ok === true, version: Number(box.version) || 0 };
}

function dispatchProbeInPage(eventName) {
  const box = {};
  try {
    window.dispatchEvent(new CustomEvent(eventName, { detail: box }));
  } catch (e) {
    /* ignore */
  }
  return Number(box.version) || 0;
}

/**
 * 给标签页顶层框架里的主世界脚本上膛。
 * 成功返回 { req, reply, version }，主世界脚本不在（还没加载 / 页面不可注入）返回 null。
 */
export async function armMainWorld(tabId, eventName) {
  if (tabId == null) return null;
  const keys = { req: randomKey(), reply: randomKey() };
  try {
    const [hit] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: dispatchArmInPage,
      args: [eventName, keys.req, keys.reply]
    });
    const r = hit && hit.result;
    return r && r.ok ? { req: keys.req, reply: keys.reply, version: r.version || 0 } : null;
  } catch (e) {
    return null;
  }
}

/** 问主世界脚本的版本号（不存在返回 0）。不经过 postMessage，也不依赖挂在 window 上的全局标记 */
export async function probeMainWorld(tabId, eventName) {
  if (tabId == null) return 0;
  try {
    const [hit] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: dispatchProbeInPage,
      args: [eventName]
    });
    return Number(hit && hit.result) || 0;
  } catch (e) {
    return 0;
  }
}

export function armPageAdapter(tabId) {
  return armMainWorld(tabId, ADAPTER_ARM_EVENT);
}

/* ------------------------------------------------------------------ */
/* 页面回来的指令                                                      */
/* ------------------------------------------------------------------ */

// 各推送平台允许跳转的域名（含子域名）。适配器回 navigate 时只许跳到这里面的 https 地址
const NAV_DOMAINS = {
  wechat: ["mp.weixin.qq.com"],
  wechat_photo: ["mp.weixin.qq.com"],
  juejin: ["juejin.cn"],
  juejin_pin: ["juejin.cn"],
  segmentfault: ["segmentfault.com"],
  csdn: ["csdn.net"],
  cnblogs: ["cnblogs.com"],
  cto51: ["51cto.com"],
  zhihu: ["zhihu.com"],
  toutiao: ["toutiao.com"],
  smzdm: ["post.smzdm.com"],
  xhs: ["xiaohongshu.com"],
  xhs_article: ["xiaohongshu.com"],
  watcha: ["watcha.cn"],
  instagram: ["instagram.com"],
  x: ["x.com", "twitter.com"],
  facebook: ["facebook.com"],
  reddit: ["reddit.com"],
  xhs_video: ["xiaohongshu.com"],
  wechat_video: ["mp.weixin.qq.com"],
  douyin_video: ["douyin.com"],
  bilibili_video: ["member.bilibili.com"],
  tiktok_video: ["tiktok.com"],
  instagram_video: ["instagram.com"],
  youtube_video: ["youtube.com"]
};

/** 页面要求跳转的地址：合法就返回规范化后的地址，否则返回空串（不跟随） */
export function safeNavigateUrl(platformId, raw) {
  let u = null;
  try {
    u = new URL(String(raw || ""));
  } catch (e) {
    return "";
  }
  if (u.protocol !== "https:" || u.username || u.password) return "";
  const host = u.hostname.toLowerCase();
  const domains = NAV_DOMAINS[platformId] || [];
  return domains.some((d) => host === d || host.endsWith("." + d)) ? u.href : "";
}

/** pendingNavigation 的等待时间：默认 1.5 秒，最多 15 秒 */
export function clampWaitMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return 1500;
  return Math.min(15000, Math.round(n));
}

/** 进度只留 labelFor / fractionFor 用得到的字段，文字截短、去掉控制字符 */
export function cleanProgressInfo(info) {
  if (!info || typeof info !== "object") return null;
  const out = {};
  if (typeof info.stage === "string") out.stage = info.stage.slice(0, 24);
  ["current", "total", "ratio"].forEach((key) => {
    const n = Number(info[key]);
    if (info[key] != null && Number.isFinite(n)) out[key] = n;
  });
  if (typeof info.text === "string") out.text = info.text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 40);
  return out;
}
