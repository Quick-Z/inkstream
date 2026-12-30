import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { setupDom } from "./helpers/dom.js";
import {
  canRetryPlatform, isUncertain, platformOutcome, platformResultLabel, receiptFields, summarizeJob
} from "../shared/job.js";
import { entryCounts, historyEntry, PUSH_HISTORY_KEY, unverifiedTargets } from "../shared/push-history.js";
import { syncReceipt } from "../shared/batch-sync.js";

setupDom();
const { openPushHistory, renderLastPush } = await import("../app/push-history-ui.js");
const { isLoginFailure, platformStatusView, renderPushResult } = await import("../app/push-result.js");
const { createPushPanel } = await import("../app/push-panel.js");
const doc = { id: "d", kind: "photo", title: "海边散步" };
const lost = { id: "x", status: "error", message: "未收到发布回执，未自动重试，请到平台确认是否已经发布" };
const cover = { id: "wechat_video", status: "done", label: "已填入草稿", ...receiptFields({
  ok: true, clicked: ["保存"], detail: { saved: false, video: true, warning: "保存时出现提示：请设置封面" }
}) };
const job = { id: "push", doc, status: "done", finishedAt: 100, platforms: [
  { id: "xhs", status: "done", published: true },
  { id: "wechat_photo", status: "done", label: "已填入草稿" },
  { id: "instagram", status: "done", waiting: true },
  { id: "cnblogs", status: "done", waiting: true, saved: false, waitingStage: "editor" },
  cover, lost, { id: "facebook", status: "error", loginRequired: true },
  { id: "reddit", status: "queued", label: "排队中" }, { id: "zhihu", status: "error", label: "已停止" }
] };

function mockHistory(t, entries) {
  const original = globalThis.chrome;
  globalThis.chrome = { storage: { local: { get: async () => ({ [PUSH_HISTORY_KEY]: entries }) } } };
  t.after(() => { globalThis.chrome = original; });
}

test("回执、历史、批量逐平台区分已发布、草稿、待操作、待核实、失败和中止", () => {
  const entry = historyEntry(job);
  const live = summarizeJob(job);
  assert.deepEqual(live.counts, {
    done: 2, published: 1, drafts: 1, waiting: 2, needsInfo: 1, uncertain: 1,
    error: 1, stopped: 1, pending: 1, running: 0, total: 9
  });
  assert.deepEqual(entryCounts(entry), {
    ok: 2, published: 1, drafts: 1, waiting: 2, needsInfo: 1, uncertain: 1,
    failed: 1, cancelled: 1, notStarted: 1, running: 0, total: 9
  });
  assert.deepEqual(summarizeJob(entry), live);
  assert.equal(entry.platforms[4].saved, false);
  assert.equal(entry.platforms[4].needsInfo, true);
  assert.equal(entry.platforms[6].loginRequired, true);
  assert.equal(entry.platforms[7].label, "未开始");
  assert.deepEqual(job.platforms.filter(canRetryPlatform).map((p) => p.id), ["facebook", "reddit", "zhihu"]);
  const batch = syncReceipt(job.platforms.map((p) => p.id), entry.platforms);
  assert.ok(batch.published && batch.pushed && batch.needsInfo && batch.uncertain && batch.waiting && batch.pushFailed);
  assert.match(batch.reason, /已发布到小红书.*已存草稿到公众号贴图.*Instagram已填好.*待分享.*博客园.*待保存.*公众号视频需补封面.*X结果待核实.*已停止.*未开始.*Facebook失败/);
  assert.equal(batch.status, "sync-partial");
  for (const p of [lost, cover, { id: "youtube_video", status: "done", waiting: true, saved: true }]) {
    const result = syncReceipt([p.id], [p]);
    assert.equal(result.status, "waiting");
    assert.ok(!result.pushed && !result.published && !result.pushFailed);
    assert.equal(platformStatusView(p).cls, "waiting");
    const sum = summarizeJob({ ...job, platforms: [p] });
    assert.equal(sum.tone, "waiting");
    assert.equal(sum.badge.text, "!");
    assert.equal(sum.counts.done, 0);
  }
  assert.equal(syncReceipt(["x"], []).uncertain, true);
  assert.equal(summarizeJob({ ...job, status: "running" }).short, "推送中 8 / 9");
});

test("旧回执、空回执与明确失败分开，发布成功时不要求中间草稿", () => {
  assert.equal(platformOutcome({ id: "wechat_video", status: "done", warning: cover.warning }), "needsInfo");
  assert.equal(platformOutcome({ id: "juejin_pin", status: "done", published: true, saved: false }), "done");
  assert.equal(platformOutcome({ id: "xhs", status: "done", ...receiptFields({ ok: true }) }), "uncertain");
  assert.equal(platformOutcome({ id: "xhs", status: "done", waiting: true, published: true }), "waiting");
  assert.equal(platformOutcome({ id: "xhs", status: "error", message: "图片上传超时" }), "error");
  assert.equal(platformOutcome({ id: "xhs", status: "error", stage: "publish", message: "请求超时" }), "uncertain");
  assert.equal(platformOutcome({ status: "error", label: "已取消", aborted: true }), "stopped");
  assert.equal(platformOutcome({ status: "error", label: "已中断", message: "任务超时未继续" }), "pending");
  for (const p of [lost, { ...lost, interrupted: true, message: "已中断" }, { status: "unknown" },
    { status: "error", message: "点了发布，但页面没有反应" }, { status: "error", ...receiptFields({ timeout: true }) }]) {
    assert.ok(isUncertain(p));
    assert.equal(canRetryPlatform(p), false);
    assert.equal(isLoginFailure({ ...p, loginRequired: true }), false);
    assert.equal(platformResultLabel(p), "结果待核实");
  }
});

test("观猹只凭适配器的登录提示分组，不把找不到入口或图片文件名判成未登录", () => {
  const platform = { id: "watcha", status: "error" };
  assert.equal(isLoginFailure({ ...platform, message: "没找到观猹的发帖入口，可能没登录或页面改版了" }), false);
  assert.equal(isLoginFailure({ ...platform, message: "图片没传上去（token.png）" }), false);
  assert.equal(isLoginFailure({ ...platform, loginRequired: true }), true);
});

test("按文稿和平台取最近一次实际推送的结果，未开始或其他平台的回执不解除核实", () => {
  const history = [
    { ...job, id: "other", doc: { ...doc, kind: "article" }, platforms: [{ id: "x", status: "done" }] },
    { ...job, id: "later", platforms: [{ id: "x", status: "queued" }, { id: "facebook", status: "done" }] },
    historyEntry(job)
  ];
  assert.deepEqual(unverifiedTargets(doc, ["x", "facebook"], history), [{ id: "x", jobId: job.id }]);
  assert.deepEqual(unverifiedTargets(doc, ["x"], history, { ...job, finishedAt: 110, platforms: [{ id: "x", status: "done" }] }), []);
});

test("视频更换文件后，同一个草稿槽里的旧回执不用于新视频", () => {
  const video = { id: "video-draft", kind: "video", videoId: "file-a" };
  const history = [historyEntry({ ...job, doc: video, platforms: [{ ...lost, id: "wechat_video" }] })];
  assert.equal(unverifiedTargets(video, ["wechat_video"], history).length, 1);
  assert.deepEqual(unverifiedTargets({ ...video, videoId: "file-b" }, ["wechat_video"], history), []);
});

test("上次推送与历史详情沿用同一摘要，保留缺封面提示和去平台核对入口", async (t) => {
  mockHistory(t, [historyEntry(job)]);
  const last = document.createElement("div");
  await renderLastPush(last, doc.id);
  assert.ok(last.textContent.includes(summarizeJob(job).short));
  const dialog = openPushHistory({ docId: doc.id });
  await setImmediate();
  const list = document.querySelector(".push-history-plats");
  assert.match(list.textContent, /公众号视频需补封面.*请设置封面.*X结果待核实.*去平台核对/);
  assert.equal(list.querySelectorAll(".is-ok").length, 2);
  assert.equal(list.querySelectorAll(".is-error").length, 1);
  assert.equal(list.querySelector("a").href, "https://x.com/");
  document.querySelector('[data-id="close"]').click();
  await dialog;
});

test("等待用户处理时不显示全部成功的提示，旧标签不会将缺封面项染绿", () => {
  const list = document.createElement("ul"), box = document.createElement("div");
  list.innerHTML = '<li data-id="wechat_video" class="platform-item"></li>';
  renderPushResult({ ...job, platforms: [cover] }, { list, box });
  assert.ok(box.hidden);
  assert.match(list.querySelector(".platform-note.is-waiting").textContent, /请设置封面/);
  assert.equal(platformStatusView(cover).text, "需补封面");
  assert.equal(localStorage.getItem("inkstream:first-success-shown"), null);
});

test("常规重试、登录后重试都跳过待核实平台，只有勾选核实才允许手动重推", async (t) => {
  mockHistory(t, [historyEntry(job)]);
  globalThis.MutationObserver = globalThis.window.MutationObserver;
  t.mock.method(globalThis, "setInterval", () => 0);
  const list = document.createElement("ul");
  const box = document.createElement("div");
  box.id = "push-result";
  document.body.append(list, box);
  const calls = [];
  const panel = createPushPanel({
    page: "photo", platforms: job.platforms, state: {}, getDoc: () => doc, getSelected: () => ["x"], toast() {},
    els: { platformList: list, btnStartPush: document.createElement("button") },
    runPush: (opts) => calls.push({ ...opts, doc: panel.docMeta() })
  });
  panel.render(job);
  await panel.primary();
  assert.deepEqual(calls[0].only, ["facebook", "reddit", "zhihu"]);
  assert.equal(calls[0].retryOf, job.id);
  box.querySelector(".is-login button").click();
  assert.deepEqual(calls[1].only, ["facebook"]);
  box.querySelector(".is-waiting button:last-child").click();
  await setImmediate();
  assert.equal(document.querySelector('[data-id="repush"]').disabled, true);
  document.querySelector('[data-id="cancel"]').click();
  await setImmediate();
  assert.equal(calls.length, 2);
  panel.reset(); // 超出面板展示期后，再次开始仍要看历史
  const result = panel.primary();
  await setImmediate();
  document.querySelector('.push-verify-check input').click();
  document.querySelector('[data-id="repush"]').click();
  await result;
  assert.deepEqual(calls[2].only, ["x"]);
  assert.deepEqual(calls[2].doc.verified, { x: job.id });
  assert.equal(panel.docMeta().verified, undefined);
  assert.notEqual(panel.docMeta().requestId, calls[2].doc.requestId);
});
