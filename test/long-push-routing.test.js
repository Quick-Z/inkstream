import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { ADAPTER_ARM_EVENT } from "../shared/msg-guard.js";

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
    if (data?.source !== "inkstream-run-v4") return;
    runCount++;
    realSetTimeout(() => {
      const event = new w.MessageEvent("message", {
        source: w,
        origin: w.location.origin,
        data: { source: "inkstream-result-v4", id: data.id, key: data.key, result: { ok: true, adapterVersion: 37 } }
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
      if (data?.source === "inkstream-result-v4") resolve(data.result);
    };
  });
  w.eval(adapter);
  const key = "zhihu-image-test-key-20261225";
  w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm-v4", { detail: { req: key, reply: key } }));
  w.dispatchEvent(new w.MessageEvent("message", {
    source: w,
    origin: w.location.origin,
    data: {
      source: "inkstream-run-v4", id: "zhihu-image", key, platformId: "zhihu",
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
  assert.equal(result.adapterVersion, 41);
});

for (const target of ["wechat", "wechat_photo"]) {
  test(`${target}：多图按序写入，保存前丢图则不点击保存`, async t => {
    const photo = target === "wechat_photo";
    const w = installWindow(t, `<input class="ProseMirror"><div class="ProseMirror" contenteditable="true"></div>
      <div class="image-selector"><input type="file" multiple><div class="image-selector__bottom-list"></div></div>
      <button id="js_submit">保存草稿</button>`, "https://mp.weixin.qq.com/cgi-bin/appmsg?t=appmsg_edit&createType=8");
    const set = w.setTimeout.bind(w);
    w.setTimeout = fn => set(fn, 0);
    w.DataTransfer = class {
      files = [];
      items = { add: file => this.files.push(file) };
      setData() {}
    };
    w.ClipboardEvent = class extends w.Event {
      constructor(name, init) { super(name, init); this.clipboardData = init.clipboardData; }
    };
    const body = w.document.querySelector("div.ProseMirror");
    const list = w.document.querySelector(".image-selector__bottom-list");
    const input = w.document.querySelector("input[type=file]");
    Object.defineProperty(input, "files", { writable: true });
    const images = Array.from({ length: photo ? 20 : 3 }, (_, i) => ({ id: String(i), filename: `${i}.png`, dataUrl: "data:image/png;base64,AA==" }));
    let saves = 0, drop = false, finish;
    const files = [];
    w.document.querySelector("button").onclick = () => saves++;
    input.onchange = () => {
      for (const f of input.files) {
        files.push(f.name);
        list.insertAdjacentHTML("beforeend", `<div class="weui-desktop-drag-list__item" style="background-image:url(https://mmbiz.qpic.cn/test/${f.name}/0)"></div>`);
      }
      if (drop) set(() => list.firstChild.remove(), 0);
    };
    body.onpaste = event => {
      const f = event.clipboardData.files[0];
      if (!f) { body.append("尾段"); if (drop) body.querySelector("img").remove(); return; }
      files.push(f.name);
      body.insertAdjacentHTML("beforeend", `<img src="https://example.test/${f.name}">`);
    };
    w.postMessage = data => { if (data.source === "inkstream-result-v4") finish(data.result); };
    // 同时启用 2.3.2 商店版时，它可能比开发版先安装捕获监听。
    for (const name of ["inkstream:adapter-probe", "inkstream:adapter-arm"]) {
      w.addEventListener(name, e => { e.detail.version = 38; e.stopImmediatePropagation(); }, true);
    }
    w.eval(adapter);
    for (drop of [false, true]) {
      files.length = 0;
      list.replaceChildren();
      body.replaceChildren();
      const key = `wechat-images-fixture-${target}-${drop}`;
      const result = new Promise(resolve => { finish = resolve; });
      const segments = [...images.map(image => ({ type: "image", image: { id: image.id } })), { type: "html", html: "<p>尾段</p>", text: "尾段" }];
      w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm-v4", { detail: { req: key, reply: key } }));
      w.dispatchEvent(new w.MessageEvent("message", { source: w, origin: w.location.origin,
        data: { source: "inkstream-run-v4", id: key, key, platformId: target, payload: { images, segments } } }));
      const reply = await result;
      assert.equal(reply.ok, !drop, reply.error);
      if (drop) assert.match(reply.error, /顺序变化/);
      assert.deepEqual(files, images.map(img => img.filename));
      assert.equal(saves, 1);
    }
  });
}

test("商店版抢先加载时，开发版中继仍只发一次并等最后一张微信图床地址就绪", { timeout: 5000 }, async t => {
  const w = installWindow(t, `<div class="image-selector"><input type="file" multiple>
    <div class="image-selector__bottom-list"></div></div><button id="js_submit">保存为草稿</button>`,
  "https://mp.weixin.qq.com/cgi-bin/appmsg?createType=8");
  const input = w.document.querySelector("input"), list = w.document.querySelector(".image-selector__bottom-list");
  Object.defineProperty(input, "files", { writable: true });
  w.DataTransfer = class {
    files = [];
    items = { add: file => this.files.push(file) };
  };
  let message, oldRuns = 0, uploads = 0, tick = 0;
  const saves = [], progress = [];
  w.chrome = { runtime: {
    id: "local", onMessage: { addListener(fn) { message = fn; } },
    sendMessage: async msg => { if (msg.info?.stage === "image") progress.push(msg.info.current); }
  } };
  for (const name of ["inkstream:adapter-probe", "inkstream:adapter-arm"]) {
    w.addEventListener(name, e => { e.detail.version = 38; e.stopImmediatePropagation(); }, true);
  }
  w.addEventListener("message", e => { if (e.data.source === "inkstream-run") oldRuns++; });
  w.postMessage = data => queueMicrotask(() => w.dispatchEvent(new w.MessageEvent("message", {
    source: w, origin: w.location.origin, data
  })));
  const realTimer = w.setTimeout.bind(w);
  w.setTimeout = (fn, delay) => {
    if (delay === 800) {
      tick++;
      if (tick === 1) list.firstChild.style.backgroundImage = 'url("https://mmbiz.qpic.cn/test/a/0")';
      if (tick === 3) list.lastChild.style.backgroundImage = 'url("https://mmbiz.qpic.cn/test/b/0")';
    }
    return realTimer(fn, delay === 300000 ? delay : 0);
  };
  input.onchange = () => {
    uploads++;
    list.innerHTML = ["https://mp.weixin.qq.com/cgi-bin/undefined", "https://res.wx.qq.com/placeholder.png"]
      .map(url => `<div class="weui-desktop-drag-list__item" style="background-image:url(${url})"></div>`).join("");
  };
  w.document.querySelector("button").onclick = () => saves.push(tick);
  w.eval(adapter);
  w.eval(adapter);
  w.eval(bridge);
  const keys = { req: "fixture-request-0001", reply: "fixture-response-0001" };
  const detail = { ...keys };
  w.dispatchEvent(new w.CustomEvent(ADAPTER_ARM_EVENT, { detail }));
  assert.equal(detail.version, 41);
  assert.equal(detail.ok, true);
  const images = ["a", "b"].map(id => ({ id, filename: `${id}.png`, dataUrl: "data:image/png;base64,AA==" }));
  const reply = await new Promise(resolve => message({ type: "inkstream:run", keys, platformId: "wechat_photo", payload: { images } }, {}, resolve));
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.detail.saved, true);
  assert.equal(reply.adapterVersion, 41);
  assert.equal(oldRuns, 0);
  assert.equal(uploads, 1);
  assert.deepEqual(progress, [0, 1, 2]);
  assert.deepEqual(saves, [3]);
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
      if (data?.source === "inkstream-result-v4") resolve(data.result);
    };
  });
  w.eval(adapter);
  const key = "smzdm-test-routing-key-20261225";
  w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm-v4", { detail: { req: key, reply: key } }));
  w.dispatchEvent(new w.MessageEvent("message", {
    source: w,
    origin: w.location.origin,
    data: { source: "inkstream-run-v4", id: "smzdm", key, platformId: "smzdm", payload: { kind: "article", title: "测试", markdown: "测试" } }
  }));
  const result = await resultPromise;
  assert.equal(clicked, 1);
  assert.equal(result.navigate, "https://post.smzdm.com/edit/abc123");
  assert.equal(result.adapterVersion, 41);
});
