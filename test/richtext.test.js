/**
 * 编辑区富文本 ↔ Markdown（app/richtext.js）。
 * 最重要的性质：Markdown → 编辑区 → Markdown 来回一趟内容不丢。
 */
import { test, snapshot } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupDom } from "./helpers/dom.js";

setupDom();
snapshot.setResolveSnapshotPath((file) => path.join(path.dirname(file), "__snapshots__", path.basename(file) + ".snapshot"));

const { editorHtmlFromMarkdown, markdownFromEditor } = await import("../app/richtext.js");
const SAMPLE = readFileSync(new URL("./fixtures/sample.md", import.meta.url), "utf8");
const IMAGES = [{ id: "img1", filename: "a.png", path: "images/a.png", dataUrl: "data:image/png;base64,AAAA" }];

function roundTrip(markdown, images = IMAGES, mode) {
  const box = document.createElement("div");
  box.innerHTML = editorHtmlFromMarkdown(markdown, images);
  return markdownFromEditor(box, images, mode);
}

test("editorHtmlFromMarkdown 输出不变", (t) => {
  t.assert.snapshot(editorHtmlFromMarkdown(SAMPLE, IMAGES));
});

test("markdownFromEditor 输出不变（internal / 其他模式）", (t) => {
  t.assert.snapshot({ internal: roundTrip(SAMPLE), export: roundTrip(SAMPLE, IMAGES, "export") });
});

test("来回转换是稳定的：第二趟和第一趟结果一致", () => {
  const once = roundTrip(SAMPLE);
  assert.equal(roundTrip(once), once);
});

const SIMPLE_CASES = [
  "# 标题",
  "正文 **加粗** 和 *斜体*，还有 `code`。",
  "- 一\n- 二",
  "1. 一\n2. 二",
  "> 引用",
  "```js\nconst a = 1;\n```",
  "++下划线++ 和 ==高亮==",
  "- [ ] 待办\n- [x] 完成",
  "[链接](https://example.com)"
];
for (const md of SIMPLE_CASES) {
  test(`来回转换不丢内容：${JSON.stringify(md).slice(0, 40)}`, () => {
    assert.equal(roundTrip(md, []), md);
  });
}
