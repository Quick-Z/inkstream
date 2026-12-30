import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { platformOutcome, receiptFields } from "../shared/job.js";

const adapter = readFileSync(new URL("../content/adapter.js", import.meta.url), "utf8");

// 只在内存中给消息入口派发一次请求。用模拟时钟跑到超时，页面不会联网或打开标签页。
async function simulate(t, id, button, feedback) {
  const video = id === "wechat_video";
  const url = video ? "https://mp.weixin.qq.com/cgi-bin/appmsg?type=15" : "https://x.com/compose/post";
  const html = video
    ? `<input type="file" accept="video/mp4"><input placeholder="标题">上传完成<span>已保存到草稿箱</span>${button}`
    : `<div role="dialog"><textarea data-testid="tweetTextarea_0"></textarea>${button}</div><span>已发布</span>`;
  const { window: w } = new JSDOM(html, { runScripts: "outside-only", url });
  t.after(() => w.close());
  const d = w.document;
  w.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 80, height: 20 });
  Object.defineProperty(w.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
  w.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  if (video) Object.defineProperty(d.querySelector("input"), "files", { writable: true });
  let clicks = 0, time = 0;
  d.addEventListener("click", () => {
    clicks++;
    if (feedback) d.body.insertAdjacentHTML("beforeend", feedback);
  });
  w.Date.now = () => time;
  w.setTimeout = (fn, ms) => queueMicrotask(() => { time += ms; fn(); });
  w.console.log = () => {};
  const res = await new Promise((resolve) => {
    w.postMessage = (data) => { if (data.source === "inkstream-result-v4") resolve(data.result); };
    w.eval(adapter);
    const key = "inkstream-receipt-test-key";
    const payload = video ? { kind: "video", title: "视频", videoFile: new w.File(["test"], "a.mp4") }
      : { kind: "photo", autoPublish: true, body: "海边散步" };
    w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm-v4", { detail: { req: key, reply: key } }));
    w.dispatchEvent(new w.MessageEvent("message", {
      source: w, origin: w.location.origin, data: { id: "local", source: "inkstream-run-v4", key, platformId: id, payload }
    }));
  });
  const p = { id, status: res.ok ? "done" : "error", ...receiptFields(res) };
  return { res, clicks, p, outcome: platformOutcome(p) };
}

const save = '<button id="js_submit">保存</button>';
const publish = '<button data-testid="tweetButton">发帖</button>';

test("公众号视频缺封面或保存按钮不可用，保留未保存和警告，不返回草稿成功", async (t) => {
  const cover = await simulate(t, "wechat_video", save, '<div class="weui-desktop-dialog">请设置封面</div>');
  assert.equal(cover.clicks, 1);
  assert.equal(cover.res.ok, false);
  assert.equal(cover.p.saved, false);
  assert.match(cover.p.warning, /封面/);
  assert.equal(cover.outcome, "needsInfo");
  for (const button of ["", '<button disabled id="js_submit">保存</button>', '<button id="js_submit">群发</button>']) {
    const blocked = await simulate(t, "wechat_video", button);
    assert.equal(blocked.clicks, 0);
    assert.equal(blocked.outcome, "needsInfo");
    assert.equal(blocked.p.saved, false);
  }
});

test("公众号视频点击保存后必须等本轮成功提示，未收到新提示归为待核实", async (t) => {
  const timeout = await simulate(t, "wechat_video", save);
  assert.equal(timeout.outcome, "uncertain");
  assert.equal(timeout.clicks, 1);
  const rejected = await simulate(t, "wechat_video", save, '<div role="alert">保存失败</div>');
  assert.equal(rejected.p.saved, false);
  assert.equal(rejected.outcome, "needsInfo");
  const negative = await simulate(t, "wechat_video", save, '<div role="alert">没有保存成功</div>');
  assert.equal(negative.p.saved, false);
  const ok = await simulate(t, "wechat_video", save, '<div role="status">保存成功</div>');
  assert.equal(ok.p.saved, true);
  assert.equal(ok.outcome, "done");
});

test("X 发帖框未关闭时不把原按钮当确认再点，旧成功提示无效，保留超时原因", async (t) => {
  const timeout = await simulate(t, "x", publish);
  assert.equal(timeout.clicks, 1);
  assert.equal(timeout.p.saved, false);
  assert.equal(timeout.outcome, "uncertain");
  assert.ok(timeout.p.timeout && timeout.p.autoPublishError);
  const review = await simulate(t, "x", publish, '<div role="status">已发送，审核中</div>');
  assert.equal(review.outcome, "uncertain");
  assert.equal(review.p.published, false);
  const rejected = await simulate(t, "x", publish, '<div role="alert">发布失败</div>');
  assert.equal(rejected.outcome, "error");
  assert.equal(rejected.clicks, 1);
  const ok = await simulate(t, "x", publish, '<div role="status">已发送</div>');
  assert.equal(ok.clicks, 1);
  assert.equal(ok.p.published, true);
  assert.equal(ok.outcome, "done");
});
