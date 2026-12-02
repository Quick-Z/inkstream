/**
 * 墨川 — 快捷键记法（UI-52，规范见 docs/UI-SPEC.md §6）
 *
 * 界面上写给人看的快捷键一律从这里出：Mac 写 ⌘⌥⇧，Windows / Linux 写 Ctrl+ / Alt+ / Shift+；
 * 键名统一写 Esc、Enter、Tab（不再混用 esc、↩、回车）。
 *
 * 用法：
 *   import { isMac, platformKey, keyLabel, keyFor, platformKeysIn, isModKey } from "./keys.js";
 *   btn.title = `保存（${platformKey("⌘S")}）`;            // Mac「⌘S」，Windows「Ctrl+S」
 *   btn.title = `转换成…（${keyFor("⌘⌥0–9", "Ctrl+Shift+0–9")}）`; // 两边键位不一样时分开写
 *   exit.title = platformKeysIn("退出专注模式（Esc 或 ⌘⇧\\）");  // 整句里的组合键一起换
 *   if (isModKey(e) && e.key === "s") …                   // ⌘ / Ctrl 判定
 *
 * 只做显示和判定，不注册任何快捷键。
 */

/** 当前是不是 Mac（含 iPad）：决定显示 ⌘ 还是 Ctrl */
export const isMac = /Mac|iPhone|iPad/.test(
  (typeof navigator !== "undefined" && (navigator.platform || navigator.userAgent)) || ""
);

/* 键名别名 → 规范写法。只收「同一个键好几种写法」的，未知的原样返回 */
const KEY_NAMES = {
  esc: "Esc",
  escape: "Esc",
  enter: "Enter",
  return: "Enter",
  "↩": "Enter",
  "↵": "Enter",
  "⏎": "Enter",
  回车: "Enter",
  tab: "Tab",
  "⇥": "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→"
};

/**
 * 键名的规范写法：esc → Esc；enter / ↩ / 回车 → Enter；单个字母转大写（s → S）。
 * Backspace 在 Mac 上写 ⌫（和面板里一致），其余平台写 Backspace。
 * @param {string} name
 * @returns {string}
 */
export function keyLabel(name) {
  const raw = String(name == null ? "" : name);
  const key = raw.trim();
  if (!key) return raw;
  const hit = KEY_NAMES[key.toLowerCase()];
  if (hit === "Backspace" || key === "⌫") return isMac ? "⌫" : "Backspace";
  if (hit) return hit;
  if (/^[a-z]$/.test(key)) return key.toUpperCase();
  // 认不出的（「点 +」「拖动 ⋮⋮」「Ctrl+Z」）原样返回，连前后空格一起保留
  return raw;
}

const MOD_MAP = { "⌘": "Ctrl", "⌃": "Ctrl", "⌥": "Alt", "⇧": "Shift" };

/**
 * Mac 写法 → 当前平台：⌘⌥⇧ 换成 Ctrl+ / Alt+ / Shift+（Mac 上原样保留修饰符）。
 * 键名顺带规范成 Esc / Enter（「⇧回车」→ Mac「⇧Enter」、Windows「Shift+Enter」）。
 * 只处理「一个组合键」；整句话里有多个组合键用 platformKeysIn。
 * 注意：⌘⌥0 这类在 Windows 上换的是别的修饰键（Ctrl+Shift+0），要用 keyFor 分开写。
 * @param {string} text 例如 "⌘S"、"⌘⇧Z"、"⇧回车"、"Esc"
 * @returns {string}
 */
export function platformKey(text) {
  const s = String(text || "");
  let rest = s;
  const marks = [];
  while (rest && MOD_MAP[rest[0]]) {
    marks.push(rest[0]);
    rest = rest.slice(1);
  }
  const key = keyLabel(rest);
  if (isMac) return marks.join("") + key;
  const mods = [];
  marks.forEach((m) => {
    if (!mods.includes(MOD_MAP[m])) mods.push(MOD_MAP[m]);
  });
  const order = ["Ctrl", "Alt", "Shift"].filter((m) => mods.includes(m));
  return order.length ? `${order.join("+")}+${key}` : key;
}

/**
 * 两个平台键位不一样时：Mac 用 mac，其余用 win（没给 win 就按 platformKey 换算 mac）。
 * @param {string} mac 例如 "⌘⌥0–9"
 * @param {string} [win] 例如 "Ctrl+Shift+0–9"
 */
export function keyFor(mac, win) {
  if (isMac || win == null) return platformKey(mac);
  return String(win);
}

// 句子里的组合键：一串修饰符 + 一个键（字母数字、符号或常见键名）
const COMBO_RE = /[⌘⌃⌥⇧]+(?:Enter|Esc|Tab|Space|Backspace|Delete|回车|[A-Za-z0-9]|[\\/\[\]\-=.,;'`↑↓←→⌫↩]|)/g;

/**
 * 把一句话里所有 Mac 写法的组合键换成当前平台写法：
 * "撤销（⌘Z）/ 重做（⇧⌘Z）" → Windows「撤销（Ctrl+Z）/ 重做（Ctrl+Shift+Z）」。
 * 单独出现的 esc / 回车 这类键名不动（句子里的中文「回车」可能就是说明文字）。
 * @param {string} text
 */
export function platformKeysIn(text) {
  const s = String(text == null ? "" : text);
  return s.replace(COMBO_RE, (m) => {
    const bare = m.replace(/[⌘⌃⌥⇧]/g, "") === "";
    if (!bare || isMac) return platformKey(m);
    // 单独的修饰键（「按住 ⌥ 拖动」）：Windows 写 Alt，不要拖一个「+」
    return platformKey(m + "x").replace(/\+X$/, "");
  });
}

/**
 * 「主修饰键」是否按下：Mac 看 ⌘（且没按 Ctrl），其余平台看 Ctrl（且没按 ⌘/Win）。
 * @param {KeyboardEvent|MouseEvent} e
 */
export function isModKey(e) {
  if (!e) return false;
  return isMac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey;
}
