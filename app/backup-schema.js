/**
 * 墨川 — 备份的键名白名单与结构校验（S2，含 S7 的导出范围）
 *
 * 导出和恢复都只认这里列出来的东西：
 *   · localStorage：LS_RULES 里的键（加上按文稿存的短标题 inkstream:title-overrides:<id>），逐键校验；
 *     账号昵称、上次打开哪篇、平台勾选、侧栏开合这类「这台电脑自己的状态」不导出也不恢复。
 *   · chrome.storage.local：CS_RULES 里的键；进行中的推送 / 采集任务永远不进备份。
 *   · IndexedDB：文章 / 图文 / 采集三族 + 旧版 current、current-images；其他键一律丢弃。
 *     另有 article-versions:<id>（长文历史版本，cleanVersionList 在 versions-store.js）和
 *     article-trash / photo-trash / collect-trash（最近删除，cleanTrashList）：默认不导出，导出时勾选才带。
 *   · 封面只接受 data:image/(png|jpeg|webp|gif)，正文图片只接受 data:image/*；时间戳截到不超过现在。
 *
 * 新增一个需要随备份走的设置键：在 LS_RULES / CS_RULES 里加一行（label + validate），别处不用改。
 */

import { makeDraftTheme, DEFAULT_THEMES } from "./themes.js";
import { JUEJIN_THEME_IDS } from "../shared/juejin-themes.js";
import { AUTO_PUBLISH_KEY, AUTO_PUBLISH_PLATFORMS } from "../shared/auto-publish.js";
import { BODY_WRAP_KEY, normalizeBodyWrap, bodyWrapIsEmpty } from "../shared/body-wrap.js";
import { TITLE_OVERRIDE_PREFIX, TEXT_OVERRIDE_PREFIX } from "./local-residue.js";
import { cleanPlatformEdits, editScope } from "../shared/platform-edits.js";
import { COLLECT_LIBRARY_KEY, cleanCollectLibraryRaw } from "./collect-library.js";
import { CONTENT_PLAN_KEY, cleanContentPlan } from "../shared/content-plan.js";

export { TITLE_OVERRIDE_PREFIX, TEXT_OVERRIDE_PREFIX };

export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const COVER_DATA_URL = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]*$/i;
const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|webp|gif|avif|bmp|svg\+xml);base64,[A-Za-z0-9+/=\s]*$/i;
const PLATFORM_ID = /^[a-z][a-z0-9_]{0,31}$/;

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

export const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Blob);

export function isSafeId(id) {
  return typeof id === "string" && SAFE_ID.test(id);
}

/** 时间戳：不是数字给 0，未来的时间截到现在（防「永远更新」「永远新鲜」） */
export function clampStamp(value, now = Date.now()) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, now);
}

export function isSafeCover(value) {
  return typeof value === "string" && COVER_DATA_URL.test(value);
}

export function isSafeImageDataUrl(value) {
  return typeof value === "string" && IMAGE_DATA_URL.test(value);
}

function httpUrlOrEmpty(value) {
  const s = typeof value === "string" ? value.trim() : "";
  return /^https?:\/\//i.test(s) ? s.slice(0, 4096) : "";
}

/** 文件名清洗：和 collect-core 的 fileNameFor 同一套字符规则 */
export function cleanFileName(name, fallback = "file") {
  const base = String(name == null ? "" : name)
    .replace(/[^\w\u4e00-\u9fa5.-]/g, "")
    .replace(/^\.+/, "")
    .replace(/\.{2,}/g, ".")
    .slice(0, 80);
  return base || fallback;
}

/** MIME：只留 type/subtype 这种形状，其余当空 */
export function cleanMime(value) {
  const s = String(value || "").toLowerCase().split(";")[0].trim();
  return /^[a-z]+\/[a-z0-9.+-]{1,64}$/.test(s) ? s : "";
}

/** 扁平对象：只留字符串 / 数字 / 布尔，键名像标识符，数量和长度都有上限 */
function flatObject(value, { maxKeys = 40, maxLen = 400 } = {}) {
  if (!isPlainObject(value)) return null;
  const out = {};
  let n = 0;
  for (const key of Object.keys(value)) {
    if (n >= maxKeys) break;
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key)) continue;
    const v = value[key];
    if (typeof v === "string") out[key] = v.slice(0, maxLen);
    else if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "boolean") out[key] = v;
    else continue;
    n += 1;
  }
  return out;
}

function parseJson(raw) {
  if (typeof raw !== "string" || raw.length > 2 * 1024 * 1024) return undefined;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return undefined;
  }
}

const enumOf =
  (...values) =>
  (raw) =>
    values.includes(raw) ? raw : null;

/* ------------------------------------------------------------------ */
/* localStorage                                                        */
/* ------------------------------------------------------------------ */

/** 主题：逐个过 themes.js 的 normalize（经 makeDraftTheme），id 必须干净，最多 100 套 */
export function cleanThemesRaw(raw) {
  const list = parseJson(raw);
  if (!Array.isArray(list)) return null;
  const out = [];
  const seen = new Set();
  for (const t of list) {
    if (out.length >= 100) break;
    if (!isPlainObject(t) || !isSafeId(t.id) || seen.has(t.id)) continue;
    seen.add(t.id);
    const preset = DEFAULT_THEMES.find((d) => d.id === t.id);
    const norm = makeDraftTheme({ ...t, id: t.id, structure: preset ? preset.structure : t.structure });
    delete norm.custom;
    out.push(norm);
  }
  return JSON.stringify(out);
}

function cleanCoverSeries(raw) {
  const v = flatObject(parseJson(raw), { maxKeys: 20, maxLen: 120 });
  if (!v) return null;
  if ("accent" in v && !/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(v.accent))) delete v.accent;
  if ("themeId" in v && v.themeId !== "" && !isSafeId(v.themeId)) delete v.themeId;
  if ("issue" in v) v.issue = Math.max(0, Math.min(99999, Math.floor(Number(v.issue) || 0)));
  return JSON.stringify(v);
}

function cleanCardPrefs(raw) {
  const v = flatObject(parseJson(raw), { maxKeys: 20, maxLen: 40 });
  return v ? JSON.stringify(v) : null;
}

/** 各平台短标题 / 短文案：{ [平台 id]: 字符串 }，按文稿存 */
export function cleanTitleOverridesRaw(raw, maxLen = 200) {
  const v = parseJson(raw);
  if (!isPlainObject(v)) return null;
  const out = {};
  Object.keys(v)
    .slice(0, 40)
    .forEach((key) => {
      if (!PLATFORM_ID.test(key) || typeof v[key] !== "string") return;
      const text = v[key].slice(0, maxLen);
      if (text.trim()) out[key] = text;
    });
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

/**
 * 进备份的 localStorage 键：label 给确认弹窗用，validate(raw) 返回清洗后的字符串或 null（丢弃）。
 * 没列在这里的键不导出、不恢复。
 */
export const LS_RULES = {
  [COLLECT_LIBRARY_KEY]: { label: "素材收藏和合集", validate: cleanCollectLibraryRaw, merge: "collect" },
  "inkstream:appearance": { label: "界面主题", validate: enumOf("light", "dark", "system") },
  "inkstream:themes:v1": { label: "主题", validate: cleanThemesRaw, merge: "themes" },
  "inkstream:default-theme": { label: "默认主题", validate: (raw) => (isSafeId(raw) ? raw : null) },
  "inkstream:wechat-link-mode": { label: "公众号外链处理", validate: enumOf("keep", "footnote", "text") },
  "inkstream:juejin-theme": { label: "掘金主题", validate: (raw) => (JUEJIN_THEME_IDS.has(raw) ? raw : null) },
  "inkstream:image-ref-mode": { label: "图片引用方式", validate: enumOf("internal", "path") },
  "inkstream:push-image-mode": { label: "推送图片处理", validate: enumOf("original", "auto") },
  "inkstream:editor-mode": { label: "编辑器模式", validate: enumOf("rich", "source") },
  "inkstream:outline": { label: "右侧大纲", validate: enumOf("0", "1") },
  "inkstream:focus-typewriter": { label: "打字机滚动", validate: enumOf("0", "1") },
  "inkstream:focus-dim": { label: "非当前段落变淡", validate: enumOf("0", "1") },
  "inkstream:cover-series:v1": { label: "系列封面模板", validate: cleanCoverSeries },
  "inkstream:card-prefs": { label: "卡片偏好", validate: cleanCardPrefs },
  "inkstream:reddit-subreddit": {
    label: "Reddit 社区",
    validate: (raw) => {
      const m = String(raw || "").match(/\/r\/([A-Za-z0-9_]{2,21})|^r\/([A-Za-z0-9_]{2,21})$|^([A-Za-z0-9_]{2,21})$/i);
      return m ? m[1] || m[2] || m[3] : null;
    }
  },
  "inkstream:segmentfault-tags": {
    label: "思否标签",
    validate: (raw) => {
      const s = String(raw || "").trim();
      return s && s.length <= 200 ? s : null;
    }
  }
};

const TITLE_OVERRIDE_RULE = { label: "各平台短标题", validate: (raw) => cleanTitleOverridesRaw(raw, 200) };
const TEXT_OVERRIDE_RULE = { label: "各平台短文案", validate: (raw) => cleanTitleOverridesRaw(raw, 5000) };

/** 按文稿存的设置键（短标题 / 短文案）→ 文稿 id；不是这类键返回 null */
export function docScopedId(key) {
  if (typeof key !== "string") return null;
  const edit = editScope(key);
  if (edit && edit.moduleKey !== "video" && isSafeId(edit.id)) return edit.id;
  for (const prefix of [TITLE_OVERRIDE_PREFIX, TEXT_OVERRIDE_PREFIX]) {
    if (key.startsWith(prefix)) {
      const id = key.slice(prefix.length);
      return isSafeId(id) ? id : null;
    }
  }
  return null;
}

/** 某个 localStorage 键的规则；不在白名单里返回 null */
export function lsRuleFor(key) {
  if (typeof key !== "string") return null;
  if (Object.prototype.hasOwnProperty.call(LS_RULES, key)) return LS_RULES[key];
  const edit = editScope(key);
  if (edit) {
    if (!docScopedId(key)) return null;
    return { label: "单独调整的平台稿", validate: (raw) => {
      const value = cleanPlatformEdits(raw, edit.moduleKey);
      return Object.keys(value).length ? JSON.stringify(value) : null;
    } };
  }
  if (docScopedId(key)) return key.startsWith(TEXT_OVERRIDE_PREFIX) ? TEXT_OVERRIDE_RULE : TITLE_OVERRIDE_RULE;
  return null;
}

/** 校验一个 localStorage 条目：返回清洗后的字符串，或 null（不收） */
export function cleanLsValue(key, raw) {
  const rule = lsRuleFor(key);
  if (!rule || typeof raw !== "string") return null;
  try {
    const v = rule.validate(raw);
    return typeof v === "string" ? v : null;
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* chrome.storage.local                                                */
/* ------------------------------------------------------------------ */

export const CS_RULES = {
  [CONTENT_PLAN_KEY]: { label: "内容计划和复盘", validate: cleanContentPlan },
  "inkstream:inline-platforms": {
    label: "页面采集按钮开关",
    validate(value) {
      if (!isPlainObject(value)) return null;
      const out = {};
      for (const id of ["instagram", "xhs", "x", "facebook", "reddit" /* @dev-only */, "feishu" /* @end-dev-only */]) {
        if (typeof value[id] === "boolean") out[id] = value[id];
      }
      return Object.keys(out).length ? out : null;
    }
  },
  [AUTO_PUBLISH_KEY]: {
    label: "自动发布开关",
    validate(value) {
      if (!isPlainObject(value)) return null;
      const out = {};
      for (const { id } of AUTO_PUBLISH_PLATFORMS) {
        if (typeof value[id] === "boolean") out[id] = value[id];
      }
      return Object.keys(out).length ? out : null;
    }
  },
  [BODY_WRAP_KEY]: {
    label: "正文开头结尾",
    validate(value) {
      if (!isPlainObject(value)) return null;
      const out = normalizeBodyWrap(value);
      return bodyWrapIsEmpty(out) ? null : out;
    }
  }
};

/** 返回清洗后的值；undefined 表示不收 */
export function cleanCsValue(key, value) {
  if (!Object.prototype.hasOwnProperty.call(CS_RULES, key)) return undefined;
  try {
    return CS_RULES[key].validate(value);
  } catch (e) {
    return undefined;
  }
}

/** 确认弹窗里显示的设置名（同名去重） */
export function settingLabel(key, store = "ls") {
  const rule = store === "cs" ? CS_RULES[key] : lsRuleFor(key);
  return rule ? rule.label : key;
}

/* ------------------------------------------------------------------ */
/* IndexedDB 的值                                                      */
/* ------------------------------------------------------------------ */

/** 旧版单篇存储：恢复时只认这两个「其他键」 */
export const LEGACY_IDB_KEYS = new Set(["current", "current-images"]);

const STAMP_FIELDS = ["updatedAt", "createdAt", "collectedAt"];

/**
 * 正文对象（article:/photo:/collect: 以及旧版 current）：
 * 必须是普通对象；时间戳截到现在；cover 只收 data:image；采集的地址只收 http(s)。
 */
export function cleanDoc(fam, doc, now = Date.now()) {
  if (!isPlainObject(doc)) return null;
  const out = { ...doc };
  STAMP_FIELDS.forEach((f) => {
    if (f in out) out[f] = clampStamp(out[f], now);
  });
  if ("cover" in out && !isSafeCover(out.cover)) out.cover = fam === "collect" ? "" : null;
  if ("title" in out && typeof out.title !== "string") out.title = out.title == null ? "" : String(out.title);
  if (fam === "collect") {
    ["url", "canonicalUrl", "authorUrl"].forEach((f) => {
      if (f in out) out[f] = httpUrlOrEmpty(out[f]);
    });
    if ("platform" in out) out.platform = /^[a-z0-9_-]{1,32}$/i.test(String(out.platform)) ? out.platform : "generic";
  }
  return out;
}

/**
 * 图片 / 视频列表（article-images / photo-images / collect-images / collect-videos）：
 * dataUrl 必须是 data:image/*，不是就整项丢掉；filename 清洗；blob 不是 Blob 就置空；
 * poster 是 data: 但不是图片就清空。最多 500 项。
 */
export function cleanMediaList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (out.length >= 500) break;
    if (!isPlainObject(item)) continue;
    const it = { ...item };
    if ("dataUrl" in it && it.dataUrl != null && !isSafeImageDataUrl(it.dataUrl)) continue;
    if ("filename" in it) it.filename = cleanFileName(it.filename, `file-${out.length + 1}`);
    if ("name" in it && typeof it.name === "string") it.name = it.name.slice(0, 200);
    if ("blob" in it && it.blob != null && !(it.blob instanceof Blob)) it.blob = null;
    if ("poster" in it && typeof it.poster === "string" && /^data:/i.test(it.poster) && !isSafeImageDataUrl(it.poster)) {
      it.poster = "";
    }
    if ("cover" in it && it.cover != null && !isSafeCover(it.cover)) it.cover = null;
    ["url", "srcUrl", "fetchUrl"].forEach((f) => {
      if (f in it && typeof it[f] === "string" && it[f] && !/^https?:\/\//i.test(it[f])) it[f] = "";
    });
    out.push(it);
  }
  return out;
}

/**
 * 备份里的索引项：只留扁平的字符串 / 数字 / 布尔字段，cover 必须是 data:image，时间戳截到现在。
 * 调用方再用「从正文算出来的字段」盖上去，备份里的值不能覆盖正文。
 */
export function cleanIndexEntry(entry, now = Date.now()) {
  if (!isPlainObject(entry) || !isSafeId(entry.id)) return null;
  const out = {};
  for (const key of Object.keys(entry).slice(0, 40)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key)) continue;
    const v = entry[key];
    if (key === "cover") {
      out.cover = isSafeCover(v) ? v : null;
      continue;
    }
    if (typeof v === "string") out[key] = v.slice(0, 500);
    else if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "boolean" || v === null) out[key] = v;
  }
  STAMP_FIELDS.forEach((f) => {
    if (f in out) out[f] = clampStamp(out[f], now);
  });
  if ("url" in out) out.url = httpUrlOrEmpty(out.url);
  return out;
}

/**
 * 长文、图文和素材的「最近删除」列表：每项按索引项清洗，再收 deletedAt（截到现在）和 pos（插回位置）。
 * 最多 5000 项，同一个 id 只认第一项。
 */
export function cleanTrashList(list, now = Date.now()) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (out.length >= 5000) break;
    const entry = cleanIndexEntry(raw, now);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entry.deletedAt = clampStamp(raw.deletedAt, now) || now;
    if ("pos" in entry) entry.pos = Math.max(0, Math.min(100000, Math.floor(Number(entry.pos) || 0)));
    out.push(entry);
  }
  return out;
}
