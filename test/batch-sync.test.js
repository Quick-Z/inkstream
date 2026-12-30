import test from "node:test";
import assert from "node:assert/strict";
import { AUTO_PUBLISH_KEY } from "../shared/auto-publish.js";
import { CONFIG_KEY, DAY_KEY, LOG_KEY, normalizeConfig, startRun } from "../app/batch-run.js";
import { AUTOPUSH_KEY, AUTOPUSH_RESULT_KEY } from "../app/batch-autopush.js";
import { BATCH_SYNC_KEY, loggedDestinations, resolveBatchTarget, syncReceipt } from "../shared/batch-sync.js";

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

test("公众号长文和贴图逐张核对原帖：拦截纯文字、少图、重复替换和乱序", async t => {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const ids = Array.from({ length: 20 }, (_, i) => `pic${i}`);
  for (const [kind, target] of [["article", "wechat"], ["photo", "wechat_photo"]]) {
    const ticket = { kind, token: "test", docId: "doc", quiet: false, targets: [target], createdAt: Date.now(), imageIds: ids };
    globalThis.chrome = { storage: { session: storage({ [BATCH_SYNC_KEY]: ticket }) } };
    const check = order => resolveBatchTarget("test", { id: "doc", kind }, target, {
      images: (kind === "article" ? ids : order).map(id => ({ id, dataUrl: "data:image/png;base64,AA==" })),
      segments: order.map(id => ({ type: "image", image: { id } }))
    });
    assert.ok((await check(ids)).batch);
    for (const order of [[], ids.slice(0, 18), [...ids.slice(0, 19), ids[0]], [...ids].reverse()]) {
      await assert.rejects(check(order), /图片缺失或顺序不符/);
    }
  }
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
  assert.deepEqual(result.destinations, [
    { id: "xhs", outcome: "published" }, { id: "x", outcome: "draft" },
    { id: "instagram", outcome: "waiting" }, { id: "facebook", outcome: "error" }
  ]);
  assert.equal(syncReceipt(["x"], [{ id: "x", status: "error", published: true }]).published, false);
});

test("每个平台只记一次最终去向，缺失、未保存和待核实的回执都不算草稿", () => {
  const receipt = syncReceipt(["wechat", "zhihu", "wechat", "juejin", "x", "instagram", "facebook"], [
    { id: "zhihu", status: "done", saved: true, tabId: 12, url: "https://example.org/private" },
    { id: "wechat", status: "done", saved: false, needsInfo: true },
    { id: "juejin", status: "done", published: true },
    { id: "x", status: "error", uncertain: true },
    { id: "instagram", status: "queued" }
  ]);
  assert.deepEqual(receipt.destinations, [
    { id: "wechat", outcome: "needsInfo" }, { id: "zhihu", outcome: "draft" }, { id: "juejin", outcome: "published" },
    { id: "x", outcome: "uncertain" }, { id: "instagram", outcome: "pending" }, { id: "facebook", outcome: "uncertain" }
  ]);
});

test("旧记录只从明确的成功回执恢复平台，优先使用新记录的逐平台结果", () => {
  assert.deepEqual(loggedDestinations({status: "pushed", reason: "已存草稿到知乎、微信公众号"}), [
    { id: "zhihu", outcome: "draft" }, { id: "wechat", outcome: "draft" }
  ]);
  assert.deepEqual(loggedDestinations({status: "sync-partial", reason: "已发布到小红书；已存草稿到公众号贴图；Instagram失败（未登录）"}), [
    { id: "xhs", outcome: "published" }, { id: "wechat_photo", outcome: "draft" }
  ]);
  assert.deepEqual(loggedDestinations({status: "pushed", destinations: [], reason: "已存草稿到知乎"}), []);
  for (const row of [
    {status: "failed", reason: "已存草稿到知乎"}, {status: "pushed", reason: "已存草稿到未知平台"},
    {status: "uncertain", reason: "回执丢失；已存草稿到知乎"}, {status: "saved", reason: "仅存入素材库"}
  ]) assert.deepEqual(loggedDestinations(row), []);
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

async function run(t, { syncWhen = "end", stop, fail, missing, skipTargets, video = false, quiet = false,
  draft = false, interrupt, prepareGroup, photo = false, failWrite, loseGroup, loseNavigation, sameSource = false,
  pushPhoto = ["xhs"], pushArticle = ["zhihu"], publishArticle } = {}) {
  const original = { chrome: globalThis.chrome, indexedDB: globalThis.indexedDB, BroadcastChannel: globalThis.BroadcastChannel };
  // 单页用例没有其他编辑器，避免创建跨标签页常驻的图文通知通道。
  globalThis.BroadcastChannel = undefined;
  t.after(() => Object.assign(globalThis, original));
  const ls = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {} } });
  t.after(() => {
    if (ls) Object.defineProperty(globalThis, "localStorage", ls);
    else delete globalThis.localStorage;
  });
  const events = [], session = {}, docs = {}, messages = [], statuses = [], issues = [];
  const rule = { enabled: true, daily: 1, skipCollected: false, after: "push", syncWhen,
    pushArticle, publishArticle: draft ? [] : (publishArticle ?? pushArticle), pushPhoto };
  const config = { quiet, platforms: { xhs: rule, x: rule, instagram: { daily: 0 } } };
  if (sameSource) {
    config.platforms.xhs = { ...rule, daily: 2 };
    config.platforms.x = { enabled: false };
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "setTimeout", (fn, ms) => {
      if (ms === 300) queueMicrotask(() => { now += ms; fn(); });
    });
  }
  const local = { [CONFIG_KEY]: config, [AUTO_PUBLISH_KEY]: { zhihu: true } };
  let task;
  const editor = () => {
    const { token, docId, source } = session[BATCH_SYNC_KEY];
    assert.equal(session[AUTOPUSH_KEY].token, token);
    events.push("sync " + source);
    session[AUTOPUSH_RESULT_KEY] = source === skipTargets
      ? { token, docId, started: false, skipped: [{ id: "zhihu", reason: "知乎没登录" }] }
      : { token, docId, jobId: docId, started: true, skipped: [] };
    if (stop === "sync") task.stop();
  };
  const tabs = new Map();
  const newGroup = runId => {
    const group = { runId, groupId: 10, windowId: 1, tabId: 2, detailId: 3 };
    for (const id of [2, 3]) tabs.set(id, { id, windowId: 1, groupId: 10, active: false, mutedInfo: { muted: true } });
    return { ok: true, group };
  };
  globalThis.indexedDB = memoryDb(docs);
  globalThis.chrome = {
    storage: { local: storage(local), session: storage(session) },
    tabGroups: { get: async () => ({ collapsed: true, windowId: 1 }) },
    tabs: {
      async create(props) {
        if (props.active !== false || (quiet && props.url !== "about:blank")) events.push("foreground");
        if (!quiet) editor();
        const tab = { id: 7, ...props };
        tabs.set(tab.id, tab);
        return tab;
      },
      async get(id) { return tabs.get(id); },
      async group({ groupId, tabIds }) {
        if (loseGroup) {
          loseGroup = false;
          throw new Error("No group with id: 10");
        }
        for (const id of tabIds) tabs.get(id).groupId = groupId;
      },
      async update(id, props) {
        const tab = tabs.get(id);
        if (props.muted) tab.mutedInfo = { muted: true };
        if (props.url) {
          if (tab.active || !tab.mutedInfo?.muted || tab.groupId !== 10) events.push("foreground");
          editor();
          if (loseNavigation) {
            loseNavigation = false;
            throw new Error("导航后未收到回应");
          }
        }
        return Object.assign(tab, props);
      },
      async remove(id) { tabs.delete(id); }
    },
    runtime: {
      getURL: (path) => "chrome-extension://test/" + path,
      async sendMessage(msg) {
        const { type, platform, token, runId } = msg;
        messages.push(msg);
        if (type === "inkstream:batch-sync-group" && prepareGroup) return prepareGroup({ runId, newGroup, task });
        if ((platform === "x" || (sameSource && events.length)) && interrupt?.at === type.slice("inkstream:batch-".length)) {
          return interrupt.response;
        }
        if (type === "inkstream:batch-scan") return { ok: true, cards: [{ title: platform, key: platform, url: "https://example.org/" + platform }] };
        if (type === "inkstream:batch-collect") {
          events.push("collect " + platform);
          const record = {
            id: platform, platform, title: platform, url: msg.url, author: "原作者",
            markdown: "正文\n\n[参考资料](https://example.net/reference)", videoCount: video ? 1 : 0
          };
          if (photo && platform === "xhs") {
            record.imageCount = 1;
            record.text = "配文 https://example.net/reference";
            record.markdown = "正文\n\n![](https://media.example.test/pic.png)";
            docs["collect-images:" + platform] = [{
              id: "pic", filename: "pic.png", srcUrl: "https://media.example.test/pic.png",
              dataUrl: "data:image/png;base64,AA=="
            }];
          }
          docs["collect:" + platform] = record;
          return { ok: true, record, recordId: platform };
        }
        if (type === "inkstream:batch-cancel-sync") events.push("cancel " + token);
        if (type === "inkstream:get-job") {
          const { token, docId, source, kind, targets } = session[BATCH_SYNC_KEY];
          if (source === missing) return null;
          const doc = { id: docId, kind };
          const { autoPublish } = await resolveBatchTarget(token, doc, targets[0]);
          const p = { id: targets[0], status: fail === source ? "error" : "done", published: autoPublish };
          return { ok: true, job: { id: docId, batchToken: token, doc, status: "done", platforms: [p] } };
        }
        return { ok: true };
      }
    }
  };
  if (failWrite) {
    const { set } = globalThis.chrome.storage.local;
    globalThis.chrome.storage.local.set = async patch => {
      if (failWrite(patch, events)) throw new Error("写入采集记录失败");
      return set(patch);
    };
  }
  const message = await new Promise((onEnd) => {
    task = startRun({ config, onEnd, onStatus: text => statuses.push(text), onIssue: (id, reason) => issues.push([id, reason]),
      onChange: () => { if (stop === "collect") task.stop(); else if (stop === "close") task.close(); } });
  });
  assert.deepEqual(session, {});
  return { events, message, day: local[DAY_KEY], log: local[LOG_KEY], statuses, issues, messages, docs };
}

for (const [at, flag] of [["open", "stopped"], ["scan", "closed"], ["collect", "closed"]]) {
  test(`后一个来源异常中断（${at}）仍将已入库内容按原目标存草稿`, async t => {
    const { events, day, log, message, issues, messages } = await run(t, {
      draft: true, interrupt: { at, response: { ok: false, [flag]: true, error: "采集标签已失效" } }
    });
    assert.deepEqual(events, ["collect xhs", "sync xhs"]);
    assert.equal(day.pushed, 1);
    assert.equal(day.published, 0);
    assert.equal(log.find(row => row.recordId === "xhs").status, "pushed");
    assert.ok(!log.some(row => row.pending));
    assert.ok(issues.some(([id, why]) => id === "x" && why.includes("采集标签已失效")));
    assert.match(message, /采集中断/);
    assert.match(message, /已存草稿 1 条/);
    assert.equal(messages.filter(m => m.type === "inkstream:batch-open").length, 2);
  });
}

test("后台标签组丢失后只为同步建立新的静音组，图文目标同步图文、长文目标也同步带图长文", async t => {
  const { events, day, log, messages, docs } = await run(t, {
    draft: true, quiet: true, photo: true, interrupt: { at: "scan", response: { ok: false, closed: true } },
    prepareGroup: ({ runId, newGroup }) => newGroup(runId)
  });
  const open = messages.find(m => m.type === "inkstream:batch-open");
  const group = messages.find(m => m.type === "inkstream:batch-sync-group");
  assert.ok(group && group.runId !== open.runId);
  // 采集工作页更换、失败日志和异步回执都属于同一轮，撤掉 pending 后仍能筛选。
  assert.equal(day.lastRun.batchId, open.runId);
  assert.deepEqual(log.map(row => [row.status, row.batchId]), [["failed", open.runId], ["pushed", open.runId]]);
  assert.ok(log.every(row => !row.pending));
  assert.deepEqual(events, ["collect xhs", "sync xhs", "sync xhs"]);
  assert.equal(day.pushed, 1);
  const row = log.find(row => row.recordId === "xhs");
  assert.match(row.reason, /已存草稿到小红书/);
  assert.match(row.reason, /已存草稿到知乎/);
  assert.equal(row.inLibrary, true);
  assert.deepEqual(row.destinations, [{ id: "xhs", outcome: "draft" }, { id: "zhihu", outcome: "draft" }]);
  assert.equal(log.find(row => row.platform === "x").inLibrary, undefined);
  assert.equal(docs["photo-index"].length, 1);
  assert.equal(docs["article-index"].length, 1);
  const article = docs["article:" + docs["article-index"][0].id];
  assert.match(article.markdown, /inkstream-img:pic/);
  assert.equal(messages.at(-1).runId, group.runId);
});

test("同一来源采到一半翻页中断，已入库稿件照常同步，不补采或虚增条数", async t => {
  const { events, day, log, statuses, messages } = await run(t, {
    sameSource: true, draft: true, quiet: true, interrupt: { at: "scan", response: { ok: false, closed: true } },
    prepareGroup: ({ runId, newGroup }) => newGroup(runId)
  });
  assert.deepEqual(events, ["collect xhs", "sync xhs"]);
  assert.deepEqual(day.counts, { xhs: 1 });
  assert.equal(day.pushed, 1);
  assert.equal(day.published, 0);
  assert.equal(messages.filter(m => m.type === "inkstream:batch-open").length, 1);
  assert.ok(statuses.some(s => /采集中断.*正在同步 1 \/ 1/.test(s)));
  assert.deepEqual(log.map(row => row.status), ["failed", "pushed"]);
});

test("收尾时发现组已冻结，换组后按入库顺序同步，每篇只建一份稿", async t => {
  const attempts = [];
  const { events, day, docs } = await run(t, { quiet: true, draft: true, prepareGroup({ runId, newGroup }) {
    attempts.push(runId);
    return attempts.length === 1 ? { ok: false, frozen: true, error: "冻结" } : newGroup(runId);
  } });
  assert.deepEqual(events, ["collect xhs", "collect x", "sync xhs", "sync x"]);
  assert.notEqual(attempts[0], attempts[1]);
  assert.equal(day.pushed, 2);
  assert.equal(docs["article-index"].length, 2);
});

test("恢复同步前手动停止，保留素材且不再申请标签组", async t => {
  const { events, message, messages } = await run(t, { quiet: true, draft: true, prepareGroup({ task }) {
    task.stop();
    return { ok: false, closed: true };
  } });
  assert.deepEqual(events, ["collect xhs", "collect x"]);
  assert.match(message, /已停止/);
  assert.equal(messages.filter(m => m.type === "inkstream:batch-sync-group").length, 1);
});

test("采集中断时仍尊重关闭控制页的取消操作", async t => {
  const { events, message, messages } = await run(t, { stop: "close", quiet: true });
  assert.deepEqual(events, ["collect xhs"]);
  assert.match(message, /已停止/);
  assert.ok(!messages.some(m => m.type === "inkstream:batch-sync-group"));
});

for (const [label, response] of [
  ["超时", { ok: false, timedOut: true, error: "读取列表超时" }],
  ["冻结", { ok: false, frozen: true, error: "采集页冻结" }],
  ["登录验证", { ok: true, loginWall: true, verification: true, cards: [] }]
]) {
  test(`最后一个来源遇到${label}，同步已入库素材且不激活平台页`, async t => {
    const { events, day, log, messages } = await run(t, {
      draft: true, quiet: true, interrupt: { at: "scan", response }, prepareGroup: ({ runId, newGroup }) => newGroup(runId)
    });
    assert.deepEqual(events, ["collect xhs", "sync xhs"]);
    assert.equal(day.pushed, 1);
    assert.equal(day.published, 0);
    assert.equal(log.find(row => row.platform === "x").status, "failed");
    assert.ok(!messages.some(m => m.type === "inkstream:batch-show"));
  });
}

test("已入库后采集日志异常不丢队列，也不重复转稿", async t => {
  const { events, message, docs } = await run(t, { draft: true, failWrite: patch => !!patch[LOG_KEY] });
  assert.deepEqual(events, ["collect xhs", "sync xhs"]);
  assert.equal(docs["article-index"].length, 1);
  assert.match(message, /写入采集记录失败.*已存草稿 1 条/);
});

test("同步结果写入异常不重发已提交的稿件，不阻塞后面的稿件", async t => {
  const { events, message, docs, day } = await run(t, {
    draft: true, failWrite: (patch, actions) => patch[LOG_KEY] && actions.at(-1) === "sync xhs"
  });
  assert.deepEqual(events, ["collect xhs", "collect x", "sync xhs", "sync x"]);
  assert.equal(docs["article-index"].length, 2);
  assert.match(message, /查看推送记录/);
  assert.equal(day.pushed, 2);
});

test("逐条同步的工作组在入库后丢失，收尾时再按入库顺序处理未委托的稿件", async t => {
  const { events, day, docs } = await run(t, {
    syncWhen: "each", draft: true, quiet: true, prepareGroup: ({ runId, newGroup }) => newGroup(runId)
  });
  assert.deepEqual(events, ["collect xhs", "collect x", "sync xhs", "sync x"]);
  assert.equal(day.pushed, 2);
  assert.equal(docs["article-index"].length, 2);
});

test("收尾同步途中原组失效，重建仅用于下一篇，上一条待核实的回执不重发", async t => {
  let attempts = 0;
  const { events, log, day, docs } = await run(t, { quiet: true, draft: true, missing: "xhs", prepareGroup({ runId, newGroup }) {
    return ++attempts === 2 ? { ok: false, closed: true } : newGroup(runId);
  } });
  assert.equal(attempts, 3);
  assert.deepEqual(events.filter(e => e.startsWith("sync")), ["sync xhs", "sync x"]);
  assert.deepEqual(log.map(row => row.status), ["pushed", "uncertain"]);
  assert.equal(day.waiting, 1);
  assert.equal(day.pushed, 1);
  assert.equal(docs["article-index"].length, 2);
});

test("转稿后、编辑器导航前标签组失效，重新准备空白页时复用稿件", async t => {
  const { events, docs, day, messages } = await run(t, {
    draft: true, quiet: true, loseGroup: true, prepareGroup: ({ runId, newGroup }) => newGroup(runId)
  });
  assert.deepEqual(events.filter(e => e.startsWith("sync")), ["sync xhs", "sync x"]);
  assert.equal(messages.filter(m => m.type === "inkstream:batch-sync-group").length, 3);
  assert.equal(day.pushed, 2);
  assert.equal(docs["article-index"].length, 2);
});

test("导航一旦发出就不再尝试重建该稿，下一篇继续", async t => {
  const { events, docs, messages, log } = await run(t, {
    draft: true, quiet: true, loseNavigation: true, prepareGroup: ({ runId, newGroup }) => newGroup(runId)
  });
  assert.deepEqual(events.filter(e => e.startsWith("sync")), ["sync xhs", "sync x"]);
  assert.equal(messages.filter(m => m.type === "inkstream:batch-sync-group").length, 2);
  assert.deepEqual(log.map(row => row.status), ["pushed", "uncertain"]);
  assert.equal(docs["article-index"].length, 2);
});

test("一个稿件无法建立同步组，保留失败原因并继续下一篇", async t => {
  let attempts = 0;
  const { events, log, day } = await run(t, { draft: true, quiet: true, prepareGroup({ runId, newGroup }) {
    return ++attempts < 3 ? { ok: false, error: "暂时无法创建标签组" } : newGroup(runId);
  } });
  assert.deepEqual(events, ["collect xhs", "collect x", "sync x"]);
  assert.equal(day.pushFailed, 1);
  assert.equal(day.pushed, 1);
  assert.match(log.find(row => row.recordId === "xhs").reason, /暂时无法创建标签组/);
});

test("整轮采完才开始同步，一篇失败不阻塞后续，日志原位更新", async (t) => {
  const { events, day, log } = await run(t, { fail: "xhs" });
  assert.deepEqual(events, ["collect xhs", "collect x", "sync xhs", "sync x"]);
  assert.deepEqual(log.map((it) => it.status), ["published", "push-failed"]);
  assert.equal(day.published, 1);
  assert.equal(day.pushFailed, 1);
  assert.equal(day.pushed, 0);
});

test("编辑器因未登录跳过全部目标时保留已入库和失败平台，不多计草稿", async t => {
  const { log, day } = await run(t, { skipTargets: "xhs", draft: true });
  const skipped = log.find(row => row.recordId === "xhs");
  assert.equal(skipped.inLibrary, true);
  assert.equal(skipped.status, "push-failed");
  assert.equal(skipped.reason, "知乎没登录");
  assert.deepEqual(skipped.destinations, [{ id: "zhihu", outcome: "error" }]);
  assert.equal(day.pushFailed, 1);
  assert.equal(day.pushed, 1);
});

test("委托送达后丢失回执，结果单列待核实，不重复启动或计为失败", async t => {
  const { events, day, log } = await run(t, { missing: "xhs" });
  assert.deepEqual(log.map(row => row.status), ["published", "uncertain"]);
  assert.deepEqual(log[1].destinations, [{id: "zhihu", outcome: "uncertain"}]);
  assert.equal(day.waiting, 1);
  assert.equal(day.pushFailed, 0);
  assert.equal(events.filter(e => e === "sync xhs").length, 1);
});

test("逐条同步先推送再采下一条，图文和长文的正文不附加来源", async (t) => {
  const { events, docs } = await run(t, { syncWhen: "each", photo: true });
  assert.deepEqual(events, ["collect xhs", "sync xhs", "sync xhs", "collect x", "sync x"]);
  const photo = docs["photo:" + docs["photo-index"][0].id];
  const xArticle = docs["article:" + docs["article-index"][0].id];
  const xhsArticle = docs["article:" + docs["article-index"][1].id];
  assert.equal(photo.body, docs["collect:xhs"].text);
  assert.equal(xArticle.markdown, docs["collect:x"].markdown);
  assert.match(xhsArticle.markdown, /^正文/);
  assert.deepEqual(photo.source, { id: "xhs", platform: "xhs", url: "https://example.org/xhs", author: "原作者" });
  assert.deepEqual(xArticle.source, { id: "x", platform: "x", url: "https://example.org/x", author: "原作者" });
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
  assert.ok(log.every(row => row.inLibrary && !row.destinations));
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

test("带图片的帖子没有选图文目标时，图片随长文一起同步到公众号", async (t) => {
  const { events, docs, day, log } = await run(t, {
    photo: true, pushPhoto: [], pushArticle: ["wechat"], publishArticle: []
  });
  assert.ok(events.includes("sync xhs"));
  const entry = docs["article-index"].find((it) => it.title === "xhs");
  assert.ok(entry, "带图帖子应转成公众号长文");
  const article = docs["article:" + entry.id];
  assert.match(article.markdown, /inkstream-img:pic/);
  assert.doesNotMatch(article.markdown, /https:\/\/media\.example\.test\/pic\.png/);
  const images = docs["article-images:" + entry.id];
  assert.equal(images.length, 1);
  assert.equal(images[0].id, "pic");
  assert.match(images[0].dataUrl, /^data:image\/png;base64,/);
  const row = log.find((it) => it.recordId === "xhs");
  assert.equal(row.status, "pushed");
  assert.match(row.reason, /已存草稿到微信公众号/);
  assert.deepEqual(row.destinations, [{ id: "wechat", outcome: "draft" }]);
  assert.equal(day.pushed, 2);
});
