/**
 * 墨川 — 照片封面的排版与出图（单图边框 / 拼图 + 文字层）
 *
 * 直接画 canvas，不走 raster.js 的 HTML → SVG 路线：照片多、尺寸大，塞进 SVG 又慢又占内存。
 * 输出固定 3:4 1080×1440；预览用同一个 draw，只是画到小一点的 canvas 上（scale < 1）。
 *
 * 这里的几何函数（cellRects / coverPlacement / textLayout）不碰 DOM，测试里可以直接跑。
 */

import { CARD_FONT_STACK, CARD_SERIF_STACK } from "./raster.js";

export const COVER_W = 1080;
export const COVER_H = 1440;

/** 拼图版式：cols × rows，「1×3」是一列三行的竖三联 */
export const COLLAGE_LAYOUTS = {
  "1x2": { label: "1×2", cols: 1, rows: 2, note: "上下两张，文字压在接缝上" },
  "1x3": { label: "1×3", cols: 1, rows: 3, note: "竖三联，标题压在中间那格" },
  "2x2": { label: "2×2", cols: 2, rows: 2, note: "四张强图" },
  "3x3": { label: "3×3", cols: 3, rows: 3, note: "九宫格，适合旅行、作品集" }
};

export const MAX_COVER_PHOTOS = 9;

/** 单图边框 */
export const FRAME_STYLES = {
  full: { label: "满版", note: "照片铺满整张封面" },
  border: { label: "白边", note: "四边等宽留边" },
  polaroid: { label: "拍立得", note: "底边留宽，像一张拍立得" }
};

/** 底色 / 边框色 */
export const BACKGROUNDS = [
  { id: "white", label: "白", color: "#ffffff" },
  { id: "cream", label: "米", color: "#f4efe4" },
  { id: "black", label: "黑", color: "#111111" }
];

/** 九宫格位置：文字位置和阴影方向共用（c = 正中；阴影里表示不偏移、只有光晕） */
export const GRID_POSITIONS = ["tl", "t", "tr", "l", "c", "r", "bl", "b", "br"];

/** 主标题最多几行 */
export const MAX_TEXT_LINES = 3;

const HEX = /^#[0-9a-f]{6}$/i;

export const DEFAULT_PHOTO_STYLE = {
  layout: "1x3",
  frame: "border",
  frameWidth: 56,
  gap: 8,
  outer: true,
  background: "white",
  radius: 0,
  text: "",
  sub: "",
  textPos: "c",
  textSize: 40,
  textColor: "auto",
  textFont: "sans",
  shadowOn: false,
  shadowDir: "b",
  shadowDistance: 6,
  shadowBlur: 20,
  shadowSpread: 0,
  shadowColor: "#000000",
  shadowOpacity: 40
};

/** 旧值（上 / 中 / 下、白 / 黑）→ 现在的写法 */
const LEGACY_POS = { top: "t", center: "c", bottom: "b" };
const LEGACY_COLOR = { white: "#ffffff", black: "#111111" };

const SANS_DISPLAY = `'Helvetica Neue',Helvetica,Arial,${CARD_FONT_STACK}`;
const SERIF_DISPLAY = `Didot,'Bodoni 72',Georgia,'Times New Roman',${CARD_SERIF_STACK}`;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** 存进本机 / 从本机读出来的样式：坏值一律回默认 */
export function normalizePhotoStyle(raw) {
  const v = raw && typeof raw === "object" ? raw : {};
  const d = DEFAULT_PHOTO_STYLE;
  return {
    layout: COLLAGE_LAYOUTS[v.layout] ? v.layout : d.layout,
    frame: FRAME_STYLES[v.frame] ? v.frame : d.frame,
    frameWidth: clamp(Math.round(num(v.frameWidth, d.frameWidth)), 8, 160),
    gap: clamp(Math.round(num(v.gap, d.gap)), 0, 48),
    outer: v.outer == null ? d.outer : !!v.outer,
    // 底色：预设 id，或自己选的 #rrggbb
    background: BACKGROUNDS.some((b) => b.id === v.background)
      ? v.background
      : /^#[0-9a-f]{6}$/i.test(v.background || "")
        ? v.background.toLowerCase()
        : d.background,
    radius: clamp(Math.round(num(v.radius, d.radius)), 0, 48),
    text: String(v.text == null ? d.text : v.text)
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .slice(0, MAX_TEXT_LINES)
      .join("\n")
      .slice(0, 60),
    sub: String(v.sub == null ? d.sub : v.sub).slice(0, 60),
    textPos: GRID_POSITIONS.includes(v.textPos) ? v.textPos : LEGACY_POS[v.textPos] || d.textPos,
    textSize: clamp(Math.round(num(v.textSize, d.textSize)), 10, 90),
    textColor: v.textColor === "auto" || HEX.test(v.textColor) ? v.textColor : LEGACY_COLOR[v.textColor] || d.textColor,
    textFont: ["sans", "serif"].includes(v.textFont) ? v.textFont : d.textFont,
    shadowOn: v.shadowOn == null ? d.shadowOn : !!v.shadowOn,
    shadowDir: GRID_POSITIONS.includes(v.shadowDir) ? v.shadowDir : d.shadowDir,
    shadowDistance: clamp(Math.round(num(v.shadowDistance, d.shadowDistance)), 0, 60),
    shadowBlur: clamp(Math.round(num(v.shadowBlur, d.shadowBlur)), 0, 80),
    shadowSpread: clamp(Math.round(num(v.shadowSpread, d.shadowSpread)), 0, 24),
    shadowColor: HEX.test(v.shadowColor) ? v.shadowColor.toLowerCase() : d.shadowColor,
    shadowOpacity: clamp(Math.round(num(v.shadowOpacity, d.shadowOpacity)), 0, 100)
  };
}

/** 九宫格位置 → 横向对齐 / 纵向位置 */
export function gridParts(pos) {
  const p = GRID_POSITIONS.includes(pos) ? pos : "c";
  const row = p[0] === "t" ? "top" : p[0] === "b" ? "bottom" : "middle";
  const col = p.endsWith("l") ? "left" : p.endsWith("r") ? "right" : "center";
  return { row, col };
}

/** 阴影方向 → 单位向量（c 是 0，只有光晕） */
export function shadowVector(dir) {
  const { row, col } = gridParts(dir);
  const x = col === "left" ? -1 : col === "right" ? 1 : 0;
  const y = row === "top" ? -1 : row === "bottom" ? 1 : 0;
  const len = Math.hypot(x, y) || 1;
  return { x: x / len, y: y / len };
}

/** #rrggbb + 不透明度（0–100）→ rgba() */
export function rgba(hex, opacity) {
  const h = HEX.test(hex) ? hex.slice(1) : "000000";
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${clamp(opacity, 0, 100) / 100})`;
}

/** 照片数 → 默认拼图版式 */
export function defaultLayoutFor(count) {
  if (count <= 2) return "1x2";
  if (count === 3) return "1x3";
  if (count < 9) return "2x2";
  return "3x3";
}

/** 这个版式要几张图 */
export function layoutSlots(layout) {
  const l = COLLAGE_LAYOUTS[layout];
  return l ? l.cols * l.rows : 1;
}

/** 底色值 */
export function backgroundColor(id) {
  const hit = BACKGROUNDS.find((b) => b.id === id);
  if (hit) return hit.color;
  return /^#[0-9a-f]{6}$/i.test(id || "") ? id : BACKGROUNDS[0].color;
}

/**
 * 每张照片占的格子（1080×1440 坐标）。
 * count：已选照片数。1 张走单图边框，≥2 张走拼图（只用版式需要的前 N 张）。
 */
export function cellRects(style, count, W = COVER_W, H = COVER_H) {
  if (count <= 0) return [];
  if (count === 1) {
    if (style.frame === "full") return [{ x: 0, y: 0, w: W, h: H }];
    const p = style.frameWidth;
    if (style.frame === "polaroid") {
      const bottom = polaroidBottom(style);
      return [{ x: p, y: p, w: W - 2 * p, h: H - p - bottom }];
    }
    return [{ x: p, y: p, w: W - 2 * p, h: H - 2 * p }];
  }
  const l = COLLAGE_LAYOUTS[style.layout] || COLLAGE_LAYOUTS["1x3"];
  const g = style.gap;
  const m = style.outer ? g : 0;
  const cw = (W - 2 * m - (l.cols - 1) * g) / l.cols;
  const ch = (H - 2 * m - (l.rows - 1) * g) / l.rows;
  const out = [];
  for (let r = 0; r < l.rows; r += 1) {
    for (let c = 0; c < l.cols; c += 1) {
      out.push({ x: m + c * (cw + g), y: m + r * (ch + g), w: cw, h: ch });
    }
  }
  return out;
}

/**
 * 照片在格子里怎么摆：先按 cover 铺满，再乘缩放；fx / fy（0–1）是多出来的部分往哪边让。
 * 返回 drawImage 用的目标矩形和可拖动的余量（拖动时换算成 fx / fy 的变化）。
 */
export function coverPlacement(img, cell, frame = {}) {
  const zoom = clamp(num(frame.zoom, 1), 1, 4);
  const fx = clamp(num(frame.fx, 0.5), 0, 1);
  const fy = clamp(num(frame.fy, 0.5), 0, 1);
  const scale = Math.max(cell.w / img.width, cell.h / img.height) * zoom;
  const dw = img.width * scale;
  const dh = img.height * scale;
  const spareX = dw - cell.w;
  const spareY = dh - cell.h;
  return { x: cell.x - spareX * fx, y: cell.y - spareY * fy, w: dw, h: dh, spareX, spareY };
}

/** 拍立得底边的高度（单图、拍立得时） */
export function polaroidBottom(style) {
  return Math.round(style.frameWidth * 3.2);
}

/** 文字离画面左右边的距离（左对齐 / 右对齐时） */
export const TEXT_SIDE_PAD = 76;

/**
 * 文字层排在哪。
 * 主标题最多 3 行，字号由「最宽那行占画面宽的百分比」反推（measure 给出字宽）；副标题一行，跟着主标题缩放。
 * 位置是九宫格：行决定上 / 中 / 下，列决定左对齐 / 居中 / 右对齐。
 * count = 1 且是拍立得、文字在最下面一行：排进底边那条宽白边里，字号收到放得下为止。
 */
export function textLayout(style, measure, W = COVER_W, H = COVER_H, count = 0) {
  const lines = String(style.text || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, MAX_TEXT_LINES);
  const sub = String(style.sub || "").trim();
  if (!lines.length && !sub) return null;
  const { row, col } = gridParts(style.textPos);
  const usableW = col === "center" ? W : W - TEXT_SIDE_PAD;

  let size = 0;
  if (lines.length) {
    const widest = Math.max(...lines.map((l) => measure(l, 100, "main")), 1);
    size = (Math.min(usableW, (W * style.textSize) / 100) / widest) * 100;
    size = clamp(size, 24, (H * 0.32) / Math.max(1, lines.length * 0.9));
  }
  // 副标题跟着主标题走，但不能小到在手机上看不清（1080 宽下至少 32px）
  let subSize = sub ? clamp(size ? size * 0.32 : 44, 32, 64) : 0;
  const lineH = (sz) => sz * 1.14;
  const gapOf = (sz) => (lines.length && sub ? Math.max(14, sz * 0.22) : 0);
  const blockOf = (sz, sb) => (lines.length ? (lines.length - 1) * lineH(sz) + sz : 0) + gapOf(sz) + (sub ? sb : 0);

  const inMargin = count === 1 && style.frame === "polaroid" && row === "bottom";
  const marginH = inMargin ? polaroidBottom(style) : 0;
  if (inMargin) {
    const k = Math.min(1, (marginH * 0.8) / Math.max(1, blockOf(size, subSize)));
    size *= k;
    subSize = sub ? Math.max(16, subSize * k) : 0;
  }
  // 整块字不超过画面高的 60%
  const tall = blockOf(size, subSize);
  if (tall > H * 0.6) {
    const k = (H * 0.6) / tall;
    size *= k;
    subSize = sub ? Math.max(16, subSize * k) : 0;
  }
  const blockH = blockOf(size, subSize);
  const anchor = inMargin ? H - marginH / 2 : row === "top" ? H * 0.17 : row === "bottom" ? H * 0.83 : H / 2;
  const top = inMargin ? anchor - blockH / 2 : clamp(anchor - blockH / 2, 24, H - 24 - blockH);

  const x = col === "left" ? TEXT_SIDE_PAD : col === "right" ? W - TEXT_SIDE_PAD : W / 2;
  const placed = lines.map((text, i) => ({ text, y: top + i * lineH(size) + size / 2 }));
  const subY = top + (lines.length ? (lines.length - 1) * lineH(size) + size : 0) + gapOf(size) + subSize / 2;
  const widths = [...lines.map((l) => measure(l, size, "main")), sub ? measure(sub, subSize, "sub") : 0];
  const boxW = Math.min(W, Math.max(...widths, 1));
  const boxX = col === "left" ? x : col === "right" ? x - boxW : x - boxW / 2;
  return {
    lines: placed,
    sub,
    size,
    subSize,
    subY,
    x,
    align: col,
    box: { x: Math.max(0, boxX), y: top, w: boxW, h: blockH }
  };
}

/** 平均亮度（0–1）：用来决定字用白还是黑 */
export function meanLuminance(data) {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 16) {
    sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    n += 1;
  }
  return n ? sum / n / 255 : 0;
}

function fontCss(style, size, kind) {
  if (kind === "sub") return `500 ${size}px ${SANS_DISPLAY}`;
  return style.textFont === "serif" ? `600 ${size}px ${SERIF_DISPLAY}` : `800 ${size}px ${SANS_DISPLAY}`;
}

function letterSpacingFor(style, size, kind) {
  if (kind === "sub") return `${(size * 0.12).toFixed(2)}px`;
  return style.textFont === "serif" ? "0px" : `${(-size * 0.03).toFixed(2)}px`;
}

function measurer(ctx, style) {
  return (text, size, kind) => {
    ctx.save();
    ctx.font = fontCss(style, size, kind);
    ctx.letterSpacing = letterSpacingFor(style, size, kind);
    const w = ctx.measureText(text).width;
    ctx.restore();
    return w;
  };
}

/**
 * 只画文字的阴影：把字本身画到画布外很远的地方，再用 shadowOffset 把影子挪回来。
 * 这样能单独控制「扩散」（canvas 的阴影没有 spread，用同色描边把字形撑粗来模拟），字本身不会被描粗。
 * shadowOffset / shadowBlur 不受 setTransform 影响，要自己乘 scale。
 */
function drawTextShadow(ctx, style, text, x, y, scale) {
  const OFF = 20000;
  const v = shadowVector(style.shadowDir);
  ctx.save();
  ctx.shadowColor = rgba(style.shadowColor, style.shadowOpacity);
  ctx.shadowBlur = style.shadowBlur * scale;
  ctx.shadowOffsetX = (v.x * style.shadowDistance + OFF) * scale;
  ctx.shadowOffsetY = v.y * style.shadowDistance * scale;
  ctx.fillStyle = "#000";
  ctx.fillText(text, x - OFF, y);
  if (style.shadowSpread > 0) {
    ctx.lineWidth = style.shadowSpread * 2;
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#000";
    ctx.strokeText(text, x - OFF, y);
  }
  ctx.restore();
}

/**
 * 画一张封面。
 * @param {CanvasRenderingContext2D} ctx  画布宽 = COVER_W * scale
 * @param {object} style  normalizePhotoStyle 的结果
 * @param {Array<{source: CanvasImageSource, width:number, height:number, frame?:object}>} photos
 * @param {{ scale?: number, selected?: number }} [opts]  selected 只在预览里描边
 * @returns {{ cells: Array, textColor: string|null }}
 */
export function drawPhotoCover(ctx, style, photos, opts = {}) {
  const scale = opts.scale || 1;
  const list = photos.length === 1 ? photos : photos.slice(0, layoutSlots(style.layout));
  const cells = cellRects(style, list.length);
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = backgroundColor(style.background);
  ctx.fillRect(0, 0, COVER_W, COVER_H);

  const radius = list.length === 1 && style.frame === "full" ? 0 : style.radius;
  cells.forEach((cell, i) => {
    const p = list[i];
    if (!p) return;
    const at = coverPlacement(p, cell, p.frame);
    ctx.save();
    ctx.beginPath();
    if (radius > 0) ctx.roundRect(cell.x, cell.y, cell.w, cell.h, Math.min(radius, cell.w / 2, cell.h / 2));
    else ctx.rect(cell.x, cell.y, cell.w, cell.h);
    ctx.clip();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(p.source, at.x, at.y, at.w, at.h);
    ctx.restore();
  });

  let textColor = null;
  const layout = textLayout(style, measurer(ctx, style), COVER_W, COVER_H, list.length);
  if (layout) {
    textColor = style.textColor === "auto" ? null : style.textColor;
    if (!textColor) {
      // 取文字区域的亮度：只读这块，不读整张
      const b = layout.box;
      const sx = Math.max(0, Math.floor(b.x * scale));
      const sy = Math.max(0, Math.floor(b.y * scale));
      const sw = Math.max(1, Math.min(ctx.canvas.width - sx, Math.ceil(b.w * scale)));
      const sh = Math.max(1, Math.min(ctx.canvas.height - sy, Math.ceil(b.h * scale)));
      let lum = 0;
      try {
        lum = meanLuminance(ctx.getImageData(sx, sy, sw, sh).data);
      } catch (e) {
        lum = 0;
      }
      textColor = lum > 0.6 ? "#111111" : "#ffffff";
    }
    ctx.textAlign = layout.align;
    ctx.textBaseline = "middle";
    const items = layout.lines.map((l) => ({ text: l.text, y: l.y, size: layout.size, kind: "main" }));
    if (layout.sub) items.push({ text: layout.sub, y: layout.subY, size: layout.subSize, kind: "sub" });
    items.forEach((it) => {
      ctx.font = fontCss(style, it.size, it.kind);
      ctx.letterSpacing = letterSpacingFor(style, it.size, it.kind);
      if (style.shadowOn) drawTextShadow(ctx, style, it.text, layout.x, it.y, scale);
      ctx.fillStyle = textColor;
      ctx.fillText(it.text, layout.x, it.y);
    });
  }

  if (opts.selected != null && cells[opts.selected] && list.length > 1) {
    const c = cells[opts.selected];
    ctx.strokeStyle = "#2383e2";
    ctx.lineWidth = 6;
    ctx.strokeRect(c.x + 3, c.y + 3, c.w - 6, c.h - 6);
  }
  ctx.restore();
  return { cells, textColor };
}

/** 文件 / Blob → 缩到长边不超过 maxEdge 的位图（照片可能几千万像素，没必要整张留在内存里） */
export async function loadPhotoBitmap(blob, maxEdge = 2160) {
  const full = await createImageBitmap(blob);
  const k = Math.min(1, maxEdge / Math.max(full.width, full.height));
  if (k >= 1) return full;
  const w = Math.round(full.width * k);
  const h = Math.round(full.height * k);
  try {
    return await createImageBitmap(full, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
  } finally {
    full.close();
  }
}

/** 出最终图：1080×1440 JPEG（照片用 PNG 体积太大） */
export async function exportPhotoCover(style, photos, { type = "image/jpeg", quality = 0.92 } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = COVER_W;
  canvas.height = COVER_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: false });
  drawPhotoCover(ctx, style, photos, { scale: 1 });
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("出图失败"))), type, quality);
  });
}
