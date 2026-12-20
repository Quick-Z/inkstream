import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import {
  CONTENT_PLAN_KEY, cleanContentPlan, clearContentPlan, compareReviews, loadContentPlan,
  planReminders, publicUrl, reminderStatus, saveContentItem
} from "../shared/content-plan.js";
import { initContentPlanAlarms } from "../shared/content-plan-alarms.js";
import { defaultReminder, localDay, localInput, readLocalInput, weekDays } from "../app/content-plan-calendar.js";
import { mountContentPlan } from "../app/content-plan.js";
import { hideToast } from "../app/delete-undo.js";
import { PUSH_HISTORY_KEY } from "../shared/push-history.js";
import { paintActionBadge } from "../shared/update-check.js";

const now = new Date(2026, 11, 20, 16, 0).getTime(); // 周日
const tick = () => new Promise((resolve) => setImmediate(resolve));
const base = { title: "冬日旅行", platform: "小红书", kind: "gallery", source: { kind: "photo", id: "p1" } };
const schedule = { ...base, id: "a", remindAt: now, done: false };
const review = { ...base, id: "r", publishedAt: now - 3600000, metrics: { h24: { views: 100, likes: 0 } } };
const plan = (schedules = [], reviews = []) => ({ version: 1, schedules, reviews });

function storage(t, data) {
  const values = data ? { [CONTENT_PLAN_KEY]: data } : {};
  const listeners = [];
  const change = async (key, newValue) => {
    const oldValue = values[key];
    if (newValue === undefined) delete values[key];
    else values[key] = structuredClone(newValue);
    await Promise.all(listeners.map((fn) => fn({ [key]: { newValue, oldValue } }, "local")));
  };
  globalThis.chrome = { storage: {
    local: {
      get: async (key) => key in values ? { [key]: structuredClone(values[key]) } : {},
      set: (patch) => Promise.all(Object.entries(patch).map(([key, value]) => change(key, value))),
      remove: (key) => change(key, undefined)
    },
    onChanged: { addListener: (listener) => listeners.push(listener) }
  } };
  t.after(() => { delete globalThis.chrome; });
  return values;
}

test("计划白名单剔除未知字段、重复编号、无效来源和危险链接，空值与 0 分开保存", () => {
  assert.equal(cleanContentPlan({ ...plan(), version: 2 }), null);
  assert.equal(cleanContentPlan({ version: 1, schedules: {} }), null);
  const data = cleanContentPlan(plan([
    schedule, { ...schedule, title: "重复" }, { ...schedule, id: "bad", done: "false" },
    { ...schedule, id: "bad2", remindAt: Infinity }, { ...schedule, id: "../unsafe" }, null
  ], [{ ...review, body: "不保留正文", url: "javascript:bad()", source: { kind: "photo", id: "p1&new=1" },
    metrics: { h24: { ...review.metrics.h24, saves: "0", comments: -1 }, d7: { views: 1.5 } } }]));
  assert.deepEqual(data.schedules, [schedule]);
  const [row] = data.reviews;
  assert.equal(row.url, "");
  assert.equal(row.source, null);
  assert.equal("body" in row, false);
  assert.deepEqual(row.metrics.h24, { views: 100, likes: 0, saves: null, comments: null });
  assert.deepEqual(row.metrics.d7, { views: null, likes: null, saves: null, comments: null });
  assert.deepEqual(cleanContentPlan(data), data);
  for (const input of ["data:text/html,test", "https://", "https://user:pw@example.org", "file:///private", "//x", "https://x\n.test"]) {
    assert.equal(publicUrl(input), "");
  }
  assert.equal(publicUrl(" https://例子.test/作品?a=1&b=2 "), "https://例子.test/作品?a=1&b=2");
});

test("周一开始，跨年和夏令时按本地日切换，拒绝不存在的时间，保留重复钟点", (t) => {
  const saved = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => { if (saved) process.env.TZ = saved; else delete process.env.TZ; });
  const week = weekDays(new Date(2027, 0, 3, 23, 59));
  assert.equal(week.length, 7);
  assert.equal(localInput(week[0]), "2026-12-28T00:00");
  assert.equal(localInput(week[6]), "2027-01-03T00:00");
  assert.equal(localInput(localDay(week[6], 1)), "2027-01-04T00:00");
  const spring = localDay(new Date(2026, 2, 8));
  assert.equal(localDay(spring, 1) - spring, 23 * 3600000);
  assert.equal(readLocalInput("2026-03-08T02:15"), null);
  assert.equal(readLocalInput("2026-02-30T02:15"), null);
  const second = Date.parse("2026-11-01T01:15:00-05:00");
  const beforeFallback = second - 30 * 60000;
  assert.equal(defaultReminder(localDay(beforeFallback), beforeFallback), second);
  assert.equal(readLocalInput(localInput(second), second), second);
});

test("24 小时和 7 天各自按平台、内容类型分组，均值只用该指标已填写的作品", () => {
  const { reviews } = cleanContentPlan(plan([], [review,
    { ...review, id: "r2", kind: "video", metrics: { h24: { views: 0 }, d7: { likes: 8 } } },
    { ...review, id: "r3", platform: "微博", metrics: { h24: { likes: 6 } } }
  ]));
  const [first, second] = compareReviews(reviews, "h24", "platform");
  assert.equal(first.count, 2);
  assert.equal(first.label, "小红书");
  assert.deepEqual(first.stats.views, { count: 2, average: 50 });
  assert.deepEqual(first.stats.likes, { count: 1, average: 0 });
  assert.deepEqual(second.stats.views, { count: 0, average: null });
  const [photos, videos] = compareReviews(reviews, "d7", "kind");
  assert.equal(photos.label, "gallery");
  assert.deepEqual(photos.stats.likes, { count: 0, average: null });
  assert.deepEqual(videos.stats.likes, { count: 1, average: 8 });
});

test("并发新增互不覆盖，过期窗口无法复活删除项，按来源清理保留手填项，错误不落盘", async (t) => {
  const values = storage(t);
  const remove = t.mock.method(globalThis.chrome.storage.local, "remove");
  await clearContentPlan("collect");
  assert.equal(remove.mock.callCount(), 0);
  await Promise.all([
    saveContentItem("schedules", null, schedule), saveContentItem("reviews", null, review),
    saveContentItem("reviews", null, { ...review, source: null })
  ]);
  const saved = await loadContentPlan();
  assert.equal(saved.reviews.length, 2);
  const [before] = saved.schedules;
  assert.ok(before.id && before.id !== schedule.id);
  await saveContentItem("schedules", before, { ...before, done: true });
  await assert.rejects(saveContentItem("schedules", before, null), /别处改动/);
  await clearContentPlan("photo");
  const remaining = await loadContentPlan();
  assert.equal(remaining.schedules.length, 0);
  assert.deepEqual(remaining.reviews.map((r) => r.source), [null]);
  await assert.rejects(saveContentItem("schedules", before, before), /别处改动/);
  await clearContentPlan();
  assert.equal(CONTENT_PLAN_KEY in values, false);
  values[CONTENT_PLAN_KEY] = { version: 99 };
  await assert.rejects(saveContentItem("schedules", null, schedule), /格式无法识别/);
  assert.deepEqual(values[CONTENT_PLAN_KEY], { version: 99 });
});

test("后台只排最近的一次，浏览器重开补计错过的提醒，处理后清除，不覆盖推送回执", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const upcoming = { ...schedule, id: "b", remindAt: now + 3600000 };
  const missed = { ...schedule, id: "c", remindAt: now - 60000 };
  const done = { ...missed, id: "d", done: true };
  const later = { ...schedule, id: "e", remindAt: now + 7200000 };
  const items = [missed, done, later, schedule, upcoming];
  assert.deepEqual(items.map((item) => reminderStatus(item)), ["missed", "done", "upcoming", "due", "upcoming"]);
  assert.deepEqual(planReminders(items), { due: [missed, schedule], next: upcoming.remindAt });
  const values = storage(t, plan(items));
  values["inkstream:job"] = { status: "error", finishedAt: now, platforms: [] };
  let alarm, wake, restart, badge = "", title = "墨川";
  const created = [];
  const api = globalThis.chrome;
  api.runtime = { getManifest: () => ({ action: { default_title: "墨川" } }),
    onStartup: { addListener: (fn) => { restart = fn; } }, onInstalled: { addListener() {} } };
  api.alarms = { get: async () => alarm, clear: async () => { alarm = null; },
    create: async (name, args) => { alarm = { name, scheduledTime: args.when }; created.push(args.when); },
    onAlarm: { addListener: (fn) => { wake = fn; } } };
  api.action = { getTitle: async () => title, setTitle: async (value) => { title = value.title; },
    setBadgeText: async ({ text }) => { badge = text; }, setBadgeBackgroundColor: async () => {} };
  await initContentPlanAlarms();
  assert.equal(badge, "!");
  assert.match(title, /2 项到期/);
  assert.ok(!title.includes(schedule.title));
  await wake({ name: "other" });
  await restart();
  assert.deepEqual(created, [upcoming.remindAt]);
  values["inkstream:job"].badgeSeen = true;
  await paintActionBadge();
  assert.equal(badge, "2");
  t.mock.timers.setTime(upcoming.remindAt);
  await wake(alarm);
  assert.equal(badge, "3");
  assert.deepEqual(created, [upcoming.remindAt, later.remindAt]);
  t.mock.timers.setTime(later.remindAt + 3600000);
  await restart();
  assert.equal(alarm, null);
  assert.equal(badge, "4");
  await clearContentPlan();
  assert.equal(badge, "");
  assert.equal(title, "墨川");
});

async function home(t, data) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const values = storage(t, data);
  const { window } = new JSDOM(readFileSync(new URL("../app/index.html", import.meta.url), "utf8"), {
    url: "https://local.test/app/index.html", pretendToBeVisual: true
  });
  Object.assign(globalThis, { window, document: window.document, Node: window.Node });
  t.after(() => { hideToast(); window.close(); });
  const $ = (selector) => document.querySelector(selector);
  const click = async (selector) => {
    const node = $(selector);
    assert.ok(node, selector);
    node.focus();
    node.click();
    await tick();
  };
  const fill = (name, value) => {
    const input = $(".plan-form").elements[name];
    input.value = value;
    input.dispatchEvent(new window.Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  };
  const updateSources = mountContentPlan($("#content-plan"), () => [
    { source: "local", entry: "long", id: "a1", title: "我的长文", updatedAt: now },
    { source: "local", entry: "photo", id: "p1", title: "冬日旅行", updatedAt: now },
    { source: "collect", entry: "video", contentKind: "video", id: "c1", title: "视频素材", updatedAt: now }
  ]);
  values[PUSH_HISTORY_KEY] = [{ id: "push", doc: base.source, platforms: [{ id: "wechat_photo", status: "done" }], finishedAt: now }];
  await click("#content-plan");
  return { $, click, fill, values, updateSources };
}

test("首页周日历能从推送、长文、图文、素材选择，跨周切日、编辑、处理、恢复、删除日程", async (t) => {
  const { $, click, fill, values, updateSources } = await home(t);
  assert.equal(document.querySelectorAll(".plan-week button").length, 7);
  await click('[data-act="next"]');
  await click('[data-act="day"][data-key="0"]');
  await click('[data-id="add"]');
  const fields = $(".plan-form").elements;
  assert.equal(fields.when.value, "2026-12-21T09:00");
  fill("source", "article:a1");
  assert.equal(fields.kind.value, "article");
  fill("source", "collect:c1");
  assert.equal(fields.kind.value, "video");
  fill("source", "history:photo:p1:公众号");
  assert.equal(fields.kind.value, "gallery");
  assert.equal(fields.title.value, "冬日旅行");
  assert.equal(fields.platform.value, "公众号");
  await click('[data-id="save"]');
  assert.ok($('a[href="photo.html?doc=p1"]'));
  assert.equal(values[CONTENT_PLAN_KEY].reviews.length, 0);
  await click('[data-act="today"]');
  assert.equal($(".plan-item"), null);
  await click('[data-act="next"]');
  await click('[data-act="edit"]');
  fill("source", "collect:c1");
  fill("when", "2026-12-10T10:00");
  await click('[data-id="save"]');
  assert.ok($('a[href="collect.html?id=c1"]'));
  assert.equal($("#content-plan span").textContent, "1 项到期");
  assert.match(document.title, /1 项到期/);
  await click('[data-act="today"]');
  await click('[data-act="due"]');
  assert.equal($(".plan-item .tag").textContent, "已错过");
  await click('[data-act="toggle"]');
  assert.equal($("#content-plan span").textContent, "");
  await click('[data-act="prev"]');
  assert.equal($(".plan-item .tag").textContent, "已处理");
  await click('[data-act="toggle"]');
  assert.equal($("#content-plan span").textContent, "1 项到期");
  updateSources([]);
  assert.match($(".plan-item-title").textContent, /关联内容不在列表中/);
  assert.equal($(".plan-item a"), null);
  await click('[data-act="edit"]');
  await click('[data-id="delete"]');
  assert.equal(document.activeElement.dataset.id, "cancel");
  await click('[data-id="ok"]');
  assert.equal(values[CONTENT_PLAN_KEY], undefined);
  await click('[data-id="close"]');
  assert.equal(document.activeElement.id, "content-plan");
});

test("复盘只手填实际发布时间，校验失败保留输入，保存和修改两期数据，删除日程不删复盘", async (t) => {
  const { $, click, fill, values } = await home(t, plan([schedule]));
  await click('[data-act="log"]');
  const fields = $(".plan-form").elements;
  assert.equal(fields.when.value, "");
  assert.equal(fields.source.value, "photo:p1");
  fill("when", "2026-12-21T12:00");
  await click('[data-id="save"]');
  assert.match($(".plan-error").textContent, /晚于现在/);
  fill("when", "2026-12-01T11:04");
  fill("url", "javascript:alert(1)");
  await click('[data-id="save"]');
  assert.match($(".plan-error").textContent, /公开链接/);
  assert.equal(fields.url.getAttribute("aria-describedby"), $(".plan-error").id);
  fill("url", "https://example.org/post?q=a&b=1");
  assert.equal(fields.url.hasAttribute("aria-invalid"), false);
  fill("h24-views", "0");
  fill("d7-likes", "-1");
  await click('[data-id="save"]');
  assert.match($(".plan-error").textContent, /非负整数/);
  assert.equal(fields["h24-views"].value, "0");
  fill("d7-likes", "1250");
  await click('[data-id="save"]');
  const first = values[CONTENT_PLAN_KEY].reviews[0];
  assert.equal(first.scheduleId, schedule.id);
  assert.equal(first.metrics.h24.views, 0);
  assert.equal(first.metrics.h24.likes, null);
  assert.equal(values[CONTENT_PLAN_KEY].schedules[0].done, false);
  assert.equal($('.plan-published a').href, "https://example.org/post?q=a&b=1");
  assert.match($('.plan-published a').rel, /noopener/);
  assert.equal($(".plan-values dd").textContent, "0");
  assert.match($(".plan-values").textContent, /无数据/);
  await click('[data-act="period"][data-key="d7"]');
  assert.match($(".plan-values").textContent, /1,250/);
  await click('[data-act="by"][data-key="kind"]');
  assert.match($(".plan-comparison tbody").textContent, /图文/);
  await click('[data-act="edit"]');
  fill("d7-likes", "0");
  fill("h24-views", "");
  fill("title", '<img src=x onerror="x">');
  await click('[data-id="save"]');
  assert.equal($(".plan-item-title img"), null);
  assert.match($(".plan-item-title").textContent, /<img/);
  const changed = values[CONTENT_PLAN_KEY].reviews[0];
  assert.equal(changed.id, first.id);
  assert.equal(changed.metrics.h24.views, null);
  assert.equal(changed.metrics.d7.likes, 0);
  await click('[data-act="group"][data-key="schedules"]');
  assert.equal($('[data-act="log"]').textContent, "编辑复盘");
  await click('[data-act="edit"]');
  await click('[data-id="delete"]');
  await click('[data-id="ok"]');
  assert.equal(values[CONTENT_PLAN_KEY].reviews.length, 1);
  assert.equal(values[CONTENT_PLAN_KEY].reviews[0].scheduleId, null);
});

test("手动填写可在读写失败后重试，取消未保存改动时要求确认", async (t) => {
  const { $, click, fill, values } = await home(t);
  await click('[data-id="add"]');
  fill("title", "旅行计划");
  fill("platform", "我的平台");
  await click('.plan-editor [data-id="cancel"]');
  assert.ok($(".discard-dialog"));
  await click('[data-id="keep"]');
  const local = globalThis.chrome.storage.local;
  const original = local.set;
  local.set = async () => { throw new Error("本地空间不足"); };
  await click('[data-id="save"]');
  assert.match($(".plan-error").textContent, /空间不足/);
  assert.equal($(".plan-form").elements.title.value, "旅行计划");
  local.set = original;
  await click('[data-id="save"]');
  assert.equal(values[CONTENT_PLAN_KEY].schedules[0].source, null);
  assert.equal($(".plan-item a"), null);
});

test("打开页面跨过提醒时间会更新到期和错过状态，其他窗口改动不会覆盖编辑中的表单", async (t) => {
  const { $, click, fill, values } = await home(t);
  const { window } = globalThis;
  const timers = [];
  t.mock.method(window, "setTimeout", (fn, delay) => { timers.push({ fn, delay }); return timers.length; });
  const local = globalThis.chrome.storage.local;
  const upcoming = { ...schedule, remindAt: now + 60000 };
  await local.set({ [CONTENT_PLAN_KEY]: plan([upcoming]) });
  await tick();
  assert.equal(timers.at(-1).delay, 60000);
  assert.equal($(".plan-item .tag").textContent, "未到期");
  t.mock.timers.setTime(upcoming.remindAt);
  timers.at(-1).fn();
  assert.equal($(".plan-item .tag").textContent, "已到期");
  assert.equal(timers.at(-1).delay, 60000);
  t.mock.timers.setTime(upcoming.remindAt + 60000);
  timers.at(-1).fn();
  assert.equal($(".plan-item .tag").textContent, "已错过");
  await click('[data-act="edit"]');
  fill("title", "当前正在编辑");
  await local.set({ [CONTENT_PLAN_KEY]: plan([{ ...upcoming, title: "另一窗口已保存" }]) });
  await tick();
  await click('[data-id="save"]');
  assert.match($(".plan-error").textContent, /别处改动/);
  assert.equal($(".plan-form").elements.title.value, "当前正在编辑");
  assert.equal(values[CONTENT_PLAN_KEY].schedules[0].title, "另一窗口已保存");
  await click('.plan-editor [data-id="cancel"]');
  await click('[data-id="discard"]');
  assert.match($(".plan-item-title").textContent, /另一窗口已保存/);
});
