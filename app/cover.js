/**
 * 墨川 — 系列封面（#8）
 *
 * 固定栏目每期只填标题、副标题和期号，一次出两张图：
 *   3:4 封面  1080×1440（排版 360×480，3 倍）
 *   公众号头图 900×383（排版 900×383，1 倍）
 *
 * 模板只存文字参数（栏目名、版式、配色、署名、角标、显不显示期号、上次期号）在
 * localStorage "inkstream:cover-series:v1"，不存图片、不上传。
 *
 * 规矩：
 *   - 署名和角标默认为空，图片里不会自动出现作者信息或墨川标识。
 *   - 留空的字段不画（UI-92）：栏目名、标题、副标题、署名、角标空着就不进图，留白一起收掉；
 *     标题空着时预览里画一个虚线占位框，只在预览里，导出的图里没有。期号可以勾「不显示期号」。
 *   - 头图的 1:1 安全区虚线只画在预览上，不进导出的图片。
 *   - 标题 / 署名 / 角标里有导流字样时，只在 3:4 预览上提示，不拦截。
 *   - 模板字段改了就防抖存进本机（UI-13）：误关弹窗也不丢；期号仍只在出图成功后才记住。
 *     这一期的标题、副标题改过还没出图时，点遮罩不关，Esc / × 先问「放弃这次修改？」。
 *
 * 两个入口（C5 / UI-93）：
 *   图文页：openCoverDialog({ currentTitle, onInsert, toast })            主按钮「插入为第一张」
 *   长文页：openCoverDialog({ context: "article", title, toast })         不显示「插入为第一张」，主按钮「下载头图」
 */

import { renderHtmlToImage, blobToDataUrl, downloadBlob, CARD_FONT_STACK, CARD_SERIF_STACK } from "./raster.js";
import { themeStyles, getDefaultThemeId, listThemes } from "./themes.js";
import { safeFileName } from "./export.js";
import { scanSignature } from "../shared/drainage.js";
import { pageToast } from "./delete-undo.js";
import { openModal } from "./push-dialog.js";
import { escapeHtml } from "../shared/text.js";
import { createPhotoCoverPanel } from "./cover-photo.js";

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
  showIssue: true,
  issue: 0
};

/** 标题空着时预览里的占位字（只画在预览里，导出时不画） */
const TITLE_PLACEHOLDER = "这一期的标题";

/** 模板字段改完多久写进本机 */
const TEMPLATE_SAVE_MS = 400;

function readTemplate() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    const out = { ...DEFAULT_TEMPLATE, ...(raw && typeof raw === "object" ? raw : {}) };
    if (!LAYOUTS[out.layout]) out.layout = "poster";
    if (!["theme", "custom"].includes(out.colorMode)) out.colorMode = "theme";
    if (!THEME_PALETTES.some((p) => p.id === out.background)) out.background = "white";
    out.showIssue = out.showIssue !== false;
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

/** 期号：1 → 01；三位以上原样 */
function issueText(n) {
  const v = Math.max(0, Number(n) || 0);
  return v < 100 ? String(v).padStart(2, "0") : String(v);
}

/** 要不要画期号：勾了「不显示期号」或期号留空 / 为 0 时都不画（UI-92） */
function issueShown(tpl, episode) {
  return tpl.showIssue !== false && (Number(episode.issue) || 0) > 0;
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

/**
 * 标题这一块：有字就照常画；空着时只在预览里画一个虚线占位框（明显不是正文），导出时什么都不画。
 * @param {string} title
 * @param {string} style  字号、行高、颜色等（不含 display）
 * @param {object} pal
 * @param {{ preview: boolean, inline?: boolean }} opts  inline：居中排版里用 inline-block，框只包住字
 */
function titleBlock(title, style, pal, { preview, inline = false }) {
  if (title) return `<div style="${style}">${escapeHtml(title)}</div>`;
  if (!preview) return "";
  return `<div style="${style}${inline ? "display:inline-block;" : "align-self:flex-start;"}color:${pal.muted};font-weight:500;border:1.5px dashed ${pal.muted};border-radius:6px;padding:2px 10px;">${TITLE_PLACEHOLDER}</div>`;
}

/* ------------------------------------------------------------------ */
/* 3:4 封面                                                            */
/* ------------------------------------------------------------------ */

function coverHtml(tpl, episode, pal, { preview = false } = {}) {
  const title = String(episode.title || "").trim();
  const subtitle = String(episode.subtitle || "").trim();
  const column = String(tpl.column || "").trim();
  const signature = String(tpl.signature || "").trim();
  const corner = String(tpl.corner || "").trim();
  const no = issueShown(tpl, episode) ? issueText(episode.issue) : "";
  const sizeBase = title || TITLE_PLACEHOLDER;
  const titleSize =
    sizeBase.length > 24 ? 23 : sizeBase.length > 18 ? 26 : sizeBase.length > 14 ? 29 : sizeBase.length > 9 ? 32 : sizeBase.length > 6 ? 34 : 38;

  if (tpl.layout === "memo") {
    // 角标留空就不画（以前留空时会画「MEMO」，和表单上的「默认空」对不上）
    const head =
      column || corner
        ? `<div style="display:flex;align-items:center;justify-content:space-between;font-size:10.5px;letter-spacing:2.4px;color:${pal.muted};">
          <span>${escapeHtml(column)}</span><span>${escapeHtml(corner)}</span>
        </div>`
        : "";
    const foot =
      signature || no
        ? `<div style="border-top:1px solid ${pal.line};padding-top:14px;display:flex;align-items:flex-end;justify-content:space-between;">
          <span style="font-size:11px;letter-spacing:1.6px;color:${pal.muted};">${escapeHtml(signature)}</span>
          <span style="font-size:26px;font-weight:800;line-height:1;color:${pal.accent};letter-spacing:1px;">${no}</span>
        </div>
        <div style="position:absolute;left:30px;right:30px;bottom:74px;height:1px;background:${pal.line};opacity:.6;"></div>`
        : "";
    return `
      <div style="box-sizing:border-box;width:360px;height:480px;padding:34px 30px 28px;background:${pal.bg};color:${pal.ink};font-family:${fontFor(
        pal
      )};position:relative;overflow:hidden;display:flex;flex-direction:column;">
        <div style="position:absolute;left:0;right:0;top:0;height:10px;background:${pal.accent};opacity:.9;"></div>
        ${head}
        <div style="flex:1;display:flex;flex-direction:column;justify-content:center;padding:18px 0 12px;">
          <div style="width:34px;height:3px;background:${pal.accent};border-radius:2px;margin-bottom:20px;"></div>
          ${titleBlock(title, `font-size:${titleSize}px;font-weight:800;line-height:1.3;letter-spacing:.4px;color:${pal.heading};`, pal, { preview })}
          ${
            subtitle
              ? `<div style="margin-top:18px;font-size:13px;line-height:1.8;color:${pal.muted};border-left:2px solid ${pal.accent};padding-left:12px;">${escapeHtml(
                  subtitle
                )}</div>`
              : ""
          }
        </div>
        ${foot}
      </div>`;
  }

  if (tpl.layout === "numbered") {
    const head =
      column || no
        ? `<div style="display:flex;align-items:flex-start;justify-content:space-between;">
          <div style="font-size:10.5px;letter-spacing:2.4px;color:${pal.muted};padding-top:8px;">${escapeHtml(column)}</div>
          <div style="font-size:74px;font-weight:800;line-height:.86;color:${pal.accent};letter-spacing:-2px;opacity:.95;">${no}</div>
        </div>`
        : "";
    // 署名在左、角标在右（以前署名空着时角标会左右各画一遍）
    const foot =
      signature || corner
        ? `<div style="display:flex;align-items:center;justify-content:space-between;border-top:1px solid ${pal.line};padding-top:13px;">
          <span style="font-size:10.5px;letter-spacing:1.6px;color:${pal.muted};">${escapeHtml(signature)}</span>
          <span style="font-size:10.5px;letter-spacing:1.6px;color:${pal.muted};">${escapeHtml(corner)}</span>
        </div>`
        : "";
    return `
      <div style="box-sizing:border-box;width:360px;height:480px;padding:32px 30px 28px;background:${pal.bg};color:${pal.ink};font-family:${fontFor(
        pal
      )};position:relative;overflow:hidden;display:flex;flex-direction:column;">
        ${head}
        <div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;padding-bottom:20px;">
          ${titleBlock(title, `font-size:${titleSize}px;font-weight:800;line-height:1.3;letter-spacing:.4px;color:${pal.heading};`, pal, { preview })}
          ${
            subtitle
              ? `<div style="margin-top:16px;font-size:12.5px;line-height:1.8;color:${pal.muted};">${escapeHtml(subtitle)}</div>`
              : ""
          }
        </div>
        ${foot}
      </div>`;
  }

  // poster（默认）：左下署名（没有就放角标），右下「角标 · NO.xx」
  const footLeft = signature || corner;
  const footRight = [signature ? corner : "", no ? `NO.${no}` : ""].filter(Boolean).join(" · ");
  const foot =
    footLeft || footRight
      ? `<div style="position:relative;display:flex;align-items:flex-end;justify-content:space-between;gap:16px;">
        <span style="font-size:11px;letter-spacing:1.4px;color:${pal.muted};">${escapeHtml(footLeft)}</span>
        <span style="font-size:11px;letter-spacing:2px;color:${pal.muted};white-space:nowrap;">${escapeHtml(footRight)}</span>
      </div>`
      : "";
  return `
    <div style="box-sizing:border-box;width:360px;height:480px;padding:38px 34px 30px;background:${pal.bg};color:${pal.ink};font-family:${fontFor(
      pal
    )};position:relative;overflow:hidden;display:flex;flex-direction:column;">
      ${
        no
          ? `<div style="position:absolute;right:-26px;top:54px;font-size:210px;font-weight:800;line-height:1;color:${pal.accent};opacity:.075;letter-spacing:-8px;pointer-events:none;">${no}</div>`
          : ""
      }
      ${
        column
          ? `<div style="position:relative;font-size:10.5px;letter-spacing:3px;color:${pal.accent};font-weight:600;">${escapeHtml(column)}</div>`
          : ""
      }
      <div style="position:relative;flex:1;display:flex;flex-direction:column;justify-content:center;padding:24px 0;">
        ${titleBlock(title, `font-size:${titleSize}px;font-weight:800;line-height:1.28;letter-spacing:-.2px;color:${pal.heading};`, pal, { preview })}
        ${
          subtitle
            ? `<div style="margin-top:20px;font-size:13px;line-height:1.8;color:${pal.muted};max-width:270px;">${escapeHtml(subtitle)}</div>`
            : ""
        }
      </div>
      ${foot}
    </div>`;
}

/* ------------------------------------------------------------------ */
/* 900×383 公众号头图                                                   */
/* ------------------------------------------------------------------ */

function headHtml(tpl, episode, pal, { preview = false } = {}) {
  const title = String(episode.title || "").trim();
  const subtitle = String(episode.subtitle || "").trim();
  const column = String(tpl.column || "").trim();
  const signature = String(tpl.signature || "").trim();
  const no = issueShown(tpl, episode) ? issueText(episode.issue) : "";
  const sizeBase = title || TITLE_PLACEHOLDER;
  const titleSize = sizeBase.length > 26 ? 28 : sizeBase.length > 18 ? 32 : sizeBase.length > 12 ? 37 : 43;

  return `
    <div style="box-sizing:border-box;width:900px;height:383px;background:${pal.bg};color:${pal.ink};font-family:${fontFor(
      pal
    )};position:relative;overflow:hidden;">
      <div style="position:absolute;left:34px;top:112px;width:4px;height:160px;background:${pal.accent};border-radius:2px;"></div>
      ${
        no
          ? `<div style="position:absolute;right:44px;top:28px;font-size:112px;font-weight:800;line-height:1;color:${pal.accent};opacity:.1;letter-spacing:-5px;">${no}</div>`
          : ""
      }
      <div style="position:absolute;left:0;right:0;top:0;bottom:0;display:flex;align-items:center;justify-content:center;">
        <div style="width:360px;text-align:center;">
          ${
            column
              ? `<div style="font-size:10.5px;letter-spacing:3.2px;color:${pal.accent};font-weight:600;margin-bottom:20px;">${escapeHtml(column)}</div>`
              : ""
          }
          ${titleBlock(title, `font-size:${titleSize}px;font-weight:800;line-height:1.28;letter-spacing:.2px;color:${pal.heading};`, pal, {
            preview,
            inline: true
          })}
          ${
            subtitle
              ? `<div style="margin-top:17px;font-size:13.5px;line-height:1.7;color:${pal.muted};">${escapeHtml(subtitle)}</div>`
              : ""
          }
        </div>
      </div>
      ${
        signature || no
          ? `<div style="position:absolute;left:34px;right:34px;bottom:26px;display:flex;align-items:flex-end;justify-content:space-between;font-size:10.5px;letter-spacing:1.5px;color:${pal.muted};">
        <span>${escapeHtml(signature)}</span>
        <span>${no ? `NO.${no}` : ""}</span>
      </div>`
          : ""
      }
    </div>`;
}

/* ------------------------------------------------------------------ */
/* 弹窗                                                                */
/* ------------------------------------------------------------------ */

/**
 * 长文页没引 cover.css 时自己补上（C5）：插在 dark.css 前面，深色覆盖照样压得住
 */
function ensureCoverCss() {
  if (typeof document === "undefined" || document.querySelector('link[href$="cover.css"]')) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("./cover.css", import.meta.url).href;
  const dark = document.querySelector('link[href$="dark.css"]');
  if (dark && dark.parentNode) dark.parentNode.insertBefore(link, dark);
  else document.head.appendChild(link);
}

const FOOT_NOTE = "栏目名、版式、配色、署名改了就自动存在本机；期号只在出图成功后才记住。";

let openDialog = null;

/**
 * 打开「做封面」。
 * @param {object} args
 * @param {"photo"|"article"} [args.context="photo"]  "article"：从长文编辑器打开，不显示「插入为第一张」，主按钮是「下载头图」
 * @param {string} [args.currentTitle] 当前图文 / 长文标题，用来预填本期标题（也可以写成 title）
 * @param {string} [args.title]        同 currentTitle
 * @param {(img:{dataUrl:string,filename:string,width:number,height:number})=>boolean|Promise<boolean>} [args.onInsert]
 *        图文页插入第一张；返回 false 表示放不下（满 18 张）。不给（或 context 为 article）就没有这个按钮
 * @param {(text:string, opts?:object)=>void} [args.toast]
 * @param {Array<{id?:string,dataUrl:string,filename?:string}>} [args.images]
 *        图文页当前的图：「图片海报」里可以直接点选加入（只有图文页有「图片海报」）
 * @returns {{ mask: HTMLElement, close: () => void }}
 */
export function openCoverDialog(args = {}) {
  if (openDialog) openDialog.close();
  ensureCoverCss();

  const toast = typeof args.toast === "function" ? args.toast : pageToast;
  const canInsert = args.context !== "article" && typeof args.onInsert === "function";
  const canSetCover = args.context === "article" && typeof args.onSetCover === "function";
  const article = !canInsert;
  const saved = readTemplate();
  const themes = listThemes();
  const fallbackTheme = themes[0] ? themes[0].id : getDefaultThemeId();
  const tpl = {
    ...saved,
    themeId: themes.some((t) => t.id === (saved.themeId || "")) ? saved.themeId : fallbackTheme,
    // 上一次生成过，下一次打开自动加一期；从没生成过就是第 1 期
    issue: saved.issue > 0 ? saved.issue + 1 : 1
  };
  // 模板里记住的「上次出图的期号」：自动保存模板时原样带回去，只有出图成功才改它
  let committedIssue = saved.issue;
  const episode = {
    title: String(args.currentTitle != null ? args.currentTitle : args.title || "").trim(),
    subtitle: "",
    issue: tpl.issue
  };
  let previewUrls = [];
  let renderSeq = 0;
  let renderTimer = null;
  let saveTimer = null;
  let busy = false;
  let closed = false;
  let lastRendered = false;
  let ctl = null;
  // 图片海报既可插入图文，也可保存为长文的独立文章封面。
  // 支持图片海报时没有默认类型，打开先选「纯文字」还是「图片海报」。
  const photoAllowed = canInsert || canSetCover;
  let mode = photoAllowed ? null : "text";
  let textNote = "正在排版…";
  let photoNote = "";
  let photo = null;

  const segButtons = (group, items) =>
    items
      .map(
        (it) =>
          `<button type="button" data-val="${it.id}" aria-pressed="false"${it.title ? ` title="${escapeHtml(it.title)}"` : ""}>${it.html}</button>`
      )
      .join("");

  /* ---------- 正文（预览 + 表单）；外壳交给 openModal（UI-17：SVG ×、焦点、遮罩判定、滚动锁都是同一套） ---------- */
  const body = document.createElement("div");
  body.className = "cover-body";
  body.innerHTML = `
    <div class="cover-previews">
      <div class="cover-preview-card is-cover">
        <div class="cover-preview-label">3:4 封面 <span>1080×1440</span></div>
        <div class="cover-cover-wrap">
          <img class="cover-cover-img" alt="3:4 封面预览" hidden />
          <div class="cover-empty">正在排版…</div>
        </div>
        <p class="cover-hint cover-placeholder-note" data-placeholder-note hidden>标题还空着：预览里的虚线框只是占位，导出的图里不会有。</p>
        <p class="cover-warn" data-warn="cover" hidden></p>
      </div>
      <div class="cover-preview-card is-head">
        <div class="cover-preview-label">公众号头图 <span>900×383</span></div>
        <div class="cover-head-wrap">
          <img class="cover-head-img" alt="公众号头图预览" hidden />
          <div class="cover-head-empty">正在排版…</div>
          <div class="cover-safe" title="裁成 1:1 时的安全区"></div>
        </div>
        <p class="cover-hint">虚线是头图被裁成 1:1 时的安全区，只画在预览里，不进出图。头图下载后由你手动上传到公众号。</p>
      </div>
    </div>

    <div class="cover-form">
      <label class="cover-field">
        <span class="cover-label">栏目名 <em>留空就不画</em></span>
        <input class="cover-input" data-field="column" type="text" maxlength="20" placeholder="例如：打工人 AI 技巧" />
      </label>
      <div class="cover-field">
        <span class="cover-label" id="cover-layout-label">版式</span>
        <div class="seg" data-group="layout" role="group" aria-labelledby="cover-layout-label">
          ${segButtons(
            "layout",
            Object.keys(LAYOUTS).map((id) => ({ id, html: LAYOUTS[id].label, title: LAYOUTS[id].note }))
          )}
        </div>
        <p class="cover-hint" data-layout-note></p>
      </div>
      <div class="cover-field">
        <span class="cover-label" id="cover-color-label">配色</span>
        <div class="seg" data-group="colorMode" role="group" aria-labelledby="cover-color-label">
          ${segButtons("colorMode", [
            { id: "theme", html: "取自主题" },
            { id: "custom", html: "自己选" }
          ])}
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
        <div class="seg cover-bg" data-group="background" role="group" aria-label="底色">
          ${segButtons(
            "background",
            THEME_PALETTES.map((p) => ({
              id: p.id,
              title: p.label,
              html: `<span class="seg-swatch" style="background:${p.bg}" aria-hidden="true"></span>${p.label}`
            }))
          )}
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
      <div class="cover-field cover-field-issue">
        <label class="cover-label" for="cover-issue-input">期号</label>
        <input class="cover-input" id="cover-issue-input" data-field="ep-issue" type="number" min="0" max="999" step="1" />
        <label class="cover-check"><input type="checkbox" data-field="hide-issue" />不显示期号</label>
        <span class="cover-hint cover-issue-hint">按上次生成 +1，也可以手动改</span>
      </div>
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
    </div>`;

  const $ = (sel) => body.querySelector(sel);
  const coverImg = $(".cover-cover-img");
  const coverEmpty = $(".cover-empty");
  const headImg = $(".cover-head-img");
  const headEmpty = $(".cover-head-empty");
  const warnCover = $('[data-warn="cover"]');
  const signWarn = $(".cover-sign-warn");
  const layoutNote = $("[data-layout-note]");
  const placeholderNote = $("[data-placeholder-note]");
  const footNote = document.createElement("span");
  footNote.className = "cover-foot-note";
  footNote.textContent = "正在排版…";

  const fields = {
    column: $('[data-field="column"]'),
    themeId: $('[data-field="themeId"]'),
    accent: $('[data-field="accent"]'),
    title: $('[data-field="ep-title"]'),
    subtitle: $('[data-field="ep-subtitle"]'),
    issue: $('[data-field="ep-issue"]'),
    hideIssue: $('[data-field="hide-issue"]'),
    signature: $('[data-field="signature"]'),
    corner: $('[data-field="corner"]')
  };
  // 哪些字段属于「模板」：改了就自动存（UI-13）；其余（这一期的标题、副标题、期号）算本次的改动
  const TEMPLATE_FIELDS = new Set(["column", "themeId", "accent", "hideIssue", "signature", "corner"]);

  fields.column.value = tpl.column;
  fields.themeId.value = tpl.themeId;
  fields.accent.value = tpl.colorMode === "custom" ? tpl.accent : paletteOf(tpl).accent;
  fields.title.value = episode.title;
  fields.subtitle.value = episode.subtitle;
  fields.issue.value = String(episode.issue);
  fields.hideIssue.checked = tpl.showIssue === false;
  fields.signature.value = tpl.signature;
  fields.corner.value = tpl.corner;

  /* ---------- 有没有「这一期」的改动还没出图（模板字段已经自动存了，不算） ---------- */
  const episodeSnap = () => JSON.stringify([fields.title.value, fields.subtitle.value, fields.issue.value]);
  let baseline = episodeSnap();
  const isDirty = () => !closed && episodeSnap() !== baseline;

  /* ---------- 按钮：长文里没有「插入为第一张」，「下载头图」是主按钮（UI-93） ---------- */
  const buttons = canInsert
    ? [
        { id: "download-head", label: "下载头图", disabled: true, onClick: () => download("head") },
        { id: "download-cover", label: "下载 3:4", disabled: true, onClick: () => download("cover") },
        { id: "insert", label: "插入为第一张", kind: "primary", disabled: true, onClick: () => insert() }
      ]
    : [
        { id: "download-cover", label: "下载 3:4", disabled: true, onClick: () => download("cover") },
        { id: "download-head", label: "下载头图", disabled: true, onClick: () => download("head") },
        ...(canSetCover ? [{ id: "set-cover", label: "设为文章封面", kind: "primary", disabled: true, onClick: () => setCover() }] : [])
      ];
  let actionButtons = [];

  const TEXT_DESC = article
    ? "给这篇长文做公众号头图（900×383），下载后到公众号后台上传；也可以顺手出一张 3:4 封面。图片里不会出现作者信息或墨川标识。"
    : "固定栏目只填这一期的标题和期号，同时出小红书 3:4 封面和公众号头图。图片里不会出现作者信息或墨川标识。";
  const PHOTO_DESC = "上传 1 张做单图（可以加边框），上传多张自动拼图；都可以加标题文字。出 3:4 1080×1440。";
  const CHOOSE_DESC = "先选这张封面怎么做。图片里不会出现作者信息或墨川标识。";
  const TEXT_DISCARD = "这一期的标题、副标题还没出图，关掉就没了；栏目名、版式、配色、署名这些模板设置已经自动存好。";
  const PHOTO_DISCARD = "选好的照片和取景还没出图，关掉就没了；版式、间距、文字这些设置已经自动存好。";

  /* ---------- 图文页：先选类型（纯文字 / 图片海报），再进对应的面板 ---------- */
  let root = body;
  let chooser = null;
  let backBar = null;
  if (photoAllowed) {
    photo = createPhotoCoverPanel({
      docImages: Array.isArray(args.images) ? args.images : [],
      onState: () => syncButtons(),
      setNote: (text) => setPhotoNote(text)
    });
    root = document.createElement("div");
    root.className = "cover-root";
    chooser = document.createElement("div");
    chooser.className = "cover-choose";
    chooser.setAttribute("role", "group");
    chooser.setAttribute("aria-label", "封面类型");
    chooser.innerHTML = `
      <button type="button" class="cover-choice" data-mode="text">
        <span class="cover-choice-art is-text" aria-hidden="true"><i></i><i></i><i></i><b>01</b></span>
        <span class="cover-choice-title">纯文字</span>
        <span class="cover-choice-note">栏目名 + 这一期标题 + 期号，适合系列栏目。同时出 3:4 封面和公众号头图。</span>
      </button>
      <button type="button" class="cover-choice" data-mode="photo">
        <span class="cover-choice-art is-photo" aria-hidden="true"><i></i><i></i><i></i><b>雷猴</b></span>
        <span class="cover-choice-title">图片海报</span>
        <span class="cover-choice-note">上传 1 张做单图、可以加边框；上传多张自动拼图。都能加标题文字和阴影。出 3:4 封面。</span>
      </button>`;
    backBar = document.createElement("div");
    backBar.className = "cover-back";
    backBar.innerHTML = `<button type="button" class="cover-back-btn" data-back>← 重新选类型</button><span class="cover-back-label" data-mode-label></span>`;
    root.append(chooser, backBar, body, photo.el);
  }

  openModal({
    title: "做封面",
    text: mode == null ? CHOOSE_DESC : TEXT_DESC,
    body: root,
    footNote,
    buttons,
    size: "l",
    className: `cover-modal${article ? " is-article" : ""}`,
    maskClassName: "cover-mask",
    dirty: () => isDirty() || (photo ? photo.isDirty() : false),
    discardText: () => (photo && photo.isDirty() && !isDirty() ? PHOTO_DISCARD : TEXT_DISCARD),
    initialFocus: mode == null && chooser ? chooser.querySelector(".cover-choice") : fields.title,
    onOpen: (c) => {
      ctl = c;
      actionButtons = [...c.box.querySelectorAll(".modal-actions .btn")];
    },
    onClose: cleanup
  });

  /** next：null = 选类型这一步；"text" / "photo" = 对应面板。切回选择这一步不丢已经填的、选的 */
  function applyMode(next, { focus = false } = {}) {
    if (!photoAllowed) return;
    mode = next === "photo" || next === "text" ? next : null;
    chooser.hidden = mode != null;
    backBar.hidden = mode == null;
    backBar.querySelector("[data-mode-label]").textContent = mode === "photo" ? "图片海报" : "纯文字";
    body.hidden = mode !== "text";
    photo.el.hidden = mode !== "photo";
    const desc = ctl && ctl.box.querySelector(".modal-head p");
    if (desc) desc.textContent = mode == null ? CHOOSE_DESC : mode === "photo" ? PHOTO_DESC : TEXT_DESC;
    // 选类型这一步不出图，按钮都收起来；图片海报只出 3:4，没有公众号头图。
    // .btn 的 display 会盖过 hidden 属性，直接写行内样式
    actionButtons.forEach((b) => {
      const hide = mode == null || (mode === "photo" && b.dataset.id === "download-head");
      b.style.display = hide ? "none" : "";
    });
    footNote.textContent = mode == null ? "" : mode === "photo" ? photoNote : textNote;
    syncButtons();
    if (focus) {
      const target = mode == null ? chooser.querySelector(`.cover-choice[data-mode="${next === null ? "text" : next}"]`) || chooser.querySelector(".cover-choice") : mode === "photo" ? photo.focusTarget() : fields.title;
      if (target) target.focus();
    }
  }

  function syncSegs() {
    body.querySelectorAll(".seg[data-group]").forEach((seg) => {
      const group = seg.dataset.group;
      seg.querySelectorAll("button[data-val]").forEach((b) => {
        const on = b.dataset.val === tpl[group];
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false"); // U11
      });
    });
    const custom = tpl.colorMode === "custom";
    const colorBox = $("[data-custom-color]");
    if (colorBox) colorBox.hidden = !custom;
    fields.themeId.disabled = custom;
    fields.issue.disabled = fields.hideIssue.checked;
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
      showIssue: !fields.hideIssue.checked,
      issue: Math.max(0, Math.min(999, Number(fields.issue.value) || 0))
    };
  }

  /** 存进本机的模板：期号仍是「上次出图成功的那一期」 */
  function templateToSave() {
    const now = currentTemplate();
    return {
      column: now.column,
      layout: tpl.layout,
      colorMode: tpl.colorMode,
      themeId: now.themeId,
      accent: now.accent,
      background: tpl.background,
      signature: now.signature,
      corner: now.corner,
      showIssue: now.showIssue,
      issue: committedIssue
    };
  }

  /** UI-13：模板字段改了就防抖写进本机，误关弹窗也不丢 */
  function scheduleTemplateSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      writeTemplate(templateToSave());
    }, TEMPLATE_SAVE_MS);
  }

  function flushTemplateSave() {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    writeTemplate(templateToSave());
  }

  /** 出图按钮能不能点：排出预览之前都不行。进行中由 openModal 标 aria-busy / aria-disabled，这里不碰，免得焦点掉到 body */
  function syncButtons() {
    const ok = mode == null ? false : mode === "photo" && photo ? photo.ready() : lastRendered;
    actionButtons.forEach((b) => {
      b.disabled = !ok;
    });
  }

  /** 页脚说明分两份：纯文字的预览在后台照常排版，它的说明不能冲掉「图片海报」那边的 */
  function setTextNote(text) {
    textNote = text;
    if (mode === "text") footNote.textContent = text;
  }

  function setPhotoNote(text) {
    photoNote = text;
    if (mode === "photo") footNote.textContent = text;
  }

  function setBusy(on, label) {
    busy = on;
    syncButtons();
    if (on && label) (mode === "photo" ? setPhotoNote : setTextNote)(label);
  }

  function revokePreviews() {
    previewUrls.forEach((url) => URL.revokeObjectURL(url));
    previewUrls = [];
  }

  function renderDrainage() {
    const text = [
      fields.column.value,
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
    placeholderNote.hidden = !!fields.title.value.trim();
  }

  async function renderPreviews() {
    const seq = ++renderSeq;
    const tplNow = currentTemplate();
    const ep = currentEpisode();
    const pal = paletteOf(tplNow);
    const fontFamily = fontFor(pal);
    try {
      const [coverBlob, headBlob] = await Promise.all([
        renderHtmlToImage(coverHtml(tplNow, ep, pal, { preview: true }), {
          width: 360,
          height: 480,
          scale: 1,
          format: "png",
          background: pal.bg,
          fontFamily
        }),
        renderHtmlToImage(headHtml(tplNow, ep, pal, { preview: true }), {
          width: 900,
          height: 383,
          scale: 1,
          format: "png",
          background: pal.bg,
          fontFamily
        })
      ]);
      if (seq !== renderSeq || closed) return;
      const first = !lastRendered;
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
      if (!busy) {
        setBusy(false);
        // 只在第一次排好（或出错后恢复）时换回默认说明，别把「已下载」这类结果冲掉
        if (first) setTextNote(FOOT_NOTE);
      }
      renderDrainage();
    } catch (err) {
      if (seq !== renderSeq || closed) return;
      lastRendered = false;
      coverImg.hidden = true;
      headImg.hidden = true;
      coverEmpty.hidden = false;
      headEmpty.hidden = false;
      const msg = "预览没出来：" + (err && err.message ? err.message : String(err));
      coverEmpty.textContent = msg;
      headEmpty.textContent = msg;
      if (!busy) setBusy(false);
    }
  }

  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderPreviews, 220);
  }

  /** 导出：留空的字段不画，标题的虚线占位也不画（UI-92） */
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

  /** 出图成功：记住这一期（下次打开从下一期开始），本次的改动算「用掉了」，关窗不再问 */
  function commitIssue(tplNow) {
    committedIssue = tplNow.issue;
    clearTimeout(saveTimer);
    saveTimer = null;
    writeTemplate(templateToSave());
    baseline = episodeSnap();
  }

  function fileBase() {
    return safeFileName(fields.column.value || fields.title.value, "封面");
  }

  /** 下载后弹窗留着（返回 false 给 openModal：不关） */
  async function download(kind) {
    if (mode == null) return false;
    if (mode === "photo") return photoDownload();
    if (busy || !lastRendered) return false;
    setBusy(true, "正在出图…");
    try {
      const out = await exportImages();
      const shown = issueShown(out.tplNow, out.ep);
      const ep = shown ? `-第${issueText(out.ep.issue)}期` : "";
      if (kind === "cover") {
        downloadBlob(out.coverBlob, `${fileBase()}${ep}-3x4.png`);
      } else {
        downloadBlob(out.headBlob, `${fileBase()}${ep}-头图900x383.png`);
      }
      commitIssue(out.tplNow);
      setTextNote(shown ? "已下载。下次打开会从下一期开始，期号可以手动改。" : "已下载。");
    } catch (err) {
      setTextNote("出图失败：" + (err && err.message ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
    return false;
  }

  async function setCover() {
    if (!canSetCover || busy || !mode) return false;
    setBusy(true, "正在保存文章封面…");
    try {
      const blob = mode === "photo"
        ? await photo.exportBlob()
        : (await exportImages()).coverBlob;
      const dataUrl = await blobToDataUrl(blob);
      const ok = await args.onSetCover({
        dataUrl,
        filename: `${mode === "photo" ? photoFileBase() : fileBase()}-封面.${mode === "photo" ? "jpg" : "png"}`,
        width: 1080,
        height: 1440
      });
      if (!ok) return false;
      if (mode === "photo") photo.markExported();
      else commitIssue(currentTemplate());
      toast("文章封面已保存", { tone: "success" });
      return true;
    } catch (err) {
      setTextNote("保存封面失败：" + (err && err.message ? err.message : String(err)));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** 插入成功就关（返回 true）；放不下或失败时留着并说明（返回 false） */
  async function insert() {
    if (mode == null) return false;
    if (mode === "photo") return photoInsert();
    if (busy || !lastRendered || !canInsert) return false;
    setBusy(true, "正在出图并插入…");
    try {
      const out = await exportImages();
      const dataUrl = await blobToDataUrl(out.coverBlob);
      const img = {
        dataUrl,
        filename: `${fileBase()}${issueShown(out.tplNow, out.ep) ? `-${issueText(out.ep.issue)}` : ""}.png`,
        width: 1080,
        height: 1440
      };
      const ok = await args.onInsert(img);
      if (!ok) {
        setTextNote("当前图文已经放满 18 张，先删掉一张再插入。");
        setBusy(false);
        return false;
      }
      commitIssue(out.tplNow);
      busy = false;
      toast("封面已插入为第一张", { tone: "success" });
      return true;
    } catch (err) {
      setTextNote("插入失败：" + (err && err.message ? err.message : String(err)));
      setBusy(false);
      return false;
    }
  }

  /* ---------- 图片海报：出图 ---------- */
  function photoFileBase() {
    return safeFileName(photo.fileBase(), "封面");
  }

  async function photoDownload() {
    if (busy || !photo || !photo.ready()) return false;
    setBusy(true, "正在出图…");
    try {
      const blob = await photo.exportBlob();
      downloadBlob(blob, `${photoFileBase()}-3x4.jpg`);
      photo.markExported();
      setPhotoNote("已下载。");
    } catch (err) {
      setPhotoNote("出图失败：" + (err && err.message ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
    return false;
  }

  async function photoInsert() {
    if (busy || !photo || !photo.ready() || !canInsert) return false;
    setBusy(true, "正在出图并插入…");
    try {
      const blob = await photo.exportBlob();
      const dataUrl = await blobToDataUrl(blob);
      const ok = await args.onInsert({ dataUrl, filename: `${photoFileBase()}.jpg`, width: 1080, height: 1440 });
      if (!ok) {
        setPhotoNote("当前图文已经放满 18 张，先删掉一张再插入。");
        setBusy(false);
        return false;
      }
      photo.markExported();
      busy = false;
      toast("封面已插入为第一张", { tone: "success" });
      return true;
    } catch (err) {
      setPhotoNote("插入失败：" + (err && err.message ? err.message : String(err)));
      setBusy(false);
      return false;
    }
  }

  /** openModal 关掉之后（×、Esc、遮罩、插入成功、被新开的封面弹窗顶掉）收尾 */
  function cleanup() {
    if (closed) return;
    closed = true;
    if (photo) photo.destroy();
    clearTimeout(renderTimer);
    renderSeq += 1;
    flushTemplateSave();
    revokePreviews();
    if (openDialog && openDialog.mask === mask) openDialog = null;
  }

  function close() {
    if (ctl) ctl.close(null);
    else cleanup();
  }

  /* ---------- 事件 ---------- */
  body.querySelectorAll(".seg[data-group]").forEach((seg) => {
    seg.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-val]");
      if (!btn) return;
      tpl[seg.dataset.group] = btn.dataset.val;
      syncSegs();
      renderDrainage();
      scheduleRender();
      scheduleTemplateSave();
    });
  });

  Object.entries(fields).forEach(([key, input]) => {
    const onEdit = () => {
      if (key === "themeId") {
        tpl.themeId = input.value;
        if (tpl.colorMode === "theme") fields.accent.value = paletteOf(tpl).accent;
      }
      if (key === "hideIssue") syncSegs();
      renderDrainage();
      scheduleRender();
      if (TEMPLATE_FIELDS.has(key)) scheduleTemplateSave();
    };
    input.addEventListener("input", onEdit);
    // 文本框失焦时的 change 和 input 重复，只给下拉、取色、勾选再听一次
    if (input.tagName === "SELECT" || input.type === "color" || input.type === "checkbox") input.addEventListener("change", onEdit);
  });

  if (chooser) {
    chooser.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-mode]");
      if (!b || busy) return;
      applyMode(b.dataset.mode, { focus: true });
    });
    backBar.querySelector("[data-back]").addEventListener("click", () => {
      if (busy) return;
      const from = mode;
      applyMode(null);
      // 焦点回到刚才那个类型上，键盘用户不用重新找
      const card = chooser.querySelector(`.cover-choice[data-mode="${from}"]`);
      if (card) card.focus();
    });
  }

  syncSegs();
  renderDrainage();
  setBusy(false);
  setTextNote("正在排版…");
  applyMode(mode);
  scheduleRender();

  const mask = ctl ? ctl.mask : body.closest(".modal-mask");
  openDialog = { mask, close };
  return openDialog;
}
