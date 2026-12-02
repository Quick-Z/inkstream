/**
 * 墨川 — 长文编辑器的视图偏好（只存在本机 localStorage）
 *
 * 大纲（outline.js）、专注模式（focus-mode.js）和设置页「编辑器语法」底部的开关共用这里的读写口。
 * 别的页面改了偏好，编辑器靠 storage 事件跟着变（见各模块里的 onPrefChange）。
 */

export const PREF_KEYS = {
  outline: "inkstream:outline", // "0" = 关掉右侧大纲
  typewriter: "inkstream:focus-typewriter", // "1" = 专注模式下打字机滚动
  dim: "inkstream:focus-dim" // "1" = 专注模式下非当前段落变淡
};

const DEFAULTS = { outline: true, typewriter: false, dim: false };

export function getPref(name) {
  const key = PREF_KEYS[name];
  if (!key) return false;
  let raw = null;
  try {
    raw = localStorage.getItem(key);
  } catch (_) {
    raw = null;
  }
  if (raw == null) return !!DEFAULTS[name];
  return raw === "1";
}

export function setPref(name, on) {
  const key = PREF_KEYS[name];
  if (!key) return;
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch (_) {
    /* 存不下就只在本页生效 */
  }
  document.dispatchEvent(new CustomEvent("inkstream:pref-changed", { detail: { name, value: !!on } }));
}

/** 本页改动（inkstream:pref-changed）和别的页面改动（storage）都会回调 fn(name, value) */
export function onPrefChange(fn) {
  document.addEventListener("inkstream:pref-changed", (e) => fn(e.detail.name, e.detail.value));
  window.addEventListener("storage", (e) => {
    const name = Object.keys(PREF_KEYS).find((n) => PREF_KEYS[n] === e.key);
    if (name) fn(name, getPref(name));
  });
}
