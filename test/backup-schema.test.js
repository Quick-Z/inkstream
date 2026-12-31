/** 备份导入的清洗规则（app/backup-schema.js）：导入的是不可信文件，这些规则挡的是坏数据和注入 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { setupDom } from "./helpers/dom.js";
import { stripDevOnly } from "../store/edition.mjs";

setupDom();
const b = await import("../app/backup-schema.js");
const NOW = 1_800_000_000_000;

test("isSafeId / clampStamp", () => {
  assert.equal(b.isSafeId("abc_DEF-1"), true);
  assert.equal(b.isSafeId("../x"), false);
  assert.equal(b.isSafeId("a".repeat(65)), false);
  assert.equal(b.clampStamp("x", NOW), 0);
  assert.equal(b.clampStamp(NOW + 999, NOW), NOW);
  assert.equal(b.clampStamp(123, NOW), 123);
});

test("cover / 图片 dataUrl 只收 data:image", () => {
  assert.equal(b.isSafeCover("data:image/png;base64,AAAA"), true);
  assert.equal(b.isSafeCover("data:image/svg+xml;base64,AAAA"), false);
  assert.equal(b.isSafeCover("javascript:alert(1)"), false);
  assert.equal(b.isSafeImageDataUrl("data:image/svg+xml;base64,AAAA"), true);
  assert.equal(b.isSafeImageDataUrl("data:text/html;base64,AAAA"), false);
});

test("cleanFileName / cleanMime", () => {
  assert.equal(b.cleanFileName("../../etc/passwd"), "etcpasswd");
  assert.equal(b.cleanFileName("图 片 1.png"), "图片1.png");
  assert.equal(b.cleanFileName("", "fallback"), "fallback");
  assert.equal(b.cleanFileName("a..b.png"), "a.b.png");
});

test("cleanDoc", () => {
  assert.equal(b.cleanDoc("article", null, NOW), null);
  const d = b.cleanDoc("article", { title: 5, updatedAt: NOW * 2, cover: "http://x" }, NOW);
  assert.deepEqual(d, { title: "5", updatedAt: NOW, cover: null });
  const c = b.cleanDoc("collect", { url: "javascript:x", platform: "<b>", cover: "bad" }, NOW);
  assert.deepEqual(c, { url: "", platform: "generic", cover: "" });
});

test("cleanMediaList", () => {
  const out = b.cleanMediaList([
    { dataUrl: "data:text/html;base64,AA" },
    { dataUrl: "data:image/png;base64,AA", filename: "a b.png", url: "javascript:x" },
    "not an object"
  ]);
  assert.deepEqual(out, [{ dataUrl: "data:image/png;base64,AA", filename: "ab.png", url: "" }]);
  assert.deepEqual(b.cleanMediaList("x"), []);
});

test("cleanIndexEntry / cleanTrashList", () => {
  assert.equal(b.cleanIndexEntry({ id: "../x" }, NOW), null);
  assert.deepEqual(b.cleanIndexEntry({ id: "a1", title: "t", nested: { x: 1 }, "bad-key": 1, updatedAt: NOW * 2, url: "ftp://x" }, NOW), {
    id: "a1",
    title: "t",
    updatedAt: NOW,
    url: ""
  });
  const trash = b.cleanTrashList([{ id: "a" }, { id: "a" }, { id: "b", deletedAt: 5, pos: -3 }], NOW);
  assert.deepEqual(trash, [
    { id: "a", deletedAt: NOW },
    { id: "b", pos: 0, deletedAt: 5 }
  ]);
});

test("新增备份白名单严格清洗推送平台组合、拆卡偏好及开发者版运营与批量采集规则", () => {
  // 1. 推送平台组合（长文/图文/视频）
  const cleanArticle = JSON.parse(b.cleanLsValue("inkstream:push-platforms:article", JSON.stringify({
    pins: ["wechat", "wechat", "evil_site"],
    groups: [
      { name: "技术主发", ids: ["wechat", "juejin", "fake"] },
      { name: "技术主发", ids: ["zhihu"] },
      { name: "空组", ids: ["unknown"] }
    ],
    extra: "drop-me"
  })));
  assert.deepEqual(cleanArticle, {
    pins: ["wechat"],
    groups: [{ name: "技术主发", ids: ["wechat", "juejin"] }]
  });
  assert.equal(b.cleanLsValue("inkstream:push-platforms:photo", JSON.stringify({ pins: ["invalid"], groups: [] })), null);
  const cleanVideo = JSON.parse(b.cleanLsValue("inkstream:push-platforms:video", JSON.stringify({
    pins: ["youtube_video", "bad"],
    groups: [{ name: "视频分发", ids: ["bilibili_video", "youtube_video"] }]
  })));
  assert.deepEqual(cleanVideo, {
    pins: ["youtube_video"],
    groups: [{ name: "视频分发", ids: ["bilibili_video", "youtube_video"] }]
  });

  // 2. 拆卡偏好
  assert.deepEqual(JSON.parse(b.cleanLsValue("inkstream:split-prefs", JSON.stringify({ background: "cream", secret: "no" }))), { background: "cream" });
  assert.equal(b.cleanLsValue("inkstream:split-prefs", JSON.stringify({ background: "javascript:bad" })), null);

  // 3. 开发者版：运营规则与运营方案
  const cleanOp = JSON.parse(b.cleanLsValue("inkstream:operations", JSON.stringify({
    defaults: { keywords: "手冲咖啡", browse: true, browseLimit: 5, apiKey: "secret-leak" },
    platforms: { xhs: { enabled: true }, injected: { enabled: true } }
  })));
  assert.equal(cleanOp.defaults.keywords, "手冲咖啡");
  assert.equal(cleanOp.defaults.apiKey, undefined);
  assert.equal(cleanOp.platforms.injected, undefined);
  assert.equal(b.cleanLsValue("inkstream:operations", "not-json"), null);

  const cleanPresets = JSON.parse(b.cleanLsValue("inkstream:operations:presets", JSON.stringify([
    { name: "日常", config: { defaults: { keywords: "摄影" }, apiKey: "secret" } },
    { name: "日常", config: { defaults: { keywords: "重复名应忽略" } } },
    { name: "", config: {} }
  ])));
  assert.equal(cleanPresets.length, 1);
  assert.equal(cleanPresets[0].name, "日常");
  assert.doesNotMatch(JSON.stringify(cleanPresets), /secret/);

  // 4. 开发者版：批量采集配置（chrome.storage.local）
  const cleanBatch = b.cleanCsValue("inkstream:batch-config", {
    quiet: true,
    schedule: { enabled: true, time: "09:30" },
    platforms: {
      xhs: { enabled: true, perRun: 8, keywords: ["手冲"], aiExclude: ["引流"], after: "push", pushPhoto: ["xhs", "bad"] },
      unknown: { enabled: true }
    },
    apiKey: "never-store"
  });
  assert.equal(cleanBatch.platforms.xhs.perRun, 8);
  assert.deepEqual(cleanBatch.platforms.xhs.pushPhoto, ["xhs"]);
  assert.equal(cleanBatch.platforms.unknown, undefined);
  assert.equal(cleanBatch.apiKey, undefined);
  assert.equal(b.cleanCsValue("inkstream:batch-config", { unrelated: 1 }), null);

  // 中文标签清晰可读
  assert.equal(b.settingLabel("inkstream:push-platforms:article", "ls"), "长文推送平台组合");
  assert.equal(b.settingLabel("inkstream:split-prefs", "ls"), "拆卡偏好");
  assert.equal(b.settingLabel("inkstream:operations", "ls"), "运营规则");
  assert.equal(b.settingLabel("inkstream:operations:presets", "ls"), "运营方案");
  assert.equal(b.settingLabel("inkstream:batch-config", "cs"), "批量采集规则");
});

test("端到端备份导出、清理本地残留后恢复完整保留新增配置，且不导出仅本机密钥与日志", async (t) => {
  const prevIdb = globalThis.indexedDB;
  const prevChrome = globalThis.chrome;
  const prevBc = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = undefined;
  const docs = new Map();
  const req = (result) => { const r = { result: structuredClone(result) }; queueMicrotask(() => r.onsuccess?.()); return r; };
  globalThis.indexedDB = {
    open() {
      const transaction = () => {
        const store = {
          get: (k) => req(docs.get(k)),
          getAllKeys: () => req([...docs.keys()]),
          getAll: () => req([...docs.values()]),
          put: (v, k) => { docs.set(k, structuredClone(v)); },
          delete: (k) => { docs.delete(k); }
        };
        const tx = { objectStore: () => store };
        queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
        return tx;
      };
      const r = { result: { transaction } };
      queueMicrotask(() => r.onsuccess());
      return r;
    }
  };
  const csStore = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in csStore).map((k) => [k, structuredClone(csStore[k])])),
        set: async (patch) => Object.assign(csStore, structuredClone(patch)),
        remove: async (keys) => { for (const k of [keys].flat()) delete csStore[k]; }
      }
    }
  };
  t.after(() => {
    globalThis.indexedDB = prevIdb;
    globalThis.chrome = prevChrome;
    globalThis.BroadcastChannel = prevBc;
    localStorage.clear();
  });

  const { createBackup, readBackup, planRestore, applyRestore } = await import("../app/backup.js");
  const { clearLocalResidue } = await import("../app/local-residue.js");

  localStorage.clear();
  localStorage.setItem("inkstream:push-platforms:article", JSON.stringify({ pins: ["wechat"], groups: [{ name: "主发", ids: ["wechat", "juejin"] }] }));
  localStorage.setItem("inkstream:split-prefs", JSON.stringify({ background: "gray" }));
  localStorage.setItem("inkstream:operations", JSON.stringify({ defaults: { keywords: "咖啡" } }));
  localStorage.setItem("inkstream:operations:presets", JSON.stringify([{ name: "晨间", config: { defaults: { keywords: "咖啡" } } }]));
  // 仅本机敏感/运行时状态：绝不能进备份
  localStorage.setItem("inkstream:ai-config", JSON.stringify({ apiKey: "secret-writing-key" }));
  localStorage.setItem("inkstream:image-ai-config", JSON.stringify({ apiKey: "secret-image-key" }));
  localStorage.setItem("inkstream:topics-last:v1", JSON.stringify({ version: 1, ideas: [{ title: "本地快照" }] }));
  csStore["inkstream:batch-config"] = { quiet: false, schedule: { enabled: true, time: "08:15" }, platforms: { xhs: { enabled: true, perRun: 6 } } };
  csStore["inkstream:operations:log"] = [{ platform: "xhs", key: "p1", title: "审计日志", commentText: "私密日志" }];
  csStore["inkstream:batch-live"] = { running: true };

  const { blob } = await createBackup();
  const backup = await readBackup(blob);
  const lsZip = JSON.parse(await backup.zip.text("local-storage.json"));
  const csZip = JSON.parse(await backup.zip.text("chrome-storage.json"));

  for (const key of ["inkstream:push-platforms:article", "inkstream:split-prefs", "inkstream:operations", "inkstream:operations:presets"]) {
    assert.ok(lsZip[key], `应导出 ${key}`);
  }
  assert.ok(csZip["inkstream:batch-config"], "应导出批量采集规则");
  for (const secretKey of ["inkstream:ai-config", "inkstream:image-ai-config", "inkstream:topics-last:v1"]) {
    assert.equal(lsZip[secretKey], undefined, `不得导出仅本机键 ${secretKey}`);
  }
  for (const runtimeKey of ["inkstream:operations:log", "inkstream:batch-live"]) {
    assert.equal(csZip[runtimeKey], undefined, `不得导出仅本机键 ${runtimeKey}`);
  }

  // 清理本地残留后从备份恢复，且本机已有配置优先不被覆盖
  clearLocalResidue("all");
  localStorage.removeItem("inkstream:push-platforms:article");
  localStorage.setItem("inkstream:split-prefs", JSON.stringify({ background: "cream" }));
  delete csStore["inkstream:batch-config"];

  const plan = await planRestore(backup);
  assert.ok(plan.summary.settings.labels.includes("长文推送平台组合"));
  assert.ok(plan.summary.settings.labels.includes("运营规则"));
  assert.ok(plan.summary.settings.labels.includes("批量采集规则"));
  const res = await applyRestore(plan);
  assert.equal(res.errors, 0);
  assert.deepEqual(JSON.parse(localStorage.getItem("inkstream:push-platforms:article")).pins, ["wechat"]);
  assert.deepEqual(JSON.parse(localStorage.getItem("inkstream:split-prefs")), { background: "cream" }, "本机已有设置优先");
  assert.equal(JSON.parse(localStorage.getItem("inkstream:operations")).defaults.keywords, "咖啡");
  assert.equal(JSON.parse(localStorage.getItem("inkstream:operations:presets"))[0].name, "晨间");
  assert.equal(csStore["inkstream:batch-config"].schedule.time, "08:15");
});

test("全仓库持久化存储键覆盖率契约：每个键必须登记进备份白名单或仅本机清单，商店版不泄漏开发者版键", () => {
  assert.ok(b.LOCAL_ONLY_STORAGE_KEYS && typeof b.LOCAL_ONLY_STORAGE_KEYS === "object");

  // 1. 备份白名单与仅本机清单严格互斥
  for (const key of Object.keys(b.LOCAL_ONLY_STORAGE_KEYS)) {
    assert.equal(Object.hasOwn(b.LS_RULES, key), false, `${key} 不能同时在 LS_RULES 和 LOCAL_ONLY_STORAGE_KEYS`);
    assert.equal(Object.hasOwn(b.CS_RULES, key), false, `${key} 不能同时在 CS_RULES 和 LOCAL_ONLY_STORAGE_KEYS`);
  }

  // 2. AST 扫描源码中实际用于 localStorage / chrome.storage.local 的全部 inkstream:* 持久化键
  const require = createRequire(import.meta.url);
  const espree = require("espree");
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const walk = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === "vendor" || ent.name === "node_modules") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walk(full));
      else if (full.endsWith(".js") || full.endsWith(".mjs")) out.push(full);
    }
    return out;
  };
  const visit = (node, fn) => {
    if (!node || typeof node !== "object") return;
    fn(node);
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach((c) => visit(c, fn));
      else if (v && typeof v.type === "string") visit(v, fn);
    }
  };
  const literalOf = (node, env) => {
    if (!node) return [];
    if (node.type === "Literal" && typeof node.value === "string") return [node.value];
    if (node.type === "TemplateLiteral") {
      const raw = node.quasis[0]?.value?.cooked || "";
      if (raw.startsWith("inkstream:")) return [raw + (node.expressions.length ? "*" : "")];
    }
    if (node.type === "Identifier" && env.has(node.name)) return env.get(node.name);
    if (node.type === "BinaryExpression" && node.operator === "+") {
      const left = literalOf(node.left, env);
      if (left.some((v) => v.startsWith("inkstream:"))) return left.map((v) => v + "*");
    }
    if (node.type === "ArrayExpression") return node.elements.flatMap((el) => literalOf(el, env));
    if (node.type === "ObjectExpression") {
      return node.properties.flatMap((p) =>
        p.type === "Property"
          ? (p.computed ? literalOf(p.key, env) : p.key.type === "Literal" ? [String(p.key.value)] : [])
          : []
      );
    }
    return [];
  };
  const isStorageCall = (callee) => {
    if (!callee || callee.type !== "MemberExpression") return false;
    const prop = callee.property?.name;
    const obj = callee.object;
    if (obj?.type === "Identifier" && obj.name === "localStorage" && ["getItem", "setItem", "removeItem"].includes(prop)) return true;
    if (obj?.type === "MemberExpression" && obj.property?.name === "local" && ["get", "set", "remove"].includes(prop)) return true;
    if (obj?.type === "Identifier" && ["local", "storage"].includes(obj.name) && ["get", "set", "remove"].includes(prop)) return true;
    return false;
  };
  const files = [
    ...walk(path.join(root, "app")),
    ...walk(path.join(root, "shared")),
    ...walk(path.join(root, "content")),
    path.join(root, "background.js")
  ];
  const exportedConsts = new Map();
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    let ast;
    try { ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "module" }); }
    catch { ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "script" }); }
    visit(ast, (n) => {
      if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && n.init?.type === "Literal" && typeof n.init.value === "string" && n.init.value.startsWith("inkstream:")) {
        exportedConsts.set(n.id.name, [n.init.value]);
      }
    });
  }
  const discovered = new Set();
  for (const f of files) {
    if (path.relative(root, f) === "app/backup-schema.js") continue;
    const src = fs.readFileSync(f, "utf8");
    let ast;
    try { ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "module" }); }
    catch { ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "script" }); }
    const env = new Map(exportedConsts);
    visit(ast, (n) => {
      if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && n.init) {
        const vals = literalOf(n.init, env).filter((v) => v.startsWith("inkstream:"));
        if (vals.length) env.set(n.id.name, vals);
      }
    });
    visit(ast, (n) => {
      if (n.type === "CallExpression" && isStorageCall(n.callee)) {
        for (const k of literalOf(n.arguments[0], env)) {
          if (k.startsWith("inkstream:")) discovered.add(k);
        }
      }
    });
  }

  const isCovered = (key) => {
    if (key.endsWith("*")) {
      const prefix = key.slice(0, -1);
      if (Object.keys(b.LS_RULES).some((k) => k.startsWith(prefix))) return true;
      if (Object.keys(b.CS_RULES).some((k) => k.startsWith(prefix))) return true;
      if (b.lsRuleFor(prefix + "doc1") || b.lsRuleFor(prefix + "article:doc1")) return true;
      return false;
    }
    return Object.hasOwn(b.LS_RULES, key) || Object.hasOwn(b.CS_RULES, key) || Object.hasOwn(b.LOCAL_ONLY_STORAGE_KEYS, key);
  };

  const unregistered = [...discovered].filter((k) => !isCovered(k)).sort();
  assert.deepEqual(unregistered, [], `发现未登记的持久化键（请显式加入 LS_RULES / CS_RULES 或 LOCAL_ONLY_STORAGE_KEYS）：${unregistered.join(", ")}`);

  // 3. 商店版裁剪后的 app/backup-schema.js 不含开发者版专属键
  const stripped = stripDevOnly(fs.readFileSync(path.join(root, "app/backup-schema.js"), "utf8"), "app/backup-schema.js");
  assert.doesNotMatch(stripped, /inkstream:operations|inkstream:batch-|inkstream:agent/);
  assert.match(stripped, /inkstream:push-platforms:article/);
  assert.match(stripped, /inkstream:split-prefs/);
});
