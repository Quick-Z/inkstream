import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { platformOutcome, platformResultLabel, receiptFields } from "../shared/job.js";

const adapter = readFileSync(new URL("../content/adapter.js", import.meta.url), "utf8");
const url = "https://member.bilibili.com/platform/upload/video/frame";
const id = "bilibili_video";

// 只在内存里走页面消息入口。模拟创作中心的上传、合并和 Quill 更新稿件三个步骤。
function fixture(t) {
  const { window: w } = new JSDOM(`
    <input type="file" name="buploader" accept=".txt"><input type="file" accept="image/*">
    <div class="video-up-app"><div class="video-entrance"><div class="bcc-upload-wrapper">
      <input type="file" multiple accept=".mp4,.mov,.mkv,.webm">
    </div></div></div><span>已存入草稿箱</span>`, { url, runScripts: "outside-only" });
  t.after(() => w.close());
  const doc = w.document;
  const root = doc.querySelector(".video-up-app");
  const input = root.querySelector("input");
  const clicks = [], progress = [];
  let time = 0;
  w.Date.now = () => time;
  const schedule = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms) => schedule(() => { time += ms; fn(); }, 0);
  w.console.log = () => {};
  w.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 25 });
  Object.defineProperty(w.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
  w.DataTransfer = class {
    files = [];
    items = { add: file => this.files.push(file) };
  };
  Object.defineProperty(input, "files", { value: [], writable: true });
  const state = { title: "原文件名", body: "", merged: false };
  doc.addEventListener("click", e => clicks.push({ label: e.target.textContent, ...state }));
  input.addEventListener("change", () => {
    root.innerHTML = `
      <div class="file-item-content">
        <div class="file-item-content-status">视频合并中请稍等</div><span class="progress-text">100%</span>
      </div>
      <div class="video-title-content"><input value="原文件名" maxlength="80"></div>
      <div class="archive-info-editor"><div class="ql-editor" contenteditable="true">动态</div></div>
      <div class="desc-container"><div class="archive-info-editor">
        <div class="ql-container"><div class="ql-editor" contenteditable="true"></div></div>
        <div class="mention-max"><span>0</span>/2000</div>
      </div></div>
      <div class="submit-container"><span class="submit-draft">存草稿</span><button>立即投稿</button></div>
      <span>信息填完后，就可投稿！不需等待上传完成哦~</span>`;
    root.querySelector(".video-title-content input").onchange = e => { state.title = e.target.value; };
    root.querySelector(".ql-container").__quill = {
      setText(value, source) {
        if (source === "user") state.body = value;
        root.querySelector(".desc-container .ql-editor").textContent = value;
        root.querySelector(".mention-max span").textContent = String(state.body.length);
      },
      getText: () => state.body + "\n"
    };
  });
  const run = (options = {}) => new Promise(resolve => {
    const key = "local-video-test-key";
    const payload = { kind: "video", autoPublish: true, videoFile: new w.File(["test"], "原文件名.mp4", { type: "video/mp4" }),
      title: "海岸散步", body: "第一段\n\n<海风> & 🌊", ...options };
    w.postMessage = data => {
      if (data.source === "inkstream-progress-v4") {
        progress.push(data.info);
        if (data.info.stage === "video" && data.info.ratio > 0) {
          state.merged = true;
          root.querySelector(".file-item-content-status").innerHTML = '<span class="success">上传完成</span>';
        }
      }
      if (data.source === "inkstream-result-v4") {
        const res = data.result;
        const p = { id, status: res.ok ? "done" : "error", ...receiptFields(res) };
        resolve({ res, p, outcome: platformOutcome(p) });
      }
    };
    w.eval(adapter);
    w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm-v4", { detail: { req: key, reply: key } }));
    w.dispatchEvent(new w.MessageEvent("message", { source: w, origin: w.location.origin,
      data: { source: "inkstream-run-v4", id: "test", platformId: id, key, payload } }));
  });
  return { doc, root, input, clicks, progress, state, run };
}

test("B 站使用新投稿入口，合并完才写标题、简介，仅点存草稿并核对新回执", async t => {
  const f = fixture(t);
  f.doc.addEventListener("click", () => f.doc.body.insertAdjacentHTML("beforeend", '<div class="bcc-message">已存入草稿箱</div>'));
  const { p, outcome } = await f.run();
  assert.equal(f.input.files[0].name, "原文件名.mp4");
  assert.deepEqual(f.progress.map(info => info.stage), ["video", "video", "title", "text", "save"]);
  assert.deepEqual(f.clicks, [{ label: "存草稿", merged: true, title: "海岸散步", body: "第一段\n\n<海风> & 🌊" }]);
  assert.equal(f.root.querySelector(".ql-editor").textContent, "动态");
  assert.equal(outcome, "done");
  assert.equal(p.saved, true);
  assert.equal(p.published, false);
  assert.equal(p.clicked.join(""), "存草稿");
});

test("B 站没有可用的草稿按钮时保留编辑页，空标题沿用文件名，不点击投稿", async t => {
  for (const change of [el => el.remove(), el => el.classList.add("btn-disabled"), el => { el.textContent = "立即投稿"; }]) {
    const f = fixture(t);
    f.input.addEventListener("change", () => change(f.root.querySelector(".submit-draft")));
    const { p, outcome } = await f.run({ title: "", body: "" });
    assert.equal(f.state.title, "原文件名");
    assert.equal(f.clicks.length, 0);
    assert.equal(p.saved, false);
    assert.equal(outcome, "waiting");
    assert.match(platformResultLabel(p), /待保存/);
  }
});

test("B 站合并失败不填文案，登录过期给出登录提示", async t => {
  const f = fixture(t);
  f.input.addEventListener("change", () => {
    f.root.querySelector(".file-item-content-status").innerHTML = '<span class="fail">账号登录已过期，请重新登录后再上传</span>';
  });
  const { p, outcome } = await f.run();
  assert.equal(p.loginRequired, true);
  assert.equal(outcome, "error");
  assert.equal(f.state.title, "原文件名");
  assert.equal(f.clicks.length, 0);
});

test("B 站简介未同步到稿件时，停在编辑页请用户核对", async t => {
  const f = fixture(t);
  f.input.addEventListener("change", () => {
    f.root.querySelector(".ql-container").__quill.setText = () => {};
  });
  const { p, outcome } = await f.run();
  assert.equal(outcome, "needsInfo");
  assert.match(p.warning, /简介/);
  assert.equal(f.clicks.length, 0);
});

test("B 站草稿箱已满和没有新回执分别是需处理与待核实，均不重试", async t => {
  const full = fixture(t);
  full.doc.addEventListener("click", () => full.doc.body.insertAdjacentHTML("beforeend", '<div class="max-draft-count">保存失败，草稿箱已达到上限</div>'));
  const rejected = await full.run();
  assert.equal(rejected.outcome, "needsInfo");
  assert.equal(rejected.p.saved, false);
  assert.match(rejected.p.warning, /草稿箱已达到上限/);
  assert.equal(full.clicks.length, 1);
  const silent = fixture(t);
  const missing = await silent.run({ body: "已存入草稿箱" });
  assert.equal(missing.outcome, "uncertain");
  assert.equal(silent.clicks.length, 1);
});

test("B 站有其他投稿或缺少认证时，保留原稿，不上传", async t => {
  for (const html of ['<div class="file-item-content">其他稿件</div>', '<div class="entrance-tip"><div class="tip-text">尚未完成实名认证，无法使用投稿</div></div>']) {
    const f = fixture(t);
    f.root.querySelector(".video-entrance").insertAdjacentHTML("beforeend", html);
    const { outcome } = await f.run();
    assert.equal(outcome, "error");
    assert.equal(f.input.files.length, 0);
    assert.equal(f.clicks.length, 0);
  }
});
