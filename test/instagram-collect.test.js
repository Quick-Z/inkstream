import { test } from "node:test";
import assert from "node:assert/strict";
import { collectPage } from "./collect-page.js";
import { runBatch } from "./batch-fixture.js";
import { BATCH_PLATFORMS } from "../app/batch-run.js";
import { FEEDS } from "../shared/feed-scan.js";

test("Instagram 没有配文的 Reels 仍然能采到视频", async () => {
  const media = {
    code: "Demo_1", user: { username: "demo" }, like_count: 0, like_and_view_counts_disabled: true,
    image_versions2: { candidates: [{ url: "https://example.com/poster.jpg" }] },
    video_versions: [{ url: "https://example.com/reel.mp4" }]
  };
  const recommended = { ...media, code: "Other", caption: { text: "别的帖子" } };
  const res = await collectPage("https://www.instagram.com/reels/Demo_1/",
    `<article></article><script type="application/json">${JSON.stringify([recommended, media])}</script>`);
  assert.ok(res.ok, res.error);
  assert.equal(res.platform, "instagram");
  assert.equal(res.kind, "video");
  assert.equal(res.title, "demo");
  assert.equal(res.extras.likes, -1);
  assert.equal(res.images.length, 0);
  assert.equal(res.videos[0].url, "https://example.com/reel.mp4");
});

test("Instagram 轮播按顺序保留配文和每张图片", async () => {
  const image = (name) => ({ image_versions2: { candidates: [{ url: `https://example.com/${name}.jpg` }] } });
  const media = {
    code: "Photo_2", user: { username: "demo" }, caption: { text: "旅行日记" }, like_count: 2345,
    ...image("cover"), carousel_media: [image("first"), image("second")]
  };
  const res = await collectPage("https://www.instagram.com/p/Photo_2/",
    `<script type="application/json">${JSON.stringify(media)}</script>`);
  assert.ok(res.ok, res.error);
  assert.equal(res.kind, "gallery");
  assert.equal(res.title, "旅行日记");
  assert.equal(res.extras.likes, 2345);
  assert.deepEqual(Array.from(res.images, (img) => img.url), ["https://example.com/first.jpg", "https://example.com/second.jpg"]);
});

test("Instagram 分享短链落地后按当前帖子读取", async () => {
  const share = "https://www.instagram.com/share/OP0Iloze9";
  const landed = "https://www.instagram.com/p/DhTPq2jkqJA/?lqvp=test";
  const media = {
    code: "DhTPq2jkqJA", user: { username: "demo" }, caption: { text: "分享帖" },
    image_versions2: { candidates: [{ url: "https://example.com/share.jpg" }] }
  };
  const res = await collectPage(landed, `<script type="application/json">${JSON.stringify(media)}</script>`, share);
  assert.ok(res.ok, res.error);
  assert.equal(res.author, "demo");
  assert.equal(res.text, "分享帖");
  assert.equal(res.images[0].url, "https://example.com/share.jpg");
});

test("打开 Instagram 单帖后跳到登录页，不把登录页描述当成素材", async () => {
  const res = await collectPage("https://www.instagram.com/accounts/login/?next=%2Fp%2Fdemo%2F",
    '<meta property="og:title" content="Instagram"><meta name="description" content="Log in to Instagram">',
    "https://www.instagram.com/p/demo/");
  assert.equal(res.ok, false);
  assert.equal(res.needLogin, true);
});

test("失效的 Instagram 链接不采推荐帖、其他单帖或通用注册描述", async () => {
  const target = "https://www.instagram.com/reel/Demo/";
  const other = { code: "demo", image_versions2: { candidates: [{ url: "https://example.com/recommended.jpg" }] } };
  const html = `<article></article><script type="application/json">${JSON.stringify(other)}</script>`;
  for (const url of ["https://www.instagram.com/", "https://www.instagram.com/p/demo/"]) {
    const res = await collectPage(url, html, target);
    assert.equal(res.ok, false);
    assert.match(res.error, /目标 Instagram/);
  }
  const missing = await collectPage(target, '<meta property="og:title" content="Instagram"><meta name="description" content="Sign up">');
  assert.equal(missing.ok, false);
});

// 每个平台都有可采的帖子，只有开关决定这一次跑哪些平台。
function runWithSwitches(t, enabled, options) {
  const platforms = Object.fromEntries(BATCH_PLATFORMS.map((id) => [id, { enabled: enabled.includes(id), perRun: 1 }]));
  return runBatch(t, `<main>
    <section class="note-item"><a href="/explore/abc123"></a></section>
    <article data-testid="tweet"><a href="/demo/status/123"><time></time></a></article>
    <a href="/reel/first/"></a>
  </main>`, { platforms, ...options });
}

test("批量采集后台重启后，重试原列表并接着跑完下一个平台", async (t) => {
  const { events, messages, day } = await runWithSwitches(t, ["xhs", "x"], { restartOnScan: true });
  assert.equal(messages.filter((m) => m === "inkstream:batch-scan").length, 3);
  assert.deepEqual(events.map(([op]) => op), ["open", "collect", "open", "collect", "close"]);
  assert.deepEqual(day.counts, { xhs: 1, x: 1 });
  assert.equal(day.failed, 0);
});

test("统一开始只运行开启的小红书和 X，关闭的 Instagram 不计入未完成数", async (t) => {
  const { events, day, summary } = await runWithSwitches(t, ["xhs", "x"]);
  assert.deepEqual(events, [
    ["open", FEEDS.xhs.homeUrl()], ["collect", "https://www.xiaohongshu.com/explore/abc123"],
    ["open", FEEDS.x.homeUrl()], ["collect", "https://x.com/demo/status/123"], ["close", 1]
  ]);
  assert.deepEqual(day.counts, { xhs: 1, x: 1 });
  assert.equal(summary, "本次已采够");
});

test("只开启 Instagram 时跳过已关闭的小红书和 X", async (t) => {
  const { events, day, summary } = await runWithSwitches(t, ["instagram"]);
  assert.deepEqual(events, [
    ["open", FEEDS.instagram.homeUrl()], ["collect", "https://www.instagram.com/reel/first/"], ["close", 1]
  ]);
  assert.deepEqual(day.counts, { instagram: 1 });
  assert.equal(summary, "本次已采够");
});

test("全部关闭时不向后台发送采集消息，不更新计数或结果", async (t) => {
  const { messages, day, log, summary } = await runWithSwitches(t, []);
  assert.deepEqual(messages, []);
  assert.equal(day, undefined);
  assert.equal(log, undefined);
  assert.match(summary, /开启至少一个采集平台/);
});

test("只采 Instagram 时按关键词打开，跳过广告和图文，采满停止", async (t) => {
  const { events, day, log } = await runBatch(t, `<main>
    <a href="/reel/ad/" aria-label="Sponsored"></a><a href="/p/photo/"></a>
    <a href="/reel/first/"></a><a href="/reel/second/"></a>
  </main>`, { keywords: ["旅行"] });
  assert.deepEqual(events, [
    ["open", FEEDS.instagram.searchUrl("旅行")], ["collect", "https://www.instagram.com/reel/first/"], ["close", 1]
  ]);
  assert.deepEqual(day.counts, { instagram: 1 });
  assert.equal(day.skipped, 2);
  assert.equal(log[0].status, "saved");
});

test("Instagram 搜索缩略图无赞数和配文，读单帖后先复核再入库，跳过不占额度", async (t) => {
  const { events, day, log } = await runBatch(t, `<main>
    <a href="/p/low/"><svg aria-label="Reels"></svg></a><a href="/reel/blocked/"></a>
    <a href="/reel/notVideo/"></a><a href="/reel/ok/"></a>
  </main>`, { keywords: ["旅行"], details: {
    low: { title: "出行", extras: { likes: 3 } },
    blocked: { title: "旅行抽奖" },
    notVideo: { title: "照片", videos: [] }
  } });
  assert.equal(events.filter(([op]) => op === "closeTab").length, 3);
  assert.deepEqual(day.counts, { instagram: 1 });
  assert.equal(day.skipped, 3);
  assert.equal(day.failed, 0);
  assert.deepEqual(log.map((row) => row.reason), ["", "不是视频", "标题含屏蔽词「抽奖」", "点赞 3，不到 100"]);
});

test("Instagram 首页要求登录时保留登录窗口，不消耗额度", async (t) => {
  const { events, day, log } = await runBatch(t, '<form><input type="password"></form>');
  assert.deepEqual(events, [["open", "https://www.instagram.com/"], ["show", 1]]);
  assert.equal(day?.counts.instagram || 0, 0);
  assert.match(log[0].reason, /登录/);
});
