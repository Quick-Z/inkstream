import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { collectableInfo } from "../shared/collect-core.js";
import { threadsFeed as feed } from "../shared/feed-threads.js";
import { collectPage } from "./collect-page.js";

function scan(html, url = feed.homeUrl()) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
  try {
    return structuredClone(window.eval(`(${feed.scan})()`));
  } finally {
    window.close();
  }
}

test("Threads 公开首页可读，按时间链接定位，只取本帖的正文、图片和点赞数", () => {
  assert.equal(feed.homeUrl(), "https://www.threads.com/");
  const { cards, loginWall } = scan(`<nav><a href="/login">登录</a></nav><main>
    <div data-pressable-container="true">
      <a href="/@other/post/Linked">链接</a>
      <a href="/@alice.d"><span dir="auto">alice.d</span><img alt="头像"></a>
      <span dir="auto"><a href="/@alice.d/post/Ab_c-1?xmt=1"><time>2026-12-7</time></a></span>
      <span dir="auto">海边 <a href="/search?q=旅行">#旅行</a></span>
      <a href="/@alice.d/post/Ab_c-1/media"><img alt="日出"></a>
      <div data-pressable-container="true">
        <a href="/@other/post/Quoted"><time>昨天</time></a><span>Sponsored</span>
        <span dir="auto">引用帖</span><video></video><button aria-label="800 likes"></button>
      </div>
      <div role="button"><svg role="img"><title>表示心动</title></svg><span dir="auto">53</span></div>
      <div role="button"><svg><title>回复</title></svg><span dir="auto">200</span></div>
    </div>
    <article>
      <a href="/@bob/post/Second"><time>2h</time></a><span dir="auto">春天</span>
      <a href="/@bob"><img alt="Bob"></a><blockquote><video></video></blockquote>
      <button><svg aria-label="Like"></svg></button><button aria-label="Reply">98</button>
    </article>
    <aside><a href="/@other/post/Sidebar"></a></aside>
  </main>`);
  assert.equal(loginWall, false);
  assert.deepEqual(cards, [
    { key: "Ab_c-1", url: "https://www.threads.com/@alice.d/post/Ab_c-1", title: "海边 #旅行",
      author: "alice.d", ad: false, adLabel: "", likes: 53, media: "image" },
    { key: "Second", url: "https://www.threads.com/@bob/post/Second", title: "春天",
      author: "bob", ad: false, adLabel: "", likes: -1, media: "text" }
  ]);
});

test("Threads 关键词结果识别旧域名、图片页和短链接，按区分大小写的帖子编号去重", () => {
  const url = feed.searchUrl("海 & 风");
  assert.equal(url, "https://www.threads.com/search?q=%E6%B5%B7%20%26%20%E9%A3%8E");
  const { cards } = scan(`<div data-pagelet="threads_search_results_0">
    <div data-pressable-container="true">
      <a href="https://www.threads.net/@travel/post/Demo/media?xmt=1"><video></video></a>
      <span>Sponsored</span><button><svg aria-label="Like"></svg><span>1.2万</span></button>
    </div>
    <article><a href="/t/demo/"><time>昨天</time></a><a href="/@writer">writer</a>
      <span dir="auto">旅行</span><button aria-label="1,234 likes"></button></article>
    <a href="/t/Demo"></a><a href="/@writer/post/demo"></a>
    <a href="https://notthreads.com/@travel/post/Foreign"></a>
    <a href="/@user"></a><a href="/@user/post/Wrong/likes"></a>
  </div>`, url);
  assert.deepEqual(cards.map((c) => [c.key, c.url, c.media, c.adLabel, c.likes, c.author]), [
    ["Demo", "https://www.threads.com/@travel/post/Demo", "video", "Sponsored", 12000, "travel"],
    ["demo", "https://www.threads.com/t/demo", "text", "", 1234, "writer"]
  ]);
  for (const c of cards) {
    assert.equal(feed.idOf(c.url), c.key);
    assert.equal(collectableInfo(c.url).collectable, true);
  }
  assert.equal(feed.idOf("https://threads.net/@a/post/Demo/media?xmt=1"), "Demo");
  assert.equal(feed.idOf("https://notthreads.com/@a/post/Demo"), "");
  assert.equal(feed.idOf(url), "");
});

test("Threads 区分登录验证、登录弹窗和空结果", () => {
  const wall = { cards: [], loginWall: true };
  assert.deepEqual(scan("", "https://www.threads.com/login?next=/"), wall);
  assert.deepEqual(scan("", "https://www.threads.com/challenge/"), wall);
  assert.deepEqual(scan('<div role="dialog"><a href="/login">登录</a></div><a href="/@other/post/Test"></a>'), wall);
  assert.deepEqual(scan("<main></main>", feed.searchUrl("空")), { cards: [], loginWall: false });
});

test("Threads 视频加载前有播放图标，只有链接时保留未知类型", () => {
  const { cards } = scan(`<main>
    <article>
      <a href="/@a/post/One"><time>2h</time></a><a href="/@a/post/One/media"><img alt="封面"></a>
      <button><svg><title>播放视频</title></svg></button>
    </article>
    <article><a href="/@b/post/Two/media"></a></article>
    <a href="/@c/post/Three"></a>
  </main>`);
  assert.deepEqual(cards.map((c) => c.media), ["video", "", ""]);
});

test("Threads 单帖按编号读出目标内容，隐藏赞数和未返回赞数都保留未知值", async () => {
  const url = "https://www.threads.com/@alice/post/Demo";
  const data = { user: { username: "alice" }, code: "Demo", caption: { text: "海边" } };
  for (const [extra, expected] of [[{}, -1], [{ like_count: 0, like_and_view_counts_disabled: true }, -1], [{ like_count: 0 }, 0]]) {
    const posts = [{ ...data, code: "demo", caption: { text: "其他推荐" } }, { ...data, ...extra }];
    const res = await collectPage(url, `<script type="application/json" data-sjs>${JSON.stringify(posts)}</script>`,
      "https://threads.net/t/Demo");
    assert.ok(res.ok, res.error);
    assert.equal(res.url, url);
    assert.equal(res.text, "海边");
    assert.equal(res.extras.likes, expected);
  }
});

test("Threads 只有配文摘要时，按原帖编号补齐媒体链接里的图，不取推荐帖", async () => {
  const url = "https://www.threads.com/@alice/post/Demo";
  const data = { user: { username: "alice" }, code: "Demo", caption: { text: "海边" } };
  const res = await collectPage(url, `<script type="application/json">${JSON.stringify(data)}</script>
    <a href="/@alice/post/Demo/media"><img src="https://scontent.fbcdn.net/a.jpg"><img data-src="https://scontent.fbcdn.net/b.jpg"></a>
    <a href="/@alice/post/Other/media"><img src="https://scontent.fbcdn.net/other.jpg"></a>`);
  assert.deepEqual(Array.from(res.images, img => img.url), ["https://scontent.fbcdn.net/a.jpg", "https://scontent.fbcdn.net/b.jpg"]);
});

test("Threads 单帖失效时不能采到登录文案、其他帖子或首页推荐", async () => {
  const target = "https://www.threads.com/@alice/post/Demo";
  const html = '<meta property="og:description" content="Threads">';
  const login = await collectPage("https://www.threads.com/login?next=/@alice/post/Demo", html, target);
  assert.equal(login.ok, false);
  assert.equal(login.needLogin, true);
  for (const url of [feed.homeUrl(), "https://www.threads.com/@other/post/demo"]) {
    const res = await collectPage(url, html, target);
    assert.equal(res.ok, false);
    assert.match(res.error, /目标 Threads/);
  }
});

test("Threads 无配文的视频帖也可采集，保留单帖赞数", async () => {
  const data = {
    user: { username: "alice" }, code: "One", like_count: 300,
    video_versions: [{ url: "https://example.com/video.mp4" }]
  };
  const res = await collectPage("https://www.threads.com/@alice/post/One",
    `<script type="application/json">${JSON.stringify(data)}</script>`);
  assert.ok(res.ok, res.error);
  assert.equal(res.extras.likes, 300);
  assert.equal(res.kind, "video");
  assert.equal(res.videos[0].url, "https://example.com/video.mp4");
});
