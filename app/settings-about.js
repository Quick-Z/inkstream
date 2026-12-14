/**
 * 墨川 — 设置页「关于与支持」
 *
 * - 版本号、「发布于 12 月 1 日」（日期取自打进包里的 CHANGELOG.md，不联网；UI-51 统一用 formatWhen）
 * - 检查更新：去 GitHub 的公开接口问一次版本号，有新版本就在这一行给出下载直链
 * - 开关：隐藏作者信息（localStorage inkstream:hide-author）
 * - 页面里所有 [data-author] 节点都受「隐藏作者信息」控制（主题面板那行灰字也是）
 * - [data-goto-pane] 按钮跳到设置页的其他面板
 */

import {
  appVersion,
  changelogEntry,
  isAuthorHidden,
  setAuthorHidden,
  HIDE_AUTHOR_KEY
} from "./version.js";
import { checkForUpdate, cachedUpdate, isRateLimited, RELEASES_URL } from "../shared/update-check.js";
import { IS_STORE } from "../shared/edition.js";
import { formatWhen } from "../shared/text.js";
import { scrollSettingsTop } from "./settings-scroll.js";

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
  const entry = await changelogEntry(version);
  // CHANGELOG 里写的是 2026-12-01：按本地日期拆开，别用 new Date("2026-12-01")（那是 UTC 零点，西半球会差一天）
  const m = entry && /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(entry.date || "").trim());
  const when = m ? formatWhen(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), { time: false }) : "";
  releasedEl.textContent = when ? `发布于 ${when}` : "";
  if (when) releasedEl.title = `CHANGELOG 里的发布日期：${entry.date}`;
}

/* ------------------------------------------------------------------ */
/* 检查更新                                                            */
/* ------------------------------------------------------------------ */

/** 下载入口统一一种写法（UI-57）：有 zip 直链时「下载 v0.9.1（zip）」，没有时去 Releases 页面 */
function downloadLabel(result) {
  return result.latest.asset ? `下载 v${result.latest.version}（zip）` : "去 Releases 下载";
}

/**
 * 把一次检查结果画到版本行上（UI-57：和首页页脚同一组说法）：
 *   有新版本 v0.9.1 · 下载 v0.9.1（zip）   /   已是最新   /   检查失败，稍后再试
 * @param {object|null} result shared/update-check.js 的返回值
 */
function paintUpdate(result) {
  const box = $("about-update");
  const btn = $("btn-check-update");
  if (!box || !btn) return;

  const checked = !!(result && result.checkedAt);
  const hasNew = !!(result && result.hasUpdate);
  const failed = checked && result && !result.ok;

  box.textContent = "";
  box.className = "about-update" + (hasNew ? " is-new" : failed ? " is-err" : "");
  box.hidden = !checked;

  if (hasNew) {
    const label = document.createElement("span");
    label.textContent = `有新版本 v${result.latest.version}`;
    box.appendChild(label);
    const a = document.createElement("a");
    a.href = (result.latest.asset && result.latest.asset.url) || result.latest.url || RELEASES_URL;
    a.target = "_blank";
    a.rel = "noreferrer";
    a.textContent = downloadLabel(result);
    box.appendChild(a);
  } else if (failed) {
    // 接口限流单独说清楚：不是网络坏，是 GitHub 对同一个出口 IP 每小时只放 60 次匿名请求
    const limited = isRateLimited(result);
    box.textContent = limited ? "GitHub 接口限流，等几分钟再试" : "检查失败，稍后再试";
    box.title = result.error
      ? `原因：${result.error}${limited ? "（同一个出口 IP 每小时只有 60 次匿名额度，很多人共用时会用完）" : ""}`
      : "";
  } else if (checked && result.ok && !result.latest) {
    box.textContent = "仓库里还没有发布记录";
  } else if (checked) {
    box.textContent = "已是最新";
  }

  btn.textContent = hasNew ? "重新检查" : "检查更新";
  btn.title = checked
    ? `上次检查：${formatWhen(result.checkedAt)}（只读 GitHub 的版本号）`
    : "问一次 GitHub 的公开接口，看有没有新版本";
  if (!failed) box.removeAttribute("title");

  // 侧栏「关于与支持」上的小红点（和工具栏图标、齿轮上的一样）：不管当前停在哪一面都要跟着亮
  const navNew = $("nav-about-new");
  if (navNew) navNew.hidden = !hasNew;
}

async function runUpdateCheck(force) {
  const btn = $("btn-check-update");
  if (!btn || btn.dataset.busy) return;
  btn.dataset.busy = "1";
  btn.disabled = true;
  btn.textContent = "检查中…";
  const result = await checkForUpdate({ force });
  delete btn.dataset.busy;
  btn.disabled = false;
  paintUpdate(result);
}

/* ------------------------------------------------------------------ */

export function mountAbout() {
  applyAuthorVisibility();
  renderVersion();

  // 商店版由 Chrome 自动更新：不显示「检查更新」，也不联网
  if (IS_STORE) {
    ["btn-check-update", "about-update"].forEach((id) => {
      const node = $(id);
      if (node) node.hidden = true;
    });
  }
  // 先把缓存画出来，再决定要不要联网；没缓存就先空着，别闪一下「已是最新」
  if (!IS_STORE) cachedUpdate()
    .then((cached) => {
      if (cached.checkedAt) paintUpdate(cached);
    })
    .catch(() => {});
  if (!IS_STORE) checkForUpdate().then(paintUpdate).catch(() => {});

  const checkBtn = $("btn-check-update");
  if (checkBtn && !IS_STORE) checkBtn.addEventListener("click", () => runUpdateCheck(true));

  const hideBox = $("about-hide-author");
  if (hideBox) {
    hideBox.addEventListener("change", () => {
      setAuthorHidden(hideBox.checked);
      applyAuthorVisibility();
    });
  }

  window.addEventListener("storage", (e) => {
    if (e.key === HIDE_AUTHOR_KEY) applyAuthorVisibility();
  });

  document.querySelectorAll("[data-goto-pane]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      location.hash = `#${btn.dataset.gotoPane}`;
      scrollSettingsTop();
    });
  });
}
