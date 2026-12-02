/**
 * 墨川 — 长文推送前的图片瘦身（优化清单 R9）
 *
 * 为什么：长文编辑器插图时存的是原图 dataURL。buildPayload 把用到的图整包交给后台，
 * runtime.sendMessage / tabs.sendMessage 的消息上限是 64MB（JSON 序列化后），十来张手机原图就会超，
 * 报「Message length exceeded maximum allowed length」，怎么重点都推不出去。
 *
 * 做法：只缩「这次推送」用的那一份，编辑器里的原图（IndexedDB 里的 state.images）一点不动——
 * 下载 .md、导出 zip、再次编辑都还是原图。
 *
 * 什么时候缩、缩成什么样：
 *   1. 第一轮（每张单独看）：长边 > 2000 或 体积 > 3MB 的图，缩到长边 2000 以内、单张尽量 ≤ 3MB。
 *      长文平台的正文栏宽都在 700–1000px（公众号正文 677px，三倍屏也就 2000px 左右），长边 2000 看不出差别；
 *      平台对单张图也有上限，压到 3MB 以内顺带减少平台侧「图片过大」的失败。
 *   2. 第二轮（看总量）：全部图加起来还超过 40MB，就从最大的开始再压一档（长边 1600、≤1.5MB），直到降下来。
 *   3. 推送前 estimatePayloadBytes() 估算整包：> 48MB 提示是哪几张图最大，> 60MB 直接拦下（反正发不出去）。
 *
 * 保留原图的情况（写清楚，免得以为漏了）：
 *   - ≤ 1MB 的图，以及 ≤ 3MB 且长边 ≤ 2000 的图：本来就够小，原样发；
 *   - GIF：一画到 canvas 上就只剩第一帧，动图必须原样发（超大的 GIF 只能在提示里点名）；
 *   - SVG：矢量图，栅格化反而变糊、变大；
 *   - 浏览器解不开的格式（HEIC 等）、解码失败的图：原样发，交给平台自己处理；
 *   - 缩完反而更大的（已经高度压缩的 JPEG）：用原图。
 *   - 透明 PNG / WebP 不转 JPEG（否则透明处变黑），只缩尺寸；不透明的 PNG 先试 PNG，超了再转 JPEG。
 *   - 没有哪个长文平台需要超过 2000px 的原图；图文页（小红书 / IG / X / Facebook）有自己的 prepareImage（长边 1600），
 *     不走这里。
 *   - 想推原图的人可以 setPushImageMode("original")：跳过第一轮，但第二轮（总量超 40MB）仍然会压，
 *     因为超过 64MB 的整包根本发不出去。
 *
 * 只在扩展页面里跑（要 Image + canvas）；结果按 图片 id + 原图体积 缓存，同一篇稿子重推不重复压。
 */

const MB = 1024 * 1024;

export const PUSH_IMAGE_LIMITS = {
  smallBytes: 1 * MB, // 以下不解码、不动
  maxEdge: 2000,
  maxBytes: 3 * MB,
  budgetBytes: 40 * MB, // 所有图（dataURL 字符数）加起来的目标
  hardEdge: 1600, // 第二轮
  hardBytes: 1.5 * MB,
  warnPayload: 48 * MB, // 整包超过就提示
  blockPayload: 60 * MB // 整包超过就拦下（Chrome 扩展消息上限 64MB）
};

const MODE_KEY = "inkstream:push-image-mode";

/** "auto"（默认，按上面的规则缩）/ "original"（第一轮不缩，只在总量超标时压） */
export function getPushImageMode() {
  try {
    return localStorage.getItem(MODE_KEY) === "original" ? "original" : "auto";
  } catch (e) {
    return "auto";
  }
}

export function setPushImageMode(mode) {
  try {
    if (mode === "original") localStorage.setItem(MODE_KEY, "original");
    else localStorage.removeItem(MODE_KEY);
  } catch (e) {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function mimeOf(dataUrl) {
  const m = /^data:([^;,]+)/i.exec(String(dataUrl || ""));
  return m ? m[1].toLowerCase() : "";
}

/** dataURL 解出来的字节数（base64 按 3/4 算） */
export function dataUrlBytes(dataUrl) {
  const s = String(dataUrl || "");
  const comma = s.indexOf(",");
  if (comma < 0) return s.length;
  if (!/;base64$/i.test(s.slice(0, comma))) return s.length - comma - 1;
  const b64 = s.length - comma - 1;
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64 * 3) / 4) - pad);
}

export function formatBytes(n) {
  if (n >= MB) return `${(n / MB).toFixed(n >= 10 * MB ? 0 : 1)}MB`;
  return `${Math.max(1, Math.round(n / 1024))}KB`;
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = dataUrl;
  });
}

/** 缩到 128px 的小图上看有没有半透明像素（大面积透明一定看得出来，零星一两个像素不影响观感） */
function hasAlpha(img) {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const s = Math.min(1, 128 / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const data = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
  return false;
}

function render(img, edge, type, quality) {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const scale = Math.min(1, edge / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext("2d");
  if (type === "image/jpeg") {
    // JPEG 没有透明通道：先铺白底，免得透明处变黑
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const out = c.toDataURL(type, quality);
  c.width = 0;
  c.height = 0;
  return out;
}

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

function renameFor(filename, type) {
  const name = String(filename || "image");
  const ext = EXT[type];
  if (!ext) return name;
  const m = /\.([a-z0-9]+)$/i.exec(name);
  const cur = m ? m[1].toLowerCase() : "";
  if (cur === ext || (ext === "jpg" && cur === "jpeg")) return name;
  return (m ? name.slice(0, -m[0].length) : name) + "." + ext;
}

const SHRINKABLE = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/bmp"]);

/**
 * 压一张图；不需要或压不动就返回 null（调用方沿用原图）
 * @returns {Promise<null|{dataUrl:string, filename:string, before:number, after:number}>}
 */
async function shrinkOne(item, { maxEdge, maxBytes, force }) {
  const mime = mimeOf(item.dataUrl);
  if (!SHRINKABLE.has(mime)) return null; // GIF / SVG / HEIC / 远程地址：原样
  const before = dataUrlBytes(item.dataUrl);
  if (!force && before <= PUSH_IMAGE_LIMITS.smallBytes) return null;

  let img;
  try {
    img = await loadImage(item.dataUrl);
  } catch (e) {
    return null;
  }
  const long = Math.max(img.naturalWidth, img.naturalHeight);
  if (!long) return null;
  if (!force && before <= maxBytes && long <= maxEdge) return null;

  const alpha = mime !== "image/jpeg" && mime !== "image/jpg" && hasAlpha(img);
  // 透明图：PNG/WebP 原格式只缩尺寸；不透明 PNG：先试 PNG（截图转 JPEG 字会糊），超了再转 JPEG；其余一律 JPEG
  const attempts = [];
  if (alpha) {
    const type = mime === "image/webp" ? "image/webp" : "image/png";
    for (const edge of [maxEdge, maxEdge * 0.8, maxEdge * 0.64, maxEdge * 0.5]) attempts.push([edge, type, 0.9]);
  } else {
    if (mime === "image/png") attempts.push([maxEdge, "image/png"]);
    for (const q of [0.88, 0.8, 0.72]) attempts.push([maxEdge, "image/jpeg", q]);
    for (const edge of [maxEdge * 0.8, maxEdge * 0.64]) attempts.push([edge, "image/jpeg", 0.75]);
  }

  let best = null;
  for (const [edge, type, q] of attempts) {
    let dataUrl;
    try {
      dataUrl = render(img, Math.round(edge), type, q);
    } catch (e) {
      return null;
    }
    // toDataURL 不支持的类型会悄悄退回 PNG，按实际结果算
    const realType = mimeOf(dataUrl) || type;
    const after = dataUrlBytes(dataUrl);
    if (!best || after < best.after) best = { dataUrl, type: realType, after };
    if (after <= maxBytes) break;
  }
  if (!best || best.after >= before) return null;
  return {
    dataUrl: best.dataUrl,
    filename: renameFor(item.filename, best.type),
    before,
    after: best.after
  };
}

/* 同一张图重推不重复压：key = id + 原图 dataURL 长度 + 这一档的参数 */
const cache = new Map();
const CACHE_MAX = 80;

async function shrinkCached(item, opts) {
  const key = `${item.id}:${String(item.dataUrl || "").length}:${opts.maxEdge}:${opts.maxBytes}:${opts.force ? 1 : 0}`;
  if (cache.has(key)) return cache.get(key);
  const result = await shrinkOne(item, opts);
  cache.set(key, result);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return result;
}

/* ------------------------------------------------------------------ */
/* 对外                                                                */
/* ------------------------------------------------------------------ */

/**
 * 给这次推送准备一份瘦身后的图片列表（原数组和原对象都不改）。
 * 返回的每一项和原图同 id、同 path（相对路径引用照样能匹配上），dataUrl / filename 可能换成缩过的。
 * @param {Array<{id:string, filename?:string, path?:string, dataUrl:string}>} images  全部图片
 * @param {Set<string>|string[]} [usedIds]  只处理这些 id（推送用到的）；不传就全处理
 * @returns {Promise<{images: Array, shrunk: Array<{id, filename, before, after}>, totalBytes: number}>}
 */
export async function shrinkImagesForPush(images, usedIds) {
  const list = Array.isArray(images) ? images : [];
  const wanted = usedIds ? new Set(usedIds) : null;
  const out = list.map((img) => img);
  const touched = new Map(); // index → { before, after }
  const L = PUSH_IMAGE_LIMITS;
  const isUsed = (img) => img && img.dataUrl && (!wanted || wanted.has(img.id));

  const apply = (i, r) => {
    const src = list[i];
    out[i] = { ...src, path: src.path || src.filename, filename: r.filename, dataUrl: r.dataUrl };
    const prev = touched.get(i);
    touched.set(i, { before: prev ? prev.before : r.before, after: r.after });
  };

  // 第一轮：每张单独看
  if (getPushImageMode() !== "original") {
    for (let i = 0; i < list.length; i++) {
      if (!isUsed(list[i])) continue;
      const r = await shrinkCached(list[i], { maxEdge: L.maxEdge, maxBytes: L.maxBytes, force: false });
      if (r) apply(i, r);
    }
  }

  // 第二轮：总量还超，就从最大的开始再压一档
  const total = () => out.reduce((sum, img, i) => sum + (isUsed(list[i]) ? String(img.dataUrl).length : 0), 0);
  let sum = total();
  if (sum > L.budgetBytes) {
    const order = out
      .map((img, i) => ({ i, len: isUsed(list[i]) ? String(img.dataUrl).length : 0 }))
      .filter((x) => x.len > L.hardBytes * 1.34)
      .sort((a, b) => b.len - a.len);
    for (const { i, len } of order) {
      if (sum <= L.budgetBytes) break;
      // 从原图压（不在已压过的基础上二次压，画质更好）
      const r = await shrinkCached(list[i], { maxEdge: L.hardEdge, maxBytes: L.hardBytes, force: true });
      if (r && r.dataUrl.length < len) {
        apply(i, r);
        sum -= len - r.dataUrl.length;
      }
    }
  }

  const shrunk = [...touched.entries()].map(([i, t]) => ({
    id: list[i].id,
    filename: list[i].filename,
    before: t.before,
    after: t.after
  }));
  return { images: out, shrunk, totalBytes: sum };
}

function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** 推送载荷序列化后的大概字节数（图片 dataURL 是 ASCII，按长度算；其余按 UTF-8 算） */
export function estimatePayloadBytes(payload) {
  if (!payload) return 0;
  const imgs = Array.isArray(payload.images) ? payload.images : [];
  let bytes = 0;
  for (const img of imgs) bytes += String(img.dataUrl || "").length + utf8Length(String(img.filename || "")) + 64;
  try {
    bytes += utf8Length(JSON.stringify({ ...payload, images: [] }));
  } catch (e) {
    /* ignore */
  }
  return bytes;
}

/**
 * 推送前的体积检查
 * @returns {{level: "ok"|"warn"|"block", bytes: number, message: string}}
 */
export function checkPayloadSize(payload) {
  const L = PUSH_IMAGE_LIMITS;
  const bytes = estimatePayloadBytes(payload);
  if (bytes <= L.warnPayload) return { level: "ok", bytes, message: "" };
  const heavy = (Array.isArray(payload.images) ? payload.images : [])
    .map((img) => ({ name: img.filename || img.id, size: dataUrlBytes(img.dataUrl) }))
    .sort((a, b) => b.size - a.size)
    .slice(0, 3)
    .map((x) => `${x.name}（${formatBytes(x.size)}）`)
    .join("、");
  const total = formatBytes(bytes);
  if (bytes > L.blockPayload) {
    return {
      level: "block",
      bytes,
      message: `这次要推的内容约 ${total}，超过浏览器单次消息上限（64MB），推不出去。最大的几张图：${heavy}，换小一点的图或删掉几张再推`
    };
  }
  return {
    level: "warn",
    bytes,
    message: `这次要推的内容约 ${total}，接近浏览器上限（64MB），可能推不出去。最大的几张图：${heavy}`
  };
}
