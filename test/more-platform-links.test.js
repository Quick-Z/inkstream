/** 新增的十个平台：哪些链接算一条能采的内容，哪些不算 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractUrl } from "../shared/platforms.js";
import { collectableInfo, credentialModesFor } from "../shared/collect-core.js";

const info = (url) => collectableInfo(url);
const yes = (id, url) => {
  const r = info(url);
  assert.equal(r.platform && r.platform.id, id, url);
  assert.ok(r.collectable, url);
};
const no = (url) => assert.equal(info(url).collectable, false, url);

test("微博", () => {
  yes("weibo", "https://weibo.com/1234567890/OaBcDeFgH");
  yes("weibo", "https://weibo.com/detail/5012345678901234");
  yes("weibo", "https://m.weibo.cn/detail/5012345678901234");
  yes("weibo", "https://m.weibo.cn/status/OaBcDeFgH");
  no("https://weibo.com/");
  no("https://weibo.com/u/1234567890");
});

test("知乎", () => {
  yes("zhihu", "https://www.zhihu.com/question/123456/answer/7890123");
  yes("zhihu", "https://zhuanlan.zhihu.com/p/31398409");
  yes("zhihu", "https://www.zhihu.com/pin/1234567890123");
  no("https://www.zhihu.com/question/123456");
  no("https://www.zhihu.com/");
});

test("飞书", () => {
  yes("feishu", "https://miaomiaomiaomiao.feishu.cn/wiki/VIPEwbv55iFbpkklVNycokzgnzt");
  yes("feishu", "https://example.feishu.cn/docx/AbCdEfGhIjKlMnOpQrStUvWx");
  yes("feishu", "https://www.feishu.cn/docs/AbCdEf123456");
  no("https://miaomiaomiaomiao.feishu.cn/wiki/");
  no("https://miaomiaomiaomiao.feishu.cn/");
  no("https://accounts.feishu.cn/accounts/page/login");
  assert.equal(info("https://miaomiaomiaomiao.feishu.cn/wiki/VIPEwbv55iFbpkklVNycokzgnzt").platform.label, "飞书");
  assert.equal(extractUrl("看这个 https://foo.feishu.cn/docx/AbCd1234 不错"), "https://foo.feishu.cn/docx/AbCd1234");
  assert.equal(extractUrl("foo.feishu.cn/wiki/VIPEwbv55iFbpkklVNycokzgnzt"), "https://foo.feishu.cn/wiki/VIPEwbv55iFbpkklVNycokzgnzt");
  // 飞书原图接口要带登录态，下载时允许在 omit 失败后带上 Cookie 再试
  assert.deepEqual(credentialModesFor("https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/all/TOKEN/"), ["omit", "include"]);
});

test("快手", () => {
  yes("kuaishou", "https://www.kuaishou.com/short-video/3xabcdef123456");
  yes("kuaishou", "https://v.kuaishou.com/AbCd12");
  no("https://www.kuaishou.com/new-reco");
});

test("B 站", () => {
  yes("bilibili", "https://www.bilibili.com/video/BV19ECLztELy/?spm_id_from=333");
  yes("bilibili", "https://www.bilibili.com/video/av170001");
  yes("bilibili", "https://www.bilibili.com/opus/912345678901234567");
  yes("bilibili", "https://t.bilibili.com/912345678901234567");
  yes("bilibili", "https://www.bilibili.com/read/cv12345678");
  yes("bilibili", "https://b23.tv/AbC123x");
  no("https://www.bilibili.com/");
  no("https://space.bilibili.com/12345");
});

test("今日头条", () => {
  yes("toutiao", "https://www.toutiao.com/article/7412345678901234567/");
  yes("toutiao", "https://www.toutiao.com/w/1801234567890123/");
  yes("toutiao", "https://m.toutiao.com/is/iAbCdEf/");
  no("https://www.toutiao.com/");
});

test("豆瓣", () => {
  yes("douban", "https://www.douban.com/note/812345678/");
  yes("douban", "https://movie.douban.com/review/17941321/");
  yes("douban", "https://www.douban.com/people/abc/status/4512345678/");
  no("https://movie.douban.com/subject/1292052/");
});

test("Threads / Pinterest / YouTube / Bluesky", () => {
  yes("threads", "https://www.threads.com/@zuck/post/DOMD1yDj9M4");
  yes("threads", "https://www.threads.net/@zuck/post/DOMD1yDj9M4");
  no("https://www.threads.com/@zuck");
  yes("pinterest", "https://www.pinterest.com/pin/123456789012345678/");
  yes("pinterest", "https://jp.pinterest.com/pin/123456789012345678/");
  yes("pinterest", "https://pin.it/AbCd123");
  no("https://www.pinterest.com/ideas/");
  yes("youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  yes("youtube", "https://www.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ");
  yes("youtube", "https://youtu.be/dQw4w9WgXcQ");
  yes("youtube", "https://www.youtube.com/shorts/aBcDeFgHiJk");
  no("https://www.youtube.com/");
  no("https://www.youtube.com/@somechannel");
  yes("bluesky", "https://bsky.app/profile/bsky.app/post/3n2m24be4e223");
  no("https://bsky.app/profile/bsky.app");
});

test("Instagram 分享短链", () => {
  yes("instagram", "https://www.instagram.com/share/OP0Iloze9");
  yes("instagram", "https://www.instagram.com/share/OP0Iloze9/?utm_source=ig_web_copy_link");
  no("https://www.instagram.com/share/");
  no("https://www.instagram.com/share/OP0Iloze9/comments/");
});

test("分享文案里抠链接：子域名和短链也认", () => {
  assert.equal(extractUrl("【标题】 https://b23.tv/AbC123x 点击查看"), "https://b23.tv/AbC123x");
  assert.equal(extractUrl("看这个 zhuanlan.zhihu.com/p/31398409 不错"), "https://zhuanlan.zhihu.com/p/31398409");
  assert.equal(extractUrl("youtu.be/dQw4w9WgXcQ"), "https://youtu.be/dQw4w9WgXcQ");
});
