import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeConfig, skipReason, defaultPlatformConfig, today } from "../app/batch-run.js";
import { JSDOM } from "jsdom";
import { FEEDS, scanXhsFeed, scanXFeed } from "../shared/feed-scan.js";

test("批量采集设置：缺的字段补默认值，每天条数默认 10、最少 0、不设上限", () => {
  const empty = normalizeConfig(null);
  assert.equal(empty.platforms.xhs.daily, 10);
  assert.equal(empty.platforms.x.after, "save");

  const c = normalizeConfig({
    platforms: {
      xhs: { daily: 0, keywords: "装修，收纳\n厨房", after: "push", pushPhoto: ["xhs", "nope"], pushArticle: ["zhihu", "xhs"] },
      x: { daily: 500, minLikes: -3, media: "gif" }
    }
  });
  assert.equal(c.platforms.xhs.daily, 0);
  assert.deepEqual(c.platforms.xhs.keywords, ["装修", "收纳", "厨房"]);
  assert.equal(c.platforms.xhs.after, "push");
  // 只留各自编辑器能推的平台
  assert.deepEqual(c.platforms.xhs.pushPhoto, ["xhs"]);
  assert.deepEqual(c.platforms.xhs.pushArticle, ["zhihu"]);
  assert.equal(c.platforms.x.daily, 500);
  assert.equal(c.platforms.x.minLikes, 0);
  assert.equal(c.platforms.x.media, "any");

  assert.equal(normalizeConfig({ platforms: { xhs: { daily: -1 } } }).platforms.xhs.daily, 10);
  assert.equal(normalizeConfig({ platforms: { xhs: { daily: 2.5 } } }).platforms.xhs.daily, 10);
});

test("批量采集规则：广告、已采过、屏蔽词、点赞数、内容类型", () => {
  const rule = { ...defaultPlatformConfig(), minLikes: 100, blockWords: ["抽奖"], media: "image" };
  const have = new Set(["old"]);
  const card = { key: "n1", title: "厨房收纳", ad: false, likes: 300, media: "image" };
  assert.equal(skipReason(card, rule, have), "");
  assert.match(skipReason({ ...card, ad: true, adLabel: "广告" }, rule, have), /广告/);
  assert.equal(skipReason({ ...card, key: "old" }, rule, have), "已采过");
  assert.match(skipReason({ ...card, title: "评论抽奖送书" }, rule, have), /屏蔽词「抽奖」/);
  assert.match(skipReason({ ...card, likes: 20 }, rule, have), /不到 100/);
  // 认不出点赞数（-1）时不因为点赞数跳过
  assert.equal(skipReason({ ...card, likes: -1 }, rule, have), "");
  assert.equal(skipReason({ ...card, media: "video" }, rule, have), "是视频");
  assert.equal(skipReason({ ...card, media: "video" }, { ...rule, media: "video" }, have), "");
  assert.equal(skipReason(card, { ...rule, media: "video" }, have), "不是视频");
  // 关掉「跳过已采过的」就不拦
  assert.equal(skipReason({ ...card, key: "old" }, { ...rule, skipCollected: false }, have), "");
});

test("批量采集：每天计数按本地日期", () => {
  assert.equal(today(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("平台表：搜索地址和帖子编号", () => {
  assert.match(FEEDS.xhs.searchUrl("装修 灵感"), /search_result\?keyword=%E8%A3%85%E4%BF%AE%20%E7%81%B5%E6%84%9F/);
  assert.equal(FEEDS.xhs.idOf("https://www.xiaohongshu.com/explore/65a1b2c3d4e5f6?xsec_token=1"), "65a1b2c3d4e5f6");
  assert.match(FEEDS.x.searchUrl("ai tools"), /x\.com\/search\?q=ai%20tools.*f=live/);
  assert.equal(FEEDS.x.idOf("https://x.com/someone/status/1234567890"), "1234567890");
  assert.equal(FEEDS.x.idOf("https://twitter.com/someone/status/42"), "42");
});

/* 读列表的函数是注入页面执行的：在 jsdom 里搭一个最小的页面结构，按页面里的方式调用 */
function runIn(html, url, fn) {
  const { window } = new JSDOM(html, { url });
  const saved = { document: globalThis.document, location: globalThis.location };
  globalThis.document = window.document;
  globalThis.location = window.location;
  try {
    return fn();
  } finally {
    globalThis.document = saved.document;
    globalThis.location = saved.location;
  }
}

test("读小红书搜索结果：链接换成帖子地址，认出点赞数、视频和广告", () => {
  const html = `<body>
    <section class="note-item"><a href="/search_result/aaa111?xsec_token=t1"></a>
      <div class="footer"><a class="title">厨房收纳</a><div class="author"><span class="name">小王</span></div>
      <span class="like-wrapper"><span class="count">1.2万</span></span></div></section>
    <section class="note-item"><a href="/explore/bbb222?xsec_token=t2"></a><span class="play-icon"></span>
      <div class="footer"><a class="title">视频</a><span class="like-wrapper"><span class="count">35</span></span></div></section>
    <section class="note-item"><a href="/explore/ccc333"></a><span>广告</span><div class="footer"><a class="title">推广</a></div></section>
  </body>`;
  const res = runIn(html, "https://www.xiaohongshu.com/search_result?keyword=x", scanXhsFeed);
  assert.equal(res.cards.length, 3);
  const [a, b, c] = res.cards;
  assert.equal(a.key, "aaa111");
  assert.equal(a.url, "https://www.xiaohongshu.com/explore/aaa111?xsec_token=t1");
  assert.equal(a.likes, 12000);
  assert.equal(a.media, "image");
  assert.equal(a.author, "小王");
  assert.equal(b.media, "video");
  assert.equal(b.likes, 35);
  assert.equal(c.ad, true);
  assert.equal(res.loginWall, false);
});

test("读 X 列表：只取帖子自己的链接，认出点赞数、图片和推广", () => {
  const html = `<body>
    <article data-testid="tweet">
      <div data-testid="User-Name">Alice @alice</div>
      <a href="/alice/status/111"><time datetime="2026-12-17">1h</time></a>
      <div data-testid="tweetText">hello world</div>
      <div data-testid="tweetPhoto"></div>
      <a href="/bob/status/999">quoted</a>
      <button data-testid="like" aria-label="1,234 Likes. Like"></button>
    </article>
    <article data-testid="tweet">
      <a href="/brand/status/222"><time>2h</time></a><span>Ad</span>
      <div data-testid="tweetText">buy now</div>
    </article>
  </body>`;
  const res = runIn(html, "https://x.com/search?q=hi&f=live", scanXFeed);
  assert.equal(res.cards.length, 2);
  assert.equal(res.cards[0].key, "111");
  assert.equal(res.cards[0].url, "https://x.com/alice/status/111");
  assert.equal(res.cards[0].likes, 1234);
  assert.equal(res.cards[0].media, "image");
  assert.equal(res.cards[1].ad, true);
  assert.equal(res.cards[1].media, "text");
  assert.equal(res.loginWall, false);
});
