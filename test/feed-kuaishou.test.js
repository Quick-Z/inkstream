import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { kuaishouFeed as feed } from "../shared/feed-kuaishou.js";
import { collectableInfo } from "../shared/collect-core.js";
import { collectPage } from "./collect-page.js";

function scan(html, url = feed.homeUrl(), setup) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
  try {
    setup?.(window.document);
    return structuredClone(window.eval(`(${feed.scan})()`));
  } finally {
    window.close();
  }
}

test("快手发现从卡片读标题和喜欢数，跳过导航、站外地址，按作品去重", () => {
  assert.equal(feed.homeUrl(), "https://www.kuaishou.com/?isHome=1");
  const { cards, loginWall } = scan(`
    <nav><a href="/short-video/menu">导航</a></nav>
    <div class="video-card video-item vertical">
      <a class="video-card-main" href="https://www.kuaishou.com/short-video/3xabc-A_B?from=home">
        <h5 class="video-info-title">厨房的日常</h5>
        <i class="icon play-icon"></i><span class="info-text">1.2万播放</span>
        <i class="icon like-icon"></i><span class="info-text">2871喜欢</span>
      </a>
    </div>
    <div class="video-card"><a href="/photo/1234/3xabc-A_B"></a></div>
    <div class="video-card" data-photo-id="3xOld"><a href="/short-video/3xUpdated">编号已变化</a></div>
    <div class="video-card"><a href="/short-video/3xSecond"><h5>新片</h5></a>
      <span aria-label="广告"></span><span class="info-text">1,200播放</span><a href="/profile/abc">@小王</a>
    </div>
    <a href="https://notkuaishou.com/short-video/bad"></a><a href="/profile/abc"></a>
    <a href="/short-video/bad/other"></a><a href="/short-video/"></a>
    <aside><a href="/short-video/sidebar">推荐</a></aside>
    <div>想看更多视频，快去登录吧～</div>`);
  assert.equal(loginWall, false);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], {
    key: "3xabc-A_B", url: "https://www.kuaishou.com/short-video/3xabc-A_B",
    title: "厨房的日常", author: "", ad: false, adLabel: "", likes: 2871, media: "video"
  });
  assert.equal(cards[1].author, "小王");
  assert.equal(cards[1].adLabel, "广告");
  assert.equal(cards[1].likes, -1);
  for (const card of cards) {
    assert.equal(feed.idOf(card.url), card.key);
    assert.ok(collectableInfo(card.url).collectable);
  }
  assert.equal(feed.idOf("https://kuaishou.com/photo/1234/3xabc-A_B?from=profile"), "3xabc-A_B");
  assert.equal(feed.idOf("https://www.kuaishou.com/new-reco?photoId=3xabc-A_B"), "3xabc-A_B");
  assert.equal(feed.idOf("https://evil.com/?url=https://www.kuaishou.com/short-video/fake"), "");
  assert.equal(feed.idOf("https://www.kuaishou.com/profile/123"), "");
});

test("快手搜索只取已渲染卡片对应的作品编号，顺序错开、循环引用、缺少链接时仍按卡片匹配", () => {
  const url = feed.searchUrl("旅行 & #猫");
  assert.equal(url, "https://www.kuaishou.com/search/%E6%97%85%E8%A1%8C%20%26%20%23%E7%8C%AB");
  assert.equal(feed.world, "MAIN");
  const { cards, loginWall } = scan(`<div id="app">
    <div class="photo-card" data-like-count="⭐ 10万"><div class="cover"><img class="cover-img" alt="封面"></div>
      <div class="caption">旅行日记</div><div class="user"><span class="name">旅行者</span></div><div class="like">10万</div>
    </div>
    <div class="photo-card" data-like-count="⭐ 8.7万"><img class="cover-img" alt="看海"></div>
    <div class="photo-card" data-photo-id="3xThree"><div class="like">0</div><span>推广</span></div>
    <div class="photo-card"><div class="caption">无编号的占位卡片</div></div>
    <div class="login-container">想看更多视频，快去登录吧～</div>
  </div>`, url, (doc) => {
    const [first, second] = doc.querySelectorAll(feed.cardSelector);
    const item = (el, photo) => ({ el, props: { feed: { photo } } });
    const root = { children: [] };
    root.children.push(
      item(second, { id: "3xTwo" }),
      item(doc.createElement("div"), { id: "3xOffscreen" }),
      { component: { subTree: item(first, { id: "3xOne", likeCount: 100300 }) } },
      root
    );
    doc.querySelector("#app")._vnode = root;
  });
  assert.equal(loginWall, false);
  assert.deepEqual(cards.map((c) => [c.key, c.likes, c.title]), [
    ["3xOne", 100300, "旅行日记"], ["3xTwo", 87000, "看海"], ["3xThree", 0, ""]
  ]);
  assert.equal(cards[0].author, "旅行者");
  assert.equal(cards[2].ad, true);
});

test("快手登录和验证页提示手动操作，空搜索不误报", () => {
  const wall = { cards: [], loginWall: true };
  assert.deepEqual(scan('<div class="login-dialog"></div>'), wall);
  assert.deepEqual(scan("", "https://www.kuaishou.com/verify"), wall);
  assert.deepEqual(scan("<p>登录后即可搜索</p>", feed.searchUrl("猫")), wall);
  assert.deepEqual(scan("<button>登录</button><p>暂无搜索结果</p>", feed.searchUrl("猫")), { cards: [], loginWall: false });
});

test("快手单帖按完整编号和作者引用读取，忽略缓存里相似编号的推荐作品", async () => {
  const target = "https://www.kuaishou.com/short-video/3xAbc";
  for (const [numbers, likes] of [[{}, -1], [{ realLikeCount: 0, likeCount: 100 }, 0], [{ likeCount: "456" }, 456]]) {
    const res = await collectPage(target, "", target, (window) => {
      // 页面上的 Apollo 缓存使用 type=id，另有版本使用 __ref。
      const ref = (id) => likes === 0 ? { __ref: id } : { type: "id", generated: false, id };
      window.__APOLLO_STATE__ = { defaultClient: {
        "VisionVideoDetailPhoto:3xAbcd": { id: "3xAbcd", caption: "推荐" },
        "VisionVideoDetailAuthor:foo": { id: "foo", name: "推荐作者" },
        "VisionVideoDetailPhoto:3xAbc": { id: "3xAbc", caption: "旅行", photoUrl: "https://example.org/video.mp4", ...numbers },
        "VisionVideoDetailAuthor:bar": { id: "bar", name: "旅行者" },
        "$ROOT_QUERY.visionVideoDetail(3xAbc)": {
          photo: ref("VisionVideoDetailPhoto:3xAbc"), author: ref("VisionVideoDetailAuthor:bar")
        }
      } };
    });
    assert.ok(res.ok, res.error);
    assert.equal(res.title, "旅行");
    assert.equal(res.author, "旅行者");
    assert.equal(res.authorUrl, "https://www.kuaishou.com/profile/bar");
    assert.equal(res.videos[0].url, "https://example.org/video.mp4");
    assert.equal(res.extras.likes, likes);
  }
  const redirect = await collectPage(feed.homeUrl(), '<h5 class="video-info-title">其他推荐</h5><video></video>', target);
  assert.equal(redirect.ok, false);
  assert.match(redirect.error, /目标快手/);
  const login = await collectPage("https://www.kuaishou.com/login", '<meta name="description" content="快手登录">', target);
  assert.equal(login.needLogin, true);
});
