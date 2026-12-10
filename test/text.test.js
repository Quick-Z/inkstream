import { test } from "node:test";
import assert from "node:assert/strict";
import { wordStats, countWords, readingMinutes, formatCount } from "../shared/text.js";

test("wordStats：中文按字、英文按词", () => {
  assert.deepEqual(wordStats(""), { cjk: 0, latin: 0, total: 0 });
  const s = wordStats("墨川 hello world 2026");
  assert.equal(s.cjk, 2);
  assert.equal(s.latin, 3);
  assert.equal(countWords("墨川 hello world 2026"), 5);
});

test("readingMinutes", () => {
  assert.equal(readingMinutes({ cjk: 0, latin: 0 }), 0);
  assert.equal(readingMinutes({ cjk: 10, latin: 0 }), 1);
  assert.equal(readingMinutes({ cjk: 800, latin: 400 }), 4);
});

test("formatCount", () => {
  assert.equal(formatCount(3560), "3,560");
});

import { escapeHtml, escapeAttr, escapeHtmlText } from "../shared/text.js";

test("escapeHtml / escapeAttr / escapeHtmlText", () => {
  assert.equal(escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;'&lt;/a&gt;");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeAttr(`"'`), "&quot;&#39;");
  assert.equal(escapeHtmlText(`<b>"&"</b>`), `&lt;b&gt;"&amp;"&lt;/b&gt;`);
  // 和各页面原来的写法保持一致：null 会变成 "null"
  assert.equal(escapeHtmlText(null), "null");
});
