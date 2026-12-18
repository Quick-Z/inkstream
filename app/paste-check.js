/**
 * 墨川 — 粘贴链接采集的输入校验（UI-36，工具栏弹窗和素材库共用一份）
 *
 * 以前只有弹窗在输入时就把「采集」置灰并说明原因（popup.js 的 pasteIssue / renderPaste），
 * 素材库要点了才校验。现在两边都从这里取：同一句原因、同一套「能不能采」的判断。
 *
 * 用法：
 *   import { pasteIssue, keepUrlOnPaste, SUPPORTED_SITES_TEXT } from "./paste-check.js";
 *   const issue = pasteIssue(input.value.trim());   // "" = 能采
 *   keepUrlOnPaste(input, () => render());          // 粘进整段分享文案时只留链接
 */

import { extractUrl } from "../shared/platforms.js";
import { collectableInfo } from "../shared/collect-entry.js";

/** 墨川能采哪些（UI-91：弹窗在不支持的网站上也用这一句说明原因） */
export const SUPPORTED_SITES_TEXT =
  "墨川能采公众号、小红书、抖音、快手、微博、知乎、" +
  /* @dev-only */ "飞书、" + /* @end-dev-only */
  "B 站、今日头条、豆瓣，以及 Instagram / X / Facebook / Reddit / TikTok / Threads / Pinterest / " +
  /* @dev-only */ "YouTube / " + /* @end-dev-only */
  "Bluesky 的单条内容";

/** 工具栏弹窗：当前网站不支持时，「采集本页」下面的那一句 */
export const UNSUPPORTED_SITE_HINT = `${SUPPORTED_SITES_TEXT}。也可以在下方粘贴帖子链接。`;

/** 进行中的统一文案（弹窗、素材库同一个字） */
export const COLLECTING_LABEL = "采集中…";

/** 用户点「取消」后的统一说法（和后台的 inkstream:collect-cancel 配套） */
export const STOPPED_TEXT = "这次先停了，需要的话再采一次。";

/**
 * 这段输入为什么还不能采；能采就返回空串
 * @param {string} raw  输入框里的原文（可以是整段分享文案）
 * @returns {string}
 */
export function pasteIssue(raw) {
  const text = String(raw || "").trim();
  if (!text) return "先把帖子的链接粘进来";
  const url = extractUrl(text);
  if (!url) return "没认出链接，粘贴完整的帖子地址试试";
  const found = collectableInfo(url);
  if (!found.platform) return `${SUPPORTED_SITES_TEXT}，这个链接暂时采不了`;
  if (!found.collectable) return "这个地址不是一条帖子，打开具体那条再复制";
  return "";
}

/**
 * 输入框的完整状态：抠出的链接、原因、能不能采
 * @param {string} raw
 * @returns {{ raw: string, url: string, issue: string, ready: boolean }}
 */
export function checkPaste(raw) {
  const text = String(raw || "").trim();
  const issue = pasteIssue(text);
  return { raw: text, url: issue ? "" : extractUrl(text), issue, ready: !!text && !issue };
}

/**
 * 粘进整段分享文案时只留链接（分享文案里常常夹着一堆话）
 * @param {HTMLInputElement} input
 * @param {(url: string) => void} [onChange]  换成链接以后调用
 * @returns {() => void} 解绑
 */
export function keepUrlOnPaste(input, onChange) {
  if (!input) return () => {};
  const onPaste = (e) => {
    const text = e.clipboardData ? e.clipboardData.getData("text") : "";
    const url = extractUrl(text);
    if (!url) return;
    e.preventDefault();
    input.value = url;
    if (typeof onChange === "function") onChange(url);
  };
  input.addEventListener("paste", onPaste);
  return () => input.removeEventListener("paste", onPaste);
}

/**
 * 给提示行设文字和语气（UI-86：普通进度 / 结果 role=status，出错 role=alert，读屏会播报）
 * @param {HTMLElement} el
 * @param {string} text
 * @param {""|"ok"|"error"|"warn"} [kind]
 * @param {string} [base]  元素原本的 class（不带 is-*）
 */
export function setLiveNote(el, text, kind = "", base = "") {
  if (!el) return;
  const cls = base || el.dataset.baseClass || el.className.replace(/\s*\b(hidden|is-\w+)\b/g, "").trim();
  el.dataset.baseClass = cls;
  // 进度刷新时常常是同一句：原样不动，免得读屏一遍遍重念
  const sig = `${kind}\u0000${text || ""}`;
  if (el.dataset.liveSig === sig && el.isConnected) return;
  el.dataset.liveSig = sig;
  // 先改角色再写字：报错立刻播报，其余礼貌播报
  el.setAttribute("role", kind === "error" ? "alert" : "status");
  el.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
  el.textContent = text || "";
  el.className = cls + (text ? "" : " hidden") + (kind ? ` is-${kind}` : "");
}
