import test from "node:test";
import assert from "node:assert/strict";
import { runBatch } from "./batch-fixture.js";
import { FEEDS } from "../shared/feed-scan.js";

const pages = {
  facebook: '<article><a href="/demo/posts/pfbidDemo"><time>昨天</time></a><div data-ad-preview="message">旅行</div></article>',
  pinterest: '<a href="/pin/123456789012345678/"><img alt="旅行"></a>',
  threads: '<article><a href="/@demo/post/Abc_9"><time>昨天</time></a><span dir="auto">旅行</span></article>',
  douyin: '<div class="discover-video-card-item"><div href="/video/7719097071722106122">旅行</div></div>',
  kuaishou: '<div class="video-card"><a href="/short-video/3xC_9"><h5>旅行</h5></a></div>'
};
const keys = ["pfbidDemo", "123456789012345678", "Abc_9", "7719097071722106122", "3xC_9"];
const disabled = { xhs: { enabled: false }, x: { enabled: false }, instagram: { enabled: false } };

test("小红书提示设备超限后，继续从尚未渲染链接的 Instagram 首页采集", async (t) => {
  const edges = [{ node: { explore_story: { media: { code: "New_1", media_type: 1 } } } }];
  const timeline = { data: { xdt_api__v1__feed__timeline__connection: { edges } } };
  const { events, day, log } = await runBatch(t, {
    xhs: '<div class="reds-modal-open login-modal">电脑设备登录超限，请重新登录</div>',
    instagram: `<main></main><script type="application/json">${JSON.stringify(timeline)}</script>`
  }, {
    platforms: { xhs: { daily: 1 }, x: { enabled: false }, instagram: { daily: 1 } }
  });
  assert.deepEqual(events.filter(([step]) => step === "collect"), [["collect", "https://www.instagram.com/p/New_1/"]]);
  assert.deepEqual(day.counts, { instagram: 1 });
  assert.match(log.find((entry) => entry.platform === "xhs").reason, /电脑设备登录超限/);
  assert.equal(log.find((entry) => entry.platform === "instagram").status, "saved");
});

for (const keyword of ["", "旅行 & 风景"]) {
  test(`只开启新增五个平台，按${keyword ? "关键词" : "首页"}采到各自额度`, async (t) => {
    const platforms = { ...disabled };
    for (const id of Object.keys(pages)) {
      platforms[id] = { daily: 1, enabled: true, keywords: [keyword] };
    }
    const { events, log, day, summary, worlds } = await runBatch(t, pages, {
      platforms, restartOnScan: !!keyword
    });
    const opened = events.filter(([op]) => op === "open").map(([, url]) => url);
    const collected = events.filter(([op]) => op === "collect").map(([, url]) => url);
    assert.deepEqual(opened, Object.keys(pages).map((id) => keyword ? FEEDS[id].searchUrl(keyword) : FEEDS[id].homeUrl()));
    assert.deepEqual(Object.keys(pages).map((id, i) => FEEDS[id].idOf(collected[i])), keys);
    assert.equal(collected.length, 5);
    assert.equal(worlds.kuaishou, "MAIN");
    assert.equal(worlds.threads, "ISOLATED");
    assert.deepEqual(day.counts, { facebook: 1, pinterest: 1, threads: 1, douyin: 1, kuaishou: 1 });
    assert.equal(log.filter((row) => row.status === "saved").length, 5);
    assert.equal(summary, "本次已采够");
  });
}

test("Facebook 需要登录时让出窗口，仍继续下一个已开启的平台", async (t) => {
  const { events, day, log } = await runBatch(t, { ...pages, facebook: "<title>Facebook - 登录或注册</title>" }, {
    platforms: { ...disabled, facebook: { enabled: true, daily: 1 }, threads: { enabled: true, daily: 1 } }
  });
  assert.deepEqual(events.map(([op]) => op), ["open", "show", "open", "collect", "close"]);
  assert.deepEqual(day.counts, { threads: 1 });
  assert.match(log.find((row) => row.platform === "facebook").reason, /登录/);
});

test("Pinterest 静态封面保留视频候选，详情先验证编号、点赞数、标题和类型，跳过不占额度", async (t) => {
  const html = ["100", "101", "102", "103", "104"].map((key) =>
    `<div data-grid-item="true"><a href="/pin/${key}/"><img alt="风景"></a></div>`).join("");
  const { day, events, log } = await runBatch(t, html, {
    platforms: { ...disabled, pinterest: { daily: 1, enabled: true, minLikes: 100, media: "video", blockWords: ["抽奖"] } },
    details: {
      100: { title: "其他帖子", url: "https://www.pinterest.com/pin/123/" },
      101: { title: "清晨", extras: { likes: 3 } },
      102: { title: "抽奖" },
      103: { title: "风景照", images: [{}], videos: [] }
    }
  });
  assert.equal(events.filter(([op]) => op === "collect").length, 5);
  assert.deepEqual(day.counts, { pinterest: 1 });
  assert.equal(day.skipped, 3);
  assert.equal(day.failed, 1);
  assert.ok(day.lastRun.batchId && log.every(row => row.batchId === day.lastRun.batchId));
  assert.deepEqual(log.map((row) => row.reason), [
    "", "不是视频", "标题含屏蔽词「抽奖」", "点赞 3，不到 100", "详情页与列表中的作品不一致，未保存"
  ]);
});
