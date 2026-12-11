/** Agent 连接：版本比较，以及仓库里的连接器版本不能低于插件要求的最低版本 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareVersions, connectorOutdated, MIN_CONNECTOR_VERSION } from "../shared/agent-keys.js";

test("compareVersions 按数字逐段比较", () => {
  assert.ok(compareVersions("0.2.0", "0.10.0") < 0);
  assert.ok(compareVersions("1.0.0", "0.9.9") > 0);
  assert.equal(compareVersions("1.2", "1.2.0"), 0);
  assert.ok(compareVersions("", "0.0.1") < 0);
});

test("没报版本或版本低于最低要求的连接器算旧的", () => {
  assert.equal(connectorOutdated(""), true);
  assert.equal(connectorOutdated("0.0.1"), compareVersions("0.0.1", MIN_CONNECTOR_VERSION) < 0);
  assert.equal(connectorOutdated(MIN_CONNECTOR_VERSION), false);
});

test("仓库里的连接器版本满足插件的最低要求", () => {
  const src = readFileSync(new URL("../connector/inkstream-connector.mjs", import.meta.url), "utf8");
  const m = src.match(/const VERSION = "([\d.]+)"/);
  assert.ok(m, "连接器里找不到 VERSION");
  assert.equal(connectorOutdated(m[1]), false, `连接器 ${m[1]} 低于 MIN_CONNECTOR_VERSION ${MIN_CONNECTOR_VERSION}`);
});
