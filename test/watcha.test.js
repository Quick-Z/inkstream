import { test } from "node:test";
import assert from "node:assert/strict";
import {
  watchaTextWidth,
  watchaWordCount,
  watchaMixedGate,
  watchaMixedListNote
} from "../shared/watcha.js";

test("观猹字数：中文按字、英文按宽度一半、emoji 算 1 字", () => {
  assert.equal(watchaTextWidth("测试"), 4);
  assert.equal(watchaWordCount("测试"), 2);
  assert.equal(watchaWordCount("字".repeat(500)), 500);
  assert.equal(watchaWordCount("a".repeat(1000)), 500);
  assert.equal(watchaWordCount("abc"), 2); // 宽 3 → ceil(1.5)
  assert.equal(watchaWordCount("😀"), 1);
  assert.equal(watchaWordCount("👨‍👩‍👧‍👦"), 1);
  assert.equal(watchaWordCount(""), 0);
  assert.equal(watchaTextWidth("\x1b[31m红\x1b[0m"), 2);
});

test("长文图文混排门槛：500 字 + 至少 1 张图", () => {
  assert.equal(watchaMixedGate({ text: "字".repeat(499), imageCount: 1 }).ok, false);
  assert.match(watchaMixedGate({ text: "字".repeat(499), imageCount: 1 }).reason, /不足 500 字/);
  const ok = watchaMixedGate({ text: "字".repeat(500), imageCount: 1 });
  assert.equal(ok.ok, true);
  assert.equal(ok.words, 500);
  assert.equal(ok.images, 1);
  assert.equal(watchaMixedGate({ text: "字".repeat(500), imageCount: 0 }).ok, false);
  assert.match(watchaMixedGate({ text: "字".repeat(500), imageCount: 0 }).reason, /1 张图片/);
  assert.equal(watchaMixedGate({ text: "字".repeat(500), imageCount: 31 }).ok, false);
  assert.equal(watchaMixedGate({ text: "字".repeat(20001), imageCount: 1 }).ok, false);
  assert.match(watchaMixedGate({ text: "字".repeat(20001), imageCount: 1 }).reason, /超过 20000 字/);
});

test("平台列表说明：满足时带当前数量，不满足时带原因", () => {
  const okNote = watchaMixedListNote(watchaMixedGate({ text: "字".repeat(520), imageCount: 2 }));
  assert.match(okNote, /当前 520 字、2 张图/);
  const badNote = watchaMixedListNote(watchaMixedGate({ text: "字".repeat(120), imageCount: 0 }));
  assert.match(badNote, /正文不足 500 字（当前 120 字）/);
  assert.match(badNote, /暂不能选择/);
});
