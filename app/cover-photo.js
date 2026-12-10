/**
 * 墨川 — 「做封面」里的「图片海报」：上传 1 张做单图（可加边框），上传多张自动拼图；两种都能压一层文字。
 *
 * 只负责面板本身（左边预览 + 右边编辑），弹窗外壳、按钮、类型选择在 cover.js。
 *   const panel = createPhotoCoverPanel({ docImages, onState, setNote });
 *   panel.el                 挂进弹窗
 *   panel.ready()            有照片、可以出图
 *   panel.isDirty()          选了照片还没出过图
 *   panel.exportBlob()       1080×1440 JPEG
 *   panel.destroy()          关弹窗时释放位图
 *
 * 布局：左边预览固定不动，右边编辑区单独滚动；编辑区分「照片 / 样式 / 文字」三页，只显示和当前张数有关的选项。
 * 版式、间距、文字、阴影这些样式存在本机 "inkstream:cover-photo:v1"；照片不存（关掉就没了，关之前会问）。
 */

import {
  COLLAGE_LAYOUTS,
  FRAME_STYLES,
  BACKGROUNDS,
  MAX_COVER_PHOTOS,
  MAX_TEXT_LINES,
  COVER_W,
  COVER_H,
  normalizePhotoStyle,
  defaultLayoutFor,
  layoutSlots,
  cellRects,
  coverPlacement,
  drawPhotoCover,
  loadPhotoBitmap,
  exportPhotoCover
} from "./cover-photo-render.js";
import { scanSignature } from "../shared/drainage.js";
import { escapeHtml } from "../shared/text.js";

const STORE_KEY = "inkstream:cover-photo:v1";
const SAVE_MS = 400;
/** 预览 canvas 的排版宽度（CSS 像素）；实际像素再乘 devicePixelRatio */
const PREVIEW_W = 300;

const PAD_LABELS = { tl: "左上", t: "上", tr: "右上", l: "左", c: "中", r: "右", bl: "左下", b: "下", br: "右下" };
const PAD_ORDER = ["tl", "t", "tr", "l", "c", "r", "bl", "b", "br"];

const TEXT_SWATCHES = [
  { val: "#ffffff", label: "白" },
  { val: "#111111", label: "黑" },
  { val: "#f4c430", label: "黄" },
  { val: "#e5484d", label: "红" }
];
const SHADOW_SWATCHES = [
  { val: "#000000", label: "黑" },
  { val: "#ffffff", label: "白" },
  { val: "#1f3a8a", label: "藏青" }
];

function readStyle() {
  try {
    return normalizePhotoStyle(JSON.parse(localStorage.getItem(STORE_KEY) || "null"));
  } catch (e) {
    return normalizePhotoStyle(null);
  }
}

function writeStyle(style) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(style));
  } catch (e) {
    /* 写不进去就下次回默认 */
  }
}

let photoSeq = 0;
let panelSeq = 0;

/* ---------------- 小组件的 HTML ---------------- */

function sliderRow(label, field, min, max, step, unit) {
  return `
    <label class="cp-slider">
      <span class="cp-slider-label">${label}</span>
      <input type="range" min="${min}" max="${max}" step="${step}" data-field="${field}" />
      <output class="cp-value" data-out="${field}" data-unit="${unit}"></output>
    </label>`;
}

function switchRow(label, field, note = "") {
  return `
    <label class="cp-switch-row">
      <span><span class="cp-switch-label">${label}</span>${note ? `<span class="cp-switch-note">${note}</span>` : ""}</span>
      <span class="cp-switch"><input type="checkbox" role="switch" data-field="${field}" /><span aria-hidden="true"></span></span>
    </label>`;
}

/** 九宫格：文字位置、阴影方向共用 */
function padHtml(group, label) {
  return `
    <div class="cp-pad" data-group="${group}" role="radiogroup" aria-label="${label}">
      ${PAD_ORDER.map(
        (p) => `<button type="button" role="radio" aria-checked="false" data-val="${p}" aria-label="${PAD_LABELS[p]}" title="${PAD_LABELS[p]}"><i></i></button>`
      ).join("")}
    </div>`;
}

function swatchesHtml(group, label, items, { auto = false } = {}) {
  return `
    <div class="cp-swatches" data-group="${group}" role="radiogroup" aria-label="${label}">
      ${auto ? `<button type="button" role="radio" aria-checked="false" data-val="auto" class="cp-swatch is-auto" title="按文字所在位置的明暗自动选白字或黑字">自动</button>` : ""}
      ${items
        .map(
          (s) =>
            `<button type="button" role="radio" aria-checked="false" data-val="${s.val}" class="cp-swatch" title="${s.label}" aria-label="${s.label}"><span style="background:${s.color || s.val}"></span></button>`
        )
        .join("")}
      <label class="cp-swatch is-custom" title="自己选颜色">
        <input type="color" data-color-for="${group}" aria-label="自己选颜色" />
        <span aria-hidden="true"></span>
      </label>
    </div>`;
}

/** 版式 / 边框的示意小图 */
function layoutTile(id, l) {
  const cells = Array.from({ length: l.cols * l.rows }, () => "<i></i>").join("");
  return `<button type="button" class="cp-tile" role="radio" aria-checked="false" data-val="${id}">
      <span class="cp-tile-art cp-grid" style="--cols:${l.cols};--rows:${l.rows}" aria-hidden="true">${cells}</span>
      <span class="cp-tile-label">${l.label}</span>
    </button>`;
}

function frameTile(id, f) {
  return `<button type="button" class="cp-tile" role="radio" aria-checked="false" data-val="${id}" title="${escapeHtml(f.note)}">
      <span class="cp-tile-art cp-frame is-${id}" aria-hidden="true"><i></i></span>
      <span class="cp-tile-label">${f.label}</span>
    </button>`;
}

/**
 * @param {object} args
 * @param {Array<{id?:string, dataUrl:string, filename?:string}>} [args.docImages] 当前图文里的图，可以点选加入
 * @param {() => void} [args.onState]   照片数 / 能否出图变了（cover.js 据此刷新按钮）
 * @param {(text:string) => void} [args.setNote]  页脚说明
 */
export function createPhotoCoverPanel(args = {}) {
  const onState = typeof args.onState === "function" ? args.onState : () => {};
  const setNote = typeof args.setNote === "function" ? args.setNote : () => {};
  const docImages = (Array.isArray(args.docImages) ? args.docImages : []).filter((im) => im && typeof im.dataUrl === "string");
  const uid = `cp${++panelSeq}`;

  const style = readStyle();
  /** @type {Array<{key:string, source:ImageBitmap, width:number, height:number, thumb:string, name:string, docId?:string, frame:{zoom:number,fx:number,fy:number}}>} */
  let photos = [];
  let selected = null;
  let exported = false;
  let destroyed = false;
  let saveTimer = null;
  let drawQueued = false;
  let loading = 0;
  // 用户手动选过版式就不再按张数自动换
  let layoutPicked = false;

  const el = document.createElement("div");
  el.className = "cover-body cover-photo-body";
  el.innerHTML = `
    <div class="cp-stage-col">
      <div class="cover-preview-label">3:4 封面 <span>1080×1440</span></div>
      <div class="cover-cover-wrap cover-photo-stage">
        <canvas class="cover-photo-canvas" aria-label="封面预览：点格子选中，拖动调整取景，滚轮缩放"></canvas>
        <button type="button" class="cp-drop" data-act="upload-empty">
          <span class="cp-drop-icon" aria-hidden="true">＋</span>
          <span class="cp-drop-title">上传图片</span>
          <span class="cp-drop-note">也可以把图片拖进来<br />1 张做单图，2–${MAX_COVER_PHOTOS} 张自动拼图</span>
        </button>
      </div>
      <div class="cp-cell-bar" data-cell-bar hidden>
        <span class="cp-cell-name" data-cell-name></span>
        <input type="range" min="1" max="3" step="0.01" data-cell="zoom" aria-label="缩放这一格" />
        <output class="cp-value" data-out="zoom"></output>
        <button type="button" class="cp-link" data-act="reset-cell">重置</button>
      </div>
      <p class="cp-stage-hint" data-stage-hint hidden>拖动照片调整取景，滚轮缩放</p>
      <p class="cover-warn" data-warn hidden></p>
    </div>

    <div class="cp-panel">
      <div class="cp-tabs" role="tablist" aria-label="编辑">
        <button type="button" role="tab" id="${uid}-tab-photos" aria-controls="${uid}-photos" data-tab="photos">照片<span class="cp-badge" data-count></span></button>
        <button type="button" role="tab" id="${uid}-tab-style" aria-controls="${uid}-style" data-tab="style">样式</button>
        <button type="button" role="tab" id="${uid}-tab-text" aria-controls="${uid}-text" data-tab="text">文字</button>
      </div>

      <div class="cp-scroll">
        <section class="cp-page" role="tabpanel" id="${uid}-photos" aria-labelledby="${uid}-tab-photos" data-page="photos">
          <div class="cp-card">
            <div class="cp-card-head">
              <span class="cp-card-title">已选照片</span>
              <span class="cp-card-meta" data-tray-meta></span>
            </div>
            <div class="cp-tray" data-tray role="list" aria-label="已选照片，按顺序填进格子"></div>
            <p class="cp-note">拖动缩略图排序；选中后按 ← → 调整顺序，Delete 移出。</p>
            <input type="file" accept="image/*" multiple hidden data-file />
          </div>
          ${
            docImages.length
              ? `<div class="cp-card">
                   <div class="cp-card-head">
                     <span class="cp-card-title">从这篇图文里选</span>
                     <span class="cp-card-meta">点一下加入 / 移出</span>
                   </div>
                   <div class="cp-doc-strip" data-doc-strip></div>
                 </div>`
              : ""
          }
        </section>

        <section class="cp-page" role="tabpanel" id="${uid}-style" aria-labelledby="${uid}-tab-style" data-page="style" hidden>
          <div class="cp-empty" data-when="none">先在「照片」里加图，这里再选版式。</div>

          <div class="cp-card" data-when="single">
            <div class="cp-card-head"><span class="cp-card-title">边框</span></div>
            <div class="cp-tiles" data-group="frame" role="radiogroup" aria-label="边框">
              ${Object.entries(FRAME_STYLES).map(([id, f]) => frameTile(id, f)).join("")}
            </div>
            <div data-when="framed">${sliderRow("边宽", "frameWidth", 8, 160, 2, "px")}</div>
          </div>

          <div class="cp-card" data-when="collage">
            <div class="cp-card-head">
              <span class="cp-card-title">拼图版式</span>
              <span class="cp-card-meta" data-layout-note></span>
            </div>
            <div class="cp-tiles" data-group="layout" role="radiogroup" aria-label="拼图版式">
              ${Object.entries(COLLAGE_LAYOUTS).map(([id, l]) => layoutTile(id, l)).join("")}
            </div>
            ${sliderRow("间距", "gap", 0, 48, 1, "px")}
            ${switchRow("四周也留边", "outer")}
          </div>

          <div class="cp-card" data-when="any">
            <div class="cp-card-head"><span class="cp-card-title">底色</span></div>
            ${swatchesHtml("background", "底色", BACKGROUNDS.map((b) => ({ val: b.id, color: b.color, label: b.label })))}
            <div data-when="rounded">${sliderRow("圆角", "radius", 0, 48, 1, "px")}</div>
          </div>
        </section>

        <section class="cp-page" role="tabpanel" id="${uid}-text" aria-labelledby="${uid}-tab-text" data-page="text" hidden>
          <div class="cp-card">
            <div class="cp-card-head">
              <span class="cp-card-title">内容</span>
              <span class="cp-card-meta">留空就不画</span>
            </div>
            <textarea class="cover-input cp-textarea" data-field="text" rows="2" maxlength="60" placeholder="主标题，回车换行，最多 ${MAX_TEXT_LINES} 行" aria-label="主标题"></textarea>
            <input class="cover-input" data-field="sub" type="text" maxlength="60" placeholder="副标题，可留空" aria-label="副标题" />
          </div>

          <div class="cp-card">
            <div class="cp-card-head"><span class="cp-card-title">排版</span></div>
            <div class="cp-layout-row">
              <div class="cp-layout-pad">
                <span class="cp-mini-label">位置</span>
                ${padHtml("textPos", "文字位置")}
              </div>
              <div class="cp-layout-side">
                <span class="cp-mini-label">字体</span>
                <div class="seg" data-group="textFont" role="radiogroup" aria-label="字体">
                  <button type="button" role="radio" aria-checked="false" data-val="sans">黑体</button>
                  <button type="button" role="radio" aria-checked="false" data-val="serif">衬线</button>
                </div>
                ${sliderRow("大小", "textSize", 10, 90, 1, "%")}
              </div>
            </div>
            <span class="cp-mini-label">颜色</span>
            ${swatchesHtml("textColor", "文字颜色", TEXT_SWATCHES, { auto: true })}
          </div>

          <div class="cp-card">
            ${switchRow("阴影", "shadowOn", "让字从照片上浮出来")}
            <div class="cp-shadow" data-when="shadow">
              <div class="cp-layout-row">
                <div class="cp-layout-pad">
                  <span class="cp-mini-label">方向</span>
                  ${padHtml("shadowDir", "阴影方向")}
                </div>
                <div class="cp-layout-side">
                  ${sliderRow("距离", "shadowDistance", 0, 60, 1, "px")}
                  ${sliderRow("模糊", "shadowBlur", 0, 80, 1, "px")}
                  ${sliderRow("扩散", "shadowSpread", 0, 24, 1, "px")}
                </div>
              </div>
              <span class="cp-mini-label">颜色</span>
              ${swatchesHtml("shadowColor", "阴影颜色", SHADOW_SWATCHES)}
              ${sliderRow("不透明度", "shadowOpacity", 0, 100, 1, "%")}
            </div>
          </div>
        </section>
      </div>
    </div>`;

  const $ = (sel) => el.querySelector(sel);
  const canvas = $(".cover-photo-canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const dropBtn = $(".cp-drop");
  const stageHint = $("[data-stage-hint]");
  const warn = $("[data-warn]");
  const tray = $("[data-tray]");
  const trayMeta = $("[data-tray-meta]");
  const countBadge = $("[data-count]");
  const fileInput = $("[data-file]");
  const docStrip = $("[data-doc-strip]");
  const layoutNote = $("[data-layout-note]");
  const cellBar = $("[data-cell-bar]");
  const cellName = $("[data-cell-name]");
  const zoomInput = $('[data-cell="zoom"]');
  const scroller = $(".cp-scroll");
  const tabs = [...el.querySelectorAll('[role="tab"]')];

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const previewScale = (PREVIEW_W / COVER_W) * dpr;
  canvas.width = Math.round(COVER_W * previewScale);
  canvas.height = Math.round(COVER_H * previewScale);

  /* ---------------- 状态 → 界面 ---------------- */

  const isSingle = () => photos.length === 1;
  const isCollage = () => photos.length > 1;
  const usedCount = () => (isSingle() ? 1 : Math.min(photos.length, layoutSlots(style.layout)));

  function showTab(next, { focus = false } = {}) {
    tabs.forEach((t) => {
      const on = t.dataset.tab === next;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    el.querySelectorAll("[data-page]").forEach((p) => {
      p.hidden = p.dataset.page !== next;
    });
    scroller.scrollTop = 0;
  }

  function syncForm() {
    // 单选组：分段、色块、九宫格、版式示意图
    el.querySelectorAll("[data-group]").forEach((group) => {
      const key = group.dataset.group;
      const val = String(style[key]).toLowerCase();
      let hit = false;
      group.querySelectorAll("button[data-val]").forEach((b) => {
        const on = b.dataset.val.toLowerCase() === val;
        if (on) hit = true;
        b.classList.toggle("active", on);
        b.setAttribute("aria-checked", on ? "true" : "false");
      });
      // 自定义颜色：值不在色块里时，自定义那格算选中
      const custom = group.querySelector(".is-custom");
      if (custom) {
        const input = custom.querySelector("input[type=color]");
        const isHex = /^#[0-9a-f]{6}$/i.test(style[key]);
        custom.classList.toggle("active", !hit && isHex);
        if (!hit && isHex) {
          input.value = style[key].toLowerCase();
          custom.style.setProperty("--picked", style[key]);
        } else {
          custom.style.removeProperty("--picked");
        }
      }
    });
    // 张数不够的拼图版式不能选
    el.querySelectorAll('[data-group="layout"] button[data-val]').forEach((b) => {
      const need = layoutSlots(b.dataset.val);
      const short = photos.length < need;
      b.disabled = short;
      b.title = short ? `需要 ${need} 张，现在 ${photos.length} 张` : COLLAGE_LAYOUTS[b.dataset.val].note;
    });
    el.querySelectorAll("[data-field]").forEach((input) => {
      const k = input.dataset.field;
      if (input.type === "checkbox") input.checked = !!style[k];
      else if (input.type === "range" || document.activeElement !== input) input.value = String(style[k]);
    });
    el.querySelectorAll("output[data-out]").forEach((o) => {
      const k = o.dataset.out;
      if (k === "zoom") return;
      o.textContent = `${style[k]}${o.dataset.unit || ""}`;
    });
    el.querySelectorAll("[data-when]").forEach((node) => {
      const w = node.dataset.when;
      let show = true;
      if (w === "single") show = isSingle();
      else if (w === "collage") show = isCollage();
      else if (w === "any") show = photos.length > 0;
      else if (w === "none") show = photos.length === 0;
      else if (w === "framed") show = isSingle() && style.frame !== "full";
      else if (w === "rounded") show = !(isSingle() && style.frame === "full");
      else if (w === "shadow") show = !!style.shadowOn;
      node.hidden = !show;
    });
    if (isCollage()) {
      const extra = photos.length - layoutSlots(style.layout);
      layoutNote.textContent = extra > 0 ? `只用前 ${layoutSlots(style.layout)} 张` : COLLAGE_LAYOUTS[style.layout].note;
    }
    countBadge.textContent = photos.length ? String(photos.length) : "";
    trayMeta.textContent = `${photos.length} / ${MAX_COVER_PHOTOS}`;
    dropBtn.hidden = photos.length > 0 || loading > 0;
    syncCellBar();
    renderWarn();
  }

  function syncCellBar() {
    const p = selected != null ? photos[selected] : null;
    const visible = !!p && selected < usedCount();
    cellBar.hidden = !visible;
    stageHint.hidden = photos.length === 0 || visible;
    if (!visible) return;
    cellName.textContent = isSingle() ? "照片" : `第 ${selected + 1} 格`;
    zoomInput.value = String(p.frame.zoom);
    $('output[data-out="zoom"]').textContent = `${p.frame.zoom.toFixed(2)}×`;
  }

  function renderWarn() {
    const hits = scanSignature(`${style.text}\n${style.sub}`);
    if (!hits.length) {
      warn.hidden = true;
      warn.textContent = "";
      return;
    }
    const words = [...new Set(hits.map((h) => h.match))].slice(0, 5).map((w) => `「${w}」`).join("");
    warn.textContent = `小红书可能判为导流：${words}。只提示，不拦截。`;
    warn.hidden = false;
  }

  function renderTray() {
    tray.innerHTML = "";
    photos.forEach((p, i) => {
      const unused = i >= usedCount();
      const item = document.createElement("div");
      item.className = "cp-tray-item" + (unused ? " is-unused" : "") + (i === selected ? " is-selected" : "");
      item.setAttribute("role", "listitem");
      item.draggable = true;
      item.dataset.index = String(i);
      item.innerHTML = `
        <button type="button" class="cp-tray-thumb" aria-label="第 ${i + 1} 张：${escapeHtml(p.name)}${unused ? "（不进图）" : ""}" title="${escapeHtml(p.name)}">
          <img src="${p.thumb}" alt="" />
          <span class="cp-tray-no">${i + 1}</span>
        </button>
        <button type="button" class="cp-tray-del" data-del="${i}" aria-label="移出第 ${i + 1} 张" title="移出">×</button>`;
      tray.appendChild(item);
    });
    if (photos.length < MAX_COVER_PHOTOS) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "cp-tray-add";
      add.dataset.act = "upload";
      add.innerHTML = `<span aria-hidden="true">＋</span>${photos.length ? "添加" : "上传图片"}`;
      tray.appendChild(add);
    }
    if (docStrip) {
      const inUse = new Set(photos.map((p) => p.docId).filter(Boolean));
      docStrip.querySelectorAll("button[data-doc]").forEach((b) => {
        const on = inUse.has(b.dataset.doc);
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
  }

  function draw() {
    drawQueued = false;
    if (destroyed) return;
    if (!photos.length) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    drawPhotoCover(ctx, style, photos, { scale: previewScale, selected: selected != null && selected < usedCount() ? selected : null });
  }

  function queueDraw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(draw);
  }

  function refresh() {
    syncForm();
    renderTray();
    queueDraw();
    onState();
  }

  function changed({ save = true } = {}) {
    exported = false;
    if (save) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        writeStyle(style);
      }, SAVE_MS);
    }
    refresh();
  }

  /* ---------------- 照片进出 ---------------- */

  async function addBlobs(items) {
    const room = MAX_COVER_PHOTOS - photos.length;
    if (room <= 0) {
      setNote(`最多 ${MAX_COVER_PHOTOS} 张，先移出一张再加。`);
      return;
    }
    const take = items.slice(0, room);
    if (items.length > room) setNote(`最多 ${MAX_COVER_PHOTOS} 张，多出的 ${items.length - room} 张没加。`);
    loading += 1;
    syncForm();
    const before = photos.length;
    const failed = [];
    for (const it of take) {
      try {
        const source = await loadPhotoBitmap(it.blob);
        if (destroyed) {
          source.close();
          break;
        }
        const thumb = await thumbOf(source);
        photos.push({
          key: `p${++photoSeq}`,
          source,
          width: source.width,
          height: source.height,
          thumb,
          name: it.name || `照片 ${photos.length + 1}`,
          docId: it.docId,
          frame: { zoom: 1, fx: 0.5, fy: 0.5 }
        });
      } catch (e) {
        failed.push(it.name || "一张图");
      }
    }
    loading -= 1;
    if (destroyed) return;
    if (failed.length) setNote(`有 ${failed.length} 张读不出来（可能不是图片或格式不支持），已跳过。`);
    if (photos.length !== before && (!layoutPicked || photos.length < layoutSlots(style.layout))) {
      style.layout = defaultLayoutFor(photos.length);
    }
    changed({ save: false });
  }

  async function thumbOf(bitmap) {
    const k = 160 / Math.max(bitmap.width, bitmap.height);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bitmap.width * k));
    c.height = Math.max(1, Math.round(bitmap.height * k));
    c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.8);
  }

  function removeAt(i) {
    const [gone] = photos.splice(i, 1);
    if (gone && gone.source && typeof gone.source.close === "function") gone.source.close();
    if (selected != null) {
      if (selected === i) selected = null;
      else if (selected > i) selected -= 1;
    }
    if (photos.length > 1 && (!layoutPicked || photos.length < layoutSlots(style.layout))) style.layout = defaultLayoutFor(photos.length);
    changed({ save: false });
  }

  function move(from, to) {
    if (from === to || from < 0 || to < 0 || from >= photos.length || to >= photos.length) return;
    const [p] = photos.splice(from, 1);
    photos.splice(to, 0, p);
    if (selected === from) selected = to;
    else if (selected != null) {
      if (from < selected && to >= selected) selected -= 1;
      else if (from > selected && to <= selected) selected += 1;
    }
    changed({ save: false });
  }

  if (docStrip) {
    docStrip.innerHTML = docImages
      .map((im, i) => {
        const id = String(im.id || `doc-${i}`);
        return `<button type="button" class="cp-doc-thumb" data-doc="${escapeHtml(id)}" data-i="${i}" aria-pressed="false" title="${escapeHtml(im.filename || `第 ${i + 1} 张`)}"><img src="${im.dataUrl}" alt="图文第 ${i + 1} 张" /></button>`;
      })
      .join("");
    docStrip.addEventListener("click", async (e) => {
      const b = e.target.closest("button[data-doc]");
      if (!b) return;
      const id = b.dataset.doc;
      const at = photos.findIndex((p) => p.docId === id);
      if (at >= 0) {
        removeAt(at);
        return;
      }
      const im = docImages[Number(b.dataset.i)];
      try {
        const blob = await (await fetch(im.dataUrl)).blob();
        await addBlobs([{ blob, name: im.filename || "图文里的图", docId: id }]);
      } catch (err) {
        setNote("这张图读不出来，换一张试试。");
      }
    });
  }

  /* ---------------- 事件：标签页 ---------------- */

  tabs.forEach((t, i) => {
    t.addEventListener("click", () => showTab(t.dataset.tab));
    t.addEventListener("keydown", (e) => {
      let j = null;
      if (e.key === "ArrowRight") j = (i + 1) % tabs.length;
      if (e.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
      if (e.key === "Home") j = 0;
      if (e.key === "End") j = tabs.length - 1;
      if (j == null) return;
      e.preventDefault();
      showTab(tabs[j].dataset.tab, { focus: true });
    });
  });

  /* ---------------- 事件：表单 ---------------- */

  el.addEventListener("click", (e) => {
    if (e.target.closest('[data-act="upload"], [data-act="upload-empty"]')) fileInput.click();
  });
  fileInput.addEventListener("change", () => {
    const files = [...(fileInput.files || [])].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|avif|bmp|heic)$/i.test(f.name));
    fileInput.value = "";
    if (files.length) addBlobs(files.map((f) => ({ blob: f, name: f.name })));
  });

  el.querySelectorAll("[data-group]").forEach((group) => {
    group.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-val]");
      if (!b || b.disabled || !group.contains(b)) return;
      style[group.dataset.group] = b.dataset.val;
      if (group.dataset.group === "layout") layoutPicked = true;
      changed();
    });
    // 方向键在组里移动并选中（和原生单选一样）；九宫格按上下左右走
    group.addEventListener("keydown", (e) => {
      const btns = [...group.querySelectorAll("button[data-val]:not(:disabled)")];
      const i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      const cols = group.classList.contains("cp-pad") ? 3 : btns.length;
      let j = null;
      if (e.key === "ArrowRight") j = Math.min(btns.length - 1, i + 1);
      if (e.key === "ArrowLeft") j = Math.max(0, i - 1);
      if (e.key === "ArrowDown") j = Math.min(btns.length - 1, i + cols);
      if (e.key === "ArrowUp") j = Math.max(0, i - cols);
      if (j == null || j === i) return;
      e.preventDefault();
      btns[j].focus();
      btns[j].click();
    });
  });

  el.querySelectorAll("input[data-color-for]").forEach((input) => {
    input.addEventListener("input", () => {
      style[input.dataset.colorFor] = input.value;
      changed();
    });
  });

  el.querySelectorAll("[data-field]").forEach((input) => {
    const k = input.dataset.field;
    const onEdit = () => {
      if (input.type === "checkbox") style[k] = input.checked;
      else if (input.type === "range") style[k] = Number(input.value);
      else if (k === "text") style[k] = input.value.split("\n").slice(0, MAX_TEXT_LINES).join("\n");
      else style[k] = input.value;
      changed();
    };
    input.addEventListener("input", onEdit);
    if (input.type === "checkbox") input.addEventListener("change", onEdit);
    // 主标题最多 3 行：已经 3 行时回车不再换行
    if (k === "text") {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.isComposing && input.value.split("\n").length >= MAX_TEXT_LINES) e.preventDefault();
      });
    }
  });

  zoomInput.addEventListener("input", () => {
    const p = selected != null ? photos[selected] : null;
    if (!p) return;
    p.frame.zoom = Number(zoomInput.value) || 1;
    exported = false;
    syncCellBar();
    queueDraw();
  });

  $('[data-act="reset-cell"]').addEventListener("click", () => {
    const p = selected != null ? photos[selected] : null;
    if (!p) return;
    p.frame = { zoom: 1, fx: 0.5, fy: 0.5 };
    exported = false;
    syncCellBar();
    queueDraw();
  });

  /* ---------------- 事件：缩略图排序 / 移出 ---------------- */

  tray.addEventListener("click", (e) => {
    const del = e.target.closest("[data-del]");
    if (del) {
      removeAt(Number(del.dataset.del));
      return;
    }
    const item = e.target.closest(".cp-tray-item");
    if (!item) return;
    const i = Number(item.dataset.index);
    selected = selected === i ? null : i;
    renderTray();
    syncCellBar();
    queueDraw();
  });

  tray.addEventListener("keydown", (e) => {
    const item = e.target.closest(".cp-tray-item");
    if (!item || !e.target.classList.contains("cp-tray-thumb")) return;
    const i = Number(item.dataset.index);
    let to = null;
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") to = i - 1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") to = i + 1;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeAt(i);
      const next = tray.querySelectorAll(".cp-tray-thumb")[Math.min(i, photos.length - 1)];
      if (next) next.focus();
      return;
    }
    if (to == null || to < 0 || to >= photos.length) return;
    e.preventDefault();
    move(i, to);
    const again = tray.querySelectorAll(".cp-tray-thumb")[to];
    if (again) again.focus();
  });

  let dragFrom = null;
  tray.addEventListener("dragstart", (e) => {
    const item = e.target.closest(".cp-tray-item");
    if (!item) return;
    dragFrom = Number(item.dataset.index);
    item.classList.add("is-dragging");
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", String(dragFrom));
    } catch (err) {
      /* ignore */
    }
  });
  tray.addEventListener("dragover", (e) => {
    if (dragFrom == null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    tray.querySelectorAll(".is-drop-target").forEach((n) => n.classList.remove("is-drop-target"));
    const over = e.target.closest(".cp-tray-item");
    if (over) over.classList.add("is-drop-target");
  });
  tray.addEventListener("drop", (e) => {
    if (dragFrom == null) return;
    e.preventDefault();
    const item = e.target.closest(".cp-tray-item");
    const to = item ? Number(item.dataset.index) : photos.length - 1;
    const from = dragFrom;
    dragFrom = null;
    move(from, to);
  });
  tray.addEventListener("dragend", () => {
    dragFrom = null;
    tray.querySelectorAll(".is-dragging, .is-drop-target").forEach((n) => n.classList.remove("is-dragging", "is-drop-target"));
  });

  // 把文件直接拖进预览区也能加
  const stage = $(".cover-photo-stage");
  stage.addEventListener("dragover", (e) => {
    if (dragFrom != null) return;
    if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) {
      e.preventDefault();
      stage.classList.add("is-drop");
    }
  });
  stage.addEventListener("dragleave", () => stage.classList.remove("is-drop"));
  stage.addEventListener("drop", (e) => {
    stage.classList.remove("is-drop");
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    const files = [...e.dataTransfer.files].filter((f) => /^image\//.test(f.type));
    if (files.length) addBlobs(files.map((f) => ({ blob: f, name: f.name })));
  });

  /* ---------------- 事件：预览里拖动取景 / 滚轮缩放 ---------------- */

  /** 指针位置 → 1080×1440 坐标 */
  function toCover(e) {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * COVER_W, y: ((e.clientY - r.top) / r.height) * COVER_H };
  }

  function hitCell(pt) {
    const cells = cellRects(style, usedCount());
    return cells.findIndex((c) => pt.x >= c.x && pt.x <= c.x + c.w && pt.y >= c.y && pt.y <= c.y + c.h);
  }

  let drag = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (!photos.length || e.button !== 0) return;
    const pt = toCover(e);
    const i = hitCell(pt);
    if (i < 0) return;
    e.preventDefault();
    if (selected !== i) {
      selected = i;
      renderTray();
      syncCellBar();
      queueDraw();
    }
    const p = photos[i];
    const cell = cellRects(style, usedCount())[i];
    const at = coverPlacement(p, cell, p.frame);
    drag = { id: e.pointerId, start: pt, fx: p.frame.fx, fy: p.frame.fy, spareX: at.spareX, spareY: at.spareY, p };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (err) {
      /* 拿不到捕获也照样能拖，只是指针出了画布就停 */
    }
    canvas.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const pt = toCover(e);
    const dx = pt.x - drag.start.x;
    const dy = pt.y - drag.start.y;
    // 往右拖 = 照片往右走 = 左边露出更多 = fx 变小
    if (drag.spareX > 0.5) drag.p.frame.fx = Math.min(1, Math.max(0, drag.fx - dx / drag.spareX));
    if (drag.spareY > 0.5) drag.p.frame.fy = Math.min(1, Math.max(0, drag.fy - dy / drag.spareY));
    exported = false;
    queueDraw();
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    canvas.classList.remove("is-dragging");
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!photos.length) return;
      const i = hitCell(toCover(e));
      if (i < 0) return;
      e.preventDefault();
      const p = photos[i];
      p.frame.zoom = Math.min(3, Math.max(1, p.frame.zoom * (e.deltaY < 0 ? 1.06 : 1 / 1.06)));
      if (selected !== i) {
        selected = i;
        renderTray();
      }
      exported = false;
      syncCellBar();
      queueDraw();
    },
    { passive: false }
  );

  /* ---------------- 对外 ---------------- */

  showTab("photos");
  refresh();

  return {
    el,
    focusTarget: () => (photos.length ? tabs[0] : dropBtn),
    ready: () => photos.length > 0 && loading === 0,
    isDirty: () => !destroyed && photos.length > 0 && !exported,
    count: () => photos.length,
    async exportBlob() {
      if (!photos.length) throw new Error("还没选照片");
      return exportPhotoCover(style, photos);
    },
    /** 出图成功后调用：关窗不再追问 */
    markExported() {
      exported = true;
      clearTimeout(saveTimer);
      saveTimer = null;
      writeStyle(style);
    },
    fileBase: () => (style.text || "").split("\n")[0].trim() || (isSingle() ? "封面" : "拼图封面"),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (saveTimer) {
        clearTimeout(saveTimer);
        writeStyle(style);
      }
      photos.forEach((p) => p.source && typeof p.source.close === "function" && p.source.close());
      photos = [];
    }
  };
}
