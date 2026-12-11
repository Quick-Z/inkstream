import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkRanges, bytesToBase64, base64ToBytes, videoMimeFor, VIDEO_PLATFORM_IDS, VIDEO_CHUNK_BYTES } from "../shared/video-draft.js";
import { safeNavigateUrl } from "../shared/msg-guard.js";
import { labelFor } from "../shared/job.js";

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
  assert.deepEqual(VIDEO_PLATFORM_IDS, ["xhs_video", "wechat_video", "douyin_video", "tiktok_video", "instagram_video", "youtube_video"]);
  assert.ok(safeNavigateUrl("youtube_video", "https://studio.youtube.com/"));
  assert.ok(safeNavigateUrl("wechat_video", "https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/videomsg_edit"));
  assert.equal(safeNavigateUrl("douyin_video", "https://evil.example.com/"), "");
  assert.equal(safeNavigateUrl("tiktok_video", "http://www.tiktok.com/"), "");
});

test("上传视频的进度文字", () => {
  assert.equal(labelFor({ stage: "video", ratio: 0.42 }), "上传视频 42%");
  assert.equal(labelFor({ stage: "video", ratio: -1 }), "上传视频");
});
