import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { AGENT_CONFIG_KEY, AGENT_STATUS_KEY, CONNECTOR_PORT } from "../shared/agent-keys.js";

async function setup(t, fetchHealth) {
  const config = { enabled: true, token: "test-only" };
  const sockets = [];
  const states = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const oldChrome = globalThis.chrome;
  t.after(() => {
    if (oldChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = oldChrome;
  });
  globalThis.chrome = {
    alarms: { create() {}, async clear() {} },
    storage: { local: {
      get: async () => ({ [AGENT_CONFIG_KEY]: config }),
      set: async (values) => states.push(values[AGENT_STATUS_KEY].state)
    } }
  };
  const probe = t.mock.method(globalThis, "fetch", fetchHealth);
  t.mock.method(globalThis, "WebSocket", function (url) {
    sockets.push(url);
    return { close() {} };
  });
  const { syncAgentLink } = await import(`../shared/agent-link.js?test=${encodeURIComponent(t.name)}`);
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  return { config, sockets, states, probe, sync: syncAgentLink, advance };
}

test("连接器离线只探测本机，按退避时间重试，服务恢复后只建一条连接", async (t) => {
  let online = false;
  const { sync, advance, probe, sockets, states } = await setup(t, async () => {
    if (!online) throw new TypeError("Failed to fetch");
    return { type: "opaque" };
  });
  await sync();
  const [url, options] = probe.mock.calls[0].arguments;
  assert.equal(url, `http://127.0.0.1:${CONNECTOR_PORT}/health`);
  assert.equal(options.mode, "no-cors");
  assert.equal(options.credentials, "omit");
  assert.equal(options.cache, "no-store");
  await advance(1000);
  await sync(); // 闹钟不能跳过退避或重复安排连接
  await advance(1999);
  assert.equal(probe.mock.callCount(), 2);
  assert.deepEqual(states, ["waiting"]);
  assert.deepEqual(sockets, []);
  online = true;
  await advance(1);
  await sync();
  assert.deepEqual(sockets, [`ws://127.0.0.1:${CONNECTOR_PORT}/inkstream`]);
});

test("能读取健康检查时，跳过其他服务，允许连接尚未配对的连接器", async (t) => {
  let app = "other";
  const { sync, advance, sockets } = await setup(t, async () => Response.json({ app, extension: false }));
  await sync();
  assert.equal(sockets.length, 0);
  app = "inkstream-connector";
  await advance(1000);
  assert.equal(sockets.length, 1);
});

test("关闭 Agent 时取消探测，迟到的响应不会连接或重试", async (t) => {
  const pending = Promise.withResolvers();
  const { sync, advance, config, sockets, states, probe } = await setup(t, () => pending.promise);
  const first = sync();
  await settle();
  await sync();
  config.enabled = false;
  await sync();
  assert.equal(probe.mock.calls[0].arguments[1].signal.aborted, true);
  pending.resolve({ type: "opaque" });
  await first;
  await advance(60000);
  assert.deepEqual(sockets, []);
  assert.deepEqual(states, ["waiting", "off"]);
  assert.equal(probe.mock.callCount(), 1);
});

test("探测超时后重试，更换口令会取消上一次探测", async (t) => {
  const { sync, advance, config, sockets, probe } = await setup(t, (_, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  );
  const first = sync();
  await settle();
  await advance(2500);
  await first;
  await advance(1000);
  assert.equal(probe.mock.callCount(), 2);
  config.token = "rotated";
  const next = sync();
  await settle();
  assert.equal(probe.mock.calls[1].arguments[1].signal.aborted, true);
  assert.equal(probe.mock.callCount(), 3);
  config.enabled = false;
  await sync();
  await next;
  await advance(60000);
  assert.equal(probe.mock.callCount(), 3);
  assert.deepEqual(sockets, []);
});
