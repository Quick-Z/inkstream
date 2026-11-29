/**
 * 墨川 inkstream — 「清理」的时间戳
 *
 * 设置页清理前写一条 { at, scope } 到 localStorage；
 * 编辑器 / 图文保存时对照它：这次保存如果开始于清理之前，就直接放弃，
 * 免得清完又被一个还在路上的自动保存写回来。
 */

export const WIPE_KEY = "inkstream:data-wiped";

export function wipeRecord() {
  try {
    return JSON.parse(localStorage.getItem(WIPE_KEY) || "null");
  } catch (e) {
    return null;
  }
}

export function wipedSince(startedAt, scope) {
  const w = wipeRecord();
  if (!w || !w.at) return false;
  return w.at > startedAt && (w.scope === "all" || w.scope === scope);
}

export function stampWipe(scope) {
  try {
    localStorage.setItem(WIPE_KEY, JSON.stringify({ at: Date.now(), scope }));
  } catch (e) {
    /* 存不下就算了，主要防线还是 wiped 广播 */
  }
}
