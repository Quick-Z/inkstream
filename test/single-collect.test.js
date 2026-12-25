import test, { after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { storeManifest, stripDevOnly } from "../store/edition.mjs";

const root = new URL("../", import.meta.url);
const manifest = storeManifest(JSON.parse(readFileSync(new URL("manifest.json", root))));
const hooks = registerHooks({
  load(url, context, next) {
    const mod = next(url, context);
    if (!["shared/", "app/"].some((dir) => url.startsWith(new URL(dir, root).href))) return mod;
    return { ...mod, source: stripDevOnly(String(mod.source), url) };
  }
});
after(() => hooks.deregister());

const { collectableInfo, collectUrl } = await import("../shared/collect-entry.js");
const { matchesPost, sourceLink, collectOrigins, allowedMedia } = await import("../shared/single-sites.js");
const { collectMedia } = await import("../shared/single-collect.js");
const { MAX_VIDEO_BYTES } = await import("../shared/media-limits.js");
const { pasteIssue } = await import("../app/paste-check.js");
const { requestCollect } = await import("../app/collect-request.js");
const note = "https://www.xiaohongshu.com/explore/abc123";
const pin = "https://www.pinterest.com/pin/title--1234567/";

test("商店版单篇采集入口与粘贴校验覆盖 17 个站点", () => {
  const pages = {
    wechat: "https://mp.weixin.qq.com/s/xyz", xhs: note, instagram: "https://www.instagram.com/reel/AbCD/",
    x: "https://x.com/name/status/123", facebook: "https://www.facebook.com/story.php?story_fbid=pfbidTest&id=1",
    reddit: "https://www.reddit.com/r/test/comments/abc12/test/", douyin: "https://www.douyin.com/video/12345678",
    tiktok: "https://www.tiktok.com/@alice/video/111122223333", weibo: "https://weibo.com/1234/ABCDEFGH",
    zhihu: "https://www.zhihu.com/question/123/answer/456", kuaishou: "https://www.kuaishou.com/short-video/ab12",
    bilibili: "https://www.bilibili.com/video/BV19ECLztELy/", toutiao: "https://www.toutiao.com/article/123456789/",
    douban: "https://movie.douban.com/review/123456/", threads: "https://www.threads.net/@name/post/a9c",
    pinterest: pin, bluesky: "https://bsky.app/profile/example.com/post/3abcdef"
  };
  assert.equal(Object.keys(pages).length, 17);
  for (const [platform, url] of Object.entries(pages)) {
    assert.equal(collectableInfo(url).platform?.id, platform, url);
    assert.ok(matchesPost(url, url), url);
    assert.equal(pasteIssue(url), "", url);
    assert.ok(collectOrigins(url, true).every((p) => p.startsWith("https://") && p !== "https://*/*"));
  }
});

test("无效、列表、受限平台与伪装的站点不会启动任务", async () => {
  for (const url of ["https://youtu.be/123456789", "https://www.youtube.com/watch?v=abcdefgh", "https://studio.youtube.com/",
    "https://space.feishu.cn/wiki/test", "https://x.com/home?url=/alice/status/123", "https://x.com.example.org/alice/status/123",
    "http://x.com/alice/status/123", "https://name@x.com/alice/status/123", "https://x.com:8443/alice/status/123",
    "https://www.instagram.com/explore/", "https://www.xiaohongshu.com/", "https://x.com/home", "not-a-url"]) {
    assert.equal(collectableInfo(url).collectable, false, url);
    assert.ok(pasteIssue(url), url);
    assert.deepEqual(collectOrigins(url, true), []);
    assert.equal((await collectUrl(url)).ok, false);
  }
});

test("短链落地须同平台，直接链接须同一条，保存的地址只保留帖子参数", () => {
  assert.ok(matchesPost("https://pin.it/ab12", pin));
  assert.ok(matchesPost("https://xhslink.com/a/short", note));
  assert.ok(!matchesPost("https://pin.it/ab12", note));
  assert.ok(!matchesPost(note, note + "2"));
  assert.ok(!matchesPost(note, "https://www.xiaohongshu.com/"));
  assert.ok(!matchesPost("https://b23.tv/short", "https://www.youtube.com/watch?v=abcdefgh"));
  assert.equal(sourceLink(`${note}?tracking=test#section`), note);
  assert.equal(sourceLink("https://www.facebook.com/watch/?v=12&flow=abc"), "https://www.facebook.com/watch/?v=12");
});

test("只有本次主动选择媒体才请求相关域名，拒绝后不发任务且下次默认关闭", async () => {
  const box = { checked: false };
  const asked = [], sent = [];
  let grant = true;
  globalThis.document = { getElementById: () => box };
  globalThis.chrome = {
    runtime: { getManifest: () => manifest, sendMessage: async (msg) => { sent.push(msg); return { ok: true }; } },
    permissions: { request: async ({ origins }) => { asked.push(origins); return grant; } }
  };
  await requestCollect(note, 7);
  assert.deepEqual(asked, []);
  assert.deepEqual(sent[0], { type: "inkstream:collect-start", url: note, tabId: 7, includeMedia: false });
  box.checked = true;
  await requestCollect(note);
  assert.equal(sent[1].includeMedia, true);
  assert.deepEqual(asked[0], ["https://*.xhscdn.com/*"]);
  box.checked = true;
  grant = false;
  assert.equal((await requestCollect(pin)).ok, false);
  assert.equal(box.checked, false);
  assert.equal(sent.length, 2);
  grant = true;
  await requestCollect(pin);
  assert.deepEqual(asked.at(-1), ["https://www.pinterest.com/*"]);
  assert.equal(sent[2].includeMedia, false);
});

test("只读取用户选择的单帖，拒绝跨站跳转，取消不再读取，绝不关闭用户原标签", async () => {
  const closed = [], injected = [];
  let landed = "https://www.youtube.com/watch?v=123456789";
  globalThis.chrome = {
    tabs: {
      create: async () => ({ id: 42 }), update: async () => {}, remove: async (id) => closed.push(id),
      get: async (id) => ({ id, status: "complete", url: landed })
    },
    scripting: { executeScript: async (opts) => { injected.push(opts); return [{ result: { ok: false, needLogin: true } }]; } }
  };
  assert.equal((await collectUrl(note)).ok, false);
  assert.deepEqual(closed, [42]);
  assert.equal(injected.length, 0);
  landed = note;
  const result = await collectUrl(note, { tabId: 3 });
  assert.equal(result.needLogin, true);
  assert.equal(injected[0].world, "ISOLATED");
  assert.deepEqual(injected[0].args, ["xhs", note, false]);
  await collectUrl(note, { tabId: 3, signal: AbortSignal.abort() });
  assert.equal(injected.length, 1);
  assert.deepEqual(closed, [42]);
});

test("媒体限定来源和类型，不携带凭据或跟随跳转，跳过超限或无效数据", async (t) => {
  assert.equal(allowedMedia("x", "https://pbs.twimg.com.example.com/file.png"), false);
  assert.equal(allowedMedia("x", "https://image.xhscdn.com/file.png"), false);
  assert.equal(allowedMedia("x", "http://pbs.twimg.com/file.png"), false);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(options);
    const headers = { "content-type": url.endsWith(".mp4") ? "video/mp4" : "image/jpeg" };
    if (url.endsWith("large")) headers["content-length"] = "999999999";
    if (url.endsWith("wrong")) headers["content-type"] = "text/html";
    return new Response("media", { headers });
  });
  const post = { images: ["ok", "ok", "wrong", "large"].map((p) => ({ url: `https://pbs.twimg.com/${p}` })), videos: [{ url: "https://video.twimg.com/allowed.mp4" }] };
  const assets = await collectMedia("x", post, { onProgress() {} });
  assert.equal(assets.images.length, 1);
  assert.equal(assets.videos[0].mime, "video/mp4");
  assert.equal(assets.notes.length, 1);
  assert.equal(calls.length, 4);
  for (const opts of calls) {
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.referrerPolicy, "no-referrer");
  }
});

test("商店版素材库可以保存超过 80MB 但不超过 2GB 的视频", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    return new Response("video", {
      headers: {
        "content-type": "video/mp4",
        "content-length": String(url.endsWith("too-large.mp4") ? MAX_VIDEO_BYTES + 1 : 100 * 1024 * 1024)
      }
    });
  });

  const assets = await collectMedia("x", {
    images: [],
    videos: [{ url: "https://video.twimg.com/over-80mb.mp4" }]
  }, { onProgress() {} });

  assert.equal(MAX_VIDEO_BYTES, 2 * 1024 * 1024 * 1024);
  assert.equal(assets.videos.length, 1);
  assert.equal(assets.videos[0].mime, "video/mp4");
  assert.equal(assets.videos[0].size, 5);

  const tooLarge = await collectMedia("x", {
    images: [],
    videos: [{ url: "https://video.twimg.com/too-large.mp4" }]
  }, { onProgress() {} });
  assert.equal(tooLarge.videos.length, 0);
  assert.match(tooLarge.notes[0], /部分视频/);
  assert.equal(calls.length, 2);
});
