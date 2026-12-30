/**
 * 墨川 — 按版本裁剪打包内容（store/package.sh 调用）
 *
 * 两个版本：
 *   dev   开发者版（GitHub Releases / 网盘）：源码原样，功能最全，含 YouTube 视频下载。
 *   store 商店版（Chrome 应用商店）：支持单篇采集、素材库、写作和推草稿，去掉商店政策不允许 / 容易被拒的功能（清单见 docs/打包规范.md 第 5 节）：
 *         批量采集、Agent 连接、YouTube 视频下载、把别人帖子的原图原视频「下载到本地」、检查更新（商店自己会更新）。
 *
 * 源码里用成对的标记圈出「只在开发者版里有」的代码，商店版打包时连同标记一起删掉：
 *   JS / CSS：  /* @dev-only *\/ … /* @end-dev-only *\/      （开始标记里可以带说明文字）
 *   HTML：      <!-- @dev-only --> … <!-- @end-dev-only -->
 * 删的是包里的副本，源码不动。删完会检查：标记都成对、JS 还能解析、包里不再有商店版不能有的关键代码、
 * 删掉的文件没有人再引用。
 *
 * 用法：node store/edition.mjs <store|dev> <解压后的 inkstream 目录>
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const JS_BLOCK = /\/\*\s*@dev-only\b[\s\S]*?\*\/[\s\S]*?\/\*\s*@end-dev-only\s*\*\//g;
const HTML_BLOCK = /<!--\s*@dev-only\b[\s\S]*?-->[\s\S]*?<!--\s*@end-dev-only\s*-->/g;
const ANY_MARK = /@(?:end-)?dev-only\b/;

/**
 * 商店版必需的网站权限只留发布要用的平台（白名单），
 * 其他站点和媒体在用户选择采集时按需授权。
 * 新增发布平台时把它加进来；test/edition.test.js 会核对 content/adapter.js 注入的网站都在这里。
 */
export const STORE_KEEP_HOSTS = [
  "https://*.weixin.qq.com/*",
  "https://*.juejin.cn/*",
  "http://*.juejin.cn/*",
  "https://*.segmentfault.com/*",
  "https://*.csdn.net/*",
  "http://*.csdn.net/*",
  "https://*.cnblogs.com/*",
  "http://*.cnblogs.com/*",
  "https://*.51cto.com/*",
  "http://*.51cto.com/*",
  "https://*.zhihu.com/*",
  "https://*.toutiao.com/*",
  "http://*.toutiao.com/*",
  "https://*.smzdm.com/*",
  "http://*.smzdm.com/*",
  "https://*.xiaohongshu.com/*",
  "https://*.instagram.com/*",
  "https://*.x.com/*",
  "https://*.twitter.com/*",
  "https://*.facebook.com/*",
  "https://*.reddit.com/*",
  "https://*.watcha.cn/*",
  "https://*.douyin.com/*",
  "https://*.tiktok.com/*",
  "https://member.bilibili.com/*",
  "https://*.youtube.com/*"
];
/** 开发者版采集脚本不进商店版。单篇可见内容只在用户主动操作时注入读取。 */
export const STORE_DROP_SCRIPTS = ["content/collector.js", "content/collect-bridge.js"];
const INLINE_HOSTS = new Set(["instagram.com", "xiaohongshu.com", "x.com", "twitter.com", "facebook.com", "reddit.com"].map((h) => `https://*.${h}/*`));
/**
 * 商店版不要的权限：
 *   downloads / offscreen —— 下载到本地；
 *   tabGroups —— 批量采集时折叠后台标签页；
 *   declarativeNetRequestWithHostAccess —— 采集时临时给图片 CDN 补 Referer（rules/media-referer.json）。
 */
const STORE_DROP_PERMISSIONS = ["downloads", "offscreen", "tabGroups", "declarativeNetRequestWithHostAccess"];
/** 商店版整个删掉的文件：开发者版采集器、Agent 连接和整帖下载 */
export const STORE_DROP_FILES = [
  // 下载到本地
  "app/offscreen.html",
  "app/offscreen.js",
  // 采集引擎和网页里的采集脚本
  "content/collector.js",
  "content/collect-bridge.js",
  "shared/collect-core.js",
  "shared/mp4-mux.js",
  "shared/media-referer.js",
  "rules/media-referer.json",
  // Agent 连接
  "shared/agent-link.js",
  "shared/agent-tasks.js",
  "shared/agent-keys.js",
  "app/settings-agent.js",
  "app/settings-agent.css",
  // 批量采集
  "shared/feed-scan.js",
  "shared/feed-facebook.js",
  "shared/feed-pinterest.js",
  "shared/feed-threads.js",
  "shared/feed-douyin.js",
  "shared/feed-kuaishou.js",
  "assets/plat/pinterest.png",
  "assets/plat/threads.webp",
  "assets/plat/kuaishou.ico",
  "shared/batch-worker.js",
  "shared/batch-ai.js",
  "shared/batch-config.js",
  "shared/batch-schedule.js",
  "shared/batch-sync.js",
  "shared/batch-instagram.js",
  "shared/batch-host.js",
  "shared/quiet-tabs.js",
  "app/home-art/batch.svg",
  "app/batch.html",
  "app/batch.js",
  "app/batch.css",
  "app/batch-run.js",
  "app/batch-autopush.js",
  "app/batch-host.js",
  // 运营
  "app/home-art/operations.svg",
  "app/operations.html",
  "app/operations.js",
  "app/operations-form.js",
  "app/operations.css",
  "app/operations-run.js",
  "app/operations-rules.js",
  "shared/operations-schedule.js",
  "shared/operations-comment.js",
  "shared/operations-comment-dom.js",
  "shared/operations-xhs.js",
  "shared/operations-instagram.js",
  "shared/operations-juejin.js"
];

/** 商店版包里不能出现的东西：出现就说明没删干净，打包失败 */
export const STORE_FORBIDDEN = [
  // YouTube 视频下载
  "ANDROID_VR",
  "youtubei/v1/player",
  "googlevideo",
  "collectYoutube",
  "ytPickStreams",
  // 下载到本地
  "chrome.downloads",
  "chrome.offscreen",
  "runInlineDownload",
  "async function downloadZip",
  "data-vdown",
  "素材库里单独下载",
  "acquireMediaReferer",
  "downloadMuxed",
  "fetchLatestFromRaw",
  "inkstream-update-check",
  "inkstream-offscreen-download",
  "feishuDocUrl",
  "collect-core.js",
  // Agent 连接
  "inkstream:agent-stop",
  "agent-link",
  "agent-tasks",
  "Agent 连接",
  "墨川连接器",
  // 批量采集
  "home-art/batch.svg",
  "home-art/operations.svg",
  "batch.html",
  "batch-worker",
  "batch-ai.js",
  "AI 关键词筛选",
  "AI 排除内容",
  "batchExcludeReason",
  "batch-schedule",
  "batch-sync",
  "batchToken",
  "resolveBatchTarget",
  "整轮采完后",
  "initBatchSchedule",
  "inkstream-batch-daily",
  "定时采集",
  "batch-instagram",
  "advanceInstagramFeed",
  "quiet-tabs",
  "chrome.tabGroups",
  "batch-autopush",
  "scanInstagramFeed",
  "scanFacebookFeed",
  "scanPinterestFeed",
  "scanThreadsFeed",
  "scanDouyinFeed",
  "scanKuaishouFeed",
  "inkstream:batch-",
  "payload.batch",
  "batchRunId",
  "批量采集",
  // 运营
  "operations.html",
  "inkstream:operations",
  "openOperationPresets",
  "initOperationsSchedule",
  "operationCommentStep",
  "inkstream:operations-ai-config",
  "inkstream-operations-next",
  "xhsLikeStep",
  "xhsBrowseDetail",
  "instagramLikeStep",
  "juejinPinStep",
  "juejinPinDetail",
  "runOperations",
  "按关键词点赞",
  "自动点赞",
  // 不提「无水印」
  "水印"
];

/** 数一下开始 / 结束标记是否成对（开发者版也查，免得哪天漏写结束标记、商店版删多了） */
export function checkMarkers(text, file = "") {
  const starts = (text.match(/@dev-only\b/g) || []).length;
  const ends = (text.match(/@end-dev-only\b/g) || []).length;
  if (starts !== ends) throw new Error(`${file}：@dev-only 有 ${starts} 个，@end-dev-only 有 ${ends} 个，没配对`);
  return starts;
}

/** 删掉一段文本里所有「只在开发者版里有」的块 */
export function stripDevOnly(text, file = "") {
  checkMarkers(text, file);
  const out = text.replace(JS_BLOCK, "").replace(HTML_BLOCK, "");
  if (ANY_MARK.test(out)) throw new Error(`${file}：还剩没删掉的 @dev-only 标记（标记写法不对？）`);
  // 整行都被删空的，连行一起去掉
  return out.replace(/\n[ \t]+(?=\n)/g, "\n");
}

/** 商店版 manifest：只保留发布所需的必需权限和五个平台的受控转存按钮，不带固定 ID 的 key（商店首次上传不收这个字段） */
export function storeManifest(manifest) {
  const m = JSON.parse(JSON.stringify(manifest));
  delete m.key;
  delete m.declarative_net_request;
  m.permissions = (m.permissions || []).filter((p) => !STORE_DROP_PERMISSIONS.includes(p));
  // 开发者版单篇采集覆盖 B 站各子域，商店版只需为视频投稿保留创作中心。
  m.host_permissions = (m.host_permissions || [])
    .map(h => h === "https://*.bilibili.com/*" ? "https://member.bilibili.com/*" : h)
    .filter(h => STORE_KEEP_HOSTS.includes(h));
  m.content_scripts = (m.content_scripts || []).filter((cs) => !(cs.js || []).some((f) => STORE_DROP_SCRIPTS.includes(f)));
  for (const script of m.content_scripts) {
    if (script.js?.includes("content/inline-buttons.js")) script.matches = script.matches.filter((host) => INLINE_HOSTS.has(host));
  }
  return m;
}

/** 商店版 CHANGELOG 里要整行去掉的字眼：商店版没有的功能 */
const STORE_CHANGELOG_DROP = /开发者版|批量采集|运营|关键词点赞|自动点赞|Agent|连接器|下载到本地|检查更新|网盘/;

/**
 * 商店版 CHANGELOG：只留开头说明和当前版本这一段。
 * 当前版本里，标题带上面这些字眼的小节整节去掉，正文带这些字眼的行也去掉。
 * 扩展里只用它取当前版本的发布日期；旧版本记录里全是商店版没有的东西。
 */
export function storeChangelog(text, version) {
  const out = [];
  let section = "head";
  let dropSub = false;
  for (const line of text.split("\n")) {
    if (/^##\s+/.test(line)) {
      section = line.replace(/^##\s+/, "").split(/\s*·\s*/)[0].trim() === version ? "keep" : "drop";
      dropSub = false;
    } else if (/^###\s+/.test(line)) {
      dropSub = STORE_CHANGELOG_DROP.test(line);
    }
    if (section === "drop" || dropSub) continue;
    if (STORE_CHANGELOG_DROP.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

function walk(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const TEXT_EXT = new Set([".js", ".mjs", ".html", ".css", ".json", ".md"]);

/** 用 eslint 自带的 espree 解析一遍，确认删完还是合法的 JS（先按模块，不行再按普通脚本） */
function parseCheck(file, code) {
  const require = createRequire(import.meta.url);
  let espree;
  try {
    espree = require("espree");
  } catch (e) {
    console.warn("（没装开发依赖，跳过 JS 语法检查：npm install 后再打包更稳）");
    return false;
  }
  try {
    espree.parse(code, { ecmaVersion: "latest", sourceType: "module" });
  } catch (e) {
    try {
      espree.parse(code, { ecmaVersion: "latest", sourceType: "script" });
    } catch (e2) {
      throw new Error(`${file}：裁剪后 JS 解析失败：${e.message}`);
    }
  }
  return true;
}

/**
 * 删完文件后，包里不能再有人引用它们：JS 的 import、HTML 的 src / href、manifest 里写的文件，
 * 指向的本地文件都必须还在。否则商店版打开某个页面会直接报错。
 */
export function checkRefs(stageDir, manifest) {
  const missing = [];
  const want = (from, ref) => {
    if (!ref || /^(?:[a-z]+:|\/\/|#)/i.test(ref)) return;
    const clean = ref.split(/[?#]/)[0];
    if (!clean) return;
    const target = clean.startsWith("/") ? path.join(stageDir, clean) : path.resolve(path.dirname(from), clean);
    if (!fs.existsSync(target)) missing.push(`${path.relative(stageDir, from)} → ${clean}`);
  };
  for (const file of walk(stageDir)) {
    const ext = path.extname(file);
    if (file.includes(`${path.sep}vendor${path.sep}`)) continue;
    const text = ext === ".js" || ext === ".html" ? fs.readFileSync(file, "utf8") : "";
    if (ext === ".js") {
      for (const m of text.matchAll(/(?:^|[\s;])(?:import|export)\s[^;"'`]*?from\s*["']([^"']+)["']/g)) want(file, m[1]);
      for (const m of text.matchAll(/(?:^|[\s;])import\s*["']([^"']+)["']/g)) want(file, m[1]);
      for (const m of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) want(file, m[1]);
    } else if (ext === ".html") {
      for (const m of text.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/g)) want(file, m[1]);
    }
  }
  const mfFile = path.join(stageDir, "manifest.json");
  const list = [
    manifest.background && manifest.background.service_worker,
    manifest.action && manifest.action.default_popup,
    ...Object.values((manifest.action && manifest.action.default_icon) || {}),
    ...Object.values(manifest.icons || {}),
    ...(manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])])
  ];
  for (const ref of list) want(mfFile, ref);
  if (missing.length) throw new Error(`商店版删掉的文件还有人在用：\n  ${missing.join("\n  ")}`);
}

export function applyEdition(edition, stageDir) {
  if (edition !== "store" && edition !== "dev") throw new Error(`不认识的版本：${edition}（只能是 store 或 dev）`);
  let blocks = 0;
  let touched = 0;
  if (edition === "store") {
    // 先删整个文件，下面就不用再裁它们
    for (const rel of STORE_DROP_FILES) fs.rmSync(path.join(stageDir, rel), { force: true });
    for (const dir of ["rules"]) {
      const d = path.join(stageDir, dir);
      if (fs.existsSync(d) && !fs.readdirSync(d).length) fs.rmdirSync(d);
    }
  }
  const files = walk(stageDir).filter((f) => TEXT_EXT.has(path.extname(f)) && !f.includes(`${path.sep}vendor${path.sep}`));
  for (const file of files) {
    const rel = path.relative(stageDir, file);
    const text = fs.readFileSync(file, "utf8");
    const n = checkMarkers(text, rel);
    if (edition !== "store" || !n) continue;
    const out = stripDevOnly(text, rel);
    if (/\.m?js$/.test(file)) parseCheck(rel, out);
    fs.writeFileSync(file, out);
    blocks += n;
    touched += 1;
  }
  if (edition === "store") {
    const mf = path.join(stageDir, "manifest.json");
    const manifest = storeManifest(JSON.parse(fs.readFileSync(mf, "utf8")));
    // 工具栏、弹窗和页头共用图标路径。只在商店包里把源码的金色图标换成蓝色原版。
    for (const icon of Object.values(manifest.icons)) {
      fs.copyFileSync(new URL(icon, import.meta.url), path.join(stageDir, icon));
    }
    fs.writeFileSync(mf, JSON.stringify(manifest, null, 2) + "\n");
    const cl = path.join(stageDir, "CHANGELOG.md");
    if (fs.existsSync(cl)) fs.writeFileSync(cl, storeChangelog(fs.readFileSync(cl, "utf8"), manifest.version));
    // 入口和实现必须同时存在，防止以后裁剪时回退成只有界面的空壳。
    for (const rel of ["app/collect.html", "app/collect.js", "app/collect-convert.js", "shared/single-collect.js", "shared/visible-post.js", "content/inline-buttons.js"]) {
      if (!fs.existsSync(path.join(stageDir, rel))) throw new Error(`商店版缺少单篇采集文件：${rel}`);
    }
    // 最后整包再扫一遍
    for (const file of walk(stageDir).filter((f) => TEXT_EXT.has(path.extname(f)))) {
      const text = fs.readFileSync(file, "utf8");
      const hit = STORE_FORBIDDEN.find((w) => text.includes(w));
      if (hit) throw new Error(`商店版里还有「${hit}」：${path.relative(stageDir, file)}`);
    }
    const mtext = fs.readFileSync(mf, "utf8");
    if (/youtu\.be|googlevideo|ytimg/.test(mtext)) throw new Error("商店版 manifest 里还有 YouTube 下载用的权限");
    checkRefs(stageDir, manifest);
  }
  return { edition, blocks, files: touched };
}

// 命令行
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const [edition, stageDir] = process.argv.slice(2);
  try {
    const r = applyEdition(edition, stageDir);
    if (edition === "store") console.log(`商店版：删掉 ${r.files} 个文件里的 ${r.blocks} 段开发者版代码，保留单篇采集和素材库，已去掉批量采集、运营、Agent 连接、YouTube 视频下载、整帖下载、检查更新`);
    else console.log("开发者版：功能完整，含采集和素材库、运营、Agent 连接、YouTube 视频下载、下载到本地、检查更新");
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
