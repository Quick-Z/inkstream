import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { facebookFeed } from "../shared/feed-facebook.js";
import { collectableInfo } from "../shared/collect-core.js";
import { collectPage } from "./collect-page.js";

// 模拟 chrome.scripting 的序列化，不能依赖模块里的其他函数或常量。
function scan(html, url = facebookFeed.homeUrl()) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
  try {
    return structuredClone(window.eval(`(${facebookFeed.scan})()`));
  } finally {
    window.close();
  }
}

test("Facebook 首页按帖子自身链接取卡片，排除回复、正文里的引用以及侧栏", () => {
  const { cards, loginWall } = scan(`<main>
    <div role="feed">
      <div role="article">
        <h3><a href="/alice"><img width="32" alt="头像">Alice</a></h3>
        <a href="/photo/?fbid=112"><img alt="厨房"></a>
        <a href="/alice/posts/pfbidA10/?__cft__=x#ref"><time>2h</time></a>
        <div data-ad-preview="message">厨房收纳 <a href="/bob/posts/999">教程</a></div>
        <div role="article"><a href="/bob/posts/333"><time>1h</time></a>
          <span>Sponsored</span><video></video><span>77 likes</span></div>
        <span aria-label="All reactions: 1,234"></span>
      </div>
      <article><a href="/permalink.php?id=71&story_fbid=pfbidA10"></a></article>
      <div data-pagelet="FeedUnit_1">
        <a href="/story.php?ref=abc&id=99&story_fbid=55"></a>
        <div data-ad-comet-preview="message">周末出游</div>
        <div aria-label="所有心情："><span>1.2 万</span></div>
        <span aria-label="赞助内容"></span><video></video>
      </div>
      <article><a href="/groups/group.name/permalink/881/?ref=feed"></a>
        <div data-ad-preview="message"><span>广告</span></div>
        <span>15 comments</span><span>300 shares</span></article>
      <article><a href="/bob/posts/77?comment_id=2"></a></article>
      <article><div data-ad-preview="message"><a href="/bob/posts/88">引用</a></div></article>
    </div>
    <aside><a href="/bob/posts/998"></a></aside>
  </main>`);
  assert.equal(loginWall, false);
  assert.deepEqual(cards.map((c) => c.key), ["pfbidA10", "55", "881"]);
  assert.deepEqual(cards[0], {
    key: "pfbidA10", url: "https://www.facebook.com/alice/posts/pfbidA10",
    title: "厨房收纳 教程", author: "Alice", ad: false, adLabel: "", likes: 1234, media: "image"
  });
  assert.equal(cards[1].url, "https://www.facebook.com/story.php?story_fbid=55&id=99");
  assert.equal(cards[1].media, "video");
  assert.equal(cards[1].adLabel, "赞助内容");
  assert.equal(cards[1].likes, 12000);
  assert.equal(cards[2].url, "https://www.facebook.com/groups/group.name/posts/881");
  assert.equal(cards[2].ad, false);
  assert.equal(cards[2].likes, -1);
  assert.equal(cards[2].media, "text");
});

test("Facebook 关键词搜索支持视频、相片和永久链接，统一查重，跳过站外和非帖子地址", () => {
  const url = facebookFeed.searchUrl("收纳 & #home");
  assert.equal(url, "https://www.facebook.com/search/posts/?q=%E6%94%B6%E7%BA%B3%20%26%20%23home");
  const { cards } = scan(`<main>
    <article><a href="/watch/?ref=search&v=101"></a><span>1.5K likes</span></article>
    <article><a href="https://m.facebook.com/alice/videos/101/"></a></article>
    <article><a href="/alice/videos/demo/202"></a><span>Sponsored</span></article>
    <a href="/reel/303/?ref=feed"></a>
    <a href="/photo.php?fbid=404&set=demo"><img alt="晨光"></a>
    <a href="/alice/photos/a.123/505/"></a>
    <a href="/permalink.php?id=66&story_fbid=606&ref=search"></a>
    <a href="/search/posts/?q=foo"></a><a href="/photo/"></a>
    <a href="/reel/audio/707"></a><a href="https://other.com/alice/posts/808"></a>
    <a href="https://facebook.com.other.com/reel/909/"></a>
  </main>`, url);
  assert.deepEqual(cards.map((c) => [c.key, c.media]), [
    ["101", "video"], ["202", "video"], ["303", "video"], ["404", "image"], ["505", "image"], ["606", "text"]
  ]);
  assert.equal(cards[0].url, "https://www.facebook.com/watch/?v=101");
  assert.equal(cards[0].likes, 1500);
  assert.equal(cards[1].ad, true);
  assert.equal(cards[3].title, "晨光");
  for (const card of cards) {
    assert.equal(facebookFeed.idOf(card.url), card.key);
    assert.equal(collectableInfo(card.url).collectable, true);
  }
  assert.equal(facebookFeed.idOf("https://m.facebook.com/groups/travel/permalink/505/?ref=share"), "505");
  assert.equal(facebookFeed.idOf("https://web.facebook.com/permalink.php?id=1&story_fbid=pfbidAb"), "pfbidAb");
  assert.equal(facebookFeed.idOf("https://other.com/watch/?v=1"), "");
  assert.equal(facebookFeed.idOf(url), "");
});

test("Facebook 区分账号选择、密码框、登录跳转、安全验证和空结果", () => {
  const wall = { cards: [], loginWall: true };
  assert.deepEqual(scan("<title>Facebook - 登录或注册</title><button>使用其他主页</button>"), wall);
  assert.deepEqual(scan('<input type="password"><a href="/reel/12"></a>'), wall);
  assert.deepEqual(scan("", "https://www.facebook.com/login/?next=abc"), wall);
  assert.deepEqual(scan("", "https://www.facebook.com/checkpoint/"), wall);
  assert.deepEqual(scan("<main></main>", facebookFeed.searchUrl("empty")), { cards: [], loginWall: false });
});

test("Facebook 单帖按目标编号读图文，忽略推荐视频、预加载和评论区", async () => {
  const target = "https://www.facebook.com/alice/posts/pfbidTarget";
  const result = await collectPage(target, `
    <article><a href="/bob/posts/22"></a><video src="https://video.fbcdn.net/other.mp4"></video>
      <div data-ad-preview="message"><a href="/alice/posts/pfbidTarget">推荐帖</a></div></article>
    <div role="article">
      <a href="/permalink.php?story_fbid=pfbidTarget&id=12"></a>
      <div role="article"><span>All reactions: 9</span><video></video>
        <a href="/photo/?fbid=41"><img src="https://img.fbcdn.net/comment.jpg"></a></div>
      <h2><a href="/alice">Alice</a></h2>
      <div data-ad-preview="message">目标正文</div>
      <a href="/photo/?fbid=42"><img src="https://img.fbcdn.net/target.jpg"></a>
      <span aria-label="所有心情：1.5万"></span>
    </div>`, target, (window) => {
    window.performance.getEntriesByType = () => [{ name: "https://video.fbcdn.net/preload.mp4" }];
  });
  assert.ok(result.ok, result.error);
  assert.equal(result.text, "目标正文");
  assert.equal(result.author, "Alice");
  assert.equal(result.extras.likes, 15000);
  assert.equal(result.videos.length, 0);
  assert.deepEqual(Array.from(result.images, (img) => img.url), ["https://img.fbcdn.net/target.jpg"]);
});

test("Facebook 搜索页和单帖都识别非链接懒加载多图，不计头像和评论", async () => {
  const html = `<main><article><a href="/alice/posts/123"><time>今天</time></a>
    <h3><img src="https://scontent.fbcdn.net/account.jpg"></h3><div data-ad-preview="message">图集</div>
    <img width="600" src="https://scontent.fbcdn.net/a.jpg">
    <img width="600" data-src="https://scontent.fbcdn.net/b.jpg" src="data:image/gif;base64,AA==">
    <article><img width="600" src="https://scontent.fbcdn.net/comment.jpg"></article></article></main>`;
  const { cards } = scan(html);
  const post = await collectPage("https://www.facebook.com/alice/posts/123", html);
  assert.equal(cards[0].imageCount, 2);
  assert.deepEqual(Array.from(post.images, img => img.url), ["https://scontent.fbcdn.net/a.jpg", "https://scontent.fbcdn.net/b.jpg"]);
});

test("Facebook 单帖识别同编号的视频地址，跳回登录或其他帖子不入库", async () => {
  const target = "https://www.facebook.com/watch/?v=888";
  const result = await collectPage("https://www.facebook.com/reel/888/",
    '<article><a href="/alice/videos/888/"></a><video src="https://video.fbcdn.net/target.mp4"></video></article>', target);
  assert.ok(result.ok, result.error);
  assert.equal(result.videos[0].url, "https://video.fbcdn.net/target.mp4");
  const reel = await collectPage("https://www.facebook.com/reel/888/",
    '<main><video><source src="https://video.fbcdn.net/clip.mp4"></video><span>10K likes</span></main>');
  assert.equal(reel.videos[0].url, "https://video.fbcdn.net/clip.mp4");
  assert.equal(reel.extras.likes, 10000);
  const login = await collectPage("https://www.facebook.com/login/", '<meta property="og:description" content="Sign up">', target);
  assert.equal(login.needLogin, true);
  const other = '<article><a href="/bob/posts/22"></a><div data-ad-preview="message">其他帖子</div></article>';
  for (const url of [target, "https://www.facebook.com/", "https://www.facebook.com/bob/posts/22"]) {
    const res = await collectPage(url, other, target);
    assert.equal(res.ok, false);
    assert.match(res.error, /目标 Facebook/);
  }
});

test("Facebook 在已打开的帖子上直接采集，保留无时间链接的正文、图集和公开摘要", async () => {
  const text = await collectPage("https://www.facebook.com/alice/posts/789",
    '<div role="article"><div dir="auto">周末出游日记</div><div dir="auto">所有心情</div></div>');
  assert.equal(text.text, "周末出游日记");
  assert.equal(text.extras.likes, -1);
  const album = await collectPage("https://www.facebook.com/permalink.php?story_fbid=123&id=456", `
    <div role="article"><div data-ad-preview="message"><div dir="auto">旅行图集</div></div>
      <a href="/photo.php?fbid=7"><img src="https://img.fbcdn.net/one.jpg"></a>
      <a href="/photo.php?fbid=8"><img src="https://img.fbcdn.net/two.jpg"></a>
    </div>`);
  assert.equal(album.kind, "gallery");
  assert.equal(album.images.length, 2);
  const url = "https://www.facebook.com/photo.php?fbid=79";
  const photo = await collectPage(url, `
    <meta property="og:url" content="https://www.facebook.com/photo/?fbid=79">
    <meta property="og:title" content="Alice"><meta property="og:description" content="公共相片">
    <meta property="og:image" content="https://img.fbcdn.net/pic.jpg"><form id="login_form"></form>`);
  assert.ok(photo.ok, photo.error);
  assert.equal(photo.text, "公共相片");
  assert.equal(photo.images[0].url, "https://img.fbcdn.net/pic.jpg");
  assert.equal(photo.loggedOut, true);
});
