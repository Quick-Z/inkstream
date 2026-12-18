import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { collectableInfo } from "../shared/collect-core.js";
import { pinterestFeed as feed } from "../shared/feed-pinterest.js";
import { collectPage } from "./collect-page.js";

function scan(html, url = feed.homeUrl()) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
  try {
    return structuredClone(window.eval(`(${feed.scan})()`));
  } finally {
    window.close();
  }
}

test("Pinterest 首页按长编号去重，标题、作者、赞和广告只从本格读取", () => {
  assert.equal(feed.homeUrl(), "https://www.pinterest.com/");
  const { cards, loginWall } = scan(`<main>
    <div data-test-id="pinWrapper">
      <div data-test-id="one-tap-desktop"><a href="/pin/123456789012345678/?src=home"><img alt="缩略图"></a></div>
      <div data-test-id="pinrep-footer"><a href="/pin/123456789012345678/"><h3>海边散步</h3></a>
        <a href="/summer/">Summer</a><span>10K saves</span></div>
    </div>
    <div data-grid-item="true">
      <a href="https://jp.pinterest.com/pin/2026-summer--123456789012345679/#photo"><img alt="夜景"></a>
      <div data-test-id="pinrep-video"></div><span>Promoted by Summer</span><div aria-label="1.2K likes"></div>
    </div>
    <a href="/pin/123456789012345679/"></a>
    <aside><a href="/pin/42/"></a></aside>
  </main>`);
  assert.equal(loginWall, false);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], {
    key: "123456789012345678", url: "https://www.pinterest.com/pin/123456789012345678/",
    title: "海边散步", author: "Summer", ad: false, adLabel: "", likes: -1, media: "image"
  });
  assert.deepEqual(cards[1], {
    key: "123456789012345679", url: "https://www.pinterest.com/pin/123456789012345679/",
    title: "夜景", author: "", ad: true, adLabel: "Promoted by Summer", likes: 1200, media: "video"
  });
  for (const c of cards) {
    assert.equal(feed.idOf(c.url), c.key);
    assert.equal(collectableInfo(c.url).collectable, true);
  }
});

test("Pinterest 搜索逐格采集，过滤编辑页、站外和非作品链接", () => {
  const url = feed.searchUrl("海 & 风");
  assert.equal(url, "https://www.pinterest.com/search/pins/?q=%E6%B5%B7%20%26%20%E9%A3%8E");
  const { cards } = scan(`<main><article>
    <a href="/pin/91/"><img alt="海"></a>
    <a href="/pin/92/" aria-label="广告"><video></video><span>1.2万赞</span></a>
    <a href="/pin/91/edit/"></a><a href="/pin/93a/"></a>
    <a href="/ideas/"></a><a href="https://notpinterest.com/pin/95/"></a>
    <a href="/search/pins/?q=/pin/96/"></a>
  </article></main>`, url);
  assert.deepEqual(cards.map((c) => [c.key, c.media, c.ad, c.likes]), [
    ["91", "image", false, -1], ["92", "video", true, 12000]
  ]);
  assert.equal(feed.idOf("https://jp.pinterest.com/pin/city--91/?src=share"), "91");
  assert.equal(feed.idOf("https://notpinterest.com/pin/91/"), "");
  assert.equal(feed.idOf(url), "");
});

test("Pinterest 登录弹窗带示例 Pin，不能当成搜索结果", () => {
  const wall = { cards: [], loginWall: true };
  assert.deepEqual(scan('<input type="password">'), wall);
  assert.deepEqual(scan("", "https://www.pinterest.com/login/?next=/"), wall);
  assert.deepEqual(scan(`<div role="dialog" data-test-id="giftWrap">
    <div data-test-id="one-tap-desktop"><a href="/pin/123/"></a></div>
    <div data-test-id="pinrep-footer"><a href="/pin/123/"></a></div>
  </div>`, feed.searchUrl("风景")), wall);
  assert.deepEqual(scan("<main></main>", feed.searchUrl("空")), { cards: [], loginWall: false });
});

test("Pinterest 视频还没播放时读封面地址和时长，只有链接时保持类型未知", () => {
  const { cards } = scan(`<main>
    <div data-test-id="pinWrapper">
      <div data-test-id="one-tap-desktop">
        <a href="/pin/111/"><img src="https://i.pinimg.com/236x/one.jpg"></a>
        <div><span>0:25</span></div>
      </div>
      <div data-test-id="pinrep-footer"><a href="/pin/111/">清晨</a></div>
    </div>
    <a href="/pin/222/"><img src="https://i.pinimg.com/videos/thumbnails/originals/two.jpg"></a>
    <a href="/pin/333/"></a>
    <div data-test-id="pinWrapper"><a href="/pin/444/"><img alt="照片"></a><h3>10:25</h3></div>
  </main>`);
  assert.equal(cards[0].title, "清晨");
  assert.deepEqual(cards.map((c) => c.media), ["video", "video", "", "image"]);
});

test("Pinterest 单帖从推荐中取目标 Pin，兼容短链、标题路径和未知赞数", async () => {
  const target = "https://www.pinterest.com/pin/234/";
  const data = [
    { id: "123", title: "其他推荐", imageLargeUrl: "https://example.com/recommended.jpg" },
    { entityId: "234", title: "花园", imageSpec_736x: { url: "https://i.pinimg.com/736x/pin.jpg" }, link: "https://example.com/" }
  ];
  for (const requested of [target, "https://pin.it/abc"]) {
    const res = await collectPage("https://www.pinterest.com/pin/2026-summer--234/",
      `<script type="application/json">${JSON.stringify(data)}</script>`, requested);
    assert.ok(res.ok, res.error);
    assert.equal(res.url, target);
    assert.equal(res.title, "花园");
    assert.equal(res.images[0].url, "https://i.pinimg.com/originals/pin.jpg");
    assert.equal(res.extras.likes, -1);
    assert.equal(res.extras.link, "https://example.com/");
  }
});

test("Pinterest 失效链接不能保存登录页或其他作品", async () => {
  const target = "https://www.pinterest.com/pin/123/";
  const html = '<meta property="og:title" content="Pinterest"><meta property="og:image" content="https://example.com/x.jpg">';
  const login = await collectPage("https://www.pinterest.com/login/?next=/pin/123/", html, target);
  assert.equal(login.ok, false);
  assert.equal(login.needLogin, true);
  for (const url of [feed.homeUrl(), "https://www.pinterest.com/pin/999/"]) {
    const res = await collectPage(url, html, target);
    assert.equal(res.ok, false);
    assert.match(res.error, /目标 Pinterest/);
  }
});

test("Pinterest 缩略图没标视频时，详情仍能取到原视频和赞数", async () => {
  const { cards: [card] } = scan('<a href="/pin/77/"><img alt="封面"></a>');
  assert.equal(card.media, "image");
  const pin = {
    entityId: "77", likeCount: 33, imageLargeUrl: "https://example.com/poster.jpg",
    videos: { videoList: { v720P: { url: "https://example.com/video.mp4" } } }
  };
  const res = await collectPage(card.url,
    `<script>window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__("Pin",${JSON.stringify({ data: pin })})</script>`);
  assert.ok(res.ok, res.error);
  assert.equal(res.extras.likes, 33);
  assert.equal(res.kind, "video");
  assert.equal(res.videos[0].url, "https://example.com/video.mp4");
  assert.equal(res.images.length, 0);
});
