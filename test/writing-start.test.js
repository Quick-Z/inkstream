import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { initWritingStart } from "../app/writing-start.js";

const html = readFileSync(new URL("../app/editor.html", import.meta.url), "utf8");

function setup(t, rich = true) {
  const { window } = new JSDOM(html);
  t.after(() => window.close());
  const doc = window.document;
  const get = id => doc.getElementById(id);
  const title = get("title-input"), body = get("wysiwyg"), src = get("md-input");
  const fileInput = get("file-input");
  title.value = "长文";
  title.focus();
  body.innerHTML = "<p data-ph><br></p>";
  const opts = { isRich: () => rich, busy: () => false, edit: () => { rich = true; }, settings: () => {} };
  const sync = initWritingStart({ titleInput: title, wysiwyg: body, mdInput: src, fileInput }, opts);
  const key = (key, extra) => !doc.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", {
    bubbles: true, cancelable: true, key, ...extra
  }));
  return { window, doc, get, title, body, src, key, sync, fileInput };
}

test("标题回车落在首块开头，首行开头左键、上键回标题末尾", t => {
  const { doc, title, body, key } = setup(t);
  for (const markup of ["<p><br></p>", "<ul>\n<li><b>首段</b></li></ul>", "<p><img></p>"]) {
    body.innerHTML = markup;
    for (const arrow of ["ArrowLeft", "ArrowUp"]) {
      assert.ok(key("Enter"));
      assert.equal(doc.activeElement, body);
      assert.equal(doc.getSelection().anchorOffset, 0);
      assert.ok(key(arrow));
      assert.equal(doc.activeElement, title);
      assert.equal(title.selectionStart, 2);
      assert.equal(body.innerHTML, markup);
    }
  }
});

test("富文本的选区、第二段、图片后和行内不跳回标题", t => {
  const { doc, body, key } = setup(t);
  body.innerHTML = "<p>第一段<img>图后</p><p>第二段</p>";
  key("Enter");
  const sel = doc.getSelection();
  sel.extend(sel.anchorNode, 1);
  assert.equal(key("ArrowUp"), false);
  sel.collapseToEnd();
  assert.equal(key("ArrowLeft"), false);
  for (const node of [body.firstChild.lastChild, body.lastChild.firstChild]) {
    sel.collapse(node, 0);
    assert.equal(key("ArrowUp"), false);
  }
});

test("源码从开头进入，保留输入法确认、快捷键和选区", t => {
  const { doc, window, title, src, key } = setup(t, false);
  src.value = "第一段\n第二段";
  for (const mod of ["isComposing", "metaKey", "ctrlKey", "altKey", "shiftKey"]) {
    assert.equal(key("Enter", { [mod]: true }), false);
  }
  assert.equal(key("Enter", { keyCode: 229 }), false);
  title.dispatchEvent(new window.Event("compositionstart"));
  assert.equal(key("Enter"), false);
  title.dispatchEvent(new window.Event("compositionend"));
  assert.ok(key("Enter"));
  assert.equal(doc.activeElement, src);
  assert.equal(src.selectionStart, 0);
  assert.equal(key("ArrowUp", { isComposing: true }), false);
  src.setSelectionRange(0, 2);
  assert.equal(key("ArrowLeft"), false);
  src.setSelectionRange(4, 4);
  assert.equal(key("ArrowUp"), false);
  src.setSelectionRange(0, 0);
  assert.ok(key("ArrowUp"));
  assert.equal(doc.activeElement, title);
});

test("空白入口走文件选择器，AI 引导从源码切回编辑，正文出现立即收起", t => {
  const { doc, get, body, src, sync, fileInput } = setup(t, false);
  const start = get("writing-start");
  assert.equal(start.hidden, false);
  const click = t.mock.method(fileInput, "click", () => {});
  get("writing-import").click();
  assert.equal(click.mock.callCount(), 1);
  src.value = "#";
  sync();
  assert.ok(start.hidden);
  src.value = "";
  sync();
  assert.equal(start.hidden, false);
  get("writing-ai").click();
  assert.equal(get("writing-ai-help").hidden, false);
  get("writing-begin").click();
  assert.equal(doc.activeElement, body);
  assert.ok(get("writing-ai-help").hidden);
  for (const markup of ["<p>字</p>", "<p><img></p>", "<p data-ph><br></p><p><br></p>"]) {
    body.innerHTML = markup;
    sync();
    assert.ok(start.hidden);
  }
});
