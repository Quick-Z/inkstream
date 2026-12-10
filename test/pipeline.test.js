/**
 * Markdown 流水线（app/pipeline.js）的「现状快照」测试。
 * 快照记录的是当前实现的输出：改动流水线后快照对不上，说明推送到平台的 HTML 变了，
 * 确认是有意的改动再用 `npm test -- --test-update-snapshots` 更新快照。
 */
import { test, snapshot } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupDom } from "./helpers/dom.js";

setupDom();
snapshot.setResolveSnapshotPath((file) => path.join(path.dirname(file), "__snapshots__", path.basename(file) + ".snapshot"));

const pipeline = await import("../app/pipeline.js");
const SAMPLE = readFileSync(new URL("./fixtures/sample.md", import.meta.url), "utf8");
const IMAGES = [{ id: "img1", filename: "a.png", path: "images/a.png", dataUrl: "data:image/png;base64,AAAA" }];

for (const themeId of ["ink", "plain", "magazine"]) {
  test(`buildSegments 输出不变：主题 ${themeId}`, (t) => {
    t.assert.snapshot(pipeline.buildSegments(SAMPLE, IMAGES, themeId));
  });
}

test("previewHtml 输出不变", (t) => {
  const { segments } = pipeline.buildSegments(SAMPLE, IMAGES, "ink");
  t.assert.snapshot(pipeline.previewHtml(segments, "ink"));
});

test("portableMarkdown 降级结果不变（推到 Markdown 平台用）", (t) => {
  t.assert.snapshot(pipeline.portableMarkdown(SAMPLE));
});

test("portableSyntaxUsage 列出会被降级的语法", (t) => {
  t.assert.snapshot(pipeline.portableSyntaxUsage(SAMPLE));
});

test("rewriteImageRefs 各模式输出不变", (t) => {
  t.assert.snapshot({
    internal: pipeline.rewriteImageRefs(SAMPLE, IMAGES, "internal"),
    placeholder: pipeline.rewriteImageRefs(SAMPLE, IMAGES, "placeholder")
  });
});

test("scanImages / inspectLinks 输出不变", (t) => {
  t.assert.snapshot({ images: pipeline.scanImages(SAMPLE, IMAGES), links: pipeline.inspectLinks(SAMPLE) });
});

test("原始 HTML 不会被渲染成标签（html: false）", () => {
  const { segments } = pipeline.buildSegments("<script>alert(1)</script>", [], "ink");
  const html = segments.map((s) => s.html || "").join("");
  assert.ok(!html.includes("<script"), html);
});

test("空稿子不抛错", () => {
  assert.doesNotThrow(() => pipeline.buildSegments("", [], "ink"));
  assert.doesNotThrow(() => pipeline.buildSegments(undefined, undefined));
});
