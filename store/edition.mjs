/**
 * 墨川 — 按版本裁剪打包内容（store/package.sh 调用）
 *
 * 两个版本：
 *   dev   开发者版（GitHub Releases / 网盘）：源码原样，功能最全，含 YouTube 视频下载。
 *   store 商店版（Chrome 应用商店）：去掉商店政策不允许 / 容易被拒的功能（清单见 docs/打包规范.md 第 5 节）：
 *         YouTube 视频下载、把别人帖子的原图原视频「下载到本地」、检查更新（商店自己会更新）。
 *
 * 源码里用成对的标记圈出「只在开发者版里有」的代码，商店版打包时连同标记一起删掉：
 *   JS / CSS：  /* @dev-only *\/ … /* @end-dev-only *\/      （开始标记里可以带说明文字）
 *   HTML：      <!-- @dev-only --> … <!-- @end-dev-only -->
 * 删的是包里的副本，源码不动。删完会检查：标记都成对、JS 还能解析、包里不再有 YouTube 下载的关键代码。
 *
 * 用法：node store/edition.mjs <store|dev> <解压后的 inkstream 目录>
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const JS_BLOCK = /\/\*\s*@dev-only\b[\s\S]*?\*\/[\s\S]*?\/\*\s*@end-dev-only\s*\*\//g;
const HTML_BLOCK = /<!--\s*@dev-only\b[\s\S]*?-->[\s\S]*?<!--\s*@end-dev-only\s*-->/g;
const ANY_MARK = /@(?:end-)?dev-only\b/;

/** 商店版里 manifest 要去掉的权限（YouTube 采集 / 下载用的；视频发布只要 *.youtube.com，保留） */
const STORE_DROP_HOSTS = ["https://*.youtu.be/*", "https://*.ytimg.com/*", "https://*.googlevideo.com/*"];
/** 采集脚本不再注入 YouTube 页面 */
const STORE_DROP_COLLECT_MATCHES = ["https://*.youtube.com/*", "https://*.youtu.be/*"];
const COLLECT_SCRIPTS = ["content/collector.js", "content/collect-bridge.js"];
/** 只给「下载到本地」用的权限：商店版没有这个功能，权限也不要 */
const STORE_DROP_PERMISSIONS = ["downloads", "offscreen"];
/** 只给「下载到本地」用的文件 */
export const STORE_DROP_FILES = ["app/offscreen.html", "app/offscreen.js"];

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

/** 商店版 manifest：去掉 YouTube 下载用的权限，不带固定 ID 的 key（商店首次上传不收这个字段） */
export function storeManifest(manifest) {
  const m = JSON.parse(JSON.stringify(manifest));
  delete m.key;
  m.permissions = (m.permissions || []).filter((p) => !STORE_DROP_PERMISSIONS.includes(p));
  m.host_permissions = (m.host_permissions || []).filter((h) => !STORE_DROP_HOSTS.includes(h));
  for (const cs of m.content_scripts || []) {
    if (!(cs.js || []).some((f) => COLLECT_SCRIPTS.includes(f))) continue;
    cs.matches = cs.matches.filter((u) => !STORE_DROP_COLLECT_MATCHES.includes(u));
  }
  return m;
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

export function applyEdition(edition, stageDir) {
  if (edition !== "store" && edition !== "dev") throw new Error(`不认识的版本：${edition}（只能是 store 或 dev）`);
  let blocks = 0;
  let touched = 0;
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
    for (const rel of STORE_DROP_FILES) fs.rmSync(path.join(stageDir, rel), { force: true });
    const mf = path.join(stageDir, "manifest.json");
    const manifest = storeManifest(JSON.parse(fs.readFileSync(mf, "utf8")));
    fs.writeFileSync(mf, JSON.stringify(manifest, null, 2) + "\n");
    // 最后整包再扫一遍
    for (const file of walk(stageDir).filter((f) => TEXT_EXT.has(path.extname(f)))) {
      const text = fs.readFileSync(file, "utf8");
      const hit = STORE_FORBIDDEN.find((w) => text.includes(w));
      if (hit) throw new Error(`商店版里还有「${hit}」：${path.relative(stageDir, file)}`);
    }
    const mtext = fs.readFileSync(mf, "utf8");
    if (/youtu\.be|googlevideo|ytimg/.test(mtext)) throw new Error("商店版 manifest 里还有 YouTube 下载用的权限");
  }
  return { edition, blocks, files: touched };
}

// 命令行
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const [edition, stageDir] = process.argv.slice(2);
  try {
    const r = applyEdition(edition, stageDir);
    if (edition === "store") console.log(`商店版：删掉 ${r.files} 个文件里的 ${r.blocks} 段开发者版代码，已去掉 YouTube 视频下载、下载到本地、检查更新`);
    else console.log("开发者版：功能完整，含 YouTube 视频下载、下载到本地、检查更新");
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
