import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { AUTO_PUBLISH_KEY } from "../shared/auto-publish.js";
import { PUSH_HISTORY_KEY } from "../shared/push-history.js";
import { platformOutcome } from "../shared/job.js";

// 内存里的 Chrome API。直接经过后台消息入口和任务循环，不运行平台页面或发送网络请求。
async function worker(t, respond, initial = {}) {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const data = structuredClone(initial);
  const messages = [];
  const noop = { addListener() {}, removeListener() {} };
  const store = {
    get: async (key) => ({ [key]: structuredClone(data[key]) }),
    set: async (patch) => Object.assign(data, structuredClone(patch)),
    remove: async (keys) => { for (const key of [keys].flat()) delete data[key]; }
  };
  let listener, tabId = 0;
  const finished = Promise.withResolvers();
  const source = { id: "local", url: "chrome-extension://local/app/photo.html" };
  const page = (msg) => listener(msg, { id: "local", url: "https://x.com/", tab: { id: tabId } });
  globalThis.chrome = {
    storage: { local: store, session: store, onChanged: noop },
    alarms: { onAlarm: noop, clear: async () => {}, create: async () => {}, get: async () => null },
    runtime: {
      id: source.id, getURL: (file) => `chrome-extension://local/${file}`,
      onMessage: { addListener(fn) { listener = fn; } }, onStartup: noop, onInstalled: noop,
      async sendMessage({ type, job }) {
        if (type === "inkstream:job" && job.status !== "running") finished.resolve(job);
      }
    },
    scripting: { executeScript: async () => [{ result: { ok: true, version: 40 } }] },
    tabs: {
      onRemoved: noop,
      onUpdated: { ...noop, addListener(fn) { queueMicrotask(() => fn(tabId, { status: "complete" })); } },
      async create() {
        tabId++;
        page({ type: "inkstream:hello", protocol: 4 });
        return { id: tabId };
      },
      get: async () => ({ status: "loading" }),
      async sendMessage(id, msg) {
        if (msg.type !== "inkstream:run") return;
        messages.push(msg);
        return respond(msg, page);
      }
    }
  };
  await import(`../background.js?receipt=${crypto.randomUUID()}`);
  const send = (msg) => new Promise((resolve) => listener(msg, source, (res) => resolve(structuredClone(res))));
  const start = (platformIds, requestId, retryOf = null, verified = null) => send({
    type: "inkstream:start-job", platformIds, retryOf, doc: { id: "photo", kind: "photo", requestId, verified },
    payload: { kind: "photo", autoPublish: true }
  });
  const read = async () => {
    await setImmediate();
    return data["inkstream:job"];
  };
  return { start, read, send, data, messages, finished: finished.promise };
}

test("手动推送只在面板列明且本机开关仍打开的平台发布，范围不会传入平台页", async t => {
  const w = await worker(t, () => ({ ok: true, detail: { saved: true } }), { [AUTO_PUBLISH_KEY]: { x: true, xhs: true } });
  const response = await w.send({
    type: "inkstream:start-job", platformIds: ["x", "xhs", "facebook"],
    doc: { id: "p1", kind: "photo", requestId: "scope" },
    payload: { kind: "photo", publishScope: ["xhs", "facebook"], autoPublish: true }
  });
  assert.equal(response.ok, true);
  await w.finished;
  assert.deepEqual(w.messages.map(m => m.payload.autoPublish), [false, true, false]);
  assert.ok(w.messages.every(m => !("publishScope" in m.payload)));
});

test("B 站投稿页跳到登录页时，不传视频和文案，回执提示重新登录", async t => {
  const w = await worker(t, () => assert.fail("登录页不接收推送"));
  const { chrome } = globalThis;
  const create = chrome.tabs.create;
  let opened;
  const requests = [];
  chrome.tabs.create = opts => { opened = opts.url; return create(opts); };
  chrome.tabs.get = async () => ({ status: "loading", url: "https://passport.bilibili.com/login" });
  chrome.tabs.sendMessage = async (_, msg) => { requests.push(msg.type); };
  const result = await w.send({
    type: "inkstream:start-job", platformIds: ["bilibili_video"], doc: { id: "video-draft", kind: "video" },
    payload: { kind: "video", video: { token: "check" }, title: "视频" }
  });
  assert.ok(result.ok);
  const { platforms } = await w.finished;
  assert.equal(opened, "https://member.bilibili.com/platform/upload/video/frame");
  assert.ok(platforms[0].loginRequired);
  assert.ok(requests.every(type => type === "inkstream:abort"));
});

test("后台丢回执不重发，启动消息去重，部分重试保留待核实项，手动核实必须对应最新回执", async (t) => {
  const w = await worker(t, ({ platformId }) => {
    if (platformId === "x") throw Error("The message port closed before a response was received.");
    if (platformId === "facebook") return undefined;
    return { ok: false, loginRequired: true, error: "没登录" };
  }, { [AUTO_PUBLISH_KEY]: { x: true } });
  const ids = ["x", "facebook", "xhs"];
  assert.equal((await w.start(ids, "first")).ok, true);
  const job = await w.read();
  assert.equal(job.status, "done");
  assert.deepEqual(job.platforms.map(platformOutcome), ["uncertain", "uncertain", "error"]);
  assert.deepEqual(w.messages.map((msg) => msg.payload.autoPublish), [true, false, false]);
  assert.equal((await w.start(ids, "first")).job.id, job.id);
  assert.equal((await w.start(["x"], "second", job.id)).ok, false);
  assert.equal((await w.start(["x"], "second", null, { x: "old" })).ok, false);
  assert.equal(w.messages.length, 3);
  assert.equal((await w.start(["xhs"], "retry", job.id)).ok, true);
  const next = await w.read();
  assert.notEqual(next.id, job.id);
  assert.equal(next.platforms[0].carried, true);
  assert.equal(w.data[PUSH_HISTORY_KEY][0].platforms[0].uncertain, true);
  assert.deepEqual(w.messages.map((msg) => msg.platformId), [...ids, "xhs"]);
  assert.equal((await w.start(["x"], "stale", null, { x: job.id })).ok, false);
  assert.equal((await w.start(["x"], "manual", null, { x: next.id })).ok, true);
  await w.read();
  assert.equal(w.messages.length, 5);
  assert.equal(w.messages.at(-1).platformId, "x");
});

test("公众号贴图：旧适配器即使响应上膛，也不能接收稿件或生成成功回执", async t => {
  const w = await worker(t, () => assert.fail("旧页面不应收到推送"));
  globalThis.chrome.scripting.executeScript = async () => [{ result: { ok: true, version: 38 } }];
  await w.start(["wechat_photo"], "stale-photo");
  const { platforms: [platform] } = await w.finished;
  assert.equal(platformOutcome(platform), "error");
  assert.match(platform.message, /版本过旧/);
  assert.equal(w.messages.length, 0);
});

test("观猹不向会清空旧草稿的旧版页面脚本发送稿件", async t => {
  const w = await worker(t, () => assert.fail("旧页面不应收到推送"));
  await w.start(["watcha"], "stale-watcha");
  const { platforms: [platform] } = await w.finished;
  assert.equal(platformOutcome(platform), "error");
  assert.match(platform.message, /版本过旧/);
  assert.equal(w.messages.length, 0);
});

test("后台收到明确未执行才重试，页面超时只记一次，旧版 saved=false 不落成功草稿", async (t) => {
  let attempts = 0;
  const w = await worker(t, ({ platformId }) => {
    if (platformId === "x") {
      if (!attempts++) return { ok: false, unarmed: true };
      return { ok: false, timeout: true, error: "中继超时" };
    }
    return { ok: true, detail: { saved: false, warning: "请设置封面" } };
  });
  await w.start(["x", "wechat_photo"], "test");
  const job = await w.finished;
  await w.read();
  assert.equal(attempts, 2);
  assert.deepEqual(job.platforms.map(platformOutcome), ["uncertain", "needsInfo"]);
  assert.equal(job.platforms[1].saved, false);
  assert.equal(job.platforms[1].label, "需补封面");
});

test("中途停止要区分尚未开始和可能已提交的操作", async (t) => {
  const w = await worker(t, ({ platformId }, page) => {
    page({ type: "inkstream:progress", platformId, info: { stage: "publish" } });
    return new Promise(() => {});
  });
  await w.start(["x", "facebook"], "test");
  await w.read();
  const { job } = await w.send({ type: "inkstream:cancel-job" });
  assert.equal(job.status, "stopped");
  assert.deepEqual(job.platforms.map(platformOutcome), ["uncertain", "pending"]);
  assert.equal(w.messages.length, 1);
});

test("恢复过期任务时不再发出指令，保留中断平台和未开始平台的不同回执", async (t) => {
  const w = await worker(t, () => assert.fail("不应重新执行"), {
    "inkstream:job": {
      id: "interrupted", status: "running", startedAt: 1, doc: { id: "photo", kind: "photo" },
      platforms: [{ id: "x", status: "running", tabId: 7 }, { id: "facebook", status: "queued" }]
    }
  });
  const job = await w.finished;
  await w.read();
  assert.deepEqual(job.platforms.map(platformOutcome), ["uncertain", "pending"]);
  assert.equal(w.messages.length, 0);
  assert.equal(w.data[PUSH_HISTORY_KEY][0].platforms[0].interrupted, true);
  assert.equal((await w.start(["x"], "fresh")).ok, false);
});
