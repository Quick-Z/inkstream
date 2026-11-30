/**
 * 墨川 inkstream — 页面适配器（主世界）
 *
 * 设计原则：
 * 1. 只用「粘贴」这一条最贴近真人的路径：先粘 HTML 段落，再逐张粘图片文件，
 *    让平台自己的上传器把图片传进它的图床。这样草稿里的图片一定是平台自己的地址。
 * 2. 顺序粘贴依赖编辑器把光标停在刚插入内容的末尾，所以每步之前都把光标推到末尾。
 * 3. 永远不点任何带「发布 / 发表 / 群发 / 提交」字样的按钮。所有保存类点击都走 safeClick：
 *    先读按钮文案，命中保存白名单且不含危险词才点，点过的文案随结果带回（clicked 回执）。
 *    唯一例外是什么值得买投稿页的「发布新文章」：它只是打开空白编辑器的入口，
 *    同样走 safeClick，并在回执里标注「仅打开编辑器」。
 */
(() => {
  if (window.__inkstreamAdapterLoaded) return;
  window.__inkstreamAdapterLoaded = true;

  const SRC_BRIDGE = "inkstream-bridge";
  const SRC_PAGE = "inkstream-page";
  const ADAPTER_VERSION = 15;
  // 用来确认页面里跑的是哪一版脚本（更新插件后可以用它验证）
  window.__inkstreamAdapterVersion = ADAPTER_VERSION;
  const LOG = (...args) => console.log("[墨川]", ...args);

  // 当前任务标识，用来把进度事件送回扩展
  let currentJobId = null;
  let currentPlatform = null;
  function sendProgress(info) {
    if (!currentJobId) return;
    try {
      window.postMessage(
        { source: "inkstream-progress", id: currentJobId, platformId: currentPlatform, info },
        "*"
      );
    } catch (e) {
      /* ignore */
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, { timeout = 25000, interval = 250 } = {}) {
    const deadline = Date.now() + timeout;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const v = await fn();
        if (v) return v;
      } catch (e) {
        lastErr = e;
      }
      await sleep(interval);
    }
    if (lastErr) throw lastErr;
    return null;
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none";
  }

  function htmlToText(html) {
    const box = document.createElement("div");
    box.innerHTML = html;
    return (box.innerText || box.textContent || "").trim();
  }

  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  /** 纯文本 -> 段落 HTML（空行分段，段内换行用 <br>） */
  function textToHtml(text) {
    return String(text || "")
      .split(/\n{2,}/)
      .map((para) => para.replace(/\n+$/, ""))
      .filter((para) => para.trim())
      .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
      .join("");
  }

  /** 把 File[] 塞进 <input type=file>，再派发 change，让平台上自己的上传器接手 */
  function setFiles(input, files) {
    const data = new DataTransfer();
    (files || []).forEach((f) => data.items.add(f));
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function dataUrlsToFiles(images) {
    const out = [];
    for (const image of images || []) {
      out.push(await dataUrlToFile(image.dataUrl, image.filename));
    }
    return out;
  }

  async function dataUrlToFile(dataUrl, name) {
    // 不用 fetch(data:)，有些站点的 CSP 会拦掉 data: 请求
    const comma = dataUrl.indexOf(",");
    const meta = dataUrl.slice(0, comma);
    const mime = (meta.match(/data:([^;]+)/) || [])[1] || "image/png";
    const bin = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime });
    const safe = (name || "image").replace(/[\\/:*?"<>|]/g, "_");
    const ext = (blob.type || "image/png").split("/")[1] || "png";
    const filename = /\.[a-z0-9]+$/i.test(safe) ? safe : `${safe}.${ext}`;
    return new File([blob], filename, { type: blob.type || "image/png" });
  }

  function caretToEnd(el) {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function isPlainField(el) {
    return el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
  }

  /** 在编辑器里粘贴一段内容：html / text / files */
  async function pasteInto(el, { html, text, files } = {}) {
    if (!el) throw new Error("找不到要粘贴的编辑区");
    const data = new DataTransfer();
    if (html) data.setData("text/html", html);
    if (typeof text === "string") data.setData("text/plain", text);
    (files || []).forEach((f) => data.items.add(f));

    if (isPlainField(el)) {
      el.focus({ preventScroll: true });
    } else {
      // 富文本一律把光标推到末尾：图片插入后正文 innerText 可能只剩一个换行，
      // 用「有没有文字」来判断光标位置会被它骗过去，结果粘贴落到图片上被吞掉
      el.focus({ preventScroll: true });
      caretToEnd(el);
      await sleep(120);
    }
    const ev = new ClipboardEvent("paste", {
      clipboardData: data,
      bubbles: true,
      cancelable: true
    });
    el.dispatchEvent(ev);
  }

  /* ---------------- 海外三站共用的小工具 ---------------- */

  /** 标题 + 正文拼成一条帖子的文字（IG / X / FB 没有单独的标题字段） */
  function composeText(payload) {
    return [String(payload.title || "").trim(), String(payload.body || "").trim()]
      .filter(Boolean)
      .join("\n\n");
  }

  /** 按平台字数上限截断，返回截掉多少字，好让结果里如实说明 */
  function clipText(text, max) {
    const s = String(text || "");
    if (s.length <= max) return { text: s, cut: 0 };
    return { text: s.slice(0, max), cut: s.length - max };
  }

  /**
   * 往富文本编辑器里整段写文字。
   * 只走一次粘贴：Lexical（IG/FB）和 Draft.js（X）都认 paste，
   * 先 execCommand 再补 paste 会把同一段写两遍。
   */
  async function typeIntoRich(el, text) {
    if (!el || !text) return false;
    if (isPlainField(el)) {
      setNativeValue(el, text);
      return el.value === text;
    }
    el.focus({ preventScroll: true });
    await sleep(120);
    if ((el.innerText || "").trim()) {
      caretToEnd(el);
      document.execCommand("selectAll");
      document.execCommand("delete");
      await sleep(200);
    }
    caretToEnd(el);
    await sleep(80);

    await pasteInto(el, { text });
    await sleep(600);
    const got = (el.innerText || "").trim();
    if (got.includes(text.slice(0, 8)) && !got.includes(text + text)) return true;

    // 粘贴没被接受（少数编辑器只认输入事件）：清空后逐字打进去
    if (got) {
      caretToEnd(el);
      document.execCommand("selectAll");
      document.execCommand("delete");
      await sleep(200);
      caretToEnd(el);
    }
    document.execCommand("insertText", false, text);
    await sleep(400);
    return (el.innerText || "").includes(text.slice(0, 8));
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function fillTitle(el, title) {
    if (!el) return false;
    if (isPlainField(el)) {
      setNativeValue(el, title);
      el.focus({ preventScroll: true });
      el.blur();
      return true;
    }
    el.focus({ preventScroll: true });
    caretToEnd(el);
    await sleep(80);
    await pasteInto(el, { text: title });
    return true;
  }

  /** 按可见文字精确找可点击元素，自动排除危险动作 */
  function findClickable(texts, { root = document, mustVisible = true, allowDanger = [] } = {}) {
    const wanted = texts.map((t) => String(t).trim());
    const danger = /发布|发表|群发|提交|发送/;
    const nodes = [...root.querySelectorAll("button, a, span, div[role=button], input[type=button]")];
    for (const el of nodes) {
      const t = (el.innerText || el.value || "").trim();
      if (!t || t.length > 12) continue;
      if (!wanted.includes(t)) continue;
      if (danger.test(t) && !allowDanger.some((re) => re.test(t))) continue;
      if (mustVisible && !isVisible(el)) continue;
      // 取最内层的那个
      if ([...el.children].some((c) => (c.innerText || "").trim() === t)) continue;
      return el;
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* safeClick：所有「保存类」点击的唯一出口                              */
  /*                                                                     */
  /* 点之前先读按钮的可见文案：必须命中白名单，且不含任何发布类字样，     */
  /* 否则不点、返回错误。点过的按钮文案记进 clickLog，随结果带回扩展，     */
  /* 推送结果页据此显示「本次只点了「保存为草稿」」。                     */
  /* ------------------------------------------------------------------ */

  // 永远不点的字样。注意别误伤：X 的「Save / 保存」、FB 的「存为草稿」都不含这些词
  const DANGER = /发布|发表|群发|提交|发送|分享|\bpost\b|publish|share|tweet|submit|\bsend\b/i;
  // 通用保存白名单（各平台调用处会再给更窄的白名单）
  const SAVE_ALLOW = /保存|存草稿|存为草稿|暂存|^save( as)?( draft)?$/i;
  // 弹窗里「不保存、退回去」那一类按钮
  const CANCEL_ALLOW = /^(取消|我知道了|知道了|关闭|cancel|close)$/i;
  // 博客园：只认「存为草稿 / 保存草稿」。以前还泛匹配一个光秃秃的「保存」，
  // 它说不清保存到哪（已发布随笔上可能就是更新线上版本），所以去掉了
  const CNBLOGS_SAVE_TEXTS = ["存为草稿", "保存草稿"];
  const CNBLOGS_SAVE_ALLOW = /^(存为草稿|保存草稿)$/;

  // 本次任务里实际点过的保存类按钮（每次收到任务时清空）
  let clickLog = [];

  function buttonLabel(el) {
    if (!el) return "";
    const text = (el.innerText || el.value || "").replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 24);
    const aria = (el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title"))) || "";
    return aria.replace(/\s+/g, " ").trim().slice(0, 24);
  }

  /**
   * @param {Element} el
   * @param {{allow?: RegExp, deny?: RegExp|null, note?: string, delay?: number}} opts
   *   allow 白名单（必填，默认 SAVE_ALLOW）；deny 危险词（默认 DANGER）；
   *   note 记进回执时附在文案后的说明；delay>0 时先校验、记账，再延时点击。
   * @returns {{ok: boolean, label: string, error?: string}}
   */
  function safeClick(el, { allow = SAVE_ALLOW, deny = DANGER, note = "", delay = 0 } = {}) {
    if (!el) return { ok: false, label: "", error: "没找到要点的按钮" };
    const label = buttonLabel(el);
    // 按钮文案用“”引用，和正文片段的「」区分开（诊断脱敏只处理正文片段）
    if (!label) return { ok: false, label, error: "按钮没有可见文案，墨川不点看不清的按钮" };
    if (!allow || !allow.test(label)) {
      return { ok: false, label, error: `按钮文案“${label}”不在保存类白名单里，墨川没有点它` };
    }
    if (deny && deny.test(label)) {
      return { ok: false, label, error: `按钮文案“${label}”含发布类字样，墨川没有点它` };
    }
    clickLog.push(note ? `${label}（${note}）` : label);
    LOG("点击", label, note || "");
    if (delay > 0) setTimeout(() => el.click(), delay);
    else el.click();
    return { ok: true, label };
  }

  /** 保存后平台弹出的确认框：读出文案，只点「取消 / 我知道了」退回去，避免误操作 */
  function dismissDialog(root) {
    const cancel = findClickable(["取消", "我知道了", "知道了", "关闭", "Cancel", "Close"], { root });
    if (cancel) safeClick(cancel, { allow: CANCEL_ALLOW });
  }

  async function clickSaveDraft(texts, allow = SAVE_ALLOW) {
    const btn = findClickable(texts);
    if (!btn) return { clicked: false, warning: "没有找到保存草稿按钮" };
    const hit = safeClick(btn, { allow });
    if (!hit.ok) return { clicked: false, warning: hit.error };
    await sleep(2500);
    // 若弹出确认框，读取文案，取消掉，避免误操作
    const modal = [...document.querySelectorAll(".weui-desktop-dialog, .byte-modal, [class*=modal], [class*=dialog]")]
      .filter(isVisible)
      .find((m) => /保存|封面|确认|失败|错误/.test(m.innerText || ""));
    if (modal) {
      const text = (modal.innerText || "").replace(/\s+/g, " ").slice(0, 120);
      dismissDialog(modal);
      return { clicked: true, warning: text };
    }
    return { clicked: true };
  }

  /** 去掉空白和标点再比对：平台会改写标点，只认「字」才能可靠地判断这段有没有落进去 */
  function squashText(s) {
    return String(s || "").replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, "");
  }

  /**
   * 等编辑器安静下来。
   * 公众号粘完还要异步排版、传图，这期间再粘下一段会被直接吞掉，
   * 所以每步之后都等它不再改 DOM，再走下一步。
   */
  function waitDomQuiet(scope, { quiet = 600, timeout = 15000 } = {}) {
    const root = scope || document.body;
    return new Promise((resolve) => {
      let timer = null;
      let hardTimer = null;
      const finish = () => {
        observer.disconnect();
        clearTimeout(timer);
        clearTimeout(hardTimer);
        resolve();
      };
      const observer = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(finish, quiet);
      });
      observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
      timer = setTimeout(finish, quiet);
      hardTimer = setTimeout(finish, timeout);
    });
  }

  /** 粘一段正文，并确认它真的落进了编辑器；被吞掉就再粘一次 */
  async function pasteHtmlVerified(body, seg) {
    const text = seg.text || htmlToText(seg.html);
    const marker = squashText(text).slice(0, 12);
    const count = () => (marker ? squashText(body.innerText).split(marker).length - 1 : 0);
    const before = count();
    const landed = () => (marker ? count() > before : squashText(body.innerText).length > 0);

    for (let attempt = 1; attempt <= 3; attempt++) {
      await pasteInto(body, { html: seg.html, text });
      const ok = await waitFor(landed, { timeout: attempt === 1 ? 12000 : 16000, interval: 250 });
      if (ok) return true;
      LOG("这一段没写进正文，再粘一次", attempt, marker);
      await sleep(600);
    }

    // 兜底：粘贴事件被编辑器吞掉时，直接 insertHTML
    try {
      body.focus({ preventScroll: true });
      caretToEnd(body);
      document.execCommand("insertHTML", false, seg.html);
      await sleep(1200);
      if (landed()) return true;
    } catch (e) {
      /* ignore */
    }
    return false;
  }

  /** 粘一张图，并确认它已经进了正文，而不是飘在别的地方 */
  async function pasteImageVerified(body, image, seg) {
    if (!image) throw new Error("推送载荷里缺这张图：" + ((seg && seg.alt) || "未知"));
    const count = () =>
      [...body.querySelectorAll("img")].filter((i) => /^https?:/i.test(i.getAttribute("src") || "")).length;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const before = count();
      await pasteImage(body, image, { timeout: 90000 });
      await waitDomQuiet(body, { quiet: 900, timeout: 20000 });
      if (await waitFor(() => count() > before, { timeout: 12000, interval: 300 })) return;
      LOG("图片没插进正文，再试一次", image.filename, attempt);
    }
    throw new Error("图片没能插进正文：" + (image.filename || ""));
  }

  /** 等一张新图片出现（平台把图传进自家图床后 src 才会变成 https 地址） */
  async function waitForUploadedImage(before, { timeout = 60000, scope = document } = {}) {
    const url = await waitFor(
      () => {
        const imgs = [...scope.querySelectorAll("img")];
        for (let i = imgs.length - 1; i >= 0; i--) {
          const raw = imgs[i].getAttribute("src") || "";
          if (!raw) continue;
          if (before.has(raw)) continue;
          if (/^https?:\/\//i.test(raw) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(raw)) return raw;
        }
        return null;
      },
      { timeout, interval: 500 }
    );
    if (!url) throw new Error("图片上传超时，平台可能没有响应");
    return url;
  }

  async function pasteImage(el, image, opts = {}) {
    const scope = opts.scope || document;
    const before = new Set([...scope.querySelectorAll("img")].map((i) => i.getAttribute("src") || ""));
    const file = await dataUrlToFile(image.dataUrl, image.filename);
    await pasteInto(el, { files: [file] });
    const url = await waitForUploadedImage(before, { timeout: opts.timeout || 60000, scope });
    // 有些编辑器上传完还要再渲染一次，等它稳定一下再继续下一段
    await sleep(opts.settle == null ? 700 : opts.settle);
    LOG("图片已上传", image.filename, "->", url.slice(0, 80));
    return url;
  }

  /** Markdown 编辑器：先把每张图粘进编辑器拿到平台图床地址，再整体写入正文 */
  async function uploadImagesViaMarkdown({
    images,
    getValue,
    setValue,
    pasteTarget,
    extract,
    onProgress
  }) {
    const urls = {};
    for (const image of images) {
      setValue("");
      await sleep(150);
      const file = await dataUrlToFile(image.dataUrl, image.filename);
      await pasteInto(pasteTarget(), { files: [file] });
      const url = await waitFor(
        () => {
          const v = getValue() || "";
          const found = extract(v);
          return found || null;
        },
        { timeout: 60000, interval: 400 }
      );
      if (!url) throw new Error("图片上传超时：" + image.filename);
      urls[image.id] = url;
      if (onProgress) onProgress(Object.keys(urls).length, images.length);
      LOG("图片已上传", image.filename, "->", url.slice(0, 80));
    }
    return urls;
  }

  function markdownWithUrls(markdown, urls, images) {
    let out = String(markdown || "");
    for (const image of images || []) {
      const url = urls[image.id];
      if (!url) continue;
      const re = new RegExp("!\\[([^\\]]*)\\]\\(inkstream-img:" + image.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\)", "g");
      out = out.replace(re, (_m, alt) => `![${alt || image.filename || ""}](${url})`);
    }
    return out;
  }

  function segmentsToHtml(segments, { spacer = false } = {}) {
    return segments
      .filter((s) => s.type === "html")
      .map((s, idx, arr) => (spacer && idx < arr.length - 1 ? s.html + "<p><br></p>" : s.html))
      .join("");
  }

  /** 把整篇文章拼成一段 HTML，图片用 dataURL 内嵌（有些编辑器会自动转存到自家图床） */
  function buildRichHtml(payload) {
    const map = new Map((payload.images || []).map((i) => [i.id, i]));
    return (payload.segments || [])
      .map((seg) => {
        if (seg.type === "html") return seg.html;
        const img = map.get(seg.image && seg.image.id) || seg.image;
        if (!img || !img.dataUrl) return "";
        const alt = String(seg.alt || img.filename || "").replace(/"/g, "");
        return `<p><img src="${img.dataUrl}" alt="${alt}"></p>`;
      })
      .join("");
  }

  /** 一次性粘贴整篇（含内嵌图片），适用于会把 data: 图片转存到自家图床的编辑器 */
  async function fillRichOneShot(cfg, payload, report = sendProgress) {
    const getBody = () => {
      const el = document.querySelector(cfg.body);
      return el && isVisible(el) ? el : null;
    };
    const bodyEl = await waitFor(getBody, { timeout: 20000 });
    if (!bodyEl) throw new Error("没找到正文编辑区，页面可能改版了");

    const titleEl = document.querySelector(cfg.title);
    if (titleEl) {
      await fillTitle(titleEl, payload.title.slice(0, cfg.maxTitle || 100));
      report({ stage: "title" });
      await sleep(300);
    }

    if (cfg.clearBefore) {
      bodyEl.focus({ preventScroll: true });
      document.execCommand("selectAll");
      document.execCommand("delete");
      await sleep(400);
    }

    const html = buildRichHtml(payload);
    const text = (payload.segments || [])
      .filter((s) => s.type === "html")
      .map((s) => s.text || "")
      .join("\n");
    report({ stage: "paste" });
    await pasteInto(bodyEl, { html, text });
    await sleep(1200);

    if (payload.images.length) {
      const done = await waitFor(
        () => {
          const el = getBody();
          if (!el) return false;
          const imgs = [...el.querySelectorAll("img")];
          const pending = imgs.some((i) => /^data:/i.test(i.getAttribute("src") || ""));
          const hosted = imgs.filter((i) => /^https?:/i.test(i.getAttribute("src") || "")).length;
          report({ stage: "image", current: Math.min(hosted, payload.images.length), total: payload.images.length });
          return !pending && hosted >= payload.images.length;
        },
        { timeout: cfg.imageTimeout || 120000, interval: 1000 }
      );
      if (!done) throw new Error("图片上传超时，平台可能没有响应");
      await sleep(1200);
    }

    const imgs = getBody() ? getBody().querySelectorAll("img").length : 0;
    return {
      ok: true,
      message: `已填入草稿：${payload.segments.filter((s) => s.type === "html").length} 段文字、${payload.images.length} 张图片${cfg.note ? "；" + cfg.note : ""}`,
      detail: { images: payload.images.length, saved: true }
    };
  }

  /** 富文本编辑器：顺序粘贴 html / 图片 */
  function imageLookup(payload) {
    const map = new Map((payload.images || []).map((i) => [i.id, i]));
    return (seg) => (seg.image && map.get(seg.image.id)) || seg.image;
  }

  async function fillRich(cfg, payload, report = sendProgress) {
    const getImg = imageLookup(payload);
    const titleEl = document.querySelector(cfg.title);
    if (titleEl) {
      await fillTitle(titleEl, payload.title.slice(0, cfg.maxTitle || 100));
      report({ stage: "title" });
      await sleep(300);
    }
    let bodyEl = await waitFor(() => {
      const el = document.querySelector(cfg.body);
      return el && isVisible(el) ? el : null;
    }, { timeout: 20000 });
    if (!bodyEl) throw new Error("没找到正文编辑区，页面可能改版了");
    // 有些编辑器在插入图片卡片后会整个重建容器，所以每次粘贴前重新取一次
    const getBody = () => {
      const el = document.querySelector(cfg.body);
      if (el && isVisible(el)) bodyEl = el;
      return bodyEl;
    };

    // 清掉可能存在的旧草稿内容，保证只留本次文章
    if (cfg.clearBefore) {
      bodyEl.focus({ preventScroll: true });
      document.execCommand("selectAll");
      document.execCommand("delete");
      await sleep(300);
    }

    const htmlSegs = payload.segments.filter((s) => s.type === "html");
    let htmlIdx = 0;
    let imgCount = 0;

    for (const seg of payload.segments) {
      if (seg.type === "html") {
        htmlIdx += 1;
        let html = seg.html;
        if (cfg.spacer && htmlIdx < htmlSegs.length) html += "<p><br></p>";
        report({ stage: "text", current: htmlIdx, total: htmlSegs.length });
        await pasteInto(getBody(), { html, text: seg.text || htmlToText(html) });
        await sleep(cfg.blockDelay || 550);
      } else if (seg.type === "image") {
        report({ stage: "image", current: imgCount, total: payload.images.length });
        await pasteImage(getBody(), getImg(seg), {
          timeout: cfg.imageTimeout || 60000,
          settle: cfg.imageSettle == null ? 700 : cfg.imageSettle
        });
        imgCount += 1;
        report({ stage: "image", current: imgCount, total: payload.images.length });
        await sleep(cfg.imageDelay || 700);
      }
    }

    // 收尾：把选区收成末尾的光标，避免整篇文字被选中
    try {
      bodyEl.focus({ preventScroll: true });
      caretToEnd(bodyEl);
    } catch (e) {
      /* ignore */
    }

    let saveInfo = { clicked: false };
    if (cfg.saveTexts && cfg.saveTexts.length) {
      report({ stage: "save" });
      saveInfo = await clickSaveDraft(cfg.saveTexts, cfg.saveAllow || SAVE_ALLOW);
    }
    // 配置了保存按钮但没能点下去：内容填了，草稿并没有存成，按失败报给用户
    if (cfg.saveTexts && cfg.saveTexts.length && !saveInfo.clicked) {
      return {
        ok: false,
        error: `已填入内容，但没有点保存：${saveInfo.warning || "没找到保存草稿按钮，已停止（没有点击任何按钮）"}`,
        detail: { images: imgCount, saved: false, warning: saveInfo.warning || null }
      };
    }
    return {
      ok: true,
      message: `已填入草稿：${htmlSegs.length} 段文字、${imgCount} 张图片${saveInfo.clicked ? "，已点保存草稿" : ""}`,
      detail: {
        images: imgCount,
        // saveTexts 为空的平台（掘金 / 思否 / 51CTO / 知乎）由编辑器自动存草稿
        saved: cfg.saveTexts && cfg.saveTexts.length ? !!saveInfo.clicked : true,
        warning: saveInfo.warning || null
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 小红书话题                                                          */
  /*                                                                     */
  /* 小红书的 #话题 只有「打字 → 点开候选项」才算真话题（编辑器里会变成    */
  /* <a class="tiptap-topic" data-topic="{id,link,name}">）。直接粘进去的   */
  /* 纯字符串只是普通文字，不带话题链接，也不进话题页。所以这里把正文里的   */
  /* #xxx 拆出来，逐个用输入 + 点选的方式插成真话题。                      */
  /* ------------------------------------------------------------------ */

  /** 把正文拆成「文字 / 话题」序列，保留原有顺序和换行 */
  function splitTopics(body) {
    const text = String(body || "");
    const parts = [];
    // # 前面不能是英文数字（避开 C#、url#hash 这类），中文标点、空格、行首都算话题开头
    const re = /(^|[^A-Za-z0-9_])(#[^\s#]+)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      const at = m.index + m[1].length;
      if (at > last) parts.push({ type: "text", text: text.slice(last, at) });
      parts.push({ type: "tag", tag: m[2].slice(1) });
      last = at + m[2].length;
    }
    if (last < text.length) parts.push({ type: "text", text: text.slice(last) });
    const total = parts.filter((p) => p.type === "tag").length;
    if (!total) return { parts: null, total: 0 };

    // 话题后面紧跟的空格要去掉：点完话题，平台自己会在后面补一个空格
    const norm = [];
    for (const part of parts) {
      if (part.type === "tag") {
        norm.push(part);
        continue;
      }
      let t = part.text;
      if (norm.length && norm[norm.length - 1].type === "tag") t = t.replace(/^[ \t]+/, "");
      if (!t) continue;
      norm.push({ type: "text", text: t });
    }
    return { parts: norm, total };
  }

  /** 小红书的话题候选浮层（tippy）：只在它里面有候选时才算「开着」 */
  function xhsTopicPopup() {
    const boxes = [...document.querySelectorAll(".tippy-box")].filter(isVisible);
    return boxes.find((b) => b.querySelector("#creator-editor-topic-container .item")) || null;
  }

  async function xhsInsertText(el, text) {
    if (!text) return;
    el.focus({ preventScroll: true });
    caretToEnd(el);
    await sleep(80);
    document.execCommand("insertText", false, text);
    await sleep(120);
  }

  /** 输入 #话题名，再点弹窗里同名的那一项；点不到就退回普通文字 */
  async function xhsInsertTopic(el, tag) {
    const chipCount = () => el.querySelectorAll("a.tiptap-topic").length;
    const before = chipCount();
    el.focus({ preventScroll: true });
    caretToEnd(el);
    await sleep(80);
    document.execCommand("insertText", false, "#" + tag);

    // 失败时把刚敲的文字留下当普通文字，补个空格免得和后面的话题粘在一起
    const giveUp = async (reason) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await sleep(150);
      document.execCommand("insertText", false, " ");
      await sleep(120);
      return { ok: false, reason };
    };

    const popup = await waitFor(
      () => {
        const box = xhsTopicPopup();
        return box && box.querySelectorAll(".item").length ? box : null;
      },
      { timeout: 8000, interval: 150 }
    );
    if (!popup) return giveUp("no-popup");

    const wanted = "#" + tag;
    const nameOf = (it) => ((it.querySelector(".name") || {}).textContent || "").trim();
    const item =
      [...popup.querySelectorAll(".item")].find((it) => nameOf(it) === wanted) ||
      [...popup.querySelectorAll(".item")].find((it) => nameOf(it).toLowerCase() === wanted.toLowerCase());
    // 没有同名话题：别硬点一个不相干的
    if (!item) return giveUp("no-match");

    item.click();
    const done = await waitFor(() => chipCount() > before, { timeout: 5000, interval: 150 });
    return done ? { ok: true } : { ok: false, reason: "not-inserted" };
  }

  /* ------------------------------------------------------------------ */
  /* 小红书写长文                                                        */
  /*                                                                     */
  /* 入口在创作服务平台的「写长文」标签里，编辑器是 Tiptap：标题上限 64   */
  /* 字，正文可以排标题/列表/引用，图片是正文里的块级节点。               */
  /* 有两个坑：                                                          */
  /* 1. data: 图片会被它的粘贴清洗掉，必须把 File 塞进剪贴板交给它上传；  */
  /* 2. 只带文件的粘贴会走两套逻辑，一张图插成两张；带上任意一段 HTML     */
  /*    （哪怕只有一个空格）就只走富文本那条路，正好插一张。              */
  /* ------------------------------------------------------------------ */

  const XHS_ARTICLE_BODY = ".rich-editor-content .tiptap.ProseMirror";

  function xhsArticleBody() {
    const el = document.querySelector(XHS_ARTICLE_BODY);
    return el && isVisible(el) ? el : null;
  }

  /** 进到写长文编辑器里；已经在了就直接返回正文元素 */
  async function ensureXhsArticleEditor(report = sendProgress) {
    let body = xhsArticleBody();
    if (body) return body;

    // 刚打开的页面 Vue 还没挂完，先等标签栏或编辑器出现
    await waitFor(() => xhsArticleBody() || document.querySelector(".creator-tab"), { timeout: 25000 });

    // 可能停在别的编辑器里（比如上次停在「上传图文」），先退回标签页
    if (!xhsArticleBody() && !document.querySelector(".creator-tab")) {
      const back = [...document.querySelectorAll("button, span, div")].find(
        (e) => (e.innerText || "").trim() === "返回" && isVisible(e) && e.getBoundingClientRect().width < 140
      );
      if (back) {
        back.click();
        await sleep(1600);
      }
    }

    const findTab = () =>
      [...document.querySelectorAll(".creator-tab")].find((t) => /写长文/.test(t.innerText || "") && isVisible(t));
    const findCreate = () =>
      [...document.querySelectorAll("button")].find((b) => /新的创作/.test(b.innerText || "") && isVisible(b));

    // 点「新的创作」进编辑器：点完给它 8 秒，没开再试，最多 4 轮
    for (let i = 0; i < 4; i++) {
      if (xhsArticleBody()) break;
      const create = findCreate();
      if (create) {
        report({ stage: "open", text: i ? "重试新建长文" : "新建长文" });
        create.click();
        body = await waitFor(xhsArticleBody, { timeout: 8000, interval: 400 });
        if (body) break;
        continue;
      }
      const tab = findTab();
      if (tab) {
        tab.click();
        const inner = tab.querySelector(".title");
        if (inner) inner.click();
      }
      await sleep(1500);
    }

    body = body || (await waitFor(xhsArticleBody, { timeout: 15000, interval: 400 }));
    if (!body) throw new Error("小红书的「写长文」编辑器没有打开，请确认这个浏览器里已经登录小红书");
    await sleep(800);
    return body;
  }

  /** 长文编辑器：光标推到文末再粘；html/text 都留一段兜底，别让图片被插两次 */
  async function xhsArticlePaste(el, { html, text, files } = {}) {
    el.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    await sleep(100);

    const data = new DataTransfer();
    const htmlStr = html && html.trim() ? html : " ";
    data.setData("text/html", htmlStr);
    data.setData("text/plain", text && String(text).trim() ? text : " ");
    (files || []).forEach((f) => data.items.add(f));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }

  /** 粘一张图，等它进了小红书自己的图床（src 变成 https）再继续下一段 */
  async function xhsArticleImage(el, image, report, index, total) {
    const nodes = () => el.querySelectorAll('div[data-dom-type="image"]');
    const before = nodes().length;
    const file = await dataUrlToFile(image.dataUrl, image.filename);
    await xhsArticlePaste(el, { html: " ", text: " ", files: [file] });

    const node = await waitFor(
      () => {
        const list = nodes();
        if (list.length <= before) return null;
        const img = list[list.length - 1].querySelector("img");
        const src = img ? img.getAttribute("src") || "" : "";
        return /^https?:\/\//.test(src) ? list[list.length - 1] : null;
      },
      { timeout: 150000, interval: 700 }
    );
    if (!node) throw new Error("图片上传超时：" + (image.filename || `第 ${index + 1} 张`));
    const src = (node.querySelector("img") || {}).src || "";
    report({ stage: "image", current: index + 1, total });
    LOG("图片已上传", image.filename, "->", src.slice(0, 80));
    await sleep(500);
    return src;
  }

  /* ------------------------------------------------------------------ */
  /* 平台适配器                                                          */
  /* ------------------------------------------------------------------ */

  const adapters = {
    /* 微信公众号 */
    async wechat(payload, report = sendProgress) {
      if (!/appmsg_edit/.test(location.search)) {
        const token =
          new URLSearchParams(location.search).get("token") ||
          (window.wx && window.wx.commonData && window.wx.commonData.data && window.wx.commonData.data.t) ||
          (window.wx && window.wx.commonData && window.wx.commonData.t);
        if (!token) {
          return { ok: false, error: "没拿到公众号 token，请确认这个浏览器里已经登录公众号后台" };
        }
        return {
          navigate: `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&token=${token}&lang=zh_CN`
        };
      }

      const getImg = imageLookup(payload);
      const editors = [...document.querySelectorAll(".ProseMirror")].filter(isVisible);
      if (!editors.length) return { ok: false, error: "公众号编辑器没有加载出来" };
      const sorted = editors.slice().sort((a, b) => a.getBoundingClientRect().height - b.getBoundingClientRect().height);
      const titleEl = sorted[0];
      // 正文是页面里最高的那块 ProseMirror；挑一次就记住，别每段重挑
      const pickBody = () => {
        const list = [...document.querySelectorAll(".ProseMirror")].filter(isVisible);
        if (!list.length) return null;
        return list.slice().sort((a, b) => a.getBoundingClientRect().height - b.getBoundingClientRect().height).pop() || null;
      };
      let bodyEl = pickBody();
      const getBody = () => {
        if (!bodyEl || !document.contains(bodyEl)) bodyEl = pickBody();
        return bodyEl;
      };

      await fillTitle(titleEl, payload.title.slice(0, 64));
      report({ stage: "title" });
      await sleep(400);

      const segs = payload.segments || [];
      const htmlSegs = segs.filter((s) => s.type === "html");
      const imgSegs = segs.filter((s) => s.type === "image");
      const totalSegs = segs.length || 1;
      let htmlIdx = 0;
      let imgCount = 0;
      let doneSegs = 0;
      const failed = [];

      // 进度按「整篇段落」报：图文交替时 bar 不会在 90% 和 40% 之间来回跳
      const reportSeg = (stage, current, total) =>
        report({ stage, current, total, ratio: doneSegs / totalSegs });

      for (const seg of segs) {
        const body = getBody();
        if (!body) throw new Error("公众号正文编辑区不见了，页面可能改版了");
        if (seg.type === "html") {
          htmlIdx += 1;
          reportSeg("text", htmlIdx, htmlSegs.length);
          const okSeg = await pasteHtmlVerified(body, seg);
          // 诊断脱敏标记：「」里是用户正文的前 12 个字，界面照常显示；
          // 「复制诊断 / 去 GitHub 反馈」时由 app/push-result.js 按「第 n 段「…」」替换成 [正文已隐去]
          if (!okSeg) failed.push(`第 ${htmlIdx} 段「${(seg.text || "").slice(0, 12)}」`);
          await waitDomQuiet(body, { quiet: 500, timeout: 8000 });
        } else if (seg.type === "image") {
          reportSeg("image", imgCount, imgSegs.length);
          await pasteImageVerified(body, getImg(seg), seg);
          imgCount += 1;
          reportSeg("image", imgCount, imgSegs.length);
        }
        doneSegs += 1;
      }

      // 保存为草稿：#js_submit 的文案必须是「保存…」且不含发布类字样，否则宁可不点
      const saveBtn = document.querySelector("#js_submit");
      let saved = false;
      let warning = null;
      let saveBlocked = false;
      if (saveBtn) {
        report({ stage: "save" });
        const hit = safeClick(saveBtn, { allow: /保存|存草稿|存为草稿/ });
        if (!hit.ok) {
          warning = hit.error;
          saveBlocked = true;
        } else {
          await sleep(4000);
          const dialog = [...document.querySelectorAll(".weui-desktop-dialog, .weui-desktop-modal, [class*=dialog]")]
            .filter(isVisible)
            .find((m) => /保存|封面|确认|失败/.test(m.innerText || ""));
          if (dialog) {
            const text = (dialog.innerText || "").replace(/\s+/g, " ").slice(0, 140);
            // 封面之类的提醒：继续保存；提示里一旦出现群发 / 发表 / 发布且没说保存，一律取消，绝不冒险
            const aboutSave = /封面|保存/.test(text) && !(/群发|发表|发布/.test(text) && !/保存/.test(text));
            const confirm = aboutSave
              ? findClickable(["继续保存", "仍要保存", "确定", "确定保存"], { root: dialog })
              : null;
            const ok = confirm
              ? safeClick(confirm, { allow: /^(继续保存|仍要保存|确定|确定保存)$/, note: "保存提示" }).ok
              : false;
            if (ok) {
              await sleep(3000);
              saved = true;
            } else {
              dismissDialog(dialog);
              warning = "保存时出现提示：" + text;
            }
          } else {
            saved = true;
          }
        }
      } else {
        warning = "没找到「保存为草稿」按钮";
        saveBlocked = true;
      }

      if (failed.length) {
        // 草稿照样存下来，但必须如实报错：以前这里会假装成功，用户以为推完了
        return {
          ok: false,
          error: `有 ${failed.length} 段没写进草稿：${failed.slice(0, 3).join("、")}${failed.length > 3 ? " 等" : ""}`,
          detail: { images: imgCount, saved, warning, failed }
        };
      }

      if (saveBlocked) {
        return {
          ok: false,
          error: `内容已填入，但没有点保存：${warning || "没找到保存草稿按钮，已停止（没有点击任何按钮）"}`,
          detail: { images: imgCount, saved: false, warning }
        };
      }

      return {
        ok: true,
        message: `已填入公众号草稿：${htmlSegs.length} 段文字、${imgCount} 张图片${saved ? "，已保存草稿" : ""}`,
        detail: { images: imgCount, saved, warning }
      };
    },

    /* 掘金：ByteMD + CodeMirror 5 */
    async juejin(payload, report = sendProgress) {
      const titleEl = document.querySelector("input.title-input, textarea.title-input");
      if (titleEl) {
        setNativeValue(titleEl, payload.title.slice(0, 100));
        titleEl.blur();
        report({ stage: "title" });
      }
      const cm = await waitFor(() => document.querySelector(".CodeMirror")?.CodeMirror, { timeout: 15000 });
      if (!cm) return { ok: false, error: "掘金编辑器没有加载出来" };
      const pasteTarget = () => document.querySelector(".CodeMirror textarea");

      const urls = await uploadImagesViaMarkdown({
        images: payload.images,
        getValue: () => cm.getValue(),
        setValue: (v) => cm.setValue(v),
        pasteTarget,
        extract: (v) => {
          const m = v.match(/!\[[^\]]*\]\((https?:[^)\s]+)\)/);
          return m ? m[1] : null;
        },
        onProgress: (current, total) => report({ stage: "image", current, total })
      });

      report({ stage: "writing" });
      cm.setValue(markdownWithUrls(payload.markdown, urls, payload.images));
      cm.focus();
      return {
        ok: true,
        message: `已填入掘金草稿：${payload.images.length} 张图片已上传；掘金会自动存草稿`,
        detail: { images: payload.images.length, saved: true }
      };
    },

    /* 思否：CodeMirror 5 */
    async segmentfault(payload, report = sendProgress) {
      const titleEl =
        document.querySelector("input[placeholder*='标题']") ||
        [...document.querySelectorAll("textarea")].find(
          (t) => !t.closest(".CodeMirror") && isVisible(t) && t.getBoundingClientRect().height < 60
        );
      if (titleEl) {
        setNativeValue(titleEl, payload.title.slice(0, 100));
        titleEl.blur();
        report({ stage: "title" });
      }
      const cm = await waitFor(() => document.querySelector(".CodeMirror")?.CodeMirror, { timeout: 15000 });
      if (!cm) return { ok: false, error: "思否编辑器没有加载出来" };

      const urls = await uploadImagesViaMarkdown({
        images: payload.images,
        getValue: () => cm.getValue(),
        setValue: (v) => cm.setValue(v),
        pasteTarget: () => document.querySelector(".CodeMirror textarea"),
        extract: (v) => {
          const m = v.match(/!\[[^\]]*\]\((\/img\/[^)\s]+|https?:[^)\s]+)\)/);
          return m ? m[1] : null;
        },
        onProgress: (current, total) => report({ stage: "image", current, total })
      });

      report({ stage: "writing" });
      cm.setValue(markdownWithUrls(payload.markdown, urls, payload.images));
      cm.focus();
      return {
        ok: true,
        message: `已填入思否草稿：${payload.images.length} 张图片已上传；思否会自动存草稿`,
        detail: { images: payload.images.length, saved: true }
      };
    },

    /* CSDN：cledit markdown 编辑器 */
    async csdn(payload, report = sendProgress) {
      const titleEl = document.querySelector("input.article-bar__title");
      if (titleEl) {
        setNativeValue(titleEl, payload.title.slice(0, 100));
        titleEl.blur();
        report({ stage: "title" });
      }
      const editor = await waitFor(() => {
        const el = document.querySelector("pre.editor__inner, .editor__inner[contenteditable=true]");
        return el && isVisible(el) ? el : null;
      }, { timeout: 20000 });
      if (!editor) return { ok: false, error: "CSDN 编辑器没有加载出来" };

      const clear = async () => {
        editor.focus({ preventScroll: true });
        document.execCommand("selectAll");
        document.execCommand("delete");
        await sleep(250);
      };
      const getText = () => editor.innerText || "";
      const urls = {};
      for (const image of payload.images) {
        report({ stage: "image", current: Object.keys(urls).length, total: payload.images.length });
        await clear();
        const file = await dataUrlToFile(image.dataUrl, image.filename);
        await pasteInto(editor, { files: [file] });
        const url = await waitFor(
          () => {
            const m = getText().match(/!\[[^\]]*\]\((https?:[^)\s]+)\)/);
            return m ? m[1] : null;
          },
          { timeout: 60000, interval: 400 }
        );
        if (!url) throw new Error("图片上传超时：" + image.filename);
        urls[image.id] = url;
        report({ stage: "image", current: Object.keys(urls).length, total: payload.images.length });
      }
      report({ stage: "writing" });
      await clear();
      const md = markdownWithUrls(payload.markdown, urls, payload.images);
      await pasteInto(editor, { text: md });
      await sleep(800);

      let saveInfo = { clicked: false };
      const saveBtn = [...document.querySelectorAll("button, span, a")].find(
        (b) => (b.innerText || "").trim() === "保存草稿" && isVisible(b)
      );
      if (saveBtn) {
        report({ stage: "save" });
        const hit = safeClick(saveBtn, { allow: /^保存草稿$/ });
        saveInfo.clicked = hit.ok;
        if (!hit.ok) saveInfo.warning = hit.error;
        else await sleep(2500);
      } else {
        saveInfo.warning = "没找到「保存草稿」按钮";
      }
      if (!saveInfo.clicked) {
        return {
          ok: false,
          error: `内容已填入，但没有点保存：${saveInfo.warning || "没找到保存草稿按钮，已停止（没有点击任何按钮）"}`,
          detail: { images: payload.images.length, saved: false, warning: saveInfo.warning || null }
        };
      }
      return {
        ok: true,
        message: `已填入 CSDN 草稿：${payload.images.length} 张图片已上传${saveInfo.clicked ? "，已点保存草稿" : ""}`,
        detail: { images: payload.images.length, saved: saveInfo.clicked, warning: saveInfo.warning || null }
      };
    },

    /* 博客园：Markdown 编辑器 + 独立图片上传弹窗 */
    async cnblogs(payload, report = sendProgress) {
      if (/signin|login/i.test(location.href)) {
        return { ok: false, error: "博客园还没登录，请先在这个浏览器登录博客园" };
      }
      const titleEl = document.querySelector("#post-title, input[placeholder*='标题'], input[name='title']");
      if (titleEl) {
        setNativeValue(titleEl, payload.title.slice(0, 100));
        titleEl.blur();
        report({ stage: "title" });
      }

      const ta = document.querySelector("#md-editor");
      if (ta) {
        const uploadBtn = () =>
          [...document.querySelectorAll("cnb-md-editor .toolbar li")].find((li) =>
            /上传图片/.test(li.getAttribute("title") || "")
          );
        if (!uploadBtn() && payload.images.length) {
          return { ok: false, error: "博客园工具栏里没找到「上传图片」，可能改版了" };
        }

        const urls = {};
        for (const image of payload.images) {
          report({ stage: "image", current: Object.keys(urls).length, total: payload.images.length });
          setNativeValue(ta, "");
          await sleep(200);
          uploadBtn().click();
          const input = await waitFor(
            () => {
              const modal = [...document.querySelectorAll(".ant-modal-content")].find(isVisible);
              return modal ? modal.querySelector("input[type=file]") : null;
            },
            { timeout: 12000 }
          );
          if (!input) throw new Error("博客园的「插入图片」弹窗没有出现");
          const file = await dataUrlToFile(image.dataUrl, image.filename);
          const dt = new DataTransfer();
          dt.items.add(file);
          input.files = dt.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
          const url = await waitFor(
            () => {
              const m = (ta.value || "").match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)/);
              return m ? m[1] : null;
            },
            { timeout: 60000, interval: 400 }
          );
          if (!url) throw new Error("图片上传超时：" + image.filename);
          urls[image.id] = url;
          report({ stage: "image", current: Object.keys(urls).length, total: payload.images.length });
          LOG("图片已上传", image.filename, "->", url.slice(0, 80));
          const close = [...document.querySelectorAll(".ant-modal-close")].find(isVisible);
          if (close) close.click();
          await sleep(300);
        }

        report({ stage: "writing" });
        setNativeValue(ta, markdownWithUrls(payload.markdown, urls, payload.images));
        await sleep(500);
        report({ stage: "save" });
        const saveInfo = await clickSaveDraft(CNBLOGS_SAVE_TEXTS, CNBLOGS_SAVE_ALLOW);
        return {
          ok: true,
          message: `已填入博客园草稿：${payload.images.length} 张图片已上传${saveInfo.clicked ? "，已点存为草稿" : ""}`,
          detail: { images: payload.images.length, saved: !!saveInfo.clicked, warning: saveInfo.warning || null }
        };
      }

      const cm = document.querySelector(".CodeMirror")?.CodeMirror;
      if (cm) {
        const urls = await uploadImagesViaMarkdown({
          images: payload.images,
          getValue: () => cm.getValue(),
          setValue: (v) => cm.setValue(v),
          pasteTarget: () => document.querySelector(".CodeMirror textarea"),
          extract: (v) => {
            const m = v.match(/!\[[^\]]*\]\((https?:[^)\s]+|\/images\/[^)\s]+)/);
            return m ? m[1] : null;
          }
        });
        cm.setValue(markdownWithUrls(payload.markdown, urls, payload.images));
        const saveInfo = await clickSaveDraft(CNBLOGS_SAVE_TEXTS, CNBLOGS_SAVE_ALLOW);
        return {
          ok: true,
          message: `已填入博客园草稿：${payload.images.length} 张图片已上传`,
          detail: { images: payload.images.length, saved: !!saveInfo.clicked, warning: saveInfo.warning || null }
        };
      }

      return fillRich(
        {
          title: "input[placeholder*='标题'], #post-title",
          body: "[contenteditable='true']",
          saveTexts: CNBLOGS_SAVE_TEXTS,
          saveAllow: CNBLOGS_SAVE_ALLOW
        },
        payload,
        report
      );
    },

    /* 51CTO：自研 am-engine，会把 data: 图片自动转存到 s2.51cto.com */
    async cto51(payload) {
      if (/home\.51cto\.com\/index|login/i.test(location.href)) {
        return { ok: false, error: "51CTO 还没登录，请先在这个浏览器登录 51CTO" };
      }
      const res = await fillRichOneShot(
        {
          title: "input[placeholder*='标题'], input[name='title'], input#title",
          body: "#container[contenteditable='true'], .ProseMirror, [contenteditable='true']",
          clearBefore: true,
          imageTimeout: 150000,
          note: "51CTO 会自动存草稿"
        },
        payload
      );
      res.detail.saved = true;
      return res;
    },

    /* 知乎：Draft.js，段落之间需要空段落隔开 */
    async zhihu(payload) {
      const titleEl = document.querySelector("textarea[placeholder*='请输入标题'], textarea.Input, textarea");
      if (titleEl) {
        setNativeValue(titleEl, payload.title.slice(0, 100));
        titleEl.blur();
      }
      const res = await fillRich(
        {
          title: "textarea[placeholder*='请输入标题'], textarea",
          body: ".public-DraftEditor-content",
          spacer: true,
          saveTexts: []
        },
        payload
      );
      res.message = res.message + "；知乎会自动存草稿";
      res.detail.saved = true;
      return res;
    },

    /* 头条号：ProseMirror */
    async toutiao(payload) {
      const titleEl = document.querySelector("textarea[placeholder*='请输入文章标题'], textarea");
      if (titleEl) {
        setNativeValue(titleEl, payload.title.slice(0, 30));
        titleEl.blur();
      }
      const res = await fillRich(
        {
          title: "textarea[placeholder*='请输入文章标题']",
          body: ".syl-editor .ProseMirror, .ProseMirror",
          imageTimeout: 70000,
          saveTexts: []
        },
        payload
      );
      res.message = res.message + "；头条号会自动存草稿";
      res.detail.saved = true;
      return res;
    },

    /* 什么值得买：ProseMirror */
    async smzdm(payload) {
      if (/\/tougao\/?$/.test(location.pathname)) {
        const know = findClickable(["我知道了", "知道了"]);
        if (know) {
          know.click();
          await sleep(800);
        }
        // 入口本身就是一个指向草稿编辑器的链接，直接读出地址跳过去，避免跳转把回执弄丢
        const link = document.querySelector("a.release-new[href*='/edit/']");
        if (link) return { navigate: new URL(link.getAttribute("href"), location.origin).href };
        // 唯一的例外：投稿页的「发布新文章」只是打开空白编辑器的入口，不会发出任何内容。
        // 照样走 safeClick（危险词里单独放行「发布」），并记进回执、标注「仅打开编辑器」
        const btn = findClickable(["发布新文章", "写篇文章"], { allowDanger: [/^发布新文章$/] });
        if (!btn) return { ok: false, error: "没找到「发布新文章」入口" };
        const hit = safeClick(btn, {
          allow: /^(发布新文章|写篇文章)$/,
          deny: /发表|群发|提交|发送|分享/,
          note: "仅打开编辑器",
          delay: 400
        });
        if (!hit.ok) return { ok: false, error: hit.error };
        return { pendingNavigation: true, waitMs: 3000 };
      }
      if (/\/edit\//.test(location.pathname)) {
        const res = await fillRich(
          {
            title: ".article-title, textarea[placeholder*='请输入文章标题']",
            body: ".ProseMirror",
            clearBefore: true,
            saveTexts: []
          },
          payload
        );
        res.message = res.message + "；什么值得买会自动存草稿";
        res.detail.saved = true;
        return res;
      }
      return { ok: false, error: "不在什么值得买的投稿页面" };
    },

    /* ------------------------------------------------------------------ */
    /* 图文：公众号「图片消息 / 贴图」                                       */
    /* ------------------------------------------------------------------ */
    async wechat_photo(payload, report = sendProgress) {
      // 贴图编辑器用 createType=8 区分于普通图文（type=77 但不带 createType）
      if (!/createType=8/.test(location.search)) {
        const token =
          new URLSearchParams(location.search).get("token") ||
          (window.wx && window.wx.commonData && window.wx.commonData.data && window.wx.commonData.data.t) ||
          (window.wx && window.wx.commonData && window.wx.commonData.t);
        if (!token) {
          return { ok: false, error: "没拿到公众号 token，请确认这个浏览器里已经登录公众号后台" };
        }
        return {
          navigate: `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&createType=8&token=${token}&lang=zh_CN`
        };
      }

      const images = payload.images || [];

      // 标题（选填，上限 64 字）
      const titleEl = await waitFor(() => document.querySelector("#title"), { timeout: 20000 });
      if (!titleEl) throw new Error("贴图编辑器没有加载出来");
      if (payload.title) {
        setNativeValue(titleEl, String(payload.title).slice(0, 64));
        titleEl.blur();
        report({ stage: "title" });
        await sleep(400);
      }

      // 图片：交给公众号自己的上传器，一次把文件塞进去
      const countUploaded = () =>
        document.querySelectorAll(".image-selector__bottom-list .weui-desktop-drag-list__item").length;

      if (images.length && countUploaded() < images.length) {
        const input =
          document.querySelector(".image-selector .webuploader-container input[type=file]") ||
          document.querySelector(".image-selector input[type=file]");
        if (!input) throw new Error("没找到贴图的图片上传入口，页面可能改版了");
        report({ stage: "image", current: 0, total: images.length });
        const files = await dataUrlsToFiles(images);
        setFiles(input, files);
        const done = await waitFor(() => countUploaded() >= images.length, { timeout: 240000, interval: 800 });
        if (!done) throw new Error(`图片上传超时：只传上去 ${countUploaded()} / ${images.length} 张`);
      }
      report({ stage: "image", current: images.length, total: images.length });
      await sleep(1200);

      // 描述（1000 字以内）
      const descEditor = [...document.querySelectorAll(".share-text__input [contenteditable=true], .share-text__input .ProseMirror")].find(
        isVisible
      );
      if (descEditor && payload.body) {
        report({ stage: "text" });
        descEditor.focus({ preventScroll: true });
        if ((descEditor.innerText || "").trim()) {
          document.execCommand("selectAll");
          document.execCommand("delete");
          await sleep(200);
        }
        caretToEnd(descEditor);
        await sleep(120);
        await pasteInto(descEditor, { html: textToHtml(payload.body), text: payload.body });
        await sleep(700);
      }

      // 保存为草稿：按钮文案必须带「保存」，否则宁可不点
      const saveBtn = document.querySelector("#js_submit");
      let saved = false;
      let warning = null;
      let saveBlocked = false;
      if (saveBtn) {
        report({ stage: "save" });
        const hit = safeClick(saveBtn, { allow: /保存|存草稿|存为草稿/ });
        if (!hit.ok) {
          warning = hit.error;
          saveBlocked = true;
        } else {
          await sleep(4000);
          const dialog = [...document.querySelectorAll(".weui-desktop-dialog, .weui-desktop-modal, [class*=dialog]")]
            .filter(isVisible)
            .find((m) => /保存|封面|确认|失败|错误/.test(m.innerText || ""));
          if (dialog) {
            const text = (dialog.innerText || "").replace(/\s+/g, " ").slice(0, 140);
            dismissDialog(dialog);
            warning = "保存时出现提示：" + text;
          } else {
            saved = true;
          }
        }
      } else {
        warning = "没找到「保存为草稿」按钮";
        saveBlocked = true;
      }

      if (saveBlocked) {
        return {
          ok: false,
          error: `内容已填入，但没有点保存：${warning || "没找到保存草稿按钮，已停止（没有点击任何按钮）"}`,
          detail: { images: images.length, saved: false, warning }
        };
      }

      return {
        ok: true,
        message: `已填入公众号贴图：${images.length} 张图片${payload.body ? "、描述" : ""}${saved ? "，已保存草稿" : ""}`,
        detail: { images: images.length, saved, warning }
      };
    },

    /* ------------------------------------------------------------------ */
    /* 图文：小红书                                                         */
    /* ------------------------------------------------------------------ */
    async xhs(payload, report = sendProgress) {
      const images = payload.images || [];

      // 1) 切到「上传图文」标签（图文和视频的上传框是同一个 input，靠 accept 区分）
      //    页面刚打开时 Vue 可能还没挂上事件，所以这里反复点几次，直到出现图文的上传框
      const findImageInput = () => document.querySelector('input.upload-input[accept*=".png"]');
      const clickImageTab = () => {
        const tab = [...document.querySelectorAll(".creator-tab")].find((t) => /上传图文/.test(t.innerText || ""));
        if (!tab) return false;
        tab.click();
        const inner = tab.querySelector(".title");
        if (inner) inner.click();
        return true;
      };

      if (!findImageInput()) {
        const ready = await waitFor(
          () => {
            if (findImageInput()) return true;
            clickImageTab();
            return null;
          },
          { timeout: 30000, interval: 1200 }
        );
        if (!ready) return { ok: false, error: "小红书的「上传图文」入口没有出现，页面可能改版了" };
      }
      const input = findImageInput();
      if (!input) return { ok: false, error: "小红书的图片上传框没有出现，页面可能改版了" };
      await sleep(600);

      const guide = findClickable(["我知道了"]);
      if (guide) {
        guide.click();
        await sleep(500);
      }

      // 2) 图片
      const uploaded = () => {
        const status = document.querySelector(".img-list .title-area .status");
        const m = status ? (status.innerText || "").match(/(\d+)\s*\/\s*(\d+)/) : null;
        return m ? Number(m[1]) : 0;
      };

      if (images.length && uploaded() < images.length) {
        report({ stage: "image", current: 0, total: images.length });
        const files = await dataUrlsToFiles(images);
        const feed = () => setFiles(findImageInput() || input, files);

        feed();
        let done = await waitFor(() => uploaded() >= images.length, { timeout: 20000, interval: 1000 });
        // 20 秒一张都没动，多半是上传组件还没接上事件，再喂一次文件
        if (!done && uploaded() === 0) {
          LOG("小红书上传没有反应，重试一次");
          feed();
        }
        if (!done) {
          done = await waitFor(() => uploaded() >= images.length, { timeout: 260000, interval: 1000 });
        }
        if (!done) throw new Error(`图片上传超时：只传上去 ${uploaded()} / ${images.length} 张`);
      }
      report({ stage: "image", current: images.length, total: images.length });
      await sleep(1000);

      // 3) 标题（小红书上限 20 字）
      const titleEl = await waitFor(() => document.querySelector('input.d-text[placeholder*="填写标题"]'), {
        timeout: 20000
      });
      if (titleEl && payload.title) {
        report({ stage: "title" });
        titleEl.focus();
        setNativeValue(titleEl, String(payload.title).slice(0, 20));
        titleEl.blur();
        await sleep(400);
      }

      // 4) 正文（上限 1000 字）+ 话题
      const bodyEl = await waitFor(() => document.querySelector(".tiptap.ProseMirror"), { timeout: 20000 });
      if (!bodyEl) throw new Error("小红书正文编辑器没有加载出来");
      const { parts, total: topicTotal } = splitTopics(payload.body || "");
      const failedTopics = [];
      let topicDone = 0;
      if (payload.body) {
        report({ stage: "text" });
        if (!parts) {
          bodyEl.focus({ preventScroll: true });
          await sleep(150);
          await pasteInto(bodyEl, { html: textToHtml(payload.body), text: payload.body });
          await sleep(900);
        } else {
          // 正文里带了 #话题：文字和话题按原顺序交替写进去
          for (const part of parts) {
            if (part.type === "text") {
              await xhsInsertText(bodyEl, part.text);
              continue;
            }
            report({ stage: "topic", current: topicDone + failedTopics.length, total: topicTotal });
            const res = await xhsInsertTopic(bodyEl, part.tag);
            if (res.ok) topicDone += 1;
            else failedTopics.push(part.tag);
            report({ stage: "topic", current: topicDone + failedTopics.length, total: topicTotal });
            await sleep(400);
          }
        }
      }

      // 5) 小红书没有「保存草稿」按钮：编辑过程中会自动存进本地草稿箱。
      //    这里只等它把自动保存跑完，不主动跳走——跳转会让它再存一份重复草稿。
      report({ stage: "save" });
      await sleep(6000);

      return {
        ok: true,
        message:
          `已填入小红书图文：${images.length} 张图片${payload.title ? "、标题" : ""}${payload.body ? "、正文" : ""}` +
          (topicTotal ? `、${topicDone}/${topicTotal} 个话题` : "") +
          (failedTopics.length ? `（${failedTopics.map((t) => "#" + t).join(" ")} 没匹配到话题，留作普通文字）` : "") +
          "；草稿已自动存进草稿箱",
        detail: { images: images.length, saved: true, topics: topicDone, failedTopics }
      };
    },

    /* ------------------------------------------------------------------ */
    /* 长文：小红书写长文                                                   */
    /* ------------------------------------------------------------------ */
    async xhs_article(payload, report = sendProgress) {
      const bodyEl = await ensureXhsArticleEditor(report);
      const getImg = imageLookup(payload);
      const images = payload.images || [];

      // 标题：上限 64 字，超过的截掉
      const titleEl = await waitFor(() => document.querySelector('textarea[placeholder="输入标题"]'), {
        timeout: 20000
      });
      if (titleEl && payload.title) {
        report({ stage: "title" });
        setNativeValue(titleEl, String(payload.title).slice(0, 64));
        titleEl.blur();
        await sleep(400);
      }

      const htmlSegs = payload.segments.filter((s) => s.type === "html");
      let htmlIdx = 0;
      let imgIdx = 0;
      const failedImages = [];

      for (const seg of payload.segments) {
        if (seg.type === "html") {
          htmlIdx += 1;
          report({ stage: "text", current: htmlIdx, total: htmlSegs.length });
          await xhsArticlePaste(bodyEl, { html: seg.html, text: seg.text || htmlToText(seg.html) });
          await sleep(650);
          continue;
        }

        const image = getImg(seg);
        if (!image || !image.dataUrl) continue;
        report({ stage: "image", current: imgIdx, total: images.length });
        try {
          await xhsArticleImage(bodyEl, image, report, imgIdx, images.length);
        } catch (e) {
          failedImages.push(image.filename || `第 ${imgIdx + 1} 张`);
          LOG("图片没传上去", image.filename, e);
        }
        imgIdx += 1;
        await sleep(400);
      }

      // 保存：点「暂存离开」让它把草稿落盘再退出编辑器；找不到就等自动保存
      let saved = false;
      report({ stage: "save" });
      const saveBtn = [...document.querySelectorAll("button")].find(
        (b) => (b.innerText || "").trim() === "暂存离开" && isVisible(b)
      );
      let clickedSave = false;
      if (saveBtn && safeClick(saveBtn, { allow: /^暂存离开$/ }).ok) {
        clickedSave = true;
        saved = !!(await waitFor(() => /保存成功/.test(document.body.innerText), { timeout: 20000, interval: 500 }));
      }
      if (!saved) await sleep(6000);

      return {
        ok: true,
        message:
          `已填入小红书写长文：${htmlSegs.length} 段文字、${imgIdx} 张图片` +
          (failedImages.length ? `（${failedImages.join("、")} 没传上去）` : "") +
          (saved ? "，已暂存到草稿箱" : "；草稿靠编辑器自动保存"),
        // 没点到「暂存离开」时靠编辑器自动保存
        autoSaved: !clickedSave,
        detail: { images: imgIdx, saved, failedImages }
      };
    },

    /* ------------------------------------------------------------------ */
    /* 图文：Instagram                                                      */
    /* ------------------------------------------------------------------ */

    /**
     * Instagram 网页版没有草稿箱：实测退出创建流程时只给「放弃帖子 / 取消」，
     * 没有「保存草稿」。所以这里只把图片和配文填到「分享」前一步，绝不点分享。
     */
    async instagram(payload, report = sendProgress) {
      const all = payload.images || [];
      const images = all.slice(0, 10);
      if (!images.length) return { ok: false, error: "Instagram 至少要有一张图片" };
      report({ stage: "open" });

      const openBtn = await waitFor(
        () => {
          const svg = [...document.querySelectorAll("svg[aria-label]")].find((s) =>
            /^(新帖子|New post|创建|Create)$/.test(s.getAttribute("aria-label") || "")
          );
          return svg && svg.closest('a, button, div[role="button"]');
        },
        { timeout: 25000, interval: 600 }
      );
      if (!openBtn) return { ok: false, error: "没找到「新帖子」入口，可能这个浏览器里没登录 Instagram" };
      openBtn.click();

      const fileInput = await waitFor(
        () => [...document.querySelectorAll('input[type="file"]')].find((i) => /image|video/.test(i.accept || "")),
        { timeout: 20000, interval: 400 }
      );
      if (!fileInput) return { ok: false, error: "创建窗口没出现图片上传入口，页面可能改版了" };

      report({ stage: "image", current: 0, total: images.length });
      setFiles(fileInput, await dataUrlsToFiles(images));

      const captionBox = () =>
        [...document.querySelectorAll('[role="dialog"] [contenteditable="true"], [role="dialog"] textarea')].find(
          (el) =>
            isVisible(el) &&
            /配文|描述|caption/i.test(
              (el.getAttribute("aria-label") || "") + (el.getAttribute("aria-placeholder") || "")
            )
        );
      const nextBtn = () =>
        [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] [role="button"]')].find(
          (b) => /^(继续|Next)$/.test((b.innerText || "").trim()) && isVisible(b)
        );

      // 上传 →「裁剪」→「编辑」→ 配文页，一路只点「继续」
      const arrived = await waitFor(
        () => {
          if (captionBox()) return true;
          const btn = nextBtn();
          if (btn) btn.click();
          return null;
        },
        { timeout: 180000, interval: 1600 }
      );
      if (!arrived) return { ok: false, error: "走不到配文页，图片可能还在上传或被平台拦下了" };

      let cut = 0;
      const text = composeText(payload);
      if (text) {
        const clipped = clipText(text, 2200);
        cut = clipped.cut;
        report({ stage: "text" });
        await typeIntoRich(captionBox(), clipped.text);
        await sleep(600);
      }

      report({ stage: "save" });
      return {
        ok: true,
        message:
          `Instagram 已填好 ${images.length} 张图${text ? "、配文" : ""}，停在「分享」前一步` +
          (all.length > images.length ? `（一次最多 10 张，其余 ${all.length - images.length} 张没放）` : "") +
          (cut ? `（配文超 2200 字，截掉 ${cut} 字）` : "") +
          "——网页版没有草稿箱，请确认后自己点分享",
        detail: { images: images.length, waiting: true, cut }
      };
    },

    /* ------------------------------------------------------------------ */
    /* 图文：X（Twitter）                                                   */
    /* ------------------------------------------------------------------ */

    /**
     * X 的草稿存在浏览器本地：关掉发帖框时会问「保存 / 放弃」，
     * 选保存就进 Unsent posts → Drafts。这里点关闭再点保存，绝不点发帖。
     */
    async x(payload, report = sendProgress) {
      const all = payload.images || [];
      const images = all.slice(0, 4);
      const { text, cut } = clipText(composeText(payload), 280);
      if (!text) return { ok: false, error: "X 至少要有一段文字才能存成草稿" };

      const box = await waitFor(() => document.querySelector('[data-testid="tweetTextarea_0"]'), {
        timeout: 30000,
        interval: 600
      });
      if (!box) return { ok: false, error: "没找到发帖框，可能这个浏览器里没登录 X" };

      report({ stage: "text" });
      const typed = await typeIntoRich(box, text);
      await sleep(600);
      if (!typed) return { ok: false, error: "文字没写进发帖框，X 的编辑器可能改版了" };

      const failedImages = [];
      if (images.length) {
        report({ stage: "image", current: 0, total: images.length });
        const fileInput = await waitFor(() => document.querySelector('[data-testid="fileInput"]'), {
          timeout: 15000,
          interval: 500
        });
        if (fileInput) {
          const files = await dataUrlsToFiles(images);
          for (let i = 0; i < files.length; i++) {
            setFiles(fileInput, [files[i]]);
            report({ stage: "image", current: i + 1, total: images.length });
            await sleep(1500);
          }
          // 等缩略图全都出来再存草稿，否则草稿可能只有文字
          // （预览图一直是本地 blob:，别想用 pbs.twimg.com 判断"传完了"）
          await waitFor(
            () =>
              document.querySelectorAll('[data-testid="attachments"] img').length >=
              Math.min(images.length, 4),
            { timeout: 120000, interval: 900 }
          ).catch(() => null);
        } else {
          failedImages.push(`全部 ${images.length} 张（没找到上传入口）`);
        }
      }

      // 保存草稿：点关闭 → 确认框里点「保存」
      report({ stage: "save" });
      const closeBtn =
        document.querySelector('[data-testid="app-bar-close"]') ||
        [...document.querySelectorAll('[role="button"], button')].find(
          (b) => /^(关闭|Close)$/.test(b.getAttribute("aria-label") || "") && isVisible(b)
        );
      if (!closeBtn) {
        return {
          ok: false,
          error: "文字和图片已填好，但没找到关闭按钮，没能存成草稿。请手动点关闭并选「保存草稿」",
          detail: { images: images.length, saved: false, warning: "没找到关闭按钮" }
        };
      }

      // 关闭按钮是图标，文案取 aria-label（关闭 / Close）
      const closed = safeClick(closeBtn, { allow: /^(关闭|close)$/i });
      if (!closed.ok) {
        return {
          ok: false,
          error: `文字和图片已填好，但关闭按钮对不上，没能存成草稿：${closed.error}`,
          detail: { images: images.length, saved: false, warning: closed.error }
        };
      }
      const saveBtn = await waitFor(
        () => {
          const t = [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] [role="button"]')].find(
            (b) => /^(保存|Save)$/.test((b.innerText || "").trim()) && isVisible(b)
          );
          return t || document.querySelector('[data-testid="confirmationSheetConfirm"]');
        },
        { timeout: 10000, interval: 400 }
      ).catch(() => null);

      let saved = false;
      let warning = null;
      if (saveBtn) {
        // 确认框里是 Save / 保存（confirmationSheetConfirm）；旁边的 Discard 绝不点
        const hit = safeClick(saveBtn, { allow: /^(保存|save|保存草稿|save draft)$/i });
        if (hit.ok) {
          saved = true;
          await sleep(1500);
        } else {
          warning = hit.error;
        }
      } else {
        warning = "点了关闭但没找到「保存」按钮，内容可能已经没了";
      }

      if (!saved) {
        return {
          ok: false,
          error: `文字和图片已填入 X，但没有点成保存：${warning || "没找到「保存」按钮"}`,
          detail: { images: images.length, saved: false, cut, failedImages, warning }
        };
      }

      return {
        ok: true,
        message:
          `已填入 X：文字${images.length ? ` + ${images.length} 张图` : ""}` +
          "，已存进草稿（Unsent posts → Drafts）" +
          (all.length > images.length ? `；X 一条最多 4 张图，其余 ${all.length - images.length} 张没放` : "") +
          (cut ? `；原文超 280 字，截掉 ${cut} 字` : "") +
          (failedImages.length ? `；${failedImages.join("、")} 没传上去` : ""),
        detail: { images: images.length, saved, cut, failedImages, warning }
      };
    },

    /* ------------------------------------------------------------------ */
    /* 图文：Facebook                                                       */
    /* ------------------------------------------------------------------ */

    /**
     * Facebook 个人主页的发帖框：填好内容和图片后，只有在它自己给出
     * 「保存草稿」时才点；找不到就停在发布前，绝不动「发布」。
     */
    async facebook(payload, report = sendProgress) {
      const images = (payload.images || []).slice(0, 10);
      const text = composeText(payload);
      report({ stage: "open" });

      // 首页留着一条未完成草稿时，顶部不是「分享你的新鲜事」输入框，而是草稿内容卡片。
      // FB 只留一条草稿，硬往里推会盖掉用户原来的内容，所以先认出来、直接说清楚。
      // 注意：空状态和草稿状态的容器都叫「创建帖子」，只能靠那句提示语区分。
      const draftCard = () =>
        [...document.querySelectorAll('[role="region"]')].find((r) => {
          if (!isVisible(r) || r.getAttribute("aria-label") !== "创建帖子") return false;
          return !/分享你的新鲜事|有什么新鲜事|写点什么|What's on your mind/i.test(r.innerText || "");
        });
      await sleep(1500);
      if (draftCard()) {
        return {
          ok: false,
          error: "Facebook 里已经有一条未完成的草稿，先把那条发出去或删掉再推（FB 只存一条草稿）"
        };
      }

      const trigger = await waitFor(
        () => {
          const nodes = [...document.querySelectorAll('[role="button"], button, div[tabindex]')];
          return nodes.find(
            (n) =>
              isVisible(n) &&
              // 中文文案换过好几轮：「分享你的新鲜事吧」「有什么新鲜事」「你在想什么」都算
              /写点什么|新鲜事|分享你的想法|你在想什么|在想什么|发帖|What's on your mind|Create post|Write something/i.test(
                (n.getAttribute("aria-label") || "") + " " + (n.innerText || "")
              )
          );
        },
        { timeout: 30000, interval: 800 }
      );
      if (!trigger) {
        if (draftCard()) {
          return {
            ok: false,
            error: "Facebook 里已经有一条未完成的草稿，先把那条发出去或删掉再推（FB 只存一条草稿）"
          };
        }
        return { ok: false, error: "没找到发帖入口，可能这个浏览器里没登录 Facebook" };
      }
      trigger.click();

      const dialog = () => [...document.querySelectorAll('[role="dialog"]')].find(isVisible);
      const box = await waitFor(
        () => {
          const dlg = dialog();
          if (!dlg) return null;
          const cands = [...dlg.querySelectorAll('[contenteditable="true"], textarea')].filter(isVisible);
          return (
            cands.find((el) =>
              /写点什么|新鲜事|想法|What's on your mind|Write something|description/i.test(
                el.getAttribute("aria-label") || ""
              )
            ) ||
            cands[0] ||
            null
          );
        },
        { timeout: 20000, interval: 500 }
      );
      if (!box) return { ok: false, error: "发帖对话框没有出现输入框，页面可能改版了" };

      if (text) {
        report({ stage: "text" });
        await typeIntoRich(box, text);
        await sleep(700);
      }

      const failedImages = [];
      if (images.length) {
        report({ stage: "image", current: 0, total: images.length });
        const fileInput = await waitFor(
          () => {
            const dlg = dialog() || document;
            return [...dlg.querySelectorAll('input[type="file"]')].find((i) => /image|video|\*/i.test(i.accept || ""));
          },
          { timeout: 15000, interval: 500 }
        );
        if (fileInput) {
          setFiles(fileInput, await dataUrlsToFiles(images));
          await waitFor(() => (dialog() || document).querySelectorAll('[role="dialog"] img').length >= 1, {
            timeout: 120000,
            interval: 1000
          }).catch(() => null);
        } else {
          failedImages.push(`全部 ${images.length} 张（没找到上传入口）`);
        }
      }

      // 存草稿。FB 的「存为草稿」不在编辑器里，而在点关闭之后的确认框上
      // （「将帖子存为草稿？… 存为草稿 / 删除草稿」）。当场没有「保存草稿」时才走这条路。
      // 注意：「删除草稿」= 丢弃，任何情况下都不点。
      report({ stage: "save" });
      let saved = false;
      let warning = null;
      const FB_SAVE_ALLOW = /^(保存草稿|存为草稿|save draft|save as draft)$/i;
      const draftBtn = findClickable(["保存草稿", "Save draft"], { root: dialog() || document });
      const direct = draftBtn ? safeClick(draftBtn, { allow: FB_SAVE_ALLOW }) : null;
      if (direct && direct.ok) {
        saved = true;
        await sleep(1500);
      } else if (direct) {
        warning = direct.error;
      } else {
        const closeBtn = [...(dialog() || document).querySelectorAll('[role="button"], button')].find(
          (b) =>
            isVisible(b) &&
            /关闭编辑工具对话框|关闭发帖框|Close composer/i.test(b.getAttribute("aria-label") || "")
        );
        const closed = closeBtn ? safeClick(closeBtn, { allow: /关闭|close/i }) : null;
        if (closed && closed.ok) {
          const sheetSave = await waitFor(
            () => findClickable(["存为草稿", "保存草稿", "Save as draft", "Save draft"]),
            { timeout: 8000, interval: 400 }
          ).catch(() => null);
          const hit = sheetSave ? safeClick(sheetSave, { allow: FB_SAVE_ALLOW }) : null;
          if (hit && hit.ok) {
            saved = true;
            await sleep(1500);
          } else {
            // 没给「存为草稿」就把确认框收回去，别把写好的内容弄丢（「删除草稿」任何情况下都不点）
            const back = findClickable(["关闭", "取消", "Cancel", "Close"]);
            if (back) safeClick(back, { allow: CANCEL_ALLOW });
            warning = (hit && hit.error) || "关闭后没出现「存为草稿」，已退回编辑框";
          }
        } else {
          warning = (closed && closed.error) || "没找到关闭按钮，停在编辑框里";
        }
      }

      return {
        ok: true,
        message:
          `Facebook 已填好${text ? "文字" : ""}${images.length ? `${text ? " + " : ""}${images.length} 张图` : ""}` +
          (saved ? "，已存进草稿（首页「创建帖子」框里能继续编辑）" : "，停在「发布」前一步，请确认后自己发"),
        detail: { images: images.length, saved, failedImages, waiting: !saved, warning }
      };
    }
  };

  /* ------------------------------------------------------------------ */
  /* 消息入口                                                            */
  /* ------------------------------------------------------------------ */

  window.addEventListener("message", async (ev) => {
    if (ev.source !== window) return;
    const data = ev.data;
    if (!data || data.source !== SRC_BRIDGE || !data.id) return;

    // 每个结果都带上点击回执和适配器版本（ADAPTER_VERSION 只在主世界里，扩展页读不到）。
    // clicked：本次实际点过的保存类按钮；没点任何按钮且平台自己存了草稿时 autoSaved=true。
    // 中间态（navigate / pendingNavigation）也带，后台会把几次的 clicked 拼起来。
    const reply = (raw) => {
      const result = raw && typeof raw === "object" ? raw : { ok: false, error: "适配器没有返回结果" };
      result.clicked = clickLog.slice();
      if (typeof result.autoSaved !== "boolean") {
        result.autoSaved = !!(result.ok && !result.clicked.length && result.detail && result.detail.saved);
      }
      result.adapterVersion = ADAPTER_VERSION;
      window.postMessage({ source: SRC_PAGE, id: data.id, result }, "*");
    };
    clickLog = [];

    const adapter = adapters[data.platformId];
    if (!adapter) {
      reply({ ok: false, error: "没有这个平台的适配器：" + data.platformId });
      return;
    }
    try {
      LOG("开始处理", data.platformId);
      currentJobId = data.id;
      currentPlatform = data.platformId;
      const result = await adapter(data.payload || {}, sendProgress);
      LOG("处理完成", data.platformId, result);
      reply(result);
    } catch (e) {
      LOG("处理失败", data.platformId, e);
      reply({ ok: false, error: String((e && e.message) || e) });
    } finally {
      currentJobId = null;
      currentPlatform = null;
    }
  });

  LOG("适配器已就绪：" + location.hostname);
})();
