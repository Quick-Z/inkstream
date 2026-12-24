/** manifest.json 的一致性：引用的文件都在、匹配规则没有重复、内容脚本的站点都在 host 权限里 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const ROOT = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", ROOT), "utf8"));

function parsePattern(p) {
  const m = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(p);
  assert.ok(m, `不认识的匹配规则 ${p}`);
  return { scheme: m[1], host: m[2], path: m[3] };
}

/** a 是否覆盖 b。本站点规则的路径都以 /* 结尾，内容脚本可进一步限定目录。 */
function covers(a, b) {
  const A = parsePattern(a);
  const B = parsePattern(b);
  if (A.scheme !== B.scheme || !A.path.endsWith("/*") || !B.path.endsWith("/*")) return false;
  if (!B.path.startsWith(A.path.slice(0, -1))) return false;
  if (A.host === B.host) return true;
  if (!A.host.startsWith("*.")) return false;
  const domain = A.host.slice(2);
  const host = B.host.startsWith("*.") ? B.host.slice(2) : B.host;
  return host === domain || host.endsWith("." + domain);
}

function redundant(list) {
  return list.filter((p, i) => list.some((q, j) => i !== j && covers(q, p) && !(covers(p, q) && j > i)));
}

test("manifest 引用的文件都存在", () => {
  const files = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap((c) => c.js || [])
  ];
  for (const f of files) assert.ok(existsSync(new URL(f, ROOT)), f);
});

test("executeScript 注入的文件都存在", () => {
  for (const src of ["background.js", "shared/collect-core.js"]) {
    const code = readFileSync(new URL(src, ROOT), "utf8");
    for (const m of code.matchAll(/files:\s*\[\s*"([^"]+)"/g)) assert.ok(existsSync(new URL(m[1], ROOT)), `${src}: ${m[1]}`);
  }
});

test("host_permissions 没有被别的规则覆盖掉的重复项", () => {
  assert.deepEqual(redundant(manifest.host_permissions), []);
});

test("每组 content_scripts.matches 没有重复项", () => {
  for (const cs of manifest.content_scripts) assert.deepEqual(redundant(cs.matches), [], cs.js.join(","));
});

test("内容脚本要跑的站点都在 host_permissions 里", () => {
  for (const cs of manifest.content_scripts) {
    for (const p of cs.matches) {
      assert.ok(manifest.host_permissions.some((h) => covers(h, p)), `${cs.js.join(",")}: ${p}`);
    }
  }
});

test("版本号是 x.y.z", () => {
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
});
