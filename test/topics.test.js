import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupDom } from "./helpers/dom.js";
import { saveAIConfig } from "../app/ai-config.js";

setupDom();
const { window } = globalThis;
const now = Date.parse("2026-12-29T12:00:00Z");
const config = {
  provider: "custom",
  baseUrl: "https://ai.example.invalid/v1",
  model: "sample",
  apiKey: "fake-secret-for-test"
};
const pitch = {
  title: "摄影用什么光？",
  reader: "入门摄影师",
  angle: "比较阴天与晴天的光线",
  format: "图文",
  verify: "同一机位拍两组",
  delta: "增加实拍样片"
};
const file = (name) => readFileSync(new URL("../app/" + name, import.meta.url), "utf8");
const answer = (rows) => Response.json({ choices: [{ message: { content: JSON.stringify({ ideas: rows }) } }] });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const $ = (sel) => document.querySelector(sel);
const field = (name) => document.forms[0].elements.namedItem(name);
function input(name, value) {
  const el = field(name);
  if (typeof value === "boolean") el.checked = value;
  else el.value = value;
  el.dispatchEvent(new window.Event("input", { bubbles: true }));
}
const run = async () => {
  $("form button[type=submit]").click();
  await tick();
};
const result = () => $("output").textContent;
async function setup(
  t,
  { cutoff = now, respond = () => answer([pitch]), allow = async () => true, storage = async () => ({}) } = {}
) {
  localStorage.clear();
  saveAIConfig(config);
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    sent.push({ url, init });
    return respond(url, init);
  });
  globalThis.chrome = { permissions: { contains: allow, request: allow }, storage: { local: { get: storage } } };
  const home = new window.DOMParser().parseFromString(file("index.html"), "text/html");
  const link = [...home.links].find((a) => a.textContent.includes("AI 选题"));
  assert.ok(link, "首页可以打开 AI 选题");
  document.documentElement.innerHTML = file(link.getAttribute("href"));
  const { mountTopics } = await import("../app/topics.js");
  const dispose = mountTopics({ now: typeof cutoff === "function" ? cutoff : () => cutoff });
  t.after(() => {
    dispose();
    delete globalThis.chrome;
  });
  input("mode", "A");
  input("direction", "摄影");
  return sent;
}

test("A · 首页进入，明确写作 AI 发送范围后，按方向取得一条待验证的提案", async (t) => {
  await setup(t);
  assert.match($("form").textContent, /ai.example.invalid/);
  await run();
  for (const text of [pitch.title, pitch.reader, pitch.angle, pitch.verify, "图文", "未使用"])
    assert.ok(result().includes(text), text);
});

test("T12 · 停止和改方向后，迟到的成功不覆盖重试结果", async (t) => {
  const pending = Promise.withResolvers();
  const sent = await setup(t, {
    respond: (url, { body }) => (body.includes("摄影") ? pending.promise : answer([{ ...pitch, title: "编程入门？" }]))
  });
  await run();
  $("#stop").click();
  assert.match($("[role=status]").textContent, /已停止/);
  assert.equal(sent[0].init.signal.aborted, true);
  input("direction", "编程");
  await run();
  pending.resolve(answer([pitch]));
  await tick();
  assert.match(result(), /编程入门/);
  assert.doesNotMatch(result(), /摄影用什么/);
});

const status = () => $("[role=status]").textContent;
test("T12 · AI 配置变化或未授权时不能发送，输入保留", async (t) => {
  const sent = await setup(t, { allow: async () => false });
  saveAIConfig({ ...config, baseUrl: "https://changed.example.org/v1" });
  await run();
  assert.match(status(), /重新确认/);
  await run();
  assert.match(status(), /授权/);
  assert.equal(field("direction").value, "摄影");
  assert.deepEqual(sent, []);
});

test("T11 · 过滤冒充亲历、虚构热度、注入链接和无效回包，区分没有候选", async (t) => {
  let rows = [
    { ...pitch, title: "我实测了摄影助手，效率提升了90%" },
    { ...pitch, verify: "https://missing.invalid/a" },
    { ...pitch, reader: config.apiKey }
  ];
  await setup(t, { respond: () => answer(rows) });
  await run();
  assert.equal(result(), "");
  assert.match(status(), /无效|核实/);
  rows = [];
  await run();
  assert.match(status(), /暂无合适/);
});

test("方向必填，遵循本次上限且不展示重复建议", async (t) => {
  const sent = await setup(t, {
    respond: () => answer([pitch, pitch, { ...pitch, title: "摄影入门？" }, { ...pitch, title: "摄影光圈？" }])
  });
  input("direction", "");
  await run();
  assert.equal(sent.length, 0);
  input("direction", "摄影");
  input("limit", "2");
  await run();
  assert.deepEqual(
    [...document.querySelectorAll("output h2")].map((n) => n.textContent),
    [pitch.title, "摄影入门？"]
  );
});

import { CONTENT_PLAN_KEY } from "../shared/content-plan.js";
function review(id, title, views, fields = {}) {
  return {
    id,
    title,
    kind: "article",
    platform: "掘金",
    publishedAt: now - 9 * 86400000,
    metrics: { h24: { views }, d7: { views: 900 } },
    ...fields
  };
}
const old = review("r1", "摄影构图", 50, {
  url: "https://photo.example.org/a",
  source: { kind: "collect", id: "private" }
});
const stored = (reviews) => async (key) => {
  assert.equal(key, CONTENT_PLAN_KEY);
  return { [key]: { version: 1, reviews, schedules: [] }, private: "仅收藏，不能发送" };
};
const historyPitch = { ...pitch, history: ["H1"] };
test("T01 T03 T05 · 从手填复盘续写，不填方向，依据仅用公开标题，不沿素材读取现稿", async (t) => {
  const sent = await setup(t, { storage: stored([old]), respond: () => answer([historyPitch]) });
  input("mode", "C");
  input("direction", "");
  await run();
  assert.match(result(), /摄影构图/);
  assert.match(result(), /仅.*标题/);
  assert.match(result(), /增加实拍样片/);
  assert.equal($("output a").href, old.url);
  const body = sent[0].init.body;
  assert.match(body, /摄影构图/);
  assert.doesNotMatch(body, /photo.example|private|仅收藏|r1/);
});

test("T02 T10 · 没有发布记录与本地读取失败分别指引补记和重试，均不请求模型", async (t) => {
  let missing = true;
  const sent = await setup(t, {
    storage: async () => {
      if (missing) return {};
      throw new Error("read");
    }
  });
  input("mode", "C");
  await run();
  assert.match(status(), /补记/);
  missing = false;
  await run();
  assert.match(status(), /读取.*重试/);
  assert.deepEqual(sent, []);
});

test("T04 T09 T11 · 不返回离题、照抄标题、伪造作品或无增量的续写", async (t) => {
  let rows = [
    { ...historyPitch, title: "分布式编程？", angle: "代码示例" },
    { ...historyPitch, title: "摄影构图！" },
    { ...historyPitch, history: ["H8"] },
    { ...historyPitch, delta: "" }
  ];
  await setup(t, { storage: stored([old]), respond: () => answer(rows) });
  input("mode", "C");
  await run();
  assert.equal(result(), "");
  rows = [{ ...historyPitch, title: "摄影怎么测光？" }];
  await run();
  assert.match(result(), /怎么测光/);
});

const newsPitch = { ...pitch, sources: ["S1"] };
const story = {
  title: "Show HN: 摄影曝光记录",
  url: "https://example.org/photo",
  objectID: "5100",
  created_at: "2026-12-28T23:30:00Z"
};
const feed = (hits) => Response.json({ hits, nbHits: hits.length, exhaustiveNbHits: true });
const isHN = (url) => String(url).startsWith("https://hn.algolia.com/");
test("T02 · 无历史也可检索，依据可回查且公开搜索不带历史、写作密钥", async (t) => {
  const sent = await setup(t, {
    storage: () => assert.fail("不应读取历史"),
    respond: (url) => (isHN(url) ? feed([story]) : answer([newsPitch]))
  });
  input("mode", "B");
  assert.match($("#scope").textContent, /hn.algolia.com/);
  await run();
  assert.match(result(), /近期动态/);
  assert.match(result(), /摄影曝光记录/);
  assert.match(result(), /2026/);
  assert.equal($("output a").href, story.url);
  assert.ok(new URL(sent[0].url).searchParams.get("query").includes("摄影"));
  assert.doesNotMatch(JSON.stringify(sent[0]), /fake-secret|Authorization/);
});

test("T09 T10 T11 · 丢弃越界及日期不明资料、未知引用，区分无结果与检索失败", async (t) => {
  let hits = [
    { ...story, created_at: "" },
    { ...story, created_at: "2023-01-01" },
    { ...story, created_at: "2035-01-01" }
  ];
  await setup(t, {
    respond: (url) => (!isHN(url) ? answer([{ ...newsPitch, sources: ["S99"] }]) : hits ? feed(hits) : Response.error())
  });
  input("mode", "B");
  await run();
  assert.match(status(), /暂无合适/);
  hits = [story];
  await run();
  assert.equal(result(), "");
  assert.match(status(), /核实/);
  hits = null;
  await run();
  assert.match(status(), /检索.*失败/);
});

test("定向检索可用 Tavily 查中文新闻，检索密钥与写作 AI 隔离，只保留可核实的新事件", async (t) => {
  const record = {
    title: "摄影大赛报名开放",
    url: "https://example.org/new",
    published_date: "Tue, 29 Dec 2026 01:00:00 GMT",
    content: "2026年12月28日宣布开放摄影大赛报名。"
  };
  const sent = await setup(t, {
    respond: (url) =>
      String(url).includes("tavily")
        ? Response.json({
            results: [
              { ...record, title: "回顾旧闻", content: "2025年11月20日宣布", url: "https://example.org/old" },
              record
            ]
          })
        : answer([newsPitch])
  });
  input("mode", "B");
  input("provider", "news");
  input("searchKey", "tvly-temporary");
  await run();
  assert.match(result(), /摄影大赛报名开放/);
  assert.match(result(), /2026-12-28/);
  assert.equal($("output a").href, record.url);
  assert.equal(sent[0].init.headers.Authorization, "Bearer tvly-temporary");
  assert.doesNotMatch(JSON.stringify(sent.slice(1)), /tvly-temporary|回顾旧闻/);
});

test("T06 · 本机展开同平台同类型表现，空缺与零分开，24 小时和 7 天不混用", async (t) => {
  const sent = await setup(t, {
    storage: stored([
      review("r1", "摄影一", 0),
      review("r2", "摄影二", 100),
      review("r3", "摄影三", null),
      review("r4", "其他", 6000, { platform: "知乎" }),
      review("r5", "其他", 3000, { kind: "video" })
    ]),
    respond: () => answer([historyPitch])
  });
  input("mode", "C");
  await run();
  assert.match(result(), /24 小时.*阅读.*均值 50 · 2 篇/);
  assert.match(result(), /7 天.*阅读.*均值 900 · 3 篇/);
  assert.match(result(), /摄影三.*未填/);
  assert.doesNotMatch(JSON.stringify(sent), /6000|3000|900/);
});

test("T06 · 开启表现参考才给模型可比提示，同稿跨站只算一个主题，极值移除后结论反转", async (t) => {
  const source = { kind: "article", id: "a1" };
  const sent = await setup(t, {
    storage: stored([
      review("r1", "摄影一", 1200, { source }),
      review("r2", "摄影二", 10),
      review("r3", "摄影三", 0, { platform: "知乎", source }),
      review("r4", "摄影二", 60),
      review("r5", "摄影五", 80)
    ]),
    respond: () => answer([{ ...pitch, history: ["H1", "H2", "H3"] }])
  });
  input("mode", "C");
  input("performance", true);
  await run();
  assert.match(result(), /关联 2 篇作品/);
  assert.match(result(), /受单篇影响/);
  assert.match(sent[0].init.body, /同组/);
  assert.doesNotMatch(JSON.parse(sent[0].init.body).messages.at(-1).content, /1200/);
});

test("T07 · 旧闻转载不入选，同一事件合并保留来源，另一个进展可单独推荐", async (t) => {
  const update = { ...story, title: "摄影录音功能开放", url: "https://sample.example/audio", objectID: "5500" };
  const hits = [
    { ...story, title: "摄影旧教程 (2019)", url: "https://example.org/2019/repost" },
    story,
    { ...story, url: "https://mirror.example/1", objectID: "5101" },
    update
  ];
  await setup(t, {
    respond: (url) =>
      isHN(url)
        ? feed(hits)
        : answer([
            newsPitch,
            { ...newsPitch, title: "摄影第二种？" },
            { ...newsPitch, sources: ["S2"], title: "摄影录音怎么用？" }
          ])
  });
  input("mode", "B");
  await run();
  assert.doesNotMatch(result(), /旧教程|第二种/);
  assert.deepEqual(
    [...document.querySelectorAll("output a")].filter((a) => a.textContent.includes("原始来源")).map((a) => a.href),
    [story.url, hits[2].url, update.url]
  );
});

test("T08 · 仅同一讨论两个等长时段评论量可比时才显示升温，缺失不能算 0", async (t) => {
  const early = { ...story, created_at: "2026-12-26T12:00:00Z" };
  let counts = [5, 12];
  await setup(t, {
    respond: (url) => {
      if (!isHN(url)) return answer([newsPitch]);
      const tags = new URL(url).searchParams.get("tags");
      if (tags === "story") return feed([early]);
      return Response.json({ hits: [], exhaustiveNbHits: true, nbHits: counts.shift() });
    }
  });
  input("mode", "B");
  input("trend", true);
  await run();
  assert.match(result(), /热度上升.*36 小时.*5.*12/);
  counts = [undefined, 15];
  await run();
  assert.doesNotMatch(result(), /热度上升/);
  assert.match(result(), /近期动态/);
});

test("D · 指定方向结合复盘与检索，历史只到写作端，可明确不关联旧作", async (t) => {
  let proposal = { ...historyPitch, ...newsPitch };
  const sent = await setup(t, {
    storage: stored([old]),
    respond: (url) => (isHN(url) ? feed([story]) : answer([proposal]))
  });
  input("mode", "D");
  await run();
  assert.match(result(), /摄影构图/);
  assert.match(result(), /摄影曝光记录/);
  assert.doesNotMatch(decodeURIComponent(JSON.stringify(sent[0])), /摄影构图/);
  proposal = newsPitch;
  await run();
  assert.match(result(), /无直接关联/);
  assert.doesNotMatch(result(), /摄影构图/);
});

test("T10 · 组合模式单路失败只用另一条，取消后不回填，双路失败保留输入", async (t) => {
  let hasHistory = true,
    online = false;
  await setup(t, {
    storage: async (key) => {
      if (!hasHistory) throw new Error("read");
      return stored([old])(key);
    },
    respond: (url) =>
      isHN(url) ? (online ? feed([story]) : Response.error()) : answer([hasHistory ? historyPitch : newsPitch])
  });
  input("mode", "D");
  await run();
  assert.match(status(), /部分完成.*检索/);
  assert.match(result(), /摄影构图/);
  online = true;
  hasHistory = false;
  await run();
  assert.match(status(), /部分完成.*复盘/);
  assert.match(result(), /近期动态/);
  online = false;
  await run();
  assert.match(status(), /失败/);
  assert.equal(result(), "");
  assert.equal(field("direction").value, "摄影");
});

test("实验截止时只发布了 48 小时的复盘不使用 7 天指标或未来作品", async (t) => {
  const sent = await setup(t, {
    storage: stored([
      review("ok", "摄影", 58, { publishedAt: now - 48 * 3600000 }),
      review("future", "明天的文章", 2, { publishedAt: now + 10000 })
    ]),
    respond: () => answer([historyPitch])
  });
  input("mode", "C");
  input("performance", true);
  await run();
  assert.doesNotMatch(result(), /900|明天的文章/);
  assert.doesNotMatch(sent[0].init.body, /明天的文章/);
});

function experimentReply(url, { body }) {
  if (isHN(url)) return feed([story]);
  const { releases, sources } = JSON.parse(JSON.parse(body).messages.at(-1).content);
  return answer([
    {
      ...pitch,
      title: "摄影" + (releases.length ? "旧作" : "灵感") + (sources.length ? "新进展" : "思路") + "？",
      history: releases.map((h) => h.key),
      sources: sources.map((s) => s.key)
    }
  ]);
}
test("同一入口重放 A–D，共享相同截止、作品和检索证据，逐组保留结果与费用口径", async (t) => {
  const sent = await setup(t, { storage: stored([old]), respond: experimentReply });
  input("mode", "experiment");
  await run();
  const tasks = sent
    .filter((r) => !isHN(r.url))
    .map((r) => JSON.parse(JSON.parse(r.init.body).messages.at(-1).content));
  assert.deepEqual(
    tasks.map((r) => [r.releases.length, r.sources.length]),
    [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1]
    ]
  );
  assert.deepEqual(tasks[1].sources, tasks[3].sources);
  assert.deepEqual(tasks[2].releases, tasks[3].releases);
  assert.match(result(), /摄影旧作新进展/);
  assert.match(result(), /摄影灵感思路/);
  assert.match(result(), /费用未知/);
  assert.match(result(), /复用检索/);
  assert.match(result(), /sample/);
});

test("实验失败与空组不丢失，固定输入可离线重放；汇总不含题目、查询、链接、凭据", async (t) => {
  let offline = false;
  const sent = await setup(t, {
    storage: stored([old]),
    respond: (url, init) => {
      if (offline) throw new Error();
      if (!isHN(url)) {
        const { sources, releases } = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
        if (!sources.length) return releases.length ? answer([]) : Response.error();
      }
      return experimentReply(url, init);
    }
  });
  input("mode", "experiment");
  await run();
  const before = result();
  assert.match(before, /A 组 · 请求失败/);
  assert.match(before, /C 组 · 暂无合适/);
  const n = sent.length;
  offline = true;
  $("#replay").click();
  assert.equal(sent.length, n);
  assert.match(status(), /重放/);
  assert.match(result(), /摄影旧作新进展/);
  const summary = JSON.parse($("#aggregate").textContent);
  assert.doesNotMatch(JSON.stringify(summary), /摄影|fake-secret|https?:/);
  assert.equal(summary.runs[0].arms.length, 4);
});

test("盲测 · 同一轮先选左右，再核对依据并逐条采纳，随机换位仍记在 D 组", async (t) => {
  await setup(t, { storage: stored([old]), respond: experimentReply });
  input("mode", "experiment");
  input("sample", "作者甲 / 技术创作");
  input("stopRule", "5 轮");
  input("minimum", "10");
  for (const side of [0.2, 0.8]) {
    const shuffle = t.mock.method(Math, "random", () => side);
    await run();
    const blind = $("#blind");
    assert.doesNotMatch(blind.textContent, /B 组|D 组|摄影构图|Hacker News|旧作 ·/);
    const titles = [...blind.querySelectorAll("h2")].map((h) => h.textContent);
    assert.equal(titles.length, 2);
    const d = titles.findIndex((title) => title.includes("摄影旧作"));
    assert.ok(d >= 0);
    blind.querySelectorAll("button")[d].click();
    assert.match(blind.textContent, /摄影构图/);
    blind.querySelector("select").value = "yes";
    blind.querySelector("select").dispatchEvent(new window.Event("change", { bubbles: true }));
    shuffle.mock.restore();
  }
  const report = JSON.parse($("#aggregate").textContent);
  assert.equal(report.pairs.DB.first, 2);
  assert.equal(report.adoption.accepted, 2);
  assert.doesNotMatch(JSON.stringify(report), /作者甲/);
});

test("盲测 · 平局和都不写计入，缺评与失败单列，不用盲选代替采纳或发布", async (t) => {
  let fail = false;
  await setup(t, {
    storage: stored([old]),
    respond: (url, init) => (fail ? Response.error() : experimentReply(url, init))
  });
  input("mode", "experiment");
  for (const choice of ["旧作", "灵感", "平局", "都不写", null, "失败"]) {
    fail = choice === "失败";
    await run();
    if (!choice || fail) continue;
    const sides = [...$("#blind").querySelectorAll("h2")];
    const buttons = [...$("#blind").querySelectorAll("button")];
    (
      buttons[sides.findIndex((h) => h.textContent.includes(choice))] || buttons.find((b) => b.textContent === choice)
    ).click();
  }
  const stats = JSON.parse($("#aggregate").textContent);
  assert.deepEqual(stats.pairs.DB, {
    first: 1,
    second: 1,
    tie: 1,
    neither: 1,
    valid: 4,
    missing: 1,
    unavailable: 1,
    rate: 0.25
  });
  assert.equal(stats.pairs.CA.missing, 5);
  assert.equal(stats.adoption.rate, null);
  assert.match(result(), /25%/);
});

test("旧报道的网址带英文月份时，即便刚转载也不作为本次新闻", async (t) => {
  const earlier = { ...story, url: "https://example.org/2026/Dec/24/report/", title: "摄影旧活动" };
  await setup(t, { respond: (url) => (isHN(url) ? feed([earlier, story]) : answer([newsPitch])) });
  input("mode", "B");
  await run();
  assert.match(result(), /摄影曝光记录/);
  assert.doesNotMatch(result(), /旧活动/);
});

test("T11 · 真实引用也不允许模型在建议中杜撰用户数或已发布结论", async (t) => {
  await setup(t, {
    respond: (url) => (isHN(url) ? feed([story]) : answer([{ ...newsPitch, angle: "摄影小组已经有 7000 名用户" }]))
  });
  input("mode", "B");
  await run();
  assert.doesNotMatch(result(), /7000/);
});

test("发布路径的空状态可去复盘，切换路径与改方向不沿用旧状态或过期结果", async (t) => {
  await setup(t);
  input("mode", "C");
  await run();
  assert.ok($('a[href="index.html#reviews"]'));
  input("mode", "B");
  assert.doesNotMatch(status(), /补记/);
  assert.match(field("direction").placeholder, /例如/);
});

test("T12 · 检索期间撤销权限时不能发送复盘或再次调用 AI", async (t) => {
  let allowed = true;
  const sent = await setup(t, {
    allow: async () => allowed,
    storage: stored([old]),
    respond: (url) => {
      if (isHN(url)) {
        allowed = false;
        return feed([story]);
      }
      return answer([{ ...historyPitch, ...newsPitch }]);
    }
  });
  input("mode", "D");
  await run();
  assert.equal(sent.filter((r) => !isHN(r.url)).length, 0);
  assert.match(status(), /授权/);
});

test("SQLite · 离线复现实测四组，匿名记录能复核方向与依据数量，区分检索调用和模型调用", async (t) => {
  const sample = JSON.parse(readFileSync(new URL("./fixtures/topics-replay.json", import.meta.url)));
  const cutoff = Date.parse(sample.cutoff);
  const mock = sample.published.map((title, i) =>
    review("test" + i, title, null, { publishedAt: cutoff - (10 + i) * 86400000, platform: "开发者社区", metrics: {} })
  );
  await setup(t, {
    cutoff,
    storage: stored(mock),
    respond: (url, init) => {
      if (isHN(url)) return feed(sample.hits);
      const data = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
      const group = data.releases.length ? (data.sources.length ? "D" : "C") : data.sources.length ? "B" : "A";
      return answer(sample.arms.find((r) => r.arm === group).reply.ideas);
    }
  });
  input("direction", sample.direction);
  input("limit", String(sample.limit));
  input("mode", "experiment");
  await run();
  const [report] = JSON.parse($("#aggregate").textContent).runs;
  assert.equal(report.searchCalls, 1);
  assert.deepEqual(
    report.arms.map((arm) => [arm.count, arm.matched, arm.cited, arm.associated]),
    [
      [1, 1, 0, 0],
      [1, 1, 1, 0],
      [1, 1, 0, 1],
      [1, 1, 1, 1]
    ]
  );
  assert.match(result(), /本地账本/);
  assert.doesNotMatch(result(), /dbshare|旧作中没有 SQLite/);
});

test("未揭晓前可明确跳过评审，区分拒答、缺评、跳过和已选择都不写", async (t) => {
  await setup(t, { storage: stored([old]), respond: experimentReply });
  input("mode", "experiment");
  await run();
  const skip = [...$("#blind").querySelectorAll("button")].find((el) => el.textContent === "跳过本对");
  assert.ok(skip);
  skip.click();
  const report = JSON.parse($("#aggregate").textContent);
  assert.equal(report.pairs.DB.valid, 0);
  assert.equal(report.pairs.DB.missing, 0);
  assert.equal(report.skipped.DB, 1);
  assert.equal(report.pairs.CA.missing, 1);
});

test("组合提案解释时效和作者关联，讨论可直接核对，不能把社区新帖当成发布公告", async (t) => {
  await setup(t, {
    storage: stored([old]),
    respond: (url) => (isHN(url) ? feed([story]) : answer([{ ...historyPitch, ...newsPitch }]))
  });
  input("mode", "D");
  await run();
  assert.match(result(), /为什么现在写.*新讨论/);
  assert.match(result(), /从《摄影构图》延伸/);
  assert.ok($('a[href="https://news.ycombinator.com/item?id=5100"]'));
});

test("盲测中更改输入后仍能离线复查上一轮，不会再次发送私有数据", async (t) => {
  const sent = await setup(t, { storage: stored([old]), respond: experimentReply });
  input("mode", "experiment");
  await run();
  const before = sent.length;
  input("direction", "离线笔记");
  assert.equal(result(), "");
  $("#recall").click();
  assert.match(status(), /离线重放/);
  assert.match(result(), /摄影灵感/);
  assert.equal(sent.length, before);
});

test("主盲测投票前报告不可见，主动跳过后才揭晓；不接受已看过的结果作为辅助盲选", async (t) => {
  await setup(t, { storage: stored([old]), respond: experimentReply });
  input("mode", "experiment");
  await run();
  const report = [...document.querySelectorAll("output > details")].find((d) => d.textContent.includes("四组结果"));
  assert.equal(report.hidden, true);
  [...$("#blind").querySelectorAll("button")].find((b) => b.textContent === "跳过本对").click();
  assert.equal(report.hidden, false);
  report.open = true;
  report.dispatchEvent(new window.Event("toggle"));
  [...document.querySelectorAll("output button")].find((b) => b.textContent === "辅助 1").click();
  assert.match($("#blind").textContent, /已揭晓/);
});

test("T04 · 历史标题全为其他领域且没有内容关联时，组合提案不强加旧作关系", async (t) => {
  const reviews = [review("r1", "自研脚本的编程入门", 1)];
  await setup(t, {
    storage: stored(reviews),
    respond: (url) => (isHN(url) ? feed([story]) : answer([{ ...historyPitch, ...newsPitch }]))
  });
  input("mode", "D");
  await run();
  assert.match(result(), /无直接关联/);
  assert.doesNotMatch(result(), /自研脚本/);
  assert.match(result(), /摄影用什么光/);
});

test("切换模式后停掉旧请求，过期错误不会显示或泄露凭据", async (t) => {
  const pending = Promise.withResolvers();
  const sent = await setup(t, { respond: () => pending.promise });
  await run();
  input("mode", "B");
  pending.reject(new Error(config.apiKey));
  await tick();
  assert.equal(sent[0].init.signal.aborted, true);
  assert.doesNotMatch(document.body.textContent, /fake-secret|请求失败/);
  input("mode", "C");
  await run();
  assert.doesNotMatch(document.body.textContent, /fake-secret/);
  assert.notEqual($("form").method, "get", "脚本未挂载时表单也不会把检索密钥和方向写入网址");
});

test("推荐依据可通过墨川共用选择控件切换到定向搜索，范围随操作更新", async (t) => {
  await setup(t);
  const trigger = [...document.querySelectorAll('button[aria-haspopup="listbox"]')].find((node) =>
    node.getAttribute("aria-label")?.includes("推荐依据")
  );
  assert.ok(trigger);
  trigger.click();
  const option = [...document.querySelectorAll("[role=option]")].find((node) => node.textContent === "搜索近期热点");
  option.click();
  assert.match($("#scope").textContent, /hn.algolia.com/);
});

test("盲选在并排与单列时均可按方案编号定位，投票按钮与提案对应", async (t) => {
  await setup(t, { storage: stored([old]), respond: experimentReply });
  input("mode", "experiment");
  await run();
  for (const name of ["方案一", "方案二"]) {
    assert.ok($("#blind").querySelector('[aria-label="' + name + '"]'));
    assert.ok([...$("#blind").querySelectorAll("button")].find((b) => b.textContent === "选" + name));
  }
  assert.doesNotMatch($("#blind").textContent, /左侧|右侧/);
});

test("两组可见文案完全相同只展示一次，归到不可评，不强迫用户选择", async (t) => {
  await setup(t, {
    storage: stored([old]),
    respond: (url, init) => {
      if (isHN(url)) return feed([story]);
      const data = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
      return answer([
        { ...pitch, history: data.releases.length ? ["H1"] : [], sources: data.sources.length ? ["S1"] : [] }
      ]);
    }
  });
  input("mode", "experiment");
  await run();
  assert.match($("#blind").textContent, /相同/);
  assert.equal($("#blind").querySelectorAll("article").length, 1);
  assert.equal($("#blind").querySelector("button"), null);
  assert.equal(JSON.parse($("#aggregate").textContent).pairs.DB.unavailable, 1);
});

test("页面打开多日后，以本次发起时间为检索截止，重试不误用上一轮动态", async (t) => {
  let clock = now;
  await setup(t, { cutoff: () => clock, respond: (url) => (isHN(url) ? feed([story]) : answer([newsPitch])) });
  input("mode", "B");
  await run();
  assert.match(result(), /近期动态/);
  clock += 4 * 86400000;
  await run();
  assert.match(status(), /暂无合适/);
  assert.equal(result(), "");
});
