/**
 * 墨川 inkstream — 系列封面（#8）
 *
 * 固定栏目每期只填标题、副标题和期号，一次出两张图：
 *   3:4 封面  1080×1440（排版 360×480，3 倍）
 *   公众号头图 900×383（排版 900×383，1 倍）
 *
 * 模板只存文字参数（栏目名、版式、配色、署名、角标、上次期号）在
 * localStorage "inkstream:cover-series:v1"，不存图片、不上传。
 *
 * 规矩：
 *   - 署名和角标默认为空，图片里不会自动出现作者信息或墨川标识。
 *   - 头图的 1:1 安全区虚线只画在预览上，不进导出的图片。
 *   - 标题 / 署名 / 角标里有导流字样时，只在 3:4 预览上提示，不拦截。
 */

import { renderHtmlToImage, blobToDataUrl, downloadBlob, CARD_FONT_STACK, CARD_SERIF_STACK } from "./raster.js";
import { themeStyles, getDefaultThemeId, listThemes } from "./themes.js";
import { safeFileName } from "./export.js";
import { scanSignature } from "../shared/drainage.js";

const STORE_KEY = "inkstream:cover-series:v1";

const LAYOUTS = {
  poster: { label: "大字报", note: "大标题、留白多，适合观点和金句" },
  memo: { label: "备忘录", note: "纸张底色、横线，适合清单和教程" },
  numbered: { label: "编号", note: "期号放大，适合固定栏目连载" }
};

const THEME_PALETTES = [
  { id: "white", label: "白", bg: "#ffffff" },
  { id: "cream", label: "米", bg: "#f8f5ee" },
  { id: "gray", label: "灰", bg: "#f2f2f0" },
  { id: "ink", label: "墨", bg: "#23241f" }
];

const DEFAULT_TEMPLATE = {
  column: "",
  layout: "poster",
  colorMode: "theme",
  themeId: "",
  accent: "#2383e2",
  background: "white",
  signature: "",
  corner: "",
  issue: 0
};

function readTemplate() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    const out = { ...DEFAULT_TEMPLATE, ...(raw && typeof raw === "object" ? raw : {}) };
    if (!LAYOUTS[out.layout]) out.layout = "poster";
    if (!["theme", "custom"].includes(out.colorMode)) out.colorMode = "theme";
    if (!THEME_PALETTES.some((p) => p.id === out.background)) out.background = "white";
    out.issue = Math.max(0, Number(out.issue) || 0);
    return out;
  } catch (e) {
    return { ...DEFAULT_TEMPLATE };
  }
}

function writeTemplate(t) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(t));
  } catch (e) {
    /* 写不进去就下次回到默认 */
  }
}

function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 期号：1 → 01；三位以上原样 */
function issueText(n) {
  const v = Math.max(0, Number(n) || 0);
  return v < 100 ? String(v).padStart(2, "0") : String(v);
}

function paletteOf(tpl) {
  const theme = themeStyles(tpl.themeId || getDefaultThemeId());
  const bgPreset = THEME_PALETTES.find((p) => p.id === tpl.background) || THEME_PALETTES[0];
  const dark = bgPreset.id === "ink";
  return {
    accent: tpl.colorMode === "custom" ? tpl.accent : theme.accent || "#2383e2",
    ink: dark ? "#f3f0e8" : theme.textColor || "#37352f",
    heading: dark ? "#ffffff" : theme.heading || "#1d1d1b",
    muted: dark ? "rgba(243,240,232,.62)" : "rgba(55,53,47,.52)",
    line: dark ? "rgba(243,240,232,.22)" : "rgba(55,53,47,.14)",
    bg: bgPreset.bg,
    serif: /Songti|Serif/i.test(String(theme.body || "")),
    dark
  };
}

function fontFor(pal) {
  return pal.serif ? CARD_SERIF_STACK : CARD_FONT_STACK;
}

/* ------------------------------------------------------------------ */
/* 3:4 封面                                                            */
/* ------------------------------------------------------------------ */

function coverHtml(tpl, episode, pal) {
  const title = String(episode.title || "").trim() || "这一期的标题";
  const subtitle = String(episode.subtitle || "").trim();
  const column = String(tpl.column || "").trim() || "栏目名";
  const signature = String(tpl.signature || "").trim();
  const corner = String(tpl.corner || "").trim();
  const no = issueText(episode.issue);
  const dark = pal.dark;
  const titleSize = title.length > 24 ? 23 : title.length > 18 ? 26 : title.length > 14 ? 29 : title.length > 9 ? 32 : title.length > 6 ? 34 : 38;

  if (tpl.layout === "memo") {
    return `
      <div style="box-sizing:border-box;width:360px;height:480px;padding:34px 30px 28px;background:${pal.bg};color:${pal.ink};font-family:${fontFor(
        pal
      )};position:relative;overflow:hidden;display:flex;flex-direction:column;">
        <div style="position:absolute;left:0;right:0;top:0;height:10px;background:${pal.accent};opacity:.9;"></div>
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:10.5px;letter-spacing:2.4px;color:${
          pal.muted
        };">
          <span>${escapeHtml(column)}</span><span>${escapeHtml(corner || "MEMO")}</span>
        </div>
        <div style="flex:1;display:flex;flex-direction:column;justify-content:center;padding:18px 0 12px;">
          <div style="width:34px;height:3px;background:${pal.accent};border-radius:2px;margin-bottom:20px;"></div>
          <div style="font-size:${titleSize}px;font-weight:800;line-height:1.3;letter-spacing:.4px;color:${
            pal.heading
          };">${escapeHtml(title)}</div>
          ${
            subtitle
              ? `<div style="margin-top:18px;font-size:13px;line-height:1.8;color:${pal.muted};border-left:2px solid ${pal.accent};padding-left:12px;">${escapeHtml(
                  subtitle
                )}</div>`
              : ""
          }
        </div>
        <div style="border-top:1px solid ${pal.line};padding-top:14px;display:flex;align-items:flex-end;justify-content:space-between;">
          <span style="font-size:11px;letter-spacing:1.6px;color:${pal.muted};">${escapeHtml(
            signature || ""
          )}</span>
          <span style="font-size:26px;font-weight:800;line-height:1;color:${pal.accent};letter-spacing:1px;">${no}</span>
        </div>
        <div style="position:absolute;left:30px;right:30px;bottom:74px;height:1px;background:${pal.line};opacity:.6;"></div>
      </div>`;
  }

  if (tpl.layout === "numbered") {
    return `
      <div style="box-sizing:border-box;width:360px;height:480px;padding:32px 30px 28px;background:${pal.bg};color:${pal.ink};font-family:${fontFor(
        pal
      )};position:relative;overflow:hidden;display:flex;flex-direction:column;">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;">
          <div style="font-size:10.5px;letter-spacing:2.4px;color:${pal.muted};padding-top:8px;">${escapeHtml(
            column
          )}</div>
          <div style="font-size:74px;font-weight:800;line-height:.86;color:${pal.accent};letter-spacing:-2px;opacity:.95;">${no}</div>
        </div>
        <div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;padding-bottom:20px;">
          <div style="font-size:${titleSize}px;font-weight:800;line-height:1.3;letter-spacing:.4px;color:${
            headingColor(pal)
          };">${escapeHtml(title)}</div>
          ${
            subtitle
              ? `<div style="margin-top:16px;font-size:12.5px;line-height:1.8;color:${pal.muted};">${escapeHtml(
                  subtitle
                )}</div>`
              : ""
          }
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;border-top:1px solid ${
          pal.line
        };padding-top:13px;">
          <span style="font-size:10.5px;letter-spacing:1.6px;color:${pal.muted};">${escapeHtml(
            signature || corner || ""
          )}</span>
          <span style="font-size:10.5px;letter-spacing:1.6px;color:${pal.muted};">${escapeHtml(corner || "")}</span>
        </div>
      </div>`;
  }

  // poster（默认）
  return `
    <div style="box-sizing:border-box;width:360px;height:480px;padding:38px 34px 30px;background:${pal.bg};color:${pal.ink};font-family:${fontFor(
      pal
    )};position:relative;overflow:hidden;display:flex;flex-direction:column;">
      <div style="position:absolute;right:-26px;top:54px;font-size:210px;font-weight:800;line-height:1;color:${
        pal.accent
      };opacity:.075;letter-spacing:-8px;pointer-events:none;">${no}</div>
      <div style="position:relative;font-size:10.5px;letter-spacing:3px;color:${pal.accent};font-weight:600;">${escapeHtml(
        column
      )}</div>
      <div style="position:relative;flex:1;display:flex;flex-direction:column;justify-content:center;padding:24px 0;">
        <div style="font-size:${titleSize}px;font-weight:800;line-height:1.28;letter-spacing:-.2px;color:${
          headingColor(pal)
        };">${escapeHtml(title)}</div>
        ${
          subtitle
            ? `<div style="margin-top:20px;font-size:13px;line-height:1.8;color:${pal.muted};max-width:270px;">${escapeHtml(
                subtitle
              )}</div>`
            : ""
        }
      </div>
      <div style="position:relative;display:flex;align-items:flex-end;justify-content:space-between;gap:16px;">
        <span style="font-size:11px;letter-spacing:1.4px;color:${pal.muted};">${escapeHtml(
          signature || corner || ""
        )}</span>
        <span style="font-size:11px;letter-spacing:2px;color:${pal.muted};white-space:nowrap;">NO.${no}</span>
      </div>
    </div>`;
}

function headingColor(pal) {
  return pal.heading;
}

/* ------------------------------------------------------------------ */
/* 900×383 公众号头图                                                   */
/* ------------------------------------------------------------------ */

function headHtml(tpl, episode, pal) {
  const title = String(episode.title || "").trim() || "这一期的标题";
  const subtitle = String(episode.subtitle || "").trim();
  const column = String(tpl.column || "").trim() || "栏目名";
  const signature = String(tpl.signature || "").trim();
  const no = issueText(episode.issue);
  const titleSize = title.length > 26 ? 28 : title.length > 18 ? 32 : title.length > 12 ? 37 : 43;

  return `
    <div style="box-sizing:border-box;width:900px;height:383px;background:${pal.bg};color:${pal.ink};font-family:${fontFor(
      pal
    )};position:relative;overflow:hidden;">
      <div style="position:absolute;left:34px;top:112px;width:4px;height:160px;background:${pal.accent};border-radius:2px;"></div>
      <div style="position:absolute;right:44px;top:28px;font-size:112px;font-weight:800;line-height:1;color:${
        pal.accent
      };opacity:.1;letter-spacing:-5px;">${no}</div>
      <div style="position:absolute;left:0;right:0;top:0;bottom:0;display:flex;align-items:center;justify-content:center;">
        <div style="width:360px;text-align:center;">
          <div style="font-size:10.5px;letter-spacing:3.2px;color:${pal.accent};font-weight:600;margin-bottom:20px;">${escapeHtml(
            column
          )}</div>
          <div style="font-size:${titleSize}px;font-weight:800;line-height:1.28;letter-spacing:.2px;color:${
            pal.heading
          };">${escapeHtml(title)}</div>
          ${
            subtitle
              ? `<div style="margin-top:17px;font-size:13.5px;line-height:1.7;color:${pal.muted};">${escapeHtml(
                  subtitle
                )}</div>`
              : ""
          }
        </div>
      </div>
      <div style="position:absolute;left:34px;right:34px;bottom:26px;display:flex;align-items:flex-end;justify-content:space-between;font-size:10.5px;letter-spacing:1.5px;color:${
        pal.muted
      };">
        <span>${escapeHtml(signature || "")}</span>
        <span>NO.${no}</span>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* 弹窗                                                                */
/* ------------------------------------------------------------------ */

let openDialog = null;

/**
 * @param {object} args
 * @param {string} [args.currentTitle] 当前图文标题，用来预填本期标题
 * @param {(img:{dataUrl:string,filename:string,width:number,height:number})=>boolean|Promise<boolean>} args.onInsert
 * @param {(text:string)=>void} [args.toast]
 */
export function openCoverDialog(args = {}) {
  if (openDialog) openDialog.close();

  const toast = typeof args.toast === "function" ? args.toast : (t) => window.alert(t);
  const saved = readTemplate();
  const themes = listThemes();
  const fallbackTheme = themes[0] ? themes[0].id : getDefaultThemeId();
  const tpl = {
    ...saved,
    themeId: themes.some((t) => t.id === (saved.themeId || "")) ? saved.themeId : fallbackTheme,
    // 上一次生成过，下一次打开自动加一期；从没生成过就是第 1 期
    issue: saved.issue > 0 ? saved.issue + 1 : 1
  };
  const episode = {
    title: String(args.currentTitle || "").trim(),
    subtitle: "",
    issue: tpl.issue
  };
  let previewUrls = [];
  let renderSeq = 0;
  let renderTimer = null;
  let busy = false;
  let lastRendered = false;
  let lastCoverBlob = null;
  let lastHeadBlob = null;

  const mask = document.createElement("div");
  mask.className = "modal-mask cover-mask";
  mask.innerHTML = `
    <div class="modal cover-modal" role="dialog" aria-modal="true" aria-labelledby="cover-title">
      <div class="modal-head">
        <div>
          <h2 id="cover-title">做封面</h2>
          <p>固定栏目只填这一期的标题和期号，同时出小红书 3:4 封面和公众号头图。图片里不会出现作者信息或墨川标识。</p>
        </div>
        <button type="button" class="icon-btn" data-act="close" aria-label="关闭">×</button>
      </div>
      <div class="cover-body">
        <div class="cover-previews">
          <div class="cover-preview-card">
            <div class="cover-preview-label">3:4 封面 <span>1080×1440</span></div>
            <div class="cover-cover-wrap">
              <img class="cover-cover-img" alt="3:4 封面预览" />
              <div class="cover-empty">正在排版…</div>
            </div>
            <p class="cover-warn" data-warn="cover"></p>
          </div>
          <div class="cover-preview-card">
            <div class="cover-preview-label">公众号头图 <span>900×383</span></div>
            <div class="cover-head-wrap">
              <img class="cover-head-img" alt="公众号头图预览" />
              <div class="cover-head-empty">正在排版…</div>
              <div class="cover-safe" title="裁成 1:1 时的安全区"></div>
            </div>
            <p class="cover-hint">虚线是头图被裁成 1:1 时的安全区，只画在预览里，不进出图。头图下载后由你手动上传到公众号。</p>
          </div>
        </div>

        <div class="cover-form">
          <label class="cover-field">
            <span class="cover-label">栏目名</span>
            <input class="cover-input" data-field="column" type="text" maxlength="20" placeholder="例如：打工人 AI 技巧" />
          </label>
          <div class="cover-field">
            <span class="cover-label">版式</span>
            <div class="cover-seg" data-group="layout">
              ${Object.keys(LAYOUTS)
                .map(
                  (id) =>
                    `<button type="button" data-val="${id}" title="${LAYOUTS[id].note}">${LAYOUTS[id].label}</button>`
                )
                .join("")}
            </div>
            <p class="cover-hint" data-layout-note></p>
          </div>
          <div class="cover-field">
            <span class="cover-label">配色</span>
            <div class="cover-seg" data-group="colorMode">
              <button type="button" data-val="theme">取自主题</button>
              <button type="button" data-val="custom">自己选</button>
            </div>
            <div class="cover-color-row">
              <label class="cover-color">
                <span>主题</span>
                <select class="cover-select" data-field="themeId">
                  ${themes.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}</option>`).join("")}
                </select>
              </label>
              <label class="cover-color" data-custom-color>
                <span>强调色</span>
                <input class="cover-color-input" data-field="accent" type="color" />
              </label>
            </div>
            <div class="cover-seg cover-bg" data-group="background">
              ${THEME_PALETTES.map(
                (p) =>
                  `<button type="button" data-val="${p.id}" title="${p.label}"><i style="background:${p.bg}"></i>${p.label}</button>`
              ).join("")}
            </div>
          </div>

          <label class="cover-field">
            <span class="cover-label">这一期标题</span>
            <input class="cover-input" data-field="ep-title" type="text" maxlength="40" placeholder="这一期讲什么" />
          </label>
          <label class="cover-field">
            <span class="cover-label">副标题 <em>可留空</em></span>
            <input class="cover-input" data-field="ep-subtitle" type="text" maxlength="60" placeholder="一句补充说明" />
          </label>
          <label class="cover-field cover-field-issue">
            <span class="cover-label">期号</span>
            <input class="cover-input" data-field="ep-issue" type="number" min="0" max="999" step="1" />
            <span class="cover-hint">按上次生成 +1，也可以手动改</span>
          </label>
          <div class="cover-two">
            <label class="cover-field">
              <span class="cover-label">署名 <em>默认空</em></span>
              <input class="cover-input" data-field="signature" type="text" maxlength="24" placeholder="不填就不画" />
            </label>
            <label class="cover-field">
              <span class="cover-label">角标 <em>默认空</em></span>
              <input class="cover-input" data-field="corner" type="text" maxlength="16" placeholder="例如：专栏 / VOL.1" />
            </label>
          </div>
          <p class="cover-sign-warn" hidden></p>
        </div>
      </div>
      <div class="modal-foot cover-foot">
        <div class="cover-foot-note">模板存在本机；只有生成成功后才会记住这次期号。</div>
        <div class="modal-actions">
          <button type="button" class="btn" data-act="download-head">下载头图</button>
          <button type="button" class="btn" data-act="download-cover">下载 3:4</button>
          <button type="button" class="btn primary" data-act="insert">插入为第一张</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const $ = (sel) => mask.querySelector(sel);
  const coverImg = $(".cover-cover-img");
  const coverEmpty = $(".cover-empty");
  const headImg = $(".cover-head-img");
  const headEmpty = $(".cover-head-empty");
  const warnCover = $('[data-warn="cover"]');
  const signWarn = $(".cover-sign-warn");
  const layoutNote = $("[data-layout-note]");
  const btnInsert = $('[data-act="insert"]');
  const btnCover = $('[data-act="download-cover"]');
  const btnHead = $('[data-act="download-head"]');

  const fields = {
    column: $('[data-field="column"]'),
    themeId: $('[data-field="themeId"]'),
    accent: $('[data-field="accent"]'),
    title: $('[data-field="ep-title"]'),
    subtitle: $('[data-field="ep-subtitle"]'),
    issue: $('[data-field="ep-issue"]'),
    signature: $('[data-field="signature"]'),
    corner: $('[data-field="corner"]')
  };

  fields.column.value = tpl.column;
  fields.themeId.value = tpl.themeId;
  fields.accent.value = tpl.colorMode === "custom" ? tpl.accent : paletteOf(tpl).accent;
  fields.title.value = episode.title;
  fields.subtitle.value = episode.subtitle;
  fields.issue.value = String(episode.issue);
  fields.signature.value = tpl.signature;
  fields.corner.value = tpl.corner;

  function syncSegs() {
    mask.querySelectorAll(".cover-seg").forEach((seg) => {
      const group = seg.dataset.group;
      seg.querySelectorAll("button[data-val]").forEach((b) => {
        b.classList.toggle("active", b.dataset.val === tpl[group]);
      });
    });
    const custom = tpl.colorMode === "custom";
    const colorBox = $("[data-custom-color]");
    if (colorBox) colorBox.hidden = !custom;
    fields.themeId.disabled = custom;
    layoutNote.textContent = LAYOUTS[tpl.layout].note;
  }

  function currentEpisode() {
    return {
      title: fields.title.value,
      subtitle: fields.subtitle.value,
      issue: Math.max(0, Math.min(999, Number(fields.issue.value) || 0))
    };
  }

  function currentTemplate() {
    return {
      ...tpl,
      column: fields.column.value,
      themeId: fields.themeId.value,
      accent: fields.accent.value,
      signature: fields.signature.value,
      corner: fields.corner.value,
      issue: Math.max(0, Math.min(999, Number(fields.issue.value) || 0))
    };
  }

  function setBusy(on, label) {
    busy = on;
    [btnInsert, btnCover, btnHead].forEach((b) => {
      b.disabled = on || !lastRendered;
    });
    if (on && label) $(".cover-foot-note").textContent = label;
  }

  function revokePreviews() {
    previewUrls.forEach((url) => URL.revokeObjectURL(url));
    previewUrls = [];
  }

  function renderDrainage() {
    const text = [
      tpl.column,
      fields.title.value,
      fields.subtitle.value,
      fields.signature.value,
      fields.corner.value
    ].join("\n");
    const hits = scanSignature(text);
    if (!hits.length) {
      warnCover.textContent = "";
      warnCover.hidden = true;
      signWarn.hidden = true;
    } else {
      const words = [...new Set(hits.map((h) => h.match))].slice(0, 5).map((w) => `「${w}」`).join("");
      warnCover.textContent = `小红书可能判为导流：${words}。只提示，不拦截，要不要改由你决定。`;
      warnCover.hidden = false;
      signWarn.hidden = true;
    }
  }

  async function renderPreviews() {
    const seq = ++renderSeq;
    const tplNow = currentTemplate();
    const ep = currentEpisode();
    const pal = paletteOf(tplNow);
    const fontFamily = fontFor(pal);
    try {
      const [coverBlob, headBlob] = await Promise.all([
        renderHtmlToImage(coverHtml(tplNow, ep, pal), {
          width: 360,
          height: 480,
          scale: 1,
          format: "png",
          background: pal.bg,
          fontFamily
        }),
        renderHtmlToImage(headHtml(tplNow, ep, pal), {
          width: 900,
          height: 383,
          scale: 1,
          format: "png",
          background: pal.bg,
          fontFamily
        })
      ]);
      if (seq !== renderSeq || !mask.isConnected) return;
      revokePreviews();
      const coverUrl = URL.createObjectURL(coverBlob);
      const headUrl = URL.createObjectURL(headBlob);
      previewUrls = [coverUrl, headUrl];
      coverImg.src = coverUrl;
      headImg.src = headUrl;
      coverImg.hidden = false;
      headImg.hidden = false;
      coverEmpty.hidden = true;
      headEmpty.hidden = true;
      lastRendered = true;
      lastCoverBlob = coverBlob;
      lastHeadBlob = headBlob;
      setBusy(false);
      $(".cover-foot-note").textContent = "模板存在本机；只有生成成功后才会记住这次期号。";
      renderDrainage();
    } catch (err) {
      if (seq !== renderSeq) return;
      lastRendered = false;
      coverImg.hidden = true;
      headImg.hidden = true;
      coverEmpty.hidden = false;
      headEmpty.hidden = false;
      const msg = "预览没出来：" + (err && err.message ? err.message : String(err));
      coverEmpty.textContent = msg;
      headEmpty.textContent = msg;
      setBusy(false);
    }
  }

  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderPreviews, 220);
  }

  async function exportImages() {
    const tplNow = currentTemplate();
    const ep = currentEpisode();
    const pal = paletteOf(tplNow);
    const fontFamily = fontFor(pal);
    const [coverBlob, headBlob] = await Promise.all([
      renderHtmlToImage(coverHtml(tplNow, ep, pal), {
        width: 360,
        height: 480,
        scale: 3,
        format: "png",
        background: pal.bg,
        fontFamily
      }),
      renderHtmlToImage(headHtml(tplNow, ep, pal), {
        width: 900,
        height: 383,
        scale: 1,
        format: "png",
        background: pal.bg,
        fontFamily
      })
    ]);
    return { coverBlob, headBlob, tplNow, ep };
  }

  function commitIssue(tplNow) {
    writeTemplate({ ...tplNow, layout: tpl.layout, colorMode: tpl.colorMode, background: tpl.background });
  }

  async function download(kind) {
    if (busy || !lastRendered) return;
    setBusy(true, "正在出图…");
    try {
      const out = await exportImages();
      const base = safeFileName(fields.column.value || fields.title.value, "封面");
      const ep = `第${issueText(out.ep.issue)}期`;
      if (kind === "cover") {
        downloadBlob(out.coverBlob, `${base}-${ep}-3x4.png`);
      } else {
        downloadBlob(out.headBlob, `${base}-${ep}-头图900x383.png`);
      }
      commitIssue(out.tplNow);
      $(".cover-foot-note").textContent = "已下载。下次打开会从下一期开始，期号可以手动改。";
      setBusy(false);
    } catch (err) {
      $(".cover-foot-note").textContent = "出图失败：" + (err && err.message ? err.message : String(err));
      setBusy(false);
    }
  }

  async function insert() {
    if (busy || !lastRendered) return;
    setBusy(true, "正在出图并插入…");
    try {
      const out = await exportImages();
      const dataUrl = await blobToDataUrl(out.coverBlob);
      const img = {
        dataUrl,
        filename: `${safeFileName(fields.column.value || fields.title.value, "封面")}-${issueText(
          out.ep.issue
        )}.png`,
        width: 1080,
        height: 1440
      };
      const ok = await args.onInsert(img);
      if (!ok) {
        $(".cover-foot-note").textContent = "当前图文已经放满 18 张，先删掉一张再插入。";
        setBusy(false);
        return;
      }
      commitIssue(out.tplNow);
      toast("封面已插入为第一张");
      close();
    } catch (err) {
      $(".cover-foot-note").textContent = "插入失败：" + (err && err.message ? err.message : String(err));
      setBusy(false);
    }
  }

  function close() {
    clearTimeout(renderTimer);
    renderSeq += 1;
    revokePreviews();
    document.removeEventListener("keydown", onKey, true);
    mask.remove();
    if (openDialog && openDialog.mask === mask) openDialog = null;
  }

  function onKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }

  /* ---------- 事件 ---------- */
  mask.addEventListener("mousedown", (e) => {
    if (e.target === mask) close();
  });
  $('[data-act="close"]').addEventListener("click", close);
  btnInsert.addEventListener("click", insert);
  btnCover.addEventListener("click", () => download("cover"));
  btnHead.addEventListener("click", () => download("head"));

  mask.querySelectorAll(".cover-seg").forEach((seg) => {
    seg.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-val]");
      if (!btn) return;
      tpl[seg.dataset.group] = btn.dataset.val;
      syncSegs();
      renderDrainage();
      scheduleRender();
    });
  });

  Object.entries(fields).forEach(([key, input]) => {
    input.addEventListener("input", () => {
      if (key === "themeId") {
        tpl.themeId = input.value;
        if (tpl.colorMode === "theme") fields.accent.value = paletteOf(tpl).accent;
      }
      renderDrainage();
      scheduleRender();
    });
    input.addEventListener("change", () => {
      renderDrainage();
      scheduleRender();
    });
  });

  document.addEventListener("keydown", onKey, true);
  syncSegs();
  renderDrainage();
  setBusy(true, "正在排版…");
  scheduleRender();

  openDialog = { mask, close };
  return openDialog;
}
