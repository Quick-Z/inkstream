import { JSDOM } from "jsdom";
import { CONFIG_KEY, DAY_KEY, LOG_KEY, startRun } from "../app/batch-run.js";
import { handleBatchMessage } from "../shared/batch-worker.js";
import { FEEDS } from "../shared/feed-scan.js";
import { platformOf } from "../shared/platforms.js";

// 由批量页驱动后台开窗、扫描、切到前台或收尾。只替换 Chrome API 和下载入库这一步。
export async function runBatch(t, html, { keywords = [], details = {}, platforms, restartOnScan = false, loadAI } = {}) {
  let handle = handleBatchMessage;
  const rules = platforms ?? {
    xhs: { daily: 0 },
    x: { daily: 0 },
    instagram: { daily: 1, keywords, media: "video", minLikes: 100, blockWords: ["抽奖"] }
  };
  const store = { [CONFIG_KEY]: { quiet: false, platforms: rules } };
  const session = {};
  const events = [];
  const messages = [];
  const worlds = {};
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    if (ms < 10000) queueMicrotask(() => { now += ms; fn(); });
  });
  let url;
  let detail;
  globalThis.chrome = {
    storage: { local: {
      get: async (key) => ({ [key]: structuredClone(store[key]) }),
      set: async (data) => Object.assign(store, structuredClone(data))
    }, session: {
      get: async (key) => ({ [key]: structuredClone(session[key]) }),
      set: async (data) => Object.assign(session, structuredClone(data)),
      remove: async (key) => { delete session[key]; }
    } },
    windows: {
      async create(options) {
        url = options.url;
        events.push(["open", url]);
        return { id: 1, tabs: [{ id: 2 }] };
      },
      update: async (id) => events.push(["show", id]),
      remove: async (id) => events.push(["close", id])
    },
    tabs: {
      query: async () => [],
      get: async (id) => ({ id, windowId: 1, status: "complete", url: id === 3 ? detail : url }),
      create: async (options) => { detail = options.url; return { id: 3, windowId: 1 }; },
      async update(id, options) {
        if (options.url) {
          url = options.url;
          events.push(["open", url]);
        }
        return { id, windowId: 1, url, status: "complete" };
      },
      remove: async (id) => events.push(["closeTab", id]),
      sendMessage: async (_, msg) => {
        if (msg.type === "inkstream:collect-ping") return { ok: true, bridge: 4 };
        const platform = platformOf(msg.url).id;
        return { ok: true, platform, url: msg.url, videos: [{}], ...details[FEEDS[platform].idOf(msg.url)] };
      }
    },
    scripting: { async executeScript({ func, target, args, world }) {
      if (target.tabId === 3) return [{ result: args.length > 1 ? { ok: true } : 99 }];
      const id = platformOf(url).id;
      if (func === FEEDS[id].scan) worlds[id] = world;
      const { window } = new JSDOM(typeof html === "string" ? html : html[id], { url, runScripts: "outside-only" });
      try {
        return [{ result: structuredClone(window.eval(`(${func})()`)) }];
      } finally {
        window.close();
      }
    } },
    runtime: { async sendMessage(msg) {
      messages.push(msg.type);
      if (restartOnScan && msg.type === "inkstream:batch-scan") {
        restartOnScan = false;
        handle = (await import("../shared/batch-worker.js?restart-on-scan")).handleBatchMessage;
        throw new Error("后台重启，消息通道已断开");
      }
      if (msg.type === "inkstream:batch-collect") {
        events.push(["collect", msg.url]);
        if (!details[FEEDS[msg.platform].idOf(msg.url)]) return { ok: true, record: { title: "测试视频" } };
      }
      return new Promise((resolve) => handle(msg, resolve, undefined, loadAI));
    } }
  };
  const summary = await new Promise((resolve) => startRun({ onEnd: resolve }));
  return { events, messages, worlds, summary, day: store[DAY_KEY], log: store[LOG_KEY] };
}
