import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const adapter = readFileSync(new URL("../content/adapter.js", import.meta.url), "utf8");
const editor = '<div class="tiptap ProseMirror" contenteditable="true"></div>';
const short = `<div class="short-composer">${editor}<button aria-label="长文编辑"></button>
  <button class="short-publish">发布</button></div>`;
const long = `<section role="dialog" aria-label="长文编辑"><textarea aria-label="帖子标题"></textarea>
  <aside><img src="https://example.test/topic"></aside>${editor}
  <footer><button>预览</button><button id="submit">发布</button></footer></section>`;
const images = [{ id: "a", filename: "a.png", dataUrl: "data:image/png;base64,AA==" }];
const image = { type: "image", image: { id: "a" } };
const article = {
  kind: "article", title: "长文测试", images,
  segments: [{ type: "html", html: "<p>第一段</p>" }, image, { type: "html", html: "<p>最后一段</p>" }]
};

// 跑真实消息入口，模拟观猹的异步编辑器、粘贴和上传，不向站点提交任何内容。
function fixture(t, html = short, loggedIn = true) {
  const { window: w } = new JSDOM(`
    <article class="ProseMirror readonly" contenteditable="false">帖子提到扫码登录、登录观猹</article>
    <button id="unrelated">发布</button>${html}`, { url: "https://watcha.cn/square/discuss", runScripts: "outside-only" });
  t.after(() => w.close());
  const d = w.document;
  if (loggedIn) w.localStorage.setItem("watcha.accessToken", "fixture");
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.isConnected ? { width: 100, height: 20 } : { width: 0, height: 0 };
  };
  Object.defineProperty(w.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
  w.DataTransfer = class {
    files = [];
    items = { add: file => this.files.push(file) };
    setData(type, value) { this[type] = value; }
  };
  w.ClipboardEvent = class extends w.Event {
    constructor(name, init) { super(name, init); this.clipboardData = init.clipboardData; }
  };
  let time = 0;
  w.Date.now = () => time;
  w.setTimeout = (fn, ms) => queueMicrotask(() => { time += ms; fn(); });
  w.console.log = () => {};
  const clicks = [];
  d.addEventListener("click", ({ target }) => {
    clicks.push(target.id || target.getAttribute("aria-label") || target.textContent);
    if (target.matches('[aria-label="长文编辑"]')) {
      d.body.insertAdjacentHTML("beforeend", long);
      const body = d.querySelector("section .ProseMirror");
      body.remove();
      w.setTimeout(() => d.querySelector("section").append(body), 200);
    }
  });
  d.addEventListener("paste", ({ target, clipboardData: data }) => {
    if (!data.files.length) return target.insertAdjacentHTML("beforeend", data["text/html"]);
    const img = d.createElement("img");
    const short = target.closest(".short-composer");
    if (short) {
      const item = d.createElement("div");
      item.className = "draggable-item";
      short.append(item);
      item.append(img);
    } else target.append(img);
    img.src = "blob:preview";
    w.setTimeout(() => { img.src = `https://example.test/${data.files[0].name}`; }, 200);
  });
  const run = (patch = {}) => new Promise(resolve => {
    w.postMessage = data => { if (data.source === "inkstream-result-v4") resolve(data.result); };
    w.eval(adapter);
    const key = "watcha-adapter-test-key";
    w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm-v4", { detail: { req: key, reply: key } }));
    w.dispatchEvent(new w.MessageEvent("message", { source: w, origin: w.location.origin,
      data: { id: "test", key, source: "inkstream-run-v4", platformId: "watcha", payload: { ...article, ...patch } } }));
  });
  return { w, d, run, clicks };
}

test("观猹长文走社区的长文编辑，等待可编辑正文，按序写图文，默认不发布", async t => {
  const { d, run, clicks } = fixture(t);
  const result = await run({ segments: [...article.segments, image] });
  assert.ok(result.ok, result.error);
  assert.ok(result.detail.waiting && !result.detail.saved);
  assert.equal(result.detail.images, 2);
  assert.deepEqual(clicks, ["长文编辑"]);
  assert.equal(d.querySelector("textarea").value, article.title);
  assert.equal(d.querySelector(".short-composer .ProseMirror").textContent, "");
  assert.deepEqual([...d.querySelector("section .ProseMirror").children].map(el => el.src || el.textContent),
    ["第一段", "https://example.test/a.png", "最后一段", "https://example.test/a.png"]);
});

test("观猹入口变更与真实登录提示分开，信息流正文和其他发布按钮都不算入口", async t => {
  const missing = fixture(t, "");
  const result = await missing.run();
  assert.equal(result.ok, false);
  assert.ok(!result.loginRequired);
  assert.match(result.error, /长文编辑/);
  assert.doesNotMatch(result.error, /登录/);
  assert.deepEqual(missing.clicks, []);
  for (const f of [fixture(t, short, false), fixture(t, '<div role="dialog">扫码登录</div>' + short)]) {
    assert.equal((await f.run()).loginRequired, true);
    assert.deepEqual(f.clicks, []);
  }
});

test("观猹保留已恢复的草稿，不删除其他编辑器的本地草稿", async t => {
  for (const html of [short.replace("长文编辑", "继续长文"), long.replace("</textarea>", "旧标题</textarea>")]) {
    const { w, run, clicks } = fixture(t, html);
    const key = "watcha.createPostContentDraft:another";
    w.localStorage.setItem(key, "旧内容");
    const result = await run({ autoPublish: true });
    assert.equal(result.ok, false);
    assert.match(result.error, /没有覆盖/);
    assert.equal(w.localStorage.getItem(key), "旧内容");
    assert.deepEqual(clicks, []);
  }
});

test("观猹侧栏只点发内容，动态把标题放在首段，长文继续进入长文编辑", async t => {
  for (const kind of ["photo", "article"]) {
    const { d, run, clicks } = fixture(t, '<button id="menu" aria-label="发布" aria-controls="publish-entry-panel"></button>');
    d.querySelector("#menu").onclick = () => {
      d.body.insertAdjacentHTML("beforeend", '<div id="publish-entry-panel"><button>发布产品</button><button id="new">发内容\n发布观点</button></div>');
      d.querySelector("#new").onclick = () => d.body.insertAdjacentHTML("beforeend", `<div role="dialog">发布动态${short}</div>`);
    };
    const result = await run({ kind, body: "动态正文" });
    assert.ok(result.ok, result.error);
    assert.equal(result.detail.images, 1);
    if (kind === "photo") {
      assert.deepEqual(clicks, ["menu", "new"]);
      assert.deepEqual([...d.querySelectorAll(".short-composer p")].map(p => p.textContent), [article.title, "动态正文"]);
    } else assert.deepEqual(clicks, ["menu", "new", "长文编辑"]);
  }
});

test("观猹自动发布只点本轮长文底栏一次，按钮禁用、漏图或没有回执时不误报成功", async t => {
  for (const mode of ["success", "disabled", "lost", "timeout"]) {
    const { d, run, clicks } = fixture(t, short + long);
    const submit = d.querySelector("#submit");
    if (mode === "disabled") submit.disabled = true;
    if (mode === "success") submit.onclick = () => d.body.insertAdjacentHTML("beforeend", '<div role="status">发布成功</div>');
    if (mode === "lost") d.addEventListener("paste", e => {
      if (e.target.textContent.includes("最后一段")) e.target.querySelector("img").remove();
    });
    const result = await run({ autoPublish: true });
    assert.equal(result.ok, mode === "success", result.error);
    assert.deepEqual(clicks, ["success", "timeout"].includes(mode) ? ["submit"] : []);
    if (mode === "success") assert.ok(result.detail.published && !result.detail.waiting);
    if (mode === "timeout") assert.ok(result.detail.uncertain);
    if (mode === "disabled") assert.ok(result.detail.needsInfo);
    if (mode === "lost") assert.match(result.error, /图片顺序/);
  }
});
