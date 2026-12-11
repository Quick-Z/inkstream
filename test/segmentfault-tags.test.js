/** 思否标签：推送面板里填的文字拆成标签列表 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSegmentfaultTags } from "../app/push-options.js";

test("中英文逗号、顿号、空格都能分隔，去掉 #，不分大小写去重", () => {
  assert.deepEqual(parseSegmentfaultTags("javascript, 前端、#vue  JavaScript；node"), ["javascript", "前端", "vue", "node"]);
});

test("最多 5 个，空输入得到空列表", () => {
  assert.deepEqual(parseSegmentfaultTags("a b c d e f g"), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(parseSegmentfaultTags("  ，, "), []);
});
