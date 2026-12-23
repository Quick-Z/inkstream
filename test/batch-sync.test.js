import test from "node:test";
import assert from "node:assert/strict";
import { AUTO_PUBLISH_KEY } from "../shared/auto-publish.js";
import { CONFIG_KEY, DAY_KEY, LOG_KEY, normalizeConfig, startRun } from "../app/batch-run.js";
import { AUTOPUSH_KEY, AUTOPUSH_RESULT_KEY } from "../app/batch-autopush.js";
import { BATCH_SYNC_KEY, resolveBatchTarget, syncReceipt } from "../shared/batch-sync.js";

function storage(values) {
  return {
    get: async (key) => ({ [key]: structuredClone(values[key]) }),
    set: async (patch) => Object.assign(values, structuredClone(patch)),
    async remove(keys) { for (const key of [keys].flat()) delete values[key]; }
  };
}

test("旧版逐条推草稿不升级为直接发布，发布目标限于同一类型选中的可发布平台", () => {
  const rules = normalizeConfig({ platforms: {
    x: { after: "push", pushPhoto: ["xhs"] },
    xhs: { after: "push", syncWhen: "end", pushArticle: ["wechat", "zhihu"], publishArticle: ["wechat", "zhihu", "juejin"],
      pushPhoto: ["x", "x", "wechat_photo"], publishPhoto: ["instagram", "wechat_photo", "x"] },
    instagram: { after: "save", pushArticle: ["juejin"], publishArticle: ["juejin"] }
  } }).platforms;
  assert.equal(rules.x.syncWhen, "each");
  assert.deepEqual(rules.x.publishPhoto, []);
  assert.equal(rules.xhs.syncWhen, "end");
  assert.deepEqual(rules.xhs.publishArticle, ["zhihu"]);
  assert.deepEqual(rules.xhs.publishPhoto, ["x"]);
  assert.deepEqual(rules.instagram.publishArticle, []);
});

test("后台按本篇委托、当前来源规则和平台开关决定发布，停止后拒绝迟到的编辑器", async (t) => {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const doc = { id: "a", kind: "article" };
  const ticket = { token: "current", docId: doc.id, kind: doc.kind, source: "xhs", group: { runId: "run" },
    targets: ["juejin", "zhihu"], publish: ["zhihu"], createdAt: Date.now() };
  const rule = { enabled: true, after: "push", pushArticle: ticket.targets, publishArticle: [...ticket.targets] };
  const local = { [CONFIG_KEY]: { platforms: { xhs: rule } }, [AUTO_PUBLISH_KEY]: { juejin: true, zhihu: true } };
  const session = { [BATCH_SYNC_KEY]: ticket };
  globalThis.chrome = { storage: { local: storage(local), session: storage(session) } };
  const resolve = (id) => resolveBatchTarget("current", doc, id);
  assert.deepEqual(await resolve("zhihu"), { batch: true, autoPublish: true, batchRunId: "run" });
  assert.equal((await resolve("juejin")).autoPublish, false, "本轮选草稿，运行中改设置不能升级为发布");
  local[AUTO_PUBLISH_KEY].zhihu = false;
  assert.equal((await resolve("zhihu")).autoPublish, false);
  local[AUTO_PUBLISH_KEY].zhihu = true;
  rule.publishArticle = [];
  assert.equal((await resolve("zhihu")).autoPublish, false);
  await assert.rejects(resolveBatchTarget("old", doc, "zhihu"));
  await assert.rejects(resolveBatchTarget("current", { ...doc, id: "b" }, "zhihu"));
  await assert.rejects(resolveBatchTarget("current", { ...doc, kind: "photo" }, "zhihu"));
  await assert.rejects(resolve("xhs"));
  ticket.quiet = true;
  delete ticket.group;
  await assert.rejects(resolve("zhihu"), /后台标签组已失效/);
  ticket.group = {};
  await assert.rejects(resolve("zhihu"), /后台标签组已失效/);
  delete session[BATCH_SYNC_KEY];
  await assert.rejects(resolve("zhihu"));
});

test("多平台回执区分发布、草稿、待确认和部分失败", () => {
  const targets = ["xhs", "x", "instagram", "facebook"];
  const result = syncReceipt(targets, [
    { id: "xhs", status: "done", published: true },
    { id: "x", status: "done" },
    { id: "instagram", status: "done", waiting: true }
  ], [{ id: "facebook", reason: "Facebook没登录" }]);
  assert.equal(result.status, "sync-partial");
  assert.match(result.reason, /已发布到小红书.*已存草稿到X.*Instagram已填好.*Facebook没登录/);
  assert.ok(result.published && result.pushed && result.waiting && result.pushFailed);
  assert.equal(syncReceipt(["x"], [{ id: "x", status: "error", published: true }]).published, false);
});

// 用内存代替 IndexedDB，保留采集入库后的读取、转稿、委托和结果处理。
function memoryDb(docs) {
  const request = (result) => {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  };
  return { open: () => request({ transaction() {
    const tx = { objectStore: () => ({
      get: (key) => request(docs[key]),
      put(value, key) {
        docs[key] = value;
        queueMicrotask(() => tx.oncomplete());
      }
    }) };
    return tx;
  } }) };
}

async function run(t, { syncWhen = "end", stop, fail, missing, video = false, quiet = false } = {}) {
  const original = { chrome: globalThis.chrome, indexedDB: globalThis.indexedDB };
  t.after(() => Object.assign(globalThis, original));
  const ls = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {} } });
  t.after(() => {
    if (ls) Object.defineProperty(globalThis, "localStorage", ls);
    else delete globalThis.localStorage;
  });
  const events = [], session = {}, docs = {};
  const rule = { enabled: true, daily: 1, skipCollected: false, after: "push", syncWhen,
    pushArticle: ["zhihu"], publishArticle: ["zhihu"] };
  const config = { quiet, platforms: { xhs: rule, x: rule, instagram: { daily: 0 } } };
  const local = { [CONFIG_KEY]: config, [AUTO_PUBLISH_KEY]: { zhihu: true } };
  let task;
  globalThis.indexedDB = memoryDb(docs);
  globalThis.chrome = {
    storage: { local: storage(local), session: storage(session) },
    tabs: {
      async create() {
        const { token, docId, source } = session[BATCH_SYNC_KEY];
        assert.equal(session[AUTOPUSH_KEY].token, token);
        events.push("sync " + source);
        session[AUTOPUSH_RESULT_KEY] = { token, docId, jobId: docId, started: true, skipped: [] };
        if (stop === "sync") task.stop();
        return { id: 7 };
      },
      async remove() {}
    },
    runtime: {
      getURL: (path) => "chrome-extension://test/" + path,
      async sendMessage({ type, platform, token }) {
        if (type === "inkstream:batch-scan") return { ok: true, cards: [{ title: platform, key: platform, url: "https://example.org/" + platform }] };
        if (type === "inkstream:batch-collect") {
          events.push("collect " + platform);
          const record = { id: platform, platform, title: platform, markdown: "正文", videoCount: video ? 1 : 0 };
          docs["collect:" + platform] = record;
          return { ok: true, record, recordId: platform };
        }
        if (type === "inkstream:batch-cancel-sync") events.push("cancel " + token);
        if (type === "inkstream:get-job") {
          const { token, docId, source } = session[BATCH_SYNC_KEY];
          if (source === missing) return null;
          const doc = { id: docId, kind: "article" };
          const { autoPublish } = await resolveBatchTarget(token, doc, "zhihu");
          const p = { id: "zhihu", status: fail === source ? "error" : "done", published: autoPublish };
          return { ok: true, job: { id: docId, batchToken: token, doc, status: "done", platforms: [p] } };
        }
        return { ok: true };
      }
    }
  };
  const message = await new Promise((onEnd) => {
    task = startRun({ config, onEnd, onChange: () => { if (stop === "collect") task.stop(); } });
  });
  assert.deepEqual(session, {});
  return { events, message, day: local[DAY_KEY], log: local[LOG_KEY] };
}

test("整轮采完才开始同步，一篇失败不阻塞后续，日志原位更新", async (t) => {
  const { events, day, log } = await run(t, { fail: "xhs" });
  assert.deepEqual(events, ["collect xhs", "collect x", "sync xhs", "sync x"]);
  assert.deepEqual(log.map((it) => it.status), ["published", "push-failed"]);
  assert.equal(day.published, 1);
  assert.equal(day.pushFailed, 1);
  assert.equal(day.pushed, 0);
});

test("委托送达后丢失回执，结果单列待核实，不重复启动或计为失败", async t => {
  const { events, day, log } = await run(t, { missing: "xhs" });
  assert.deepEqual(log.map(row => row.status), ["published", "uncertain"]);
  assert.equal(day.waiting, 1);
  assert.equal(day.pushFailed, 0);
  assert.equal(events.filter(e => e === "sync xhs").length, 1);
});

test("逐条同步先推送再采下一条", async (t) => {
  const { events } = await run(t, { syncWhen: "each" });
  assert.deepEqual(events, ["collect xhs", "sync xhs", "collect x", "sync x"]);
});

for (const syncWhen of ["each", "end"]) {
  test(`后台同步缺少标签组时保留入库记录，不打开普通编辑页（${syncWhen}）`, async t => {
    const { events, day, log } = await run(t, { syncWhen, quiet: true });
    assert.deepEqual(events, ["collect xhs", "collect x"]);
    assert.deepEqual(day.counts, { xhs: 1, x: 1 });
    assert.equal(day.pushFailed, 2);
    assert.ok(log.every(row => row.status === "push-failed" && /后台标签组已失效/.test(row.reason)));
  });
}

test("视频只存素材库，不投入同步队列", async (t) => {
  const { events, log } = await run(t, { video: true });
  assert.deepEqual(events, ["collect xhs", "collect x"]);
  assert.deepEqual(log.map((it) => it.status), ["saved", "saved"]);
});

test("采集中停止保留入库记录，不触发等待中的同步", async (t) => {
  const { events, message, log } = await run(t, { stop: "collect" });
  assert.deepEqual(events, ["collect xhs"]);
  assert.equal(log[0].status, "saved");
  assert.match(message, /已停止/);
});

test("同步时停止只取消当前委托，剩余文稿不再发送", async (t) => {
  const { events, message } = await run(t, { stop: "sync" });
  assert.deepEqual(events.filter((e) => !e.startsWith("cancel")), ["collect xhs", "collect x", "sync xhs"]);
  assert.ok(events.some((e) => e.startsWith("cancel ")));
  assert.match(message, /已停止/);
});
