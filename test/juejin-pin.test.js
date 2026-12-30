import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { autoPublishOn, AUTO_PUBLISH_KEY } from "../shared/auto-publish.js";
import { accountIdForPush } from "../shared/account-probe.js";
import { platformIcon } from "../shared/brand-icons.js";
import { wrapFor, normalizeBodyWrap } from "../shared/body-wrap.js";
import { receiptFields, summarizeJob, platformName } from "../shared/job.js";
import { safeNavigateUrl } from "../shared/msg-guard.js";
import { NO_TITLE_FIELD } from "../shared/title-limits.js";
import { cleanCsValue } from "../app/backup-schema.js";
import { photoClipPlan, photoTextVariants } from "../app/photo-clip.js";
import { PLATFORM_IMAGE_LIMITS } from "../app/photo-docs.js";

const pin = "juejin_pin";
const url = "https://juejin.cn/pins/new";
const adapter = readFileSync(new URL("../content/adapter.js", import.meta.url), "utf8");
const images = Array.from({ length: 10 }, (_, i) => ({ filename: i + ".png", dataUrl: "data:image/png;base64,AQ==" }));

test("沸点共用掘金账号和图标，自动发布与长文独立，备份恢复保留开关", () => {
  assert.equal(accountIdForPush(pin), "juejin");
  assert.equal(platformName(pin), "掘金沸点");
  assert.equal(platformIcon(pin), platformIcon("juejin"));
  assert.equal(safeNavigateUrl(pin, url), url);
  assert.equal(safeNavigateUrl(pin, "https://other.example/"), "");
  assert.equal(autoPublishOn({ juejin: true }, pin), false);
  const map = cleanCsValue(AUTO_PUBLISH_KEY, { [pin]: true });
  assert.equal(autoPublishOn(map, pin), true);
  assert.equal(autoPublishOn(map, "juejin"), false);
});

test("预览按标题、空行、正文和开头结尾合计 1000 字，最多带 9 张图", () => {
  assert.ok(NO_TITLE_FIELD.has(pin));
  assert.equal(PLATFORM_IMAGE_LIMITS.find((p) => p.id === pin).limit, 9);
  const cfg = normalizeBodyWrap({ photo: { own: { [pin]: { foot: "尾" } } } });
  const doc = { imageCount: 9, title: "🌲", body: "字".repeat(996) };
  const fit = photoClipPlan(pin, doc);
  assert.equal(fit.textOver, false);
  assert.equal(fit.parts[1].text, "文字 1000 / 1000 字");
  const over = photoClipPlan(pin, { ...doc, imageCount: 10, wrap: wrapFor(cfg, "photo", pin) });
  assert.equal(over.textOver, true);
  assert.deepEqual(over.parts.map((p) => p.text), ["图片 10 → 9 张", "文字 1003 → 1000 字"]);
});

test("空标题不把占位名带进沸点，也不漏掉正文已超过 1000 字的提示", () => {
  const doc = { title: "未命名图文", rawTitle: "", body: "字".repeat(1001) };
  const variants = photoTextVariants(null, { ...doc, selected: [pin, "xhs"] });
  assert.deepEqual(variants, { [pin]: { title: "" } });
  assert.equal(photoClipPlan(pin, { ...doc, ...variants[pin], imageCount: 1 }).textOver, true);
});

// 在 jsdom 里走真实适配器的消息入口。模拟页面收到 input 后更新计数，收到文件后显示本地预览。
function fixture(t) {
  const { window: w } = new JSDOM(`
    <button>发布</button><article>发布沸点成功</article><div class="byte-message">发布沸点成功</div>
    <div class="pin-editor">
      <div class="editor-body">
        <div class="rich-editor" contenteditable="true"><span data-node="theme">#新人报道#</span></div>
        <div class="image"></div><span class="word-counter">27/1000</span>
      </div>
      <div class="pin-toolbar">
        <div class="photo-uploader"><input type="file" multiple></div>
        <div class="submit"><button class="active">发布</button></div>
      </div>
    </div>`, { url, runScripts: "outside-only" });
  t.after(() => w.close());
  const doc = w.document;
  const editor = doc.querySelector(".rich-editor");
  const input = doc.querySelector("input");
  const tray = doc.querySelector(".image");
  const submit = doc.querySelector(".submit button");
  const files = [];
  const clicks = [];
  doc.addEventListener("click", (e) => clicks.push(e.target));
  w.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 40 });
  Object.defineProperty(w.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
  w.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  Object.defineProperty(input, "files", { writable: true });
  editor.addEventListener("input", () => {
    doc.querySelector(".word-counter").textContent = editor.textContent.length + "/1000";
  });
  input.addEventListener("change", () => {
    files.push(input.files[0].name);
    const preview = doc.createElement("div");
    preview.className = "preview-image";
    const img = doc.createElement("img");
    Object.defineProperty(img, "naturalWidth", { value: 30 });
    preview.append(img);
    tray.append(preview);
  });
  // 加快轮询，包括缺图和无回执时的超时路径。
  let time = 0;
  w.Date.now = () => time;
  const schedule = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms) => schedule(() => { time += ms; fn(); }, 0);
  w.console.log = () => {};
  const run = (opts = {}) => new Promise((resolve) => {
    w.postMessage = (data) => {
      if (data.source === "inkstream-result-v4") resolve(data.result);
    };
    w.eval(adapter);
    const key = "test-inkstream-pin-key";
    w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm-v4", { detail: { req: key, reply: key } }));
    w.dispatchEvent(new w.MessageEvent("message", {
      source: w, origin: w.location.origin,
      data: { source: "inkstream-run-v4", id: "test", key, platformId: pin,
        payload: { kind: "photo", title: "标题", body: "正文\n\n<例> & 🌲", images: images.slice(0, 2), ...opts } }
    }));
  });
  return { run, doc, editor, submit, tray, input, clicks, files };
}

test("默认只填沸点，替换新手话题并保留换行、纯文字和图片顺序，不误报已存草稿", async (t) => {
  const f = fixture(t);
  const res = await f.run({ images });
  assert.ok(res.ok, res.error);
  assert.equal(f.editor.textContent, "标题\n\n正文\n\n<例> & 🌲");
  assert.equal(f.editor.childElementCount, 0);
  assert.deepEqual(f.files, images.slice(0, 9).map((i) => i.filename));
  assert.equal(res.detail.saved, false);
  assert.equal(res.autoSaved, false);
  assert.equal(f.clicks.length, 0);
  const job = summarizeJob({ status: "done", platforms: [{ id: pin, status: "done", ...receiptFields(res) }] });
  assert.equal(job.tone, "waiting");
  assert.match(job.long, /待你去发布/);
});

test("开启后只点当前编辑框的发布，收到了新成功提示并清空才算完成", async (t) => {
  const f = fixture(t);
  let sent;
  f.submit.onclick = () => {
    sent = f.editor.textContent;
    f.editor.textContent = "";
    f.tray.replaceChildren();
    f.doc.body.insertAdjacentHTML("beforeend", '<div class="byte-message">发布成功！恭喜达成首次发布沸点任务！</div>');
  };
  const res = await f.run({ autoPublish: true, title: "", body: "字".repeat(999) + "🌲" });
  assert.ok(res.ok, res.error);
  assert.equal(sent, "字".repeat(999));
  assert.equal(res.detail.published, true);
  assert.equal(res.clicked.length, 1);
  assert.deepEqual(f.clicks, [f.submit]);
});

test("已有草稿时不覆盖", async (t) => {
  const f = fixture(t);
  f.editor.textContent = "还没有写完";
  const res = await f.run({ autoPublish: true });
  assert.equal(res.ok, false);
  assert.equal(f.editor.textContent, "还没有写完");
  assert.equal(f.files.length + f.clicks.length, 0);
});

test("未登录或未绑手机时不填入内容", async (t) => {
  const f = fixture(t);
  f.editor.insertAdjacentHTML("beforebegin", '<div class="loginmask"></div>');
  const res = await f.run({ autoPublish: true });
  assert.equal(res.loginRequired, true);
  assert.equal(f.files.length + f.clicks.length, 0);
});

test("缺少图片预览时不发布", async (t) => {
  const f = fixture(t);
  f.input.addEventListener("change", () => f.tray.replaceChildren());
  const res = await f.run({ autoPublish: true });
  assert.equal(res.ok, false);
  assert.match(res.error, /图片/);
  assert.equal(f.clicks.length, 0);
});

test("图片处理期间编辑器内容被修改时不点发布", async (t) => {
  const f = fixture(t);
  f.input.addEventListener("change", () => { f.editor.textContent = "新输入的文字"; });
  const res = await f.run({ autoPublish: true });
  assert.equal(res.ok, false);
  assert.equal(f.clicks.length, 0);
});

test("掘金报告上传失败时返回错误，不再点击", async (t) => {
  const f = fixture(t);
  f.submit.onclick = () => {
    f.doc.body.insertAdjacentHTML("beforeend", '<div class="alert-list"><div class="alert error">图片上传失败</div></div>');
  };
  const res = await f.run({ autoPublish: true });
  assert.equal(res.ok, false);
  assert.match(res.error, /图片上传失败/);
  assert.deepEqual(f.clicks, [f.submit]);
});

test("发布没有回执，不能把信息流或旧提示中的成功文案当作发布成功，也不重复点击", async (t) => {
  const f = fixture(t);
  f.submit.onclick = () => { f.editor.textContent = ""; f.tray.replaceChildren(); };
  const res = await f.run({ autoPublish: true });
  assert.equal(res.ok, false);
  assert.equal(res.detail.published, false);
  assert.deepEqual(f.clicks, [f.submit]);
});
