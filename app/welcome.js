/**
 * 墨川 inkstream — 欢迎页 / 更新说明页
 *
 * - 首次安装：三步上手、只到草稿、怎么更新、备份提示、作者卡。
 * - ?from=update：顶部显示这一版的 CHANGELOG，并提供「刷新已打开的平台标签页」。
 * - 「隐藏作者信息」打开时，所有 [data-author] 节点都不显示。
 * - 不联网：版本号和更新说明都来自扩展包里的 manifest / CHANGELOG.md。
 */

import { loadDoc } from "./store.js";
import {
  appVersion,
  changelogEntry,
  isAuthorHidden,
  HIDE_AUTHOR_KEY
} from "./version.js";

const $ = (id) => document.getElementById(id);

function applyAuthorVisibility() {
  const hidden = isAuthorHidden();
  document.querySelectorAll("[data-author]").forEach((el) => {
    el.hidden = hidden;
  });
}

async function hasAnyDoc() {
  try {
    const [articles, photos] = await Promise.all([
      loadDoc("article-index").catch(() => null),
      loadDoc("photo-index").catch(() => null)
    ]);
    return !!(articles && articles.length) || !!(photos && photos.length);
  } catch (e) {
    return false;
  }
}

function renderMarkdown(text) {
  const box = $("update-notes");
  if (!box) return;
  const src = String(text || "").trim();
  if (!src) {
    box.innerHTML = `<p class="welcome-muted">这个版本没有写更新说明，直接开始用就好。</p>`;
    return;
  }
  if (typeof window.markdownit !== "function") {
    const pre = document.createElement("pre");
    pre.textContent = src;
    box.textContent = "";
    box.appendChild(pre);
    return;
  }
  const md = window.markdownit({ html: false, linkify: true, breaks: false });
  box.innerHTML = md.render(src);
  box.querySelectorAll("a").forEach((a) => {
    a.target = "_blank";
    a.rel = "noreferrer";
  });
}

/* ------------------------------------------------------------------ */
/* 刷新平台标签页                                                       */
/* ------------------------------------------------------------------ */

function patternToRegExp(pattern) {
  if (pattern === "<all_urls>") return /^(https?|file|ftp):\/\//i;
  const m = /^(\*|https?|file|ftp):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!m) return null;
  const scheme = m[1] === "*" ? "https?" : m[1];
  const host =
    m[2] === "*"
      ? "[^/]+"
      : m[2].replace(/^\*\./, "(?:[^/]+\\.)?").replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const path = m[3].replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  try {
    return new RegExp(`^${scheme}://${host}${path}$`, "i");
  } catch (e) {
    return null;
  }
}

async function refreshPlatformTabs() {
  const status = $("refresh-status");
  const btn = $("btn-refresh-tabs");
  if (!btn) return;
  btn.disabled = true;
  if (status) status.textContent = "正在找已经打开的平台页面…";
  try {
    const manifest = chrome.runtime.getManifest();
    const patterns = new Set();
    (manifest.content_scripts || []).forEach((cs) => {
      (cs.matches || []).forEach((p) => patterns.add(p));
    });
    const res = [...patterns].map(patternToRegExp).filter(Boolean);
    const tabs = await chrome.tabs.query({});
    const targets = tabs.filter((tab) => {
      if (!tab.id || !tab.url) return false;
      if (!/^https?:/i.test(tab.url)) return false;
      return res.some((re) => re.test(tab.url));
    });
    if (!targets.length) {
      if (status) status.textContent = "没有打开的受支持平台页面。";
      return;
    }
    for (const tab of targets) {
      try {
        await chrome.tabs.reload(tab.id);
      } catch (e) {
        /* 单个页面失败不影响其他 */
      }
    }
    if (status) status.textContent = `已刷新 ${targets.length} 个平台页面。`;
  } catch (e) {
    if (status) status.textContent = `刷新失败：${(e && e.message) || e}`;
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  applyAuthorVisibility();
  const version = appVersion();
  $("welcome-version").textContent = version ? `v${version}` : "";

  const params = new URLSearchParams(location.search);
  const fromUpdate = params.get("from") === "update";
  document.title = fromUpdate ? "这一版更新了什么 · 墨川 inkstream" : "欢迎 · 墨川 inkstream";

  if (fromUpdate) {
    $("welcome-title").textContent = "这一版更新了什么";
  }

  // 升级提示：从说明页进来，或本机一篇文稿都没有（可能刚换了扩展文件夹）
  const hasDocs = await hasAnyDoc();
  if (fromUpdate || !hasDocs) {
    $("upgrade-note").hidden = false;
  }

  if (fromUpdate) {
    const section = $("update-section");
    section.hidden = false;
    const entry = await changelogEntry(version);
    $("update-version").textContent = entry && entry.date ? `${entry.date}` : version ? `v${version}` : "";
    renderMarkdown(entry ? entry.body : "");
  } else {
    // 首次安装不展开整页 CHANGELOG，留一个入口就够了
    const entry = await changelogEntry(version);
    if (entry) {
      const p = document.createElement("p");
      p.className = "welcome-muted";
      p.innerHTML = `当前版本 v${version}。想先看这一版改了什么，可以<a href="welcome.html?from=update">打开更新说明</a>。`;
      $("welcome-title").after(p);
    }
  }

  $("btn-refresh-tabs").addEventListener("click", refreshPlatformTabs);

  window.addEventListener("storage", (e) => {
    if (e.key === HIDE_AUTHOR_KEY) applyAuthorVisibility();
  });

  // 只在更新说明页显示刷新按钮；首次安装没有旧标签页的问题
  if (!fromUpdate) {
    const actions = document.querySelector(".welcome-update-actions");
    if (actions) actions.hidden = true;
    document.querySelectorAll("#update-section").forEach((el) => (el.hidden = true));
  }
}

document.addEventListener("DOMContentLoaded", init);
