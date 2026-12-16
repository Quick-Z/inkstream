/** 平台图标：首页入口卡片用到的平台都得有官方图标 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { hasPlatformIcon, platformIcon } from "../shared/brand-icons.js";
import { ENTRIES } from "../app/entries.js";

const ROOT = new URL("../", import.meta.url);

test("首页入口卡片的平台都有图标", () => {
  for (const entry of ENTRIES) {
    for (const id of entry.plats || []) {
      assert.ok(hasPlatformIcon(id), `${entry.key} 缺少图标：${id}`);
      assert.ok(platformIcon(id, 17), `${entry.key} 渲染不出图标：${id}`);
    }
  }
});

test("抖音 / TikTok / YouTube 图标，视频发布 id 也能用", () => {
  assert.ok(existsSync(new URL("assets/plat/douyin.png", ROOT)));
  assert.match(platformIcon("douyin", 17), /assets\/plat\/douyin\.png/);
  assert.match(platformIcon("tiktok", 17), /^<svg/);
  assert.match(platformIcon("youtube", 17), /^<svg/);
  assert.ok(hasPlatformIcon("douyin_video"));
  assert.ok(hasPlatformIcon("tiktok_video"));
  assert.ok(hasPlatformIcon("youtube_video"));
});

test("观猹图标用站点图标文件", () => {
  assert.ok(existsSync(new URL("assets/plat/watcha.png", ROOT)));
  assert.ok(hasPlatformIcon("watcha"));
  assert.match(platformIcon("watcha", 17), /assets\/plat\/watcha\.png/);
});

test("自动发布列表包含观猹", async () => {
  const { AUTO_PUBLISH_PLATFORMS } = await import("../shared/auto-publish.js");
  assert.ok(AUTO_PUBLISH_PLATFORMS.some((p) => p.id === "watcha" && p.name === "观猹"));
});
