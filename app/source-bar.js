/**
 * 墨川 — 编辑器顶部的来源条（长文 / 图文共用）
 *
 * 从采集库转过来的稿子带着 doc.source = { platform, url, author }：
 * 在编辑器顶部写清「来自 平台 · 作者 · 原文链接（新标签页打开）」。
 * 只在墨川自己的编辑器里显示，不会进推送内容。
 */

import { platformById } from "../shared/platforms.js";
import { openAppPage } from "./nav.js";
import { upgradeSelect } from "./select-menu.js";

/** 只放行 http(s)：采集库「打开原帖」等链接也用这一份（S12） */
export function safeHttpUrl(url) {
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
  const id = String(source.id || source.collectId || "").trim();
  const platform = String(source.platform || "").trim();
  const url = String(source.url || "").trim();
  const author = String(source.author || "").trim();
  if (!id && !platform && !url && !author) return null;
  return { id, platform, url, author };
}

/**
 * @param {HTMLElement|null} el  来源条容器（#source-bar）
 * @param {{id?:string,collectId?:string,platform?:string,url?:string,author?:string}|null} source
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
  if (Array.isArray(source.sources)) {
    const select = document.createElement("select");
    select.className = "source-bar-link";
    select.setAttribute("aria-label", "在素材库查看来源");
    const Option = el.ownerDocument.defaultView.Option;
    select.add(new Option("在素材库查看…", ""));
    for (const [index, item] of source.sources.entries()) {
      const row = normalizeSource(item);
      if (!row?.id) continue;
      const label = [platformById(row.platform)?.label || row.platform, row.author].filter(Boolean).join(" · ");
      select.add(new Option(`${index + 1}. ${label || "素材"}`, row.id));
    }
    select.addEventListener("change", () => {
      const id = select.value;
      select.value = "";
      if (id) openAppPage("collect.html", { query: { id } }).catch(() => {});
    });
    if (select.options.length > 1) parts.push(select);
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
  // P2-6：回到素材库里这条记录
  if (src.id) {
    const back = document.createElement("a");
    back.className = "source-bar-link";
    back.href = `collect.html?id=${encodeURIComponent(src.id)}`;
    back.textContent = "在素材库查看";
    back.addEventListener("click", (e) => {
      e.preventDefault();
      openAppPage("collect.html", { query: { id: src.id } }).catch(() => {});
    });
    parts.push(back);
  }
  parts.forEach((node, i) => {
    if (i) {
      const dot = document.createElement("span");
      dot.className = "source-bar-dot";
      dot.textContent = "·";
      el.appendChild(dot);
    }
    el.appendChild(node);
    if (node.tagName === "SELECT") upgradeSelect(node);
  });
  el.hidden = false;
}
