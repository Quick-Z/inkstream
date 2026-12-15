/**
 * 墨川 — 版本号 / CHANGELOG / 页脚的小工具
 *
 * 版本号和发布日期都是离线的：版本号来自 manifest，发布日期来自打进扩展包的 CHANGELOG.md。
 * 联网只有检查更新这一件事：打开页面时顺手查一次、后台每 12 小时一次，读的是 GitHub Releases
 * 的公开版本号（细节见 shared/update-check.js）。
 *
 * CHANGELOG 版本标题的格式固定为：
 *   ## 0.9.0 · 2026-12-01
 */

import { checkForUpdate, isRateLimited, RELEASES_URL } from "../shared/update-check.js";
import { IS_STORE } from "../shared/edition.js";
import { openAppPage } from "./nav.js";

export const REPO_URL = "https://github.com/Quick-Z/inkstream";
export const LINKS = {
  repo: REPO_URL,
  releases: `${REPO_URL}/releases`,
  issues: `${REPO_URL}/issues/new`,
  status: `${REPO_URL}/blob/main/STATUS.md`,
  changelog: `${REPO_URL}/blob/main/CHANGELOG.md`,
  themes: `${REPO_URL}/blob/main/THEMES.md`
};

/** localStorage：值为 "1" 表示隐藏所有作者信息 */
export const HIDE_AUTHOR_KEY = "inkstream:hide-author";

export function isAuthorHidden() {
  try {
    return localStorage.getItem(HIDE_AUTHOR_KEY) === "1";
  } catch (e) {
    return false;
  }
}

export function setAuthorHidden(hidden) {
  try {
    if (hidden) localStorage.setItem(HIDE_AUTHOR_KEY, "1");
    else localStorage.removeItem(HIDE_AUTHOR_KEY);
  } catch (e) {
    /* 隐私模式写不进去就算了 */
  }
}

/** 当前扩展版本号（manifest.json 的 version），拿不到时返回 "" */
export function appVersion() {
  try {
    return (typeof chrome !== "undefined" && chrome.runtime?.getManifest?.().version) || "";
  } catch (e) {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* CHANGELOG                                                           */
/* ------------------------------------------------------------------ */

const HEAD_RE = /^##\s+v?(\d+(?:\.\d+){1,3}(?:[-+][\w.]+)?)\s*(?:·\s*(\d{4}-\d{2}-\d{2}))?(.*)$/;

/**
 * 把 CHANGELOG.md 拆成版本段落
 * @returns {Array<{version: string, date: string, body: string}>}
 */
export function parseChangelog(text) {
  const out = [];
  let cur = null;
  String(text || "")
    .split(/\r?\n/)
    .forEach((line) => {
      const m = line.match(HEAD_RE);
      if (m) {
        cur = { version: m[1], date: m[2] || "", lines: [] };
        out.push(cur);
        return;
      }
      // 遇到别的二级标题（不是版本号）就结束当前段落
      if (/^##\s/.test(line)) {
        cur = null;
        return;
      }
      if (cur) cur.lines.push(line);
    });
  return out.map(({ lines, ...rest }) => ({ ...rest, body: lines.join("\n").trim() }));
}

let changelogPromise = null;

/** 读打进扩展包的 CHANGELOG.md（读不到返回 ""） */
export function loadChangelog() {
  if (!changelogPromise) {
    changelogPromise = (async () => {
      try {
        const res = await fetch(chrome.runtime.getURL("CHANGELOG.md"), { cache: "no-store" });
        return res.ok ? await res.text() : "";
      } catch (e) {
        return "";
      }
    })();
  }
  return changelogPromise;
}

/** 某个版本（默认当前版本）在 CHANGELOG 里的条目，没有就返回 null */
export async function changelogEntry(version = appVersion()) {
  const list = parseChangelog(await loadChangelog());
  return list.find((e) => e.version === version) || null;
}

/** 当前版本发布于几天前（按 CHANGELOG 里的日期算，没写日期返回 null；未来日期按 0 天） */
export async function daysSinceRelease(version = appVersion()) {
  const entry = await changelogEntry(version);
  if (!entry || !entry.date) return null;
  const [y, m, d] = entry.date.split("-").map(Number);
  const released = new Date(y, m - 1, d).getTime();
  if (!Number.isFinite(released)) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((today.getTime() - released) / 86400000));
}

/* ------------------------------------------------------------------ */
/* 页脚：v0.9.0 · 检查更新 · 备份 · 关于                               */
/* ------------------------------------------------------------------ */

/**
 * 在 el 里渲染一行页脚小字。不含任何推广内容，也不受「隐藏作者信息」控制。
 *
 * 「检查更新」是真的去查：点一下强制问一次 GitHub，有新版本就直接打开 Releases；
 * 已经是最新就地把文字改成「已是最新」，3 秒后复原。页面打开时还会静默查一次（6 小时内复用缓存），
 * 查到新版就把这一项变成强调色的「有新版本 v0.9.2」。
 *
 * 「备份」「关于」是墨川自己的设置页：复用已开的设置标签（UI-26，nav.js）；GitHub 这类外链照旧新开。
 *
 * @param {HTMLElement} el
 * @param {{ popup?: boolean }} [opts] popup=true 时用 chrome.tabs.create 打开并关掉弹窗
 */
export function renderVersionFooter(el, opts = {}) {
  if (!el) return;
  const popup = !!opts.popup;
  const version = appVersion();

  /** 外链（GitHub Releases）：新标签页，不带 opener */
  const open = (url) => {
    if (popup) {
      chrome.tabs.create({ url });
      window.close();
    } else {
      window.open(url, "_blank", "noopener");
    }
  };

  /** 设置页的某一面：有开着的设置页就切过去，没有才新开 */
  const openSettings = async (pane) => {
    await openAppPage("settings.html", {
      hash: pane,
      ...(popup ? { query: "from=popup", opener: false } : {})
    }).catch(() => {});
    if (popup) window.close();
  };

  el.textContent = "";

  const addDot = () => {
    const dot = document.createElement("span");
    dot.className = "ver-foot-dot";
    dot.setAttribute("aria-hidden", "true");
    dot.textContent = "·";
    el.appendChild(dot);
  };

  const addLink = (text, title, onClick) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ver-foot-link";
    btn.textContent = text;
    btn.title = title;
    btn.addEventListener("click", onClick);
    el.appendChild(btn);
    return btn;
  };

  const spanVersion = document.createElement("span");
  spanVersion.className = "ver-foot-version";
  spanVersion.textContent = version ? `v${version}` : "墨川";
  spanVersion.title = "当前版本";
  el.appendChild(spanVersion);

  addDot();

  // 检查更新：商店版没有（商店会自动更新），见 docs/打包规范.md
  if (!IS_STORE) {
    mountUpdateLink();
    addDot();
  }
  // UI-48：「文稿」是长文和图文的统称，这里分开写清楚
  let backupTip = "把长文、图文和设置打包成一个 zip";
  /* @dev-only */ backupTip = "把长文、图文、素材库和设置打包成一个 zip"; /* @end-dev-only */
  addLink("备份", backupTip, () => openSettings("backup"));
  addDot();
  addLink("关于", "如何更新、反馈、隐私说明", () => openSettings("about"));


  function mountUpdateLink() {
    /* ---------------- 检查更新 ---------------- */

    let state = null; // 最近一次检查结果（cachedUpdate / checkForUpdate 的形状）
    let flashTimer = null;

    const paintUpdate = () => {
      const hasNew = !!(state && state.hasUpdate);
      btnUpdate.classList.toggle("is-new", hasNew);
      btnUpdate.textContent = hasNew ? `有新版本 v${state.latest.version}` : "检查更新";
      btnUpdate.title = hasNew
        ? `GitHub 上已经发布 v${state.latest.version}，点开 Releases 下载 zip`
        : "问一次 GitHub 的公开接口，看有没有新版本（只读版本号，不发送任何本地数据）";
    };

    const btnUpdate = addLink("检查更新", "", async () => {
      // 已经知道有新版本：直接去下载页，不再问一遍
      if (state && state.hasUpdate) {
        open((state.latest && state.latest.url) || RELEASES_URL);
        return;
      }
      if (btnUpdate.dataset.busy) return;
      btnUpdate.dataset.busy = "1";
      btnUpdate.disabled = true;
      btnUpdate.textContent = "检查中…";
      const result = await checkForUpdate({ force: true });
      delete btnUpdate.dataset.busy;
      btnUpdate.disabled = false;
      state = result;
      if (result.hasUpdate) {
        paintUpdate();
        open((result.latest && result.latest.url) || RELEASES_URL);
        return;
      }
      if (result.ok) {
        btnUpdate.textContent = "已是最新";
        btnUpdate.title = "已经是当前最新的版本";
      } else {
        // P2-10 / UI-57：原因放进 title，正文和设置页同一个说法
        const limited = isRateLimited(result);
        btnUpdate.textContent = limited ? "接口限流，等几分钟再试" : "检查失败，稍后再试";
        btnUpdate.title = result.error
          ? `原因：${result.error}${limited ? "（同一个出口 IP 每小时只有 60 次匿名额度，很多人共用时会用完）" : ""}`
          : "这次没能连上 GitHub";
      }
      clearTimeout(flashTimer);
      flashTimer = setTimeout(paintUpdate, 3600);
    });

    paintUpdate();

    // 静默检查：有缓存就用缓存，过期才发请求；慢一点也无所谓，不挡首屏
    checkForUpdate()
      .then((result) => {
        state = result;
        paintUpdate();
      })
      .catch(() => {});
  }
}
