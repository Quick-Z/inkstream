/**
 * 墨川 — 推送面板里的登录提示（U4）
 *
 * push-options.js 每次 sync 时给勾选平台的 .po-extra 调一次 decorateLoginLine：
 * 浏览器里没有这个平台的登录 Cookie 时，在平台行里加一句「没检测到登录 · 去登录」。
 * 探测复用设置页的同一套逻辑（shared/account-probe.js），只读本机 Cookie，不联网。
 * 用户去登录后切回来（页面重新可见）会重新探测一遍。
 */

import {
  accountForPush,
  cachedLoginStatus,
  invalidateLoginCache,
  loginUrlForPush,
  probePushLogin
} from "../shared/account-probe.js";

function applyLine(extra, id, status) {
  if (!extra || !extra.isConnected) return;
  let line = extra.querySelector(".po-login");
  if (status !== "out") {
    if (line) line.remove();
    return;
  }
  if (line) return;
  line = document.createElement("div");
  line.className = "po-login";
  const text = document.createElement("span");
  text.textContent = "没检测到登录 ·";
  line.appendChild(text);
  const url = loginUrlForPush(id);
  if (url) {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    a.className = "btn tiny";
    a.textContent = "去登录";
    a.addEventListener("click", (e) => e.stopPropagation());
    line.appendChild(a);
  }
  extra.insertBefore(line, extra.firstChild);
}

/** 给一行勾选的平台补上（或去掉）登录提示 */
export function decorateLoginLine(extra, id) {
  if (!extra || !accountForPush(id)) return;
  const cached = cachedLoginStatus(id);
  if (cached) applyLine(extra, id, cached);
  probePushLogin(id)
    .then((r) => applyLine(extra, id, r.status))
    .catch(() => {});
}

/** 重新探测面板里所有已勾选的平台（去登录后切回来时） */
export function refreshLoginLines(root = document) {
  invalidateLoginCache();
  root.querySelectorAll(".platform-item[data-id] .po-extra").forEach((extra) => {
    const li = extra.closest(".platform-item[data-id]");
    if (li) decorateLoginLine(extra, li.dataset.id);
  });
}

let bound = false;
function bindVisibility() {
  if (bound || typeof document === "undefined") return;
  bound = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshLoginLines();
  });
}
bindVisibility();
