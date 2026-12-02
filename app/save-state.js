/**
 * 墨川 — 顶栏的保存状态（UI-25，长文、图文共用）
 *
 * 以前长文只写文字；图文另外写 data-state 和 title（窄屏只剩一个彩色圆点，photo-plus.css）。
 * 现在两边都调 paintSaveState：文字 + data-state + title 一次写好，保存失败时还能弹一次 toast。
 *
 * 状态 → 默认文字 → data-state（圆点颜色，和 photo-plus.css 的 [data-state] 规则对应）：
 *   opened  已打开     ok      （刚打开、没有要存的；和「已保存」一样是绿点）
 *   dirty   未保存     dirty   （黄点）
 *   saving  保存中…   saving  （蓝点）
 *   saved   已保存     ok      （绿点；传 at 时写成「已保存 13:35」）
 *   error   保存失败   error   （红点）
 *   idle    （空）     idle    （灰点：还没有文稿 / 新文稿，没什么可存的）
 *
 * 用法：
 *   import { paintSaveState } from "./save-state.js";
 *   paintSaveState(els.saveState, "dirty");
 *   paintSaveState(els.saveState, "saved", "", { at: Date.now() });            // 已保存 13:35
 *   paintSaveState(els.saveState, "error", saveErrorText(e), { detail: e.message, toastOnError: !isQuotaError(e) });
 *   paintSaveState(els.saveState, "已同步其他窗口");                            // 旧写法：只给文字，自动推断状态
 */

import { pageToast } from "./delete-undo.js";

export const SAVE_STATE_TEXT = Object.freeze({
  opened: "已打开",
  dirty: "未保存",
  saving: "保存中…",
  saved: "已保存",
  error: "保存失败",
  idle: ""
});

/** 状态 → data-state：opened / saved 都画成绿点（photo-plus.css 认的是 "ok"） */
const DATA_STATE = Object.freeze({
  opened: "ok",
  dirty: "dirty",
  saving: "saving",
  saved: "ok",
  error: "error",
  idle: "idle"
});

/** 保存失败时 title 里补的一句：改动没丢，什么时候会再存 */
const ERROR_HINT = "改动还在页面上，继续编辑或离开页面前会再试着保存";

/** 每个元素上次因为哪句报错弹过 toast：同一句不连弹；保存成功后清掉 */
const toasted = new WeakMap();

/**
 * 只有文字的旧调用：按文字猜状态（和图文原来 setSaveState 的判断一致，多认了「已打开」「已保存」）。
 * @param {string} text
 * @returns {"opened"|"dirty"|"saving"|"saved"|"error"|"idle"}
 */
export function inferSaveState(text) {
  const s = String(text || "");
  if (/失败|不足/.test(s)) return "error";
  if (/未保存/.test(s)) return "dirty";
  if (/保存中|正在保存/.test(s)) return "saving";
  if (/已保存|已同步/.test(s)) return "saved";
  if (/已打开/.test(s)) return "opened";
  return "idle";
}

function clock(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * 写保存状态。
 * @param {HTMLElement|null} el                  顶栏的 #save-state
 * @param {"opened"|"dirty"|"saving"|"saved"|"error"|"idle"|string} state
 *        五种状态之一；传别的字符串时当成文字，状态按 inferSaveState 推断（兼容旧的 setSaveState(text)）
 * @param {string} [text]                        覆盖默认文字，例如 saveErrorText(e)「磁盘空间不足，保存失败」、「新图文」
 * @param {object} [opts]
 * @param {number|boolean} [opts.at]             saved 时在文字后面加时间：true = 现在，数字 = 时间戳 →「已保存 13:35」
 * @param {string} [opts.detail]                 error 的具体原因（写进 title）
 * @param {boolean} [opts.toastOnError=false]    error 时弹一次 toast（同一句话不连弹；保存成功后重新计）
 * @param {string} [opts.hint]                   title 末尾的操作提示；默认：长文的状态能点开历史版本时写「点击查看历史版本」
 * @returns {string} 实际写上的 data-state
 */
export function paintSaveState(el, state, text, opts = {}) {
  let kind = state;
  let label = text;
  if (!Object.prototype.hasOwnProperty.call(SAVE_STATE_TEXT, kind)) {
    // 旧写法：paintSaveState(el, "已保存 13:35")
    label = text != null && text !== "" ? text : String(state == null ? "" : state);
    kind = inferSaveState(label);
  }
  const o = opts || {};
  if (label == null || label === "") {
    label = SAVE_STATE_TEXT[kind];
    if (kind === "saved" && o.at) label += ` ${clock(o.at === true ? Date.now() : o.at)}`;
  }
  const dataState = DATA_STATE[kind] || "idle";
  if (!el) return dataState;

  el.textContent = label;
  el.dataset.state = dataState;

  // title：窄屏下只剩圆点时靠它看文字；保存失败写清楚原因和改动还在
  let title = label;
  if (kind === "error") {
    const detail = String(o.detail || "").trim();
    const head = detail && !label.includes(detail) ? `${label}：${detail}` : label;
    title = `${head.replace(/[。.]+$/, "")}。${ERROR_HINT}`;
  }
  const hint =
    o.hint != null ? o.hint : el.dataset.saveHint || (el.classList.contains("save-state-link") ? "点击查看历史版本" : "");
  el.title = hint ? (title ? `${title} · ${hint}` : hint) : title;

  if (kind === "saved" || kind === "opened") toasted.delete(el);
  if (kind === "error" && o.toastOnError) {
    const msg = title;
    if (toasted.get(el) !== msg) {
      toasted.set(el, msg);
      pageToast(msg, { tone: "error" });
    }
  }
  return dataState;
}
