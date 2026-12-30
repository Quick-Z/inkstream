/**
 * 墨川 — 页面适配器（主世界）
 *
 * 设计原则：
 * 1. 只用「粘贴」这一条最贴近真人的路径：先粘 HTML 段落，再逐张粘图片文件，
 *    让平台自己的上传器把图片传进它的图床。这样草稿里的图片一定是平台自己的地址。
 * 2. 顺序粘贴依赖编辑器把光标停在刚插入内容的末尾，所以每步之前都把光标推到末尾。
 * 3. 默认不点任何带「发布 / 发表 / 群发 / 提交」字样的按钮。所有保存类点击都走 safeClick：
 *    先读按钮文案，命中保存白名单且不含危险词才点，点过的文案随结果带回（clicked 回执）。
 *    什么值得买的「发布新文章」只打开编辑器。显式开启自动发布后，发布按钮另走 publishClick。
 */
(() => {
  // 商店版和开发版共用网页主世界。旧版会拦截探测和上膛事件，且会对不属于自己的请求回复 unarmed。
  // 协议 4 必须隔离整条通道，包括取消和进度。同步更新 bridge.js、msg-guard.js 和后台。
  const SRC_BRIDGE = "inkstream-run-v4";
  const SRC_PAGE = "inkstream-result-v4";
  const ADAPTER_VERSION = 40;
  const PROBE_EVENT = "inkstream:adapter-probe-v4";
  const ARM_EVENT = "inkstream:adapter-arm-v4";

  // S6：幂等不再靠 window 上可写的「已加载」标记（页面能抢先写、能零成本识别）。
  // 改成私有探测事件：已有实例在捕获阶段回版本号并拦下事件，之后挂上的页面监听收不到
  {
    const probe = {};
    try {
      window.dispatchEvent(new CustomEvent(PROBE_EVENT, { detail: probe }));
    } catch (e) {
      /* ignore */
    }
    if (probe.version) return;
  }

  // 调试 / ego 验证用：保留 __inkstreamAdapterLoaded / __inkstreamAdapterVersion，但不可枚举、只读，
  // Object.keys、for…in 扫不到；逻辑上不再依赖它们（页面改写它们拦不住加载，也冒充不了适配器）。
  // 不用全局也能读版本：派发 PROBE_EVENT（detail 传一个空对象），detail.version 就是版本号
  [
    ["__inkstreamAdapterLoaded", true],
    ["__inkstreamAdapterVersion", ADAPTER_VERSION]
  ].forEach(([key, value]) => {
    try {
      Object.defineProperty(window, key, { value, enumerable: false, writable: false, configurable: true });
    } catch (e) {
      /* 页面抢先定义成不可改的也没关系，只影响调试 */
    }
  });
  const LOG = (...args) => console.log("[墨川]", ...args);
  // 先把原生 postMessage 拿在手里：之后页面再改写 window.postMessage，也截不到、改不了回包
  const postToWindow = window.postMessage.bind(window);

  // 一次性密钥：后台每发一轮 run 之前，用 chrome.scripting.executeScript(world: MAIN) 派发 ARM_EVENT，
  // detail 里带 { req, reply } 两段随机串（不经过 postMessage）。req 用来认请求、用一次就作废；
  // reply 写进回包，bridge 只收密钥对得上的回包，页面伪造的回执一律丢掉。
  let armed = null;
  window.addEventListener(
    PROBE_EVENT,
    (ev) => {
      ev.stopImmediatePropagation();
      const d = ev.detail;
      if (d && typeof d === "object") d.version = ADAPTER_VERSION;
    },
    true
  );
  window.addEventListener(
    ARM_EVENT,
    (ev) => {
      ev.stopImmediatePropagation();
      const d = ev.detail;
      if (!d || typeof d !== "object") return;
      const req = typeof d.req === "string" ? d.req : "";
      const reply = typeof d.reply === "string" ? d.reply : "";
      d.req = "";
      d.reply = "";
      if (req.length < 16 || reply.length < 16) return;
      armed = { req, reply };
      d.ok = true;
      d.version = ADAPTER_VERSION;
    },
    true
  );

  // 当前任务标识，用来把进度事件送回扩展
  let currentJobId = null;
  let currentPlatform = null;
  function sendProgress(info) {
    if (!currentJobId) return;
    try {
      postToWindow(
        { source: "inkstream-progress-v4", id: currentJobId, platformId: currentPlatform, info },
        "*"
      );
    } catch (e) {
      /* ignore */
    }
  }

  // R8：后台取消任务或 bridge 超时后会发 inkstream:abort，这里置位。
  // 置位后 sleep / waitFor 立刻抛错让流程停下，safeClick 一律不点；每次新任务开始时清掉
  let aborted = false;
  let abortReason = "";
  const SRC_ABORT = "inkstream-abort-v4";
  function abortError() {
    const e = new Error(`已停止（${abortReason || "任务已取消"}）：墨川已停手，之后不会再点任何按钮`);
    e.inkstreamAborted = true;
    return e;
  }
  function checkAborted() {
    if (aborted) throw abortError();
  }

  const sleep = (ms) =>
    new Promise((resolve, reject) => {
      if (aborted) return reject(abortError());
      setTimeout(() => (aborted ? reject(abortError()) : resolve()), ms);
    });

  async function waitFor(fn, { timeout = 25000, interval = 250 } = {}) {
    const deadline = Date.now() + timeout;
    let lastErr = null;
    while (Date.now() < deadline) {
      checkAborted();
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

  /**
   * 和 waitFor 一样轮询一个值，但「平台已经明确报错」时能立刻收手。
   * 图片上传必须这样：思否上传失败会弹「操作失败，请检查网络后，重新尝试」，
   * 编辑器里的 `![上传中...]()` 却一直挂着——光靠超时要白等满 60 秒才重试。
   * @returns {Promise<{value: any, stopped: boolean}>}
   */
  async function pollUpload(fn, { timeout = 60000, interval = 400, stopWhen } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      checkAborted();
      const v = fn();
      if (v) return { value: v, stopped: false };
      if (typeof stopWhen === "function" && stopWhen()) return { value: null, stopped: true };
      await sleep(interval);
    }
    return { value: null, stopped: false };
  }

  /** 字数（去掉空白后的字符数）：成功文案里说「约 1.5 万字」比「2 段文字」有用得多 */
  function charCount(text) {
    return String(text || "").replace(/\s+/g, "").length;
  }

  function sizeWords(n) {
    const v = Number(n) || 0;
    if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, "")} 万字`;
    return `${v} 字`;
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none";
  }

  /** Reddit 把标题框 / 保存按钮放进自定义元素的 shadow root，普通 querySelector 看不到 */
  function deepAll(root, selector, out = []) {
    if (!root || !root.querySelectorAll) return out;
    try {
      root.querySelectorAll(selector).forEach((el) => out.push(el));
    } catch (e) {
      /* 选择器不合法就算了 */
    }
    try {
      root.querySelectorAll("*").forEach((el) => {
        if (el.shadowRoot) deepAll(el.shadowRoot, selector, out);
      });
    } catch (e) {
      /* 页面太大 / 被改写：能拿到多少算多少 */
    }
    return out;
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

  async function coverFile(payload) {
    if (!payload.cover?.dataUrl) return null;
    return dataUrlToFile(payload.cover.dataUrl, payload.cover.filename || "article-cover.png");
  }

  async function uploadJuejinCover(payload, report) {
    const file = await coverFile(payload);
    if (!file) return true;
    const publish = [...document.querySelectorAll("button")].find((b) => isVisible(b) && /^(发布|发布文章)$/.test((b.innerText || "").trim()));
    if (publish) safeClick(publish, { allow: /^(发布|发布文章)$/, deny: null, note: "打开掘金发布设置" });
    const input = await waitFor(() => document.querySelector('.coverselector_container input[type="file"]'), { timeout: 8000 });
    if (!input) throw new Error("掘金发布设置里没有找到文章封面上传框");
    setFiles(input, [file]);
    await waitFor(() => [...document.querySelectorAll(".coverselector_container img")].some((img) => /^https?:/i.test(img.src)), { timeout: 60000, interval: 400 });
    report({ stage: "cover" });
    return true;
  }

  async function uploadSegmentfaultCover(payload, report) {
    const file = await coverFile(payload);
    if (!file) return true;
    const input = document.querySelector('label.cover-set input[type="file"]');
    if (!input) throw new Error("思否编辑器没有找到封面上传框");
    setFiles(input, [file]);
    await waitFor(() => !!document.querySelector(".cover-del"), { timeout: 60000, interval: 400 });
    report({ stage: "cover" });
    return true;
  }

  async function uploadZhihuCover(payload, report) {
    const file = await coverFile(payload);
    if (!file) return true;
    const open = [...document.querySelectorAll("button")].find((b) => isVisible(b) && (b.innerText || "").trim() === "发布设置");
    if (open && !document.querySelector("input.UploadPicture-input")) safeClick(open, { allow: /^发布设置$/, note: "打开知乎发布设置" });
    const input = await waitFor(() => document.querySelector("input.UploadPicture-input"), { timeout: 8000 });
    if (!input) throw new Error("知乎发布设置里没有找到文章封面上传框");
    setFiles(input, [file]);
    await waitFor(() => [...document.querySelectorAll("input.UploadPicture-input")].some((el) => el.files && el.files.length), { timeout: 60000, interval: 400 });
    report({ stage: "cover" });
    return true;
  }

  async function uploadToutiaoCover(payload, report) {
    const file = await coverFile(payload);
    if (!file) return true;
    const add = document.querySelector(".article-cover-add");
    if (!add) throw new Error("头条号编辑器没有找到封面上传入口");
    add.click();
    const input = await waitFor(() => document.querySelector('input[type="file"]:not(#upload-drag-input)'), { timeout: 8000 });
    if (!input) throw new Error("头条号封面上传框没有出现");
    setFiles(input, [file]);
    const confirm = await waitFor(() => [...document.querySelectorAll("button")].find((b) => isVisible(b) && (b.innerText || "").trim() === "确定"), { timeout: 10000 });
    if (!confirm) throw new Error("头条号封面上传没有出现确认按钮");
    safeClick(confirm, { allow: /^确定$/, note: "确认头条号封面" });
    await sleep(800);
    report({ stage: "cover" });
    return true;
  }

  async function uploadCto51Cover(payload, report) {
    const file = await coverFile(payload);
    if (!file) return true;
    const publish = [...document.querySelectorAll("button")].find((b) => isVisible(b) && (b.innerText || "").trim() === "发布文章");
    if (publish) safeClick(publish, { allow: /^发布文章$/, deny: null, note: "打开 51CTO 发布设置" });
    const input = await waitFor(() => document.querySelector('.editor-dialog__wrapper input.upload_input'), { timeout: 10000 });
    if (!input) throw new Error("51CTO 发布设置里没有找到封面上传框");
    const single = document.querySelector('.editor-dialog__wrapper input.img_type[value="1"]');
    if (single && !single.checked) single.click();
    setFiles(input, [file]);
    await waitFor(() => document.querySelector('.editor-dialog__wrapper .upload-img img, .editor-dialog__wrapper .img-upload img'), { timeout: 60000, interval: 500 });
    report({ stage: "cover" });
    return true;
  }

  /**
   * 思否专用：贴图前先把大图缩小。
   *
   * 思否图床对大图很不友好——实测 3.3MB 单张传到 75 秒左右，前端自己弹
   * 「操作失败，请检查网络后，重新尝试」，编辑器里只剩下 `![上传中...]()`。
   * 1MB 以内的同一张图几秒就过，所以这里统一压到长边 1600 / ≤1MB：
   * 思否正文栏宽 700–800px，1600 已经是两倍屏的清晰度。
   * GIF（会掉帧）、SVG、解不开的格式原样返回，交给思否自己处理。
   * @returns {Promise<null|{dataUrl:string, filename:string, before:number, after:number}>} null 表示不用换
   */
  async function shrinkForSegmentfault(dataUrl, filename, { maxEdge = 1600, maxBytes = 700 * 1024 } = {}) {
    const src = String(dataUrl || "");
    const mimeMatch = /^data:([^;,]+)/i.exec(src);
    const mime = mimeMatch ? mimeMatch[1].toLowerCase() : "";
    if (!/^image\/(png|jpe?g|webp|bmp)$/.test(mime)) return null;
    const bin = atob(src.slice(src.indexOf(",") + 1));
    const before = bin.length;
    let img;
    try {
      img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = src;
      });
    } catch (e) {
      return null;
    }
    const long = Math.max(img.naturalWidth, img.naturalHeight);
    if (!long || (before <= maxBytes && long <= maxEdge)) return null;

    // 透明图不能转 JPEG（透明处会变黑）；不透明的 PNG/WebP 允许退到 JPEG，
    // 否则一张大截图压到 1MB 以内是做不到的
    const alphaProbe = () => {
      if (mime !== "image/png" && mime !== "image/webp") return false;
      const s = Math.min(1, 96 / Math.max(img.naturalWidth, img.naturalHeight));
      const pc = document.createElement("canvas");
      pc.width = Math.max(1, Math.round(img.naturalWidth * s));
      pc.height = Math.max(1, Math.round(img.naturalHeight * s));
      const pctx = pc.getContext("2d", { willReadFrequently: true });
      pctx.drawImage(img, 0, 0, pc.width, pc.height);
      const d = pctx.getImageData(0, 0, pc.width, pc.height).data;
      pc.width = 0;
      pc.height = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
      return false;
    };
    const canJpeg = !alphaProbe();
    const keepType = mime === "image/jpeg" ? "image/jpeg" : mime;

    let best = null;
    const consider = (out, type) => {
      if (!out || out.indexOf(",") < 0) return null;
      const bytes = Math.round((out.length - out.indexOf(",") - 1) * 0.75);
      if (!best || bytes < best.bytes) best = { out, bytes, type };
      return bytes;
    };
    const render = (edge, type, quality, white) => {
      const scale = Math.min(1, edge / long);
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = c.getContext("2d");
      if (white) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, c.width, c.height);
      }
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, c.width, c.height);
      let out = "";
      try {
        out = c.toDataURL(type, quality);
      } catch (e) {
        out = "";
      }
      c.width = 0;
      c.height = 0;
      return out;
    };

    const edges = [maxEdge, Math.round(maxEdge * 0.75), Math.round(maxEdge * 0.6)];
    for (const edge of edges) {
      const a = consider(render(edge, keepType, 0.9, false), keepType);
      if (a && a <= maxBytes) break;
      if (canJpeg && keepType !== "image/jpeg") {
        const b = consider(render(edge, "image/jpeg", 0.86, true), "image/jpeg");
        if (b && b <= maxBytes) break;
      }
    }
    if (!best || best.bytes >= before) return null;
    const ext = best.type === "image/jpeg" ? "jpg" : best.type.split("/")[1];
    const name = String(filename || "image").replace(/\.[a-z0-9]+$/i, "") + "." + ext;
    LOG("思否：图片过大，先缩一版再传", filename, `${Math.round(before / 1024)}KB → ${Math.round(best.bytes / 1024)}KB`);
    return { dataUrl: best.out, filename: name, before, after: best.bytes };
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

  /* ---------------- 海外四站共用的小工具 ---------------- */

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

  /* ---------------- 自动发布 ---------------- */

  // 平台发布弹窗里的必填项（分类 / 标签 / 摘要 / 封面）没填就点不了发布。
  // 墨川只从标题和正文里找关键词，挑平台已有的选项，不去猜用户没写的内容。
  const TAG_HINT_RULES = [
    ["Docker", /\bdocker\b/i],
    ["Kubernetes", /\b(kubernetes|k8s)\b/i],
    ["Redis", /\bredis\b/i],
    ["MySQL", /\bmysql\b/i],
    ["PostgreSQL", /\bpostgres(?:ql)?\b/i],
    ["MongoDB", /\bmongo(?:db)?\b/i],
    ["Nginx", /\bnginx\b/i],
    ["Linux", /\blinux\b/i],
    ["NAS", /\bNAS\b|群晖|飞牛|fnOS/i],
    ["Python", /\bpython\b/i],
    ["Java", /\bjava\b/i],
    ["Golang", /\b(golang|go\s*lang)\b/i],
    ["Rust", /\brust\b/i],
    ["JavaScript", /\bjavascript\b/i],
    ["TypeScript", /\btypescript\b/i],
    ["React", /\breact\b/i],
    ["Vue", /\bvue(?:\.js)?\b/i],
    ["Node.js", /\bnode(?:\.js)?\b/i],
    ["前端", /前端/],
    ["后端", /后端/],
    ["人工智能", /人工智能|大模型|\bLLM\b|AIGC|\bAgent\b/i],
    ["云原生", /云原生|容器|\bk8s\b/i],
    ["微服务", /微服务/],
    ["数据库", /数据库/],
    ["运维", /运维|部署/],
    ["网络安全", /网络安全|安全防护|渗透测试/],
    ["算法", /算法/],
    ["面试", /面试/],
    ["Git", /\bgit\b|github/i],
    ["设计模式", /设计模式/]
  ];

  const JUJIN_CATEGORY_RULES = [
    ["AI 编程", /\b(cursor|windsurf|copilot|claude\s*code|codex|vibe\s*coding|mcp)\b|ai\s*编程|AI\s*写代码/i],
    ["阅读", /读书笔记|书评|读后感|阅读/],
    ["代码人生", /代码人生|程序员|面试|职业|成长|复盘|副业|转行|学习方法|团队管理/],
    ["开发工具", /开发工具|效率工具|\b(git|github|vscode|idea|vim|neovim|cli|terminal)\b|插件|命令行|自动化|工作流/],
    ["人工智能", /人工智能|大模型|\b(LLM|GPT|OpenAI|Agent|AIGC|RAG|PyTorch|TensorFlow|Transformer)\b|机器学习|深度学习|神经网络|提示词/i],
    ["前端", /前端|javascript|typescript|\b(React|Vue|Angular|Svelte|Next\.?js|Nuxt|Vite|Webpack|CSS|HTML|Tailwind|Sass|Less)\b|小程序|浏览器/i],
    ["客户端", /客户端|\b(iOS|Android|Swift|Kotlin|Flutter|Objective-C|React\s*Native|Uni-app)\b|鸿蒙|HarmonyOS|macOS|Windows|桌面端/i],
    ["后端", /后端|服务端|\b(Java|Spring|Golang|Python|Django|Flask|FastAPI|PHP|Rust|MySQL|Redis|Postgres|MongoDB|Kafka|RabbitMQ|Nginx|Linux|Docker|Kubernetes|K8s|DevOps|API|gRPC|Node\.?js)\b|数据库|微服务|分布式|服务器|部署/i]
  ];

  const CTO51_CATEGORY_RULES = [
    ["云计算", /云计算|云原生|云平台|云服务|\b(Docker|Kubernetes|K8s|OpenStack|NAS|fnOS)\b|容器|虚拟机|群晖|飞牛/i],
    ["人工智能", /人工智能|大模型|\b(AIGC|LLM|GPT|Agent|RAG|PyTorch|TensorFlow)\b|机器学习|深度学习/i],
    ["AIGC", /\b(AIGC|GPT|LLM)\b|文生图|AI\s*绘画/i],
    ["前端开发", /前端|\b(JavaScript|TypeScript|React|Vue|Angular|CSS|HTML|Next\.?js)\b|小程序/i],
    ["数据库", /数据库|\b(MySQL|PostgreSQL|MongoDB|SQL|Oracle)\b|Redis/i],
    ["移动开发", /移动开发|\b(iOS|Android|Flutter|Kotlin|Swift)\b|鸿蒙|HarmonyOS|小程序/i],
    ["网络安全", /网络安全|信息安全|渗透测试|漏洞|加密/],
    ["运维", /运维|\b(Linux|Nginx|监控|日志)\b|服务器/],
    ["大数据", /大数据|\b(Hadoop|Spark|Flink)\b|数据分析/],
    ["软件测试", /软件测试|自动化测试|单元测试|\b(Selenium|Jest|Pytest)\b/i],
    ["后端开发", /后端|服务端|\b(Java|Spring|Golang|Python|Django|Flask|FastAPI|PHP|Rust|API|gRPC|Node\.?js)\b|微服务|分布式/i],
    ["软件研发", /架构|设计模式|重构|软件工程|算法|数据结构/],
    ["代码人生", /程序员|面试|职业|成长|读书/]
  ];

  function countHits(text, re) {
    if (!text) return 0;
    const flags = re.flags.includes("g") ? re.flags : re.flags + "g";
    return (text.match(new RegExp(re.source, flags)) || []).length;
  }

  function techKeywords(payload) {
    const title = String(payload?.title || "");
    const body = [
      payload?.markdown || "",
      ...(Array.isArray(payload?.segments) ? payload.segments.map((seg) => seg?.text || "") : [])
    ].join(" ");
    const found = [];
    for (const [name, re] of TAG_HINT_RULES) {
      const titleHits = countHits(title, re);
      const bodyHits = countHits(body, re);
      if (!titleHits && !bodyHits) continue;
      found.push({ name, score: titleHits * 4 + Math.min(bodyHits, 8) });
    }
    found.sort((a, b) => b.score - a.score);
    const provided = Array.isArray(payload?.tags) ? payload.tags.map((t) => String(t).trim()).filter(Boolean) : [];
    return [...new Set([...provided, ...found.map((f) => f.name), "开发工具", "编程"])];
  }

  /** 按标题+正文对各分类做关键词打分，选分最高的平台已有选项 */
  function chooseByRules(options, rules, fallback, payload) {
    const list = (options || []).filter(Boolean);
    if (!list.length) return "";
    const title = String(payload?.title || "");
    const body = [
      payload?.markdown || "",
      ...(Array.isArray(payload?.segments) ? payload.segments.map((seg) => seg?.text || "") : [])
    ].join(" ");
    let best = null;
    for (const item of list) {
      const rule = rules.find(([label]) => label === item);
      if (!rule) continue;
      const score = countHits(title, rule[1]) * 4 + Math.min(countHits(body, rule[1]), 10);
      if (!score) continue;
      if (!best || score > best.score) best = { item, score };
    }
    if (best) return best.item;
    if (fallback && list.includes(fallback)) return fallback;
    return list[0];
  }

  function markdownExcerpt(markdown, max = 96) {
    const text = String(markdown || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`[^`]*`/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)/gm, "")
      .replace(/[*_~|#>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return "";
    if (text.length <= max) return text;
    return text.slice(0, max).trim();
  }

  /* ---------------- 掘金：发布设置面板 ---------------- */

  function juejinPanelEl() {
    return [...document.querySelectorAll(".publish-popup .panel")].find(isVisible) || null;
  }

  async function openJuejinPanel() {
    let panel = juejinPanelEl();
    if (panel) return panel;
    const open = [...document.querySelectorAll("button")].find((b) => isVisible(b) && /^发布$/.test((b.innerText || "").trim()));
    if (!open) return null;
    safeClick(open, { allow: /^发布$/, deny: null, note: "打开掘金发布设置" });
    panel = await waitFor(juejinPanelEl, { timeout: 10000 });
    return panel;
  }

  async function juejinTryTag(panel, keyword) {
    const box = panel.querySelector(".tag-input");
    const input = box?.querySelector("input.byte-select__input");
    if (!box || !input) return false;
    const count = () => box.querySelectorAll(".byte-select__tag").length;
    const before = count();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    const put = (value) => {
      if (setter) setter.call(input, value);
      else input.value = value;
      const ev = typeof InputEvent === "function"
        ? new InputEvent("input", { bubbles: true, inputType: value ? "insertText" : "deleteContentBackward", data: value })
        : new Event("input", { bubbles: true });
      input.dispatchEvent(ev);
    };
    input.click();
    await sleep(120);
    put("");
    await sleep(120);
    put(keyword);
    await sleep(900);
    const dd = [...document.querySelectorAll(".byte-select-dropdown")].find(isVisible);
    if (!dd) return false;
    const selected = new Set([...box.querySelectorAll(".byte-select__tag")].map((el) => (el.innerText || "").trim().toLowerCase()));
    const options = [...dd.querySelectorAll("li.byte-select-option")]
      .map((el) => ({ el, label: (el.innerText || "").trim() }))
      .filter((o) => o.label && !selected.has(o.label.toLowerCase()));
    const want = String(keyword).trim().toLowerCase();
    const pick = options.find((o) => o.label.toLowerCase() === want) || options.find((o) => o.label.toLowerCase().includes(want)) || options[0];
    if (!pick) return false;
    pick.el.click();
    await sleep(500);
    return count() > before;
  }

  async function prepareJuejinPublish(payload) {
    const panel = await openJuejinPanel();
    if (!panel) return { ok: false, error: "掘金发布设置没有打开" };
    const cats = [...panel.querySelectorAll(".category-list .item")];
    if (cats.length && !cats.some((el) => /(^|\s)active(\s|$)/.test(el.className || ""))) {
      const chosen = chooseByRules(cats.map((el) => (el.innerText || "").trim()), JUJIN_CATEGORY_RULES, "开发工具", payload);
      const hit = cats.find((el) => (el.innerText || "").trim() === chosen) || cats[0];
      hit.click();
      await sleep(200);
    }
    const tagBox = panel.querySelector(".tag-input");
    if (tagBox && !tagBox.querySelector(".byte-select__tag")) {
      for (const kw of techKeywords(payload)) {
        if (await juejinTryTag(panel, kw)) break;
      }
    }
    const summary = panel.querySelector(".summary-box textarea");
    if (summary && !String(summary.value || "").trim()) {
      const excerpt = markdownExcerpt(payload?.markdown, 96);
      if (excerpt) {
        setNativeValue(summary, excerpt);
        await sleep(300);
      }
    }
    if (cats.length && !panel.querySelector(".category-list .item.active")) {
      return { ok: false, error: "掘金发布设置里没能自动选中分类" };
    }
    if (tagBox && !tagBox.querySelector(".byte-select__tag")) {
      return { ok: false, error: "掘金发布设置里没能自动添加标签" };
    }
    if (summary && summary.maxLength > 0 && !String(summary.value || "").trim()) {
      return { ok: false, error: "掘金发布设置里没能自动填写摘要" };
    }
    return { ok: true };
  }

  /* ---------------- CSDN：发布弹窗 ---------------- */

  function csdnModalEl() {
    return [...document.querySelectorAll(".modal__publish-article")].find(isVisible) || null;
  }

  async function csdnTryCustomTag(modal, keyword) {
    const input = modal.querySelector(".mark_selection_box input.el-input__inner");
    if (!input) return false;
    const count = () => modal.querySelectorAll(".mark_selection_box_el_tag").length;
    const before = count();
    input.focus({ preventScroll: true });
    setNativeValue(input, keyword);
    await sleep(700);
    const opts = [...modal.querySelectorAll(".el-autocomplete-suggestion li")].filter(isVisible);
    if (opts.length) {
      opts[0].click();
      await sleep(400);
    }
    if (count() > before) return true;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    await sleep(500);
    return count() > before;
  }

  async function prepareCsdnPublish(payload) {
    let modal = csdnModalEl();
    if (!modal) {
      const open = [...document.querySelectorAll("button, span, a")].find(
        (el) => isVisible(el) && (el.innerText || "").trim() === "发布文章" && !el.closest(".modal__publish-article")
      );
      if (!open) return { ok: false, error: "没找到 CSDN「发布文章」按钮" };
      safeClick(open, { allow: /^发布文章$/, deny: null, note: "打开 CSDN 发布设置" });
      modal = await waitFor(csdnModalEl, { timeout: 12000 });
      if (!modal) return { ok: false, error: "CSDN 发布设置没有打开" };
    }
    if (!modal.querySelector(".mark_selection_box_el_tag")) {
      const addBtn = [...modal.querySelectorAll("button")].find((b) => /添加文章标签/.test(b.innerText || "") && isVisible(b));
      if (addBtn) {
        addBtn.click();
        await waitFor(() => !!modal.querySelector(".mark_selection_box"), { timeout: 6000 });
        await sleep(300);
      }
      let added = false;
      const suggested = [...modal.querySelectorAll(".mark_add_tag_right .el-tag")]
        .map((el) => ({ el, label: (el.innerText || "").trim() }))
        .filter((t) => t.label);
      const hints = techKeywords(payload).map((k) => k.toLowerCase());
      let pick = null;
      for (const hint of hints) {
        pick = suggested.find((t) => t.label.toLowerCase() === hint) || suggested.find((t) => t.label.toLowerCase().includes(hint) || hint.includes(t.label.toLowerCase()));
        if (pick) break;
      }
      if (!pick) pick = suggested[0] || null;
      if (pick) {
        pick.el.click();
        await sleep(400);
        added = !!modal.querySelector(".mark_selection_box_el_tag");
      }
      if (!added) {
        for (const kw of techKeywords(payload)) {
          if (await csdnTryCustomTag(modal, kw)) { added = true; break; }
        }
      }
      if (!added) return { ok: false, error: "CSDN 发布设置里没能自动添加文章标签" };
      const box = modal.querySelector(".mark_selection_box");
      const closeBox = box?.querySelector(".modal__close-button");
      if (box && isVisible(box) && closeBox) {
        closeBox.click();
        await sleep(200);
      }
    }
    return { ok: true };
  }

  /* ---------------- 51CTO：基础信息弹窗 ---------------- */

  function cto51DialogEl() {
    return [...document.querySelectorAll(".editor-dialog__wrapper")].find((el) => isVisible(el) && /基础信息/.test(el.innerText || "")) || null;
  }

  async function cto51TryAddTag(dlg, keyword) {
    const input = dlg.querySelector("#tag-input");
    if (!input) return false;
    const count = () => dlg.querySelectorAll(".add_tag .has-list span").length;
    const before = count();
    input.focus({ preventScroll: true });
    setNativeValue(input, String(keyword).slice(0, 20));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    await sleep(500);
    return count() > before;
  }

  async function prepareCto51Publish(payload) {
    let dlg = cto51DialogEl();
    if (!dlg) {
      const open = [...document.querySelectorAll("button")].find((b) => isVisible(b) && (b.innerText || "").trim() === "发布文章");
      if (!open) return { ok: false, error: "没找到 51CTO「发布文章」按钮" };
      safeClick(open, { allow: /^发布文章$/, deny: null, note: "打开 51CTO 发布设置" });
      dlg = await waitFor(cto51DialogEl, { timeout: 12000 });
      if (!dlg) return { ok: false, error: "51CTO 发布设置没有打开" };
    }
    // 51CTO 会按正文自动推荐分类和标签；等它算完，没算出来再兜底
    await waitFor(
      () => dlg.querySelector(".types_content .select_item_check") || dlg.querySelector(".add_tag .has-list span"),
      { timeout: 4000, interval: 300 }
    ).catch(() => null);
    const catSel = ".types_content .select_item";
    const catItems = [...dlg.querySelectorAll(catSel)];
    if (catItems.length) {
      const current = catItems.find((el) => el.classList.contains("select_item_check"));
      const chosen = chooseByRules(catItems.map((el) => (el.innerText || "").trim()), CTO51_CATEGORY_RULES, "后端开发", payload);
      const hit = catItems.find((el) => (el.innerText || "").trim() === chosen) || catItems[0];
      if (hit && hit !== current) {
        hit.click();
        await sleep(250);
      }
    }
    if (!dlg.querySelector(".add_tag .has-list span")) {
      for (const kw of techKeywords(payload)) {
        if (await cto51TryAddTag(dlg, kw)) break;
      }
    }
    if (!dlg.querySelector(`${catSel}.select_item_check`)) {
      return { ok: false, error: "51CTO 发布设置里没能自动选中文章分类" };
    }
    if (!dlg.querySelector(".add_tag .has-list span")) {
      return { ok: false, error: "51CTO 发布设置里没能自动添加标签" };
    }
    return { ok: true };
  }

  /* ---------------- 什么值得买：发布设置 ---------------- */

  async function prepareSmzdmPublish(payload, report) {
    const setting = document.querySelector(".publish-setting");
    if (!setting) return { ok: false, error: "没找到什么值得买发布设置" };
    const covered = () => !!setting.querySelector(".my-cover .image-url img, .my-cover .form-imgs img");
    if (!covered()) {
      report({ stage: "cover" });
      let file = await coverFile(payload);
      if (!file && payload?.images?.[0]?.dataUrl) {
        file = await dataUrlToFile(payload.images[0].dataUrl, payload.images[0].filename || "cover.png");
      }
      if (!file) {
        return { ok: false, needsInfo: true, error: "什么值得买要求设置封面图，这篇文章没有封面也没有正文图片，墨川没法自动补" };
      }
      const add = setting.querySelector(".my-cover .img-upload-btn") || setting.querySelector(".img-upload-btn");
      if (!add) return { ok: false, error: "没找到什么值得买「添加封面图」入口" };
      add.click();
      const input = await waitFor(
        () => [...document.querySelectorAll('.pic-container input[type="file"][name="file"], .pic-container input[type="file"]')].find(isVisible),
        { timeout: 8000 }
      );
      if (!input) return { ok: false, error: "什么值得买的封面上传框没有出现" };
      const beforeCount = document.querySelectorAll(".pic-container .pic-item").length;
      setFiles(input, [file]);
      const item = await waitFor(
        () => {
          const items = [...document.querySelectorAll(".pic-container .pic-item")];
          return items.length > beforeCount ? items[items.length - 1] : null;
        },
        { timeout: 60000, interval: 400 }
      );
      if (!item) return { ok: false, error: "封面图上传超时，请稍后重试" };
      await waitFor(
        () => {
          const img = item.querySelector("img");
          return img && img.complete && img.naturalWidth > 0;
        },
        { timeout: 15000, interval: 300 }
      ).catch(() => null);
      // 上传完成前点「设为封面图」可能没反应；没弹出裁剪框就再点一次
      let crop = null;
      for (let i = 0; i < 10 && !crop; i += 1) {
        const setBtn = item.querySelector(".upload-cover") || [...item.querySelectorAll("*")].find((el) => (el.innerText || "").trim() === "设为封面图");
        if (!setBtn) break;
        setBtn.click();
        crop = await waitFor(() => [...document.querySelectorAll(".cover-crop-dialog")].find(isVisible), { timeout: 1500, interval: 200 });
      }
      if (!crop) return { ok: false, error: "封面图裁剪弹窗没有出现" };
      const confirm = [...crop.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === "确认");
      if (!confirm) return { ok: false, error: "封面图裁剪弹窗里没有「确认」按钮" };
      // 裁剪组件初始化要一点时间，弹窗刚出现就点「确认」会被忽略；等图片就绪后再点，没生效再补点
      await waitFor(
        () => {
          const img = crop.querySelector(".cropper-container img, .cropper-canvas img");
          return img && img.complete && img.naturalWidth > 0;
        },
        { timeout: 15000, interval: 300 }
      ).catch(() => null);
      await sleep(700);
      let done = null;
      for (let i = 0; i < 4 && !done; i += 1) {
        if ([...document.querySelectorAll(".cover-crop-dialog")].some(isVisible)) confirm.click();
        done = await waitFor(covered, { timeout: 3000, interval: 300 });
      }
      if (!done) return { ok: false, error: "封面图没有设置成功，请稍后重试" };
    }
    // 创作声明默认选中「暂不表态」；万一没选中，替用户补上这个默认项
    for (const group of setting.querySelectorAll('.creative-statement [role="radiogroup"], .creative-statement .el-radio-group')) {
      const radios = [...group.querySelectorAll('input[type="radio"]')];
      if (radios.length && !radios.some((r) => r.checked)) {
        const fallback = radios.find((r) => r.value === "暂不表态") || radios[radios.length - 1];
        fallback.click();
        await sleep(150);
      }
    }
    return { ok: true };
  }

  /**
   * 每个平台的发布按钮和成功信号。只有在设置里单独打开了这个平台、
   * 并且本次载荷 autoPublish === true 时才会走这里。
   */
  const PUBLISH_CONFIG = {
    juejin: {
      name: "稀土掘金",
      editor: /\/editor\//,
      primary: /^确定并发布$/,
      confirm: /$^/,
      successText: /发布成功|已发布|审核中/,
      beforePublish: (payload) => prepareJuejinPublish(payload)
    },
    segmentfault: {
      name: "思否",
      editor: /\/write/,
      primary: /^提交$/,
      confirm: /^(提交|确定|确认|发布)$/,
      successText: /提交成功|发布成功|已发布|审核中/,
      // 账号被要求验证时，点「提交」会弹极验（geetest）滑块；墨川不替用户过验证
      blocked: () =>
        [...document.querySelectorAll("[class*='geetest_panel'], [class*='geetest_popup'], [class*='geetest_box']")].some(isVisible)
          ? "思否弹出了人机验证：请在思否页面里完成验证，验证通过后它会自动提交（没提交就再点一次「提交」）"
          : ""
    },
    csdn: {
      name: "CSDN",
      editor: /editor\.csdn\.net/,
      preferDialog: true,
      primary: /^发布文章$/,
      confirm: /$^/,
      successText: /发布成功|已发布|审核中/,
      beforePublish: (payload) => prepareCsdnPublish(payload)
    },
    cnblogs: {
      name: "博客园",
      editor: /i\.cnblogs\.com/,
      primary: /^发布$/,
      confirm: /^(发布|确定|确认)$/,
      successText: /发布成功|已发布|审核中/
    },
    cto51: {
      name: "51CTO",
      editor: /blogger\/publish/,
      preferDialog: true,
      primary: /^发布$/,
      confirm: /$^/,
      successText: /发布成功|已发布|审核中/,
      beforePublish: (payload) => prepareCto51Publish(payload)
    },
    zhihu: {
      name: "知乎",
      editor: /zhuanlan\.zhihu\.com\/(?:write|p\/\d+\/edit)(?:[/?#]|$)/,
      primary: /^发布$/,
      confirm: /^(发布|确定|确认)$/,
      successText: /发布成功|已发布|审核中/
    },
    toutiao: {
      name: "头条号",
      editor: /graphic\/publish/,
      primary: /^(预览并发布|发布)$/,
      confirm: /^(确认发布|发布|确定|确认)$/,
      successText: /发布成功|已发布|审核中/,
      secondary: /^(确认发布|发布)$/
    },
    smzdm: {
      name: "什么值得买",
      editor: /\/edit\//,
      primary: /^发布$/,
      confirm: /$^/,
      successText: /提交成功|发布成功|已发布|审核中/,
      beforePublish: (payload, report) => prepareSmzdmPublish(payload, report)
    },
    xhs_article: {
      name: "小红书写长文",
      editor: /publish\/publish/,
      primary: /^发布$/,
      confirm: /^(发布|确定|确认)$/,
      successText: /发布成功|已发布|审核中/
    },
    xhs: {
      name: "小红书",
      editor: /publish\/publish/,
      primary: /^发布$/,
      confirm: /^(发布|确定|确认)$/,
      successText: /发布成功|已发布|审核中/
    },
    instagram: {
      name: "Instagram",
      primary: /^(分享|Share)$/i,
      confirm: /^(分享|Share)$/i,
      dialogGone: true,
      successText: /已分享|shared|post shared|发布成功/i
    },
    x: {
      name: "X",
      editor: /compose\/post/,
      preferDialog: true,
      selector: '[data-testid="tweetButtonInline"], [data-testid="tweetButton"]',
      primary: /^(发帖|Post)$/i,
      confirm: /^(发帖|Post)$/i,
      successText: /已发送|已发布|your post was sent|posted|发布成功/i
    },
    facebook: {
      name: "Facebook",
      primary: /^(发布|Post)$/i,
      confirm: /^(发布|Post)$/i,
      dialogGone: true,
      successText: /已发布|published|posted/i
    },
    reddit: {
      name: "Reddit",
      editor: /\/submit/,
      host: "r-post-form-submit-button",
      primary: /^(发帖|Post)$/i,
      confirm: /^(发帖|Post)$/i,
      successText: /帖子已发布|post submitted|published|已发布/i
    },
    watcha: {
      name: "观猹",
      primary: /^发布帖子$/,
      // 点完直接提交、没有二次确认弹窗；confirm 写成永不匹配，免得把同一个按钮再点一次
      confirm: /$^/,
      dialogGone: true,
      successText: /发布成功|帖子已发布/
    }
  };

  function publishButtonText(el) {
    return (el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 40);
  }

  function visiblePublishDialogs() {
    return deepAll(
      document,
      '[role="dialog"], faceplate-modal, rpl-modal, .modal, .ant-modal, .byte-modal, .el-dialog, .editor-dialog__wrapper, .weui-desktop-dialog'
    ).filter(isVisible);
  }

  function findPublishButton(re, { preferDialog = false, selector = "", host = "" } = {}) {
    if (!re) return null;
    const pool = [];
    if (selector) pool.push(...deepAll(document, selector));
    if (host) {
      const box = document.querySelector(host);
      if (box) pool.push(...deepAll(box, 'button, [role="button"], input[type="button"]'));
    }
    if (preferDialog) {
      for (const dlg of visiblePublishDialogs().reverse()) {
        pool.push(...deepAll(dlg, 'button, [role="button"], input[type="button"]'));
      }
    }
    pool.push(...deepAll(document, 'button, [role="button"], input[type="button"]'));
    return (
      pool.find((el) => {
        if (!isVisible(el) || el.disabled || el.getAttribute("aria-disabled") === "true") return false;
        return re.test(publishButtonText(el));
      }) || null
    );
  }

  function findPublishConfirm(cfg, primary, originalDialogs) {
    for (const dlg of visiblePublishDialogs().reverse()) {
      // 原发帖框里的发布按钮仍在时，不能把它再次当作确认按钮。
      if (originalDialogs.includes(dlg)) continue;
      const hit = deepAll(dlg, 'button, [role="button"], input[type="button"]').find(
        (el) =>
          el !== primary && isVisible(el) &&
          !el.disabled &&
          el.getAttribute("aria-disabled") !== "true" &&
          cfg.confirm.test(publishButtonText(el))
      );
      if (hit) return hit;
    }
    return null;
  }

  function publishClick(el, allow, note = "") {
    if (!el) return { ok: false, label: "", error: "没找到要点的发布按钮" };
    if (aborted) return { ok: false, label: "", error: abortError().message };
    if (el.disabled || el.getAttribute("aria-disabled") === "true") {
      return { ok: false, label: publishButtonText(el), error: "发布按钮还没启用，可能需要先补充分类、标签或封面" };
    }
    const label = buttonLabel(el);
    if (!allow.test(label)) {
      return { ok: false, label, error: `按钮文案“${label}”不在自动发布白名单里，墨川没有点它` };
    }
    clickLog.push(note ? `${label}（${note}）` : label);
    LOG("点击", label, note || "");
    el.click();
    return { ok: true, label };
  }

  // 页面上原有的提示、正文里的「发布成功」不能充当本次回执。
  function newNotice(pattern, before, text) {
    const all = new RegExp(pattern.source, pattern.flags + "g");
    const previous = before.match(all) || [];
    const matches = text.match(all) || [];
    return matches.find((value) => !previous.includes(value)) || (matches.length > previous.length ? matches.at(-1) : "");
  }

  function publishSignal(cfg, before) {
    const text = pageText();
    const error = newNotice(/(?:发布|分享|提交|发帖)失败|未能?(?:发布|分享|提交)成功|failed to (?:publish|share|post)|已超出速率限制|请等待\s*\d+\s*分钟|rate limit|too many requests/i, before.text, text);
    if (error) return { ok: false, error: `平台提示「${error}」` };
    if (newNotice(/审核中|已提交审核|待审核/, before.text, text)) return "review";
    if (newNotice(cfg.successText, before.text, text)) return "success";
    // 一些平台的编辑页规则含域名，路径本身不匹配不能当成发布后跳转。
    if (cfg.editor?.test(before.url) && !cfg.editor.test(location.href) && !loginWallKind()) return "success";
    if (cfg.dialogGone && before.dialog && !isVisible(before.dialog) && !visiblePublishDialogs().length) return "success";
    return null;
  }

  /**
   * 在适配器把内容填好之后继续点发布。只在 autoPublish 为 true 时调用。
   * 平台如果还要补分类 / 标签 / 封面，确认按钮通常是 disabled，这里不会硬点，
   * 而是返回失败，让结果页提示用户手动完成。
   */
  async function publishAfterFill(platformId, payload, report = sendProgress) {
    const cfg = PUBLISH_CONFIG[platformId];
    if (!cfg) return { ok: false, error: "这个平台还不支持自动发布" };
    report({ stage: "publish" });

    // 有些老平台用 window.confirm 做二次确认；只在点发布这一小段里自动确认，结束后恢复
    const oldConfirm = window.confirm;
    const oldAlert = window.alert;
    window.confirm = () => true;
    window.alert = () => {};
    // 发布等待可能超过 service worker 的空闲回收时间：定时报一次进度，别让任务被标记成「已中断」
    const keepAlive = setInterval(() => {
      try {
        report({ stage: "publish" });
      } catch (e) {
        /* ignore */
      }
    }, 6000);
    try {
      if (typeof cfg.beforePublish === "function") {
        let prep = null;
        try {
          prep = await cfg.beforePublish(payload, report);
        } catch (e) {
          prep = { ok: false, error: e?.message || "自动发布前的准备失败" };
        }
        if (prep && prep.ok === false) return prep;
      }
      const primary = await waitFor(
        () =>
          findPublishButton(cfg.primary, {
            preferDialog: !!(cfg.dialogGone || cfg.preferDialog),
            selector: cfg.selector || "",
            host: cfg.host || ""
          }),
        { timeout: 15000, interval: 300 }
      );
      if (!primary) {
        return { ok: false, error: `没找到「${cfg.name}」的发布按钮；可能页面改版或还没登录` };
      }

      const dialogs = visiblePublishDialogs();
      const before = { text: pageText(), url: location.href, dialog: dialogs.find((dlg) => dlg.contains(primary)) };
      const first = publishClick(primary, cfg.primary, "自动发布");
      if (!first.ok) return first;

      const blockedBy = () => (typeof cfg.blocked === "function" ? cfg.blocked() : "");
      const signal = () => blockedBy() ? "blocked" : publishSignal(cfg, before);
      const outcome = await waitFor(
        () => signal() || findPublishConfirm(cfg, primary, dialogs),
        { timeout: 8000, interval: 300 }
      ).catch(() => null);

      if (outcome?.ok === false) return outcome;
      if (outcome && typeof outcome !== "string") {
        const hit = publishClick(outcome, cfg.confirm, "确认发布");
        if (!hit.ok) return { ...hit, uncertain: true };
      } else if (!outcome && cfg.secondary) {
        // 头条这类：第一下是「预览并发布」，跳到预览页后再点一次「确认发布」
        const second = findPublishButton(cfg.secondary, { selector: cfg.selector || "", host: cfg.host || "" });
        if (second && second !== primary) {
          const hit = publishClick(second, cfg.secondary, "确认发布");
          if (!hit.ok) return { ...hit, uncertain: true };
        }
      }

      const ok = typeof outcome === "string" ? outcome : await waitFor(signal, {
        timeout: 25000,
        interval: 400
      });
      if (ok?.ok === false) return ok;
      if (ok === "review") return { ok: false, uncertain: true, error: "内容已提交审核，公开状态待核实，请勿重复投稿" };
      if (ok === "blocked") return { ok: false, needsInfo: true, error: blockedBy() };
      if (!ok) {
        const missing = newNotice(/请选择[^\n]{0,40}|必填[^\n]{0,40}/, before.text, pageText());
        if (missing) return { ok: false, needsInfo: true, error: `平台提示「${missing}」` };
        return {
          ok: false, uncertain: true, timeout: true,
          error: "已点发布，未收到发布回执，请先核对平台作品和审核记录"
        };
      }
      return { ok: true, message: `已自动发布到${cfg.name}` };
    } finally {
      clearInterval(keepAlive);
      window.confirm = oldConfirm;
      window.alert = oldAlert;
    }
  }

  /** 适配器填完后统一收口：开了自动发布就继续点发布，没开就按原逻辑返回 */
  async function finishWithAutoPublish(platformId, res, payload, report) {
    if (!res || !res.ok || !payload || payload.autoPublish !== true) return res;
    if (!PUBLISH_CONFIG[platformId]) return res;
    const pub = await publishAfterFill(platformId, payload, report);
    if (pub.ok) {
      return {
        ...res,
        message: res.message ? `${res.message}；${pub.message}` : pub.message,
        detail: { ...(res.detail || {}), published: true, waiting: false, waitingStage: null }
      };
    }
    return {
      ...res,
      ok: false,
      timeout: !!pub.timeout,
      error: pub.uncertain ? pub.error : `内容已填入，自动发布未完成。${pub.error}`,
      detail: { ...(res.detail || {}), published: false, waiting: false, uncertain: !!pub.uncertain, needsInfo: !!pub.needsInfo, autoPublishError: pub.error }
    };
  }


  /* ---------------- 什么值得买 ---------------- */

  // 投稿页同步打开空白窗口，创建草稿后再给这个窗口赋编辑地址。仅在入口点击期间
  // 接住这个空窗口，让后台在原标签页继续，避免拦截弹窗或反复点入口生成多个空稿。
  async function openSmzdmDraft() {
    const button = await waitFor(() => document.querySelector("a.release-new"), { timeout: 10000 });
    if (!isVisible(button)) return { ok: false, error: "没找到什么值得买的「发布新文章」入口" };
    const editorUrl = (raw) => {
      if (!raw) return "";
      const u = new URL(raw, location.origin);
      return u.origin === "https://post.smzdm.com" && /^\/(?:edit|api\/edit_new)\/[\w-]+\/?$/.test(u.pathname) ? u.href : "";
    };
    const direct = editorUrl(button.getAttribute("href"));
    if (direct) return { navigate: direct };
    if (!button.classList.contains("J_create_draft") || button.classList.contains("J_creating")) {
      return { ok: false, error: "什么值得买的新稿入口暂不可用，请检查投稿页提示" };
    }
    const popup = { location: { href: "" }, closed: false, close() { this.closed = true; } };
    const original = window.open;
    try {
      window.open = function (url, target, ...rest) {
        if (url === "about:blank" && target === "_blank") return popup;
        return original.call(this, url, target, ...rest);
      };
      const hit = safeClick(button, { allow: /^(发布新文章|写篇文章)$/, deny: /发表|群发|提交|发送|分享/, note: "仅打开编辑器" });
      if (!hit.ok) return { ok: false, error: hit.error };
    } finally {
      window.open = original;
    }
    await waitFor(() => popup.location.href || popup.closed, { timeout: 20000, interval: 150 });
    if (popup.closed) return { ok: false, error: "什么值得买未能创建草稿，请检查投稿页提示或登录状态" };
    const target = editorUrl(popup.location.href);
    return target ? { navigate: target } : {
      ok: false, uncertain: true, error: "未收到什么值得买的新稿编辑地址，请先核对「我的草稿」，墨川没有重复创建"
    };
  }

  /* ---------------- 思否 ---------------- */

  async function segmentfaultFill(payload, report) {
    const titleEl =
      document.querySelector("input[placeholder*='标题']") ||
      [...document.querySelectorAll("textarea")].find(
        (t) => !t.closest(".CodeMirror") && isVisible(t) && t.getBoundingClientRect().height < 60
      );
    if (titleEl) {
      setNativeValue(titleEl, sliceChars(payload.title, 100));
      titleEl.blur();
      report({ stage: "title" });
    }
    await uploadSegmentfaultCover(payload, report);
    const cm = await waitFor(() => document.querySelector(".CodeMirror")?.CodeMirror, { timeout: 15000 });
    if (!cm) return { ok: false, error: "思否编辑器没有加载出来" };

    // 思否上传失败会自己弹一个 Bootstrap 模态框（「提示 / 操作失败，请检查网络后，重新尝试 / 确定」），
    // 它盖在编辑页上，后面点保存会被挡住；每次重试前和收尾都把它关掉。
    const sfAlertBox = () =>
      [...document.querySelectorAll(".modal.show, .modal-dialog, [role=dialog]")]
        .filter((m) => isVisible(m) && !/modal-backdrop/.test(m.className))
        .find((m) => /操作失败|上传失败|请检查网络|重新尝试/.test(m.innerText || ""));
    const closeSfAlert = () => {
      const box = sfAlertBox();
      if (!box) return false;
      const btn = findClickable(["确定", "我知道了", "关闭"], { root: box });
      if (btn) safeClick(btn, { allow: /^(确定|我知道了|关闭)$/, note: "思否上传提示" });
      else dismissDialog(box);
      return true;
    };

    // 思否图床对大图不友好：3.3MB 单张会等到它自己弹「操作失败，请检查网络后，重新尝试」。
    // 贴之前先压到长边 1600 / ≤1MB（1MB 以内的图实测几秒就过），
    // 之后即使还慢，也有 90 秒 + 两次重贴兜着；三次都失败也不整篇报错，
    // 正文先写进去，最后如实说哪几张没传上。
    const prepared = [];
    for (const image of payload.images) {
      const shrunk = await shrinkForSegmentfault(image.dataUrl, image.filename);
      prepared.push(shrunk ? { ...image, dataUrl: shrunk.dataUrl, filename: shrunk.filename } : image);
    }
    const { urls, failed } = await uploadImagesViaMarkdown({
      images: prepared,
      getValue: () => cm.getValue(),
      setValue: (v) => cm.setValue(v),
      pasteTarget: () => document.querySelector(".CodeMirror textarea"),
      extract: (v) => {
        const m = v.match(/!\[[^\]]*\]\((\/img\/[^)\s]+|https?:[^)\s]+)\)/);
        return m ? m[1] : null;
      },
      timeout: 90000,
      idleTimeout: 40000,
      retries: 1,
      tolerate: true,
      errorSignal: () => !!sfAlertBox(),
      beforeRetry: async () => {
        closeSfAlert();
        // 等一会儿再贴：连着贴第二张时思否偶尔还会报同样的错，隔 1.5 秒就稳
        await sleep(1500);
      },
      onProgress: (current, total) => report({ stage: "image", current, total })
    });

    report({ stage: "writing" });
    // 没传上去的图整行去掉：不然正文里会留下 `![x](inkstream-img:xxx)` 这种墨川内部语法
    const want = markdownWithUrls(payload.markdown, urls, payload.images, { dropMissing: true });
    // 思否的图片回调比「粘贴完成」晚：它回填时如果发现原来的「上传中...」占位没了，
    // 会把这行图片塞到编辑器开头。等一会儿再写正文，写完还要核对一次。
    const imgLines = (s) => (String(s).match(/!\[[^\]]*\]\(\/img\//g) || []).length;
    const expect = imgLines(want);
    await sleep(1500);
    let written = false;
    for (let i = 0; i < 3 && !written; i++) {
      cm.setValue(want);
      await sleep(i === 0 ? 1200 : 900);
      const got = cm.getValue() || "";
      if (imgLines(got) <= expect && !/上传中/.test(got)) written = true;
      else LOG("思否回填把正文改乱了，重写一次", i + 1);
    }
    closeSfAlert();
    cm.focus();
    const uploaded = payload.images.length - failed.length;
    const missingNames = failed.slice(0, 3).map((f) => f.image.filename).join("、");

    // 思否没有标签时「提交」按钮是灰的：推送面板里填了标签就选上；要自动发布却一个都没填，就挑思否推荐的第一个
    report({ stage: "tags" });
    const tags = await segmentfaultTags(payload.tags, { fallback: payload.autoPublish === true });
    const warnings = [];
    if (failed.length) {
      warnings.push(
        `${failed.length} 张图片没传上去（${missingNames}${failed.length > 3 ? " 等" : ""}），正文里已跳过这些图；可在思否编辑器里手动补上`
      );
    }
    if (tags.missing.length) warnings.push(`思否里找不到这些标签，已跳过：${tags.missing.join("、")}`);
    const res = {
      ok: true,
      message:
        `已填入思否草稿：${uploaded} 张图片已上传` +
        (tags.added.length ? `；标签：${tags.added.join("、")}${tags.auto ? "（墨川自动选的，可在思否里改）" : ""}` : "") +
        "；思否会自动存草稿",
      detail: { images: uploaded, saved: true, ...(warnings.length ? { warning: warnings.join("；") } : {}) }
    };
    if (payload.autoPublish === true && !tags.total) {
      const why = "思否要求至少选一个标签才能提交，墨川没能自动选上；请在思否页面的「标签」里选一个后点「提交」";
      return {
        ...res,
        ok: false,
        error: `内容已填入，但自动发布没有完成：${why}`,
        detail: { ...res.detail, published: false, needsInfo: true, autoPublishError: why }
      };
    }
    return await finishWithAutoPublish("segmentfault", res, payload, report);
  }

  /** 推送面板里填的思否标签：「javascript, 前端」→ ["javascript", "前端"]，最多 5 个 */
  function segmentfaultTagList(raw) {
    const list = Array.isArray(raw) ? raw : String(raw || "").split(/[,，、;；\s]+/);
    const out = [];
    for (const t of list) {
      const name = String(t || "").trim().replace(/^#/, "");
      if (name && !out.some((o) => o.toLowerCase() === name.toLowerCase())) out.push(name);
    }
    return out.slice(0, 5);
  }

  /**
   * 思否的标签栏：点「+ 添加标签」展开下拉，在「搜索标签」里打字，等搜索结果出来点一个。
   * 已经有的不重复加；搜不到的记下来如实告诉用户。fallback 时一个都没选上就点下拉里推荐的第一个。
   * 返回 { added: [实际选上的名字], missing: [搜不到的], auto: 是否墨川自己挑的, total: 标签栏现有几个 }
   */
  async function segmentfaultTags(raw, { fallback = false } = {}) {
    const wanted = segmentfaultTagList(raw);
    const result = { added: [], missing: [], auto: false, total: 0 };
    const wrap = await waitFor(() => document.querySelector(".tag-wrap"), { timeout: 8000 }).catch(() => null);
    if (!wrap) {
      result.missing = wanted;
      return result;
    }
    const current = () =>
      [...wrap.querySelectorAll(".tag-input")].map((b) => (b.textContent || "").replace(/\s*×\s*$/, "").trim());
    const has = (name) => current().some((c) => c.toLowerCase() === name.toLowerCase());
    const menuOpen = () => {
      const m = wrap.querySelector(".dropdown-menu.show");
      return m && isVisible(m) ? m : null;
    };
    const openMenu = async () => {
      if (menuOpen()) return menuOpen();
      const toggle = wrap.querySelector("#tags-toggle");
      if (!toggle || !isVisible(toggle)) return null; // 满 5 个时按钮会隐藏
      toggle.click();
      return waitFor(menuOpen, { timeout: 3000, interval: 150 }).catch(() => null);
    };
    const closeMenu = () => {
      const toggle = wrap.querySelector("#tags-toggle");
      if (menuOpen() && toggle) toggle.click();
    };
    const pickAndWait = async (el) => {
      const before = current().length;
      el.click();
      return !!(await waitFor(() => current().length > before, { timeout: 3000, interval: 150 }).catch(() => null));
    };

    for (const name of wanted) {
      if (has(name)) continue;
      const menu = await openMenu();
      const search = menu && menu.querySelector('input[type="search"]');
      if (!search) {
        result.missing.push(name);
        continue;
      }
      setNativeValue(search, name);
      // 思否搜索有 500ms 防抖，再加一次网络请求
      const items = await waitFor(
        () => {
          const box = menu.querySelector("#tagSearchResult");
          if (!box) return null;
          const list = [...box.querySelectorAll(".search-item")];
          if (list.some((el) => /找不到相关标签/.test(el.textContent || ""))) return "none";
          return list.length ? list : null;
        },
        { timeout: 8000, interval: 250 }
      ).catch(() => null);
      const list = Array.isArray(items) ? items : [];
      const exact = list.find((el) => (el.textContent || "").trim().toLowerCase() === name.toLowerCase());
      const hit = exact || list[0];
      if (hit && (await pickAndWait(hit))) result.added.push((hit.textContent || name).trim());
      else result.missing.push(name);
      if (menuOpen()) setNativeValue(search, "");
    }

    if (fallback && !current().length) {
      const menu = await openMenu();
      if (menu) {
        const search = menu.querySelector('input[type="search"]');
        if (search && search.value) setNativeValue(search, "");
        const first = await waitFor(
          () => {
            const pane = menu.querySelector(".tab-pane.active") || menu;
            return [...pane.querySelectorAll("a.badge-tag")].find(isVisible) || null;
          },
          { timeout: 4000, interval: 200 }
        ).catch(() => null);
        if (first && (await pickAndWait(first))) {
          result.added.push((first.textContent || "").trim());
          result.auto = true;
        }
      }
    }
    closeMenu();
    result.total = current().length;
    if (result.added.length) LOG("思否：已选标签", result.added.join("、"));
    return result;
  }

  /* ---------------- Reddit ---------------- */

  /** 从「test」「r/test」「https://www.reddit.com/r/test/」里取出社区名 */
  function redditSubreddit(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const hit =
      s.match(/\/r\/([A-Za-z0-9_]{2,21})/i) ||
      s.match(/^r\/([A-Za-z0-9_]{2,21})$/i) ||
      s.match(/^([A-Za-z0-9_]{2,21})$/);
    return hit ? hit[1] : "";
  }

  /**
   * Reddit 正文：长文用 segments（保留 HTML 排版），图文用 body。
   * 图片段整段跳过（草稿不保存图片），正文超 40000 字的尾部截掉。
   */
  function redditBodyParts(payload) {
    const LIMIT = 40000;
    const parts = [];
    let used = 0;
    let cut = 0;
    const segs = Array.isArray(payload.segments) ? payload.segments : [];
    if (segs.length) {
      for (const seg of segs) {
        if (!seg || seg.type !== "html") continue;
        const text = String(seg.text || htmlToText(seg.html || "")).trim();
        if (!text) continue;
        const remain = LIMIT - used;
        if (remain <= 0) {
          cut += [...text].length;
          continue;
        }
        if ([...text].length > remain) {
          const kept = [...text].slice(0, remain).join("");
          parts.push({ html: textToHtml(kept), text: kept });
          cut += [...text].length - [...kept].length;
          used = LIMIT;
        } else {
          parts.push({ html: seg.html || textToHtml(text), text });
          used += [...text].length;
        }
      }
      return { parts, cut };
    }
    let raw = String(payload.body || "").trim();
    if (!raw && payload.markdown) {
      // 长文正常都会带 segments；万一只拿到 Markdown，至少把图片占位行去掉
      raw = String(payload.markdown)
        .replace(/!\[[^\]]*\]\(inkstream-img:[^)]*\)\n?/g, "")
        .trim();
    }
    const clipped = clipText(raw, LIMIT);
    if (clipped.text) parts.push({ html: textToHtml(clipped.text), text: clipped.text });
    return { parts, cut: clipped.cut };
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

  /**
   * 标题框现在的值：输入框读 value，contenteditable 标题读 innerText。
   * 只用来复核，不负责写。
   */
  function titleValueNow(selector) {
    const el = document.querySelector(selector);
    if (!el) return null;
    return isPlainField(el) ? el.value : (el.innerText || "").trim();
  }

  /**
   * 标题：等框出现 → 写 → 复核（最多 3 次）。和 writeTitleInput 一样要「等 + 验」，
   * 区别是 contenteditable 那种标题也能写（走 fillTitle 的粘贴路径）。
   *
   * 掘金踩过一次同样的坑之后才发现这是通病：编辑器和标题框都是页面后期挂载的，
   * 只 `querySelector` 看一眼，没看到就把标题跳过，回执还报成功。
   *
   * @returns {Promise<boolean>} 最终标题是不是这个值
   */
  async function fillTitleWhenReady(selector, title, { timeout = 12000 } = {}) {
    const wanted = String(title || "");
    if (!wanted || !selector) return true;
    const deadline = Date.now() + timeout;
    let el = null;
    while (Date.now() < deadline) {
      el = document.querySelector(selector);
      if (el && isVisible(el)) break;
      el = null;
      checkAborted();
      await sleep(200);
    }
    if (!el) return false;
    if (titleValueNow(selector) === wanted) return true;
    for (let i = 0; i < 3; i += 1) {
      const live = document.querySelector(selector) || el;
      await fillTitle(live, wanted);
      await sleep(250);
      if (titleValueNow(selector) === wanted) return true;
      checkAborted();
      el = document.querySelector(selector) || el;
    }
    return titleValueNow(selector) === wanted;
  }

  /**
   * 输框类标题：等框出现 → 写进去 → 回头确认还在，不在就再写一次。
   *
   * 掘金这类 SPA 的标题框和编辑器一起挂载，脚本刚跑到页面时可能还没有这个框；
   * 写完正文 / 传完图片时页面又可能重排一次。以前只 `querySelector` 看一眼，
   * 没看到就把标题跳过了（结果正文有、标题空），所以这里既等也校验。
   *
   * @returns {Promise<boolean>} 最终标题是不是这个值
   */
  async function writeTitleInput(selector, title, { timeout = 12000 } = {}) {
    const wanted = String(title || "");
    if (!wanted) return false;
    const deadline = Date.now() + timeout;
    let el = null;
    while (Date.now() < deadline) {
      el = document.querySelector(selector);
      if (el && isVisible(el)) break;
      el = null;
      checkAborted();
      await sleep(200);
    }
    if (!el) return false;
    const valueNow = () => {
      const cur = document.querySelector(selector);
      return cur ? cur.value : null;
    };
    if (valueNow() === wanted) return true;
    for (let i = 0; i < 3; i += 1) {
      const live = document.querySelector(selector) || el;
      setNativeValue(live, wanted);
      live.focus({ preventScroll: true });
      live.blur();
      await sleep(250);
      if (valueNow() === wanted) return true;
      checkAborted();
      el = document.querySelector(selector) || el;
    }
    return valueNow() === wanted;
  }

  /* ------------------------------------------------------------------ */
  /* 公众号贴图的标题                                                     */
  /*                                                                     */
  /* 2026-12 实测：标题已经换成 ProseMirror 覆盖层                        */
  /*   .title-editor-overlay > .title-editor__input > .ProseMirror        */
  /* 老版的那个 #title textarea 还在 DOM 里，但被设成 visibility:hidden、 */
  /* 高度 0——只是给旧的同步逻辑用的壳子。以前只往 #title 写 value，      */
  /* 覆盖层一直是空的，所以「页面上没标题、存的草稿也没标题」。           */
  /* 现在按「覆盖层 → 老输入框」的顺序写，写完都回读一次确认。            */
  /* ------------------------------------------------------------------ */
  const WX_PHOTO_TITLE_SEL = ".title-editor-overlay .ProseMirror";
  const WX_PHOTO_TITLE_MAX = 20; // 标题框计数显示 n/20，超了平台会截

  /** 按「字」截断（emoji、生僻字算一个），避免把代理对切一半 */
  function sliceChars(text, max) {
    const chars = [...String(text || "")];
    return chars.length > max ? chars.slice(0, max).join("") : chars.join("");
  }

  /** 标题现在显示的是什么：覆盖层读 innerText，老输入框读 value */
  function wxPhotoTitleNow() {
    const el = document.querySelector(WX_PHOTO_TITLE_SEL) || document.querySelector("#title");
    if (!el) return "";
    const raw = isPlainField(el) ? el.value : el.innerText || "";
    return raw.replace(/\s+/g, " ").trim();
  }

  /**
   * 写公众号贴图标题。
   * @returns {Promise<boolean>} 页面上最终是不是这个标题
   */
  async function writeWxPhotoTitle(title) {
    const want = String(title || "").replace(/\s+/g, " ").trim();
    if (!want) return true;
    if (wxPhotoTitleNow() === want) return true;
    // 先写覆盖层；老页面没有覆盖层，等不到再退到 #title 输入框
    for (const sel of [WX_PHOTO_TITLE_SEL, "#title"]) {
      const el = await waitFor(() => {
        const node = document.querySelector(sel);
        return node && isVisible(node) ? node : null;
      }, { timeout: 6000 });
      if (!el) continue;
      for (let i = 0; i < 2; i += 1) {
        await fillTitle(el, want);
        await sleep(250);
        if (wxPhotoTitleNow() === want) return true;
        checkAborted();
      }
    }
    return wxPhotoTitleNow() === want;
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
    // R8：任务已取消 / 超时：任何按钮都不点
    if (aborted) return { ok: false, label: "", error: abortError().message };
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
    if (delay > 0) setTimeout(() => !aborted && el.click(), delay);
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
      const url = await pasteImage(body, image, { timeout: 90000, scope: body });
      await waitDomQuiet(body, { quiet: 900, timeout: 20000 });
      if (await waitFor(() => count() > before, { timeout: 12000, interval: 300 })) return url;
      LOG("图片没插进正文，再试一次", image.filename, attempt);
    }
    throw new Error("图片没能插进正文：" + (image.filename || ""));
  }

  /** 等一张新图片出现（平台把图传进自家图床后 src 才会变成 https 地址） */
  async function waitForUploadedImage(before, { timeout = 60000, scope = document, errorSignal } = {}) {
    const result = await pollUpload(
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
      { timeout, interval: 500, stopWhen: errorSignal }
    );
    if (!result.value) throw new Error(result.stopped ? "图片上传失败" : "图片上传超时，平台可能没有响应");
    return result.value;
  }

  async function pasteImage(el, image, opts = {}) {
    const scope = opts.scope || document;
    const before = new Set([...scope.querySelectorAll("img")].map((i) => i.getAttribute("src") || ""));
    const file = await dataUrlToFile(image.dataUrl, image.filename);
    await pasteInto(el, { files: [file] });
    const errorSignal = typeof opts.errorSignal === "function" ? () => opts.errorSignal(before) : undefined;
    const url = await waitForUploadedImage(before, { timeout: opts.timeout || 60000, scope, errorSignal });
    // 有些编辑器上传完还要再渲染一次，等它稳定一下再继续下一段
    await sleep(opts.settle == null ? 700 : opts.settle);
    LOG("图片已上传", image.filename, "->", url.slice(0, 80));
    return url;
  }

  /**
   * Markdown 编辑器：先把每张图粘进编辑器拿到平台图床地址，再整体写入正文。
   *
   * 思否那类「图床很慢」的平台要传大图（实测 3MB 单张要 25–35 秒），默认 60 秒的等待容易把慢当成失败，
   * 所以这里开放三个选项：
   *   timeout    单张等多久（默认 60s）
   *   retries    超时后重贴几次（默认 0：掘金/博客园保持原样，失败即报错）
   *   beforeRetry 重贴前的清理回调（清空占位、关掉平台自己的报错弹窗）
   *   tolerate   某张最终失败时不再整篇抛错，而是跳过它继续（返回 failed 列表）
   * @returns {Promise<{urls: Record<string,string>, failed: Array<{image: object, error: string}>}>}
   */
  async function uploadImagesViaMarkdown({
    images,
    getValue,
    setValue,
    pasteTarget,
    extract,
    onProgress,
    timeout = 60000,
    retries = 0,
    beforeRetry,
    errorSignal,
    idleTimeout = 0,
    tolerate = false
  }) {
    const urls = {};
    const failed = [];
    for (const image of images) {
      let url = null;
      let lastError = "";
      for (let attempt = 0; attempt <= retries && !url; attempt++) {
        if (attempt > 0) {
          LOG("重试上传", image.filename, `第 ${attempt} 次`);
          if (beforeRetry) await beforeRetry(image, attempt);
        }
        try {
          setValue("");
          await sleep(150);
          const file = await dataUrlToFile(image.dataUrl, image.filename);
          await pasteInto(pasteTarget(), { files: [file] });
          // 不用 waitFor：平台自己弹了报错就该立刻重试，别傻等满 timeout
          const started = Date.now();
          const got = await pollUpload(() => extract(getValue() || "") || null, {
            timeout,
            interval: 400,
            stopWhen: () => (errorSignal && errorSignal()) || (idleTimeout > 0 && Date.now() - started >= idleTimeout)
          });
          url = got.value;
          if (!url) lastError = errorSignal && errorSignal() ? "平台报错了" : got.stopped ? "上传长时间没有进展" : `等了 ${Math.round(timeout / 1000)} 秒没拿到图床地址`;
        } catch (e) {
          lastError = e && e.message ? e.message : String(e);
          if (/取消|aborted/i.test(lastError)) throw e;
        }
      }
      if (url) {
        urls[image.id] = url;
        if (onProgress) onProgress(Object.keys(urls).length, images.length);
        LOG("图片已上传", image.filename, "->", url.slice(0, 80));
      } else {
        setValue("");
        failed.push({ image, error: lastError || "上传失败" });
        if (!tolerate) throw new Error("图片上传超时：" + image.filename);
        LOG("图片上传失败，已跳过", image.filename, lastError);
      }
    }
    return { urls, failed };
  }

  function markdownWithUrls(markdown, urls, images, { dropMissing = false } = {}) {
    let out = String(markdown || "");
    for (const image of images || []) {
      const url = urls[image.id];
      if (!url) {
        // 图没传上去：默认保持原样（调用方要么已抛错、要么自己处理）；
        // dropMissing 时把这行图片语法整段去掉，免得正文里留下一串 inkstream-img:id
        if (!dropMissing) continue;
        const missRe = new RegExp(
          "!\\[[^\\]]*\\]\\(inkstream-img:" + image.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[^)]*\\)\\n?",
          "g"
        );
        out = out.replace(missRe, "");
        continue;
      }
      // 图片后面可以跟 title（P1-9 图注）：`![alt](inkstream-img:id "图注")`，换地址时 title 原样留着
      const re = new RegExp(
        "!\\[([^\\]]*)\\]\\(inkstream-img:" +
          image.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
          '(\\s+"(?:[^"\\\\\\n]|\\\\.)*")?\\s*\\)',
        "g"
      );
      out = out.replace(re, (_m, alt, title) => `![${alt || image.filename || ""}](${url}${title || ""})`);
    }
    return out;
  }

  /**
   * 整篇 HTML，图片直接内嵌成 data: 的 <img>，交给编辑器自己转存图床。
   * 给「一次粘贴整篇」的编辑器用（什么值得买），段落和图的位置都由它按 HTML 顺序解析。
   */
  function segmentsToHtmlWithImages(segments, getImg) {
    return segments
      .map((seg) => {
        if (seg.type !== "image") return seg.html || "";
        const img = getImg(seg);
        if (!img || !img.dataUrl) return "";
        const alt = String(img.alt || img.filename || "").replace(/"/g, "&quot;");
        return `<img src="${img.dataUrl}" alt="${alt}">`;
      })
      .join("");
  }

  /** 平台占位图：什么值得买在上传中会先塞一张 loading gif，不能当成「已经传好」 */
  const IMG_PLACEHOLDER_RE = /^data:|loading_\d+\.gif|\/loading\/loading/i;

  /** 真·已经传到图床的图片数（占位图不算） */
  function readyImageCount(scope) {
    return [...scope.querySelectorAll("img")].filter((i) => {
      const src = i.getAttribute("src") || "";
      return /^https?:/i.test(src) && !IMG_PLACEHOLDER_RE.test(src);
    }).length;
  }

  /**
   * 把整篇文章拼成一段 HTML。
   * urls 给了就用平台图床地址，没给就退回 dataURL 内嵌（有些编辑器会自动转存到自家图床）。
   */
  function buildRichHtml(payload, urls = null) {
    const map = new Map((payload.images || []).map((i) => [i.id, i]));
    return (payload.segments || [])
      .map((seg) => {
        if (seg.type === "html") return seg.html;
        const img = map.get(seg.image && seg.image.id) || seg.image;
        if (!img) return "";
        const src = (urls && urls[img.id]) || img.dataUrl;
        if (!src) return "";
        const alt = String(seg.alt || img.filename || "").replace(/"/g, "");
        return `<p><img src="${src}" alt="${alt}"></p>`;
      })
      .join("");
  }

  /** 富文本编辑器：顺序粘贴 html / 图片 */
  function imageLookup(payload) {
    const map = new Map((payload.images || []).map((i) => [i.id, i]));
    return (seg) => (seg.image && map.get(seg.image.id)) || seg.image;
  }

  async function fillRich(cfg, payload, report = sendProgress) {
    const getImg = imageLookup(payload);
    const wantTitle = sliceChars(payload.title, cfg.maxTitle || 100);
    // 标题框可能比正文晚挂载（SPA）：等它出现再写、写完复核。
    // 以前是 `querySelector` 看一眼，没看到就跳过 —— 正文有、标题空，回执还报成功
    let titleOk = await fillTitleWhenReady(cfg.title, wantTitle, { timeout: cfg.titleTimeout || 12000 });
    if (titleOk && wantTitle) {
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

    // 清掉可能存在的旧草稿内容，保证只留本次文章。
    // pasteWhole 的平台不用这套：它的编辑器不认 execCommand 的删除，改为「全选后粘贴替换」
    if (cfg.clearBefore && !cfg.pasteWhole) {
      bodyEl.focus({ preventScroll: true });
      document.execCommand("selectAll");
      document.execCommand("delete");
      await sleep(300);
    }

    const htmlSegs = payload.segments.filter((s) => s.type === "html");
    let htmlIdx = 0;
    let imgCount = 0;
    // 某张图平台没接住（知乎偶尔会直接显示「上传失败」）：记下来接着填下一段，
    // 别为一张图把整篇判成「没推成功」——内容其实已经在编辑页里了
    const failedImages = [];
    const wholeWarnings = [];

    if (cfg.pasteWhole) {
      // 整篇一次粘贴：有的编辑器（什么值得买）不按逐段的方式工作——
      // 单独粘的图片节点会被丢掉，走文件粘贴则是上传完全部堆到正文末尾、顺序还反。
      // 把带 data: 图片的整篇 HTML 一次粘进去，段落和图的位置由编辑器按顺序解析，
      // 图片再由它自己转存到图床。
      const wantImgs = payload.segments.filter((s) => s.type === "image" && getImg(s)).length;
      report({ stage: "text", current: 1, total: 1 });
      const html = segmentsToHtmlWithImages(payload.segments, getImg);
      const before = readyImageCount(getBody());
      // 编辑器不吃 execCommand 的「全选 / 删除」（后台标签页里连选区都建不起来），
      // 所以这里只负责把整篇填进去；草稿里本来就有内容时如实说出来，别装作已替换
      const hadContent = !!(getBody().innerText || "").trim() || !!getBody().querySelector("img");
      await pasteInto(getBody(), { html, text: payload.body || "" });
      if (hadContent) {
        wholeWarnings.push("草稿里原来就有内容，墨川没有清掉，是在它后面接着填的，保存前去草稿箱确认一下");
      }
      if (wantImgs) {
        report({ stage: "image", current: 0, total: wantImgs });
        await waitFor(() => readyImageCount(getBody()) >= before + wantImgs, {
          timeout: cfg.imageTimeout || 90000,
          interval: 500
        });
        imgCount = Math.min(wantImgs, Math.max(0, readyImageCount(getBody()) - before));
        if (imgCount < wantImgs) {
          wholeWarnings.push(`${wantImgs - imgCount} 张图片没传上去，位置空着，保存前自己补一下`);
        }
        report({ stage: "image", current: imgCount, total: wantImgs });
      }
      await sleep(cfg.imageSettle == null ? 900 : cfg.imageSettle);
    } else {
      for (const seg of payload.segments) {
        if (seg.type === "html") {
          htmlIdx += 1;
          let html = seg.html;
          if (cfg.spacer && htmlIdx < htmlSegs.length) html += "<p><br></p>";
          report({ stage: "text", current: htmlIdx, total: htmlSegs.length });
          await pasteInto(getBody(), { html, text: seg.text || htmlToText(html) });
          await sleep(cfg.blockDelay || 550);
        } else if (seg.type === "image") {
          const img = getImg(seg);
          report({ stage: "image", current: imgCount, total: payload.images.length });
          try {
            const opts = {
              timeout: cfg.imageTimeout || 60000,
              settle: cfg.imageSettle == null ? 700 : cfg.imageSettle,
              errorSignal: cfg.imageError
            };
            await pasteImage(getBody(), img, opts);
            imgCount += 1;
          } catch (e) {
            // 用户点了停止 / 被叫停：照旧往外抛，别把中止当成「图片失败」吞掉
            if (e && e.inkstreamAborted) throw e;
            failedImages.push((img && img.filename) || (seg.image && seg.image.filename) || "一张图");
            LOG("这张图没传上去", (img && img.filename) || "", String((e && e.message) || e));
          }
          report({ stage: "image", current: imgCount, total: payload.images.length });
          await sleep(cfg.imageDelay || 700);
        }
      }
    }

    // 收尾：把选区收成末尾的光标，避免整篇文字被选中
    try {
      bodyEl.focus({ preventScroll: true });
      caretToEnd(bodyEl);
    } catch (e) {
      /* ignore */
    }

    // 填图 / 长正文要几十秒，页面可能重排把标题擦掉：结束前再确认一次，不对就补写
    if (wantTitle && titleValueNow(cfg.title) !== wantTitle) {
      const again = await fillTitleWhenReady(cfg.title, wantTitle, { timeout: 5000 });
      if (again) {
        titleOk = true;
        report({ stage: "title" });
      } else {
        titleOk = false;
      }
    }

    let saveInfo = { clicked: false };
    if (cfg.saveTexts && cfg.saveTexts.length) {
      report({ stage: "save" });
      saveInfo = await clickSaveDraft(cfg.saveTexts, cfg.saveAllow || SAVE_ALLOW);
    }
    // 有哪件事没做成都要说出来，别让回执全绿、打开草稿才发现缺东西
    const warnings = [
      imageWarning(failedImages),
      ...wholeWarnings,
      saveInfo.warning || "",
      titleOk ? "" : "标题没能填进去，保存前自己补一下"
    ].filter(Boolean);

    // 配置了保存按钮但没能点下去：内容填了，草稿并没有存成，按失败报给用户
    if (cfg.saveTexts && cfg.saveTexts.length && !saveInfo.clicked) {
      return {
        ok: false,
        error: `已填入内容，但没有点保存：${saveInfo.warning || "没找到保存草稿按钮，已停止（没有点击任何按钮）"}`,
        detail: { images: imgCount, saved: false, warning: warnings.length ? warnings.join("；") : null }
      };
    }
    return {
      ok: true,
      message: `已填入草稿：${sizeWords(charCount(payload.markdown))}、${imgCount} 张图片${saveInfo.clicked ? "，已点保存草稿" : ""}`,
      detail: {
        images: imgCount,
        // saveTexts 为空的平台（掘金 / 思否 / 51CTO / 知乎）由编辑器自动存草稿
        saved: cfg.saveTexts && cfg.saveTexts.length ? !!saveInfo.clicked : true,
        warning: warnings.length ? warnings.join("；") : null
      }
    };
  }

  /** 有图没传上去时的一句话；没有就返回空串（调用方拿它决定要不要在回执下面提示） */
  function imageWarning(failed) {
    if (!failed || !failed.length) return "";
    const names = failed.slice(0, 3).join("、");
    return `${failed.length} 张图片没传上去（${names}${failed.length > 3 ? " 等" : ""}），位置空着，保存前自己补一下`;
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

  /** 博客园右上角「编辑器: xxx」里的当前编辑器名 */
  function cnblogsEditorLabel() {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      /^编辑器\s*[:：]/.test((b.innerText || "").trim())
    );
    return btn ? (btn.innerText || "").trim().replace(/^编辑器\s*[:：]\s*/, "") : "";
  }

  /** 博客园图片地址可能是 https、// 开头或站内相对路径，统一成可直接写进草稿的地址 */
  function cnblogsImageUrl(url) {
    const s = String(url || "").trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith("//")) return "https:" + s;
    try {
      return new URL(s, location.origin).href;
    } catch (e) {
      return s;
    }
  }

  /**
   * 51CTO 的 WuKong 编辑器实例藏在 Vue 组件树里。
   * 拿到它以后可以直接 setHtml 整篇写入，顺序不会乱，
   * 内嵌的 data: 图片也会走编辑器自己的上传器传到 s2.51cto.com。
   */
  function findCto51Engine() {
    const app = document.querySelector("#appCeramics");
    const root =
      app &&
      app.__vue_app__ &&
      app.__vue_app__._container &&
      app.__vue_app__._container._vnode &&
      app.__vue_app__._container._vnode.component;
    if (!root) return null;
    const seen = new Set();
    let budget = 800;
    const check = (comp) => {
      if (!comp || seen.has(comp) || budget-- <= 0) return null;
      seen.add(comp);
      const candidates = [
        comp.setupState && comp.setupState.engine,
        comp.props && comp.props.engine,
        comp.ctx && comp.ctx.engine
      ];
      for (const engine of candidates) {
        if (engine && typeof engine.setHtml === "function" && typeof engine.getHtml === "function") return engine;
      }
      const vnode = comp.subTree;
      const visit = (vn) => {
        if (!vn) return null;
        if (vn.component) {
          const hit = check(vn.component);
          if (hit) return hit;
        }
        if (Array.isArray(vn.children)) {
          for (const child of vn.children) {
            const hit = visit(child);
            if (hit) return hit;
          }
        }
        if (vn.suspense && vn.suspense.activeBranch) return visit(vn.suspense.activeBranch);
        return null;
      };
      return visit(vnode);
    };
    return check(root);
  }

  /**
   * 51CTO 的 WuKong 在 setHtml 里把 dataURL 转成 File 时没把 ext 传对：
   * 图片明明是 JPEG，getUploadConfig 却带 ext=image/png，服务端直接回「参数错误」。
   * 这里只在上传这一小段时间，把 getUploadConfig 的 ext 按文件名改成对应的 MIME。
   */
  function patchCto51UploadExt() {
    const proto = XMLHttpRequest.prototype;
    const origOpen = proto.open;
    const origSend = proto.send;
    const mimeFor = (name) => {
      const ext = String(name || "").toLowerCase().split(".").pop();
      if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
      if (ext === "png") return "image/png";
      if (ext === "gif") return "image/gif";
      if (ext === "webp") return "image/webp";
      if (ext === "svg") return "image/svg+xml";
      return "";
    };
    proto.open = function (method, url, ...rest) {
      try {
        this.__inkstreamUploadUrl = String(url || "");
      } catch (e) {
        /* ignore */
      }
      return origOpen.call(this, method, url, ...rest);
    };
    proto.send = function (body) {
      try {
        const url = this.__inkstreamUploadUrl || "";
        if (/\/getUploadConfig\b/.test(url) && typeof body === "string") {
          const params = new URLSearchParams(body);
          const mime = mimeFor(params.get("name"));
          if (mime && params.get("ext") !== mime) {
            params.set("ext", mime);
            body = params.toString();
          }
        } else if (/\.myqcloud\.com(?:\/|$)/i.test(url) && body instanceof FormData) {
          // WuKong 新建的 File 没带 type，COS 里的 content-type 会被默认成 image/png；
          // JPEG 的策略要求 image/jpeg，必须把表单字段和文件本身的 type 一起改掉。
          const file = body.get("file");
          const mime = mimeFor(file && file.name);
          if (mime && (body.get("content-type") !== mime || (file && file.type !== mime))) {
            const next = new FormData();
            for (const [key, value] of body.entries()) {
              if (key === "content-type") next.append(key, mime);
              else if (key === "file" && value instanceof File) next.append(key, new File([value], value.name, { type: mime }));
              else next.append(key, value);
            }
            body = next;
          }
        }
      } catch (e) {
        /* ignore */
      }
      return origSend.call(this, body);
    };
    return () => {
      proto.open = origOpen;
      proto.send = origSend;
    };
  }

  /* ---------------- 视频发布用的小工具 ---------------- */

  const VIDEO_MISSING = "视频没有送到页面里（墨川的页面脚本可能是旧版），刷新插件后重推";

  function videoFileOf(payload) {
    const f = payload && payload.videoFile;
    return f instanceof Blob && f.size ? f : null;
  }

  function pageText() {
    return (document.body && document.body.innerText) || "";
  }

  function videoNeedsInfo(warning) {
    return {
      ok: false, error: `视频已填入，草稿未保存。${warning}`,
      detail: { video: true, saved: false, needsInfo: true, warning }
    };
  }

  // 保存按钮被点击只证明发出了操作。提示可能只出现一瞬，不能睡几秒后凭没有弹窗判断成功。
  async function videoSaveResult(before, timeout = 12000) {
    const saved = /保存成功|暂存成功|已保存|已存入草稿箱|draft (?:was )?saved|saved (?:as a draft|to drafts)/i;
    const issue = /(?:请|需要|未|没有).{0,10}(?:选择|上传|设置|添加|填写).{0,8}(?:封面|标题)|(?:封面|标题).{0,8}(?:必填|不能为空)|(?:没(?:有|能)?|未能?)(?:成功)?保存|保存未成功|保存失败|暂存失败|failed to save/i;
    const result = await waitFor(() => {
      const text = pageText();
      const dialog = [...document.querySelectorAll(".weui-desktop-dialog, .weui-desktop-modal, [role=dialog], [class*=dialog]")]
        .find((m) => isVisible(m) && /保存|封面|确认|失败|错误|转码/.test(m.innerText || "") &&
          !before.includes(m.innerText) && !saved.test(m.innerText));
      if (dialog) return videoNeedsInfo((dialog.innerText || "").replace(/\s+/g, " ").slice(0, 140));
      const warning = newNotice(issue, before, text);
      if (warning) return videoNeedsInfo(warning);
      return newNotice(saved, before, text) ? { ok: true } : null;
    }, { timeout, interval: 350 });
    return result || {
      ok: false, uncertain: true, timeout: true, detail: { video: true },
      error: "视频已填入，未收到保存回执，请先到平台核对草稿"
    };
  }

  /** 页面上「上传中 xx%」这类文字里的百分比（找不到返回 null） */
  function percentNear(re) {
    const text = pageText();
    const lines = text.split(/\n/).filter((l) => re.test(l) || /\d{1,3}(\.\d+)?\s*%/.test(l));
    for (const l of lines) {
      const m = l.match(/(\d{1,3})(?:\.\d+)?\s*%/);
      if (m && Number(m[1]) <= 100) return Number(m[1]);
    }
    return null;
  }

  /**
   * 等视频传完：done() 为真就算完，failed() 返回非空文字就算失败。
   * 每 2 秒报一次进度（bridge 靠它续命，不会把慢上传判成卡死）。最多等 60 分钟。
   */
  async function waitVideoUpload({ report, done, failed, percent, timeout = 60 * 60 * 1000 }) {
    const deadline = Date.now() + timeout;
    let sawPercent = false;
    while (Date.now() < deadline) {
      checkAborted();
      const bad = failed && failed();
      if (bad) return { ok: false, error: `平台提示：${bad}` };
      const pct = percent ? percent() : null;
      if (pct != null) sawPercent = true;
      if (done()) return { ok: true };
      // 显示过百分比、现在到 100 且不再显示「上传中」也算完
      if (sawPercent && pct === 100) {
        await sleep(2000);
        if (done() || (percent && percent() == null)) return { ok: true };
      }
      report({ stage: "video", ratio: pct != null ? Math.min(0.99, pct / 100) * 0.7 : -1, text: pct != null ? "" : "上传视频" });
      await sleep(2000);
    }
    return { ok: false, error: "视频上传超过 60 分钟还没完成，墨川先停手了；页面里的上传可能还在继续" };
  }

  /* ---------------- B 站视频投稿 ---------------- */

  // 存稿成功后创作中心会立即跳到草稿箱。监听本轮新出现的提示，避免轮询错过跳转前的回执。
  async function saveBilibiliDraft(report) {
    const button = document.querySelector(".video-up-app .submit-container .submit-draft");
    if (!isVisible(button) || button.matches(':disabled, [aria-disabled="true"], .btn-disabled, .btn-loading') || buttonLabel(button) !== "存草稿") {
      return {
        ok: true, message: "B 站视频已上传，当前无法自动存草稿。请在投稿页核对封面、创作声明、分区和标签后手动保存",
        detail: { video: true, saved: false, waiting: true, waitingStage: "editor" }
      };
    }
    report({ stage: "save" });
    const before = pageText();
    return new Promise((resolve) => {
      const finish = (result) => {
        clearTimeout(timer);
        observer.disconnect();
        resolve(result);
      };
      const observer = new MutationObserver(() => {
        const text = pageText();
        const problem = newNotice(/草稿箱已达到上限/, before, text) ||
          newNotice(/该视频还未上传完成|确认保存草稿吗|不支持保存草稿|(?:草稿)?保存失败|未能?保存成功|请先上传封面|请(?:选择|填写)(?:创作声明|分区|标签)/, before, text);
        if (problem) return finish(videoNeedsInfo(`B 站提示「${problem}」，请在投稿页核对`));
        if (newNotice(/已存入草稿箱|稿件已成功存入草稿箱/, before, text)) {
          finish({
            ok: true, message: "已存入 B 站草稿箱。投稿前请确认封面、创作声明、分区和标签",
            detail: { video: true, saved: true }
          });
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      const timer = setTimeout(() => finish({
        ok: false, uncertain: true, timeout: true, error: "已点「存草稿」，未收到保存回执，请先到 B 站草稿箱核对"
      }), 15000);
      const hit = safeClick(button, { allow: /^存草稿$/ });
      if (!hit.ok) finish(videoNeedsInfo(hit.error));
    });
  }

  async function fillBilibiliVideo(payload, report = sendProgress) {
    const file = videoFileOf(payload);
    if (!file) return { ok: false, error: VIDEO_MISSING };
    const login = { ok: false, loginRequired: true, error: "请先在这个浏览器里登录 B 站创作中心，再回来重推" };
    // 创作中心还有字幕、封面、追加分 P 等文件框，只向新投稿的入口交一份文件。
    const entry = await waitFor(() => {
      if (/扫码登录|登录后投稿|请先登录/.test(pageText())) return login;
      const tip = document.querySelector(".video-entrance .entrance-tip .tip-text")?.innerText?.trim();
      if (/无法使用投稿|实名认证|已被禁用/.test(tip)) return { ok: false, error: `B 站提示「${tip.slice(0, 100)}」` };
      if (document.querySelector(".video-up-app .file-item-content")) return { ok: false, error: "B 站投稿页已有视频，请先处理当前稿件" };
      const input = document.querySelector('.video-entrance .bcc-upload-wrapper input[type="file"]');
      return input && !input.disabled && /mp4|mov|video/i.test(input.accept) ? { input } : null;
    }, { timeout: 30000, interval: 500 });
    if (!entry) return { ok: false, error: "未找到 B 站视频上传入口，请检查创作中心的投稿权限" };
    if (!entry.input) return entry;
    report({ stage: "video", ratio: 0 });
    setFiles(entry.input, [file]);

    // 百分比到 100% 之后还要合并。只认文件行明确的成功状态，跳过页脚「无需等待上传完成」等提示。
    const started = Date.now();
    let row;
    const up = await waitFor(() => {
      const rows = document.querySelectorAll(".video-up-app .file-item-content");
      if (rows.length > 1 || (row && rows[0] !== row) || document.querySelectorAll(".video-up-app .task-list .task").length > 1) {
        return { ok: false, error: "B 站投稿列表有变化，已停止填写，请在页面核对视频" };
      }
      row = rows[0];
      const failure = row ? row.querySelector(".file-item-content-status .fail") : document.querySelector(".toaster-v2-wrp.error");
      if (failure) {
        const error = failure.innerText.trim().slice(0, 120);
        return /登录/.test(error) ? login : { ok: false, error: `B 站上传失败：${error}` };
      }
      if (!row && Date.now() - started > 30000) return { ok: false, error: "B 站没有开始上传，请检查视频格式和投稿权限" };
      if (row?.querySelector(".file-item-content-status .success")) return { ok: true };
      const pct = parseFloat(row?.querySelector(".progress-text")?.textContent);
      report({ stage: "video", ratio: Number.isFinite(pct) ? Math.min(0.99, pct / 100) : -1 });
      return null;
    }, { timeout: 60 * 60 * 1000, interval: 1500 });
    if (!up) return { ok: false, error: "B 站上传超过 60 分钟，请在投稿页检查上传进度" };
    if (!up.ok) return up;

    const clip = (value, max) => String(value || "").trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    const title = clip(payload.title, 80);
    const desc = clip(payload.body, 2000).replace(/\r\n?/g, "\n");
    const titleSelector = ".video-up-app .video-title-content input";
    if (title) {
      report({ stage: "title" });
      if (!await writeTitleInput(titleSelector, title)) return videoNeedsInfo("B 站标题未写入，请手动填写");
    }
    if (desc) {
      report({ stage: "text" });
      const editor = await waitFor(() => document.querySelector('.video-up-app .desc-container .ql-editor[contenteditable="true"]'), { timeout: 12000 });
      if (!editor) return videoNeedsInfo("没有找到 B 站简介框，请手动填写");
      // 简介和动态都有 Quill 编辑器。简介只在 user 来源的 text-change 事件里同步到稿件。
      const quill = editor.parentElement.__quill || editor.closest(".archive-info-editor")?.__vue__?.quill;
      if (quill?.setText) quill.setText(desc, "user");
      else await typeIntoRich(editor, desc);
      const matches = () => {
        const actual = quill?.getText ? quill.getText().replace(/\n$/, "") : editor.innerText.trim();
        const counter = editor.closest(".desc-container")?.querySelector(".mention-max span");
        return editor.isConnected && actual === desc && (!counter || Number(counter.textContent) === desc.length);
      };
      if (!await waitFor(matches, { timeout: 3000, interval: 150 })) return videoNeedsInfo("B 站简介与原稿不符，请手动核对");
    }
    if (!row.isConnected || document.querySelectorAll(".video-up-app .file-item-content").length !== 1 ||
        (title && titleValueNow(titleSelector) !== title)) return videoNeedsInfo("B 站视频或标题有变化，请核对当前稿件");
    return saveBilibiliDraft(report);
  }

  /** 小红书正文：带 #话题 时按原顺序交替写文字和话题（图文、视频笔记共用） */
  async function xhsWriteBody(bodyEl, body, report) {
    const out = { done: 0, total: 0, failed: [] };
    if (!body) return out;
    const { parts, total } = splitTopics(body);
    out.total = total || 0;
    report({ stage: "text" });
    if (!parts) {
      bodyEl.focus({ preventScroll: true });
      await sleep(150);
      await pasteInto(bodyEl, { html: textToHtml(body), text: body });
      await sleep(900);
      return out;
    }
    for (const part of parts) {
      if (part.type === "text") {
        await xhsInsertText(bodyEl, part.text);
        continue;
      }
      report({ stage: "topic", current: out.done + out.failed.length, total: out.total });
      const res = await xhsInsertTopic(bodyEl, part.tag);
      if (res.ok) out.done += 1;
      else out.failed.push(part.tag);
      await sleep(400);
    }
    return out;
  }

  /* ---------------- 掘金沸点 ---------------- */

  // 沸点广场同时展示其他人的帖子，不能在整页找「发布」或用整页文字判断成功。
  // 掘金在点发布时才上传图片，上传期间编辑器会加遮罩。只点一次，等明确回执。
  async function publishJuejinPin(root, editor, report) {
    const button = root.querySelector(".pin-toolbar .submit button");
    if (!isVisible(button) || !button.classList.contains("active") || root.querySelector(".cover")) {
      return { ok: false, error: "沸点发布按钮未就绪，请在掘金检查内容" };
    }
    const messages = ".byte-message, .alert-list .alert";
    const seen = new Set(document.querySelectorAll(messages));
    report({ stage: "publish" });
    const click = publishClick(button, /^发布$/, "自动发布沸点");
    if (!click.ok) return click;
    let success = false;
    const keepAlive = setInterval(() => report({ stage: "publish" }), 6000);
    try {
      const result = await waitFor(() => {
        for (const el of document.querySelectorAll(messages)) {
          if (seen.has(el)) continue;
          const text = el.textContent.trim();
          if (/发布沸点成功|发布成功！恭喜达成首次发布沸点任务/.test(text)) success = true;
          if (el.matches(".alert.error") || /图片上传失败|发布沸点失败/.test(text)) {
            return { ok: false, error: `掘金提示「${text.slice(0, 100)}」，请先核对我的沸点再重试` };
          }
        }
        if (success && !editor.textContent.trim() && !root.querySelector(".preview-image")) return { ok: true };
        return null;
      }, { timeout: 60000, interval: 250 });
      return result || { ok: false, uncertain: true, timeout: true, error: "已点发布，但未确认掘金沸点发布成功，请先核对我的沸点，避免重复发布" };
    } finally {
      clearInterval(keepAlive);
    }
  }

  async function fillJuejinPin(payload, report = sendProgress) {
    if (payload.kind !== "photo") return { ok: false, error: "掘金沸点只支持图文推送" };
    const all = payload.images || [];
    const images = all.slice(0, 9);
    const full = composeText(payload).replace(/\r\n?/g, "\n");
    // 掘金按 JS 字符串长度计数，截断时不要留下半个 emoji。
    const text = full.slice(0, 1000).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    if (!text || !images.length) return { ok: false, error: "掘金沸点需要文字和至少一张图片" };

    const editor = await waitFor(() =>
      [...document.querySelectorAll('.pin-editor .rich-editor[contenteditable="true"]')].find(isVisible)
    );
    if (!editor) return { ok: false, error: "没有找到掘金沸点编辑框，请确认已打开沸点广场" };
    const root = editor.closest(".pin-editor");
    // 等页面挂载完毕。新账号可能会异步插入默认的「#新人报道#」话题。
    await waitDomQuiet(editor, { quiet: 500, timeout: 2500 });
    checkAborted();
    if (root.querySelector(".loginmask")) {
      return { ok: false, loginRequired: true, error: "请先登录稀土掘金并按平台要求绑定手机号，再推送沸点" };
    }
    const existing = editor.textContent.trim();
    const preset = existing === "#新人报道#" && editor.querySelector('[data-node="theme"]');
    if ((existing && !preset) || root.querySelector(".preview-image, .preview-link")) {
      return { ok: false, error: "掘金沸点编辑框已有内容，墨川没有覆盖，请先处理后再推" };
    }

    report({ stage: "text" });
    editor.focus();
    editor.textContent = text;
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    // 计数是掘金根据实际提交内容计算的，单看 contenteditable 的 DOM 无法确认平台收到了输入。
    const textReady = () =>
      editor.isConnected && editor.textContent === text &&
      root.querySelector(".word-counter")?.textContent.trim() === `${text.length}/1000`;
    if (!(await waitFor(textReady, { timeout: 3500, interval: 100 }))) {
      return { ok: false, error: "掘金沸点正文或字数与原稿不符，请在页面检查" };
    }

    // 站点异步检查每个文件，逐张交给上传器并核对预览，避免图片乱序或漏图。
    const previews = () => [...root.querySelectorAll(".editor-body .image .preview-image img")];
    const ready = (img) => img?.complete && img.naturalWidth > 0;
    report({ stage: "image", current: 0, total: images.length });
    for (const [i, image] of images.entries()) {
      const input = root.querySelector('.pin-toolbar .photo-uploader input[type="file"]');
      if (!input || !image.dataUrl) return { ok: false, error: `无法添加第 ${i + 1} 张图片，请在沸点编辑框手动补图` };
      const file = await dataUrlToFile(image.dataUrl, image.filename);
      if (!file.size || file.size > 5 * 1024 * 1024 || !/^image\/(jpe?g|png|gif|webp)$/i.test(file.type)) {
        return { ok: false, error: `第 ${i + 1} 张图片不符合掘金要求，请使用 5 MB 以内的 JPG、PNG、GIF 或 WebP` };
      }
      setFiles(input, [file]);
      const loaded = await waitFor(() => ready(previews()[i]), { timeout: 10000, interval: 150 });
      if (!loaded) return { ok: false, error: `掘金沸点第 ${i + 1} 张图片没有显示，请检查图片后再发布` };
      report({ stage: "image", current: i + 1, total: images.length });
    }
    const shown = previews();
    if (!textReady() || shown.length !== images.length || !shown.every(ready)) {
      return { ok: false, error: "沸点编辑框里的文字或图片发生了变化，请手动核对后发布" };
    }
    const cut = full.length - text.length;
    const message = `已填入掘金沸点，附图 ${shown.length} 张` +
      (all.length > shown.length ? `，超过上限的 ${all.length - shown.length} 张没放` : "") +
      (cut ? `，文字截掉 ${cut} 字` : "");
    const detail = { images: shown.length, cut, saved: false };
    if (payload.autoPublish !== true) {
      return { ok: true, message, detail: { ...detail, waiting: true, waitingLabel: "已填好待发布" } };
    }
    const pub = await publishJuejinPin(root, editor, report);
    if (!pub.ok) return { ok: false, timeout: !!pub.timeout, error: pub.error, detail: { ...detail, published: false, uncertain: !!pub.uncertain, autoPublishError: pub.error } };
    return { ok: true, message: message + "，已自动发布", detail: { ...detail, published: true } };
  }

  /* ---------------- 观猹（猹馆） ---------------- */

  const WATCHA_TITLE_MAX = 32;
  const WATCHA_PHOTO_MAX_IMAGES = 18;

  function watchaHasToken() {
    try {
      return !!localStorage.getItem("watcha.accessToken");
    } catch (e) {
      return false;
    }
  }

  function watchaComposerDialog() {
    const list = [...document.querySelectorAll('[role="dialog"], .p-dialog, dialog')].filter(isVisible);
    for (const dlg of list) {
      if (dlg.querySelector('input[placeholder="标题 *"]')) return dlg;
      if (/创建帖子/.test((dlg.innerText || "").slice(0, 200))) return dlg;
    }
    return null;
  }

  function watchaModeEl(dlg, label) {
    if (!dlg) return null;
    return (
      [...dlg.querySelectorAll("div")].find((el) => {
        const cls = String(el.className || "");
        return cls.includes("cursor-pointer") && (el.innerText || "").trim() === label;
      }) || null
    );
  }

  function watchaModeActive(dlg, label) {
    const el = watchaModeEl(dlg, label);
    return !!(el && String(el.className || "").includes("text-primary"));
  }

  function watchaEditor(dlg) {
    if (!dlg) return null;
    return [...dlg.querySelectorAll(".ProseMirror")].find(isVisible) || null;
  }

  async function watchaWriteTitle(dlg, title) {
    for (let i = 0; i < 3; i += 1) {
      checkAborted();
      const input = dlg.querySelector('input[placeholder="标题 *"]');
      if (!input) return false;
      if (input.value === title) return true;
      setNativeValue(input, title);
      input.focus({ preventScroll: true });
      input.blur();
      await sleep(250);
      const cur = dlg.querySelector('input[placeholder="标题 *"]');
      if (cur && cur.value === title) return true;
      dlg = watchaComposerDialog() || dlg;
    }
    return false;
  }

  /** 打开「创建帖子」弹窗；观猹会把上次没发的内容自动放回草稿，先清掉本地草稿保证干净 */
  async function watchaOpenComposer(report) {
    let dlg = watchaComposerDialog();
    if (dlg) return dlg;
    report({ stage: "open" });
    try {
      Object.keys(localStorage)
        .filter((k) => k === "watcha.createPostContentDraft" || k.startsWith("watcha.createPostContentDraft:"))
        .forEach((k) => localStorage.removeItem(k));
    } catch (e) {
      /* ignore */
    }
    const findDirect = () => findClickable(["发个帖子"]);
    const findTrigger = () =>
      [...document.querySelectorAll("button")].find(
        (b) => isVisible(b) && (b.getAttribute("aria-label") || b.innerText || "").trim() === "发布"
      ) || null;
    const control = await waitFor(() => findDirect() || findTrigger(), { timeout: 15000, interval: 300 });
    if (control) {
      const nowDirect = findDirect();
      if (nowDirect) {
        nowDirect.click();
      } else {
        // 侧栏「发布」→「发猹馆」
        control.click();
        const item = await waitFor(
          () =>
            [...document.querySelectorAll("button")].find(
              (b) => isVisible(b) && /^发猹馆/.test((b.innerText || "").trim())
            ) || null,
          { timeout: 6000, interval: 200 }
        );
        if (item) item.click();
      }
    }
    dlg = await waitFor(watchaComposerDialog, { timeout: 12000, interval: 300 });
    return dlg;
  }

  async function watchaSetMode(dlg, mixed) {
    const label = mixed ? "图文混排" : "普通模式";
    if (watchaModeActive(dlg, label)) return dlg;
    const el = watchaModeEl(dlg, label);
    if (!el) throw new Error(`没找到观猹的「${label}」切换，页面可能改版了`);
    el.click();
    const ready = await waitFor(
      () => {
        const cur = watchaComposerDialog();
        return cur && watchaModeActive(cur, label) ? cur : null;
      },
      { timeout: 8000, interval: 200 }
    );
    if (!ready) throw new Error(`观猹没能切到「${label}」模式，可能还有旧的草稿内容没清掉`);
    return ready;
  }

  /** 观猹的图片上传：贴到编辑器里，让站点自己的上传器传进它自己的图床；顺带认一下上传失败提示 */
  async function watchaPasteImage(editor, image, scope, { timeout = 60000 } = {}) {
    if (!editor) throw new Error("观猹正文编辑区没有出现");
    if (!image || !image.dataUrl) throw new Error("推送载荷里缺这张图片");
    const file = await dataUrlToFile(image.dataUrl, image.filename);
    const srcs = () => [...scope.querySelectorAll("img")].map((i) => i.getAttribute("src") || "");
    const before = new Set(srcs());
    const toastSel = '[role="alert"], .p-toast-message, .p-toast, .p-message';
    const seenToasts = new Set([...document.querySelectorAll(toastSel)]);
    await pasteInto(editor, { files: [file] });
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      checkAborted();
      for (const img of scope.querySelectorAll("img")) {
        const raw = img.getAttribute("src") || "";
        if (!raw || before.has(raw)) continue;
        if (/^https?:\/\//i.test(raw) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(raw)) {
          await sleep(700);
          return raw;
        }
      }
      const bad = [...document.querySelectorAll(toastSel)].find(
        (el) =>
          isVisible(el) &&
          !seenToasts.has(el) &&
          /宽高比|高宽比|上传失败|图片.*(失败|不符|无法)|最多可上传/.test(el.innerText || "")
      );
      if (bad) {
        const msg = (bad.innerText || "").replace(/\s+/g, " ").trim().slice(0, 100);
        throw new Error(msg || "图片上传失败");
      }
      await sleep(400);
    }
    throw new Error(`图片上传超时：${image.filename || ""}`);
  }

  function watchaWaitingResult(message, detail) {
    return {
      ok: true,
      message,
      detail: { saved: false, waiting: true, waitingLabel: "停在发布前", ...detail }
    };
  }

  const adapters = {
    juejin_pin: fillJuejinPin,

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

      await fillTitle(titleEl, sliceChars(payload.title, 64));
      report({ stage: "title" });
      await sleep(400);

      const segs = payload.segments || [];
      const htmlSegs = segs.filter((s) => s.type === "html");
      const imgSegs = segs.filter((s) => s.type === "image");
      const uploaded = [];
      const verifyImages = () => {
        if (!uploaded.length) return;
        const urls = [...(getBody()?.querySelectorAll("img") || [])].map(img => img.getAttribute("src"));
        const actual = urls.filter(url => uploaded.includes(url));
        if (actual.length !== uploaded.length || actual.some((url, i) => url !== uploaded[i])) {
          throw new Error(`公众号正文图片缺失或顺序变化：核对到 ${actual.length}/${uploaded.length} 张`);
        }
      };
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
          uploaded.push(await pasteImageVerified(body, getImg(seg), seg));
          imgCount += 1;
          reportSeg("image", imgCount, imgSegs.length);
        }
        doneSegs += 1;
      }

      verifyImages();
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

      if (saved) verifyImages();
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
        message: `已填入公众号草稿：${sizeWords(charCount(payload.markdown))}、${imgCount} 张图片${saved ? "，已保存草稿" : ""}`,
        detail: { images: imgCount, saved, warning }
      };
    },

    /* 掘金：ByteMD + CodeMirror 5 */
    async juejin(payload, report = sendProgress) {
      const TITLE_SEL = "input.title-input, textarea.title-input";
      const wantTitle = sliceChars(payload.title, 100);
      // 先等编辑器挂载：标题框和它一起渲染，等它就是等页面稳定
      const cm = await waitFor(() => document.querySelector(".CodeMirror")?.CodeMirror, { timeout: 20000 });
      if (!cm) return { ok: false, error: "掘金编辑器没有加载出来" };
      // 掘金是 SPA：标题框可能比页面晚到，写早了还会被下一次渲染擦掉。
      // 以前是「看一眼有没有这个框」，没有就直接跳过，于是出现「正文有了、标题空着」
      let titleOk = await writeTitleInput(TITLE_SEL, wantTitle);
      if (titleOk) report({ stage: "title" });
      await uploadJuejinCover(payload, report);
      const pasteTarget = () => document.querySelector(".CodeMirror textarea");

      const { urls } = await uploadImagesViaMarkdown({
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
      // 传图这一段有几十秒，页面中间会重排；结束前再确认一次标题，被擦掉就补上
      if (!titleOk || document.querySelector(TITLE_SEL)?.value !== wantTitle) {
        titleOk = await writeTitleInput(TITLE_SEL, wantTitle, { timeout: 4000 });
      }
      return await finishWithAutoPublish("juejin", {
        ok: true,
        message: `已填入掘金草稿：${payload.images.length} 张图片已上传；掘金会自动存草稿`,
        detail: {
          images: payload.images.length,
          saved: true,
          // 标题没写进去就直说，别让回执看着全绿、打开草稿才发现空着
          ...(titleOk ? {} : { warning: "标题没能填进去，保存前自己补一下" })
        }
      }, payload, report);
    },

    /* 思否：CodeMirror 5 */
    async segmentfault(payload, report = sendProgress) {
      return segmentfaultFill(payload, report);
    },

    /* CSDN：cledit markdown 编辑器 */
    async csdn(payload, report = sendProgress) {
      const titleEl = document.querySelector("input.article-bar__title");
      if (titleEl) {
        setNativeValue(titleEl, sliceChars(payload.title, 100));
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
      return await finishWithAutoPublish("csdn", {
        ok: true,
        message: `已填入 CSDN 草稿：${payload.images.length} 张图片已上传${saveInfo.clicked ? "，已点保存草稿" : ""}`,
        detail: { images: payload.images.length, saved: saveInfo.clicked, warning: saveInfo.warning || null }
      }, payload, report);
    },

    /* 博客园「文章」：Markdown / Editor.md / TinyMCE / TextBox；填好停在编辑页，不点保存 */
    async cnblogs(payload, report = sendProgress) {
      if (/signin|login/i.test(location.href)) {
        return { ok: false, error: "博客园还没登录，请先在这个浏览器里登录博客园" };
      }

      // 博客园是 Angular 应用：标签页刚打开时 #md-editor / #post-title 往往还没渲染出来。
      // 以前这里同步查一次，没查到就直接落到 20 秒的富文本兜底，最后报「没找到正文编辑区」——
      // 其实报错时编辑器早就出来了。这里先等编辑器出现，再按类型写入。
      const found = await waitFor(
        () => {
          const md = document.querySelector("#md-editor");
          if (md) return { kind: "md", el: md };
          const cm = document.querySelector(".CodeMirror")?.CodeMirror;
          if (cm) return { kind: "cm", cm };
          const tiny =
            window.tinymce && (window.tinymce.get("postBodyEditor") || window.tinymce.activeEditor);
          if (tiny) return { kind: "tiny", ed: tiny };
          const frame = document.querySelector(
            "iframe#postBodyEditor_ifr, .tox-edit-area iframe, .mce-edit-area iframe"
          );
          if (frame) {
            try {
              if (frame.contentDocument?.body?.isContentEditable) return { kind: "tiny", frame };
            } catch (e) {
              /* 跨域 iframe 读不到，继续等别的编辑器 */
            }
          }
          const textBox = document.querySelector("textarea.text-box");
          if (textBox) return { kind: "textbox", el: textBox };
          const rich = document.querySelector("[contenteditable='true']");
          if (rich && isVisible(rich)) return { kind: "rich", el: rich };
          return null;
        },
        { timeout: 20000 }
      );

      if (!found) {
        const label = cnblogsEditorLabel();
        // Markdown / TinyMCE / Editor.md 都在支持列表里；如果标签是它们却还没出现，是页面没渲染完，
        // 不能误报成「不支持」。只有陌生的编辑器名才给切换建议。
        const known = /^(Markdown|TinyMCE5?|Editor\.md)$/i.test(label);
        return {
          ok: false,
          error:
            label && !known
              ? `没找到正文编辑区：博客园当前用的是「${label}」编辑器，墨川还没支持；请在右上角「编辑器」里切到 Markdown 或 TinyMCE5 后重试`
              : `没找到正文编辑区${label ? `（当前编辑器：${label}）` : ""}，页面可能改版了`
        };
      }
      if (found.kind === "textbox") {
        return {
          ok: false,
          error:
            "博客园当前用的是「TextBox」编辑器，墨川不支持直接写入；请在右上角「编辑器」里切到 Markdown 或 TinyMCE5 后重试"
        };
      }

      // 博客园不再自动点「存为草稿 / 发布」：填好标题、正文和图片后停在编辑页，由用户确认后自己提交。
      // waitingStage:"editor" 表示尚需手动保存，和停在分享前区分开。
      const finish = (message) =>
        finishWithAutoPublish("cnblogs", {
          ok: true,
          message,
          detail: {
            images: payload.images.length,
            saved: false,
            waiting: true,
            waitingStage: "editor",
            waitingLabel: "已填好内容"
          }
        }, payload, report);

      // 编辑器已出现，标题框一般也在了；再等几秒，避免只写正文不写标题
      const titleEl = await waitFor(
        () => document.querySelector("#post-title, input[placeholder*='标题'], input[name='title']"),
        { timeout: 5000 }
      );
      if (titleEl) {
        await fillTitle(titleEl, sliceChars(payload.title, 100));
        report({ stage: "title" });
      }

      if (found.kind === "md") {
        const ta = document.querySelector("#md-editor") || found.el;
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
          const btn = uploadBtn();
          if (!btn) throw new Error("博客园工具栏里没找到「上传图片」，可能改版了");
          btn.click();
          const input = await waitFor(
            () => {
              const modal = [...document.querySelectorAll(".ant-modal-content")].find(isVisible);
              return modal ? modal.querySelector("input[type=file]") : null;
            },
            { timeout: 12000 }
          );
          if (!input) throw new Error("博客园的「插入图片」弹窗没有出现");
          const file = await dataUrlToFile(image.dataUrl, image.filename);
          setFiles(input, [file]);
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
        return finish(
          `已填入博客园文章编辑页：${payload.images.length} 张图片已上传；没有点保存，确认后自己点「存为草稿」或「发布」`
        );
      }

      if (found.kind === "cm") {
        const cm = document.querySelector(".CodeMirror")?.CodeMirror || found.cm;
        const { urls } = await uploadImagesViaMarkdown({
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
        await sleep(300);
        return finish(
          `已填入博客园文章编辑页：${payload.images.length} 张图片已上传；没有点保存，确认后自己点「存为草稿」或「发布」`
        );
      }

      if (found.kind === "tiny") {
        const ed =
          found.ed ||
          (window.tinymce && (window.tinymce.get("postBodyEditor") || window.tinymce.activeEditor)) ||
          null;
        const frame = found.frame || null;
        if (!ed && !frame) {
          return { ok: false, error: "博客园的富文本编辑器没有加载出来，请刷新后重试" };
        }
        const getHtml = () => {
          if (ed) return ed.getContent();
          try {
            return frame.contentDocument.body.innerHTML;
          } catch (e) {
            return "";
          }
        };
        // TinyMCE 自己维护内容模型：setContent 之后补一次 save / change，
        // 否则点「存为草稿」时 Angular 可能还拿着旧内容。
        const setHtml = (html) => {
          if (ed) {
            ed.setContent(html);
            try {
              ed.save();
            } catch (e) {
              /* ignore */
            }
            try {
              ed.fire("change");
              ed.fire("input");
            } catch (e) {
              /* ignore */
            }
            try {
              ed.getBody().dispatchEvent(new Event("input", { bubbles: true }));
            } catch (e) {
              /* ignore */
            }
            return;
          }
          try {
            frame.contentDocument.body.innerHTML = html;
            frame.contentDocument.body.dispatchEvent(new Event("input", { bubbles: true }));
          } catch (e) {
            /* ignore */
          }
        };
        const uploadBtn = () =>
          [...document.querySelectorAll("button, .mce-btn, .tox-tbtn, [role=button]")].find((el) => {
            const label = el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || "";
            return /上传图片/.test(label) && isVisible(el);
          });
        if (payload.images.length && !uploadBtn()) {
          return { ok: false, error: "博客园富文本编辑器里没找到「上传图片」，可能改版了" };
        }

        const urls = {};
        for (const image of payload.images) {
          report({ stage: "image", current: Object.keys(urls).length, total: payload.images.length });
          setHtml("");
          await sleep(250);
          const btn = uploadBtn();
          if (!btn) throw new Error("博客园富文本编辑器里没找到「上传图片」，可能改版了");
          btn.click();
          const input = await waitFor(
            () => {
              const modal = [...document.querySelectorAll(".ant-modal-content, .tox-dialog, [role=dialog]")]
                .find(isVisible);
              return modal ? modal.querySelector("input[type=file]") : null;
            },
            { timeout: 12000 }
          );
          if (!input) throw new Error("博客园的「插入图片」弹窗没有出现");
          const file = await dataUrlToFile(image.dataUrl, image.filename);
          setFiles(input, [file]);
          const url = await waitFor(
            () => {
              const m = getHtml().match(/<img[^>]+src=["']([^"']+)["']/i);
              const src = m ? cnblogsImageUrl(m[1]) : "";
              return /^https?:\/\//i.test(src) ? src : null;
            },
            { timeout: 60000, interval: 400 }
          );
          if (!url) throw new Error("图片上传超时：" + image.filename);
          urls[image.id] = url;
          LOG("图片已上传", image.filename, "->", url.slice(0, 80));
          report({ stage: "image", current: Object.keys(urls).length, total: payload.images.length });
          const modal = [...document.querySelectorAll(".ant-modal-content, .tox-dialog")].find(isVisible);
          if (modal) {
            const close =
              modal.querySelector(".ant-modal-close, button[aria-label='Close']") ||
              [...modal.querySelectorAll("button")].find((b) =>
                /close|关闭/i.test(b.getAttribute("aria-label") || b.innerText || "")
              );
            if (close) close.click();
          }
          await sleep(300);
        }

        report({ stage: "writing" });
        setHtml(buildRichHtml(payload, urls));
        await sleep(800);
        // 提示语由结果面板统一补「别关标签页，确认后自己点存为草稿 / 发布」，
        // 这里只说这一项自己的事，别再重复一遍。
        return finish(
          payload.images.length ? `已上传 ${payload.images.length} 张图片` : "已填入标题和正文"
        );
      }

      const res = await fillRich(
        {
          title: "input[placeholder*='标题'], #post-title",
          body: "[contenteditable='true']",
          saveTexts: []
        },
        payload,
        report
      );
      res.message = payload.images.length
        ? `已上传 ${payload.images.length} 张图片`
        : "已填入标题和正文";
      res.detail = {
        ...(res.detail || {}),
        saved: false,
        waiting: true,
        waitingStage: "editor",
        waitingLabel: "已填好内容"
      };
      return res;
    },

    /* 51CTO：WuKong 编辑器；用它的实例整篇 setHtml，图片会走编辑器自己的上传器 */
    async cto51(payload, report = sendProgress) {
      if (/home\.51cto\.com\/index|login/i.test(location.href)) {
        return { ok: false, error: "51CTO 还没登录，请先在这个浏览器里登录 51CTO" };
      }
      const titleEl = await waitFor(
        () => document.querySelector("input#title, input[placeholder*='标题'], input[name='title']"),
        { timeout: 20000 }
      );
      if (titleEl) {
        await fillTitle(titleEl, sliceChars(payload.title, 100));
        // 51CTO 的标题框是受控输入，后台标签页里 el.focus()/blur() 不一定真的触发失焦，
        // 平台校验会以为标题还是空的。补派一次 blur，让它的模型记住刚写的标题。
        try {
          titleEl.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
          titleEl.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        } catch (e) {
          /* ignore */
        }
        await sleep(200);
        report({ stage: "title" });
      }

      // 以前把整篇 HTML（图片 dataURL）一次粘进去，靠编辑器自动转存；
      // 现在 WuKong 不再处理合成粘贴里的 data: 图片，而且逐段粘会插到正文最前面。
      // 直接找编辑器实例 setHtml：顺序正确，图片也会由它自己上传。
      const engine = await waitFor(findCto51Engine, { timeout: 20000 });
      if (!engine) {
        return { ok: false, error: "51CTO 编辑器没有加载出来，请刷新页面后重试" };
      }

      const html = buildRichHtml(payload);
      const expected = (html.match(/<img\b/gi) || []).length;
      report({ stage: "writing" });
      const restoreUploadExt = expected ? patchCto51UploadExt() : null;
      try {
        try {
          engine.setHtml(html);
        } catch (e) {
          return { ok: false, error: "51CTO 编辑器写入失败，请刷新页面后重试" };
        }

        if (expected) {
          const done = await waitFor(
            () => {
              let now = "";
              try {
                now = engine.getHtml() || "";
              } catch (e) {
                /* ignore */
              }
              const pending = /src=["']data:image\//i.test(now);
              const hosted = (now.match(/<img[^>]+src=["']https?:\/\//gi) || []).length;
              report({ stage: "image", current: Math.min(hosted, expected), total: expected });
              return !pending && hosted >= expected;
            },
            { timeout: 150000, interval: 1000 }
          );
          if (!done) return { ok: false, error: "图片上传超时，平台可能没有响应" };
        }
      } finally {
        if (restoreUploadExt) restoreUploadExt();
      }

      await uploadCto51Cover(payload, report);
      // 平台会自动存草稿，等它把最后一次改动存上去
      await sleep(2000);
      return await finishWithAutoPublish("cto51", {
        ok: true,
        message: `已填入 51CTO 草稿：${sizeWords(charCount(payload.markdown))}、${payload.images.length} 张图片；51CTO 会自动存草稿`,
        detail: { images: payload.images.length, saved: true }
      }, payload, report);
    },

    /* 知乎：Draft.js，段落之间需要空段落隔开 */
    async zhihu(payload, report = sendProgress) {
      const titleEl = document.querySelector("textarea[placeholder*='请输入标题'], textarea.Input, textarea");
      if (titleEl) {
        setNativeValue(titleEl, sliceChars(payload.title, 100));
        titleEl.blur();
      }
      const res = await fillRich(
        {
          title: "textarea[placeholder*='请输入标题'], textarea",
          body: ".public-DraftEditor-content",
          spacer: true,
          saveTexts: [],
          imageError: (before) => [...document.querySelectorAll('.Editable-imageUploader-status.is-error')].some((status) => {
            const image = status.closest('figure, .Editable-imageUploader')?.querySelector('img');
            return image && !before.has(image.getAttribute('src') || '');
          })
        },
        payload
      );
      await uploadZhihuCover(payload, report);
      res.message = res.message + (payload.cover ? "，文章封面已上传" : "") + "；知乎会自动存草稿";
      res.detail.saved = true;
      return await finishWithAutoPublish("zhihu", res, payload, report);
    },

    /* 头条号：ProseMirror */
    async toutiao(payload, report = sendProgress) {
      const titleEl = document.querySelector("textarea[placeholder*='请输入文章标题'], textarea");
      if (titleEl) {
        setNativeValue(titleEl, sliceChars(payload.title, 30));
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
      await uploadToutiaoCover(payload, report);
      res.message = res.message + (payload.cover ? "，文章封面已上传" : "") + "；头条号会自动存草稿";
      res.detail.saved = true;
      return await finishWithAutoPublish("toutiao", res, payload, report);
    },

    /* 什么值得买：ProseMirror */
    async smzdm(payload, report = sendProgress) {
      if (/\/tougao\/?$/.test(location.pathname)) {
        const know = findClickable(["我知道了", "知道了"]);
        if (know) {
          know.click();
          await sleep(800);
        }
        return openSmzdmDraft();
      }
      if (/^\/(?:edit|api\/edit_new)\/[\w-]+\/?$/.test(location.pathname)) {
        const res = await fillRich(
          {
            title: ".article-title, textarea[placeholder*='请输入文章标题']",
            body: ".ProseMirror",
            clearBefore: true,
            // 什么值得买：逐段粘贴会把图片堆到正文末尾（顺序还反），单独粘的图甚至会被丢掉。
            // 整篇 HTML 一次粘进去，段落和图的位置才按原文来
            pasteWhole: true,
            imageTimeout: 120000,
            saveTexts: []
          },
          payload
        );
        res.message = res.message + "；什么值得买会自动存草稿";
        res.detail.saved = true;
        return await finishWithAutoPublish("smzdm", res, payload, report);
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

      // 页面就绪：标题区 / 上传区随便先到哪个都行（编辑器是慢挂载的）
      const ready = await waitFor(
        () =>
          document.querySelector(WX_PHOTO_TITLE_SEL) ||
          document.querySelector("#title") ||
          document.querySelector(".image-selector"),
        { timeout: 20000 }
      );
      if (!ready) throw new Error("贴图编辑器没有加载出来");

      // 标题（选填，上限 20 字）：写 ProseMirror 覆盖层，别写被藏起来的 #title
      const wantTitle = sliceChars(payload.title, WX_PHOTO_TITLE_MAX);
      let titleOk = true;
      if (wantTitle) {
        report({ stage: "title" });
        titleOk = await writeWxPhotoTitle(wantTitle);
        await sleep(400);
      }

      // 图片：交给公众号自己的上传器，一次把文件塞进去。
      // 选好文件后列表项会立刻出现，但缩略图的 background-image 先是占位地址 undefined，
      // 必须等它换成公众号图床的 https 地址，否则保存的草稿会没有图片。
      const itemThumbUrl = (item) => {
        const thumb = item.querySelector(".image-selector__bottom-list-item") || item;
        const extract = (value) => {
          const m = String(value || "").match(/url\(\s*["']?([^"')]+)["']?\s*\)/i);
          return m ? m[1] : "";
        };
        let style = thumb.getAttribute("style") || "";
        let url = extract(style);
        if (!url) {
          try {
            url = extract(getComputedStyle(thumb).backgroundImage);
          } catch {
            url = "";
          }
        }
        // 列表占位图、微信后台的静态图标都不是已上传的素材。
        if (!/^https:\/\/(?:[\w-]+\.)*qpic\.cn\/[^/?#]+\//i.test(url)) return "";
        return url;
      };
      const photoUrls = () =>
        [...document.querySelectorAll(".image-selector__bottom-list .weui-desktop-drag-list__item")]
          .map(itemThumbUrl).filter(Boolean);

      if (!images.length) throw new Error("公众号贴图缺少图片，未保存");
      if (document.querySelector(".image-selector__bottom-list .weui-desktop-drag-list__item")) {
        throw new Error("贴图编辑器已有图片，无法确认属于本篇，未保存");
      }
      const input = await waitFor(() => document.querySelector(".image-selector .webuploader-container input[type=file]") ||
        document.querySelector(".image-selector input[type=file]"), { timeout: 15000 });
      if (!input) throw new Error("没找到贴图的图片上传入口，页面可能改版了");
      report({ stage: "image", current: 0, total: images.length });
      setFiles(input, await dataUrlsToFiles(images));
      let completed = 0;
      const done = await waitFor(() => {
        const n = photoUrls().length;
        if (n !== completed) report({ stage: "image", current: n, total: images.length });
        completed = n;
        return n >= images.length;
      }, { timeout: 240000, interval: 800 });
      if (!done) throw new Error(`图片上传超时：只传上去 ${photoUrls().length} / ${images.length} 张`);
      const uploaded = photoUrls();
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

      const verifyPhotos = () => {
        const urls = photoUrls();
        if (urls.length !== images.length || urls.some((url, i) => url !== uploaded[i])) {
          throw new Error(`公众号贴图数量或顺序变化：${urls.length}/${images.length} 张`);
        }
      };
      verifyPhotos();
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
          detail: { images: images.length, saved: false, warning, titleOk }
        };
      }

      if (saved) verifyPhotos();
      // 标题没写进去就直说，别让回执看着全绿、打开草稿才发现没标题
      if (wantTitle && !titleOk) {
        const miss = "标题没能填进去，保存前自己补一下";
        warning = warning ? `${warning}；${miss}` : miss;
      }

      return {
        ok: true,
        message: `已填入公众号贴图：${images.length} 张图片${wantTitle && titleOk ? "、标题" : ""}${payload.body ? "、描述" : ""}${saved ? "，已保存草稿" : ""}`,
        detail: { images: images.length, saved, warning, titleOk }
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
        setNativeValue(titleEl, sliceChars(payload.title, 20));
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

      return await finishWithAutoPublish("xhs", {
        ok: true,
        message:
          `已填入小红书图文：${images.length} 张图片${payload.title ? "、标题" : ""}${payload.body ? "、正文" : ""}` +
          (topicTotal ? `、${topicDone}/${topicTotal} 个话题` : "") +
          (failedTopics.length ? `（${failedTopics.map((t) => "#" + t).join(" ")} 没匹配到话题，留作普通文字）` : "") +
          "；草稿已自动存进草稿箱",
        detail: { images: images.length, saved: true, topics: topicDone, failedTopics }
      }, payload, report);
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
        setNativeValue(titleEl, sliceChars(payload.title, 64));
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

      return await finishWithAutoPublish("xhs_article", {
        ok: true,
        message:
          `已填入小红书写长文：${sizeWords(charCount(payload.markdown))}、${imgIdx} 张图片` +
          (failedImages.length ? `（${failedImages.join("、")} 没传上去）` : "") +
          (saved ? "，已暂存到草稿箱" : "；草稿靠编辑器自动保存"),
        // 没点到「暂存离开」时靠编辑器自动保存
        autoSaved: !clickedSave,
        detail: { images: imgIdx, saved, failedImages, uncertain: !saved && payload.autoPublish !== true }
      }, payload, report);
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
      return await finishWithAutoPublish("instagram", {
        ok: true,
        message:
          `Instagram 已填好 ${images.length} 张图${text ? "、配文" : ""}` +
          (all.length > images.length ? `（一次最多 10 张，其余 ${all.length - images.length} 张没放）` : "") +
          (cut ? `（配文超 2200 字，截掉 ${cut} 字）` : "") +
          "，停在「分享」前一步——网页版没有草稿箱，请确认后自己点分享",
        detail: { images: images.length, waiting: true, cut }
      }, payload, report);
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

      if (payload.autoPublish === true) {
        return await finishWithAutoPublish("x", {
          ok: true,
          message:
            `已填入 X：文字${images.length ? ` + ${images.length} 张图` : ""}` +
            (all.length > images.length ? `；X 一条最多 4 张图，其余 ${all.length - images.length} 张没放` : "") +
            (cut ? `；原文超 280 字，截掉 ${cut} 字` : "") +
            (failedImages.length ? `；${failedImages.join("、")} 没传上去` : ""),
          detail: { images: images.length, saved: false, cut, failedImages }
        }, payload, report);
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

      if (payload.autoPublish === true) {
        return await finishWithAutoPublish("facebook", {
          ok: true,
          message:
            `Facebook 已填好${text ? "文字" : ""}${images.length ? `${text ? " + " : ""}${images.length} 张图` : ""}` +
            (failedImages.length ? `；${failedImages.join("、")} 没传上去` : ""),
          detail: { images: images.length, saved: false, failedImages }
        }, payload, report);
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
    },

    /* ------------------------------------------------------------------ */
    /* 图文：Reddit                                                         */
    /* ------------------------------------------------------------------ */

    /**
     * Reddit 的发帖页必须先选社区（subreddit），标题上限 300 字，正文上限 40000 字。
     * 草稿能存文字，但不保存图片和视频（平台自己的确认框写着「草稿不保存图像和视频」），
     * 所以这里只填标题和正文，图片不上传，回执里明确告诉用户发布前自己补图。
     */
    async reddit(payload, report = sendProgress) {
      const sub = redditSubreddit(payload.subreddit);
      if (!sub) {
        return {
          ok: false,
          error: "Reddit 要先选一个社区：在推送面板的 Reddit 一栏填 subreddit 名（例如 test），再推一次"
        };
      }

      const blockedText = () => String((document.body && document.body.innerText) || "");
      if (/blocked by network security|network policy/i.test(blockedText())) {
        return {
          ok: false,
          error: "Reddit 把这次访问拦下了（网络 / IP 风控）。先在这个浏览器里打开 reddit.com 确认能正常浏览，再推一次"
        };
      }

      // 直接打开 /r/<sub>/submit/ 比操作「选择社区」弹窗稳：社区已选好，保存按钮才会亮
      const onSub = (() => {
        const m = location.pathname.match(/^\/r\/([^/]+)\/submit\/?$/i);
        return m ? m[1] : "";
      })();
      if (onSub.toLowerCase() !== sub.toLowerCase()) {
        report({ stage: "open" });
        return { navigate: `https://www.reddit.com/r/${encodeURIComponent(sub)}/submit/` };
      }

      const titleField = () => {
        const host = document.querySelector("post-composer-title");
        if (host) {
          const root = host.shadowRoot || host;
          const hit = root.querySelector('textarea[name="title"], textarea');
          if (hit) return hit;
        }
        return deepAll(document, 'textarea[name="title"]').find((el) => isVisible(el)) || null;
      };
      const titleEl = await waitFor(() => {
        const el = titleField();
        return el && isVisible(el) ? el : null;
      }, { timeout: 30000, interval: 500 });
      if (!titleEl) {
        return {
          ok: false,
          error: `没找到 Reddit 的发帖标题栏：r/${sub} 可能不存在、不允许发帖，或者这个浏览器里没登录 Reddit`
        };
      }

      const titleRaw = String(payload.title || "").trim();
      if (!titleRaw) return { ok: false, error: "Reddit 需要标题才能存草稿" };
      const titleChars = [...titleRaw];
      const title = titleChars.slice(0, 300).join("");
      const titleCut = Math.max(0, titleChars.length - 300);

      report({ stage: "title" });
      setNativeValue(titleEl, title);
      await waitFor(() => titleField() && titleField().value === title, { timeout: 5000, interval: 200 }).catch(() => null);

      const bodyEl = () =>
        [...document.querySelectorAll('[contenteditable="true"][data-lexical-editor="true"], [contenteditable="true"][role="textbox"]')].find(
          (el) => isVisible(el) && !el.closest("post-composer-title")
        );
      const body = await waitFor(() => bodyEl() || null, { timeout: 15000, interval: 400 });
      if (!body) return { ok: false, error: "没找到 Reddit 的正文编辑区，页面可能改版了" };

      const { parts, cut } = redditBodyParts(payload);
      let typed = 0;
      if (parts.length) {
        report({ stage: "text", current: 0, total: parts.length });
        for (const part of parts) {
          checkAborted();
          const live = bodyEl() || body;
          const marker = squashText(part.text).slice(0, 12);
          const before = marker ? squashText(live.innerText).split(marker).length - 1 : 0;
          live.focus({ preventScroll: true });
          caretToEnd(live);
          await sleep(120);
          await pasteInto(live, { html: part.html, text: part.text });
          await sleep(500);
          const after = marker ? squashText(live.innerText).split(marker).length - 1 : 0;
          // HTML 粘贴没被接住：退回在光标处直接输入纯文字，别清空已经写好的段落
          if (marker && after <= before) {
            live.focus({ preventScroll: true });
            caretToEnd(live);
            document.execCommand("insertText", false, part.text);
            await sleep(300);
          }
          typed += 1;
          report({ stage: "text", current: typed, total: parts.length });
        }
      }

      const skippedCount = payload.skippedImages || (payload.images || []).length;
      if (payload.autoPublish === true) {
        return await finishWithAutoPublish("reddit", {
          ok: true,
          message:
            `Reddit 已填好标题${parts.length ? "和正文" : ""}（r/${sub}）` +
            (skippedCount ? `；${skippedCount} 张图没传上去——Reddit 草稿不保存图片，发布前在草稿里自己补图` : ""),
          detail: { images: 0, saved: false, skippedImages: skippedCount, cut, titleCut, subreddit: sub }
        }, payload, report);
      }

      report({ stage: "save" });
      const saveButton = () =>
        deepAll(document, "button").find(
          (b) => isVisible(b) && /^(保存草稿|save draft)$/i.test((b.innerText || "").trim())
        );
      const saveBtn = await waitFor(
        () => {
          const b = saveButton();
          return b && !b.disabled ? b : null;
        },
        { timeout: 20000, interval: 400 }
      );
      if (!saveBtn) {
        return {
          ok: false,
          error: "标题和正文已填好，但「保存草稿」一直没亮起来，没能存进草稿箱。请检查这个社区是否允许发帖，或手动点一次保存草稿"
        };
      }

      const hit = safeClick(saveBtn, { allow: /^(保存草稿|save draft)$/i });
      if (!hit.ok) {
        return {
          ok: false,
          error: `内容已填入 r/${sub}，但没有点成保存：${hit.error}`,
          detail: { images: 0, saved: false, typing: true }
        };
      }

      // 正文里如果带了图片 / 视频，Reddit 会先弹「草稿不保存图像和视频？是，保存 / 取消」
      // 这里只认「是，保存 / Save」，取消和删除一律不点。
      const confirmButton = () => {
        const inDialog = deepAll(document, '[role="dialog"], faceplate-modal, rpl-modal');
        for (let i = inDialog.length - 1; i >= 0; i -= 1) {
          const box = inDialog[i];
          if (!isVisible(box)) continue;
          const hit = deepAll(box, 'button, [role="button"]').find(
            (b) => isVisible(b) && /^(是，保存|是，save)$/i.test((b.innerText || "").trim())
          );
          if (hit) return hit;
        }
        // 兜底只认「是，保存」这种确认文案，避免误点页面上其它「保存」
        return deepAll(document, 'button, [role="button"]').find(
          (b) => isVisible(b) && /^(是，保存|是，save)$/i.test((b.innerText || "").trim())
        );
      };
      const savedNow = () =>
        deepAll(document, "button").some(
          (b) => isVisible(b) && /^(更新草稿|update draft)$/i.test((b.innerText || "").trim())
        ) || /草稿已保存|draft saved/i.test(blockedText());

      const outcome = await waitFor(
        () => {
          if (savedNow()) return "saved";
          const c = confirmButton();
          return c ? c : null;
        },
        { timeout: 8000, interval: 300 }
      ).catch(() => null);
      if (outcome && outcome !== "saved") {
        const ok = safeClick(outcome, { allow: /^(是，保存|保存|是，save|save)$/i });
        if (!ok.ok) {
          return {
            ok: false,
            error: `内容已填入 r/${sub}，但平台的「保存草稿？」确认框没点成：${ok.error}`,
            detail: { images: 0, saved: false }
          };
        }
      }

      // 只认「更新草稿」按钮或平台自己的「草稿已保存」提示：地址栏出现 ?draft= 是前端先跳的，
      // 这时保存请求可能还没落库，提前报成功会让用户关掉标签页，草稿就没了。
      const saved = outcome === "saved" || (await waitFor(savedNow, { timeout: 30000, interval: 500 }));
      if (!saved) {
        return {
          ok: false,
          uncertain: true, timeout: true,
          error: `内容已填入 r/${sub}，但等了 30 秒没确认到草稿保存成功。去 Reddit 的「草稿」列表看一眼，确认没存上再重推`
        };
      }

      const skipped = (payload.images || []).length;
      const textChars = parts.reduce((n, p) => n + charCount(p.text), 0);
      const notes = [
        `已存进 Reddit 草稿（r/${sub}）：标题${textChars ? `、正文约 ${sizeWords(textChars)}` : ""}`,
        skipped ? `${skipped} 张图没传上去——Reddit 草稿不保存图片，发布前在草稿里自己补图` : "",
        titleCut ? `标题超过 300 字，截掉 ${titleCut} 字` : "",
        cut ? `正文超过 40000 字，截掉 ${cut} 字` : ""
      ].filter(Boolean);
      return {
        ok: true,
        message: notes.join("；") + "。最后一步「发帖」留给你自己点",
        detail: {
          images: 0,
          saved: true,
          skippedImages: skipped,
          cut,
          titleCut,
          subreddit: sub
        }
      };
    },

    /* ------------------------------------------------------------------ */
    /* 视频发布（kind: "video"）                                            */
    /*                                                                     */
    /* 视频文件由 bridge 随载荷交过来（payload.videoFile，File 对象），     */
    /* 和图片一样塞进平台自己的上传框。上传要几分钟，期间一直报进度，       */
    /* bridge 的「5 分钟没动静」才不会误判卡死。                            */
    /* ------------------------------------------------------------------ */

    async xhs_video(payload, report = sendProgress) {
      const file = videoFileOf(payload);
      if (!file) return { ok: false, error: VIDEO_MISSING };
      const findInput = () =>
        [...document.querySelectorAll("input.upload-input, input[type=file]")].find((i) => /mp4|mov|video/i.test(i.accept || ""));
      const clickVideoTab = () => {
        const tab = [...document.querySelectorAll(".creator-tab")].find((t) => /上传视频/.test(t.innerText || ""));
        if (tab) tab.click();
      };
      const input = await waitFor(
        () => {
          const hit = findInput();
          if (!hit) clickVideoTab();
          return hit;
        },
        { timeout: 30000, interval: 1200 }
      );
      if (!input) return { ok: false, error: "小红书的「上传视频」入口没有出现，页面可能改版了" };
      await sleep(600);
      const guide = findClickable(["我知道了"]);
      if (guide) guide.click();

      report({ stage: "video", ratio: 0 });
      setFiles(input, [file]);
      const up = await waitVideoUpload({
        report,
        done: () => /上传成功|重新上传|替换视频/.test(pageText()) && !/上传中/.test(pageText()),
        failed: () => (/上传失败|格式不支持|文件过大/.exec(pageText()) || [])[0] || "",
        percent: () => percentNear(/上传中/)
      });
      if (!up.ok) return { ok: false, error: up.error };

      // 标题（20 字）、正文（1000 字）+ 话题：和图文笔记同一个编辑器
      const titleEl = await waitFor(() => document.querySelector('input.d-text[placeholder*="填写标题"], input[placeholder*="标题"]'), {
        timeout: 20000
      });
      const title = sliceChars(payload.title, 20);
      if (titleEl && title) {
        report({ stage: "title" });
        titleEl.focus();
        setNativeValue(titleEl, title);
        titleEl.blur();
        await sleep(400);
      }
      const bodyEl = await waitFor(() => document.querySelector(".tiptap.ProseMirror, .ql-editor, #post-textarea"), { timeout: 20000 });
      const topics = bodyEl ? await xhsWriteBody(bodyEl, sliceChars(payload.body, 1000), report) : { done: 0, total: 0, failed: [] };

      // 有「暂存离开」就点，没有就靠平台自动存草稿
      report({ stage: "save" });
      const saveBtn = [...document.querySelectorAll("button")].find((b) => /^暂存离开$/.test((b.innerText || "").trim()) && isVisible(b));
      const before = pageText();
      const clickedSave = !!saveBtn && safeClick(saveBtn, { allow: /^暂存离开$/ }).ok;
      const saved = await videoSaveResult(before, 20000);
      if (!saved.ok) return saved;
      return {
        ok: true,
        message:
          `已填入小红书视频笔记：视频${title ? "、标题" : ""}${payload.body ? "、正文" : ""}` +
          (topics.total ? `、${topics.done}/${topics.total} 个话题` : "") +
          (topics.failed.length ? `（${topics.failed.map((t) => "#" + t).join(" ")} 没匹配到话题，留作普通文字）` : "") +
          (!titleEl && title ? "；标题框没找到，标题没填" : "") +
          (clickedSave ? "，已暂存到草稿箱" : "，草稿已自动保存"),
        autoSaved: !clickedSave,
        detail: { video: true, saved: true }
      };
    },

    async wechat_video(payload, report = sendProgress) {
      // 视频消息编辑器（type=15）：先从首页拿 token 跳过去
      if (!/videomsg_edit|type=15/.test(location.search)) {
        const token =
          new URLSearchParams(location.search).get("token") ||
          (window.wx && window.wx.commonData && window.wx.commonData.data && window.wx.commonData.data.t) ||
          (window.wx && window.wx.commonData && window.wx.commonData.t);
        if (!token) return { ok: false, error: "没拿到公众号 token，请确认这个浏览器里已经登录公众号后台" };
        return {
          navigate: `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/videomsg_edit&action=video_edit&type=15&isNew=1&token=${token}&lang=zh_CN`
        };
      }
      const file = videoFileOf(payload);
      if (!file) return { ok: false, error: VIDEO_MISSING };
      const findInput = () =>
        [...document.querySelectorAll("input[type=file]")].find((i) => /video|mp4|mov|\*/i.test(i.accept || "") || !i.accept);
      // 上传入口：有的版本直接给上传框，有的要先点「上传视频」/「本地上传」
      const input = await waitFor(
        () => {
          const hit = findInput();
          if (hit) return hit;
          const btn = findClickable(["上传视频", "本地上传", "选择视频", "上传新视频"]);
          if (btn) btn.click();
          return null;
        },
        { timeout: 30000, interval: 1500 }
      );
      if (!input) return { ok: false, error: "公众号视频消息页没有出现上传入口，页面可能改版了" };

      report({ stage: "video", ratio: 0 });
      setFiles(input, [file]);
      const up = await waitVideoUpload({
        report,
        done: () => /上传成功|上传完成|转码中|转码完成|重新上传|更换视频/.test(pageText()) && !/上传中|正在上传/.test(pageText()),
        failed: () => (/上传失败|格式不支持|超过.{0,6}大小|文件过大/.exec(pageText()) || [])[0] || "",
        percent: () => percentNear(/上传中|正在上传|上传进度/)
      });
      if (!up.ok) return { ok: false, error: up.error };
      // 上传后有的版本弹一个选择 / 确认框，只点「确定 / 完成」把视频放进编辑器
      const confirm = findClickable(["确定", "完成"]);
      if (confirm) {
        safeClick(confirm, { allow: /^(确定|完成)$/, note: "把视频放进编辑器" });
        await sleep(1500);
      }

      const titleEl = await waitFor(
        () => [...document.querySelectorAll("input[type=text], input:not([type]), textarea")].find((el) => isVisible(el) && /标题/.test(el.placeholder || el.getAttribute("aria-label") || "")),
        { timeout: 20000 }
      );
      const title = sliceChars(payload.title, 64);
      if (titleEl && title) {
        report({ stage: "title" });
        titleEl.focus();
        setNativeValue(titleEl, title);
        titleEl.blur();
        await sleep(300);
      }
      const descEl = [...document.querySelectorAll("textarea, [contenteditable=true]")].find(
        (el) => el !== titleEl && isVisible(el) && /介绍|简介|描述|说明/.test(el.placeholder || el.getAttribute("data-placeholder") || el.getAttribute("aria-label") || "")
      );
      const desc = sliceChars(payload.body, 120);
      if (descEl && desc) {
        report({ stage: "text" });
        await typeIntoRich(descEl, desc);
      }

      report({ stage: "save" });
      const saveBtn = document.querySelector("#js_submit") || findClickable(["保存", "保存草稿", "保存为草稿"]);
      if (!saveBtn) return videoNeedsInfo("没有找到保存按钮，请在公众号页面手动保存");
      if (saveBtn.disabled || saveBtn.getAttribute("aria-disabled") === "true") {
        return videoNeedsInfo("保存按钮还未启用，请检查封面、标题和转码进度");
      }
      const before = pageText();
      const hit = safeClick(saveBtn, { allow: /保存|存草稿|存为草稿/ });
      if (!hit.ok) return videoNeedsInfo(hit.error);
      const saved = await videoSaveResult(before);
      if (!saved.ok) return saved;
      return {
        ok: true,
        message:
          `已填入公众号视频消息：视频${titleEl && title ? "、标题" : ""}${descEl && desc ? "、介绍" : ""}` +
          "，已保存草稿" +
          (!titleEl && title ? "；标题框没找到，标题没填" : ""),
        detail: { video: true, saved: true, needsInfo: !!title && !titleEl }
      };
    },

    async douyin_video(payload, report = sendProgress) {
      const file = videoFileOf(payload);
      if (!file) return { ok: false, error: VIDEO_MISSING };
      const input = await waitFor(
        () => [...document.querySelectorAll("input[type=file]")].find((i) => /video|mp4|mov/i.test(i.accept || "")),
        { timeout: 30000, interval: 800 }
      );
      if (!input) {
        if (/扫码登录|登录后|手机号登录|验证码登录/.test(pageText())) return { ok: false, loginRequired: true, error: "抖音创作者中心还没登录，请先在这个浏览器里登录，再回来重推" };
        return { ok: false, error: "抖音的上传入口没有出现，页面可能改版了" };
      }
      report({ stage: "video", ratio: 0 });
      setFiles(input, [file]);

      // 上传后跳到发布页；标题 / 简介框出现时视频还在后台传
      const titleEl = await waitFor(() => document.querySelector('input[placeholder*="作品标题"], input[placeholder*="标题"]'), { timeout: 60000, interval: 800 });
      const descEl = await waitFor(
        () =>
          [...document.querySelectorAll('[contenteditable="true"]')].find(
            (el) => isVisible(el) && /简介|描述|作品/.test(el.getAttribute("data-placeholder") || el.closest("[class]")?.innerText?.slice(0, 40) || "")
          ) || document.querySelector('.zone-container[contenteditable="true"], [data-slate-editor="true"]'),
        { timeout: titleEl ? 15000 : 60000, interval: 800 }
      );
      if (!titleEl && !descEl) return { ok: false, error: "抖音发布页的标题 / 简介框没有出现，页面可能改版了" };

      const title = sliceChars(payload.title, 30);
      if (titleEl && title) {
        report({ stage: "title" });
        titleEl.focus();
        setNativeValue(titleEl, title);
        titleEl.blur();
        await sleep(300);
      }
      // 没有单独标题框的版本：标题写在简介第一行
      const desc = sliceChars(titleEl ? payload.body : composeText(payload), 1000);
      if (descEl && desc) {
        report({ stage: "text" });
        await typeIntoRich(descEl, desc);
      }

      const up = await waitVideoUpload({
        report,
        done: () => /重新上传|上传成功|更换视频/.test(pageText()) && !/上传中|正在上传/.test(pageText()),
        failed: () => (/上传失败|格式不支持|文件过大/.exec(pageText()) || [])[0] || "",
        percent: () => percentNear(/上传中|正在上传|已上传/)
      });
      if (!up.ok) return { ok: false, error: up.error };

      report({ stage: "save" });
      const draftBtn = findClickable(["暂存离开", "存草稿", "保存草稿"]);
      const before = pageText();
      if (draftBtn && safeClick(draftBtn, { allow: /^(暂存离开|存草稿|保存草稿)$/ }).ok) {
        const saved = await videoSaveResult(before);
        if (!saved.ok) return saved;
        return {
          ok: true,
          message: `已填入抖音：视频${titleEl && title ? "、标题" : ""}${desc ? "、简介" : ""}，已存草稿`,
          detail: { video: true, saved: true }
        };
      }
      return {
        ok: true,
        message: `抖音已上传视频${titleEl && title ? "、填好标题" : ""}${desc ? "、简介" : ""}，停在「发布」前一步——没找到暂存按钮，请确认封面等设置后自己点发布`,
        detail: { video: true, waiting: true, waitingLabel: "已填好待发布" }
      };
    },

    bilibili_video: fillBilibiliVideo,

    async tiktok_video(payload, report = sendProgress) {
      const file = videoFileOf(payload);
      if (!file) return { ok: false, error: VIDEO_MISSING };
      // TikTok Studio 的上传框有时在 iframe 外层，有时要等几秒才挂上
      const input = await waitFor(
        () => [...document.querySelectorAll("input[type=file]")].find((i) => /video/i.test(i.accept || "")),
        { timeout: 40000, interval: 800 }
      );
      if (!input) return { ok: false, error: "TikTok 的上传入口没有出现，可能这个浏览器里没登录 TikTok，或页面改版了" };
      report({ stage: "video", ratio: 0 });
      setFiles(input, [file]);

      const captionEl = await waitFor(
        () => document.querySelector('.public-DraftEditor-content[contenteditable="true"], [contenteditable="true"][role="combobox"], .caption-editor [contenteditable="true"]'),
        { timeout: 90000, interval: 1000 }
      );
      if (!captionEl) return { ok: false, error: "TikTok 的描述框没有出现，视频可能没传上去，或页面改版了" };

      const up = await waitVideoUpload({
        report,
        done: () => /Uploaded|上传完毕|已上传|上传成功/i.test(pageText()) && !/Uploading|上传中/i.test(pageText()),
        failed: () => (/Upload failed|上传失败|Couldn't upload|无法上传/i.exec(pageText()) || [])[0] || "",
        percent: () => percentNear(/Uploading|上传中/i)
      });
      if (!up.ok) return { ok: false, error: up.error };

      // 描述框里默认是文件名：整段替换
      const { text, cut } = clipText(composeText(payload), 4000);
      if (text) {
        report({ stage: "text" });
        await typeIntoRich(captionEl, text);
        await sleep(800);
      }

      report({ stage: "save" });
      const draftBtn = [...document.querySelectorAll("button, [role=button]")].find(
        (b) => /^(Save draft|保存草稿|存草稿)$/i.test(buttonLabel(b)) && isVisible(b)
      );
      const before = pageText();
      if (draftBtn && safeClick(draftBtn, { allow: /^(Save draft|保存草稿|存草稿)$/i }).ok) {
        const saved = await videoSaveResult(before);
        if (!saved.ok) return saved;
        return {
          ok: true,
          message: `已存进 TikTok 草稿：视频${text ? "、描述" : ""}` + (cut ? `（描述超 4000 字，截掉 ${cut} 字）` : ""),
          detail: { video: true, saved: true, cut }
        };
      }
      return {
        ok: true,
        message: `TikTok 已上传视频${text ? "、填好描述" : ""}，停在「发布」前一步——没找到存草稿按钮，请确认后自己点发布`,
        detail: { video: true, waiting: true, waitingLabel: "已填好待发布", cut }
      };
    },

    async instagram_video(payload, report = sendProgress) {
      const file = videoFileOf(payload);
      if (!file) return { ok: false, error: VIDEO_MISSING };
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
      await sleep(800);
      // 新版「创建」先弹菜单：选「帖子 / Post」
      const postItem = [...document.querySelectorAll('a, [role="button"], [role="menuitem"]')].find((el) => /^(帖子|Post)$/.test((el.innerText || "").trim()) && isVisible(el));
      if (postItem) postItem.click();

      const fileInput = await waitFor(
        () => [...document.querySelectorAll('input[type="file"]')].find((i) => /video/.test(i.accept || "")),
        { timeout: 20000, interval: 400 }
      );
      if (!fileInput) return { ok: false, error: "创建窗口没出现视频上传入口，页面可能改版了" };
      report({ stage: "video", ratio: 0.1 });
      setFiles(fileInput, [file]);

      const captionBox = () =>
        [...document.querySelectorAll('[role="dialog"] [contenteditable="true"], [role="dialog"] textarea')].find(
          (el) => isVisible(el) && /配文|描述|caption/i.test((el.getAttribute("aria-label") || "") + (el.getAttribute("aria-placeholder") || ""))
        );
      const dialogButton = (re) =>
        [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] [role="button"]')].find((b) => re.test((b.innerText || "").trim()) && isVisible(b));

      // 「视频帖现在以 Reels 分享」提示点「确定」；之后裁剪 → 编辑 → 配文页，一路只点「继续」
      const arrived = await waitFor(
        () => {
          if (captionBox()) return true;
          const ok = dialogButton(/^(确定|OK)$/);
          if (ok) ok.click();
          const next = dialogButton(/^(继续|Next)$/);
          if (next) next.click();
          report({ stage: "video", ratio: 0.5 });
          return null;
        },
        { timeout: 300000, interval: 1800 }
      );
      if (!arrived) return { ok: false, error: "走不到配文页，视频可能还在处理或被平台拦下了" };

      const { text, cut } = clipText(composeText(payload), 2200);
      if (text) {
        report({ stage: "text" });
        await typeIntoRich(captionBox(), text);
        await sleep(600);
      }
      report({ stage: "save" });
      return {
        ok: true,
        message:
          `Instagram 已填好 Reels 视频${text ? "、配文" : ""}` +
          (cut ? `（配文超 2200 字，截掉 ${cut} 字）` : "") +
          "，停在「分享」前一步——网页版没有草稿箱，请确认后自己点分享",
        detail: { video: true, waiting: true, cut }
      };
    },

    async youtube_video(payload, report = sendProgress) {
      // youtube.com/upload 一般会跳到工作室；没跳（没有频道 / 老地址）就自己去工作室
      if (!/(^|\.)studio\.youtube\.com$/.test(location.hostname)) {
        if (/youtube\.com$/.test(location.hostname) && !/\/upload/.test(location.pathname)) return { navigate: "https://www.youtube.com/upload" };
        return { navigate: "https://studio.youtube.com/" };
      }
      const file = videoFileOf(payload);
      if (!file) return { ok: false, error: VIDEO_MISSING };
      const findInput = () => document.querySelector('input[type=file][name="Filedata"]') || [...document.querySelectorAll("input[type=file]")].find((i) => /video/i.test(i.accept || ""));
      const input = await waitFor(
        () => {
          const hit = findInput();
          if (hit) return hit;
          // 没自动打开上传框：点「创建」→「上传视频」，或直接点上传图标
          const direct = document.querySelector("#upload-icon, ytcp-button#upload-button");
          if (direct && isVisible(direct)) {
            direct.click();
            return null;
          }
          const create = document.querySelector("#create-icon");
          if (create && isVisible(create)) {
            create.click();
            const item = document.querySelector("#text-item-0, tp-yt-paper-item#text-item-0");
            if (item && isVisible(item)) item.click();
          }
          return null;
        },
        { timeout: 40000, interval: 1500 }
      );
      if (!input) {
        if (/create a channel|创建频道/i.test(pageText())) return { ok: false, error: "这个 Google 账号还没有 YouTube 频道，先在 YouTube 上创建频道再推" };
        return { ok: false, error: "YouTube 工作室没有出现上传入口，可能没登录或页面改版了" };
      }
      report({ stage: "video", ratio: 0 });
      setFiles(input, [file]);

      const titleBox = () => document.querySelector("#title-textarea #textbox, ytcp-social-suggestions-textbox#title-textarea #textbox");
      const descBox = () => document.querySelector("#description-textarea #textbox, ytcp-social-suggestions-textbox#description-textarea #textbox");
      const ready = await waitFor(() => titleBox(), { timeout: 90000, interval: 1000 });
      if (!ready) return { ok: false, error: "YouTube 的详情页没有出现，视频可能没传上去，或页面改版了" };

      const title = sliceChars(payload.title, 100);
      if (title) {
        report({ stage: "title" });
        await typeIntoRich(titleBox(), title);
        await sleep(500);
      }
      const desc = sliceChars(payload.body, 5000);
      if (desc && descBox()) {
        report({ stage: "text" });
        await typeIntoRich(descBox(), desc);
        await sleep(500);
      }

      // 等上传完：关掉窗口 / 标签页太早，YouTube 会中断上传
      const progressText = () => {
        const el = document.querySelector("ytcp-video-upload-progress .progress-label, ytcp-video-upload-progress");
        return el ? (el.innerText || "").trim() : "";
      };
      const up = await waitVideoUpload({
        report,
        done: () => /Upload complete|Processing|Checks complete|上传完毕|已上传|正在处理|处理中|检查完毕|SD|HD/i.test(progressText()) && !/Uploading|上传中|正在上传/i.test(progressText()),
        failed: () => (/Upload failed|上传失败|daily upload limit|每日上传/i.exec(progressText()) || [])[0] || "",
        percent: () => {
          const m = progressText().match(/(\d{1,3})\s*%/);
          return m ? Number(m[1]) : null;
        }
      });
      if (!up.ok) return { ok: false, error: up.error };

      return {
        ok: true,
        message:
          `已上传到 YouTube 工作室，填好标题${desc ? "和说明" : ""}，视频已作为草稿保存（不公开）。` +
          "「是否为儿童制作」等设置需要你在打开的窗口里自己选，再决定发布",
        autoSaved: true,
        detail: { video: true, saved: true, waiting: true, waitingLabel: "已存为草稿" }
      };
    },

    /* 观猹：图文 → 普通模式；长文 → 图文混排；都停在「发布帖子」前 */
    async watcha(payload, report = sendProgress) {
      if (!watchaHasToken()) {
        return {
          ok: false,
          loginRequired: true,
          error: "观猹还没登录，请先在这个浏览器里登录观猹，再回来重推"
        };
      }
      const isPhoto = !!(payload && payload.kind === "photo");
      let dlg = await watchaOpenComposer(report);
      if (!dlg) {
        const head = pageText().slice(0, 2400);
        const loginShown = /\/login/.test(location.pathname) || /扫码登录|登录观猹|手机号登录|验证码登录/.test(head);
        return {
          ok: false,
          loginRequired: loginShown,
          error: "没找到观猹的发帖入口（「发个帖子 / 发布」），可能没登录或页面改版了"
        };
      }
      dlg = await watchaSetMode(dlg, !isPhoto);

      const title = sliceChars(payload?.title, WATCHA_TITLE_MAX);
      report({ stage: "title" });
      if (!(await watchaWriteTitle(dlg, title))) {
        return { ok: false, error: "观猹的标题没能填进去，页面可能改版了" };
      }

      const allImages = Array.isArray(payload.images) ? payload.images : [];
      const failed = [];
      let uploaded = 0;

      if (isPhoto) {
        // 普通模式：正文 + 附图（图片在正文外的「附图」区域）
        const body = String(payload.body || "").trim();
        if (body) {
          report({ stage: "text" });
          const cur = watchaComposerDialog() || dlg;
          const editor = watchaEditor(cur);
          if (!editor) return { ok: false, error: "观猹正文编辑区没有出现，页面可能改版了" };
          const ok = await pasteHtmlVerified(editor, { html: textToHtml(body), text: body });
          if (!ok) return { ok: false, error: "正文没能写进观猹编辑器" };
          await sleep(400);
        }
        const images = allImages.slice(0, WATCHA_PHOTO_MAX_IMAGES);
        for (let i = 0; i < images.length; i += 1) {
          report({ stage: "image", current: i, total: images.length });
          const img = images[i];
          const cur = watchaComposerDialog() || dlg;
          try {
            await watchaPasteImage(watchaEditor(cur), img, cur);
            uploaded += 1;
          } catch (e) {
            failed.push(img.filename || `第 ${i + 1} 张`);
          }
          report({ stage: "image", current: i + 1, total: images.length });
        }
        await sleep(600);
        await watchaWriteTitle(watchaComposerDialog() || dlg, title);
        const cut =
          allImages.length > images.length
            ? `（观猹一份帖子最多 18 张，后 ${allImages.length - images.length} 张没带）`
            : "";
        if (failed.length) {
          return {
            ok: false,
            error:
              `有 ${failed.length} 张图片没传上去（${failed.slice(0, 3).join("、")}）；标题和正文已填入观猹发帖框，` +
              "可在页面里手动补图后再点「发布帖子」",
            detail: { images: uploaded, saved: false, waiting: true, waitingLabel: "停在发布前", failed }
          };
        }
        return await finishWithAutoPublish(
          "watcha",
          watchaWaitingResult(
            `已填入观猹图文（普通模式）：${uploaded} 张图片${cut}；观猹没有草稿箱，已停在「发布帖子」前，别关这个标签页，确认后自己点发布`,
            { images: uploaded }
          ),
          payload,
          report
        );
      }

      // 图文混排（长文）：标题 + 正文段落 / 图片按顺序插进正文
      const segments = Array.isArray(payload.segments) ? payload.segments : [];
      const getImg = imageLookup(payload);
      const htmlTotal = segments.filter((s) => s && s.type === "html").length;
      const imgTotal = segments.filter((s) => s && s.type === "image").length;
      let htmlIdx = 0;
      let imgIdx = 0;
      let wroteAnything = false;
      for (const seg of segments) {
        if (!seg) continue;
        const cur = watchaComposerDialog() || dlg;
        const editor = watchaEditor(cur);
        if (!editor) return { ok: false, error: "观猹正文编辑区不见了，页面可能改版了" };
        if (seg.type === "html") {
          htmlIdx += 1;
          report({ stage: "text", current: htmlIdx, total: htmlTotal });
          const ok = await pasteHtmlVerified(editor, seg);
          if (!ok) return { ok: false, error: "有正文段落没能写进观猹编辑器，页面可能改版了" };
          wroteAnything = true;
          await sleep(350);
        } else if (seg.type === "image") {
          const img = getImg(seg);
          imgIdx += 1;
          if (!img || !img.dataUrl) {
            failed.push(`第 ${imgIdx} 张`);
            continue;
          }
          report({ stage: "image", current: imgIdx - 1, total: imgTotal });
          try {
            await watchaPasteImage(editor, img, cur);
            uploaded += 1;
          } catch (e) {
            failed.push(img.filename || `第 ${imgIdx} 张`);
          }
          report({ stage: "image", current: imgIdx, total: imgTotal });
        }
      }
      if (!wroteAnything && !uploaded) {
        return { ok: false, error: "文章正文是空的，观猹图文混排至少要 500 字和 1 张正文图片" };
      }
      await sleep(600);
      await watchaWriteTitle(watchaComposerDialog() || dlg, title);
      if (failed.length) {
        return {
          ok: false,
          error:
            `有 ${failed.length} 张图片没传上去（${failed.slice(0, 3).join("、")}）；正文已填入观猹图文混排编辑器，` +
            "请在页面里手动补图后再点「发布帖子」",
          detail: { images: uploaded, saved: false, waiting: true, waitingLabel: "停在发布前", failed }
        };
      }
      return await finishWithAutoPublish(
        "watcha",
        watchaWaitingResult(
          `已填入观猹长文（图文混排）：${uploaded} 张正文图片；观猹没有草稿箱，已停在「发布帖子」前，别关这个标签页，确认后自己点发布`,
          { images: uploaded }
        ),
        payload,
        report
      );
    }
  };

  /* ------------------------------------------------------------------ */
  /* 登录墙 / 安全验证                                                    */
  /*                                                                     */
  /* 未登录时平台几乎都是 302 到登录页（实测落点：/login、/signin、        */
  /* auth/page/login、redirectReason=401、passport.*；IG 与 FB 停在首页但  */
  /* 露出口令框；公众号是扫码登录，只能认文案；CSDN 走的是安全验证页）。    */
  /* 适配器只看得到「编辑器没加载出来」，以前就报「页面可能改版了」，       */
  /* 用户照着去查改版、去提 Issue 都是白跑。所以跑适配器之前先认一次。      */
  /* ------------------------------------------------------------------ */

  const LOGIN_URL_RE =
    /(\/login\b|\/signin\b|\/sign_in\b|\/log_in\b|\/accounts\/login|auth\/page\/login|redirectReason=401|[?&]mode=login(&|$)|passport\.)/i;
  const EDITOR_SEL = ".CodeMirror, .ProseMirror, .ql-editor, .DraftEditor-root, .syl-editor, [contenteditable='true']";
  // 公众号是扫码登录，没有口令框，只能认文案；只认登录页独有的那两句，
  // 别把首页上的「微信扫一扫」宣传语当成登录墙
  const WECHAT_QR_RE = /使用账号登录|选择公众平台账号登录/;
  const VERIFY_RE = /安全验证|Security Verification|verify you are human|完成验证/i;

  function editorMounted() {
    return [...document.querySelectorAll(EDITOR_SEL)].some(isVisible);
  }

  /** "login" 需要登录 / "verify" 卡在安全验证 / "" 没有登录墙 */
  function loginWallKind() {
    try {
      if (LOGIN_URL_RE.test(location.pathname + location.search)) return "login";
      if (editorMounted()) return "";
      if ([...document.querySelectorAll('input[type="password"]')].some(isVisible)) return "login";
      const text = (document.body && document.body.innerText) || "";
      if (/(^|\.)mp\.weixin\.qq\.com$/i.test(location.hostname) && WECHAT_QR_RE.test(text.slice(0, 400))) {
        return "login";
      }
      // 安全验证只认标题：正文里「完成验证」「安全验证」这类词到处都是（51CTO 首页就命中过），
      // 用正文判会把正常的未登录页说成验证页
      if (VERIFY_RE.test(document.title || "")) return "verify";
    } catch (e) {
      /* 认不出来就当没有 */
    }
    return "";
  }

  // 站点名，不是面板里的入口名：「请先登录小红书写长文」说起来别扭
  const STATION_NAME = {
    wechat: "公众号",
    wechat_photo: "公众号",
    xhs: "小红书",
    xhs_article: "小红书",
    juejin: "掘金",
    juejin_pin: "掘金",
    segmentfault: "思否",
    csdn: "CSDN",
    cnblogs: "博客园",
    cto51: "51CTO",
    zhihu: "知乎",
    toutiao: "头条号",
    smzdm: "什么值得买",
    instagram: "Instagram",
    x: "X",
    facebook: "Facebook",
    reddit: "Reddit",
    xhs_video: "小红书",
    wechat_video: "公众号",
    douyin_video: "抖音创作者中心",
    bilibili_video: "B 站创作中心",
    watcha: "观猹",
    tiktok_video: "TikTok",
    instagram_video: "Instagram",
    youtube_video: "YouTube"
  };

  function loginWallError(platformId, kind) {
    const site = STATION_NAME[platformId] || "这个平台";
    if (kind === "verify") {
      return `打开${site}时弹出了安全验证（多半是登录过期），先在这个浏览器里完成验证，再回来重推`;
    }
    return `${site} 还没登录，请先在这个浏览器里登录${site}，再回来重推`;
  }

  /* ------------------------------------------------------------------ */
  /* 消息入口                                                            */
  /* ------------------------------------------------------------------ */

  window.addEventListener("message", async (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const data = ev.data;
    if (!data || data.source !== SRC_BRIDGE || !data.id) return;

    // S1：只认带着本轮密钥的请求。对不上（还没上膛 / 页面伪造）就回一个不带回执密钥的 unarmed，
    // bridge 据此让后台重新上膛再发，不会一直空等；密钥用一次就作废
    if (!armed || typeof data.key !== "string" || data.key !== armed.req) {
      postToWindow({ source: SRC_PAGE, id: data.id, unarmed: true }, "*");
      return;
    }
    const replyKey = armed.reply;
    armed = null;
    // 上一轮还没结束就不接新的：同一个编辑器里同时粘两份会乱
    if (currentJobId) {
      postToWindow(
        {
          source: SRC_PAGE,
          id: data.id,
          key: replyKey,
          result: { ok: false, error: "页面里上一轮还没结束，墨川没有重复写入", adapterVersion: ADAPTER_VERSION }
        },
        "*"
      );
      return;
    }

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
      // R8：被叫停的这一轮，结果里注明，没点过保存就不算成功
      if (aborted) {
        result.aborted = true;
        if (result.ok && !result.clicked.length) {
          result.ok = false;
          result.error = abortError().message;
        }
      }
      postToWindow({ source: SRC_PAGE, id: data.id, key: replyKey, result }, "*");
    };
    clickLog = [];
    aborted = false;
    abortReason = "";

    const adapter = adapters[data.platformId];
    if (!adapter) {
      reply({ ok: false, error: "没有这个平台的适配器：" + data.platformId });
      return;
    }
    // 被踢到登录页就别再跑适配器：白等几十秒，最后还会误报「页面可能改版了」
    const wall = loginWallKind();
    if (wall) {
      LOG("登录墙", data.platformId, wall, location.href);
      reply({ ok: false, loginRequired: true, loginWall: wall, error: loginWallError(data.platformId, wall) });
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
      const uncertain = clickLog.some((label) => /（自动发布|（确认发布/.test(label) || SAVE_ALLOW.test(label));
      reply({ ok: false, uncertain, error: String((e && e.message) || e) });
    } finally {
      currentJobId = null;
      currentPlatform = null;
    }
  });

  // R8：取消 / 超时通知（bridge 从后台转来）。只叫停正在跑的这一轮；ids 为空表示叫停当前这一轮
  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const data = ev.data;
    if (!data || data.source !== SRC_ABORT || !currentJobId) return;
    const ids = Array.isArray(data.ids) ? data.ids : [];
    if (ids.length && !ids.includes(currentJobId)) return;
    aborted = true;
    abortReason = String(data.reason || "任务已取消").slice(0, 60);
    LOG("收到停止通知", currentPlatform, abortReason);
  });

  // S6：加载时不再往控制台打「适配器已就绪」，平时刷这些站点不留痕迹；推送时的日志照旧
})();
