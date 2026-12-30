/** 自动发布时，平台发布弹窗里的必填项要先由墨川选好，否则发布会停在弹窗上 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const adapter = readFileSync(new URL("../content/adapter.js", import.meta.url), "utf8");

function installWindow(t, html, url) {
  const { window: w } = new JSDOM(html, { runScripts: "outside-only", url });
  t.after(() => w.close());
  Object.defineProperty(w.HTMLElement.prototype, "getBoundingClientRect", { value: () => ({ width: 100, height: 20 }) });
  Object.defineProperty(w.HTMLElement.prototype, "innerText", { get() { return this.textContent; } });
  w.DataTransfer = class {
    files = [];
    data = {};
    items = { add: (file) => this.files.push(file) };
    setData(type, value) { this.data[type] = value; }
    getData(type) { return this.data[type] || ""; }
  };
  if (!w.ClipboardEvent) w.ClipboardEvent = class extends w.Event {};
  if (!w.InputEvent) w.InputEvent = class extends w.Event {};
  w.document.execCommand = () => true;
  w.console.log = () => {};
  let now = 0;
  w.Date.now = () => now;
  w.setTimeout = (fn, ms) => {
    queueMicrotask(() => {
      now += ms || 0;
      if (typeof fn === "function") fn();
    });
    return 0;
  };
  w.clearTimeout = () => {};
  return w;
}

function run(w, platformId, payload) {
  return new Promise((resolve) => {
    w.postMessage = (data) => {
      if (data?.source === "inkstream-result-v4") resolve(data.result);
    };
    w.eval(adapter);
    const key = "auto-publish-fields-test-key";
    w.dispatchEvent(new w.CustomEvent("inkstream:adapter-arm-v4", { detail: { req: key, reply: key } }));
    w.dispatchEvent(new w.MessageEvent("message", {
      source: w,
      origin: w.location.origin,
      data: { source: "inkstream-run-v4", id: "local", key, platformId, payload }
    }));
  });
}

test("CSDN 自动发布前先补文章标签，再点弹窗里的发布文章", async (t) => {
  const w = installWindow(t, `
    <input class="article-bar__title" />
    <pre class="editor__inner" contenteditable="true"></pre>
    <button id="save-draft">保存草稿</button>
    <button id="open-publish">发布文章</button>
  `, "https://editor.csdn.net/md/");
  const d = w.document;
  d.getElementById("open-publish").addEventListener("click", () => {
    const modal = d.createElement("div");
    modal.className = "modal";
    modal.innerHTML = `
      <div role="dialog" class="modal__publish-article">
        <div class="mark_selection_title_el_tag"></div>
        <button class="tag__btn-tag">添加文章标签</button>
        <div class="mark_selection_box" style="display:none">
          <button class="modal__close-button">关闭</button>
          <input class="el-input__inner" />
          <div class="mark_add_tag_right"><span class="el-tag">docker</span></div>
        </div>
        <button class="publish-modal">发布文章</button>
      </div>`;
    d.body.appendChild(modal);
    const box = modal.querySelector(".mark_selection_box");
    modal.querySelector(".tag__btn-tag").addEventListener("click", () => { box.style.display = "block"; });
    modal.querySelector(".mark_add_tag_right .el-tag").addEventListener("click", () => {
      const chip = d.createElement("span");
      chip.className = "el-tag mark_selection_box_el_tag";
      chip.textContent = "docker";
      modal.querySelector(".mark_selection_title_el_tag").appendChild(chip);
    });
    modal.querySelector(".modal__close-button").addEventListener("click", () => { box.style.display = "none"; });
    modal.querySelector(".publish-modal").addEventListener("click", () => {
      const toast = d.createElement("div");
      toast.textContent = "发布成功";
      d.body.appendChild(toast);
    });
  });
  const res = await run(w, "csdn", { autoPublish: true, title: "Docker 部署记录", markdown: "Docker 部署记录", images: [], segments: [] });
  assert.equal(res.ok, true);
  assert.equal(res.detail.published, true);
  assert.match(res.message, /已自动发布到CSDN/);
  assert.equal(d.querySelector(".mark_selection_box_el_tag")?.textContent, "docker");
  assert.ok(res.clicked.some((x) => /发布文章（自动发布）/.test(x)));
});

test("51CTO 自动发布前先选分类、补标签，再点基础信息弹窗里的发布", async (t) => {
  const w = installWindow(t, `
    <input id="title" />
    <div id="appCeramics"></div>
    <button class="edit-submit">发布文章</button>
  `, "https://blog.51cto.com/blogger/publish?old=1&newBloger=1");
  const d = w.document;
  const engine = { html: "", setHtml(v) { this.html = v; }, getHtml() { return this.html; } };
  d.getElementById("appCeramics").__vue_app__ = {
    _container: { _vnode: { component: { setupState: { engine }, subTree: null } } }
  };
  const opened = [];
  d.querySelector(".edit-submit").addEventListener("click", () => {
    const wrap = d.createElement("div");
    wrap.className = "editor-dialog__wrapper";
    wrap.innerHTML = `
      <div class="dialog-editor">
        <div class="tits">基础信息</div>
        <div class="types_content">
          <div class="select_item"><span>后端开发</span></div>
          <div class="select_item"><span>云计算</span></div>
        </div>
        <div class="form-item__content add_tag">
          <div class="has-list"></div>
          <input id="tag-input" />
        </div>
        <button class="release">发布</button>
      </div>`;
    d.body.appendChild(wrap);
    opened.push(wrap);
    wrap.querySelectorAll(".select_item").forEach((item) => {
      item.addEventListener("click", () => {
        wrap.querySelectorAll(".select_item").forEach((el) => el.classList.remove("select_item_check"));
        item.classList.add("select_item_check");
      });
    });
    const tagInput = wrap.querySelector("#tag-input");
    tagInput.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" || !tagInput.value) return;
      const chip = d.createElement("span");
      chip.textContent = tagInput.value;
      wrap.querySelector(".add_tag .has-list").appendChild(chip);
      tagInput.value = "";
    });
    wrap.querySelector(".release").addEventListener("click", () => {
      const toast = d.createElement("div");
      toast.textContent = "发布成功";
      d.body.appendChild(toast);
    });
  });
  const res = await run(w, "cto51", {
    autoPublish: true,
    title: "Docker 部署记录",
    markdown: "## Docker 部署\n\nDocker 容器实践",
    images: [],
    segments: [{ type: "html", html: "<h2>Docker 部署</h2><p>Docker 容器实践</p>" }]
  });
  assert.equal(res.ok, true);
  assert.equal(res.detail.published, true);
  assert.match(res.message, /已自动发布到51CTO/);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].querySelector(".select_item_check")?.textContent, "云计算");
  assert.equal(opened[0].querySelector(".add_tag .has-list span")?.textContent, "Docker");
  assert.ok(res.clicked.some((x) => /^发布（自动发布）/.test(x)));
});

test("掘金自动发布前先选分类、补标签和摘要，再点确定并发布", async (t) => {
  const w = installWindow(t, `
    <input class="title-input" />
    <div class="CodeMirror"><textarea></textarea></div>
    <button class="open-publish">发布</button>
  `, "https://juejin.cn/editor/drafts/new?v=2");
  const d = w.document;
  const cmEl = d.querySelector(".CodeMirror");
  cmEl.CodeMirror = {
    value: "",
    getValue() { return this.value; },
    setValue(v) { this.value = v; },
    focus() {}
  };
  d.querySelector(".open-publish").addEventListener("click", () => {
    const popup = d.createElement("div");
    popup.className = "publish-popup";
    popup.innerHTML = `
      <div class="panel">
        <div class="category-list">
          <div class="item">AI 编程</div>
          <div class="item">后端</div>
          <div class="item">开发工具</div>
        </div>
        <div class="tag-input"><div class="byte-select__wrap"><input class="byte-select__input" /></div></div>
        <div class="summary-box"><textarea maxlength="100"></textarea></div>
        <div class="footer"><button class="confirm">确定并发布</button></div>
      </div>`;
    d.body.appendChild(popup);
    popup.querySelectorAll(".category-list .item").forEach((item) => {
      item.addEventListener("click", () => {
        popup.querySelectorAll(".category-list .item").forEach((el) => el.classList.remove("active"));
        item.classList.add("active");
      });
    });
    const input = popup.querySelector(".byte-select__input");
    input.addEventListener("input", () => {
      const old = d.querySelector(".byte-select-dropdown");
      if (old) old.remove();
      if (!input.value) return;
      const dd = d.createElement("div");
      dd.className = "byte-select-dropdown";
      dd.innerHTML = '<li class="byte-select-option"></li>';
      const option = dd.querySelector("li");
      option.textContent = input.value;
      d.body.appendChild(dd);
      option.addEventListener("click", () => {
        const chip = d.createElement("span");
        chip.className = "byte-select__tag";
        chip.textContent = input.value;
        popup.querySelector(".tag-input .byte-select__wrap").appendChild(chip);
      });
    });
    popup.querySelector(".confirm").addEventListener("click", () => {
      const toast = d.createElement("div");
      toast.textContent = "发布成功";
      d.body.appendChild(toast);
    });
  });
  const res = await run(w, "juejin", {
    autoPublish: true,
    title: "Docker 部署记录",
    markdown: "## Docker 部署\n\nDocker 容器实践",
    images: [],
    segments: []
  });
  assert.equal(res.ok, true);
  assert.equal(res.detail.published, true);
  assert.match(res.message, /已自动发布到稀土掘金/);
  assert.equal(d.querySelector(".category-list .item.active")?.textContent, "后端");
  assert.equal(d.querySelector(".tag-input .byte-select__tag")?.textContent, "Docker");
  assert.match(d.querySelector(".summary-box textarea").value, /Docker 部署/);
  assert.ok(res.clicked.some((x) => /确定并发布（自动发布）/.test(x)));
});
