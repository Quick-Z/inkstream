import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkRanges, bytesToBase64, base64ToBytes, videoMimeFor, VIDEO_PLATFORM_IDS, VIDEO_CHUNK_BYTES } from "../shared/video-draft.js";
import { safeNavigateUrl } from "../shared/msg-guard.js";
import { labelFor, platformName } from "../shared/job.js";
import { accountForPush, loginUrlForPush } from "../shared/account-probe.js";
import { isAutoPublishPlatform } from "../shared/auto-publish.js";
import { platformIcon } from "../shared/brand-icons.js";
import { mediaVariants, platformPlan } from "../app/platform-content.js";

test("视频按 8MB 切块，最后一块是余数，空文件也有一块", () => {
  const size = VIDEO_CHUNK_BYTES * 2 + 5;
  const r = chunkRanges(size);
  assert.equal(r.length, 3);
  assert.deepEqual(r[2], { index: 2, start: VIDEO_CHUNK_BYTES * 2, end: size });
  assert.equal(chunkRanges(0).length, 1);
});

test("base64 来回转换不丢字节", () => {
  const bytes = new Uint8Array(70000).map((_, i) => (i * 37) & 255);
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
});

test("文件名推 MIME", () => {
  assert.equal(videoMimeFor("a.MOV"), "video/quicktime");
  assert.equal(videoMimeFor("a.webm"), "video/webm");
  assert.equal(videoMimeFor("noext"), "video/mp4");
});

test("视频平台只许跳到自己的域名", () => {
  assert.deepEqual(VIDEO_PLATFORM_IDS, ["xhs_video", "wechat_video", "douyin_video", "bilibili_video", "tiktok_video", "instagram_video", "youtube_video"]);
  assert.ok(safeNavigateUrl("bilibili_video", "https://member.bilibili.com/platform/upload/video/frame"));
  assert.equal(safeNavigateUrl("bilibili_video", "https://member.bilibili.com.example.org/"), "");
  assert.ok(safeNavigateUrl("youtube_video", "https://studio.youtube.com/"));
  assert.ok(safeNavigateUrl("wechat_video", "https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/videomsg_edit"));
  assert.equal(safeNavigateUrl("douyin_video", "https://evil.example.com/"), "");
  assert.equal(safeNavigateUrl("tiktok_video", "http://www.tiktok.com/"), "");
});

test("B 站视频共用账号和图标，回执可返回创作中心，视频不参与自动发布", () => {
  const id = "bilibili_video";
  assert.equal(accountForPush(id).id, "bilibili");
  assert.equal(platformName(id), "B 站");
  assert.ok(platformIcon(id));
  assert.equal(platformIcon(id), platformIcon("bilibili"));
  assert.ok(safeNavigateUrl(id, loginUrlForPush(id)));
  assert.equal(isAutoPublishPlatform(id), false);
});

test("B 站标题和简介分别限 80、2000，单独调整和开头也计入，截断保留完整表情", () => {
  const id = "bilibili_video";
  const payload = { kind: "video", title: "原题", body: "文".repeat(1995) + "🌊" };
  const edit = { title: "题".repeat(79) + "🌊" };
  const plan = platformPlan({ ...payload, moduleKey: "video" }, id, edit, { head: "开头" });
  assert.equal(plan.titleLength, 81);
  assert.equal(plan.count, 2001);
  assert.equal(plan.issues.length, 2);
  assert.deepEqual(mediaVariants(payload, null, [plan]), {
    [id]: { title: "题".repeat(79), body: "开头\n\n" + "文".repeat(1995) }
  });
});

test("上传视频的进度文字", () => {
  assert.equal(labelFor({ stage: "video", ratio: 0.42 }), "上传视频 42%");
  assert.equal(labelFor({ stage: "video", ratio: -1 }), "上传视频");
});
