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

  // S1：协议 4。来源字符串换新名字，旧版适配器收不到；请求带后台给的一次性 req 密钥，
  // 回包必须带同一轮的 reply 密钥才算数（密钥由后台经 executeScript 直接交给主世界，不走 postMessage）
  const SRC_BRIDGE = "inkstream-run-v4";
  const SRC_PAGE = "inkstream-result-v4";
  const PROTOCOL = 4;
  // id -> { done, reply, platformId, timer, touch }
  const pending = new Map();
  let seq = 0;

  // 多图长文可能要几分钟。每次只占用消息通道 15 秒，后续只取回执，不再发送正文。
  // ticket 只在扩展和隔离脚本之间传递。完成后短暂保留结果，供通道意外断开时取回。
  const receipts = new Map();
  function readReceipt(ticket, respond) {
    const slot = receipts.get(ticket);
    if (!slot || slot.result) {
      respond(slot?.result || { missing: true });
      return false;
    }
    clearTimeout(slot.timer);
    slot.timer = setTimeout(() => {
      slot.reply = null;
      respond({ pendingTicket: ticket });
    }, 15000);
    slot.reply = respond;
    return true;
  }
  /**
   * 一轮 run 多久没有进度就判卡死。以前这里是个「总共 300 秒」的硬超时，
   * 长文章 + 多图（知乎 3313 字、7 张图）正常跑完要五分多钟，就被误判成失败。
   */
  const IDLE_TIMEOUT_MS = 300000;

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
    if (!data || data.source !== "inkstream-progress-v4" || typeof data.id !== "string") return;
    const entry = pending.get(data.id);
    if (!entry) return;
    // 有进度就续命（见 entry.touch 的注释）
    if (entry.touch) entry.touch();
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
      window.postMessage({ source: "inkstream-abort-v4", ids, reason: String(reason || "") }, "*");
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 视频发布：后台把视频切块发过来（base64），这里拼回文件，推送指令到了再随载荷交给主世界。
   * 只留一份（新 token 来了就丢掉旧的），页面关掉自然就没了。
   */
  let video = null; // { token, name, mime, total, parts: [], file }
  function b64ToBytes(b64) {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function onVideoChunk(msg) {
    const token = String(msg.token || "");
    const index = Number(msg.index);
    const total = Number(msg.total);
    if (!token || !Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 0 || index >= total) {
      return { ok: false, error: "视频分块参数不对" };
    }
    if (!video || video.token !== token || index === 0) {
      video = { token, name: String(msg.name || "video.mp4"), mime: String(msg.mime || "video/mp4"), total, parts: [], file: null };
    }
    if (index !== video.parts.length) return { ok: false, error: "视频分块顺序乱了" };
    video.parts.push(new Blob([b64ToBytes(String(msg.data || ""))]));
    if (video.parts.length === video.total) {
      video.file = new File(video.parts, video.name, { type: video.mime });
      video.parts = [];
    }
    return { ok: true, received: index + 1 };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "inkstream:video-has") {
      sendResponse({ ok: true, has: !!(video && video.token === msg.token && video.file) });
      return false;
    }
    if (msg && msg.type === "inkstream:video-chunk") {
      try {
        sendResponse(onVideoChunk(msg));
      } catch (e) {
        sendResponse({ ok: false, error: "页面里拼视频失败：" + String((e && e.message) || e) });
      }
      return false;
    }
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
    if (msg?.type === "inkstream:read-receipt") return readReceipt(msg.ticket, sendResponse);
    if (!msg || msg.type !== "inkstream:run") return;
    const ticket = typeof msg.ticket === "string" ? msg.ticket : "";
    if (ticket && receipts.has(ticket)) return readReceipt(ticket, sendResponse);
    const keys = msg.keys && typeof msg.keys === "object" ? msg.keys : null;
    if (!keys || typeof keys.req !== "string" || typeof keys.reply !== "string" || !keys.req || !keys.reply) {
      sendResponse({ ok: false, error: "缺少本轮通道密钥：扩展和页面脚本版本不一致，刷新页面后再推" });
      return false;
    }
    const id = "r" + ++seq + "_" + randomId();
    const entry = {
      reply: keys.reply,
      platformId: msg.platformId,
      timer: null,
      done: null,
      touch: null
    };
    const stopTimer = () => {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
    };
    /**
     * 空闲计时：适配器每报一次进度就重新计 5 分钟。
     *
     * 以前是「这一轮总共只给 300 秒」——知乎推 3313 字 + 7 张图，正文和图片确实都填进编辑页了，
     * 但整套上传就花了五分多钟，于是被判超时、回执写「没推成功」，用户看到的和页面上的事实正好相反。
     * 现在只有「连着 5 分钟没有任何进度」才算卡死，长文章、慢图不会再被误杀。
     */
    entry.touch = () => {
      stopTimer();
      entry.timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        stopTimer();
        // 只回一个错误不够：适配器还在跑，会接着写完并点保存。先让它停手
        postAbort([id], "页面脚本长时间没有动静");
        entry.done({
          ok: false,
          timeout: true,
          error:
            "页面脚本 5 分钟没有动静，墨川已经停手。" +
            "内容有可能已经填进那个标签页了，先去页面看一眼；要重推先去草稿箱确认，免得出重复草稿"
        });
      }, IDLE_TIMEOUT_MS);
    };
    if (ticket) {
      const slot = {};
      receipts.set(ticket, slot);
      readReceipt(ticket, sendResponse);
      entry.done = (result) => {
        stopTimer();
        clearTimeout(slot.timer);
        slot.result = result;
        setTimeout(() => receipts.delete(ticket), 60000);
        slot.reply?.(result);
        slot.reply = null;
      };
    } else {
      entry.done = (result) => {
        stopTimer();
        sendResponse(result);
      };
    }
    entry.touch();

    pending.set(id, entry);

    // 视频随载荷交给主世界（postMessage 能直接带 File）
    let payload = msg.payload;
    if (payload && payload.kind === "video" && payload.video && video && video.file && video.token === payload.video.token) {
      payload = { ...payload, videoFile: video.file };
    }

    window.postMessage(
      {
        source: SRC_BRIDGE,
        id,
        key: keys.req,
        platformId: msg.platformId,
        payload
      },
      "*"
    );
    return true;
  });
})();
