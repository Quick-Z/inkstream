import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeBodyWrap,
  bodyWrapIsEmpty,
  wrapFor,
  wrapText,
  groupWrapped,
  wrapTextVariants,
  wrapNote
} from "../shared/body-wrap.js";
import { cleanCsValue } from "../app/backup-schema.js";

const cfg = normalizeBodyWrap({
  photo: {
    all: { head: "大家好", foot: "关注我" },
    own: { x: { head: "", foot: "" }, xhs: { head: "", foot: "#日常" } }
  },
  article: { all: { head: "", foot: "" }, own: { juejin: { head: "> 原创", foot: "" } } },
  video: { all: { head: "  ", foot: "" }, own: { bogus_platform: { head: "x" } } }
});

test("默认全空：什么都不加", () => {
  const empty = normalizeBodyWrap(null);
  assert.ok(bodyWrapIsEmpty(empty));
  assert.deepEqual(wrapFor(empty, "article", "wechat"), { head: "", foot: "" });
  assert.equal(wrapText("正文", wrapFor(empty, "photo", "xhs")), "正文");
});

test("用默认 / 单独设置 / 单独设置为空", () => {
  assert.deepEqual(wrapFor(cfg, "photo", "facebook"), { head: "大家好", foot: "关注我" });
  assert.deepEqual(wrapFor(cfg, "photo", "xhs"), { head: "", foot: "#日常" });
  assert.deepEqual(wrapFor(cfg, "photo", "x"), { head: "", foot: "" });
  assert.deepEqual(wrapFor(cfg, "article", "wechat"), { head: "", foot: "" });
  assert.deepEqual(wrapFor(cfg, "article", "juejin"), { head: "> 原创", foot: "" });
  // 只有空白算没填；不认识的平台丢掉
  assert.deepEqual(wrapFor(cfg, "video", "youtube_video"), { head: "", foot: "" });
  assert.ok(!("bogus_platform" in cfg.video.own));
});

test("拼接：中间空一行，空的部分跳过", () => {
  assert.equal(wrapText("  正文  ", { head: "开头", foot: "结尾" }), "开头\n\n正文\n\n结尾");
  assert.equal(wrapText("正文", { head: "", foot: "结尾" }), "正文\n\n结尾");
});

test("长文按文案分组，没有开头结尾的平台不在组里", () => {
  const groups = groupWrapped(cfg, "article", ["wechat", "juejin", "csdn"]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].ids, ["juejin"]);
});

test("图文 / 视频的正文变体：包在已有变体外面", () => {
  const v = wrapTextVariants(
    { x: { title: "", body: "短文案" }, reddit: { subreddit: "a" } },
    { cfg, moduleKey: "photo", selected: ["x", "xhs", "reddit", "facebook"], body: "原文" }
  );
  assert.deepEqual(v.x, { title: "", body: "短文案" }); // x 单独设置为空
  assert.equal(v.xhs.body, "原文\n\n#日常");
  assert.deepEqual(v.reddit, { subreddit: "a", body: "大家好\n\n原文\n\n关注我" });
  assert.equal(v.facebook.body, "大家好\n\n原文\n\n关注我");
  assert.equal(wrapTextVariants(null, { cfg, moduleKey: "video", selected: ["xhs_video"], body: "b" }), null);
});

test("面板提示和备份校验", () => {
  assert.equal(wrapNote({ head: "a", foot: "" }), "会自动加上设置里的开头");
  assert.equal(wrapNote({ head: "", foot: "" }), "");
  assert.equal(cleanCsValue("inkstream:body-wrap", normalizeBodyWrap(null)), null);
  const restored = cleanCsValue("inkstream:body-wrap", cfg);
  assert.equal(restored.photo.all.foot, "关注我");
});
