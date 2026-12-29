import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeConfig, skipReason, defaultPlatformConfig, today, BATCH_PLATFORMS, incompleteMediaRecord } from "../app/batch-run.js";
import { JSDOM } from "jsdom";
import { FEEDS, scanXhsFeed, scanXFeed, scrollFeed } from "../shared/feed-scan.js";
import { collectableInfo } from "../shared/collect-core.js";

test("批量采集设置：每次默认 10 条，沿用旧条数，0 条仍暂停", () => {
  const empty = normalizeConfig(null);
  assert.deepEqual(BATCH_PLATFORMS, ["xhs", "x", "instagram", "facebook", "pinterest", "threads", "douyin", "kuaishou"]);
  assert.deepEqual(BATCH_PLATFORMS.filter((id) => empty.platforms[id].enabled), ["xhs", "x", "instagram"]);
  assert.equal(empty.platforms.xhs.perRun, 10);
  assert.equal(empty.platforms.x.after, "save");

  const c = normalizeConfig({
    platforms: {
      xhs: { daily: 0, keywords: "装修，收纳\n厨房", after: "push", pushPhoto: ["xhs", "nope"], pushArticle: ["zhihu", "xhs"] },
      x: { daily: 500, minLikes: -3, media: "gif" }
    }
  });
  assert.equal(c.platforms.xhs.perRun, 0);
  assert.equal(c.platforms.xhs.enabled, false);
  assert.deepEqual(c.platforms.xhs.keywords, ["装修", "收纳", "厨房"]);
  assert.equal(c.platforms.xhs.after, "push");
  // 只留各自编辑器能推的平台
  assert.deepEqual(c.platforms.xhs.pushPhoto, ["xhs"]);
  assert.deepEqual(c.platforms.xhs.pushArticle, ["zhihu"]);
  assert.equal(c.platforms.x.perRun, 500);
  assert.equal(c.platforms.x.enabled, true);
  assert.equal(c.platforms.x.minLikes, 0);
  assert.equal(c.platforms.x.media, "any");
  assert.ok(BATCH_PLATFORMS.includes("instagram"));
  assert.deepEqual(c.platforms.instagram, defaultPlatformConfig());

  assert.equal(normalizeConfig({ platforms: { xhs: { daily: -1 } } }).platforms.xhs.perRun, 10);
  assert.equal(normalizeConfig({ platforms: { xhs: { perRun: 2.5 } } }).platforms.xhs.perRun, 10);
  assert.equal(normalizeConfig({ platforms: { xhs: { daily: 5, perRun: 2 } } }).platforms.xhs.perRun, 2);
  assert.equal(normalizeConfig({ platforms: { xhs: { daily: 5, perRun: 0 } } }).platforms.xhs.enabled, false);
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

test("翻页能滚动作品区，普通页面仍然滚动窗口", () => {
  const { window } = new JSDOM('<div style="overflow-y:auto"><section></section></div>', {
    runScripts: "outside-only"
  });
  try {
    const list = window.document.querySelector("div");
    const calls = [];
    Object.defineProperties(list, { clientHeight: { value: 600 }, scrollHeight: { value: 1800 } });
    list.scrollBy = ({ top }) => calls.push(["list", top]);
    window.scrollBy = ({ top }) => calls.push(["window", top]);
    const scroll = window.eval(`(${scrollFeed})`);
    const cards = {
      facebook: '<div role="feed"><article role="article"></article></div>',
      pinterest: '<div data-test-id="pin"></div>',
      threads: '<div data-pressable-container="true"></div>',
      douyin: '<div class="discover-video-card-item"></div>',
      kuaishou: '<div class="photo-card"></div>'
    };
    for (const [id, html] of Object.entries(cards)) {
      list.querySelector("section").innerHTML = html;
      scroll(0.75, 0.75, FEEDS[id].cardSelector);
      assert.deepEqual(calls.pop(), ["list", 450], id);
    }
    scroll(1, 1);
    assert.deepEqual(calls, [["window", window.innerHeight]]);
  } finally {
    window.close();
  }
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

test("小红书首页登录浮层挡住整页时不读取底下的 30 张卡片，隐藏模板不影响正常采集", () => {
  const cards = Array.from({ length: 30 }, (_, i) =>
    `<section class="note-item"><a href="/explore/n${i}">笔记</a></section>`).join("");
  const modal = '<div class="reds-modal reds-modal-open login-modal"><div class="login-container">扫码登录</div></div>';
  const scan = (layer) => runIn(cards + layer, FEEDS.xhs.homeUrl(), scanXhsFeed);
  assert.deepEqual(scan(modal), { cards: [], loginWall: true });
  for (const layer of [`<div hidden>${modal}</div>`, modal.replace('class=', 'style="display:none" class='), '<button>登录</button>']) {
    assert.equal(scan(layer).cards.length, 30);
  }
});

test("小红书识别电脑登录设备超限，已关闭的弹窗与导航登录入口不拦截已登录的首页", () => {
  const html = '<section class="note-item"><a href="/explore/aaa">笔记</a></section>';
  const modal = '<div class="reds-modal-open login-modal"><div class="login-container">电脑设备登录超限，请重新登录</div></div>';
  const scan = (layer) => runIn(html + layer, FEEDS.xhs.homeUrl(), scanXhsFeed);
  assert.deepEqual(scan(modal), { cards: [], loginWall: true, deviceLimit: true });
  for (const layer of [`<div style="visibility:hidden">${modal}</div>`, `<div style="opacity:0">${modal}</div>`,
    '<div class="login-container">登录</div>', '<div class="reds-modal-open login-modal"></div>']) {
    assert.equal(scan(layer).cards.length, 1);
  }
});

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

// 和 chrome.scripting.executeScript 一样，序列化后只能访问页面里的变量。
function scanInstagram(html, url = FEEDS.instagram.homeUrl()) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
  try {
    return structuredClone(window.eval(`(${FEEDS.instagram.scan})()`));
  } finally {
    window.close();
  }
}

test("翻页滚动立即到位，不使用可能在失焦时停住的平滑动画", () => {
  const { window } = new JSDOM("", { runScripts: "outside-only" });
  try {
    const calls = [];
    window.scrollBy = ({ top, behavior }) => calls.push(["window", top, behavior]);
    const scroll = window.eval(`(${scrollFeed})`);
    scroll(0.5, 0.5);
    scroll(1, 1);
    assert.deepEqual(calls, [
      ["window", Math.round(window.innerHeight * 0.5), "instant"],
      ["window", window.innerHeight, "instant"]
    ]);
  } finally {
    window.close();
  }
});

const timeline = (nodes, pageInfo) => {
  const connection = { edges: nodes.map((node) => ({ node })), ...(pageInfo ? { page_info: pageInfo } : {}) };
  const data = { xdt_api__v1__feed__timeline__connection: connection };
  const json = { require: [{ __bbox: { result: { data } } }] };
  return `<script type="application/json">${JSON.stringify(json)}</script>`;
};

test("Instagram 首页时间线返回下一页游标，空页也保留游标，其他页面不返回", () => {
  const html = timeline([{ media: { code: "One" } }], { end_cursor: "cursor-1", has_next_page: true });
  const result = scanInstagram(html);
  assert.deepEqual(result.cards.map((c) => c.key), ["One"]);
  assert.equal(result.timelineCursor, "cursor-1");
  assert.equal(result.timelineHasNext, true);

  const empty = scanInstagram(timeline([], { end_cursor: "", has_next_page: true }));
  assert.deepEqual(empty.cards, []);
  assert.equal(empty.timelineCursor, "");
  assert.equal(empty.timelineHasNext, true);
  assert.equal(empty.fromTimeline, undefined);

  const last = scanInstagram(timeline([{ media: { code: "Two" } }], { end_cursor: "", has_next_page: false }));
  assert.equal(last.timelineCursor, "");
  assert.equal(last.timelineHasNext, false);

  const search = scanInstagram(html, FEEDS.instagram.searchUrl("海边"));
  assert.equal("timelineCursor" in search, false);
  assert.equal("timelineHasNext" in search, false);
});

test("Instagram 后台首页没有帖子链接时只读取时间线作品，保留轮播、Reels、广告和隐藏赞数", () => {
  const reel = { code: "C_1-B", media_type: 2, product_type: "clips", user: { username: "alice" },
    caption: { text: "海边日落" }, like_count: 123 };
  const html = '<main></main><div hidden><input type="password"></div>' + timeline([
    { suggested_users: [{ media: reel }] },
    { explore_story: { media: reel } },
    { media: { ...reel, code: "Carousel", media_type: 8, product_type: "carousel_container",
      like_and_view_counts_disabled: true, carousel_media: [{ code: "Child" }] } },
    { media: { code: "Ad1", is_paid_partnership: true } },
    { media: { code: "Ad2" }, ad: { title: "推广" } },
    { media: { code: "bad/path" } }, { media: reel }, null
  ]);
  const result = scanInstagram(html);
  assert.equal(result.loginWall, false);
  assert.equal(result.fromTimeline, true);
  assert.deepEqual(result.cards.map((c) => c.key), ["C_1-B", "Carousel", "Ad1", "Ad2"]);
  assert.deepEqual(result.cards[0], {
    key: "C_1-B", url: "https://www.instagram.com/p/C_1-B/", media: "video",
    author: "alice", title: "海边日落", likes: 123, ad: false, adLabel: ""
  });
  assert.equal(result.cards[1].media, "image");
  assert.equal(result.cards[1].likes, -1);
  assert.ok(result.cards.slice(2).every((c) => skipReason(c, defaultPlatformConfig(), new Set()) === "广告（平台标了「赞助内容」）"));
});

test("Instagram 首页首屏链接和推荐数据按编号合并，搜索、登录或验证时不使用首页数据", () => {
  const data = timeline([{ media: { code: "One" } }, { explore_story: { media: { code: "Two" } } }]);
  const article = '<main><article><a href="/p/One/"><time>1h</time></a><span dir="auto">已渲染的配文</span></article></main>';
  const result = scanInstagram(article + data);
  assert.deepEqual(result.cards.map((c) => c.key), ["One", "Two"]);
  assert.equal(result.cards[0].title, "已渲染的配文");
  for (const url of [FEEDS.instagram.searchUrl("海边"), "https://www.instagram.com/challenge/", "https://example.com/"]) {
    assert.equal(scanInstagram(data, url).cards.length, 0);
  }
  assert.deepEqual(scanInstagram('<input type="password">' + data), { cards: [], loginWall: true });
  assert.equal(scanInstagram('<script type="application/json">{"xdt_api__v1__feed__timeline__connection":</script>').cards.length, 0);
});

test("Instagram 首页按发帖时间的链接定位，识别配文、广告、点赞数和视频", () => {
  const { cards, loginWall } = scanInstagram(`<main>
    <article>
      <header><a href="/alice.h/"><img alt="alice.h 的头像"></a></header>
      <a href="/p/other/">引用</a><a href="/p/Ab_C-1/?img_index=2"><time>2h</time></a>
      <img alt="封面"><a href="/p/Ab_C-1/liked_by/"><span>1,234</span> likes</a>
      <span dir="auto">厨房收纳 <a href="/explore/tags/home/">#home</a></span>
    </article>
    <article><a href="/alice.h/p/Ad2/"></a><div>Sponsored</div><video></video><span>1.2万次赞</span></article>
    <article><a href="/reel/Ab_C-1/"></a></article>
    <article><a href="/tv/TV3/"></a><span aria-label="广告"></span><span>8,123 views</span></article>
    <aside><a href="/p/sidebar/"></a></aside>
  </main>`);
  assert.equal(loginWall, false);
  assert.deepEqual(cards.map((c) => c.key), ["Ab_C-1", "Ad2", "TV3"]);
  assert.deepEqual(cards[0], {
    key: "Ab_C-1", url: "https://www.instagram.com/p/Ab_C-1/", title: "厨房收纳 #home",
    author: "alice.h", ad: false, adLabel: "", likes: 1234, media: "image"
  });
  assert.equal(cards[1].author, "alice.h");
  assert.equal(cards[1].likes, 12000);
  assert.equal(cards[1].media, "video");
  assert.equal(cards[1].adLabel, "Sponsored");
  assert.equal(cards[2].media, "video");
  assert.equal(cards[2].likes, -1);
  assert.match(skipReason(cards[2], defaultPlatformConfig(), new Set()), /广告/);
});

test("Instagram 首页从互动栏后读配文，心形旁的赞数和评论数各自独立", () => {
  const { cards } = scanInstagram(`<main>
    <article>
      <a href="/alice/">alice</a><span dir="auto">•</span><a href="/p/One/"><time>3天</time></a>
      <span dir="auto">为你推荐</span><div aria-label="Video player"></div>
      <section><div>
        <span><div role="button"><svg aria-label="赞"><title>赞</title></svg></div></span>
        <span>7.7万</span><span><svg aria-label="评论"></svg></span><span>110</span>
      </div></section>
      <div><a href="/alice/">alice</a><span dir="auto"><div><span dir="auto">旅行日记</span></div>
        <span>...<div role="button">更多</div></span></span></div>
    </article>
    <article><a href="/p/Two/"></a><section>
      <svg aria-label="Like"></svg><svg aria-label="Comment"></svg><span>602</span>
    </section></article>
    <article><a href="/p/Three/"></a><div><span>1,234</span><span> likes</span></div></article>
  </main>`);
  assert.equal(cards[0].title, "旅行日记");
  assert.equal(cards[0].media, "video");
  assert.deepEqual(cards.map((c) => c.likes), [77000, -1, 1234]);
});

test("Instagram 关键词结果逐格识别，过滤站外链接，去掉分享参数并按帖子编号去重", () => {
  const feed = FEEDS.instagram;
  const url = feed.searchUrl("收纳 & #home");
  assert.equal(url, "https://www.instagram.com/explore/search/keyword/?q=%E6%94%B6%E7%BA%B3%20%26%20%23home");
  const { cards } = scanInstagram(`<main><article>
    <a href="/p/Alpha/"><img alt="日出"><svg aria-label="Carousel"></svg>
      <ul><li><svg aria-label="Like"></svg><span>2.5K</span></li><li><svg aria-label="Comment"></svg>67</li></ul></a>
    <a href="/demo/reels/Beta_2?igsh=test"><img alt="海边"></a>
    <a href="/p/Gamma#x"><svg aria-label="Reel"></svg><img alt="旅行"></a>
    <a href="/p/Alpha/?img_index=3"></a><a href="/stories/demo/123/"></a>
    <a href="https://notinstagram.com/p/wrong/"></a><a href="/p/bad/liked_by/"></a>
    <a href="/reels/audio/1234/"></a><a href="/explore/tags/ig/"></a>
  </article></main>`, url);
  assert.deepEqual(cards.map((c) => [c.key, c.media, c.title]), [
    ["Alpha", "image", "日出"], ["Beta_2", "video", "海边"], ["Gamma", "video", "旅行"]
  ]);
  for (const c of cards) {
    assert.equal(feed.idOf(c.url), c.key);
    assert.equal(collectableInfo(c.url).collectable, true);
  }
  assert.equal(cards[0].likes, 2500);
  assert.equal(cards[1].url, "https://www.instagram.com/reel/Beta_2/");
  const have = new Set([feed.idOf("https://instagram.com/demo/p/Beta_2/?igsh=abc")]);
  assert.equal(skipReason(cards[1], defaultPlatformConfig(), have), "已采过");
  assert.equal(feed.idOf("https://notinstagram.com/p/Alpha/"), "");
  assert.equal(feed.idOf(url), "");
  assert.equal(collectableInfo("https://www.instagram.com/reels/Beta_2/").collectable, true);
  assert.equal(collectableInfo("https://www.instagram.com/reels/audio/1234/").collectable, false);
});

test("Instagram 区分首页登录表单、登录重定向、验证页和空搜索结果", () => {
  const wall = { cards: [], loginWall: true };
  assert.deepEqual(scanInstagram('<form><input name="email"><input name="pass" type="password"></form>'), wall);
  assert.deepEqual(scanInstagram("", "https://www.instagram.com/accounts/login/?next=%2F"), wall);
  assert.deepEqual(scanInstagram("", "https://www.instagram.com/challenge/"), wall);
  assert.deepEqual(scanInstagram("<main></main>", FEEDS.instagram.searchUrl("no matches")), { cards: [], loginWall: false });
});

test("旧版缺图的 Instagram 贴子不算已采过，下一轮会重新采集；其他平台纯文字记录不受影响", () => {
  assert.equal(incompleteMediaRecord({ platform: "instagram", kind: "post", imageCount: 0, videoCount: 0 }), true);
  assert.equal(incompleteMediaRecord({ platform: "instagram", kind: "gallery", imageCount: 0, videoCount: 0 }), true);
  assert.equal(incompleteMediaRecord({ platform: "instagram", kind: "post", imageCount: 1, videoCount: 0 }), false);
  assert.equal(incompleteMediaRecord({ platform: "x", kind: "post", imageCount: 0, videoCount: 0 }), false);
  assert.equal(incompleteMediaRecord({ platform: "xhs", kind: "gallery", imageCount: 0, videoCount: 0 }), true);
});

test("Instagram 列表扫描带上视频封面，跳过的视频也能显示缩略图", () => {
  const { cards } = scanInstagram(`<main>
    <article><a href="/reel/Video_1/"><img alt="视频" srcset="https://cdninstagram.com/small.jpg 640w, https://cdninstagram.com/big.jpg 1080w"></a><span>视频</span></article>
    <article><a href="/p/Photo_1/"><img alt="照片" src="https://cdninstagram.com/photo.jpg"></a></article>
  </main>`);
  assert.equal(cards[0].media, "video");
  assert.equal(cards[0].cover, "https://cdninstagram.com/big.jpg");
  assert.equal(cards[1].media, "image");
  assert.equal(cards[1].cover, "https://cdninstagram.com/photo.jpg");

  const data = timeline([{ media: {
    code: "Reel_2", media_type: 2, user: { username: "demo" }, caption: { text: "海边" },
    image_versions2: { candidates: [
      { url: "https://cdninstagram.com/s.jpg", width: 640, height: 640 },
      { url: "https://cdninstagram.com/l.jpg", width: 1080, height: 1080 }
    ] }
  } }]);
  const { cards: timelineCards } = scanInstagram(data);
  assert.equal(timelineCards[0].media, "video");
  assert.equal(timelineCards[0].cover, "https://cdninstagram.com/l.jpg");
});
