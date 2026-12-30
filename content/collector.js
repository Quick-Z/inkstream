/**
 * 墨川 — 采集器（页面主世界）
 *
 * 只有一件事：把当前页面读成一份「标题 + 正文 + 图片 + 视频」的结构化数据。
 * 跑在 MAIN world，所以能读到小红书 / 公众号页面自己的全局数据；
 * 结果通过 window.postMessage 交给隔离世界的 collect-bridge.js，再由它送回扩展。
 *
 * 不写任何东西回页面，不点关注、不点赞；只有 Instagram 多图会点「下一张」把图翻完。
 */
(() => {
  const VERSION = 17;
  const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;
  // S5 / S6：版本号和 teardown 不再挂在 window 上（页面可写、可零成本识别），也不再替换全局 postMessage。
  // 改成私有探测事件：已有实例在捕获阶段回 { version, teardown } 并拦下事件。
  // 版本一样或更新就跳过；旧的先摘掉监听再装新的，老标签页不用刷新也能用上新采集器（后台按版本号补注入）。
  const PROBE_EVENT = "inkstream:collector-probe";
  const ARM_EVENT = "inkstream:collector-arm";
  {
    const probe = {};
    try {
      window.dispatchEvent(new CustomEvent(PROBE_EVENT, { detail: probe }));
    } catch (e) {
      /* ignore */
    }
    if ((Number(probe.version) || 0) >= VERSION) return;
    if (typeof probe.teardown === "function") {
      try {
        probe.teardown();
      } catch (e) {
        /* ignore */
      }
    }
  }
  // ≤6 的旧实例把版本号和 teardown 挂在 window 上：摘掉它的监听，顺手把全局标记清掉。
  // 它们换掉的 window.postMessage 包装没法还原（原生函数没留下），所以本版的来源字符串都换了新名字，
  // 包装只拦旧名字，拦不到新消息；旧实例也收不到新请求。页面刷新后包装自然消失。
  if (typeof window.__inkstreamCollectorTeardown === "function") {
    try {
      window.__inkstreamCollectorTeardown();
    } catch (e) {
      /* ignore */
    }
  }
  try {
    delete window.__inkstreamCollectorTeardown;
    delete window.__inkstreamCollectorVersion;
  } catch (e) {
    /* ignore */
  }

  // S5：和 collect-bridge.js 的 BRIDGE_PROTOCOL 4 配套。请求带后台「上膛」时给的一次性 req 密钥，
  // 回包带 reply 密钥（见 shared/msg-guard.js）
  const SRC_IN = "inkstream-collect-req";
  const SRC_OUT = "inkstream-collect-result";

  /* ------------------------------------------------------------------ */
  /* 消息                                                                */
  /* ------------------------------------------------------------------ */

  let inFlight = null;
  // 后台最近一次上膛给的密钥；req 用一次就作废
  let armed = null;
  // 先拿住当前的 postMessage：之后页面再改写它也截不到回包
  const postToWindow = window.postMessage.bind(window);

  function onProbe(ev) {
    ev.stopImmediatePropagation();
    const d = ev.detail;
    if (d && typeof d === "object") {
      d.version = VERSION;
      d.teardown = teardown;
    }
  }

  function onArm(ev) {
    ev.stopImmediatePropagation();
    const d = ev.detail;
    if (!d || typeof d !== "object") return;
    const req = typeof d.req === "string" ? d.req : "";
    const replyKey = typeof d.reply === "string" ? d.reply : "";
    d.req = "";
    d.reply = "";
    d.version = VERSION;
    if (req.length < 16 || replyKey.length < 16) return;
    armed = { req, reply: replyKey };
    d.ok = true;
  }

  function onPageMessage(ev) {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const data = ev.data;
    if (!data || data.source !== SRC_IN || !data.id) return;
    // 密钥对不上（还没上膛 / 页面伪造）：回一个不带密钥的 unarmed，bridge 让后台重新上膛再发
    if (!armed || typeof data.key !== "string" || data.key !== armed.req) {
      postToWindow({ source: SRC_OUT, id: data.id, unarmed: true }, "*");
      return;
    }
    const replyKey = armed.reply;
    armed = null;

    if (data.type === "collect") {
      // 扩展那边可能因为页面跳转重发同一条请求，这里只跑一次；每条请求用自己的密钥回
      if (!inFlight) {
        inFlight = collectSafely(data.url).finally(() => {
          inFlight = null;
        });
      }
      inFlight.then((result) => reply(data.id, replyKey, result));
    }
  }

  function teardown() {
    window.removeEventListener("message", onPageMessage);
    window.removeEventListener(PROBE_EVENT, onProbe, true);
    window.removeEventListener(ARM_EVENT, onArm, true);
  }

  window.addEventListener(PROBE_EVENT, onProbe, true);
  window.addEventListener(ARM_EVENT, onArm, true);
  window.addEventListener("message", onPageMessage);

  function reply(id, key, result) {
    try {
      postToWindow({ source: SRC_OUT, id, key, result, version: VERSION }, "*");
    } catch (e) {
      /* ignore */
    }
  }

  async function collectSafely(url) {
    try {
      const platform = detectPlatform(url || location.href);
      const data = await withTimeout(runCollector(platform, url || location.href), 60000);
      return normalize(data, platform, url || location.href);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), platform: detectPlatform(location.href) };
    }
  }

  /* ------------------------------------------------------------------ */
  /* 工具                                                                */
  /* ------------------------------------------------------------------ */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      sleep(ms).then(() => {
        throw new Error("页面读取超时");
      })
    ]);
  }

  async function waitFor(fn, timeout = 10000, step = 250) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        const hit = fn();
        if (hit) return hit;
      } catch (e) {
        /* ignore */
      }
      await sleep(step);
    }
    return null;
  }

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  function textOf(sel, root = document) {
    const el = typeof sel === "string" ? $(sel, root) : sel;
    return el ? String(el.innerText || el.textContent || "").replace(/\u00a0/g, " ").trim() : "";
  }

  function meta(prop) {
    const el =
      document.querySelector(`meta[property="${prop}"]`) ||
      document.querySelector(`meta[name="${prop}"]`) ||
      document.querySelector(`meta[itemprop="${prop}"]`);
    return el ? String(el.getAttribute("content") || "").trim() : "";
  }

  function abs(url) {
    const raw = String(url || "").trim();
    if (!raw) return "";
    if (/^(data:|blob:|javascript:)/i.test(raw)) return "";
    try {
      const u = new URL(raw, location.href);
      // 老页面里常给 http 的图，扩展只申请了 https 权限，这里统一升级
      if (u.protocol === "http:" && /(^|\.)(qpic\.cn|xhscdn\.com|twimg\.com|fbcdn\.net|cdninstagram\.com)$/i.test(u.hostname)) {
        u.protocol = "https:";
      }
      return u.href;
    } catch (e) {
      return "";
    }
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch (e) {
      return "";
    }
  }

  const AVATAR_HINT = /avatar|head_img|profile|t39\.3042|t51\.2885-19|emotion|emoji|qrcode|qr_code|icon/i;

  function isJunkImage(url, width) {
    if (!url) return true;
    if (/^data:image\/(gif|svg)/i.test(url)) return true;
    if (/\.svg(\?|$)/i.test(url)) return true;
    if (AVATAR_HINT.test(url)) return true;
    if (width && width < 120) return true;
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* Markdown                                                            */
  /* ------------------------------------------------------------------ */

  const BLOCK = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DIV", "DL", "DD", "DT", "FIELDSET",
    "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6",
    "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "UL"
  ]);

  function escapeMd(text) {
    return String(text || "")
      .replace(/\u200b/g, "")
      .replace(/\\/g, "\\\\")
      .replace(/([`*_[\]])/g, "\\$1");
  }

  function imageSrc(img) {
    const raw =
      img.getAttribute("data-src") ||
      img.getAttribute("data-original") ||
      img.getAttribute("data-lazy-src") ||
      img.getAttribute("data-actualsrc") ||
      img.currentSrc ||
      img.getAttribute("src") ||
      "";
    return abs(raw);
  }

  function inlineMd(node) {
    let out = "";
    node.childNodes.forEach((n) => {
      if (n.nodeType === 3) {
        out += escapeMd(String(n.nodeValue || "").replace(/\s+/g, " "));
        return;
      }
      if (n.nodeType !== 1) return;
      const tag = n.tagName;
      if (tag === "BR") {
        out += "  \n";
        return;
      }
      if (tag === "IMG") {
        const src = imageSrc(n);
        if (!src) return;
        const alt = String(n.getAttribute("alt") || "").replace(/[\]\n]/g, " ").trim();
        out += `![${alt}](${src})`;
        return;
      }
      if (tag === "STRONG" || tag === "B") {
        const t = inlineMd(n).trim();
        if (t) out += `**${t}**`;
        return;
      }
      if (tag === "EM" || tag === "I") {
        const t = inlineMd(n).trim();
        if (t) out += `*${t}*`;
        return;
      }
      if (tag === "CODE") {
        out += "`" + String(n.textContent || "").replace(/`/g, "'") + "`";
        return;
      }
      if (tag === "A") {
        const href = abs(n.getAttribute("href"));
        const t = inlineMd(n).trim();
        if (!t) return;
        out += href && !href.startsWith(location.origin) ? `[${t}](${href})` : t;
        return;
      }
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "IFRAME" || tag === "SVG") return;
      if (BLOCK.has(tag)) {
        const inner = blockMd(n);
        if (inner) out += `\n\n${inner}\n\n`;
        return;
      }
      out += inlineMd(n);
    });
    return out;
  }

  function blockMd(el) {
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) {
      const t = inlineMd(el).trim();
      return t ? `${"#".repeat(Number(tag[1]))} ${t}` : "";
    }
    if (tag === "P") return inlineMd(el).trim();
    if (tag === "HR") return "---";
    if (tag === "PRE") {
      const code = String(el.textContent || "").replace(/\n+$/, "");
      return code ? "```\n" + code + "\n```" : "";
    }
    if (tag === "BLOCKQUOTE") {
      const inner = inlineMd(el).trim();
      return inner ? inner.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n") : "";
    }
    if (tag === "UL" || tag === "OL") {
      const items = [...el.children].filter((c) => c.tagName === "LI");
      return items
        .map((li, i) => {
          const bullet = tag === "OL" ? `${i + 1}. ` : "- ";
          const body = inlineMd(li)
            .trim()
            .replace(/\n{3,}/g, "\n\n");
          return bullet + body.replace(/\n/g, "\n  ");
        })
        .join("\n");
    }
    if (tag === "TABLE") {
      const rows = $$("tr", el).map((tr) =>
        $$("th,td", tr).map((cell) => inlineMd(cell).replace(/\n+/g, " ").trim())
      );
      if (!rows.length) return "";
      const width = Math.max(...rows.map((r) => r.length));
      const line = (cells) => `| ${cells.concat(Array(width - cells.length).fill("")).join(" | ")} |`;
      return [line(rows[0]), `| ${Array(width).fill("---").join(" | ")} |`, ...rows.slice(1).map(line)].join("\n");
    }
    return inlineMd(el).trim();
  }

  function cleanMarkdown(md) {
    return String(md || "")
      .replace(/\r\n/g, "\n")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function textFromMarkdown(md) {
    return String(md || "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[#>*_`~\-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function mdImages(md) {
    const out = [];
    const seen = new Set();
    const re = /!\[([^\]]*)\]\((https?:[^)\s]+)\)/g;
    let m;
    while ((m = re.exec(md))) {
      const url = m[2];
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({ url, alt: m[1] || "" });
    }
    return out;
  }

  function imagesToMarkdown(images) {
    return images.map((img) => `![](${img.url})`).join("\n\n");
  }

  /** 小红书 / X 的正文常以 #话题 开头，转 Markdown 时别让它变成标题 */
  function escapeLeadingHash(text) {
    return String(text || "").replace(/^(\s*)#/gm, "$1\\#");
  }

  /* ------------------------------------------------------------------ */
  /* 平台判断                                                            */
  /* ------------------------------------------------------------------ */

  function detectPlatform(url) {
    const host = hostOf(url || location.href);
    if (!host) return "generic";
    if (host === "mp.weixin.qq.com") return "wechat";
    if (host.endsWith("xiaohongshu.com") || host.endsWith("xhslink.com")) return "xhs";
    if (host.endsWith("instagram.com")) return "instagram";
    if (host === "x.com" || host.endsWith("twitter.com")) return "x";
    if (host.endsWith("facebook.com")) return "facebook";
    if (host === "reddit.com" || host.endsWith(".reddit.com")) return "reddit";
    if (host.endsWith("douyin.com") || host.endsWith("iesdouyin.com")) return "douyin";
    if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return "tiktok";
    if (host.endsWith("weibo.com") || host.endsWith("weibo.cn")) return "weibo";
    if (host.endsWith("zhihu.com")) return "zhihu";
    if (host === "feishu.cn" || host.endsWith(".feishu.cn")) return "feishu";
    if (host.endsWith("kuaishou.com")) return "kuaishou";
    if (host.endsWith("bilibili.com") || host === "b23.tv") return "bilibili";
    if (host.endsWith("toutiao.com")) return "toutiao";
    if (host.endsWith("douban.com")) return "douban";
    if (host.endsWith("threads.net") || host.endsWith("threads.com")) return "threads";
    if (/(^|\.)pinterest\.[a-z.]+$/.test(host) || host === "pin.it") return "pinterest";
    /* @dev-only */ if (host.endsWith("youtube.com") || host === "youtu.be") return "youtube"; /* @end-dev-only */
    if (host === "bsky.app" || host.endsWith(".bsky.app")) return "bluesky";
    return "generic";
  }

  function runCollector(platform, url) {
    switch (platform) {
      case "wechat":
        return collectWechat();
      case "xhs":
        return collectXhs();
      case "instagram":
        return collectInstagram(url);
      case "x":
        return collectX();
      case "facebook":
        return collectFacebook(url);
      case "reddit":
        return collectReddit(url);
      case "douyin":
        return collectDouyin(url);
      case "tiktok":
        return collectTiktok(url);
      case "weibo":
        return collectWeibo(url);
      case "zhihu":
        return collectZhihu(url);
      case "feishu":
        return collectFeishu();
      case "kuaishou":
        return collectKuaishou(url);
      case "bilibili":
        return collectBilibili(url);
      case "toutiao":
        return collectToutiao(url);
      case "douban":
        return collectDouban(url);
      case "threads":
        return collectThreads(url);
      case "pinterest":
        return collectPinterest(url);
      /* @dev-only */
      case "youtube":
        return collectYoutube(url);
      /* @end-dev-only */
      case "bluesky":
        return collectBluesky(url);
      default:
        return collectGeneric();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 公众号                                                              */
  /* ------------------------------------------------------------------ */

  async function collectWechat() {
    await waitFor(() => $("#js_content") || window.cgiDataNew || $("#activity-name"), 12000);

    const cgi = window.cgiDataNew || {};
    const content = $("#js_content");
    const gallery = !!(
      (content && content.querySelector(".image_content, #js_image_content")) ||
      document.body.classList.contains("page_share_img")
    );

    const title =
      textOf("#activity-name") ||
      textOf(".rich_media_title") ||
      textOf("#js_image_content .rich_media_title") ||
      cgi.title ||
      meta("og:title") ||
      document.title;

    const author = textOf("#js_name") || textOf(".profile_nickname") || cgi.nick_name || meta("author");
    const published = cgi.create_time || textOf("#publish_time") || "";
    const desc = String(cgi.desc || "").trim();

    let markdown = "";
    let images = [];

    if (gallery) {
      const pics = Array.isArray(cgi.picture_page_info_list) ? cgi.picture_page_info_list : [];
      images = pics
        .map((p) => ({ url: abs(p && p.cdn_url), w: p && p.width, h: p && p.height }))
        .filter((p) => p.url);
      if (!images.length && content) {
        images = $$("img", content)
          .map((img) => ({ url: imageSrc(img), w: img.naturalWidth }))
          .filter((p) => p.url && !isJunkImage(p.url, p.w));
      }
      // 图文可能同一张图有好几种尺寸，按去掉参数后的路径去重
      const seen = new Set();
      images = images.filter((p) => {
        const key = p.url.split("?")[0];
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const body = cleanMarkdown(desc || "");
      markdown = cleanMarkdown([body, imagesToMarkdown(images)].filter(Boolean).join("\n\n"));
    } else if (content) {
      markdown = cleanMarkdown(blockMd(content));
      if (!markdown) markdown = cleanMarkdown(inlineMd(content));
      if (!markdown) {
        images = $$("img", content)
          .map((img) => ({ url: imageSrc(img), w: img.naturalWidth }))
          .filter((p) => p.url && !isJunkImage(p.url, p.w));
        markdown = imagesToMarkdown(images);
      }
    }

    const videos = [];
    if (content) {
      $$("iframe", content).forEach((f) => {
        const src = abs(f.getAttribute("src") || f.getAttribute("data-src"));
        const mpvid = f.getAttribute("data-mpvid") || "";
        if (src && (/video|mpvideo/i.test(src) || /video_iframe/i.test(f.className))) {
          videos.push({ url: src, kind: "embed", id: mpvid, poster: "" });
        }
      });
      $$("video", content).forEach((v) => {
        const src = abs(v.currentSrc || v.getAttribute("src"));
        if (src) videos.push({ url: src, kind: "video", poster: abs(v.getAttribute("poster")) });
      });
    }

    return {
      kind: gallery ? "gallery" : "article",
      title,
      author,
      authorUrl: "",
      publishedAt: published,
      text: gallery ? desc || "" : textFromMarkdown(markdown),
      markdown,
      videos,
      extras: gallery ? { imageCount: images.length } : {}
    };
  }

  /* ------------------------------------------------------------------ */
  /* 小红书                                                              */
  /* ------------------------------------------------------------------ */

  function xhsNoteId() {
    const m = location.pathname.match(/\/(?:explore|discovery\/item)\/([0-9a-z]+)/i);
    return m ? m[1] : "";
  }

  function xhsState() {
    const state = window.__INITIAL_STATE__;
    const note = state && state.note;
    const map = (note && note.noteDetailMap) || {};
    const id = xhsNoteId();
    if (id && map[id] && map[id].note) return map[id].note;
    const current = note && note.currentNoteId;
    if (current && map[current] && map[current].note) return map[current].note;
    for (const key of Object.keys(map)) {
      if (map[key] && map[key].note && map[key].note.noteId) return map[key].note;
    }
    return null;
  }

  function xhsVideoUrl(note) {
    const video = note && note.video;
    if (!video) return { url: "", poster: "" };
    const found = [];
    const walk = (node, depth) => {
      if (!node || depth > 6) return;
      if (Array.isArray(node)) {
        node.forEach((n) => walk(n, depth + 1));
        return;
      }
      if (typeof node !== "object") return;
      if (typeof node.masterUrl === "string" && /^https?:/.test(node.masterUrl)) {
        found.push({ url: node.masterUrl, w: node.width || 0, h: node.height || 0 });
      }
      Object.keys(node).forEach((k) => {
        if (k === "masterUrl") return;
        walk(node[k], depth + 1);
      });
    };
    walk(video.media || video, 0);
    found.sort((a, b) => (b.w || 0) - (a.w || 0));
    const best = found[0];
    const poster = abs(
      (video.image && (video.image.firstFrame || video.image.thumbnail)) ||
        (note.imageList && note.imageList[0] && note.imageList[0].urlDefault) ||
        ""
    );
    return { url: best ? best.url : "", poster };
  }

  async function collectXhs() {
    await waitFor(() => xhsState() || $("#detail-title") || $("#detail-desc"), 15000);

    const note = xhsState();
    if (note) {
      const images = (note.imageList || [])
        .map((img) => ({
          url: abs(img.urlDefault || img.urlPre || (img.infoList && img.infoList[0] && img.infoList[0].url) || ""),
          w: img.width,
          h: img.height
        }))
        .filter((img) => img.url);
      const body = String(note.desc || "").trim();
      const bodyMd = escapeLeadingHash(body);
      const title = String(note.title || "").trim();
      const video = xhsVideoUrl(note);
      const markdown = cleanMarkdown([bodyMd, imagesToMarkdown(images)].filter(Boolean).join("\n\n"));
      return {
        kind: note.type === "video" ? "video" : "gallery",
        title: title || body.slice(0, 40),
        author: (note.user && note.user.nickname) || "",
        authorUrl: note.user && note.user.userId ? `https://www.xiaohongshu.com/user/profile/${note.user.userId}` : "",
        publishedAt: note.time ? new Date(note.time).toISOString() : "",
        text: body,
        markdown,
        videos: video.url ? [{ url: video.url, kind: "video", poster: video.poster, title }] : [],
        extras: { ipLocation: note.ipLocation || "", expectedImages: note.imageList?.length || 0 }
      };
    }

    // 页面结构变了就退回 DOM
    const title = textOf("#detail-title") || meta("og:title");
    const desc = textOf("#detail-desc") || meta("description");
    const images = $$(".swiper-slide img, .note-slider img, .media-container img")
      .map((img) => ({ url: imageSrc(img), w: img.naturalWidth }))
      .filter((img) => img.url && !isJunkImage(img.url, img.w));
    const markdown = cleanMarkdown([desc, imagesToMarkdown(images)].filter(Boolean).join("\n\n"));
    return {
      kind: $("video") ? "video" : "gallery",
      title,
      author: textOf(".author-wrapper .username") || textOf(".username"),
      authorUrl: "",
      publishedAt: textOf(".bottom-container .date"),
      text: desc,
      markdown,
      videos: []
    };
  }

  /* ------------------------------------------------------------------ */
  /* Instagram                                                           */
  /* ------------------------------------------------------------------ */

  function igBest(src) {
    const url = abs(src);
    if (!url) return "";
    // scontent 的参数是签名绑死的，改一个字节就 403，所以这里原样返回，
    // 真正的原图得从页面内嵌 JSON 里拿（见下面的 igPostJson）。
    return url;
  }

  /** 从候选里挑最好的：优先「没被裁过」的，再比面积 */
  function igCandidatesPick(cands) {
    let best = null;
    let bestScore = -1;
    for (const c of cands || []) {
      if (!c || !c.url) continue;
      // stp=c288.0.864.864a_dst-jpg_e35_s640x640_tt6 —— c…a 这一段是从原图上裁出来的方块
      const cropped = /stp=[^&]*[_-]c\d+\.\d+\.\d+\.\d+a/.test(c.url);
      const score = (cropped ? 0 : 1e12) + (c.width || 0) * (c.height || 0);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  /**
   * Instagram 的图片直链在 DOM 里是「裁切 + 缩到 640」的版本，
   * 原图只在页面内嵌的 application/json 里（image_versions2.candidates）。
   * 按帖子 shortcode 定位到这一条，别捞到下面推荐流里的别的帖子。
   */
  function igPostJson(code) {
    const scripts = $$('script[type="application/json"]').filter((s) => /image_versions2/.test(s.textContent || ""));
    if (!scripts.length) return null;

    return bestPostMedia(scripts, code, true);
  }

  // 搜索跳入详情时，同一编号可能先出现纯文字摘要或封面，后出现完整轮播。
  function bestPostMedia(scripts, code, instagram = false) {
    let best = null, caption = null, score = -1;
    for (const script of scripts) {
      const raw = script.textContent || "";
      if (!raw.includes(code)) continue;
      let root;
      try { root = JSON.parse(raw); } catch { continue; }
      deepFind(root, node => {
        if (node.code !== code && !(instagram && node.shortcode === code)) return false;
        if (!instagram && !node.user) return false;
        if (node.caption?.text) caption ||= node.caption;
        const slides = node.carousel_media?.length ? node.carousel_media : [node];
        const count = slides.filter(m => m?.image_versions2?.candidates?.some(c => c?.url) || m?.video_versions?.some(v => v?.url)).length;
        if (!count && (instagram || !("caption" in node))) return false;
        const rank = count * 4 + (node.carousel_media?.length ? 2 : 0) + (node.caption?.text ? 1 : 0);
        if (rank > score) { best = node; score = rank; }
        return false;
      }, 80);
    }
    return best && !best.caption?.text && caption ? { ...best, caption } : best;
  }

  function igFromPostJson(code) {
    const media = igPostJson(code);
    if (!media) return null;

    const slides =
      Array.isArray(media.carousel_media) && media.carousel_media.length ? media.carousel_media : [media];
    const images = [];
    const videos = [];
    const seen = new Set();

    for (const m of slides) {
      if (!m || !m.image_versions2) continue;
      const pick = igCandidatesPick(m.image_versions2.candidates);
      const poster = pick ? abs(pick.url) : "";
      const video = Array.isArray(m.video_versions) ? m.video_versions.find((v) => v && v.url) : null;
      if (video) {
        // 视频这一页只留封面，不塞进图片列表
        videos.push({ url: abs(video.url), kind: "video", poster, note: "" });
        continue;
      }
      if (!poster) continue;
      const key = poster.split("?")[0];
      if (seen.has(key)) continue;
      seen.add(key);
      images.push({ url: poster, alt: "" });
    }

    const caption = String((media.caption && media.caption.text) || "").trim();
    const user = (media.owner && media.owner.username) || (media.user && media.user.username) || "";
    const takenAt = media.taken_at ? new Date(media.taken_at * 1000).toISOString() : "";
    const markdown = cleanMarkdown(
      [escapeLeadingHash(caption), imagesToMarkdown(images)].filter(Boolean).join("\n\n")
    );

    return {
      kind: videos.length ? "video" : images.length > 1 ? "gallery" : "post",
      title: caption ? caption.split("\n")[0].slice(0, 80) : user,
      author: user,
      authorUrl: user ? `https://www.instagram.com/${user}/` : "",
      publishedAt: takenAt,
      text: caption,
      markdown,
      videos,
      extras: { likes: !media.like_and_view_counts_disabled && Number.isInteger(media.like_count) ? media.like_count : -1,
        expectedImages: Math.max(slides.length, Number(media.carousel_media_count) || 0) },
      loggedOut: false
    };
  }

  function igFromMeta() {
    const ogTitle = meta("og:title");
    const desc = meta("description") || meta("og:description");
    const image = abs(meta("og:image"));
    let author = "";
    let title = "";
    const m = ogTitle.match(/^Instagram\s*(?:用户)?\s*([^:：]+?)\s*[:：]\s*["“]([\s\S]*?)["”]\s*$/);
    if (m) {
      author = m[1].trim();
      title = m[2].trim().split("\n")[0].slice(0, 80);
    } else {
      const m2 = ogTitle.match(/^(.*?)\s*[(@（]/);
      author = (m2 ? m2[1] : ogTitle).trim();
      title = author;
    }
    const text = desc.replace(/^.*?["“]/, "").replace(/["”].*$/, "").trim();
    const markdown = cleanMarkdown([text, image ? `![](${image})` : ""].filter(Boolean).join("\n\n"));
    return {
      kind: "post",
      title,
      author,
      authorUrl: author ? `https://www.instagram.com/${author.replace(/^@/, "")}/` : "",
      publishedAt: textOf("time") ? $("time").getAttribute("datetime") || "" : "",
      text,
      markdown,
      videos: [],
      loggedOut: !$("article")
    };
  }

  async function collectInstagram(url) {
    // 批量采集打开单帖时也可能被送到登录页，不能把登录页的描述当成帖子保存。
    const loginPage = () =>
      /^\/(?:accounts\/login|challenge|checkpoint)(?:\/|$)/.test(location.pathname) ||
      !!$('input[type="password"], form[action*="/accounts/login"]');
    const postCode = (path) => path.match(/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)\/?$/)?.[1];
    const code = postCode(new URL(url).pathname);
    // 失效链接可能跳回首页或下一条推荐，不能从推荐流里拿第一条充数。
    const atPost = () => code && postCode(location.pathname) === code && /(^|\.)instagram\.com$/.test(location.hostname);
    await waitFor(() => loginPage() || !atPost() || $("article") || meta("og:title") ||
      $$('script[type="application/json"]').some((s) => s.textContent.includes(code) && s.textContent.includes("image_versions2")), 12000);
    if (loginPage()) return { loggedOut: true };
    if (!atPost()) throw new Error("没有打开目标 Instagram 帖子，可能已删除或不可见");

    // 先读内嵌 JSON：DOM 里的 <img> 是 640×640 的方形裁切图，而且一次只有一张
    const fromJson = igFromPostJson(code);
    if (fromJson && (fromJson.videos.length || /!\[[^\]]*\]\(https?:/.test(fromJson.markdown))) {
      return fromJson;
    }

    const art = $("article");
    if (!art) {
      if (meta("og:image")) return igFromMeta();
      if ($('a[href*="/accounts/login"]')) return { loggedOut: true };
      throw new Error("没有读到这条 Instagram 帖子的图片或视频");
    }

    const images = [];
    const seen = new Set();
    // 后台标签页里图片可能还没解码/懒加载：src 是 data 占位，真实地址在 srcset 里。
    const igImgUrl = (img) => {
      const width = Number(img.naturalWidth) || 0;
      for (const raw of [img.currentSrc, img.getAttribute("src"), img.getAttribute("data-src"), img.getAttribute("data-original")]) {
        const url = igBest(raw);
        if (url && !isJunkImage(url, width)) return url;
      }
      const srcset = img.getAttribute("srcset") || img.getAttribute("data-srcset") || "";
      let best = "", bestScore = -1;
      for (const part of srcset.split(/,\s*(?=https?:|\/\/)/)) {
        const [raw, desc = ""] = part.trim().split(/\s+/);
        const url = igBest(raw);
        if (!url) continue;
        const m = /(\d+(?:\.\d+)?)(w|x)\b/i.exec(desc);
        const score = m ? Number(m[1]) * (m[2].toLowerCase() === "x" ? 1000 : 1) : 0;
        if (score > bestScore) {
          best = url;
          bestScore = score;
        }
      }
      return best && !isJunkImage(best, width) ? best : "";
    };
    const grab = () => {
      $$("img", art).forEach((img) => {
        const url = igImgUrl(img);
        if (!url) return;
        const key = url.split("?")[0];
        if (seen.has(key)) return;
        seen.add(key);
        images.push({ url, w: img.naturalWidth, h: img.naturalHeight, alt: img.getAttribute("alt") || "" });
      });
    };
    grab();

    // 页面可能先出现空壳 article，图片/内嵌 JSON 稍后才就绪；没有媒体时再等一会儿，
    // 避免只把配文存成一条没有图片的“帖子”。
    if (!images.length && !$("video", art)) {
      const later = await waitFor(() => {
        const json = igFromPostJson(code);
        if (json && (json.videos.length || /!\[[^\]]*\]\(https?:/.test(json.markdown))) return json;
        grab();
        return images.length || $("video", art) || meta("og:image") ? true : null;
      }, 6000, 300);
      if (later && typeof later === "object" && later.markdown) return later;
    }

    // Instagram 轮播最多 20 张，首张已读取。
    for (let i = 0; i < 19; i += 1) {
      const next = $$("button", art).find((b) => /^(Next|下一步|下一张|Ver seguinte)$/i.test(b.getAttribute("aria-label") || ""));
      if (!next) break;
      next.click();
      await sleep(650);
      grab();
    }

    const caption = textOf("h1", art) || meta("og:description");
    const videoEl = $("video", art);
    if (!images.length && !videoEl) {
      if (meta("og:image")) return igFromMeta();
      if ($('a[href*="/accounts/login"]')) return { loggedOut: true };
      throw new Error("没有读到这条 Instagram 帖子的图片或视频");
    }
    const authorLink = $('header a[href^="/"]', art);
    const author = authorLink ? authorLink.getAttribute("href").replace(/\//g, "") : "";
    const timeEl = $("time", art);
    const imagesMd = images.map((img) => `![](${img.url})`).join("\n\n");
    const markdown = cleanMarkdown([escapeLeadingHash(caption), imagesMd].filter(Boolean).join("\n\n"));

    const videos = [];
    const perf = (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function"
      ? performance.getEntriesByType("resource")
      : [])
      .map((e) => e.name)
      .filter((n) => /\.mp4(\?|$)/i.test(n) && /cdninstagram|fbcdn/i.test(n));
    if (videoEl || perf.length) {
      videos.push({
        url: perf[0] || "",
        kind: "video",
        poster: videoEl ? abs(videoEl.getAttribute("poster")) : images[0] ? images[0].url : "",
        note: perf.length ? "" : "视频地址需要登录后重新采集"
      });
    }

    return {
      kind: videos.length ? "video" : images.length > 1 ? "gallery" : "post",
      title: caption ? caption.split("\n")[0].slice(0, 80) : author,
      author,
      authorUrl: author ? `https://www.instagram.com/${author}/` : "",
      publishedAt: timeEl ? timeEl.getAttribute("datetime") || "" : "",
      text: caption,
      markdown,
      videos,
      loggedOut: false
    };
  }

  /* ------------------------------------------------------------------ */
  /* X                                                                   */
  /* ------------------------------------------------------------------ */

  function twimgBest(src) {
    let url = abs(src);
    if (!url) return "";
    if (hostOf(url).endsWith("twimg.com")) {
      url = url.replace(/([?&])name=[^&]+/, "$1name=orig");
      if (!/[?&]name=/.test(url)) url += (url.includes("?") ? "&" : "?") + "name=orig";
      url = url.replace(/[?&]name=orig&?$/, (m) => m.replace(/&$/, ""));
    }
    return url;
  }

  function xFromMeta() {
    const ogTitle = meta("og:title");
    const text = meta("og:description") || "";
    const image = abs(meta("og:image"));
    const author = (ogTitle.match(/X\s*上的\s*(.*?)\s*[(@（]/) || ogTitle.match(/^(.*?)\s*[(@（]/) || [])[1] || "";
    const markdown = cleanMarkdown([text, image ? `![](${image})` : ""].filter(Boolean).join("\n\n"));
    return {
      kind: "post",
      title: text.split("\n")[0].slice(0, 80),
      author: author.trim(),
      authorUrl: author ? `https://x.com/${author.trim()}` : "",
      publishedAt: "",
      text,
      markdown,
      videos: [],
      loggedOut: !$('article[data-testid="tweet"]')
    };
  }

  async function collectX() {
    await waitFor(() => $('article[data-testid="tweet"]') || meta("og:description"), 15000);
    const art = $('article[data-testid="tweet"]');
    if (!art) return xFromMeta();

    const text = textOf('[data-testid="tweetText"]', art) || meta("og:description");
    const nameBlock = $('[data-testid="User-Name"]', art);
    let author = "";
    if (nameBlock) {
      const link = $$('a[href^="/"]', nameBlock).find((a) => !a.href.includes("/status/"));
      if (link) author = link.getAttribute("href").replace(/\//g, "");
    }
    const timeEl = $("time", art);

    const images = [];
    const seen = new Set();
    $$('[data-testid="tweetPhoto"] img', art).forEach((img) => {
      const url = twimgBest(img.currentSrc || img.getAttribute("src"));
      if (!url || seen.has(url)) return;
      seen.add(url);
      images.push({ url, w: img.naturalWidth, h: img.naturalHeight });
    });

    const videos = [];
    const videoEl = $("video", art);
    const perf = (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function"
      ? performance.getEntriesByType("resource")
      : [])
      .map((e) => e.name)
      .filter((n) => /\.mp4(\?|$)/i.test(n) && /video\.twimg\.com/i.test(n));
    if (videoEl || perf.length) {
      videos.push({
        url: perf.sort((a, b) => b.length - a.length)[0] || "",
        kind: "video",
        poster: videoEl ? abs(videoEl.getAttribute("poster")) : images[0] ? images[0].url : "",
        note: perf.length ? "" : "视频需要登录后重新采集"
      });
    }

    const markdown = cleanMarkdown(
      [escapeLeadingHash(text), images.map((img) => `![](${img.url})`).join("\n\n")].filter(Boolean).join("\n\n")
    );

    return {
      kind: videos.length ? "video" : images.length > 1 ? "gallery" : "post",
      title: text.split("\n")[0].slice(0, 120),
      author,
      authorUrl: author ? `https://x.com/${author}` : "",
      publishedAt: timeEl ? timeEl.getAttribute("datetime") || "" : "",
      text,
      markdown,
      videos,
      loggedOut: false
    };
  }

  /* ------------------------------------------------------------------ */
  /* Facebook                                                            */
  /* ------------------------------------------------------------------ */

  const FB_NOISE = /^(赞|评论|分享|所有心情|最相关|写评论|Like|Comment|Share|All reactions|Most relevant)$/i;

  function fbFromMeta() {
    const title = meta("og:title");
    const text = meta("og:description") || "";
    const image = abs(meta("og:image"));
    const markdown = cleanMarkdown([text, image ? `![](${image})` : ""].filter(Boolean).join("\n\n"));
    return {
      kind: "post",
      title: text.split("\n")[0].slice(0, 80) || title,
      author: title,
      authorUrl: "",
      publishedAt: "",
      text,
      markdown,
      videos: [],
      loggedOut: !$('div[role="article"]')
    };
  }

  async function collectFacebook(url = location.href) {
    const article = 'article, [role="article"]';
    const message = '[data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="story_message"], [data-testid="post_message"]';
    const keyOf = (href) => {
      if (!/^https?:\/\/(?:[\w-]+\.)*facebook\.com\//i.test(href)) return "";
      const { pathname, searchParams } = new URL(href);
      if (/^\/(?:permalink|story)\.php\/?$/.test(pathname)) return searchParams.get("story_fbid");
      if (/^\/photo(?:\.php)?\/?$/.test(pathname)) return searchParams.get("fbid");
      if (/^\/(?:watch|video\.php)\/?$/.test(pathname)) return searchParams.get("v");
      return pathname.match(/\/(?:posts|permalink|photos|videos|reel)\/(?:[^/]+\/)?(\d+|pfbid[\w-]+)\/?$/)?.[1] || "";
    };
    const target = keyOf(url);
    const loginPage = () =>
      /^\/(?:login(?:\.php)?|checkpoint|challenge|two_step_verification)(?:\/|$)/.test(location.pathname) ||
      /Facebook\s*[-–—|]\s*(?:登录或注册|登入或註冊|Log in or sign up)/i.test(document.title) ||
      !!$('input[type="password"], form[action*="/login/"], #login_form');
    await waitFor(() => loginPage() || !keyOf(location.href) || $(article) || $(message) || $("video") || meta("og:description") || meta("og:image"), 15000);
    const landed = keyOf(location.href);
    const preview = keyOf(meta("og:url"));
    // 公开帖有时带页头登录框，仍可用明确指向该帖的公开摘要。
    if (loginPage()) {
      if (target && target === landed && target === preview && !$(article)) return fbFromMeta();
      return { loggedOut: true };
    }
    if (!target || !landed || landed !== target) {
      throw new Error("没有打开目标 Facebook 帖子，可能已删除或不可见");
    }

    // 详情页也会加载其他帖子，评论又会嵌套 article。只按帖头的链接匹配，不从引用和评论里找。
    const arts = $$(article).filter((a) => !a.parentElement.closest(article) && !a.closest('aside, [role="complementary"]'));
    const own = (box, sel) => {
      const parent = box.closest(article);
      return $$(sel, box).filter((el) => el.closest(article) === parent && !el.closest("blockquote"));
    };
    const mediaPage = /\/(?:photos?|videos?|reel|watch)(?:[./]|$)/.test(location.pathname);
    const root = $('[role="dialog"]') || $('main, [role="main"]');
    if (root && (own(root, message).length === 1 || (mediaPage && own(root, "video").length === 1))) arts.push(root);
    let post;
    for (const art of arts) {
      const links = own(art, "a[href]").filter((a) => !a.closest(message) && !/[?&](?:reply_)?comment_id=/.test(a.search));
      if (links.some((a) => keyOf(a.href) === target)) {
        post = art;
        break;
      }
      // 时间链接有时等到悬停才会填上地址。仅有一篇、也没有指向别帖的永久链接时可以读。
      const other = links.some((a) => keyOf(a.href) && (mediaPage || /\/posts\/|story_fbid=|\/permalink\//.test(a.href) || $("time", a)));
      if (arts.length === 1 && !other) post = art;
    }
    if (!post) {
      const title = meta("og:title");
      if (preview === target || (!preview && !arts.length && title && title !== "Facebook")) return fbFromMeta();
      throw new Error("没有读到目标 Facebook 帖子的内容");
    }
    const first = (sel) => own(post, sel)[0];

    // 正文：优先 FB 自己的正文容器，其次取最长的一段 dir=auto
    let text = textOf(first(message));
    if (!text) {
      const blocks = own(post, 'div[dir="auto"]')
        .filter((el) => !el.querySelector(article))
        .map((el) => textOf(el))
        .filter((t) => t.length > 2 && !FB_NOISE.test(t));
      blocks.sort((a, b) => b.length - a.length);
      text = blocks[0] || meta("og:description") || "";
    }

    const images = [];
    const seen = new Set();
    own(post, 'img').forEach((img) => {
      if (img.closest('h2, h3, h4, header, [role="heading"]') || /avatar|profile picture|头像|頭像/i.test(img.alt)) return;
      const url = imageSrc(img);
      const width = Number(img.getAttribute("width")) || img.naturalWidth;
      if (!url || isJunkImage(url, width) || !/(^|\.)fbcdn\.net$/i.test(hostOf(url))) return;
      if (!img.closest('a[href*="/photo"], [data-imgperflogname]') &&
          (img.closest('a, button, [role="button"]') || !(width >= 120 || /^scontent[\w.-]*\.fbcdn\.net$/i.test(hostOf(url))))) return;
      const key = url.split("?")[0];
      if (seen.has(key)) return;
      seen.add(key);
      images.push({ url, w: img.naturalWidth, h: img.naturalHeight });
    });
    if (!images.length) {
      const cover = abs(meta("og:image"));
      if (cover) images.push({ url: cover, w: 0, h: 0 });
    }

    const videos = [];
    const videoEl = first("video");
    if (videoEl) {
      // 推荐视频也会预载，优先用本帖播放器地址。只有播放器和资源都唯一时才用性能记录补全。
      const direct = abs(videoEl.currentSrc || videoEl.src || $("source", videoEl)?.src);
      let videoUrl = /(^|\.)fbcdn\.net$/i.test(hostOf(direct)) ? direct : "";
      if (!videoUrl && $$("video").length === 1) {
        const perf = (performance.getEntriesByType?.("resource") || [])
          .map((e) => e.name)
          .filter((n) => /\.mp4(\?|$)/i.test(n) && /(^|\.)fbcdn\.net$/i.test(hostOf(n)));
        if (perf.length === 1) videoUrl = perf[0];
      }
      videos.push({
        url: videoUrl,
        kind: "video",
        poster: abs(videoEl.getAttribute("poster")) || images[0]?.url || "",
        note: videoUrl ? "" : "视频地址需要登录后重新采集"
      });
    }

    const author =
      textOf(first('h2 a, h3 a, h4 a, strong a, [role="heading"] a, [data-ad-rendering-role="profile_name"]')) ||
      textOf(first('a[role="link"] span')) ||
      meta("og:title");

    let likes = -1;
    for (const el of own(post, '[aria-label], [role="button"], span')) {
      if (el.closest(message)) continue;
      const raw = (el.getAttribute("aria-label") || textOf(el)).replace(/,/g, "");
      const number = raw.replace(/^(?:All reactions|Reactions?|Likes?|所有心情|心情|点赞|赞|讚)\s*[:：]?\s*/i, "")
        .replace(/\s*(?:reactions?|likes?|个赞|次赞|个心情|個心情|次讚|人赞了|赞|讚)$/i, "");
      if (number === raw) continue;
      const count = (number || textOf(el).replace(/,/g, "")).match(/^(\d+(?:\.\d+)?)\s*(万|萬|千|K|M)?$/i);
      if (!count) continue;
      const unit = (count[2] || "").toUpperCase();
      likes = Math.round(Number(count[1]) * (unit === "M" ? 1000000 : /[万萬]/.test(unit) ? 10000 : /[千K]/.test(unit) ? 1000 : 1));
      break;
    }

    const markdown = cleanMarkdown(
      [escapeLeadingHash(text), images.map((img) => `![](${img.url})`).join("\n\n")].filter(Boolean).join("\n\n")
    );

    return {
      kind: videos.length ? "video" : images.length > 1 ? "gallery" : "post",
      title: text.split("\n")[0].slice(0, 100) || meta("og:title"),
      author,
      authorUrl: "",
      publishedAt: textOf(first("a[aria-label][href*='/posts/'] span")) || "",
      text,
      markdown,
      videos,
      extras: { likes },
      loggedOut: false
    };
  }

  /* ------------------------------------------------------------------ */
  /* Reddit                                                              */
  /* ------------------------------------------------------------------ */

  /** Reddit 的 JSON 会把 &amp; 这类实体原样带回来（raw_json=1 也不保证），统一解一次 */
  function decodeEntities(value) {
    const s = String(value || "");
    if (s.indexOf("&") < 0) return s;
    const box = document.createElement("textarea");
    box.innerHTML = s;
    return box.value;
  }

  function redditExt(mime) {
    const m = String(mime || "").toLowerCase();
    if (m.includes("jpeg") || m.includes("jpg")) return "jpeg";
    if (m.includes("png")) return "png";
    if (m.includes("gif")) return "gif";
    if (m.includes("webp")) return "webp";
    return "";
  }

  function redditVideos(p) {
    const media = p.media || p.secure_media || null;
    const rv = media && media.reddit_video;
    if (!rv) return [];
    const url = decodeEntities(rv.fallback_url || "");
    if (!/^https?:\/\//i.test(url)) return [];
    const poster = decodeEntities(
      (p.preview && p.preview.images && p.preview.images[0] && p.preview.images[0].source && p.preview.images[0].source.url) || ""
    );
    return [
      {
        url,
        kind: "video",
        poster,
        // v.redd.it 的 fallback mp4 通常只有画面，声音在 DASH / HLS 里
        note: rv.has_audio ? "Reddit 的直链 mp4 只有画面，带声音的版本要回原帖看" : ""
      }
    ];
  }

  function redditFromJsonPost(p) {
    const title = decodeEntities(p.title || "").trim();
    let text = decodeEntities(p.selftext || "").trim();
    const images = [];
    const seen = new Set();
    const addImage = (raw, alt) => {
      const url = decodeEntities(raw || "");
      if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
      seen.add(url);
      images.push({ url, alt: alt || "" });
    };

    const meta = p.media_metadata || {};
    const items = (p.gallery_data && p.gallery_data.items) || [];
    const videos = [];
    if (p.is_gallery && items.length) {
      // 轮播图：media_metadata 的 id 直接对应 i.redd.it 原图，按 gallery_data 的顺序取
      for (const item of items) {
        const mm = meta[item.media_id];
        if (!mm || mm.status === "failed") continue;
        const mime = String(mm.m || "");
        if (mm.e === "AnimatedImage" || /^video\//i.test(mime)) {
          const mp4 = decodeEntities((mm.s && mm.s.mp4) || "");
          if (mp4) {
            videos.push({
              url: mp4,
              kind: "video",
              poster: decodeEntities((mm.p && mm.p[0] && mm.p[0].u) || ""),
              note: "轮播里的视频只拿到 Reddit 的 mp4 直链，声音可能要回原帖看"
            });
          }
          continue;
        }
        let url = "";
        if (mm.s && mm.s.gif) url = mm.s.gif;
        else {
          const ext = redditExt(mime);
          if (ext) url = `https://i.redd.it/${item.media_id}.${ext}`;
        }
        if (!url && mm.s && mm.s.u) url = mm.s.u;
        addImage(url, "");
      }
    } else {
      const direct = decodeEntities(p.url || "");
      if (!p.is_self && /^https?:\/\/i\.redd\.it\//i.test(direct)) addImage(direct, "");
    }

    videos.push(...redditVideos(p));

    // 外链帖 / 视频帖：把目标链接补进正文，别只剩一个标题
    if (!p.is_self) {
      const link = decodeEntities(p.url_overridden_by_dest || p.url || "");
      const isMedia = images.some((img) => img.url === link) || videos.some((v) => v.url === link);
      if (
        /^https?:\/\//i.test(link) &&
        !/\/comments\//i.test(link) &&
        !/^https?:\/\/(v\.redd\.it|www\.reddit\.com\/gallery|reddit\.com\/gallery)/i.test(link) &&
        !isMedia &&
        !text.includes(link)
      ) {
        text = [text, link].filter(Boolean).join("\n\n");
      }
    }

    const mdParts = [text];
    if (images.length) mdParts.push(images.map((img) => `![](${img.url})`).join("\n\n"));
    const markdown = cleanMarkdown(mdParts.filter(Boolean).join("\n\n"));

    return {
      kind: videos.length ? "video" : images.length > 1 ? "gallery" : "post",
      title: title || text.split("\n")[0].slice(0, 120) || "未命名采集",
      author: p.author || "",
      authorUrl: p.author && p.author !== "[deleted]" ? `https://www.reddit.com/user/${p.author}/` : "",
      publishedAt: p.created_utc ? new Date(p.created_utc * 1000).toISOString() : "",
      canonicalUrl: p.permalink
        ? /^https?:/i.test(p.permalink)
          ? p.permalink
          : `https://www.reddit.com${p.permalink}`
        : "",
      text,
      markdown,
      videos,
      extras: { subreddit: p.subreddit || "", score: p.score, comments: p.num_comments },
      loggedOut: false
    };
  }

  /** 页面同源读 /comments/<id>.json：正文、轮播图、视频直链都在里面，比读 DOM 稳 */
  async function redditJson(url) {
    let path = "";
    try {
      path = new URL(url || location.href).pathname;
    } catch (e) {
      path = location.pathname;
    }
    const m = path.match(/\/comments\/([a-z0-9]+)/i) || location.pathname.match(/\/comments\/([a-z0-9]+)/i);
    if (!m) return null;
    try {
      const res = await fetch(`${location.origin}/comments/${m[1]}.json?raw_json=1&limit=1`, {
        credentials: "include"
      });
      if (!res.ok) return null;
      const j = await res.json();
      const p = j && j[0] && j[0].data && j[0].data.children && j[0].data.children[0] && j[0].data.children[0].data;
      return p && p.title ? redditFromJsonPost(p) : null;
    } catch (e) {
      return null;
    }
  }

  /** 接口读不到时的兜底：只读 shreddit-post 上的属性和正文，顺手剥掉沉浸式翻译插进去的节点 */
  function redditDom() {
    const post = document.querySelector("shreddit-post");
    const title = post ? decodeEntities(post.getAttribute("post-title") || "") : meta("og:title");
    let markdown = "";
    let text = "";
    if (post) {
      const box = post.querySelector('[slot="text-body"] .md, .md[property="schema:articleBody"]');
      if (box) {
        const clone = box.cloneNode(true);
        clone
          .querySelectorAll(
            "font.notranslate, .immersive-translate-target-wrapper, [data-immersive-translate-translation-element-mark]"
          )
          .forEach((node) => node.remove());
        markdown = cleanMarkdown(blockMd(clone));
        text = textFromMarkdown(markdown);
      }
    }

    const images = [];
    const addImage = (raw) => {
      const url = abs(decodeEntities(raw || ""));
      if (!url || !/redd\.it/i.test(hostOf(url)) || images.some((img) => img.url === url)) return;
      images.push({ url, alt: "" });
    };
    if (post) {
      const type = post.getAttribute("post-type") || "";
      const content = post.getAttribute("content-href") || "";
      if (type === "image" || type === "gallery" || type === "multi_media") addImage(content);
      post.querySelectorAll('[slot="post-media-container"] img').forEach((img) => {
        addImage(img.currentSrc || img.getAttribute("src"));
      });
    }

    const videos = [];
    if (post) {
      const v = post.querySelector('[slot="post-media-container"] video');
      const src = v ? decodeEntities(v.getAttribute("src") || "") : "";
      if (/^https?:\/\//i.test(src) && /\.mp4(\?|$)/i.test(src)) {
        videos.push({
          url: src,
          kind: "video",
          poster: v ? abs(decodeEntities(v.getAttribute("poster") || "")) : "",
          note: "页面里只拿到了 mp4 直链，声音可能在原帖里"
        });
      }
    }

    const body = text || textFromMarkdown(markdown);
    const md = cleanMarkdown(
      [body, images.map((img) => `![](${img.url})`).join("\n\n")].filter(Boolean).join("\n\n")
    );
    return {
      kind: videos.length ? "video" : images.length > 1 ? "gallery" : "post",
      title: title || (md.split("\n")[0] || "").slice(0, 120) || "未命名采集",
      author: post ? post.getAttribute("author") || "" : "",
      authorUrl:
        post && post.getAttribute("author") && post.getAttribute("author") !== "[deleted]"
          ? `https://www.reddit.com/user/${post.getAttribute("author")}/`
          : "",
      publishedAt: post ? post.getAttribute("created-timestamp") || "" : meta("article:published_time") || "",
      text: body,
      markdown: md,
      videos,
      loggedOut: !post
    };
  }

  async function collectReddit(url) {
    // Reddit 的帖子数据在同源 JSON 里：不管当前标签页是帖子页、首页还是社区页，
    // 只要还在 reddit.com 上，就能直接读目标帖子的 JSON，不用为采集再开一个页面。
    const json = await redditJson(url || location.href);
    if (json) return json;
    await waitFor(() => document.querySelector("shreddit-post") || meta("og:description"), 12000);
    const dom = redditDom();
    if (dom.markdown || dom.title) return dom;
    return { ...dom, loggedOut: true };
  }

  /* ------------------------------------------------------------------ */
  /* 通用网页                                                            */
  /* ------------------------------------------------------------------ */

  function collectGeneric() {
    const title = meta("og:title") || textOf("h1") || document.title;
    const root =
      $("article") ||
      $("main") ||
      $('[role="main"]') ||
      (() => {
        // 选正文段落最多的容器
        let best = null;
        let bestLen = 0;
        $$("div,section").forEach((el) => {
          const len = $$("p", el).reduce((sum, p) => sum + (p.innerText || "").length, 0);
          if (len > bestLen) {
            bestLen = len;
            best = el;
          }
        });
        return best || document.body;
      })();

    const markdown = cleanMarkdown(blockMd(root));
    const images = mdImages(markdown).map((img) => ({ url: img.url, alt: img.alt }));
    return {
      kind: "article",
      title,
      author: meta("author") || meta("og:site_name") || hostOf(location.href),
      authorUrl: location.origin,
      publishedAt: meta("article:published_time") || "",
      text: textFromMarkdown(markdown),
      markdown,
      videos: [],
      extras: { images }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 抖音                                                                */
  /* ------------------------------------------------------------------ */

  /** 作品编号：/video/<id>、/note/<id>、?modal_id=<id>（精选 / 首页 / 主页弹窗）、iesdouyin 分享页 /share/video/<id> */
  function dyAwemeId(url) {
    const raw = String(url || location.href);
    const m =
      raw.match(/\/(?:video|note|slides)\/(\d{8,})/) ||
      raw.match(/[?&](?:modal_id|vid|aweme_id)=(\d{8,})/) ||
      raw.match(/\/share\/(?:video|note|slides)\/(\d{8,})/);
    return m ? m[1] : "";
  }

  /** 抖音给的地址常是 //p3-pc.douyinpic.com/... 或 http，统一成 https 绝对地址 */
  function dyUrl(u) {
    const raw = String(u || "").trim();
    if (!raw) return "";
    const fixed = raw.startsWith("//") ? "https:" + raw : raw.replace(/^http:\/\//i, "https://");
    return abs(fixed);
  }

  /** url_list / urlList / [{src}] / 字符串，取第一个能用的地址 */
  function dyFirst(list) {
    if (!list) return "";
    if (typeof list === "string") return dyUrl(list);
    if (Array.isArray(list)) {
      for (const it of list) {
        const u = typeof it === "string" ? it : it && (it.src || it.url);
        const hit = dyUrl(u);
        if (hit) return hit;
      }
      return "";
    }
    if (typeof list === "object") return dyFirst(list.url_list || list.urlList || list.src || list.url);
    return "";
  }

  /** 在任意嵌套数据里找这条作品：有 aweme_id / awemeId，并且带 desc */
  function dyFindItem(root, id) {
    let fallback = null;
    const seen = new Set();
    const walk = (node, depth) => {
      if (!node || typeof node !== "object" || depth > 14 || seen.has(node)) return null;
      seen.add(node);
      if (Array.isArray(node)) {
        for (const n of node) {
          const hit = walk(n, depth + 1);
          if (hit) return hit;
        }
        return null;
      }
      const nodeId = String(node.aweme_id || node.awemeId || "");
      if (nodeId && typeof node.desc === "string" && (node.video || node.images || node.author || node.authorInfo)) {
        if (!id || nodeId === id) return node;
        if (!fallback) fallback = node;
      }
      for (const k of Object.keys(node)) {
        const hit = walk(node[k], depth + 1);
        if (hit) return hit;
      }
      return null;
    };
    return walk(root, 0) || (id ? null : fallback);
  }

  /** 页面里自带的数据：旧版 RENDER_DATA（URL 编码的 JSON）、分享页 _ROUTER_DATA、SSR 的 __INITIAL_STATE__ */
  function dyEmbedded(id) {
    const roots = [];
    const render = document.getElementById("RENDER_DATA");
    if (render && render.textContent) {
      try {
        roots.push(JSON.parse(decodeURIComponent(render.textContent)));
      } catch (e) {
        /* ignore */
      }
    }
    for (const key of ["_ROUTER_DATA", "__INITIAL_STATE__", "_SSR_HYDRATED_DATA", "SSR_RENDER_DATA"]) {
      try {
        if (window[key] && typeof window[key] === "object") roots.push(window[key]);
      } catch (e) {
        /* ignore */
      }
    }
    for (const root of roots) {
      const hit = dyFindItem(root, id);
      if (hit) return hit;
    }
    return null;
  }

  /**
   * 抖音网页自己用的作品详情接口。用页面里的 XMLHttpRequest 发：抖音的安全脚本会给同源请求自动补签名，
   * 和页面自己发的请求完全一样；没签上或被拦就返回 null，退回页面数据。
   */
  function dyDetailApi(id) {
    if (!id || !/(^|\.)douyin\.com$/i.test(location.hostname)) return Promise.resolve(null);
    const qs = new URLSearchParams({
      device_platform: "webapp",
      aid: "6383",
      channel: "channel_pc_web",
      aweme_id: id,
      pc_client_type: "1",
      cookie_enabled: "true",
      platform: "PC"
    });
    return new Promise((resolve) => {
      try {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", `/aweme/v1/web/aweme/detail/?${qs}`);
        xhr.withCredentials = true;
        xhr.timeout = 12000;
        xhr.onload = () => {
          try {
            const json = JSON.parse(xhr.responseText || "null");
            const item = json && json.aweme_detail;
            resolve(item && String(item.aweme_id || "") === id ? item : null);
          } catch (e) {
            resolve(null);
          }
        };
        xhr.onerror = () => resolve(null);
        xhr.ontimeout = () => resolve(null);
        xhr.send();
      } catch (e) {
        resolve(null);
      }
    });
  }

  /** 视频地址：多档码率里挑 1080p 以内最清楚的一档（太大的下不下来），没有码率表就用默认播放地址 */
  function dyVideo(v) {
    if (!v || typeof v !== "object") return { url: "", poster: "" };
    const rates = (Array.isArray(v.bit_rate) ? v.bit_rate : Array.isArray(v.bitRateList) ? v.bitRateList : [])
      .map((b) => {
        const addr = b.play_addr || b.playAddr || {};
        const h = Number(addr.height || b.height || 0);
        const w = Number(addr.width || b.width || 0);
        return { url: dyFirst(addr.url_list || addr.urlList || b.playApi || addr), edge: Math.min(h || w, w || h) || 0, rate: Number(b.bit_rate || b.bitRate || 0) };
      })
      .filter((b) => b.url);
    const fit = rates.filter((b) => !b.edge || b.edge <= 1080);
    const pool = fit.length ? fit : rates;
    pool.sort((a, b) => b.edge - a.edge || b.rate - a.rate);
    const url =
      (pool[0] && pool[0].url) ||
      dyFirst(v.play_addr || v.playAddr) ||
      dyFirst(v.download_addr || v.downloadAddr) ||
      dyUrl(v.playApi);
    const poster = dyFirst(v.origin_cover || v.originCover) || dyFirst(v.cover) || dyFirst(v.dynamic_cover || v.dynamicCover);
    return { url, poster };
  }

  /** 批量采集用 -1 表示未显示，只有明确的零赞才按零赞筛选。 */
  function shortVideoLikes(n) {
    return /^\d+$/.test(String(n)) ? Number(n) : -1;
  }

  function dyFromItem(item, id) {
    const desc = String(item.desc || "").trim();
    const author = item.author || item.authorInfo || {};
    const secUid = author.sec_uid || author.secUid || "";
    const created = Number(item.create_time || item.createTime || 0);
    const images = (Array.isArray(item.images) ? item.images : [])
      .map((img) => ({
        url: dyFirst(img.url_list || img.urlList || img.download_url_list || img.downloadUrlList || img),
        w: img.width,
        h: img.height
      }))
      .filter((img) => img.url);
    const isGallery = images.length > 0;
    const video = isGallery ? { url: "", poster: "" } : dyVideo(item.video);
    const plain = desc.replace(/#\S+/g, " ").replace(/\s+/g, " ").trim();
    const title = String(item.preview_title || item.item_title || item.itemTitle || "").trim() || plain.slice(0, 40) || desc.slice(0, 40);
    const stats = item.statistics || item.stats || {};
    const awemeId = String(item.aweme_id || item.awemeId || id || "");
    return {
      kind: isGallery ? "gallery" : "video",
      permalink: awemeId ? `https://www.douyin.com/${isGallery ? "note" : "video"}/${awemeId}` : "",
      title,
      author: String(author.nickname || "").trim(),
      authorUrl: secUid ? `https://www.douyin.com/user/${secUid}` : "",
      publishedAt: created ? new Date(created * 1000).toISOString() : "",
      text: desc,
      markdown: cleanMarkdown([escapeLeadingHash(desc), imagesToMarkdown(images)].filter(Boolean).join("\n\n")),
      videos: video.url || video.poster ? [{ url: video.url, kind: "video", poster: video.poster, title }] : [],
      extras: {
        awemeId,
        likes: shortVideoLikes(stats.digg_count ?? stats.diggCount),
        comments: Number(stats.comment_count || stats.commentCount || 0) || 0,
        collects: Number(stats.collect_count || stats.collectCount || 0) || 0,
        shares: Number(stats.share_count || stats.shareCount || 0) || 0
      }
    };
  }

  /** 页面结构兜底：只能拿到文案、作者和当前在播的视频 / 图片 */
  function dyFromDom(id) {
    const desc =
      textOf('[data-e2e="detail-video-info"] [data-e2e="video-desc"]') ||
      textOf('[data-e2e="video-desc"]') ||
      textOf('[data-e2e="detail-video-info"] h1') ||
      meta("description") ||
      meta("og:description");
    const author =
      textOf('[data-e2e="video-author-name"]') ||
      textOf('[data-e2e="user-info"] [data-e2e="user-name"]') ||
      textOf('[data-e2e="user-info"] a span');
    const authorLink = $('[data-e2e="user-info"] a[href*="/user/"], a[href*="/user/MS4"]');
    const videoEl = $("video");
    const videoSrc = videoEl
      ? dyUrl(videoEl.currentSrc && !/^blob:/.test(videoEl.currentSrc) ? videoEl.currentSrc : ($("source", videoEl) || {}).src || "")
      : "";
    const images = $$('[data-e2e="note-container"] img, .swiper-slide img, [class*="imageContainer"] img')
      .map((img) => ({ url: dyUrl(imageSrc(img)), w: img.naturalWidth }))
      .filter((img) => img.url && /douyinpic|douyincdn|byteimg/i.test(img.url) && !isJunkImage(img.url, img.w));
    const uniq = [...new Map(images.map((i) => [i.url, i])).values()];
    const isGallery = !videoSrc && uniq.length > 0;
    const poster = dyUrl(videoEl && videoEl.getAttribute("poster")) || dyUrl(meta("og:image"));
    const plain = desc.replace(/#\S+/g, " ").replace(/\s+/g, " ").trim();
    return {
      kind: isGallery ? "gallery" : "video",
      permalink: id ? `https://www.douyin.com/${isGallery ? "note" : "video"}/${id}` : "",
      title: plain.slice(0, 40) || meta("og:title") || document.title.replace(/\s*-\s*抖音\s*$/, ""),
      author,
      authorUrl: authorLink ? abs(authorLink.getAttribute("href")) : "",
      publishedAt: "",
      text: desc,
      markdown: cleanMarkdown([escapeLeadingHash(desc), isGallery ? imagesToMarkdown(uniq) : ""].filter(Boolean).join("\n\n")),
      videos: !isGallery && (videoSrc || poster) ? [{ url: videoSrc, kind: "video", poster, title: plain.slice(0, 40) }] : [],
      extras: { awemeId: id }
    };
  }

  /** 抖音弹出的登录框（没登录时网页版常常盖一层；能看到作品就不算没登录） */
  function dyLoginWall() {
    return /^\/(?:login|passport|verify|captcha)(?:\/|$)/.test(location.pathname) ||
      !!$('[id^="login-pannel"], [class*="login-pannel"], [class*="loginContainer"], #login-panel-new, #captcha_container');
  }

  async function collectDouyin(url) {
    const id = dyAwemeId(url) || dyAwemeId(location.href);
    const redirected = () => id && (detectPlatform(location.href) !== "douyin" || dyAwemeId(location.href) !== id);
    await waitFor(
      () => redirected() || dyLoginWall() || dyEmbedded(id) || $('[data-e2e="detail-video-info"], [data-e2e="video-desc"], video'),
      15000
    );
    if (redirected()) {
      if (dyLoginWall()) return { loggedOut: true };
      throw new Error("没有打开目标抖音作品，可能已删除或不可见");
    }

    // 1) 抖音自己的详情接口（信息最全：播放地址、多档码率、图文原图）
    const fromApi = await dyDetailApi(id);
    if (fromApi) return dyFromItem(fromApi, id);
    // 2) 页面自带的数据
    const embedded = dyEmbedded(id);
    if (embedded) return dyFromItem(embedded, id);
    // 3) 页面结构
    if (dyLoginWall() && !$('[data-e2e="detail-video-info"], [data-e2e="video-desc"]')) return { loggedOut: true };
    if (redirected()) throw new Error("没有打开目标抖音作品，可能已删除或不可见");
    const dom = dyFromDom(id);
    if (!dom.text && !dom.videos.length && !/!\[/.test(dom.markdown)) dom.loggedOut = dyLoginWall();
    return dom;
  }

  /* ------------------------------------------------------------------ */
  /* TikTok                                                              */
  /* ------------------------------------------------------------------ */

  /** 作品编号：/@user/video/<id>、/@user/photo/<id>、m.tiktok.com/v/<id>.html、/embed/v2/<id> */
  function ttItemId(url) {
    const raw = String(url || location.href);
    const m =
      raw.match(/\/(?:video|photo)\/(\d{8,})/) ||
      raw.match(/\/v\/(\d{8,})(?:\.html)?/) ||
      raw.match(/\/embed\/(?:v2\/)?(\d{8,})/) ||
      raw.match(/[?&](?:item_id|share_item_id)=(\d{8,})/);
    return m ? m[1] : "";
  }

  /** 在嵌套数据里找这条作品（itemStruct）：id 对得上，带 desc，并且有 video / imagePost / author */
  function ttFindItem(root, id) {
    const seen = new Set();
    let fallback = null;
    const walk = (node, depth) => {
      if (!node || typeof node !== "object" || depth > 12 || seen.has(node)) return null;
      seen.add(node);
      if (Array.isArray(node)) {
        for (const n of node) {
          const hit = walk(n, depth + 1);
          if (hit) return hit;
        }
        return null;
      }
      const nodeId = String(node.id || "");
      if (/^\d{8,}$/.test(nodeId) && typeof node.desc === "string" && (node.video || node.imagePost || node.author)) {
        if (!id || nodeId === id) return node;
        if (!fallback) fallback = node;
      }
      for (const k of Object.keys(node)) {
        const hit = walk(node[k], depth + 1);
        if (hit) return hit;
      }
      return null;
    };
    return walk(root, 0) || (id ? null : fallback);
  }

  /**
   * 页面自带的数据。注意：TikTok 是单页应用，在站内点到别的视频时这份数据还是第一次打开的那条，
   * 所以一定按编号找，对不上就不用。
   */
  function ttEmbedded(id) {
    const roots = [];
    for (const sel of ["#__UNIVERSAL_DATA_FOR_REHYDRATION__", "#SIGI_STATE", "#__NEXT_DATA__"]) {
      const el = document.querySelector(sel);
      if (!el || !el.textContent) continue;
      try {
        roots.push(JSON.parse(el.textContent));
      } catch (e) {
        /* ignore */
      }
    }
    for (const root of roots) {
      const hit = ttFindItem(root, id);
      if (hit) return hit;
    }
    return null;
  }

  /** TikTok 网页自己用的作品详情接口；用页面的 XMLHttpRequest 发，签名由 TikTok 自己的脚本补上，拿不到就退回页面数据 */
  function ttDetailApi(id) {
    if (!id || !/(^|\.)tiktok\.com$/i.test(location.hostname)) return Promise.resolve(null);
    const qs = new URLSearchParams({ aid: "1988", app_name: "tiktok_web", device_platform: "web_pc", itemId: id });
    return new Promise((resolve) => {
      try {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", `/api/item/detail/?${qs}`);
        xhr.withCredentials = true;
        xhr.timeout = 12000;
        xhr.onload = () => {
          try {
            const json = JSON.parse(xhr.responseText || "null");
            const item = json && json.itemInfo && json.itemInfo.itemStruct;
            resolve(item && String(item.id || "") === id ? item : null);
          } catch (e) {
            resolve(null);
          }
        };
        xhr.onerror = () => resolve(null);
        xhr.ontimeout = () => resolve(null);
        xhr.send();
      } catch (e) {
        resolve(null);
      }
    });
  }

  function ttUrlOf(v) {
    if (!v) return "";
    if (typeof v === "string") return dyUrl(v);
    if (Array.isArray(v)) return dyFirst(v);
    return dyFirst(v.UrlList || v.urlList || v.url_list);
  }

  /** 视频：多档码率里挑 1080p 以内最清楚的；没有就用网页播放器用的 playAddr，最后才用 downloadAddr */
  function ttVideo(v) {
    if (!v || typeof v !== "object") return { url: "", poster: "" };
    const rates = (Array.isArray(v.bitrateInfo) ? v.bitrateInfo : [])
      .map((b) => {
        const addr = b.PlayAddr || b.playAddr || {};
        const h = Number(addr.Height || addr.height || 0);
        const w = Number(addr.Width || addr.width || 0);
        return { url: ttUrlOf(addr), edge: Math.min(h || w, w || h) || 0, rate: Number(b.Bitrate || b.bitrate || 0) };
      })
      .filter((b) => b.url);
    const fit = rates.filter((b) => !b.edge || b.edge <= 1080);
    const pool = fit.length ? fit : rates;
    pool.sort((a, b) => b.edge - a.edge || b.rate - a.rate);
    const url = (pool[0] && pool[0].url) || ttUrlOf(v.playAddr) || ttUrlOf(v.downloadAddr);
    const poster = ttUrlOf(v.originCover) || ttUrlOf(v.cover) || ttUrlOf(v.dynamicCover);
    return { url, poster };
  }

  function ttFromItem(item, id) {
    const desc = String(item.desc || "").trim();
    const author = item.author && typeof item.author === "object" ? item.author : {};
    const handle = String(author.uniqueId || (typeof item.author === "string" ? item.author : "") || "").trim();
    const created = Number(item.createTime || 0);
    const post = item.imagePost && Array.isArray(item.imagePost.images) ? item.imagePost.images : [];
    const images = post
      .map((img) => ({
        url: ttUrlOf(img.imageURL || img.imageUrl || img.displayImage || img),
        w: img.imageWidth,
        h: img.imageHeight
      }))
      .filter((img) => img.url);
    const isGallery = images.length > 0;
    const video = isGallery ? { url: "", poster: "" } : ttVideo(item.video);
    const plain = desc.replace(/#\S+/g, " ").replace(/\s+/g, " ").trim();
    const title = plain.slice(0, 60) || desc.slice(0, 60);
    const stats = item.statsV2 || item.stats || {};
    const itemId = String(item.id || id || "");
    return {
      kind: isGallery ? "gallery" : "video",
      permalink: itemId && handle ? `https://www.tiktok.com/@${handle}/${isGallery ? "photo" : "video"}/${itemId}` : "",
      title,
      author: String(author.nickname || handle || "").trim(),
      authorUrl: handle ? `https://www.tiktok.com/@${handle}` : "",
      publishedAt: created ? new Date(created * 1000).toISOString() : "",
      text: desc,
      markdown: cleanMarkdown([escapeLeadingHash(desc), imagesToMarkdown(images)].filter(Boolean).join("\n\n")),
      videos: video.url || video.poster ? [{ url: video.url, kind: "video", poster: video.poster, title }] : [],
      extras: {
        itemId,
        handle,
        likes: Number(stats.diggCount || 0) || 0,
        comments: Number(stats.commentCount || 0) || 0,
        shares: Number(stats.shareCount || 0) || 0,
        plays: Number(stats.playCount || 0) || 0,
        collects: Number(stats.collectCount || 0) || 0
      }
    };
  }

  /** 页面结构兜底：文案、作者和当前视频 */
  function ttFromDom(id) {
    const desc =
      textOf('[data-e2e="browse-video-desc"]') ||
      textOf('[data-e2e="video-desc"]') ||
      meta("og:description") ||
      meta("description");
    const handle = (
      textOf('[data-e2e="browse-username"]') ||
      textOf('[data-e2e="video-author-uniqueid"]') ||
      (location.pathname.match(/^\/@([^/]+)/) || [])[1] ||
      ""
    ).replace(/^@/, "");
    const nickname = textOf('[data-e2e="browse-user-nickname"]') || textOf('[data-e2e="video-author-nickname"]');
    const videoEl = $("video");
    const src = videoEl ? videoEl.currentSrc || ($("source", videoEl) || {}).src || "" : "";
    const videoSrc = /^blob:/.test(src) ? "" : dyUrl(src);
    const poster = dyUrl(videoEl && videoEl.getAttribute("poster")) || dyUrl(meta("og:image"));
    const plain = desc.replace(/#\S+/g, " ").replace(/\s+/g, " ").trim();
    const isPhoto = /\/photo\//.test(location.pathname);
    const images = isPhoto
      ? [...new Map($$('[class*="DivPhotoVideoContainer"] img, .swiper-slide img').map((img) => [dyUrl(imageSrc(img)), { url: dyUrl(imageSrc(img)), w: img.naturalWidth }])).values()].filter(
          (img) => img.url && !isJunkImage(img.url, img.w)
        )
      : [];
    return {
      kind: images.length ? "gallery" : "video",
      permalink: id && handle ? `https://www.tiktok.com/@${handle}/${images.length ? "photo" : "video"}/${id}` : "",
      title: plain.slice(0, 60) || meta("og:title") || document.title.replace(/\s*\|\s*TikTok\s*$/i, ""),
      author: nickname || handle,
      authorUrl: handle ? `https://www.tiktok.com/@${handle}` : "",
      publishedAt: "",
      text: desc,
      markdown: cleanMarkdown([escapeLeadingHash(desc), imagesToMarkdown(images)].filter(Boolean).join("\n\n")),
      videos: !images.length && (videoSrc || poster) ? [{ url: videoSrc, kind: "video", poster, title: plain.slice(0, 60) }] : [],
      extras: { itemId: id, handle }
    };
  }

  async function collectTiktok(url) {
    const id = ttItemId(url) || ttItemId(location.href);
    await waitFor(
      () => ttEmbedded(id) || $('[data-e2e="browse-video-desc"]') || $('[data-e2e="video-desc"]') || $("video"),
      15000
    );
    // 1) TikTok 自己的详情接口 → 2) 页面自带数据 → 3) 页面结构
    const fromApi = await ttDetailApi(id);
    if (fromApi) return ttFromItem(fromApi, id);
    const embedded = ttEmbedded(id);
    if (embedded) return ttFromItem(embedded, id);
    const dom = ttFromDom(id);
    if (!dom.text && !dom.videos.length && !/!\[/.test(dom.markdown)) {
      dom.loggedOut = !!$('[data-e2e="login-modal"], #loginContainer, [class*="LoginModal"]');
    }
    return dom;
  }

  /* ------------------------------------------------------------------ */
  /* 多平台共用的小工具                                                  */
  /* ------------------------------------------------------------------ */

  /** 在任意嵌套数据里找第一个满足 pred 的对象（层数和节点数都有上限，避免大页面卡住） */
  function deepFind(root, pred, maxDepth = 16) {
    const seen = new Set();
    let budget = 400000;
    const walk = (node, depth) => {
      if (!node || typeof node !== "object" || depth > maxDepth || seen.has(node) || --budget < 0) return null;
      seen.add(node);
      if (!Array.isArray(node)) {
        try {
          if (pred(node)) return node;
        } catch (e) {
          /* ignore */
        }
      }
      for (const v of Array.isArray(node) ? node : Object.values(node)) {
        const hit = walk(v, depth + 1);
        if (hit) return hit;
      }
      return null;
    };
    return walk(root, 0);
  }

  /** 页面里所有 JSON 数据块（<script type="application/json"> / 指定 id 的脚本），解析失败的跳过 */
  function jsonScripts(selector = 'script[type="application/json"]') {
    const out = [];
    for (const el of $$(selector)) {
      const raw = String(el.textContent || "").trim();
      if (!raw || (raw[0] !== "{" && raw[0] !== "[")) continue;
      try {
        out.push(JSON.parse(raw));
      } catch (e) {
        /* ignore */
      }
    }
    return out;
  }

  /** 一段 HTML 转成 Markdown（知乎、头条这类正文是 HTML 字符串） */
  function htmlToMd(html) {
    if (!html) return "";
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
    return cleanMarkdown(blockMd(doc.body.firstElementChild || doc.body));
  }

  /** 一段 HTML 只取纯文字（保留换行，表情图换成它的 alt，比如微博的 [笑]） */
  function htmlToText(html) {
    if (!html) return "";
    const doc = new DOMParser().parseFromString(`<div>${String(html).replace(/<br\s*\/?>/gi, "\n")}</div>`, "text/html");
    doc.querySelectorAll("img").forEach((img) => img.replaceWith(img.getAttribute("alt") || ""));
    return String(doc.body.textContent || "").replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").trim();
  }

  /** 同源 / 允许跨域的 JSON 接口；失败返回 null */
  async function getJson(url, { credentials = "include", timeout = 12000, headers = {} } = {}) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      const res = await fetch(url, { credentials, headers, signal: ctl.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    }
  }

  /** 标题：去掉 #话题 后的前 n 个字 */
  function shortTitle(text, n = 40) {
    const plain = String(text || "").replace(/#[^#\s]+#?/g, " ").replace(/\s+/g, " ").trim();
    return plain.slice(0, n) || String(text || "").trim().slice(0, n);
  }

  function uniqImages(list) {
    const seen = new Set();
    return list.filter((img) => {
      if (!img || !img.url || seen.has(img.url)) return false;
      seen.add(img.url);
      return true;
    });
  }

  /** 什么都没读到时，看页面上有没有登录框 */
  function looksLoggedOut(selectors) {
    return !!$(selectors);
  }

  /* ------------------------------------------------------------------ */
  /* 微博                                                                */
  /* ------------------------------------------------------------------ */

  /** weibo.com/<uid>/<mblogid>、weibo.com/detail/<mid>、m.weibo.cn/detail|status/<id> */
  function wbIds(url) {
    const u = new URL(String(url || location.href), location.href);
    const p = u.pathname;
    let m = p.match(/^\/(?:detail|status)\/([A-Za-z0-9]+)/);
    if (m) return { id: m[1], uid: "" };
    m = p.match(/^\/(\d+)\/([A-Za-z0-9]{8,})/);
    if (m) return { id: m[2], uid: m[1] };
    return { id: u.searchParams.get("id") || "", uid: "" };
  }

  function wbPics(st) {
    const out = [];
    const infos = st.pic_infos || {};
    const ids = Array.isArray(st.pic_ids) && st.pic_ids.length ? st.pic_ids : Object.keys(infos);
    for (const pid of ids) {
      const info = infos[pid];
      if (!info) continue;
      const u = (info.largest && info.largest.url) || (info.original && info.original.url) || (info.mw2000 && info.mw2000.url) || (info.large && info.large.url);
      if (u) out.push({ url: dyUrl(u), w: (info.largest || {}).width, h: (info.largest || {}).height });
    }
    // m.weibo.cn 的格式
    for (const pic of Array.isArray(st.pics) ? st.pics : []) {
      const u = (pic.large && pic.large.url) || pic.url;
      if (u) out.push({ url: dyUrl(u) });
    }
    // 图文混排（mix_media_info）
    const items = (st.mix_media_info && st.mix_media_info.items) || [];
    for (const it of items) {
      if (it.type !== "pic" || !it.data) continue;
      const d = it.data;
      const u = (d.largest && d.largest.url) || (d.original && d.original.url) || (d.large && d.large.url);
      if (u) out.push({ url: dyUrl(u) });
    }
    return uniqImages(out);
  }

  function wbVideo(st) {
    const page = st.page_info || {};
    const items = (st.mix_media_info && st.mix_media_info.items) || [];
    const mixVideo = items.find((it) => it.type === "video" && it.data);
    const media = page.media_info || (mixVideo && mixVideo.data && mixVideo.data.media_info);
    if (!media) return null;
    let url = "";
    const list = Array.isArray(media.playback_list) ? media.playback_list : [];
    const ranked = list
      .map((p) => ({ url: p.play_info && p.play_info.url, h: Number((p.play_info && p.play_info.height) || 0) }))
      .filter((p) => p.url && (!p.h || p.h <= 1080))
      .sort((a, b) => b.h - a.h);
    if (ranked.length) url = ranked[0].url;
    url = url || media.mp4_720p_mp4 || media.mp4_hd_url || media.stream_url_hd || media.mp4_sd_url || media.stream_url || "";
    const pic = page.page_pic;
    const poster = (pic && (pic.url || pic)) || media.big_pic_info?.pic_big?.url || "";
    return { url: dyUrl(url), poster: dyUrl(typeof poster === "string" ? poster : "") };
  }

  function wbText(st) {
    // 长微博：网页版给 longTextContent / longText.longTextContent，手机版直接是完整 text（HTML）
    if (st.longTextContent) return String(st.longTextContent).trim();
    if (st.longText && st.longText.longTextContent) return htmlToText(st.longText.longTextContent);
    if (st.text_raw) return String(st.text_raw).trim();
    return htmlToText(st.text || "");
  }

  async function wbStatus(id) {
    if (!id) return null;
    if (/(^|\.)weibo\.com$/i.test(location.hostname)) {
      const st = await getJson(`/ajax/statuses/show?id=${encodeURIComponent(id)}&locale=zh-CN&isGetLongText=true`);
      if (st && (st.idstr || st.mblogid)) {
        if (st.isLongText && !st.longTextContent && !(st.longText && st.longText.longTextContent)) {
          const lt = await getJson(`/ajax/statuses/longtext?id=${encodeURIComponent(st.mblogid || id)}`);
          if (lt && lt.data && lt.data.longTextContent) st.longTextContent = lt.data.longTextContent;
        }
        return st;
      }
    }
    // 手机版：页面里自带 $render_data，没有就请求同源接口
    try {
      if (window.$render_data && window.$render_data.status) return window.$render_data.status;
    } catch (e) {
      /* ignore */
    }
    if (/(^|\.)weibo\.cn$/i.test(location.hostname)) {
      const res = await getJson(`/statuses/show?id=${encodeURIComponent(id)}`);
      if (res && res.data) return res.data;
    }
    return null;
  }

  async function collectWeibo(url) {
    const { id, uid } = wbIds(url);
    await waitFor(() => $("article") || $(".weibo-main") || $('[class*="detail_wbtext"]'), 12000);
    const st = await wbStatus(id);
    if (!st) {
      const text = textOf('[class*="detail_wbtext"]') || textOf(".weibo-text");
      const images = uniqImages($$('[class*="woo-picture-img"], .weibo-media img').map((img) => ({ url: dyUrl(imageSrc(img).replace(/\/(orj360|mw690|thumb150|wap180)\//, "/large/")) })));
      return {
        kind: images.length ? "gallery" : "article",
        title: shortTitle(text),
        author: textOf('[class*="head_name"]') || textOf(".m-text-cut"),
        authorUrl: "",
        publishedAt: "",
        text,
        markdown: cleanMarkdown([escapeLeadingHash(text), imagesToMarkdown(images)].filter(Boolean).join("\n\n")),
        videos: [],
        loggedOut: !text && looksLoggedOut('[class*="LoginCard"], .login-box, a[href*="passport.weibo"]')
      };
    }
    let text = wbText(st);
    let images = wbPics(st);
    let video = wbVideo(st);
    const rt = st.retweeted_status;
    if (rt) {
      const rtText = wbText(rt);
      const who = rt.user ? `@${rt.user.screen_name}` : "原微博";
      text = [text, `> 转发自 ${who}：${rtText.replace(/\n/g, "\n> ")}`].filter(Boolean).join("\n\n");
      if (!images.length) images = wbPics(rt);
      if (!video) video = wbVideo(rt);
    }
    const user = st.user || {};
    const userId = user.idstr || user.id || uid;
    const bid = st.mblogid || st.bid || id;
    return {
      kind: video ? "video" : images.length ? "gallery" : "article",
      permalink: userId && bid ? `https://weibo.com/${userId}/${bid}` : "",
      title: shortTitle(text),
      author: user.screen_name || "",
      authorUrl: userId ? `https://weibo.com/u/${userId}` : "",
      publishedAt: st.created_at ? new Date(st.created_at).toISOString() : "",
      text,
      markdown: cleanMarkdown([escapeLeadingHash(text), imagesToMarkdown(images)].filter(Boolean).join("\n\n")),
      videos: video && (video.url || video.poster) ? [{ url: video.url, kind: "video", poster: video.poster }] : [],
      extras: {
        reposts: Number(st.reposts_count || 0) || 0,
        comments: Number(st.comments_count || 0) || 0,
        likes: Number(st.attitudes_count || 0) || 0
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 知乎                                                                */
  /* ------------------------------------------------------------------ */

  function zhIds(url) {
    const u = new URL(String(url || location.href), location.href);
    let m = u.pathname.match(/\/answer\/(\d+)/);
    if (m) return { type: "answer", id: m[1] };
    m = u.pathname.match(/^\/p\/(\d+)/);
    if (m && /zhuanlan\./.test(u.hostname)) return { type: "article", id: m[1] };
    m = u.pathname.match(/^\/pin\/(\d+)/);
    if (m) return { type: "pin", id: m[1] };
    return { type: "", id: "" };
  }

  function zhEntities() {
    const el = document.getElementById("js-initialData");
    if (!el) return null;
    try {
      const data = JSON.parse(el.textContent);
      return (data.initialState && data.initialState.entities) || null;
    } catch (e) {
      return null;
    }
  }

  function zhAuthor(a, users) {
    const author = typeof a === "string" && users ? users[a] : a;
    if (!author || typeof author !== "object") return { name: "", url: "" };
    const token = author.urlToken || author.url_token || "";
    return { name: author.name || "", url: token ? `https://www.zhihu.com/people/${token}` : "" };
  }

  async function collectZhihu(url) {
    const { type, id } = zhIds(url);
    await waitFor(() => zhEntities() || $(".RichText"), 12000);
    const ent = zhEntities() || {};
    let item = null;
    if (type === "answer") item = ent.answers && ent.answers[id];
    if (type === "article") item = ent.articles && ent.articles[id];
    if (type === "pin") item = ent.pins && ent.pins[id];

    if (item) {
      const who = zhAuthor(item.author, ent.users);
      let title = item.title || "";
      let html = item.content || item.contentHtml || "";
      if (type === "answer") {
        const q = item.question && (typeof item.question === "object" ? item.question : ent.questions && ent.questions[item.question]);
        title = (q && q.title) || title;
      }
      if (type === "pin" && Array.isArray(item.content)) {
        html = item.content
          .map((c) => (c.type === "text" ? c.content || c.ownText || "" : c.type === "image" ? `<p><img src="${c.originalUrl || c.url || ""}"></p>` : ""))
          .join("");
      }
      const markdown = htmlToMd(html);
      const text = textFromMarkdown(markdown);
      const created = Number(item.createdTime || item.created || item.created_time || 0);
      const permalink =
        type === "answer"
          ? `https://www.zhihu.com/question/${(item.question && (item.question.id || item.question)) || ""}/answer/${id}`.replace("/question//", "/")
          : type === "article"
            ? `https://zhuanlan.zhihu.com/p/${id}`
            : `https://www.zhihu.com/pin/${id}`;
      return {
        kind: "article",
        permalink,
        title: title || shortTitle(text),
        author: who.name,
        authorUrl: who.url,
        publishedAt: created ? new Date(created * 1000).toISOString() : "",
        text,
        markdown: title && type !== "pin" ? markdown : markdown,
        videos: [],
        extras: { likes: Number(item.voteupCount || item.likeCount || 0) || 0, comments: Number(item.commentCount || 0) || 0 }
      };
    }

    // 页面结构兜底
    const body = $(".Post-RichText") || $(".AnswerItem .RichText") || $(".RichContent-inner .RichText") || $(".RichText");
    const markdown = body ? cleanMarkdown(blockMd(body)) : "";
    return {
      kind: "article",
      title: textOf("h1.Post-Title") || textOf("h1.QuestionHeader-title") || meta("og:title") || document.title.replace(/\s*-\s*知乎\s*$/, ""),
      author: textOf(".AuthorInfo-name") || meta("author"),
      authorUrl: "",
      publishedAt: "",
      text: textFromMarkdown(markdown),
      markdown,
      videos: [],
      loggedOut: !markdown && looksLoggedOut(".signFlowModal, .Modal-wrapper .SignContainer, .SignFlow")
    };
  }

  /* ------------------------------------------------------------------ */
  /* 快手                                                                */
  /* ------------------------------------------------------------------ */

  function ksPhotoId(url) {
    const raw = String(url || location.href);
    const m = raw.match(/\/short-video\/([A-Za-z0-9_-]+)/) || raw.match(/\/photo\/\d+\/([A-Za-z0-9_-]+)/) || raw.match(/[?&]photoId=([A-Za-z0-9_-]+)/);
    return m ? m[1] : "";
  }

  function ksFromApollo(id) {
    let state = null;
    try {
      state = window.__APOLLO_STATE__;
    } catch (e) {
      return null;
    }
    const client = state && (state.defaultClient || state);
    if (!client || typeof client !== "object") return null;
    // 推荐作品也会出现在缓存里。只接受完整编号相同的作品，作者按这条作品的引用取。
    const resolve = (v) => {
      const ref = v?.__ref || (v?.type === "id" && v.id);
      return ref ? client[ref] : v;
    };
    let hit = null;
    for (const [key, val] of Object.entries(client)) {
      if (!val || typeof val !== "object") continue;
      const photo = val.photo ? resolve(val.photo) : /Photo/i.test(key) ? val : null;
      if (!photo || (photo.caption === undefined && !photo.photoUrl)) continue;
      const photoKey = val.photo?.__ref || val.photo?.id || key;
      if (id && String(photo.id || String(photoKey).split(":").pop()) !== id) continue;
      const author = resolve(val.author || photo.author);
      if (author?.name) return { photo, author };
      hit ||= { photo, author: null };
    }
    return hit;
  }

  async function collectKuaishou(url) {
    const id = ksPhotoId(url) || ksPhotoId(location.href);
    const redirected = () => id && (detectPlatform(location.href) !== "kuaishou" || ksPhotoId(location.href) !== id);
    const login = () => /^\/(?:login|passport|verify|captcha)(?:\/|$)/.test(location.pathname) ||
      !!$(".login-modal, .login-dialog, .login-container, .captcha-container");
    await waitFor(() => redirected() || login() || ksFromApollo(id) || $("video"), 15000);
    if (redirected()) {
      if (login()) return { loggedOut: true };
      throw new Error("没有打开目标快手作品，可能已删除或不可见");
    }
    const hit = ksFromApollo(id);
    if (hit) {
      const p = hit.photo;
      const a = hit.author || {};
      const caption = String(p.caption || "").trim();
      let videoUrl = p.photoUrl || "";
      // 新版把多档码率放在 manifest 里：挑 1080p 以内最高的一档
      const reps = deepFind(p.manifest || p.manifestH265 || {}, (o) => Array.isArray(o.representation)) || {};
      const ranked = (reps.representation || [])
        .map((r) => ({ url: r.url || (r.backupUrl && r.backupUrl[0]) || "", h: Number(r.height || 0) }))
        .filter((r) => r.url && (!r.h || r.h <= 1080))
        .sort((x, y) => y.h - x.h);
      if (ranked.length) videoUrl = ranked[0].url;
      return {
        kind: "video",
        permalink: id ? `https://www.kuaishou.com/short-video/${id}` : "",
        title: shortTitle(caption),
        author: a.name || "",
        authorUrl: a.id ? `https://www.kuaishou.com/profile/${a.id}` : "",
        publishedAt: p.timestamp ? new Date(Number(p.timestamp)).toISOString() : "",
        text: caption,
        markdown: cleanMarkdown(escapeLeadingHash(caption)),
        videos: [{ url: dyUrl(videoUrl), kind: "video", poster: dyUrl(p.coverUrl || "") }],
        extras: { likes: shortVideoLikes(p.realLikeCount ?? p.likeCount), views: Number(p.viewCount || 0) || 0 }
      };
    }
    if (login()) return { loggedOut: true };
    const caption = textOf(".video-info-title") || textOf('[class*="video-info-title"]') || meta("description");
    const v = $("video");
    const src = v ? v.currentSrc || v.getAttribute("src") || "" : "";
    return {
      kind: "video",
      permalink: id ? `https://www.kuaishou.com/short-video/${id}` : "",
      title: shortTitle(caption),
      author: textOf(".profile-user-name-title") || textOf('[class*="profile-user-name"]'),
      authorUrl: "",
      publishedAt: "",
      text: caption,
      markdown: cleanMarkdown(escapeLeadingHash(caption)),
      videos: src && !/^blob:/.test(src) ? [{ url: dyUrl(src), kind: "video", poster: dyUrl(v.getAttribute("poster")) }] : [],
      loggedOut: !caption && looksLoggedOut('[class*="login"]')
    };
  }

  /* ------------------------------------------------------------------ */
  /* B 站                                                                */
  /* ------------------------------------------------------------------ */

  /** hdslb 图片后面常带 @672w_378h.webp 这类缩略参数，去掉就是原图 */
  function biliImg(u) {
    return dyUrl(String(u || "").replace(/@[^/]*$/, ""));
  }

  function biliIds(url) {
    const u = new URL(String(url || location.href), location.href);
    let m = u.pathname.match(/\/video\/(BV[0-9A-Za-z]{10})/);
    if (m) return { type: "video", bvid: m[1], page: Number(u.searchParams.get("p") || 1) };
    m = u.pathname.match(/\/video\/av(\d+)/i);
    if (m) return { type: "video", aid: m[1], page: Number(u.searchParams.get("p") || 1) };
    m = u.pathname.match(/\/opus\/(\d+)/) || (/^t\.bilibili\.com$/i.test(u.hostname) && u.pathname.match(/^\/(\d+)/));
    if (m) return { type: "opus", id: m[1] };
    m = u.pathname.match(/\/read\/cv(\d+)/i);
    if (m) return { type: "read", id: m[1] };
    return { type: "" };
  }

  /** 单文件 mp4（html5 播放器用的那一路，画面和声音在一起）：登录了最高 1080p，没登录一般 480p / 720p */
  async function biliMp4(bvid, cid) {
    if (!bvid || !cid) return "";
    const qs = new URLSearchParams({ bvid, cid: String(cid), qn: "80", fnval: "1", fnver: "0", fourk: "0", platform: "html5", high_quality: "1" });
    const res = await getJson(`https://api.bilibili.com/x/player/playurl?${qs}`);
    const durl = res && res.data && Array.isArray(res.data.durl) ? res.data.durl : [];
    if (!durl.length || durl.length > 1) return ""; // 分段的老视频拼不起来，只存链接
    const all = [durl[0].url, ...(durl[0].backup_url || [])].filter(Boolean);
    // 优先 B 站自己的 CDN（扩展有权限、补了 Referer）
    return dyUrl(all.find((u) => /bilivideo\.(com|cn)\//.test(u)) || all[0] || "");
  }

  async function collectBiliVideo(ids) {
    let vd = null;
    try {
      vd = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
    } catch (e) {
      /* ignore */
    }
    // 站内点到别的视频后，页面里的数据可能还是上一条：对不上就请求接口
    if (!vd || (ids.bvid && vd.bvid !== ids.bvid) || (ids.aid && String(vd.aid) !== ids.aid)) {
      const q = ids.bvid ? `bvid=${ids.bvid}` : `aid=${ids.aid}`;
      const res = await getJson(`https://api.bilibili.com/x/web-interface/view?${q}`);
      vd = (res && res.data) || null;
    }
    if (!vd) return null;
    const pages = Array.isArray(vd.pages) ? vd.pages : [];
    const part = pages[(ids.page || 1) - 1] || pages[0] || {};
    const cid = part.cid || vd.cid;
    const mp4 = await biliMp4(vd.bvid, cid);
    const desc = String(vd.desc || "").trim();
    const stat = vd.stat || {};
    const title = String(vd.title || "").trim() + (pages.length > 1 && part.part ? `（P${part.page || ids.page} ${part.part}）` : "");
    return {
      kind: "video",
      permalink: `https://www.bilibili.com/video/${vd.bvid}/${pages.length > 1 && ids.page > 1 ? `?p=${ids.page}` : ""}`,
      title,
      author: (vd.owner && vd.owner.name) || "",
      authorUrl: vd.owner && vd.owner.mid ? `https://space.bilibili.com/${vd.owner.mid}` : "",
      publishedAt: vd.pubdate ? new Date(vd.pubdate * 1000).toISOString() : "",
      text: desc,
      markdown: cleanMarkdown(escapeLeadingHash(desc)),
      videos: [
        {
          url: mp4,
          kind: "video",
          poster: biliImg(vd.pic),
          note: mp4 ? "" : "这个视频拿不到单文件版本，只存了封面和原链接"
        }
      ],
      extras: {
        bvid: vd.bvid,
        views: Number(stat.view || 0) || 0,
        likes: Number(stat.like || 0) || 0,
        coins: Number(stat.coin || 0) || 0,
        favorites: Number(stat.favorite || 0) || 0,
        comments: Number(stat.reply || 0) || 0
      }
    };
  }

  /** 动态 / 图文 / 专栏：页面结构比接口稳 */
  function collectBiliOpus(ids) {
    const content = $(".opus-module-content") || $("#read-article-holder") || $(".article-content") || $(".bili-rich-text");
    const parts = [];
    if (content) parts.push(blockMd(content));
    const album = $$(".opus-module-top__album img, .bili-album img, .opus-module-content .bili-album__preview__picture img").map((img) => ({ url: biliImg(imageSrc(img)) }));
    const markdown = cleanMarkdown(parts.join("\n\n").replace(/\]\((https?:\/\/[^)\s]*hdslb\.com[^)\s]*?)@[^)\s/]*\)/g, "]($1)"));
    const images = uniqImages(album).filter((img) => !markdown.includes(img.url));
    const full = cleanMarkdown([markdown, imagesToMarkdown(images)].filter(Boolean).join("\n\n"));
    const text = textFromMarkdown(markdown);
    const title = textOf(".opus-module-title") || textOf("h1.title") || textOf(".article-title") || shortTitle(text);
    const authorLink = $(".opus-module-author__name") || $(".up-name") || $(".author-name");
    return {
      kind: images.length && text.length < 300 ? "gallery" : "article",
      permalink: ids.type === "read" ? `https://www.bilibili.com/read/cv${ids.id}` : ids.id ? `https://www.bilibili.com/opus/${ids.id}` : "",
      title,
      author: authorLink ? textOf(authorLink) : "",
      authorUrl: "",
      publishedAt: textOf(".opus-module-author__pub__text").replace(/^编辑于\s*/, ""),
      text,
      markdown: full,
      videos: []
    };
  }

  async function collectBilibili(url) {
    const ids = biliIds(url).type ? biliIds(url) : biliIds(location.href);
    if (ids.type === "video") {
      await waitFor(() => (window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData) || $("h1.video-title"), 12000);
      const res = await collectBiliVideo(ids);
      if (res) return res;
      return { kind: "video", title: textOf("h1.video-title") || meta("og:title"), text: textOf(".desc-info-text"), markdown: textOf(".desc-info-text"), videos: [] };
    }
    await waitFor(() => $(".opus-module-content") || $("#read-article-holder") || $(".article-content"), 12000);
    return collectBiliOpus(ids);
  }

  /* ------------------------------------------------------------------ */
  /* 今日头条                                                            */
  /* ------------------------------------------------------------------ */

  async function collectToutiao(url) {
    await waitFor(() => $(".article-content") || $("article") || $(".weitoutiao-html") || $('[class*="wtt-content"]'), 15000);
    const isPost = /\/w\//.test(new URL(String(url || location.href), location.href).pathname);
    const articleEl = $(".article-content article") || $("article.syl-article-base") || $(".article-content") || (!isPost && $("article"));
    if (articleEl && !isPost) {
      const markdown = cleanMarkdown(blockMd(articleEl).replace(/^# .*\n+/, ""));
      const text = textFromMarkdown(markdown);
      return {
        kind: "article",
        title: textOf(".article-content h1") || textOf("h1") || meta("og:title"),
        author: textOf(".article-meta .name") || textOf(".author-info .name") || textOf('[class*="author"] [class*="name"]'),
        authorUrl: (() => {
          const a = $(".article-meta .name a, .author-info a[href*='/c/user/']");
          return a ? abs(a.getAttribute("href")) : "";
        })(),
        publishedAt: (textOf(".article-meta").match(/\d{4}-\d{2}-\d{2}\s*\d{2}:\d{2}/) || [""])[0],
        text,
        markdown,
        videos: []
      };
    }
    // 微头条
    const box = $(".weitoutiao-html") || $('[class*="wtt-content"]') || $("article") || $("main");
    const text = box ? textOf(box) : meta("description");
    const images = uniqImages($$(".image-list img, [class*='image-list'] img, article img").map((img) => ({ url: dyUrl(imageSrc(img)), w: img.naturalWidth })).filter((img) => !isJunkImage(img.url, img.w)));
    return {
      kind: images.length ? "gallery" : "article",
      title: shortTitle(text),
      author: textOf('[class*="author"] [class*="name"]') || textOf(".name"),
      authorUrl: "",
      publishedAt: "",
      text,
      markdown: cleanMarkdown([escapeLeadingHash(text), imagesToMarkdown(images)].filter(Boolean).join("\n\n")),
      videos: []
    };
  }

  /* ------------------------------------------------------------------ */
  /* 飞书                                                                */
  /* ------------------------------------------------------------------ */

  const FEISHU_IMAGE_BASE = "https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/all/";
  const FEISHU_EMOJI = {
    white_check_mark: "✅",
    heavy_check_mark: "✔️",
    exclamation: "❗",
    warning: "⚠️",
    bulb: "💡",
    pushpin: "📍",
    memo: "📝",
    star: "⭐",
    fire: "🔥",
    rocket: "🚀",
    link: "🔗",
    heart: "❤️",
    thumbsup: "👍",
    eyes: "👀",
    question: "❓",
    information_source: "ℹ️",
    x: "❌",
    thought_balloon: "💭",
    bell: "🔔",
    camping: "🏕️",
    coffee: "☕",
    smile: "😊",
    tada: "🎉",
    clap: "👏",
    ok: "👌",
    pray: "🙏",
    sparkles: "✨",
    lock: "🔒",
    key: "🔑",
    calendar: "📅",
    books: "📚",
    computer: "💻",
    wrench: "🔧",
    hammer: "🔨",
    hourglass: "⏳",
    no_entry: "⛔",
    red_circle: "🔴",
    large_green_circle: "🟢",
    large_yellow_circle: "🟡",
    arrow_right: "➡️",
    bookmark: "🔖",
    paperclip: "📎",
    email: "📧",
    phone: "📞",
    mag: "🔍",
    globe_with_meridians: "🌐",
    house: "🏠",
    sunglasses: "😎",
    thinking: "🤔",
    point_right: "👉",
    raised_hands: "🙌",
    hundred: "💯",
    boom: "💥",
    zap: "⚡",
    snowflake: "❄️",
    sun: "☀️"
  };

  /** 飞书会在标题和正文里夹零宽字符；正文保留 ZWJ（部分 emoji 要用） */
  function feishuClean(text, title = false) {
    const re = title ? /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g : /[\u200b\u200c\u200e\u200f\u2060\ufeff]/g;
    return String(text || "").replace(re, "");
  }

  /** 新版云文档（docx / 新版 wiki）编辑器里的块树，含富文本 ops、表格、图片等完整数据 */
  function feishuEditorRoot() {
    try {
      const pm = window.PageMain;
      const root = pm && pm.blockManager && pm.blockManager.rootBlockModel;
      if (root && root.type === "page" && Array.isArray(root.children)) return root;
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  /** 首屏嵌在 HTML 里的 window.DATA.clientVars.data（块树没准备好时的兜底） */
  function feishuClientVars() {
    try {
      const d = window.DATA && window.DATA.clientVars && window.DATA.clientVars.data;
      if (d && d.block_map && typeof d.block_map === "object" && Object.keys(d.block_map).length) return d;
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function feishuIsLoginPage() {
    const host = hostOf(location.href);
    if (host === "accounts.feishu.cn" || host === "login.feishu.cn" || host === "passport.feishu.cn") return true;
    return /^\/accounts\/page\/login/i.test(location.pathname) || /\/login\/?$/i.test(location.pathname);
  }

  function feishuDomReady() {
    return !!$(".docx-editor .page-block-children, .page-main .page-block-children, #innerdocbody");
  }

  function feishuRecordId(model) {
    try {
      const rid = model && model.struct && model.struct.record && model.struct.record.id;
      if (rid) return String(rid);
      if (model && model.snapshot && model.snapshot.block_id) return String(model.snapshot.block_id);
    } catch (e) {
      /* ignore */
    }
    return "";
  }

  function feishuCountTree(root) {
    let count = 0;
    const stack = root ? [root] : [];
    while (stack.length) {
      const cur = stack.pop();
      count += 1;
      const kids = cur && cur.children;
      if (Array.isArray(kids)) {
        for (const kid of kids) if (kid) stack.push(kid);
      }
    }
    return count;
  }

  async function feishuWaitReady() {
    const deadline = Date.now() + 18000;
    let lastCount = -1;
    let stable = 0;
    let dataSince = 0;
    let domSince = 0;
    while (Date.now() < deadline) {
      if (feishuIsLoginPage()) return { root: null, data: null, login: true };
      const root = feishuEditorRoot();
      const data = feishuClientVars();
      if (root && root.children.length) {
        const count = feishuCountTree(root);
        if (count === lastCount) stable += 1;
        else {
          lastCount = count;
          stable = 0;
        }
        if (stable >= 3) return { root, data, login: false };
      } else if (data) {
        // 首屏 DATA 比编辑器早就绪，先等一小会儿 PageMain；等不到就用 block_map
        if (!dataSince) dataSince = Date.now();
        if (Date.now() - dataSince > 2500) return { root: null, data, login: false };
      } else if (feishuDomReady()) {
        if (!domSince) domSince = Date.now();
        if (Date.now() - domSince > 2500) return { root: null, data: null, login: false };
      }
      await sleep(200);
    }
    return { root: feishuEditorRoot(), data: feishuClientVars(), login: feishuIsLoginPage() };
  }

  function feishuAttrOn(attrs, key) {
    const v = attrs && attrs[key];
    return v === true || v === "true";
  }

  function feishuDecodeUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  }

  function feishuWrapOp(text, attrs) {
    if (!text) return "";
    const a = attrs || {};
    const inlineCode = feishuAttrOn(a, "inlineCode") || feishuAttrOn(a, "code");
    if (inlineCode) {
      const code = "`" + String(text).replace(/`/g, "'") + "`";
      const link = feishuDecodeUrl(a.link);
      return link && /^https?:\/\//i.test(link) ? `[${code}](${link})` : code;
    }
    let out = escapeMd(text);
    if (feishuAttrOn(a, "bold")) out = `**${out}**`;
    if (feishuAttrOn(a, "italic")) out = `*${out}*`;
    if (feishuAttrOn(a, "strikethrough") || feishuAttrOn(a, "strike")) out = `~~${out}~~`;
    const link = feishuDecodeUrl(a.link);
    if (link && /^https?:\/\//i.test(link)) {
      const label = out.replace(/\s*\n\s*/g, " ").trim();
      if (label) out = `[${label}](${link})`;
    }
    return out;
  }

  function feishuOpsToMd(ops, opts = {}) {
    if (!Array.isArray(ops)) return "";
    let out = "";
    for (const op of ops) {
      if (!op) continue;
      const attrs = op.attributes || {};
      // fixEnter / enter 是飞书给段落末尾补的换行标记，不算正文
      if (feishuAttrOn(attrs, "fixEnter") || feishuAttrOn(attrs, "enter")) continue;
      let text = typeof op.insert === "string" ? op.insert : "";
      if (!text) continue;
      text = feishuClean(text).replace(/\u00a0/g, " ");
      if (!text) continue;
      if (opts.code) {
        out += text;
        continue;
      }
      if (text.includes("\n")) {
        const lines = text.split("\n");
        lines.forEach((line, i) => {
          if (line) out += feishuWrapOp(line, attrs);
          if (i < lines.length - 1) out += "\n";
        });
      } else {
        out += feishuWrapOp(text, attrs);
      }
    }
    return out.replace(/\n+$/, "");
  }

  function feishuTextKeys(map) {
    if (!map || typeof map !== "object") return [];
    return Object.keys(map).sort((a, b) => {
      const na = Number(a);
      const nb = Number(b);
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return String(a).localeCompare(String(b));
    });
  }

  /**
   * window.DATA 里的文本是 EtherPad Changeset 风格：
   *   apool.numToAttrib = { "0": ["author", "u"], "1": ["bold", "true"], "2": ["link", "https%3A..."] }
   *   initialAttributedTexts.attribs = "*0*1+2*0+n"（+ 后面是 base36 长度）
   * 拆成和 PageMain.zoneState.content.ops 一样的 { insert, attributes } 片段，后面共用渲染。
   */
  function feishuApoolOps(textObj) {
    const ops = [];
    if (!textObj) return ops;
    const iat = textObj.initialAttributedTexts || {};
    const textMap = iat.text || {};
    const attrMap = iat.attribs || {};
    const pool = (textObj.apool && textObj.apool.numToAttrib) || {};
    const keys = feishuTextKeys(textMap);
    for (const key of keys) {
      const rawText = String(textMap[key] || "");
      if (!rawText) continue;
      const attrStr = String(attrMap[key] || "");
      const attrFor = (ids) => {
        const out = {};
        for (const id of ids) {
          const pair = pool[id] || pool[String(Number(id))];
          if (Array.isArray(pair) && pair[0] && out[pair[0]] == null) out[pair[0]] = pair[1];
        }
        return out;
      };
      if (!attrStr) {
        ops.push({ insert: rawText, attributes: {} });
        continue;
      }
      let pos = 0;
      let active = [];
      let found = false;
      const re = /((?:\*[\d|,]+)*)\+([0-9a-z]+)/gi;
      let m;
      while ((m = re.exec(attrStr))) {
        found = true;
        if (m[1]) active = m[1].replace(/\*/g, " ").split(/[|,\s]+/).filter(Boolean);
        const len = parseInt(m[2], 36) || 0;
        if (!len) continue;
        const chunk = rawText.slice(pos, pos + len);
        if (chunk) ops.push({ insert: chunk, attributes: attrFor(active) });
        pos += len;
        if (pos >= rawText.length) break;
      }
      if (!found) ops.push({ insert: rawText, attributes: {} });
      else if (pos < rawText.length) ops.push({ insert: rawText.slice(pos), attributes: attrFor(active) });
    }
    return ops;
  }

  function feishuTextObjFor(block) {
    const snap = block && block.snapshot;
    if (!snap) return null;
    if (snap.text && (snap.text.initialAttributedTexts || snap.text.apool)) return snap.text;
    const own = snap.type && snap[snap.type];
    if (own && typeof own === "object" && (own.initialAttributedTexts || own.apool)) return own;
    return null;
  }

  function feishuBlockOps(block) {
    if (block && Array.isArray(block._ops)) return block._ops;
    const ops = block && block.zoneState && block.zoneState.content && block.zoneState.content.ops;
    if (Array.isArray(ops) && ops.length) return ops;
    const textObj = feishuTextObjFor(block);
    return textObj ? feishuApoolOps(textObj) : null;
  }

  function feishuOpsMd(block, opts = {}) {
    return feishuOpsToMd(feishuBlockOps(block) || [], opts);
  }

  function feishuOpsPlainText(ops) {
    if (!Array.isArray(ops)) return "";
    let out = "";
    for (const op of ops) {
      if (!op) continue;
      const attrs = op.attributes || {};
      if (feishuAttrOn(attrs, "fixEnter") || feishuAttrOn(attrs, "enter")) continue;
      if (typeof op.insert === "string") out += feishuClean(op.insert).replace(/\u00a0/g, " ");
    }
    return out.replace(/\n+$/, "");
  }

  function feishuPlainText(block) {
    return feishuOpsPlainText(feishuBlockOps(block) || []);
  }

  function feishuImageUrl(block) {
    const img = (block && block.snapshot && block.snapshot.image) || {};
    const token = img.token || "";
    if (!token) return "";
    // /download/all/ 是原图；/v2/cover/ 带 width/height 会压到 1280 以内
    return `${FEISHU_IMAGE_BASE}${encodeURIComponent(token)}/`;
  }

  function feishuImageAlt(block) {
    const img = (block && block.snapshot && block.snapshot.image) || {};
    const cap = img.caption && img.caption.text;
    const ops = cap ? feishuApoolOps(cap) : [];
    return feishuClean(feishuOpsPlainText(ops)).replace(/[\]\n]/g, " ").replace(/\s+/g, " ").trim();
  }

  function feishuEmoji(snap) {
    if (!snap) return "";
    const id = String(snap.emoji_id || "");
    if (FEISHU_EMOJI[id]) return FEISHU_EMOJI[id];
    const val = String(snap.emoji_value || "");
    if (val) {
      try {
        const parts = val
          .split("-")
          .map((p) => parseInt(p, 16))
          .filter((n) => Number.isFinite(n) && n > 0 && n <= 0x10ffff);
        if (parts.length) return String.fromCodePoint(...parts);
      } catch (e) {
        /* ignore */
      }
    }
    return "";
  }

  function feishuCodeLang(block) {
    const snap = (block && block.snapshot) || {};
    let lang = snap.language || (snap.code && (snap.code.language || (snap.code.style && snap.code.style.language))) || "";
    if (typeof lang === "number") lang = "";
    const low = String(lang || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!low || low === "plaintext" || low === "plain" || low === "text") return "";
    return /^[a-z0-9_+#.-]+$/i.test(low) ? low : "";
  }

  function feishuCodeMd(block) {
    const code = String(feishuOpsMd(block, { code: true }) || "")
      .replace(/\r\n/g, "\n")
      .replace(/\u00a0/g, " ")
      .replace(/\n+$/, "");
    if (!code) return "";
    const runs = code.match(/`+/g) || [];
    const longest = runs.reduce((m, s) => Math.max(m, s.length), 0);
    const fence = "`".repeat(Math.max(3, longest + 1));
    const lang = feishuCodeLang(block);
    return `${fence}${lang}\n${code}\n${fence}`;
  }

  function feishuCellMd(cell, ctx) {
    if (!cell) return "";
    return feishuBlocksToMd(cell.children || [], ctx)
      .replace(/\n+/g, "<br>")
      .replace(/\|/g, "\\|")
      .trim();
  }

  function feishuTableMd(table, ctx = {}) {
    const snap = (table && table.snapshot) || {};
    const rows = Array.isArray(snap.rows_id) ? snap.rows_id : [];
    const cols = Array.isArray(snap.columns_id) ? snap.columns_id : [];
    const cellSet = snap.cell_set || {};
    const byId = ctx.byId || new Map();
    const local = new Map();
    for (const cell of (table && table.children) || []) {
      const id = feishuRecordId(cell);
      if (id) local.set(id, cell);
    }
    if (!rows.length || !cols.length) {
      return ((table && table.children) || []).map((c) => feishuCellMd(c, ctx)).filter(Boolean).join("\n\n");
    }
    const seen = new Set();
    const grid = rows.map((rid) =>
      cols.map((cid) => {
        const entry = cellSet[rid + cid];
        const bid = entry && entry.block_id ? String(entry.block_id) : "";
        // 合并单元格可能在 cell_set 里只出现一次，别重复渲染
        if (!bid || seen.has(bid)) return "";
        seen.add(bid);
        const cell = local.get(bid) || byId.get(bid);
        return feishuCellMd(cell, ctx);
      })
    );
    const width = Math.max(cols.length, ...grid.map((r) => r.length));
    const line = (cells) => `| ${cells.concat(Array(Math.max(0, width - cells.length)).fill("")).join(" | ")} |`;
    const out = [line(grid[0]), `| ${Array(width).fill("---").join(" | ")} |`];
    for (let i = 1; i < grid.length; i += 1) out.push(line(grid[i]));
    return out.join("\n");
  }

  function feishuBlocksToMd(blocks, ctx = {}) {
    const parts = [];
    let ordered = 0;
    const depth = ctx.depth || 0;
    for (const block of blocks || []) {
      if (!block) continue;
      const type = String(block.type || "text");
      if (type !== "ordered") ordered = 0;
      const snap = block.snapshot || {};
      let md = "";
      if (type === "page") {
        continue;
      } else if (type === "text") {
        md = feishuOpsMd(block);
      } else if (/^heading[1-9]$/.test(type)) {
        const lvl = Math.min(6, Number(type.slice(7)) || 1);
        const text = feishuOpsMd(block).replace(/\n+/g, " ").trim();
        if (text) md = `${"#".repeat(lvl)} ${text}`;
      } else if (type === "bullet" || type === "ordered" || type === "todo") {
        const text = feishuOpsMd(block).trim();
        let marker = "- ";
        if (type === "ordered") {
          ordered += 1;
          marker = `${ordered}. `;
        } else if (type === "todo") {
          const done = !!(snap.done || (snap.todo && snap.todo.done) || (block._data && block._data.done));
          marker = `- [${done ? "x" : " "}] `;
        }
        const kids = feishuBlocksToMd(block.children || [], Object.assign({}, ctx, { depth: depth + 1 }));
        const indented = kids ? "\n" + kids.split("\n").map((line) => (line ? "  " + line : "")).join("\n") : "";
        md = (text ? marker + text : marker.trimEnd()) + indented;
      } else if (type === "code") {
        md = feishuCodeMd(block);
      } else if (type === "quote") {
        const inner = feishuOpsMd(block).trim() || feishuBlocksToMd(block.children || [], ctx).trim();
        if (inner) md = inner.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
      } else if (type === "quote_container" || type === "callout") {
        let inner = feishuBlocksToMd(block.children || [], ctx).trim();
        if (type === "callout") {
          const emoji = feishuEmoji(snap);
          if (emoji) inner = inner ? `${emoji}\n\n${inner}` : emoji;
        }
        if (inner) md = inner.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
      } else if (type === "divider") {
        md = "---";
      } else if (type === "image") {
        const url = feishuImageUrl(block);
        if (url) md = `![${feishuImageAlt(block)}](${url})`;
      } else if (type === "table") {
        md = feishuTableMd(block, ctx);
      } else if (type === "grid" || type === "grid_column" || type === "view") {
        md = feishuBlocksToMd(block.children || [], ctx);
      } else if (type === "file") {
        const info = snap.file || (block._data && block._data.file) || {};
        const name = feishuClean(info.name || "").trim();
        if (name) md = `> 📎 ${escapeMd(name)}`;
      } else if (type === "iframe") {
        const comp = (snap.iframe && snap.iframe.component) || (block._data && block._data.iframe && block._data.iframe.component) || {};
        let url = String(comp.url || "");
        if (!url && comp.original_text) {
          try {
            url = decodeURIComponent(comp.original_text);
          } catch (e) {
            url = comp.original_text;
          }
        }
        if (url) md = `> 🔗 ${url}`;
      } else if (type === "sheet" || type === "bitable" || type === "base_refer") {
        md = "> 📊 嵌入的表格";
      } else if (type === "isv" || type === "chat_card" || type === "table_cell") {
        md = "";
      } else {
        md = feishuOpsMd(block) || feishuBlocksToMd(block.children || [], ctx);
      }
      if (md && md.trim()) parts.push(md.trim());
    }
    return parts.join("\n\n");
  }

  function feishuDomTitle() {
    let title = feishuClean(document.title, true)
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\s*[-–]\s*(飞书云文档|Feishu Docs|Lark Docs)\s*$/i, "")
      .trim();
    if (/^(飞书云文档|Feishu Docs|Lark Docs)$/i.test(title)) title = "";
    if (title) return title;
    const raw = textOf(".note-title__input, .page-block-content");
    return feishuClean(raw, true).replace(/\s+/g, " ").trim();
  }

  /** 公开文档的 window.DATA 里常常没有 editor_map，从「某某的云文档」取作者名 */
  function feishuDomAuthor() {
    for (const el of $$("span, div")) {
      if (el.children.length) continue;
      const text = feishuClean(el.textContent || "", true).replace(/\s+/g, " ").trim();
      const m = text.match(/^([^\s]{1,40})的云文档$/);
      if (m && m[1]) return m[1];
    }
    return "";
  }

  function feishuUserName(user) {
    if (!user) return "";
    const dn = user.display_name || {};
    const i18n = dn.i18n_value || user.i18n_value || {};
    const raw = i18n.zh_cn || i18n.en_us || dn.value || user.name || user.en_name || "";
    return feishuClean(raw, true).replace(/\s+/g, " ").trim();
  }

  function feishuDocMeta(root, data) {
    const dm = (typeof window !== "undefined" && window.DATA && window.DATA.meta) || {};
    const metaMap = (data && data.meta_map) || {};
    const rootId =
      (root && feishuRecordId(root)) ||
      (data && data.id) ||
      (data && Array.isArray(data.block_sequence) && data.block_sequence[0]) ||
      Object.keys(metaMap)[0] ||
      "";
    const mm = metaMap[rootId] || Object.values(metaMap)[0] || {};
    let title = feishuClean(dm.title || mm.title || "", true).replace(/\s+/g, " ").trim();
    if (!title && root) title = feishuClean(feishuPlainText(root), true).replace(/\s+/g, " ").trim();
    if (!title) title = feishuDomTitle();
    const users = (data && data.editor_map) || {};
    const uid = mm.owner_id || mm.creator_id || mm.editor_id || (root && root.snapshot && root.snapshot.author) || "";
    const user = users[uid] || Object.values(users)[0] || null;
    let author = feishuUserName(user);
    if (!author) {
      author = feishuClean(textOf(".docs-info-avatar-name-text, .docs-info-avatar-name, .doc-creator, .creator-name, .wiki-creator-name"), true)
        .replace(/\s+/g, " ")
        .trim();
    }
    if (!author) author = feishuDomAuthor();
    const publishedAt = mm.create_time || mm.edit_time || "";
    return { title, author, authorUrl: "", publishedAt };
  }

  /** 旧版公开 wiki（EtherPad DOM）或块树 / DATA 都读不到时的兜底 */
  function feishuDomMd() {
    const inner = $("#innerdocbody");
    const docRoot = $(".docx-editor .page-block-children") || $(".page-main .page-block-children");
    if (inner && !docRoot) {
      const parts = [];
      for (const el of [...inner.children]) {
        const cls = String(el.className || "");
        if (/adit-virtual-scroll-placeholder/.test(cls)) continue;
        // 克隆一份去掉头像、小图标，别把评论区头像当成正文配图
        const clone = el.cloneNode(true);
        const origImgs = [...el.querySelectorAll("img")];
        const cloneImgs = [...clone.querySelectorAll("img")];
        cloneImgs.forEach((img, i) => {
          const orig = origImgs[i];
          const src = imageSrc(orig || img);
          const width = orig ? Number(orig.naturalWidth || orig.getAttribute("width") || orig.width) || 0 : 0;
          if (isJunkImage(src, width)) img.remove();
        });
        const h = cls.match(/\br-heading\s+heading-h([1-9])\b/);
        if (h) {
          const text = inlineMd(clone).replace(/[\u200b\u200c\u200e\u200f\u2060\ufeff]/g, "").replace(/\s+/g, " ").trim();
          if (text) parts.push("#".repeat(Math.min(6, Number(h[1]))) + " " + text);
          continue;
        }
        const md = inlineMd(clone).replace(/[\u200b\u200c\u200e\u200f\u2060\ufeff]/g, "").trim();
        if (md) parts.push(md);
      }
      return cleanMarkdown(parts.join("\n\n"));
    }
    const root = docRoot || $(".page-main") || $(".docx-editor");
    if (!root) return "";
    return cleanMarkdown(blockMd(root));
  }

  function feishuLooksLoggedOut() {
    if (feishuIsLoginPage()) return true;
    if ($("input[type='password']")) return true;
    if (feishuEditorRoot() || feishuClientVars()) return false;
    const text = document.body ? document.body.innerText || "" : "";
    return /登录后|请登录|Log In or Sign Up|Sign in to continue/i.test(text);
  }

  function feishuBlockMapNodes(blockMap) {
    const nodes = new Map();
    for (const [id, entry] of Object.entries(blockMap || {})) {
      const data = entry && entry.data;
      if (!data) continue;
      let ops = null;
      if (data.text && (data.text.initialAttributedTexts || data.text.apool)) ops = feishuApoolOps(data.text);
      else if (data[data.type] && (data[data.type].initialAttributedTexts || data[data.type].apool)) ops = feishuApoolOps(data[data.type]);
      nodes.set(id, {
        type: data.type || "text",
        snapshot: Object.assign({}, data, { block_id: id }),
        _ops: ops,
        _data: data,
        _childIds: Array.isArray(data.children) ? data.children.slice() : [],
        children: []
      });
    }
    for (const node of nodes.values()) {
      node.children = node._childIds.map((cid) => nodes.get(cid)).filter(Boolean);
    }
    return nodes;
  }

  /** 首屏 block_map 只有第一个 slice；后续分片用页面同源接口补拉（失败就用已有内容） */
  async function feishuLoadAllBlocks(data, rootId) {
    const all = Object.assign({}, (data && data.block_map) || {});
    if (!data) return all;
    const nextCursors = (d) =>
      Array.isArray(d && d.next_cursors) && d.next_cursors.length ? d.next_cursors.slice() : d && d.cursor ? [d.cursor] : [];
    let cursors = nextCursors(data);
    let hasMore = !!data.has_more && cursors.length > 0;
    const docId = data.id || rootId || "";
    if (!docId) return all;
    const seenCursors = new Set();
    for (let i = 0; i < 20 && hasMore && cursors.length; i += 1) {
      const cur = cursors[0];
      if (!cur || seenCursors.has(cur)) break;
      seenCursors.add(cur);
      let payload = null;
      try {
        const url = `/space/api/docx/pages/client_vars?id=${encodeURIComponent(docId)}&mode=7&limit=500&cursor=${encodeURIComponent(cur)}`;
        const res = await fetch(url, { credentials: "include" });
        if (!res.ok) break;
        payload = await res.json();
      } catch (e) {
        break;
      }
      const d = payload && payload.data;
      if (!d || !d.block_map || !Object.keys(d.block_map).length) break;
      Object.assign(all, d.block_map);
      for (const [id, entry] of Object.entries(d.block_map)) {
        const pd = entry && entry.data && entry.data.parent_id;
        if (!pd) continue;
        let parent = all[pd];
        if (parent && parent.data) {
          const ch = Array.isArray(parent.data.children) ? parent.data.children : [];
          if (!ch.includes(id)) {
            all[pd] = Object.assign({}, parent, {
              data: Object.assign({}, parent.data, { children: ch.concat(id) })
            });
          }
        } else if (all[rootId] && all[rootId].data && id !== rootId) {
          // 中间层块没下发时挂到根上，内容不丢
          const rootEntry = all[rootId];
          const ch = Array.isArray(rootEntry.data.children) ? rootEntry.data.children : [];
          if (!ch.includes(id)) {
            all[rootId] = Object.assign({}, rootEntry, {
              data: Object.assign({}, rootEntry.data, { children: ch.concat(id) })
            });
          }
        }
      }
      cursors = nextCursors(d);
      hasMore = !!d.has_more && cursors.length > 0;
    }
    return all;
  }

  async function collectFeishu() {
    if (feishuIsLoginPage()) return { kind: "article", loggedOut: true, title: "", text: "", markdown: "", videos: [] };
    const ready = await feishuWaitReady();
    if (ready.login || feishuIsLoginPage()) {
      return { kind: "article", loggedOut: true, title: "", text: "", markdown: "", videos: [] };
    }
    const data = ready.data || null;
    let root = ready.root || null;
    let nodes = null;
    if (!root && data) {
      const rootId = data.id || (Array.isArray(data.block_sequence) ? data.block_sequence[0] : "") || "";
      const all = await feishuLoadAllBlocks(data, rootId);
      nodes = feishuBlockMapNodes(all);
      root = nodes.get(rootId) || null;
    }
    const metaInfo = feishuDocMeta(root, data);
    let markdown = "";
    let blocksCount = 0;
    if (root) {
      const ctx = { byId: nodes || new Map() };
      if (!nodes) {
        (function index(node) {
          if (!node) return;
          const rid = feishuRecordId(node);
          if (rid) ctx.byId.set(rid, node);
          (node.children || []).forEach(index);
        })(root);
      }
      markdown = feishuBlocksToMd(root.children || [], ctx);
      blocksCount = feishuCountTree(root);
    } else {
      markdown = feishuDomMd();
    }
    markdown = cleanMarkdown(markdown);
    const text = textFromMarkdown(markdown);
    if (!markdown && !text) {
      return {
        kind: "article",
        title: metaInfo.title,
        author: metaInfo.author,
        authorUrl: metaInfo.authorUrl,
        publishedAt: metaInfo.publishedAt,
        text: "",
        markdown: "",
        videos: [],
        loggedOut: feishuLooksLoggedOut()
      };
    }
    return {
      kind: "article",
      title: metaInfo.title || shortTitle(text, 60),
      author: metaInfo.author,
      authorUrl: metaInfo.authorUrl,
      publishedAt: metaInfo.publishedAt,
      text,
      markdown,
      videos: [],
      extras: blocksCount ? { blocks: blocksCount } : {}
    };
  }

  /* ------------------------------------------------------------------ */
  /* 豆瓣                                                                */
  /* ------------------------------------------------------------------ */

  async function collectDouban() {
    await waitFor(() => $("#link-report") || $(".review-content") || $(".note") || $(".status-item"), 12000);
    const path = location.pathname;
    let title = "";
    let body = null;
    let author = "";
    let authorUrl = "";
    let publishedAt = "";
    let extra = {};
    if (/\/review\/\d+/.test(path)) {
      title = textOf('h1 span[property="v:summary"]') || textOf(".article h1") || textOf("h1");
      body = $(".review-content");
      const who = $('.main-hd a[href*="/people/"]') || $('header a[href*="/people/"]');
      author = textOf('span[property="v:reviewer"]') || (who ? textOf(who) : "");
      authorUrl = who ? abs(who.getAttribute("href")) : "";
      publishedAt = textOf(".main-meta") || textOf('span[property="v:dtreviewed"]');
      const subject = $(".subject-title a") || $(".main-hd a[href*='/subject/']:not([href*='/people/'])");
      if (subject) extra = { subject: textOf(subject).replace(/^[>\s]+/, ""), subjectUrl: abs(subject.getAttribute("href")) };
    } else if (/\/status\/\d+/.test(path)) {
      body = $(".status-item .status-saying") || $(".status-item .text") || $(".status-item");
      const who = $('.status-item .hd a[href*="/people/"]') || $('.status-item a.lnk-people');
      author = who ? textOf(who) : "";
      authorUrl = who ? abs(who.getAttribute("href")) : "";
      publishedAt = textOf(".status-item .created_at") || textOf(".status-item .pubtime");
    } else {
      title = textOf(".note-header h1") || textOf("h1");
      body = $("#link-report .note") || $(".note-container .note") || $(".note");
      const who = $(".note-header .note-author") || $('.note-header a[href*="/people/"]');
      author = who ? textOf(who) : "";
      authorUrl = who && who.getAttribute("href") ? abs(who.getAttribute("href")) : "";
      publishedAt = textOf(".note-header .pub-date");
    }
    // 「2026-12-06 15:25:48 已编辑 上海」这类只留时间
    publishedAt = (String(publishedAt).match(/\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?/) || [""])[0];
    const markdown = body ? cleanMarkdown(blockMd(body)) : "";
    const pics = /\/status\//.test(path) ? $$(".status-item .attachments-saying img, .status-item .pics-wrapper img").map((img) => ({ url: dyUrl(imageSrc(img).replace(/\/view\/status\/(m|s|median)\//, "/view/status/l/")) })) : [];
    const text = textFromMarkdown(markdown);
    return {
      kind: pics.length ? "gallery" : "article",
      title: title || shortTitle(text),
      author,
      authorUrl,
      publishedAt,
      text,
      markdown: cleanMarkdown([markdown, imagesToMarkdown(uniqImages(pics).filter((p) => !markdown.includes(p.url)))].filter(Boolean).join("\n\n")),
      videos: [],
      extras: extra,
      loggedOut: !markdown && looksLoggedOut(".account-form, #account, .login-wrap")
    };
  }

  /* ------------------------------------------------------------------ */
  /* Threads                                                             */
  /* ------------------------------------------------------------------ */

  function thCode(url) {
    const m = String(url || "").match(/^https?:\/\/(?:www\.)?threads\.(?:com|net)\/(?:@[\w.]+\/post|t)\/([\w-]+)(?:\/media)?\/?(?:[?#]|$)/i);
    return m ? m[1] : "";
  }

  function thBest(list) {
    const arr = (Array.isArray(list) ? list : []).filter((c) => c && c.url);
    arr.sort((a, b) => (b.width || 0) - (a.width || 0));
    return arr[0] ? dyUrl(arr[0].url) : "";
  }

  // 详情 JSON 有时只有配文。只接受明确指向目标帖 /media 的图片，不能整页抓推荐和头像。
  function threadsMediaImages(code) {
    const images = new Map();
    for (const link of $$('a[href*="/media"]')) {
      if (thCode(link.href) !== code || !/\/media\/?$/.test(link.pathname) || link.closest("aside, blockquote")) continue;
      for (const img of $$("img", link)) {
        const url = imageSrc(img);
        if (!/(^|\.)(fbcdn\.net|cdninstagram\.com)$/i.test(hostOf(url)) || isJunkImage(url, img.naturalWidth)) continue;
        images.set(url.split("?")[0], { url });
      }
    }
    return [...images.values()];
  }

  async function collectThreads(url) {
    const code = thCode(url);
    const loginPage = () => /^\/(?:login|accounts\/login|challenge|checkpoint)(?:\/|$)/.test(location.pathname) ||
      !!$('input[type="password"], [role="dialog"] a[href*="/login"]');
    const atPost = () => code && thCode(location.href) === code;
    const find = () => bestPostMedia($$('script[type="application/json"]'), code);
    const post = await waitFor(() => loginPage() || !atPost() || find(), 15000);
    if (loginPage()) return { loggedOut: true };
    if (!atPost()) throw new Error("没有打开目标 Threads 帖子，可能已删除或不可见");
    if (post) {
      const text = String((post.caption && post.caption.text) || "").trim();
      const media = Array.isArray(post.carousel_media) && post.carousel_media.length ? post.carousel_media : [post];
      const images = [];
      const videos = [];
      for (const m of media) {
        const v = m.video_versions && m.video_versions.length ? thBest(m.video_versions) : "";
        const img = thBest(m.image_versions2 && m.image_versions2.candidates);
        if (v) videos.push({ url: v, kind: "video", poster: img });
        else if (img) images.push({ url: img, w: m.original_width, h: m.original_height });
      }
      if (!videos.length) {
        const visible = threadsMediaImages(code);
        if (visible.length > images.length) images.splice(0, images.length, ...visible);
      }
      const user = post.user || {};
      return {
        kind: videos.length ? "video" : images.length ? "gallery" : "article",
        permalink: user.username ? `https://${location.host}/@${user.username}/post/${code}` : "",
        title: shortTitle(text, 60),
        author: user.full_name || user.username || "",
        authorUrl: user.username ? `https://${location.host}/@${user.username}` : "",
        publishedAt: post.taken_at ? new Date(post.taken_at * 1000).toISOString() : "",
        text,
        markdown: cleanMarkdown([escapeLeadingHash(text), imagesToMarkdown(images)].filter(Boolean).join("\n\n")),
        videos,
        extras: { likes: !post.like_and_view_counts_disabled && Number.isInteger(post.like_count) ? post.like_count : -1,
          expectedImages: Math.max(post.carousel_media?.length || 0, Number(post.carousel_media_count) || 0, post.image_versions2 ? 1 : 0) }
      };
    }
    // 找不到目标帖的 JSON 时，只有能确认属于这条帖子的分享摘要才可用。
    const canonical = meta("og:url") || $('link[rel="canonical"]')?.href;
    if (thCode(abs(canonical)) !== code) throw new Error("没有读到目标 Threads 帖子的内容");
    const text = meta("og:description") || meta("description");
    const img = dyUrl(meta("og:image"));
    return {
      kind: img ? "gallery" : "article",
      title: shortTitle(text, 60) || meta("og:title"),
      author: (meta("og:title").match(/^(.*?)\s*\(@/) || [])[1] || "",
      authorUrl: "",
      publishedAt: "",
      text,
      markdown: cleanMarkdown([escapeLeadingHash(text), img ? `![](${img})` : ""].filter(Boolean).join("\n\n")),
      videos: [],
      loggedOut: !text
    };
  }

  /* ------------------------------------------------------------------ */
  /* Pinterest                                                           */
  /* ------------------------------------------------------------------ */

  function pinId(url) {
    const m = String(url || "").match(/^https?:\/\/(?:[\w-]+\.)*pinterest\.com\/pin\/(?:[^/?#]*--)?(\d+)\/?(?:[?#]|$)/i);
    return m ? m[1] : "";
  }

  /** 缩略图地址 /236x/ /474x/ /736x/ 换成 /originals/ 就是原图（下载时原图拿不到会退回原地址） */
  function pinOriginal(u) {
    return dyUrl(String(u || "").replace(/\/(?:\d+x\d*|\d+x)\//, "/originals/"));
  }

  function pinVideo(videos) {
    const list = videos && (videos.video_list || videos.videoList);
    if (!list) return "";
    const order = ["V_1080P", "v1080P", "V_720P", "v720P", "V_EXP7", "vEXP7", "V_480P", "v480P"];
    for (const k of order) if (list[k] && list[k].url && /\.mp4/i.test(list[k].url)) return dyUrl(list[k].url);
    const any = Object.values(list).find((v) => v && v.url && /\.mp4/i.test(v.url));
    return any ? dyUrl(any.url) : "";
  }

  /**
   * Pinterest 的作品数据有两处：老版本在 <script type="application/json">（__PWS_DATA__ 等），
   * 新版本在 window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__("<查询>", {data...}) 这样的脚本里。
   */
  function pinDataRoots() {
    const roots = jsonScripts('script[type="application/json"]');
    const PREFIX = "window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__(";
    for (const el of document.scripts) {
      const t = el.textContent || "";
      if (!t.startsWith(PREFIX)) continue;
      const body = t.slice(t.indexOf('",') + 2, t.lastIndexOf(")"));
      try {
        roots.push(JSON.parse(body));
      } catch (e) {
        /* ignore */
      }
    }
    return roots;
  }

  /** 一张图的原图地址：images_orig / images.orig / imageSpec_orig，都没有就用 736 宽的图猜原图 */
  function pinImageOf(o) {
    if (!o || typeof o !== "object") return "";
    const orig = o.images_orig || (o.images && o.images.orig) || o.imageSpec_orig;
    if (orig && orig.url) return dyUrl(orig.url);
    const big = o.images_736x || (o.images && o.images["736x"]) || o.imageSpec_736x;
    if (big && big.url) return pinOriginal(big.url);
    return o.imageLargeUrl ? dyUrl(o.imageLargeUrl) : "";
  }

  async function collectPinterest(url) {
    // pin.it 短链要等页面跳转后才有作品编号。
    const id = pinId(hostOf(url) === "pin.it" ? location.href : url);
    const loginPage = () => /^\/(?:login|signup|challenge|checkpoint)(?:\/|$)/.test(location.pathname) ||
      !!$('input[type="password"], [data-test-id="login-modal"], [data-test-id="signup-modal"], [role="dialog"][data-test-id="giftWrap"]');
    const atPin = () => id && pinId(location.href) === id;
    const isPin = (o) =>
      String(o.entityId || o.id || "") === id &&
      !!(o.images_orig || o.images || o.imageSpec_orig || o.images_736x || o.imageSpec_736x || o.imageLargeUrl ||
        o.videos || o.storyPinData || o.story_pin_data || o.carouselData || o.carousel_data);
    const find = () => {
      for (const root of pinDataRoots()) {
        const hit = deepFind(root, isPin, 30);
        if (hit) return hit;
      }
      return null;
    };
    const pin = await waitFor(() => loginPage() || !atPin() || find(), 12000);
    if (loginPage()) return { loggedOut: true };
    if (!atPin()) throw new Error("没有打开目标 Pinterest 作品，可能已删除或不可见");
    const images = [];
    const videos = [];
    let text = "";
    let title = "";
    let author = "";
    let handle = "";
    if (pin) {
      title = String(pin.title || pin.gridTitle || pin.grid_title || pin.seoTitle || "").trim();
      text = String(pin.description || pin.closeupUnifiedDescription || pin.closeup_unified_description || "").trim();
      const pinner = pin.originPinner || pin.origin_pinner || pin.pinner || {};
      const attribution = pin.closeupAttribution || pin.closeup_attribution || {};
      author = attribution.fullName || attribution.full_name || pinner.fullName || pinner.full_name || pinner.username || "";
      handle = pinner.username || "";
      const cover = pinImageOf(pin);
      const video = pinVideo(pin.videos);
      // 想法 Pin（多页）：每页的图片 / 视频
      const story = pin.storyPinData || pin.story_pin_data;
      for (const page of (story && story.pages) || []) {
        for (const b of page.blocks || []) {
          const bi = b.image && b.image.images && (b.image.images.originals || b.image.images["736x"]);
          if (bi && bi.url) images.push({ url: pinOriginal(bi.url) });
          const bv = b.video && pinVideo(b.video);
          if (bv) videos.push({ url: bv, kind: "video", poster: cover });
        }
      }
      // 轮播 Pin：每一格一张图
      const slots = (pin.carouselData && (pin.carouselData.carouselSlots || pin.carouselData.carousel_slots)) || (pin.carousel_data && pin.carousel_data.carousel_slots) || [];
      for (const slot of slots) {
        const u = pinImageOf(slot);
        if (u) images.push({ url: u });
      }
      if (video) videos.push({ url: video, kind: "video", poster: cover });
      else if (!images.length && cover) images.push({ url: cover });
    } else {
      const canonical = meta("og:url") || $('link[rel="canonical"]')?.href;
      if (pinId(abs(canonical)) !== id) throw new Error("没有读到目标 Pinterest 作品的内容");
      title = meta("og:title");
      const img = meta("og:image");
      if (img && !/default_open_graph/.test(img)) images.push({ url: pinOriginal(img) });
    }
    if (!images.length && !videos.length) throw new Error("没有读到这条 Pinterest 作品的图片或视频");
    // 没写描述的 Pin，平台会给一句「Discover (and save!) your own Pins」之类的套话，不要
    if (/Discover \(and save!\)/i.test(text)) text = "";
    const body = text;
    const likes = pin?.likeCount ?? pin?.like_count;
    return {
      kind: videos.length ? "video" : "gallery",
      permalink: id ? `https://www.pinterest.com/pin/${id}/` : "",
      title: title || shortTitle(text, 60),
      author,
      authorUrl: handle ? `https://www.pinterest.com/${handle}/` : "",
      publishedAt: pin && (pin.createdAt || pin.created_at) ? new Date(pin.createdAt || pin.created_at).toISOString() : "",
      text: body || title,
      markdown: cleanMarkdown([escapeLeadingHash(body), imagesToMarkdown(uniqImages(images))].filter(Boolean).join("\n\n")),
      videos,
      extras: { ...(pin?.link ? { link: pin.link } : {}), likes: Number.isInteger(likes) ? likes : -1 }
    };
  }

  /* @dev-only：YouTube 下载，商店版打包时整段删掉（store/edition.mjs） */
  /* ------------------------------------------------------------------ */
  /* YouTube                                                             */
  /* ------------------------------------------------------------------ */

  function ytId(url) {
    const u = new URL(String(url || location.href), location.href);
    if (/youtu\.be$/i.test(u.hostname)) return u.pathname.slice(1).split("/")[0];
    const m = u.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,})/);
    return m ? m[1] : u.searchParams.get("v") || "";
  }

  /** 从 HTML 里取出 ytInitialPlayerResponse 那一大段 JSON（按括号配对截取） */
  function ytPlayerFromHtml(html) {
    const i = html.indexOf("ytInitialPlayerResponse = ");
    if (i < 0) return null;
    const start = html.indexOf("{", i);
    let depth = 0;
    let inStr = false;
    for (let j = start; j < html.length; j++) {
      const c = html[j];
      if (inStr) {
        if (c === "\\") j++;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          return JSON.parse(html.slice(start, j + 1));
        } catch (e) {
          return null;
        }
      }
    }
    return null;
  }

  async function ytPlayer(id) {
    try {
      const p = window.ytInitialPlayerResponse;
      if (p && p.videoDetails && p.videoDetails.videoId === id) return p;
    } catch (e) {
      /* ignore */
    }
    // 站内点到别的视频后，全局变量还是第一个视频的：重新拉一次这个视频的页面
    try {
      const res = await fetch(`/watch?v=${encodeURIComponent(id)}`, { credentials: "include" });
      const p = ytPlayerFromHtml(await res.text());
      if (p && p.videoDetails && p.videoDetails.videoId === id) return p;
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  /** 字幕：优先中文，其次英文，再其次第一条；YouTube 不给就算了 */
  async function ytTranscript(player) {
    const tracks = (player.captions && player.captions.playerCaptionsTracklistRenderer && player.captions.playerCaptionsTracklistRenderer.captionTracks) || [];
    if (!tracks.length) return "";
    const pick =
      tracks.find((t) => /^zh(-Hans|-CN)?$/i.test(t.languageCode) && t.kind !== "asr") ||
      tracks.find((t) => /^zh/i.test(t.languageCode)) ||
      tracks.find((t) => /^en/i.test(t.languageCode) && t.kind !== "asr") ||
      tracks.find((t) => /^en/i.test(t.languageCode)) ||
      tracks[0];
    try {
      const res = await fetch(`${pick.baseUrl}&fmt=json3`, { credentials: "include" });
      const json = await res.json();
      const lines = (json.events || [])
        .map((ev) => (ev.segs || []).map((s) => s.utf8 || "").join("").trim())
        .filter((l) => l && l !== "\n");
      return lines.join("\n").slice(0, 20000);
    } catch (e) {
      return "";
    }
  }

  /**
   * 下载地址：用 YouTube 的 Android VR 客户端身份请求播放信息。网页版的地址要解密、还要令牌，
   * 这个客户端直接给能下载的地址。不带 Cookie（以游客身份），会员专享 / 年龄限制的视频拿不到。
   */
  async function ytStreams(id) {
    const version = "1.62.27";
    try {
      const res = await fetch("/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json", "X-YouTube-Client-Name": "28", "X-YouTube-Client-Version": version },
        body: JSON.stringify({
          context: {
            client: {
              clientName: "ANDROID_VR",
              clientVersion: version,
              deviceMake: "Oculus",
              deviceModel: "Quest 3",
              androidSdkVersion: 32,
              osName: "Android",
              osVersion: "12L",
              hl: "en",
              gl: "US"
            }
          },
          videoId: id,
          contentCheckOk: true,
          racyCheckOk: true
        })
      });
      const json = await res.json();
      const ok = json && json.playabilityStatus && json.playabilityStatus.status === "OK";
      return ok ? json.streamingData || null : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * 挑画质：2GB 以内最清楚的 H.264 画面（最高 1080p）+ 最好的 AAC 声音，下载后在本地合成；
   * 放不下就用画面声音本来在一起的 360p；还放不下就只存链接。
   */
  function ytPickStreams(sd, lengthSeconds) {
    // 给合成后的 mp4 留少量容器开销，仍与素材库的 2GB 上限一致。
    const LIMIT = MAX_VIDEO_BYTES - 2 * 1024 * 1024;
    const adaptive = (sd.adaptiveFormats || []).filter((f) => f && f.url);
    const size = (f) => Number(f.contentLength) || Math.round(((Number(f.approxDurationMs) || lengthSeconds * 1000) * (Number(f.bitrate) || 0)) / 8000);
    const videos = adaptive
      .filter((f) => /^video\/mp4/.test(f.mimeType) && /avc1/.test(f.mimeType) && (Number(f.height) || 0) <= 1080)
      .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0) || (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    const audio = adaptive
      .filter((f) => /^audio\/mp4/.test(f.mimeType))
      .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
    const muxed = (sd.formats || []).filter((f) => f && f.url && /^video\/mp4/.test(f.mimeType)).sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0))[0];
    const small = muxed && size(muxed) <= LIMIT ? muxed : null;
    if (audio && Number(audio.contentLength)) {
      for (const v of videos) {
        if (!Number(v.contentLength)) continue;
        if (Number(v.contentLength) + Number(audio.contentLength) > LIMIT) continue;
        return {
          url: small ? small.url : "",
          parts: { video: { url: v.url, size: Number(v.contentLength) }, audio: { url: audio.url, size: Number(audio.contentLength) } },
          quality: v.qualityLabel || `${v.height}p`
        };
      }
    }
    if (small) return { url: small.url, parts: null, quality: small.qualityLabel || "360p" };
    const smallest = videos[videos.length - 1];
    const mb = Math.round((smallest && audio ? size(smallest) + size(audio) : muxed ? size(muxed) : 0) / 1048576);
    return { url: "", parts: null, quality: "", tooBig: mb };
  }

  async function collectYoutube(url) {
    const id = ytId(url) || ytId(location.href);
    await waitFor(() => window.ytInitialPlayerResponse || $("ytd-watch-flexy") || $("ytd-reel-video-renderer"), 12000);
    const player = id ? await ytPlayer(id) : null;
    if (!player) {
      return { kind: "video", title: meta("og:title") || document.title.replace(/\s*-\s*YouTube$/, ""), text: meta("og:description"), markdown: meta("og:description"), videos: [] };
    }
    const d = player.videoDetails || {};
    const mf = (player.microformat && player.microformat.playerMicroformatRenderer) || {};
    const desc = String(d.shortDescription || "").trim();
    const thumbs = ((d.thumbnail && d.thumbnail.thumbnails) || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0));
    const poster = thumbs[0] ? dyUrl(thumbs[0].url.split("?")[0]) : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
    const transcript = await ytTranscript(player);
    const isShort = /\/shorts\//.test(location.pathname + String(url || ""));
    const pageUrl = isShort ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`;
    const lengthSeconds = Number(d.lengthSeconds || 0) || 0;
    const sd = d.isLive ? null : await ytStreams(id);
    const pick = sd ? ytPickStreams(sd, lengthSeconds) : null;
    let videoNote = "";
    if (d.isLive) videoNote = "直播不下载，只存了封面、简介和原链接";
    else if (!pick) videoNote = "YouTube 没给这个视频的下载地址（可能是会员专享、有年龄限制或地区限制），只存了封面、简介和原链接";
    else if (pick.tooBig) videoNote = `视频太长（最低画质也约 ${pick.tooBig}MB，超过 ${Math.round(MAX_VIDEO_BYTES / 1048576)}MB），只存了封面、简介和原链接`;
    return {
      kind: "video",
      permalink: pageUrl,
      title: String(d.title || "").trim(),
      author: String(d.author || "").trim(),
      authorUrl: mf.ownerProfileUrl || (d.channelId ? `https://www.youtube.com/channel/${d.channelId}` : ""),
      publishedAt: mf.publishDate || mf.uploadDate || "",
      text: desc,
      markdown: cleanMarkdown([escapeLeadingHash(desc), transcript ? `## 字幕\n\n${transcript}` : ""].filter(Boolean).join("\n\n")),
      videos: [
        {
          url: pick ? pick.url : "",
          parts: pick ? pick.parts : null,
          pageUrl,
          duration: lengthSeconds,
          kind: "video",
          poster,
          note: videoNote
        }
      ],
      extras: { videoId: id, views: Number(d.viewCount || 0) || 0, lengthSeconds, quality: (pick && pick.quality) || "", hasTranscript: !!transcript }
    };
  }
  /* @end-dev-only */

  /* ------------------------------------------------------------------ */
  /* Bluesky                                                             */
  /* ------------------------------------------------------------------ */

  const BSKY_API = "https://public.api.bsky.app/xrpc";

  async function collectBluesky(url) {
    const m = String(url || location.href).match(/\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)/);
    if (!m) return { kind: "article", title: "", text: "", markdown: "", videos: [] };
    let actor = decodeURIComponent(m[1]);
    const rkey = m[2];
    if (!actor.startsWith("did:")) {
      const r = await getJson(`${BSKY_API}/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`, { credentials: "omit" });
      if (r && r.did) actor = r.did;
    }
    const uri = `at://${actor}/app.bsky.feed.post/${rkey}`;
    const res = await getJson(`${BSKY_API}/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=0&parentHeight=0`, { credentials: "omit" });
    const post = res && res.thread && res.thread.post;
    if (!post) {
      const text = meta("og:description") || meta("description");
      return { kind: "article", title: shortTitle(text, 60), author: meta("og:title"), text, markdown: escapeLeadingHash(text), videos: [] };
    }
    const rec = post.record || {};
    let text = String(rec.text || "").trim();
    const images = [];
    const videos = [];
    const handleEmbed = (e) => {
      if (!e) return;
      const t = e.$type || "";
      if (/images#view/.test(t)) (e.images || []).forEach((img) => images.push({ url: img.fullsize || img.thumb, alt: img.alt || "" }));
      else if (/video#view/.test(t)) videos.push({ url: "", kind: "video", poster: e.thumbnail || "", note: "Bluesky 的视频是分段播放的，只存了封面和原链接" });
      else if (/external#view/.test(t) && e.external && e.external.uri && !text.includes(e.external.uri)) {
        text += `\n\n[${e.external.title || e.external.uri}](${e.external.uri})`;
      } else if (/recordWithMedia#view/.test(t)) handleEmbed(e.media);
    };
    handleEmbed(post.embed);
    const author = post.author || {};
    return {
      kind: videos.length ? "video" : images.length ? "gallery" : "article",
      permalink: `https://bsky.app/profile/${author.handle || actor}/post/${rkey}`,
      title: shortTitle(rec.text, 60),
      author: author.displayName || author.handle || "",
      authorUrl: author.handle ? `https://bsky.app/profile/${author.handle}` : "",
      publishedAt: rec.createdAt || "",
      text: rec.text || "",
      markdown: cleanMarkdown([escapeLeadingHash(text), images.map((img) => `![${String(img.alt).replace(/[\]\n]/g, " ")}](${img.url})`).join("\n\n")].filter(Boolean).join("\n\n")),
      videos,
      extras: { likes: Number(post.likeCount || 0) || 0, reposts: Number(post.repostCount || 0) || 0, replies: Number(post.replyCount || 0) || 0 }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 收尾                                                                */
  /* ------------------------------------------------------------------ */

  function normalize(data, platform, url) {
    const markdown = cleanMarkdown(data.markdown || "");
    let images = mdImages(markdown);
    if (!images.length && data.extras && Array.isArray(data.extras.images)) {
      images = data.extras.images.filter((img) => img && img.url);
    }
    // 图文类：markdown 里只有图，正文从 text 补
    const text = String(data.text || textFromMarkdown(markdown)).trim();

    // 没有配文的 Reels 也可以只有视频。
    const videos = (data.videos || []).filter((v) => v && (v.url || v.poster));
    if (!markdown && !text && !images.length && !videos.some((v) => v.url)) {
      return {
        ok: false,
        platform,
        needLogin: !!data.loggedOut,
        error: data.loggedOut
          ? "这个平台上没有读到内容，可能需要在浏览器里先登录"
          : "没有在这个页面里读到正文"
      };
    }

    const imagesOut = images.map((img, i) => ({
      url: img.url,
      alt: img.alt || "",
      order: i
    }));

    return {
      ok: true,
      platform,
      kind: data.kind || "article",
      // permalink：同一条作品有好几种地址（抖音的弹窗 ?modal_id= 和 /video/），统一成一个，素材库按它去重
      url: abs(data.permalink) || url.split("#")[0],
      canonicalUrl: abs(data.permalink) || abs(data.canonicalUrl) || abs(meta("og:url")) || url.split("#")[0],
      title: String(data.title || "").trim() || text.slice(0, 40) || "未命名采集",
      author: String(data.author || "").trim(),
      authorUrl: data.authorUrl || "",
      publishedAt: data.publishedAt || "",
      text,
      markdown,
      images: imagesOut,
      videos,
      extras: data.extras || {},
      loggedOut: !!data.loggedOut,
      collectedAt: Date.now(),
      collector: VERSION
    };
  }
})();
