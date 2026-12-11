/** 抖音 / TikTok：哪些链接能采、App 分享文案里抠出链接 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractUrl } from "../shared/platforms.js";
import { collectableInfo } from "../shared/collect-core.js";

const ok = (url) => collectableInfo(url).collectable;

test("作品页、图文、弹窗、分享短链、分享页都能采", () => {
  assert.equal(collectableInfo("https://www.douyin.com/video/7412345678901234567").platform.id, "douyin");
  assert.ok(ok("https://www.douyin.com/video/7412345678901234567"));
  assert.ok(ok("https://www.douyin.com/note/7412345678901234567"));
  assert.ok(ok("https://www.douyin.com/jingxuan?modal_id=7412345678901234567"));
  assert.ok(ok("https://www.douyin.com/user/MS4wLjABAAAA?modal_id=7412345678901234567"));
  assert.ok(ok("https://v.douyin.com/iAbC12dE/"));
  assert.ok(ok("https://www.iesdouyin.com/share/video/7412345678901234567/"));
});

test("首页、主页、搜索页不是单条作品", () => {
  assert.equal(ok("https://www.douyin.com/"), false);
  assert.equal(ok("https://www.douyin.com/jingxuan"), false);
  assert.equal(ok("https://www.douyin.com/user/MS4wLjABAAAA"), false);
  assert.equal(ok("https://www.douyin.com/search/猫"), false);
});

test("App 分享口令里只留链接", () => {
  const share = "7.43 复制打开抖音，看看【某某的作品】今天的猫 # 猫咪 https://v.douyin.com/iAbC12dE/ G@v.Ss 09/12 tRk:/";
  assert.equal(extractUrl(share), "https://v.douyin.com/iAbC12dE/");
});

test("TikTok：视频、图文、各种分享短链能采，首页和主页不行", () => {
  assert.equal(collectableInfo("https://www.tiktok.com/@someone/video/7412345678901234567").platform.id, "tiktok");
  assert.ok(ok("https://www.tiktok.com/@someone/video/7412345678901234567?is_from_webapp=1"));
  assert.ok(ok("https://www.tiktok.com/@someone/photo/7412345678901234567"));
  assert.ok(ok("https://vm.tiktok.com/ZMabc123/"));
  assert.ok(ok("https://vt.tiktok.com/ZSabc123/"));
  assert.ok(ok("https://www.tiktok.com/t/ZTabc123/"));
  assert.ok(ok("https://m.tiktok.com/v/7412345678901234567.html"));
  assert.equal(ok("https://www.tiktok.com/"), false);
  assert.equal(ok("https://www.tiktok.com/foryou"), false);
  assert.equal(ok("https://www.tiktok.com/@someone"), false);
  assert.equal(extractUrl("Check this out https://vm.tiktok.com/ZMabc123/ #fyp"), "https://vm.tiktok.com/ZMabc123/");
});
