import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readVisiblePost } from "../shared/visible-post.js";

// 单独序列化函数，在没有模块作用域的页面里执行。用微任务推进等待，避免每个空页面真的等待数秒。
async function read(platform, url, html, { media, setup, tick, expected = url } = {}) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
  try {
    const fail = () => assert.fail("不应访问网络、登录态或页面私有数据");
    window.fetch = window.XMLHttpRequest = fail;
    for (const name of ["localStorage", "__INITIAL_STATE__"]) Object.defineProperty(window, name, { get: fail });
    Object.defineProperty(window.document, "cookie", { get: fail });
    window.performance.getEntriesByType = fail;
    let waits = 0;
    window.setTimeout = (resolve) => queueMicrotask(() => {
      tick?.(window, ++waits);
      resolve();
    });
    setup?.(window);
    const injected = window.eval(`(${readVisiblePost.toString()})`);
    return structuredClone(await injected(platform, expected, media));
  } finally {
    window.close();
  }
}

const note = "https://www.xiaohongshu.com/explore/abc123?source=home#note";
const tweet = "https://x.com/author/status/123";
const reel = "https://www.instagram.com/reel/AbC/";

test("隔离注入只读可见字段，默认不访问媒体地址、脚本或页面状态", async () => {
  const result = await read("xhs", note, `
    <meta property="og:description" content="摘要"><title>网页标题</title>
    <style>.concealed {display: none}</style><input type="password" hidden>
    <div id="noteContainer">
      <div class="author-wrapper"><span class="username">作者<span hidden>隐藏</span></span></div>
      <h1 id="detail-title">标题</h1><div id="detail-desc">第一行<br>第二行 <a href="/tag">#日记</a>
        <script type="application/json">{"text":"隐藏正文"}</script><style>.a {color:red}</style>
        <p hidden>隐藏</p><p aria-hidden="true">隐藏</p><p class="concealed">隐藏</p>
        <span style="visibility:hidden">隐藏</span><div style="opacity:0"><p>隐藏</p></div>
        <div style="content-visibility:hidden">隐藏</div><details>折叠</details><div inert>不可读</div>
        <div style="filter:blur(8px)">模糊</div><button>展开全文</button>
        <section class="comments"><p>评论</p></section><div class="recommendations">推荐</div>
      </div><div class="swiper-slide"><img src="https://img.example/visible.jpg"></div>
    </div><div class="note-container" aria-hidden="true"><div id="detail-desc">其他帖子</div></div>`, {
    setup(window) {
      for (const node of window.document.querySelectorAll("script, img")) {
        const fail = () => assert.fail("禁止读取脚本或未选择的媒体");
        for (const key of ["src", "currentSrc", "textContent", "innerText"]) Object.defineProperty(node, key, { get: fail });
      }
    }
  });
  assert.deepEqual(result, { ok: true, title: "标题", author: "作者", text: "第一行\n第二行 #日记", images: [], videos: [] });
});

test("X 按时间链接找目标帖，过滤引用、嵌套回复、侧栏和推荐，不改图片参数", async () => {
  const result = await read("x", tweet, `
    <aside><article><a href="/author/status/123"></a><div data-testid="tweetText">侧栏</div></article></aside>
    <article data-testid="tweet"><a href="/other/status/456"><time></time></a>
      <div data-testid="tweetText"><a href="/author/status/123">引用目标的另一帖</a></div></article>
    <article data-testid="tweet"><div data-testid="User-Name"><a href="/author">作者</a></div>
      <a href="/author/status/123?ref=home"><time></time></a><div data-testid="tweetText">正<b>文</b></div>
      <div data-testid="tweetPhoto"><img alt="海" src="https://pbs.twimg.com/media/photo?format=jpg&amp;name=small"></div>
      <div data-testid="quoteTweet"><div data-testid="tweetText">引用帖</div><video src="https://video.twimg.com/quote.mp4"></video></div>
      <article><div data-testid="tweetText">回复</div><video src="https://video.twimg.com/reply.mp4"></video></article>
    </article>`, { media: true });
  assert.deepEqual(result, { ok: true, title: "正文", author: "作者", text: "正文", images: [{ url: "https://pbs.twimg.com/media/photo?format=jpg&name=small", alt: "海" }], videos: [] });
});

test("Facebook 识别永久链接，不采正文链接指向的其他帖或评论", async () => {
  const result = await read("facebook", "https://www.facebook.com/alice/posts/pfbidTarget", `
    <article><a href="/bob/posts/22"></a><div data-ad-preview="message"><a href="/alice/posts/pfbidTarget">错误</a></div></article>
    <div role="article"><a href="/permalink.php?story_fbid=pfbidTarget&id=12"></a>
      <h2><a href="/alice">Alice</a></h2><div data-ad-preview="message">目标</div>
      <div role="article"><div data-ad-preview="message">评论</div><video src="https://video.fbcdn.net/other.mp4"></video></div>
      <a href="/photo/?fbid=42"><img src="https://img.fbcdn.net/target.jpg"></a></div>`, { media: true });
  assert.equal(result.text, "目标");
  assert.equal(result.author, "Alice");
  assert.deepEqual(result.images, [{ url: "https://img.fbcdn.net/target.jpg", alt: "" }]);
  assert.deepEqual(result.videos, []);
});

test("Instagram 只读当前展示的 HTTPS 媒体，排除限制下载、加密、流、未选中的资源和头像", async () => {
  const result = await read("instagram", reel, `<article><header><a href="/demo/"><img src="https://cdn.example/head.jpg">demo</a></header>
    <h1>配文</h1><img id="photo" alt="图" src="https://cdn.example/default.jpg" data-src="https://cdn.example/original.jpg">
    <img src="https://cdn.example/selected.jpg?size=400"><img hidden src="https://cdn.example/hidden.jpg">
    <img data-src="https://cdn.example/lazy.jpg"><img width="20" src="https://cdn.example/icon.png">
    <img src="data:image/png;base64,AA"><img src="http://cdn.example/not-secure.jpg"><img src="https://me@cdn.example/pic.jpg">
    <video src="https://cdn.example/file.mp4?a=1%2F2&amp;b=3"></video>
    <video controlslist="noplaybackrate nodownload" src="https://cdn.example/locked.mp4"></video>
    <video data-encrypted src="https://cdn.example/file2.mp4"></video><video id="keys" src="https://cdn.example/file3.mp4"></video>
    <video src="blob:https://cdn.example/id"><source src="https://cdn.example/undeclared.mp4"></video>
    <video src="https://cdn.example/live.m3u8?name=a.mp4"></video><video src="https://cdn.example/live.mpd"></video>
    <video src="https://cdn.example/movie.mp4?drm=1"></video><video src="https://cdn.example/segment.m4s"></video>
    <video hidden src="https://cdn.example/hidden.mp4"></video><video src="https://cdn.example/play?id=1"></video>
    <video id="blob" src="https://cdn.example/not-selected.mp4"></video>
    <section class="comments"><img src="https://cdn.example/comments.jpg"></section>
    </article><video src="https://cdn.example/outside.mp4"></video>`, {
    media: true,
    setup({ document }) {
      Object.defineProperty(document.querySelector("#photo"), "currentSrc", { value: "https://cdn.example/selected.jpg?size=400" });
      Object.defineProperty(document.querySelector("#blob"), "currentSrc", { value: "blob:https://cdn.example/some-id" });
      Object.defineProperty(document.querySelector("#keys"), "mediaKeys", { value: {} });
    }
  });
  assert.equal(result.author, "demo");
  assert.deepEqual(result.images, [{ url: "https://cdn.example/selected.jpg?size=400", alt: "图" }]);
  assert.deepEqual(result.videos, [{ url: "https://cdn.example/file.mp4?a=1%2F2&b=3" }]);
});

test("详情不含文字时不读取被裁切、禁用或透明区域的内容和媒体", async () => {
  const result = await read("wechat", "https://mp.weixin.qq.com/s/test", `
    <div id="activity-name">可见标题</div><div id="js_content">
      <div style="overflow:hidden;max-height:0px">折叠<img src="https://cdn.example/1.jpg"></div>
      <div id="cropped" style="overflow:hidden;max-height:30px">被裁掉的内容<img src="https://cdn.example/2.jpg"></div>
      <div aria-expanded="false">收起<img src="https://cdn.example/3.jpg"></div>
      <span style="font-size:0px">零字号</span><span style="color:transparent">透明</span>
      <span class="sr-only">仅辅助阅读</span><details><img src="https://cdn.example/4.jpg"></details>
    </div>`, {
    media: true,
    setup({ document }) {
      Object.defineProperties(document.querySelector("#cropped"), { clientHeight: { value: 30 }, scrollHeight: { value: 80 } });
    }
  });
  assert.deepEqual(result, { ok: true, title: "可见标题", author: "", text: "", images: [], videos: [] });
});

test("抖音详情只取当前轮播页和同区播放器，无法分辨播放器时跳过视频", async () => {
  for (const multiple of [true, false]) {
    const result = await read("douyin", "https://www.douyin.com/note/12345678", `
      <video src="https://cdn.example/other.mp4"></video><main>
        <div data-e2e="detail-video-info"><p data-e2e="video-desc">图集</p></div>
        <div data-e2e="note-container">
          <div class="swiper-slide"><img src="https://cdn.example/previous.jpg"></div>
          <div class="swiper-slide swiper-slide-active"><img src="https://cdn.example/active.jpg"></div>
          <div class="swiper-slide"><img src="https://cdn.example/next.jpg"></div>
        </div>
        <video src="https://cdn.example/current.mp4"></video>
        ${multiple ? '<video src="https://cdn.example/unknown.mp4"></video>' : ""}
      </main>`, { media: true });
    assert.deepEqual(result.images, [{ url: "https://cdn.example/active.jpg", alt: "" }]);
    assert.deepEqual(result.videos, multiple ? [] : [{ url: "https://cdn.example/current.mp4" }]);
  }
});

test("无外框的详情只信任作品播放器，页面上其他文章的视频不属于当前作品", async () => {
  const url = "https://www.douyin.com/video/12345678";
  const unrelated = await read("douyin", url, `
    <div data-e2e="detail-video-info"><h1>详情</h1></div>
    <article><video src="https://cdn.example/unrelated.mp4"></video></article>`, { media: true });
  assert.equal(unrelated.text, "详情");
  assert.deepEqual(unrelated.videos, []);
  const onlyPlayer = await read("douyin", url, `
    <div data-e2e="video-player"><video src="https://cdn.example/visible.mp4"></video></div>
    <video src="https://cdn.example/other.mp4"></video>`, { media: true });
  assert.deepEqual(onlyPlayer.videos, [{ url: "https://cdn.example/visible.mp4" }]);
  assert.equal(onlyPlayer.text, "");
});

test("标题或可见媒体单独存在也可保存来源，媒体开关必须明确开启", async () => {
  const title = await read("wechat", "https://mp.weixin.qq.com/s/test", '<h1 id="activity-name">图文</h1><div id="js_content" hidden>隐藏正文</div>');
  assert.deepEqual(title, { ok: true, title: "图文", author: "", text: "", images: [], videos: [] });
  const media = await read("instagram", reel, '<article><video src="https://cdn.example/a.mp4"></video></article>', { media: "false" });
  assert.deepEqual(media, { ok: true, title: "视频帖", author: "", text: "", images: [], videos: [] });
});

test("等候 SPA 分批渲染，等待前后都核对完整地址", async () => {
  const result = await read("xhs", note, "", { tick({ document }, n) {
    if (n === 1) document.body.innerHTML = '<h1 id="detail-title">已加载</h1>';
    if (n === 2) document.body.insertAdjacentHTML("beforeend", '<div id="detail-desc">新正文</div>');
  } });
  assert.equal(result.text, "新正文");
  const before = await read("xhs", note, '<div id="detail-desc">原文</div>', { expected: note.split("#")[0] });
  const during = await read("xhs", note, "", { tick({ document, history }) {
    history.pushState(null, "", "?source=changed");
    document.body.innerHTML = '<div id="detail-desc">跳转后</div>';
  } });
  for (const r of [before, during]) {
    assert.equal(r.ok, false);
    assert.match(r.error, /跳转/);
  }
});

test("正文先于登录提示或媒体挂载时，重新检查页面再返回", async () => {
  const delayed = await read("instagram", reel, '<article><h1>配文</h1></article>', {
    media: true,
    tick({ document }, n) {
      if (n === 2) document.querySelector("article").insertAdjacentHTML("beforeend", '<video src="https://cdn.example/clip.webm"></video>');
    }
  });
  assert.deepEqual(delayed.videos, [{ url: "https://cdn.example/clip.webm" }]);
  const blocked = await read("instagram", reel, '<article><h1>正文</h1></article>', {
    tick({ document }) { document.body.insertAdjacentHTML("beforeend", '<div role="dialog"><button>Log in</button></div>'); }
  });
  assert.equal(blocked.needLogin, true);
  assert.equal(blocked.text, undefined);
  const single = await read("facebook", "https://www.facebook.com/reel/123/", '<main><video src="https://cdn.example/a.mp4"></video></main>', { media: true });
  assert.deepEqual(single.videos, [{ url: "https://cdn.example/a.mp4" }]);
});

test("可见登录墙、验证和付费墙拒绝读取，不从底下的帖子返回内容", async () => {
  for (const [gate, login] of [
    ['<form><input type="password"></form>', true], ['<div role="dialog">请先登录查看</div>', true],
    ['<div id="captcha_container">验证</div>', true], ['<div class="paywall">付费内容</div>', false],
    ['<dialog open>Subscribe to read</dialog>', false]
  ]) {
    const r = await read("xhs", note, `${gate}<div id="detail-desc">受限内容</div>`);
    assert.equal(r.ok, false, gate);
    assert.equal(!!r.needLogin, login, gate);
    assert.equal(r.text, undefined);
  }
});

test("不使用隐藏状态、分享摘要、其他帖子或整页文本兜底，忽略不支持的平台", async () => {
  const hidden = '<title>网页</title><meta property="og:title" content="摘要"><script type="application/json">{"title":"秘密"}</script><main>导航</main>';
  for (const [platform, url, html] of [
    ["xhs", note, '<div hidden><div id="detail-desc">隐藏</div></div>'],
    ["x", tweet, '<article><a href="/zero/status/456"><time>昨天</time></a><div data-testid="tweetText">推荐</div></article>'],
    ["instagram", reel, '<article><h1>第一篇</h1></article><article><h1>第二篇</h1></article>'],
    ["instagram", reel, '<article><a href="/p/abc/"></a><h1>大小写不符</h1></article>'],
    ["bluesky", "https://bsky.app/profile/alice.test/post/same", '<article><a href="/profile/bob.test/post/same"><time>时间</time></a><div data-testid="postText">其他人的帖</div></article>'],
    ["facebook", "https://www.facebook.com/alice/posts/123", '<article><a href="/bob/posts/456?v=123"><time></time></a><div data-ad-preview="message">其他人</div></article>'],
    ["facebook", "https://www.facebook.com/alice/posts/123", '<article><a href="/alice/posts/123?comment_id=9"><time></time></a><div data-ad-preview="message">一条评论</div></article>'],
    ["youtube", "https://www.youtube.com/watch?v=demo", "<article><h1>视频</h1></article>"],
    ["feishu", "https://work.feishu.cn/docx/demo", '<div id="js_content">私有文档</div>'],
    ["constructor", note, '<div id="detail-desc">正文</div>']
  ]) {
    const r = await read(platform, url, hidden + html, { media: true });
    assert.equal(r.ok, false, platform);
    assert.ok(r.error);
  }
});

test("各站只读详情字段，按帖子编号区分多条内容", async () => {
  for (const [platform, url, html] of [
    ["douyin", "https://www.douyin.com/video/12345678", '<div data-aweme-id="87654321"><p data-e2e="video-desc">其他</p></div><div data-aweme-id="12345678"><p data-e2e="video-desc">正文</p></div>'],
    ["reddit", "https://www.reddit.com/r/test/comments/ab12/demo/", '<shreddit-post permalink="/r/test/comments/other/demo/"><p slot="text-body">其他</p></shreddit-post><shreddit-post permalink="/r/test/comments/ab12/demo/"><h1 slot="title">标题</h1><div slot="text-body"><p>正文</p></div></shreddit-post>'],
    ["wechat", "https://mp.weixin.qq.com/s/test", '<div id="js_content"><p>正文</p></div>'],
    ["zhihu", "https://www.zhihu.com/question/12/answer/34", '<h1 class="QuestionHeader-title">问题</h1><div class="AnswerItem"><a href="/question/12/answer/34">时间</a><div class="RichContent-inner"><span class="RichText">正文</span></div></div><div class="AnswerItem"><div class="RichText">其他</div></div>'],
    ["pinterest", "https://www.pinterest.com/pin/12345/", '<div data-test-id="closeup-container"><h1>标题</h1><div data-test-id="pin-description">正文</div></div>'],
    ["threads", "https://www.threads.com/@user/post/AbC", '<div data-pressable-container="true"><a href="/@user"><span dir="auto">用户</span></a><a href="/@user/post/AbC"><time>昨天</time></a><span dir="auto">正文</span><article>引用帖</article></div>'],
    ["kuaishou", "https://www.kuaishou.com/short-video/ABC", '<div class="video-info-title">正文</div>'],
    ["tiktok", "https://www.tiktok.com/@user/video/12345678", '<div data-e2e="browse-video-desc">正文</div>'],
    ["bluesky", "https://bsky.app/profile/user.test/post/ab12", '<div data-testid="postThreadItem-by-user.test"><div data-testid="postText">正文</div></div>'],
    ["weibo", "https://weibo.com/detail/12345678", '<article><div class="detail_wbtext_123">正文</div></article>'],
    ["bilibili", "https://www.bilibili.com/video/BV19ECLztELy/", '<h1 class="video-title">标题</h1><div class="desc-info-text">正文</div>'],
    ["toutiao", "https://www.toutiao.com/article/12345678/", '<div class="article-content"><h1>标题</h1><article>正文</article></div>'],
    ["douban", "https://movie.douban.com/review/12345/", '<div class="review-content">正文</div>']
  ]) {
    const r = await read(platform, url, `<nav>导航</nav>${html}<aside>其他推荐</aside><section class="comments">评论</section>`);
    assert.equal(r.text, "正文", `${platform} ${r.error || ""}`);
  }
});
