import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { douyinFeed as feed } from "../shared/feed-douyin.js";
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

test("抖音精选从网格 div 读长编号、标题、作者、赞数，过滤侧栏和同一作品的重复链接", () => {
  assert.equal(feed.homeUrl(), "https://www.douyin.com/jingxuan");
  const { cards, loginWall } = scan(`<button>登录</button><aside><a href="/video/22222222">侧栏</a></aside>
    <div class="jingxuan-scroll-element">
      <div class="discover-video-card-item" id="7719097071722106122">
        <div class="waterfall-videoCardContainer jingxuanVideoCard" href="//www.douyin.com/video/7719097071722106122?x=1">
          <span>05:22</span><span class="semi-icon"></span><span>12.8万</span>
          <div><span>放学后的旅行 #vlog</span></div><span>@小王·</span><span> · 11月27日</span>
        </div>
      </div>
      <a href="/jingxuan?modal_id=7719097071722106122">查看</a>
      <div class="discover-video-card-item" id="7719097071722106123">
        <div href="/note/7719097071722106123"><img alt="画册"><span>广告</span></div>
      </div>
    </div>`, feed.homeUrl(), (doc) => {
      // jsdom 不做排版，手动给出浏览器中可读到的各行文字。
      doc.querySelector(".jingxuan-scroll-element").querySelector(feed.cardSelector).innerText = "05:22\n12.8万\n放学后的旅行 #vlog\n@小王·\n · 11月27日";
    });
  assert.equal(loginWall, false);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], {
    key: "7719097071722106122", url: "https://www.douyin.com/video/7719097071722106122",
    title: "放学后的旅行 #vlog", author: "小王", likes: 128000, ad: false, adLabel: "", media: "video"
  });
  assert.equal(cards[1].media, "image");
  assert.equal(cards[1].likes, -1);
  assert.equal(cards[1].adLabel, "广告");
  assert.equal(cards[1].title, "画册");
});

test("抖音搜索识别视频、图文和作品弹窗，跳过直播、用户主页和站外地址", () => {
  const url = feed.searchUrl("旅行 & #猫");
  assert.equal(url, "https://www.douyin.com/search/%E6%97%85%E8%A1%8C%20%26%20%23%E7%8C%AB?type=video");
  const { cards } = scan(`<ul>
    <li data-e2e="search-video-item"><a href="/video/12345678"></a><a href="/video/12345678?from=search">
      <span data-e2e="video-desc">旅途</span></a><a href="/user/demo">@旅行者</a>
      <div data-e2e="like-count">1,234</div></li>
    <li><a href="/search/猫?type=video&amp;modal_id=22345678"><span>图文</span><img alt="旅行图集"></a>
      <span aria-label="推广"></span><span aria-label="点赞 1.2w"></span></li>
    <li><a href="/slides/32345678/"></a><span>85条评论</span></li>
    <li data-aweme-id="42345678"><video></video><span class="like-count">0</span></li>
    <li data-aweme-id="52345678"><a href="/video/62345678">编号已变化</a></li>
    <li><a href="/user/999999999"></a><a href="/video/123"></a></li>
    <li><a href="https://notdouyin.com/video/55555555"></a><a href="https://live.douyin.com/88888888"></a></li>
  </ul>`, url);
  assert.deepEqual(cards.map((c) => [c.key, c.media, c.likes]), [
    ["12345678", "video", 1234], ["22345678", "image", 12000], ["32345678", "image", -1], ["42345678", "video", 0]
  ]);
  assert.equal(cards[0].author, "旅行者");
  assert.equal(cards[0].title, "旅途");
  assert.equal(cards[1].ad, true);
  assert.equal(cards[1].url, "https://www.douyin.com/note/22345678");
  for (const card of cards) {
    assert.equal(feed.idOf(card.url), card.key);
    assert.ok(collectableInfo(card.url).collectable);
  }
  assert.equal(feed.idOf("https://www.iesdouyin.com/share/video/12345678/"), "12345678");
  assert.equal(feed.idOf("https://www.douyin.com/user/demo?modal_id=12345678"), "12345678");
  assert.equal(feed.idOf("https://evil.com/?url=https://www.douyin.com/video/12345678"), "");
  assert.equal(feed.idOf(url), "");
});

test("抖音区分空结果、扫码登录及安全验证页", () => {
  const wall = { cards: [], loginWall: true };
  assert.deepEqual(scan("<div>登录后即可搜索更多精彩视频</div><div>扫码登录</div>", feed.searchUrl("猫")), wall);
  assert.deepEqual(scan('<div id="login-panel-new"></div>'), wall);
  assert.deepEqual(scan('<div id="captcha_container"></div>'), wall);
  assert.deepEqual(scan("<p>没有相关结果</p>", feed.searchUrl("猫")), { cards: [], loginWall: false });
});

test("抖音单帖按编号取内嵌作品，区分隐藏和零赞，重定向时不采其他视频", async () => {
  const target = "https://www.douyin.com/video/12345678";
  const item = { aweme_id: "12345678", desc: "旅行", author: { nickname: "阿明" } };
  const other = { ...item, aweme_id: "123456789", desc: "其他作品" };
  for (const [statistics, likes] of [[{}, -1], [{ digg_count: 0 }, 0], [{ diggCount: 100 }, 100]]) {
    const res = await collectPage(target, "", target, (window) => {
      window.__INITIAL_STATE__ = { data: [other, { ...item, statistics }] };
      window.XMLHttpRequest = class {
        open() {}
        send() { this.onerror(); }
      };
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.text, "旅行");
    assert.equal(res.extras.likes, likes);
  }
  const redirect = await collectPage(feed.homeUrl(), '<video></video><div data-e2e="video-desc">推荐</div>', target);
  assert.equal(redirect.ok, false);
  assert.match(redirect.error, /目标抖音/);
  const login = await collectPage("https://www.douyin.com/login", '<meta name="description" content="登录">', target);
  assert.equal(login.needLogin, true);
});
