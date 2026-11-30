/**
 * 墨川 inkstream — 编辑器顶部的来源条（长文 / 图文共用）
 *
 * 从素材库转过来的稿子带着 doc.source = { platform, url, author }：
 * 在编辑器顶部写清「来自 平台 · 作者 · 原文链接（新标签页打开）」。
 * 只在墨川自己的编辑器里显示，不会进推送内容。
 */

import { platformById } from "../shared/platforms.js";

function safeHttpUrl(url) {
  try {
    const u = new URL(String(url || ""));
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch (e) {
    return "";
  }
}

/** 取出合法的 source 对象；没有或内容全空时返回 null */
export function normalizeSource(source) {
  if (!source || typeof source !== "object") return null;
  const platform = String(source.platform || "").trim();
  const url = String(source.url || "").trim();
  const author = String(source.author || "").trim();
  if (!platform && !url && !author) return null;
  return { platform, url, author };
}

/**
 * @param {HTMLElement|null} el  来源条容器（#source-bar）
 * @param {{platform?:string,url?:string,author?:string}|null} source
 */
export function renderSourceBar(el, source) {
  if (!el) return;
  const src = normalizeSource(source);
  el.textContent = "";
  if (!src) {
    el.hidden = true;
    return;
  }
  const plat = platformById(src.platform);
  const parts = [];
  const lead = document.createElement("span");
  lead.className = "source-bar-lead";
  lead.textContent = "来自";
  el.appendChild(lead);

  if (src.platform) parts.push(document.createTextNode((plat && plat.label) || src.platform));
  if (src.author) {
    const who = document.createElement("span");
    who.className = "source-bar-author";
    who.textContent = src.author;
    parts.push(who);
  }
  const href = safeHttpUrl(src.url);
  if (href) {
    const a = document.createElement("a");
    a.className = "source-bar-link";
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = "原文链接";
    a.title = `${href}（新标签页打开）`;
    parts.push(a);
  }
  parts.forEach((node, i) => {
    if (i) {
      const dot = document.createElement("span");
      dot.className = "source-bar-dot";
      dot.textContent = "·";
      el.appendChild(dot);
    }
    el.appendChild(node);
  });
  el.hidden = false;
}
