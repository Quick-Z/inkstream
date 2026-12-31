/**
 * 墨川 — 长文文章封面条与推送面板封面预览
 *
 * 长文设置封面后，在编辑区顶部与推送面板展示缩略图，
 * 支持大图预览、重新更换或清除封面；没有封面时保持隐藏。
 */

import { openModal } from "./push-dialog.js";

const VALID_COVER_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i;

export function validCoverUrl(url) {
  const s = typeof url === "string" ? url.trim() : "";
  return VALID_COVER_RE.test(s) ? s : "";
}

export function articleCoverPayload(meta) {
  const dataUrl = validCoverUrl(meta?.cover);
  return dataUrl ? { filename: "article-cover.png", dataUrl } : null;
}

function openCoverPreviewModal(dataUrl) {
  const wrap = document.createElement("div");
  wrap.className = "article-cover-preview-body";
  const img = document.createElement("img");
  img.src = dataUrl;
  img.alt = "文章封面大图预览";
  img.decoding = "async";
  wrap.appendChild(img);
  openModal({
    title: "文章封面",
    body: wrap,
    size: "m",
    className: "article-cover-preview-modal",
    buttons: [{ id: "close", label: "关闭" }]
  });
}

function actionBtn(act, label, cls, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = cls;
  btn.dataset.coverAct = act;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

/**
 * 渲染长文编辑区顶部的文章封面条
 * @param {HTMLElement|null} host
 * @param {string} coverUrl
 * @param {{ onReplace?: () => void, onAiCover?: () => void, onClear?: () => void }} [actions]
 */
export function renderArticleCoverBar(host, coverUrl, actions = {}) {
  if (!host) return;
  const dataUrl = validCoverUrl(coverUrl);
  host.replaceChildren();
  if (!dataUrl) {
    host.hidden = true;
    return;
  }

  const thumbBtn = document.createElement("button");
  thumbBtn.type = "button";
  thumbBtn.className = "article-cover-thumb-btn";
  thumbBtn.title = "查看封面大图";
  thumbBtn.setAttribute("aria-label", "查看文章封面大图");
  const img = document.createElement("img");
  img.className = "article-cover-thumb";
  img.src = dataUrl;
  img.alt = "文章封面";
  img.decoding = "async";
  thumbBtn.appendChild(img);
  thumbBtn.addEventListener("click", () => openCoverPreviewModal(dataUrl));

  const info = document.createElement("div");
  info.className = "article-cover-info";
  const title = document.createElement("strong");
  title.textContent = "已设文章封面";
  const note = document.createElement("span");
  note.textContent = "推送时将随支持的平台上传";
  info.append(title, note);

  const controls = document.createElement("div");
  controls.className = "article-cover-actions";
  controls.append(
    actionBtn("preview", "预览", "link-btn", () => openCoverPreviewModal(dataUrl)),
    actionBtn("replace", "更换", "link-btn", () => actions.onReplace?.()),
    actionBtn("ai", "AI 换一张", "link-btn", () => actions.onAiCover?.()),
    actionBtn("clear", "清除", "link-btn is-danger", () => actions.onClear?.())
  );

  host.append(thumbBtn, info, controls);
  host.hidden = false;
}

/**
 * 渲染推送面板里的文章封面摘要行
 * @param {HTMLElement|null} host
 * @param {string} coverUrl
 */
export function renderPushCoverPreview(host, coverUrl) {
  if (!host) return;
  const dataUrl = validCoverUrl(coverUrl);
  host.replaceChildren();
  if (!dataUrl) {
    host.hidden = true;
    return;
  }
  const img = document.createElement("img");
  img.className = "push-cover-thumb";
  img.src = dataUrl;
  img.alt = "文章封面";
  img.decoding = "async";
  const text = document.createElement("span");
  text.textContent = "已设置文章封面，推送时将随支持的平台上传";
  host.append(img, text);
  host.hidden = false;
}
