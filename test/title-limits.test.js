import { test } from "node:test";
import assert from "node:assert/strict";
import { titleLimit, titleLimitSource, titleLength, titleOver, NO_TITLE_FIELD } from "../shared/title-limits.js";

test("titleLimit", () => {
  assert.equal(titleLimit("toutiao"), 30);
  assert.equal(titleLimit("wechat_photo"), 20);
  assert.equal(titleLimit("watcha"), 32);
  assert.equal(titleLimit("x"), null);
  assert.equal(titleLimit("nope"), null);
});

test("titleLimitSource", () => {
  assert.equal(titleLimitSource("reddit"), "2026-12 实测");
  assert.equal(titleLimitSource("watcha"), "2026-12 实测");
  assert.equal(titleLimitSource("juejin"), "取自适配器");
  assert.equal(titleLimitSource("x"), "");
});

test("titleLength 按字计数（emoji 算一个）", () => {
  assert.equal(titleLength("墨川😀"), 3);
  assert.equal(titleLength(null), 0);
});

test("titleOver", () => {
  assert.equal(titleOver("toutiao", "字".repeat(30)), false);
  assert.equal(titleOver("toutiao", "字".repeat(31)), true);
  assert.equal(titleOver("x", "字".repeat(999)), false);
  assert.ok(NO_TITLE_FIELD.has("instagram"));
});
