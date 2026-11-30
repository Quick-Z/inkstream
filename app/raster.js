/**
 * 墨川 inkstream — 共享栅格器：一段内联样式的 HTML → PNG / JPEG
 *
 * 路线：HTML → XHTML（XMLSerializer）→ <svg><foreignObject> → data: URL → <img> → canvas → Blob
 *
 * 踩过的坑：
 *   - SVG 只能用 data: URL 载入；blob: URL 画进 canvas 会被判为跨域，toBlob 直接抛错。
 *   - SVG 当图片用时不会再去加载任何外部资源，所以 html 里的图片只能是 data: URL；
 *     http(s) 图片一律换成占位块（顺带保证出图过程不联网）。
 *   - foreignObject 里必须是合法 XHTML：<br/>、&nbsp; 之类交给 XMLSerializer 处理，不手拼。
 *   - 样式必须内联（或写在 html 自带的 <style> 里），扩展页面的 CSS 进不了 SVG 图片。
 *   - 按 360 宽排版，用 viewBox + 放大的 width/height 出 3 倍图，不改主题字号。
 *   - 不打包字体：只能用本机已装的字体（SVG 图片里用不了页面的 @font-face）。
 */

/** 卡片字体：优先用户装了的思源黑体 / Noto Sans CJK / 霞鹜文楷，没有就退回系统字体 */
export const CARD_FONT_STACK =
  "'Source Han Sans SC','Source Han Sans CN','Noto Sans CJK SC','Noto Sans SC','LXGW WenKai','LXGW WenKai Screen'," +
  "-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei','Segoe UI',sans-serif," +
  "'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji'";

export const CARD_SERIF_STACK =
  "'Source Han Serif SC','Source Han Serif CN','Noto Serif CJK SC','Noto Serif SC','LXGW WenKai'," +
  "'Songti SC','STSong','SimSun',Georgia,serif,'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji'";

export const CARD_MONO_STACK =
  "'SFMono-Regular','JetBrains Mono',Consolas,Menlo,'Source Han Sans SC','Noto Sans CJK SC','PingFang SC','Microsoft YaHei',monospace";

/** 界面上提示字体授权用的一句话 */
export const FONT_LICENSE_NOTE =
  "卡片优先用本机装的思源黑体 / Noto Sans CJK / 霞鹜文楷，没有就用系统字体（苹方、微软雅黑等）；商用前请自行确认所用字体的授权。";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

const DROP_TAGS = "script,iframe,object,embed,link,meta,video,audio,source,track,canvas,form,input,textarea,select,button";

/** 远程图片的占位块：灰底 + 一行小字，尺寸尽量沿用原来的 width/height */
function placeholderFor(doc, img) {
  const box = doc.createElement("span");
  const w = parseInt(img.getAttribute("width") || "", 10);
  const h = parseInt(img.getAttribute("height") || "", 10);
  const style = [
    "display:flex",
    "align-items:center",
    "justify-content:center",
    "box-sizing:border-box",
    `width:${w > 0 ? Math.min(w, 9999) + "px" : "100%"}`,
    `height:${h > 0 ? Math.min(h, 9999) + "px" : "96px"}`,
    "max-width:100%",
    "margin:12px auto",
    "border-radius:6px",
    "background:#f1f0ed",
    "border:1px dashed #d6d3cc",
    "color:#9b9a97",
    "font-size:12px",
    "line-height:1.4"
  ].join(";");
  box.setAttribute("style", style);
  box.textContent = "图片（未嵌入）";
  return box;
}

function stripRemoteUrls(style) {
  // url(http…) / url(//…) 会让 SVG 图片渲染失败或联网，统统去掉
  return String(style || "").replace(/url\(\s*(['"]?)(?!data:)[^)]*\1\s*\)/gi, "none");
}

/**
 * 把 html 字符串清理成可以放进 foreignObject 的节点（在惰性文档里解析，不会触发任何图片加载）
 * @returns {{ doc: Document, root: HTMLElement, remoteImages: number }}
 */
function parseInert(html) {
  const doc = new DOMParser().parseFromString(
    `<!DOCTYPE html><html><head></head><body><div id="__inkstream_root">${String(html || "")}</div></body></html>`,
    "text/html"
  );
  const root = doc.getElementById("__inkstream_root");
  let remoteImages = 0;

  root.querySelectorAll(DROP_TAGS).forEach((el) => el.remove());

  root.querySelectorAll("img").forEach((img) => {
    const src = String(img.getAttribute("src") || "").trim();
    img.removeAttribute("srcset");
    img.removeAttribute("loading");
    if (/^data:image\//i.test(src)) return;
    remoteImages += 1;
    img.replaceWith(placeholderFor(doc, img));
  });

  // SVG 里的 <image href> 同理
  root.querySelectorAll("image").forEach((el) => {
    const href = el.getAttribute("href") || el.getAttribute("xlink:href") || "";
    if (!/^data:image\//i.test(href)) el.remove();
  });

  root.querySelectorAll("*").forEach((el) => {
    // 事件属性在图片里本来就不执行，干脆删掉，序列化出来也干净
    [...el.attributes].forEach((attr) => {
      if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
    });
    const style = el.getAttribute("style");
    if (style && /url\(/i.test(style)) el.setAttribute("style", stripRemoteUrls(style));
    if (el.hasAttribute("background")) el.removeAttribute("background");
  });

  root.querySelectorAll("style").forEach((el) => {
    el.textContent = stripRemoteUrls(el.textContent).replace(/@import[^;]*;/gi, "");
  });

  return { doc, root, remoteImages };
}

/**
 * html → 合法 XHTML 片段（外面包一层带 xmlns 和根样式的 div）
 * @param {string} html
 * @param {string} rootStyle
 */
export function toXhtml(html, rootStyle = "") {
  const { doc, root, remoteImages } = parseInert(html);
  const wrap = doc.createElementNS(XHTML_NS, "div");
  if (rootStyle) wrap.setAttribute("style", rootStyle);
  while (root.firstChild) wrap.appendChild(root.firstChild);
  const xhtml = new XMLSerializer().serializeToString(wrap);
  return { xhtml, remoteImages };
}

function cssEscapeFont(font) {
  return String(font || CARD_FONT_STACK).replace(/"/g, "'");
}

function baseRootStyle({ width, height, background, fontFamily }) {
  return (
    "margin:0;padding:0;box-sizing:border-box;display:flow-root;overflow:hidden;" +
    `width:${width}px;${height != null ? `height:${height}px;` : ""}` +
    (background ? `background:${background};` : "") +
    `font-family:${cssEscapeFont(fontFamily)};` +
    "-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;" +
    "word-break:break-word;overflow-wrap:anywhere;"
  );
}

function waitImage(img) {
  return new Promise((resolve, reject) => {
    if (img.complete) {
      // decode 失败后 complete 为 true：有尺寸就是其实能画，没有就是坏图，别干等
      if (img.naturalWidth) resolve();
      else reject(new Error("卡片渲染失败：SVG 图片加载出错（多半是 HTML 不合法）"));
      return;
    }
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("卡片渲染失败：SVG 图片加载出错（多半是 HTML 不合法）"));
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("卡片导出失败：浏览器没给出图片数据"))),
      type,
      quality
    );
  });
}

/**
 * 把一段内联样式的 HTML 渲染成图片
 * @param {string} html
 * @param {object} [opts]
 * @param {number} [opts.width=360]   排版宽度（CSS px）
 * @param {number} [opts.height=480]  排版高度（CSS px）
 * @param {number} [opts.scale=3]     放大倍数（360×480 × 3 = 1080×1440）
 * @param {string} [opts.background]  底色；不给的话 PNG 是透明底、JPEG 是白底
 * @param {"png"|"jpeg"} [opts.format="png"]
 * @param {number} [opts.quality=0.92] 只对 JPEG 有效
 * @param {string} [opts.fontFamily]   根节点字体栈，默认 CARD_FONT_STACK
 * @param {string} [opts.rootStyle]    追加到根节点的样式（padding 等）
 * @returns {Promise<Blob>}
 */
export async function renderHtmlToImage(html, opts = {}) {
  const width = Math.max(1, Math.round(Number(opts.width) || 360));
  const height = Math.max(1, Math.round(Number(opts.height) || 480));
  const scale = Math.max(0.25, Number(opts.scale) || 3);
  const format = opts.format === "jpeg" || opts.format === "jpg" ? "jpeg" : "png";
  const quality = opts.quality == null ? 0.92 : Number(opts.quality);
  const background = opts.background || (format === "jpeg" ? "#ffffff" : "");

  const rootStyle = baseRootStyle({ width, height, background, fontFamily: opts.fontFamily }) + (opts.rootStyle || "");
  const { xhtml } = toXhtml(html, rootStyle);

  const outW = Math.round(width * scale);
  const outH = Math.round(height * scale);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="0 0 ${width} ${height}">` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`;

  // 必须是 data: URL，blob: URL 会污染 canvas
  const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);

  if (document.fonts && document.fonts.ready) {
    try {
      await document.fonts.ready;
    } catch (e) {
      /* 字体状态读不到不影响出图 */
    }
  }

  const img = new Image();
  img.decoding = "async";
  img.width = outW;
  img.height = outH;
  img.src = url;
  try {
    await img.decode();
  } catch (e) {
    await waitImage(img);
  }

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, outW, outH);
  }
  ctx.drawImage(img, 0, 0, outW, outH);

  return canvasToBlob(canvas, format === "jpeg" ? "image/jpeg" : "image/png", quality);
}

/**
 * 在离屏容器里按给定宽度量 html 的高度（分页、判断是否溢出用）
 * 量的环境和出图一致：同样的根样式、同样的清理，只是不限高。
 * @param {string} html
 * @param {number} width  CSS px
 * @param {string} [css]  追加到根节点的样式（padding、字体等）
 * @param {object} [opts] { fontFamily }
 * @returns {number} 高度（CSS px，向上取整）
 */
export function measureHtmlHeight(html, width = 360, css = "", opts = {}) {
  const w = Math.max(1, Math.round(Number(width) || 360));
  const { root } = parseInert(html);
  const host = document.createElement("div");
  host.setAttribute(
    "style",
    "position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;contain:layout style;z-index:-1;"
  );
  const box = document.createElement("div");
  box.setAttribute("style", baseRootStyle({ width: w, height: null, fontFamily: opts.fontFamily }) + (css || ""));
  // 节点来自惰性文档，搬进当前文档；此时只剩 data: 图片，不会联网
  while (root.firstChild) box.appendChild(document.adoptNode(root.firstChild));
  host.appendChild(box);
  document.body.appendChild(host);
  const h = Math.ceil(box.getBoundingClientRect().height);
  host.remove();
  return h;
}

/** Blob → data: URL（存进图文、塞进 payload 都用它） */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

/** 触发浏览器下载（不跳页） */
export function downloadBlob(blob, filename) {
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "card.png";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}
