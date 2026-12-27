import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { AUTOPUSH_KEY, AUTOPUSH_RESULT_KEY, maybeAutoPush } from "../app/batch-autopush.js";

function saveProperty(key) {
  return Object.getOwnPropertyDescriptor(globalThis, key);
}

test("批量同步遇到长标题不再跳过平台，交给适配器按上限截断", async t => {
  const dom = new JSDOM("", { url: "https://example.org/editor.html?autopush=tok" });
  const saved = {
    chrome: saveProperty("chrome"), location: saveProperty("location"), history: saveProperty("history")
  };
  const realSetTimeout = globalThis.setTimeout;
  t.after(() => {
    dom.window.close();
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  });
  Object.defineProperty(globalThis, "location", { value: dom.window.location, configurable: true, writable: true });
  Object.defineProperty(globalThis, "history", { value: dom.window.history, configurable: true, writable: true });
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => realSetTimeout(fn, Math.min(Number(ms) || 0, 5), ...args));

  const session = {
    [AUTOPUSH_KEY]: {
      token: "tok", docId: "d1", kind: "photo", createdAt: Date.now(), quiet: false,
      platforms: ["wechat_photo", "xhs"]
    }
  };
  globalThis.chrome = {
    storage: { session: {
      get: async (key) => ({ [key]: structuredClone(session[key]) }),
      set: async (patch) => Object.assign(session, structuredClone(patch)),
      remove: async (key) => { delete session[key]; }
    } }
  };
  const runs = [];
  await maybeAutoPush({
    kind: "photo", docId: "d1", title: "超长标题".repeat(20),
    platforms: [{ id: "wechat_photo", name: "公众号贴图" }, { id: "xhs", name: "小红书" }],
    run: async (ids, batchToken) => {
      runs.push([ids, batchToken]);
      return { id: "job-1", batchToken, doc: { id: "d1" } };
    }
  });
  assert.deepEqual(runs, [[["wechat_photo", "xhs"], "tok"]]);
  assert.equal(session[AUTOPUSH_KEY], undefined);
  assert.equal(session[AUTOPUSH_RESULT_KEY].started, true);
  assert.deepEqual(session[AUTOPUSH_RESULT_KEY].platforms, ["wechat_photo", "xhs"]);
  assert.deepEqual(session[AUTOPUSH_RESULT_KEY].skipped, []);
});
