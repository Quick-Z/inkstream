import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { accountForPush, probeAccount, probePushLogin } from "../shared/account-probe.js";

test("思否只认当前会话，区分用户、游客和异常页面，并关闭临时页", async (t) => {
  const platform = accountForPush("segmentfault");
  const original = globalThis.chrome;
  t.after(() => {
    if (original === undefined) delete globalThis.chrome;
    else globalThis.chrome = original;
  });
  const page = (sessionUser) => JSON.stringify({ props: { pageProps: { initialState: {
    global: { sessionUser }, questionList: { user: { id: 123 } }
  } } } });
  let textContent = page({ user: { id: 42, name: " 测试 " } });
  let closed = 0;
  globalThis.chrome = {
    tabs: {
      create: async ({ url, active }) => url === "https://segmentfault.com/" && !active ? { id: 7 } : null,
      get: async () => ({ status: "complete" }),
      remove: async (id) => { if (id === 7) closed++; }
    },
    scripting: {
      executeScript: async ({ func }) => [{ result: runInNewContext(`(${func})()`, {
        location: { origin: "https://segmentfault.com" },
        document: { getElementById: (id) => id === "__NEXT_DATA__" ? { textContent } : null }
      }) }]
    }
  };
  assert.deepEqual(await probeAccount(platform), { status: "in", matched: "", name: "测试" });
  assert.equal((await probePushLogin("segmentfault")).status, "in");
  textContent = page(null);
  assert.equal((await probeAccount(platform)).status, "out");
  for (textContent of [page(undefined), page({ user: { id: 0 } }), "", "{"]) {
    assert.equal((await probeAccount(platform)).status, "unknown");
  }
  assert.equal(closed, 7);
});
