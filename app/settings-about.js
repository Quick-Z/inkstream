/**
 * 墨川 inkstream — 设置页「关于与支持」
 *
 * - 版本号、「发布于 N 天前」（日期取自打进包里的 CHANGELOG.md，不联网）
 * - 两个开关：隐藏作者信息（localStorage inkstream:hide-author）、
 *   更新后自动打开说明（chrome.storage.local inkstream:open-notes-on-update）
 * - 页面里所有 [data-author] 节点都受「隐藏作者信息」控制（主题面板那行灰字也是）
 * - [data-goto-pane] 按钮跳到设置页的其他面板
 */

import {
  appVersion,
  daysSinceRelease,
  changelogEntry,
  isAuthorHidden,
  setAuthorHidden,
  getOpenNotesOnUpdate,
  setOpenNotesOnUpdate,
  HIDE_AUTHOR_KEY
} from "./version.js";

const $ = (id) => document.getElementById(id);

export function applyAuthorVisibility() {
  const hidden = isAuthorHidden();
  document.querySelectorAll("[data-author]").forEach((el) => {
    el.hidden = hidden;
  });
  const box = $("about-hide-author");
  if (box) box.checked = hidden;
}

async function renderVersion() {
  const version = appVersion();
  const versionEl = $("about-version");
  if (versionEl) versionEl.textContent = version ? `v${version}` : "—";

  const releasedEl = $("about-released");
  if (!releasedEl) return;
  const [entry, days] = await Promise.all([changelogEntry(version), daysSinceRelease(version)]);
  if (!entry || days == null) {
    releasedEl.textContent = "";
    return;
  }
  releasedEl.textContent =
    days === 0 ? `发布于 ${entry.date}（今天）` : `发布于 ${entry.date}（${days} 天前）`;
}

export function mountAbout() {
  applyAuthorVisibility();
  renderVersion();

  const hideBox = $("about-hide-author");
  if (hideBox) {
    hideBox.addEventListener("change", () => {
      setAuthorHidden(hideBox.checked);
      applyAuthorVisibility();
    });
  }

  const notesBox = $("about-open-notes");
  if (notesBox) {
    getOpenNotesOnUpdate().then((on) => {
      notesBox.checked = on;
    });
    notesBox.addEventListener("change", () => {
      setOpenNotesOnUpdate(notesBox.checked);
    });
  }

  // 别的页面（比如欢迎页）改了开关，这边跟着变
  window.addEventListener("storage", (e) => {
    if (e.key === HIDE_AUTHOR_KEY) applyAuthorVisibility();
  });

  document.querySelectorAll("[data-goto-pane]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      location.hash = `#${btn.dataset.gotoPane}`;
      window.scrollTo({ top: 0, behavior: "auto" });
    });
  });

  const notesLink = $("about-notes-link");
  if (notesLink) notesLink.href = "welcome.html?from=update";
}
