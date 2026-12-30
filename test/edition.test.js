import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyEdition,
  stripDevOnly,
  checkMarkers,
  storeManifest,
  storeChangelog,
  STORE_FORBIDDEN,
  STORE_DROP_FILES,
  STORE_DROP_SCRIPTS,
  STORE_KEEP_HOSTS
} from "../store/edition.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function files(dir) {
  const out = [];
  for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name !== "vendor") out.push(...files(rel));
    } else if (/\.(m?js|html|css)$/.test(ent.name)) out.push(rel);
  }
  return out;
}

const SOURCES = ["background.js", ...files("app"), ...files("shared"), ...files("content")].filter(
  (rel) => !STORE_DROP_FILES.includes(rel.split(path.sep).join("/"))
);

test("商店版：去掉 @dev-only 后，包里不再有 YouTube 下载的代码", () => {
  let blocks = 0;
  for (const rel of SOURCES) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    blocks += checkMarkers(text, rel);
    const out = stripDevOnly(text, rel);
    for (const word of STORE_FORBIDDEN) assert.ok(!out.includes(word), `${rel} 在商店版里还有「${word}」，要放进 @dev-only 标记里`);
  }
  assert.ok(blocks >= 5, "YouTube 下载的标记不见了");
  assert.ok(STORE_FORBIDDEN.includes("批量采集"));
  assert.ok(STORE_FORBIDDEN.includes("collect-core.js"));
});

test("商店版去掉批量采集和专用图标，保留 Instagram 发布", () => {
  for (const file of ["shared/feed-scan.js", "shared/batch-worker.js", "app/batch-run.js", "app/batch.html", "app/batch.js"]) {
    assert.ok(STORE_DROP_FILES.includes(file), file);
  }
  assert.ok(STORE_DROP_FILES.includes("app/home-art/batch.svg"));
  assert.ok(STORE_FORBIDDEN.includes("scanInstagramFeed"));
  assert.ok(STORE_DROP_FILES.includes("shared/quiet-tabs.js"));
  assert.ok(STORE_DROP_FILES.includes("shared/batch-instagram.js"));
  assert.ok(STORE_DROP_FILES.includes("shared/batch-ai.js"));
  assert.ok(STORE_FORBIDDEN.includes("AI 关键词筛选"));
  assert.ok(STORE_FORBIDDEN.includes("AI 排除内容"));
  assert.ok(STORE_FORBIDDEN.includes("batchExcludeReason"));
  assert.doesNotMatch(stripDevOnly(fs.readFileSync(path.join(ROOT, "app/settings.html"), "utf8")), /AI 排除内容/);
  assert.ok(STORE_FORBIDDEN.includes("advanceInstagramFeed"));
  assert.ok(STORE_FORBIDDEN.includes("chrome.tabGroups"));
  for (const name of ["Facebook", "Pinterest", "Threads", "Douyin", "Kuaishou"]) {
    assert.ok(STORE_DROP_FILES.includes(`shared/feed-${name.toLowerCase()}.js`), name);
    assert.ok(STORE_FORBIDDEN.includes(`scan${name}Feed`), name);
  }
  for (const icon of ["pinterest.png", "threads.webp", "kuaishou.ico"]) {
    assert.ok(STORE_DROP_FILES.includes(`assets/plat/${icon}`), icon);
  }
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.ok(src.permissions.includes("tabGroups"));
  assert.ok(!storeManifest(src).permissions.includes("tabGroups"));
  assert.ok(storeManifest(src).host_permissions.includes("https://*.instagram.com/*"));
});

test("商店版删除批量同步和直接发布委托，保留编辑器自己的发布开关", () => {
  assert.ok(STORE_DROP_FILES.includes("shared/batch-sync.js"));
  assert.ok(STORE_FORBIDDEN.includes("resolveBatchTarget"));
  assert.ok(STORE_FORBIDDEN.includes("batchToken"));
  for (const file of ["app/app.js", "app/photo.js", "background.js"]) {
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.match(src, /batchToken/);
    assert.doesNotMatch(stripDevOnly(src), /batchToken|resolveBatchTarget|batch-sync/);
  }
  assert.match(stripDevOnly(fs.readFileSync(path.join(ROOT, "background.js"), "utf8")), /autoPublishOn\(autoPublishMap, p.id\)/);
});

test("定时采集只在开发者版注册，商店版去掉闹钟和专用模块", () => {
  for (const file of ["shared/batch-config.js", "shared/batch-schedule.js"]) {
    assert.ok(STORE_DROP_FILES.includes(file));
    assert.ok(fs.existsSync(path.join(ROOT, file)));
  }
  for (const word of ["定时采集", "inkstream-batch-daily", "initBatchSchedule"]) {
    assert.ok(STORE_FORBIDDEN.includes(word));
  }
  const src = fs.readFileSync(path.join(ROOT, "background.js"), "utf8");
  assert.match(src, /initBatchSchedule\(/);
  assert.doesNotMatch(stripDevOnly(src), /batch-schedule|initBatchSchedule/);
});

test("商店版去掉运营及其入口，保留小红书、Instagram 和掘金沸点发布", () => {
  for (const file of ["app/home-art/operations.svg", "app/operations.html", "app/operations.js", "app/operations.css", "app/operations-form.js", "app/operations-run.js", "app/operations-rules.js", "shared/operations-schedule.js", "shared/operations-xhs.js", "shared/operations-instagram.js"]) {
    assert.ok(STORE_DROP_FILES.includes(file), file);
    assert.ok(fs.existsSync(path.join(ROOT, file)), file);
  }
  for (const file of ["app/entries.js", "app/page-switch.js", "app/home-dashboard.js"]) {
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    if (file === "app/entries.js") assert.match(src, /operations\.html/);
    if (file === "app/page-switch.js") assert.match(src, /entryGroups\(\)/);
    assert.doesNotMatch(stripDevOnly(src), /operations|运营/);
  }
  assert.ok(STORE_FORBIDDEN.includes("xhsLikeStep"));
  assert.ok(STORE_FORBIDDEN.includes("xhsBrowseDetail"));
  assert.ok(STORE_FORBIDDEN.includes("initOperationsSchedule"));
  assert.ok(STORE_FORBIDDEN.includes("operationCommentStep"));
  assert.ok(STORE_FORBIDDEN.includes("inkstream:operations-ai-config"));
  assert.ok(STORE_DROP_FILES.includes("shared/operations-comment.js"));
  assert.ok(STORE_DROP_FILES.includes("shared/operations-comment-dom.js"));
  assert.ok(STORE_FORBIDDEN.includes("inkstream-operations-next"));
  for (const file of ["background.js", "app/data.js", "app/settings.html"]) {
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.doesNotMatch(stripDevOnly(src), /operations-schedule|initOperationsSchedule|inkstream:operations/);
  }
  assert.ok(STORE_FORBIDDEN.includes("instagramLikeStep"));
  assert.ok(STORE_DROP_FILES.includes("shared/operations-juejin.js"));
  assert.ok(STORE_FORBIDDEN.includes("juejinPinStep"));
  assert.ok(STORE_FORBIDDEN.includes("juejinPinDetail"));
  assert.match(stripDevOnly(fs.readFileSync(path.join(ROOT, "content/adapter.js"), "utf8")), /juejin_pin: fillJuejinPin/);
  assert.ok(STORE_FORBIDDEN.includes("openOperationPresets"));
  assert.doesNotMatch(stripDevOnly(fs.readFileSync(path.join(ROOT, "app/local-residue.js"), "utf8")), /inkstream:operations/);
  assert.ok(STORE_FORBIDDEN.includes("按关键词点赞"));
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.ok(storeManifest(src).host_permissions.includes("https://*.xiaohongshu.com/*"));
  assert.ok(storeManifest(src).host_permissions.includes("https://*.instagram.com/*"));
  assert.ok(storeManifest(src).host_permissions.includes("https://*.juejin.cn/*"));
});

test("商店版：除允许的名单数据外，不再出现「飞书」", () => {
  const allowed = new Set(["shared/platforms.js", "shared/brand-icons.js"]);
  for (const rel of SOURCES) {
    const norm = rel.split(path.sep).join("/");
    if (allowed.has(norm)) continue;
    const out = stripDevOnly(fs.readFileSync(path.join(ROOT, rel), "utf8"), rel);
    assert.ok(!out.includes("飞书"), `${rel} 在商店版里还有「飞书」，要放进 @dev-only 标记里`);
  }
});

test("标记写法：JS 和 HTML 两种都能删，没配对就报错", () => {
  assert.equal(stripDevOnly('a /* @dev-only */ "YouTube" /* @end-dev-only */ b'), "a  b");
  assert.equal(stripDevOnly("x<!-- @dev-only -->YouTube、<!-- @end-dev-only -->y"), "xy");
  assert.equal(stripDevOnly("f();\n  /* @dev-only：说明 */\n  g();\n  /* @end-dev-only */\nh();"), "f();\n\nh();");
  assert.throws(() => stripDevOnly("/* @dev-only */ 没有结束"));
});

test("工具栏和扩展管理页共用各版图标，开发者版保留金色，商店版换回蓝色", (t) => {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "inkstream-icons-"));
  t.after(() => fs.rmSync(stage, { recursive: true, force: true }));
  for (const item of ["manifest.json", "background.js", "app", "content", "shared", "assets"]) {
    fs.cpSync(path.join(ROOT, item), path.join(stage, item), { recursive: true });
  }
  for (const edition of ["dev", "store"]) {
    applyEdition(edition, stage);
    const manifest = JSON.parse(fs.readFileSync(path.join(stage, "manifest.json"), "utf8"));
    assert.deepEqual(manifest.action.default_icon, manifest.icons);
    assert.ok(manifest.icons[16] && manifest.icons[32]);
    for (const [size, file] of Object.entries(manifest.icons)) {
      const dev = fs.readFileSync(path.join(ROOT, file));
      const store = fs.readFileSync(path.join(ROOT, "store", file));
      const icon = fs.readFileSync(path.join(stage, file));
      assert.ok(!dev.equals(store), file);
      assert.deepEqual(icon, edition === "dev" ? dev : store, file);
      // PNG 的 IHDR 依次记录宽度和高度。
      assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20)], [+size, +size], file);
    }
  }
});

test("商店版 manifest：不带 key，不注入全量采集器，保留转存按钮和发布平台", () => {
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const m = storeManifest({ ...src, key: "abc" });
  assert.ok(!("key" in m));
  const text = JSON.stringify(m);
  assert.ok(!/youtu\.be|googlevideo|ytimg/.test(text));
  // 开发者版采集器不注入，悬浮按钮只有五个平台
  const scripts = m.content_scripts.flatMap((c) => c.js);
  for (const f of STORE_DROP_SCRIPTS) assert.ok(!scripts.includes(f), `商店版还注入了 ${f}`);
  assert.ok(scripts.includes("content/adapter.js") && scripts.includes("content/bridge.js"));
  const buttons = m.content_scripts.find((c) => c.js.includes("content/inline-buttons.js"));
  assert.deepEqual(buttons.matches, ["instagram.com", "xiaohongshu.com", "x.com", "twitter.com", "reddit.com", "facebook.com"].map((h) => `https://*.${h}/*`));
  assert.deepEqual(m.permissions, ["tabs", "scripting", "storage", "unlimitedStorage", "alarms", "cookies"]);
  assert.deepEqual(m.host_permissions, STORE_KEEP_HOSTS);
  assert.deepEqual(m.optional_host_permissions, src.optional_host_permissions);
  // 去掉批量下载和改请求头的权限
  for (const p of ["downloads", "offscreen", "declarativeNetRequestWithHostAccess"]) assert.ok(!m.permissions.includes(p), p);
  assert.ok(src.permissions.includes("downloads"), "开发者版的权限不能动");
  // 网站权限只留白名单里的；发布脚本注入的每个网站都要有权限
  for (const h of m.host_permissions) assert.ok(STORE_KEEP_HOSTS.includes(h), h);
  const covered = (url) =>
    m.host_permissions.some((h) => {
      const [, scheme, host] = /^(\w+):\/\/([^/]+)\//.exec(h);
      const u = new URL(url.replace(/\*/g, "x"));
      const bare = host.replace(/^\*\./, "");
      return u.protocol === scheme + ":" && (u.hostname === bare || u.hostname.endsWith("." + bare));
    });
  for (const cs of m.content_scripts) for (const url of cs.matches) assert.ok(covered(url), `商店版缺 ${url} 的网站权限`);
  assert.ok(m.host_permissions.includes("https://*.youtube.com/*"));
  assert.ok(src.host_permissions.includes("https://*.bilibili.com/*"));
  assert.ok(m.host_permissions.includes("https://member.bilibili.com/*"));
  assert.ok(!m.host_permissions.includes("https://*.bilibili.com/*"));
  for (const file of ["content/adapter.js", "content/bridge.js"]) {
    assert.ok(m.content_scripts.find(cs => cs.js.includes(file)).matches.includes("https://member.bilibili.com/platform/upload/*"));
  }
  assert.ok(m.host_permissions.length < src.host_permissions.length);
});

test("商店版删掉的文件，源码里只有开发者版标记里的代码在用", () => {
  const dropped = new Set(STORE_DROP_FILES);
  for (const rel of [...files("app"), ...files("shared"), ...files("content"), "background.js"]) {
    if (dropped.has(rel) || !/\.(js|html)$/.test(rel)) continue;
    const out = stripDevOnly(fs.readFileSync(path.join(ROOT, rel), "utf8"), rel);
    for (const f of dropped) {
      const base = path.basename(f);
      const re = new RegExp(`(?:from\\s*|import\\(\\s*|import\\s+|src=|href=)["'][^"']*\\b${base.replace(/\./g, "\\.")}["']`);
      assert.ok(!re.test(out), `${rel} 在商店版里还引用 ${f}`);
    }
  }
});

test("版本开关：源码是开发者版，裁剪后是商店版", async () => {
  const src = fs.readFileSync(path.join(ROOT, "shared/edition.js"), "utf8");
  const load = (code) => import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  const dev = await load(src);
  assert.equal(dev.EDITION, "dev");
  assert.equal(dev.IS_STORE, false);
  const store = await load(stripDevOnly(src));
  assert.equal(store.EDITION, "store");
  assert.equal(store.IS_STORE, true);
});

test("商店版 CHANGELOG 只留当前版本，去掉开发者版的行", () => {
  const src = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).version;
  const out = storeChangelog(src, version);
  const heads = out.split("\n").filter((l) => /^##\s/.test(l));
  assert.equal(heads.length, 1);
  assert.ok(heads[0].startsWith(`## ${version} · `), "当前版本的标题和日期要留着，关于页靠它算发布日期");
  assert.ok(!out.includes("开发者版"));
  for (const word of STORE_FORBIDDEN) assert.ok(!out.includes(word));
});
