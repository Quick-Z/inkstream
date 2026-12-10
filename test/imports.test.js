/**
 * 静态检查 ES module 之间的 import：路径存在、导入的名字对方确实导出了。
 * 扩展页面里 import 写错只会在浏览器里白屏，这里提前拦住（拆分大文件时尤其有用）。
 * 不执行任何模块，只解析源码。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as espree from "espree";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listJs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "vendor") out.push(...listJs(full));
    } else if (name.endsWith(".js")) out.push(full);
  }
  return out;
}

const parsed = new Map();
function parse(file) {
  if (!parsed.has(file)) {
    const ast = espree.parse(readFileSync(file, "utf8"), { ecmaVersion: "latest", sourceType: "module" });
    parsed.set(file, ast);
  }
  return parsed.get(file);
}

/** 一个模块导出的名字（含 export * from 转出去的） */
function exportsOf(file, seen = new Set()) {
  if (seen.has(file)) return new Set();
  seen.add(file);
  const names = new Set();
  for (const node of parse(file).body) {
    if (node.type === "ExportDefaultDeclaration") names.add("default");
    if (node.type === "ExportNamedDeclaration") {
      const d = node.declaration;
      if (d && d.id) names.add(d.id.name);
      if (d && d.declarations) {
        for (const decl of d.declarations) collectPatternNames(decl.id, names);
      }
      for (const s of node.specifiers || []) names.add(s.exported.name ?? s.exported.value);
    }
    if (node.type === "ExportAllDeclaration") {
      if (node.exported) names.add(node.exported.name);
      else for (const n of exportsOf(resolve(file, node.source.value), seen)) if (n !== "default") names.add(n);
    }
  }
  return names;
}

function collectPatternNames(p, names) {
  if (!p) return;
  if (p.type === "Identifier") names.add(p.name);
  else if (p.type === "ObjectPattern") p.properties.forEach((q) => collectPatternNames(q.value || q.argument, names));
  else if (p.type === "ArrayPattern") p.elements.forEach((q) => collectPatternNames(q, names));
  else if (p.type === "RestElement") collectPatternNames(p.argument, names);
  else if (p.type === "AssignmentPattern") collectPatternNames(p.left, names);
}

function resolve(from, spec) {
  return path.resolve(path.dirname(from), spec);
}

const files = [...listJs(path.join(ROOT, "app")), ...listJs(path.join(ROOT, "shared")), path.join(ROOT, "background.js")];

test("每个模块都能被解析成 ES module", () => {
  for (const f of files) assert.doesNotThrow(() => parse(f), path.relative(ROOT, f));
});

test("import 的路径都存在，导入的名字都有导出", () => {
  const problems = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const imports = [];
    for (const node of parse(file).body) {
      if (node.type === "ImportDeclaration") imports.push(node);
      if ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") && node.source) imports.push(node);
    }
    for (const node of imports) {
      const spec = node.source.value;
      if (!spec.startsWith(".")) {
        problems.push(`${rel}: 不认识的裸模块 "${spec}"（扩展里没有打包器）`);
        continue;
      }
      const target = resolve(file, spec);
      if (!existsSync(target)) {
        problems.push(`${rel}: 找不到 ${spec}`);
        continue;
      }
      const available = exportsOf(target);
      for (const s of node.specifiers || []) {
        let name = null;
        if (s.type === "ImportSpecifier") name = s.imported.name ?? s.imported.value;
        else if (s.type === "ImportDefaultSpecifier") name = "default";
        else if (s.type === "ExportSpecifier") name = s.local.name ?? s.local.value;
        if (name && !available.has(name)) problems.push(`${rel}: ${spec} 没有导出 ${name}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("动态 import() 的路径都存在", () => {
  const problems = [];
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\bimport\(\s*["'](\.[^"']+)["']\s*\)/g)) {
      if (!existsSync(resolve(file, m[1]))) problems.push(`${path.relative(ROOT, file)}: 找不到 ${m[1]}`);
    }
  }
  assert.deepEqual(problems, []);
});
