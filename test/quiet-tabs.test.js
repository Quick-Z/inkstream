import test from "node:test";
import assert from "node:assert/strict";
import { retryTabEdit } from "../shared/quiet-tabs.js";

test("用户拖动标签页导致 Chrome 暂时拒绝编辑时自动等待重试", async () => {
  let calls = 0;
  const value = await retryTabEdit(async () => {
    calls += 1;
    if (calls < 3) throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
    return "ok";
  }, { interval: 5, timeout: 200 });
  assert.equal(value, "ok");
  assert.equal(calls, 3);
});

test("拖动超时后如实报错，其他标签错误不重试", async () => {
  let busy = 0;
  await assert.rejects(
    retryTabEdit(async () => {
      busy += 1;
      throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
    }, { interval: 5, timeout: 30 }),
    /dragging a tab/
  );
  assert.ok(busy >= 2);
  let other = 0;
  await assert.rejects(
    retryTabEdit(async () => {
      other += 1;
      throw new Error("No tab with id: 9");
    }, { interval: 5, timeout: 200 }),
    /No tab with id/
  );
  assert.equal(other, 1);
});
