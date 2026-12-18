import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { agentCollectFeed, agentJob, agentStatus, AGENT_FEED_PLATFORMS } from "../shared/agent-tasks.js";
import { FEEDS } from "../shared/feed-scan.js";

test("连接器声明的首页平台与插件一致，包含小红书和 Instagram", () => {
  const connector = fileURLToPath(new URL("../connector/inkstream-connector.mjs", import.meta.url));
  // 把配置目录指向文件，让连接器不读取本机配对配置、不启动网络服务。
  const result = spawnSync(process.execPath, [connector], {
    env: { ...process.env, INKSTREAM_HOME: connector },
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n",
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  const tool = JSON.parse(result.stdout).result.tools.find((item) => item.name === "inkstream_collect_feed");
  assert.deepEqual(tool.inputSchema.properties.platform.enum, AGENT_FEED_PLATFORMS);
  assert.ok(AGENT_FEED_PLATFORMS.includes("xhs"));
  assert.ok(AGENT_FEED_PLATFORMS.includes("instagram"));
});

test("Agent 按 ins 打开 Instagram，沿用数量限制，遇到登录验证时保留窗口", async (t) => {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    if (ms < 5000) queueMicrotask(fn);
  });
  const actions = [];
  globalThis.chrome = {
    storage: { local: { get: async () => ({}), set: async () => {} } },
    runtime: { getManifest: () => ({ version: "test" }) },
    windows: {
      create: async ({ url }) => {
        actions.push(url);
        return { id: 1, tabs: [{ id: 2 }] };
      },
      update: async (id, options) => actions.push([id, options]),
      remove: async () => actions.push("closed")
    },
    tabs: { get: async () => ({ status: "complete" }) },
    scripting: { executeScript: async ({ func }) => {
      actions.push(func);
      return [{ result: { cards: [], loginWall: true } }];
    } }
  };

  const status = await agentStatus();
  assert.deepEqual(status.feed_platforms.map((p) => p.id), AGENT_FEED_PLATFORMS);
  await assert.rejects(agentCollectFeed({ platform: "instagram", count: 31 }), /1 到 30/);
  const job = await agentCollectFeed({ platform: " INS " });
  assert.equal(job.params.platform, "instagram");
  assert.equal(job.params.count, 10);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(actions, [FEEDS.instagram.homeUrl(), FEEDS.instagram.scan, [1, { focused: true }]]);
  assert.equal((await agentJob(job)).need_login, true);
});
