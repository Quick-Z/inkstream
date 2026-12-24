import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const bridge = readFileSync(new URL("../content/bridge.js", import.meta.url), "utf8");
const adapter = readFileSync(new URL("../content/adapter.js", import.meta.url), "utf8");

function installWindow(t, html, url) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
  t.after(() => window.close());
  Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", { value: () => ({ width: 100, height: 20 }) });
  Object.defineProperty(window.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
  window.console.log = () => {};
  return window;
}

test("长文中继：15 秒首通道结束后，可按票据取回适配器回执且不重发内容", async t => {
  const w = installWindow(t, "<div></div>", "https://zhuanlan.zhihu.com/write");
  const realSetTimeout = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, Number(ms) === 15000 ? 5 : ms, ...args);
  let runtimeListener;
  let runCount = 0;
  w.chrome = {
    runtime: {
      sendMessage: async () => {},
      onMessage: { addListener(fn) { runtimeListener = fn; } }
    }
  };
  w.postMessage = data => {
    if (data?.source !== "inkstream-run") return;
    runCount++;
    realSetTimeout(() => {
      const event = new w.MessageEvent("message", {
        source: w,
        origin: w.location.origin,
        data: { source: "inkstream-result", id: data.id, key: data.key, result: { ok: true, adapterVersion: 37 } }
      });
      w.dispatchEvent(event);
    }, 12);
  };
  w.eval(bridge);
  const send = (msg) => new Promise(resolve => runtimeListener(msg, {}, resolve));
  const ticket = "long-push-ticket";
  const first = await send({
    type: "inkstream:run", ticket, keys: { req: "same-key", reply: "same-key" },
    platformId: "zhihu", payload: { kind: "article", title: "测试" }
  });
  assert.equal(first.pendingTicket, ticket);

  let result = first;
  for (let i = 0; i < 5 && result.pendingTicket; i++) {
    result = await send({ type: "inkstream:read-receipt", ticket });
  }
  assert.equal(result.ok, true);
  assert.equal(result.adapterVersion, 37);
  assert.equal(runCount, 1);
});

test("知乎图片卡片明确失败时，长文适配器不再等待整分钟", async t => {
  const w = installWindow(t, `
    <textarea placeholder="请输入标题"></textarea>
    <div class="public-DraftEditor-content" contenteditable="true"></div>
  `, "https://zhuanlan.zhihu.com/write");
  w.DataTransfer = class {
    files = [];
    items = { add: file => this.files.push(file) };
  };
  Object.defineProperty(w.HTMLInputElement.prototype, "files", { configurable: true, writable: true });
  const body = w.document.querySelector(".public-DraftEditor-content");
  body.addEventListener("paste", () => {
    body.innerHTML = '<figure><div class="Editable-imageUploader-status is-error"><img src="blob:test"></div></figure>';
  });
  const resultPromise = new Promise(resolve => {
    w.postMessage = data => {
      if (data?.source === "inkstream-result") resolve(data.result);
    };
  });
  w.eval(adapter);
  const key = "zhihu-image-test-key-20261225";
  w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm", { detail: { req: key, reply: key } }));
  w.dispatchEvent(new w.MessageEvent("message", {
    source: w,
    origin: w.location.origin,
    data: {
      source: "inkstream-run", id: "zhihu-image", key, platformId: "zhihu",
      payload: {
        kind: "article", title: "图片测试", body: "正文", markdown: "![图](inkstream-img:i1)",
        images: [{ id: "i1", filename: "test.png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }],
        segments: [{ type: "image", image: { id: "i1", filename: "test.png" }, alt: "图" }]
      }
    }
  }));
  const result = await resultPromise;
  assert.equal(result.ok, true);
  assert.match(result.detail.warning, /图片上传失败|图片没传上去/);
  assert.equal(result.adapterVersion, 37);
});

test("什么值得买投稿入口：只创建一次草稿并返回新稿编辑地址", async t => {
  const w = installWindow(t, '<a class="release-new J_create_draft" data-editor-switch="0">发布新文章</a>', "https://post.smzdm.com/tougao/");
  let popup;
  w.open = () => {
    popup = { closed: false, location: { href: "about:blank" }, close() { this.closed = true; } };
    return popup;
  };
  let clicked = 0;
  w.document.querySelector("a").addEventListener("click", () => {
    clicked++;
    const win = w.open("about:blank", "_blank");
    w.setTimeout(() => { win.location.href = "https://post.smzdm.com/edit/abc123"; }, 1);
  });
  const resultPromise = new Promise(resolve => {
    w.postMessage = data => {
      if (data?.source === "inkstream-result") resolve(data.result);
    };
  });
  w.eval(adapter);
  const key = "smzdm-test-routing-key-20261225";
  w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm", { detail: { req: key, reply: key } }));
  w.dispatchEvent(new w.MessageEvent("message", {
    source: w,
    origin: w.location.origin,
    data: { source: "inkstream-run", id: "smzdm", key, platformId: "smzdm", payload: { kind: "article", title: "测试", markdown: "测试" } }
  }));
  const result = await resultPromise;
  assert.equal(clicked, 1);
  assert.equal(result.navigate, "https://post.smzdm.com/edit/abc123");
  assert.equal(result.adapterVersion, 37);
});
