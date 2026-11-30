/**
 * 墨川 inkstream — 版本号 / CHANGELOG / 页脚的小工具
 *
 * 全部离线：版本号来自 manifest，发布日期来自打进扩展包的 CHANGELOG.md，
 * 「检查更新」只是新标签页打开 GitHub Releases，不发任何请求。
 *
 * CHANGELOG 版本标题的格式固定为：
 *   ## 1.1.0 · 2026-12-01 <!-- notify -->
 * 行尾的 notify 标记表示「更新到这一版后自动打开说明页」（background.js 的 onInstalled 也按这个认）。
 */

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
/** chrome.storage.local：值为 false 表示更新后不自动打开说明页 */
export const OPEN_NOTES_KEY = "inkstream:open-notes-on-update";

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

export async function getOpenNotesOnUpdate() {
  try {
    const got = await chrome.storage.local.get(OPEN_NOTES_KEY);
    return got[OPEN_NOTES_KEY] !== false;
  } catch (e) {
    return true;
  }
}

export async function setOpenNotesOnUpdate(on) {
  try {
    await chrome.storage.local.set({ [OPEN_NOTES_KEY]: !!on });
  } catch (e) {
    /* ignore */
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
const NOTIFY_RE = /<!--\s*notify\s*-->/i;

/**
 * 把 CHANGELOG.md 拆成版本段落
 * @returns {Array<{version: string, date: string, notify: boolean, body: string}>}
 */
export function parseChangelog(text) {
  const out = [];
  let cur = null;
  String(text || "")
    .split(/\r?\n/)
    .forEach((line) => {
      const m = line.match(HEAD_RE);
      if (m) {
        cur = { version: m[1], date: m[2] || "", notify: NOTIFY_RE.test(m[3] || ""), lines: [] };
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
/* 页脚：v1.1.0 · 检查更新 · 备份 · 关于                               */
/* ------------------------------------------------------------------ */

/**
 * 在 el 里渲染一行页脚小字。不含任何推广内容，也不受「隐藏作者信息」控制。
 * @param {HTMLElement} el
 * @param {{ popup?: boolean }} [opts] popup=true 时用 chrome.tabs.create 打开并关掉弹窗
 */
export function renderVersionFooter(el, opts = {}) {
  if (!el) return;
  const popup = !!opts.popup;
  const version = appVersion();
  const settingsUrl = (pane) =>
    chrome.runtime.getURL("app/settings.html") + (popup ? "?from=popup" : "") + `#${pane}`;

  const open = (url) => {
    if (popup) {
      chrome.tabs.create({ url });
      window.close();
    } else {
      window.open(url, "_blank");
    }
  };

  const items = [
    { text: version ? `v${version}` : "墨川", title: "当前版本", plain: true },
    { text: "检查更新", title: "在新标签页打开 GitHub Releases，看有没有新版本（不会发送任何请求）", url: () => LINKS.releases },
    { text: "备份", title: "把文稿、图文、素材和设置打包成一个 zip", url: () => settingsUrl("backup") },
    { text: "关于", title: "如何更新、反馈、隐私说明", url: () => settingsUrl("about") }
  ];

  el.textContent = "";
  items.forEach((item, i) => {
    if (i) {
      const dot = document.createElement("span");
      dot.className = "ver-foot-dot";
      dot.setAttribute("aria-hidden", "true");
      dot.textContent = "·";
      el.appendChild(dot);
    }
    if (item.plain) {
      const span = document.createElement("span");
      span.className = "ver-foot-version";
      span.textContent = item.text;
      span.title = item.title;
      el.appendChild(span);
      return;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ver-foot-link";
    btn.textContent = item.text;
    btn.title = item.title;
    btn.addEventListener("click", () => open(item.url()));
    el.appendChild(btn);
  });
}
