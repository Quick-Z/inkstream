/**
 * 墨川 inkstream — 全量备份 / 恢复
 *
 * 本地数据一共三处：
 *   1. IndexedDB「inkstream」库的「docs」表（app/store.js 和 shared/collect-db.js 是同一个库同一张表），
 *      key 按前缀分族：
 *        文章  article-index / article:<id> / article-images:<id>（以及旧版 current / current-images）
 *        图文  photo-index  / photo:<id>  / photo-images:<id>
 *        采集  collect-index / collect:<id> / collect-images:<id> / collect-videos:<id>
 *      值里可能夹着 Blob（采集的原图、原视频），其余是普通 JSON。
 *   2. localStorage 里所有 "inkstream:" 开头的键（主题、默认主题、偏好……）。
 *   3. chrome.storage.local（推送 / 采集的进行中任务不备份）。
 *
 * 备份 zip 的结构：
 *   backup.json            说明：格式版本、扩展版本、时间、各类数量、文件清单
 *   README.txt             给人看的一段说明
 *   docs/000001.json …     每个 IndexedDB 条目一个文件：{ key, value }，Blob 换成 { "__inkstreamBlob__": "blobs/…" }
 *   blobs/000001.jpg …     Blob 原样存放
 *   local-storage.json     { key: 字符串值 }
 *   chrome-storage.json    { key: 值 }
 *
 * 恢复按族合并：同一篇（同 id）两边都有时取 updatedAt（采集取 collectedAt）较新的一份；
 * 索引一律 read-merge-write；设置类的键本机已有的保留本机。
 */

import { forEachDoc, loadDoc, saveDoc, deleteDoc } from "./store.js";
import { makeZip } from "../shared/zip.js";
import { openZip } from "../shared/unzip.js";
import { appVersion } from "./version.js";

export const BACKUP_FORMAT = "inkstream-backup";
export const BACKUP_FORMAT_VERSION = 1;
/** localStorage：上一次导出备份的时间与数量（只给界面显示用，不进备份） */
export const LAST_BACKUP_KEY = "inkstream:last-backup";

const BLOB_TAG = "__inkstreamBlob__";
const BYTES_TAG = "__inkstreamBytes__";
const DATE_TAG = "__inkstreamDate__";
const DATA_URL_TAG = "__inkstreamDataUrl__";
const MAX_DEPTH = 40;
/** 不支持 zip64：整包超过这个体积就不打了 */
const ZIP_LIMIT = 3.6 * 1024 * 1024 * 1024;

/** localStorage 里不进备份、也不恢复的键 */
const LS_SKIP = new Set(["inkstream:data-wiped", LAST_BACKUP_KEY]);
/** chrome.storage.local 里进行中的任务：不备份 */
const CS_SKIP = new Set(["inkstream:job", "inkstream:job-payload", "inkstream:collect-job"]);

function skipChromeKey(key) {
  return CS_SKIP.has(key) || /(^|:)(collect-)?job(-payload)?$/.test(key);
}

const INDEX_KEYS = {
  articles: "article-index",
  photos: "photo-index",
  collect: "collect-index"
};

/** 一个 key 属于哪一篇：{ fam, id, part } / { index: fam } / null（其他键） */
function unitOf(key) {
  const k = String(key);
  for (const [fam, indexKey] of Object.entries(INDEX_KEYS)) {
    if (k === indexKey) return { index: fam };
  }
  const rules = [
    ["article-images:", "articles", "images"],
    ["article:", "articles", "doc"],
    ["photo-images:", "photos", "images"],
    ["photo:", "photos", "doc"],
    ["collect-images:", "collect", "images"],
    ["collect-videos:", "collect", "videos"],
    ["collect:", "collect", "doc"]
  ];
  for (const [prefix, fam, part] of rules) {
    if (k.startsWith(prefix)) return { fam, id: k.slice(prefix.length), part };
  }
  return null;
}

const PREFIX = {
  articles: { doc: "article:", images: "article-images:" },
  photos: { doc: "photo:", images: "photo-images:" },
  collect: { doc: "collect:", images: "collect-images:", videos: "collect-videos:" }
};

function stampOf(value) {
  if (!value || typeof value !== "object") return 0;
  return Number(value.updatedAt) || Number(value.collectedAt) || 0;
}

const isBlob = (v) => typeof Blob !== "undefined" && v instanceof Blob;

/* ------------------------------------------------------------------ */
/* 盘点（给界面显示）                                                   */
/* ------------------------------------------------------------------ */

function roughSize(value, depth = 0) {
  if (value == null) return 0;
  if (typeof value === "string") return value.length;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  if (isBlob(value)) return value.size || 0;
  if (value instanceof ArrayBuffer) return value.byteLength || 0;
  if (ArrayBuffer.isView(value)) return value.byteLength || 0;
  if (depth > MAX_DEPTH) return 0;
  if (Array.isArray(value)) return value.reduce((s, v) => s + roughSize(v, depth + 1), 2);
  if (typeof value === "object") {
    let s = 2;
    for (const k of Object.keys(value)) s += k.length + roughSize(value[k], depth + 1);
    return s;
  }
  return 0;
}

/**
 * 数一遍本地数据：{ articles, photos, collect, videos, videoBytes, bytes }
 * bytes 是不含视频时的大致体积。
 */
export async function backupEstimate() {
  const out = { articles: 0, photos: 0, collect: 0, videos: 0, videoBytes: 0, bytes: 0 };
  await forEachDoc((key, value) => {
    const u = unitOf(key);
    if (u && u.part === "doc") out[u.fam] += 1;
    if (u && u.part === "videos" && Array.isArray(value)) {
      value.forEach((v) => {
        if (v && isBlob(v.blob)) {
          out.videos += 1;
          out.videoBytes += v.blob.size || 0;
        }
      });
      return;
    }
    out.bytes += roughSize(value);
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* 导出                                                                */
/* ------------------------------------------------------------------ */

const EXT_BY_MIME = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/heic": "heic",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "application/json": "json",
  "text/plain": "txt"
};

function extFor(type) {
  return EXT_BY_MIME[String(type || "").toLowerCase().split(";")[0]] || "bin";
}

/** data URL → Blob（备份时把正文图片从 JSON 里拆出来） */
function dataUrlToBlob(dataUrl) {
  const raw = String(dataUrl || "");
  const comma = raw.indexOf(",");
  if (comma < 0) throw new Error("图片数据不完整");
  const head = raw.slice(0, comma);
  const mime = (/^data:([^;,]+)/i.exec(head) || [])[1] || "application/octet-stream";
  const body = raw.slice(comma + 1);
  if (!/;base64/i.test(head)) {
    return new Blob([decodeURIComponent(body)], { type: mime });
  }
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

function isLargeDataUrl(value) {
  return typeof value === "string" && value.length > 2048 && /^data:[^;,]+;base64,/i.test(value);
}

function pad(n, width = 6) {
  return String(n).padStart(width, "0");
}

function encodeValue(value, ctx, depth = 0) {
  if (typeof value === "string") {
    // 文章图片以 data URL 存在 IndexedDB 里；拆成 zip 里的独立文件，JSON 只留引用
    if (isLargeDataUrl(value)) {
      try {
        const blob = dataUrlToBlob(value);
        return { [DATA_URL_TAG]: ctx.addBlob(blob), type: blob.type || "" };
      } catch (e) {
        return value;
      }
    }
    return value;
  }
  if (value == null || typeof value !== "object") return value;
  if (isBlob(value)) {
    const path = ctx.addBlob(value);
    const out = { [BLOB_TAG]: path, type: value.type || "", size: value.size || 0 };
    if (typeof value.name === "string" && value.name) out.name = value.name;
    return out;
  }
  if (value instanceof ArrayBuffer) {
    return { [BYTES_TAG]: ctx.addBlob(new Blob([value])), kind: "ArrayBuffer" };
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return { [BYTES_TAG]: ctx.addBlob(new Blob([bytes])), kind: "Uint8Array" };
  }
  if (value instanceof Date) return { [DATE_TAG]: value.getTime() };
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) return value.map((v) => encodeValue(v, ctx, depth + 1));
  const out = {};
  for (const k of Object.keys(value)) out[k] = encodeValue(value[k], ctx, depth + 1);
  return out;
}

/** 不带视频时：视频条目留地址和封面，blob 置空（和「超过 80MB 只存地址」的旧记录同构） */
function stripVideos(list) {
  if (!Array.isArray(list)) return { list, skipped: 0 };
  let skipped = 0;
  const out = list.map((v) => {
    if (!v || !isBlob(v.blob)) return v;
    skipped += 1;
    return {
      ...v,
      blob: null,
      note: v.note || "备份时没有带上视频文件，只保留了地址和封面"
    };
  });
  return { list: out, skipped };
}

function readLocalStorage() {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("inkstream:") || LS_SKIP.has(key)) continue;
      out[key] = localStorage.getItem(key);
    }
  } catch (e) {
    /* 读不到就算了 */
  }
  return out;
}

async function readChromeStorage() {
  try {
    const all = await chrome.storage.local.get(null);
    const out = {};
    Object.keys(all || {}).forEach((key) => {
      if (!skipChromeKey(key)) out[key] = all[key];
    });
    return out;
  } catch (e) {
    return {};
  }
}

function stampName(d = new Date()) {
  const p2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
}

/**
 * 打一个完整备份
 * @param {{ includeVideos?: boolean, onProgress?: (text: string) => void }} [opts]
 * @returns {Promise<{ blob: Blob, filename: string, meta: object }>}
 */
export async function createBackup(opts = {}) {
  const includeVideos = !!opts.includeVideos;
  const progress = typeof opts.onProgress === "function" ? opts.onProgress : () => {};

  progress("读取本地文稿…");
  const rows = [];
  await forEachDoc((key, value) => {
    rows.push({ key, value });
  });

  const blobs = [];
  const ctx = {
    addBlob(blob) {
      const path = `blobs/${pad(blobs.length + 1)}.${extFor(blob.type)}`;
      blobs.push({ name: path, blob });
      return path;
    }
  };

  const counts = {
    articles: 0,
    photos: 0,
    collect: 0,
    other: 0,
    files: 0,
    videos: 0,
    videosSkipped: 0,
    localStorage: 0,
    chromeStorage: 0
  };

  const entries = [];
  const docFiles = [];
  rows.forEach((row, i) => {
    const u = unitOf(row.key);
    let value = row.value;
    if (u && u.part === "doc") counts[u.fam] += 1;
    else if (!u) counts.other += 1;
    if (u && u.part === "videos") {
      if (!includeVideos) {
        const stripped = stripVideos(value);
        value = stripped.list;
        counts.videosSkipped += stripped.skipped;
      } else if (Array.isArray(value)) {
        counts.videos += value.filter((v) => v && isBlob(v.blob)).length;
      }
    }
    const name = `docs/${pad(i + 1)}.json`;
    docFiles.push(name);
    entries.push({ name, data: JSON.stringify({ key: row.key, value: encodeValue(value, ctx) }) });
  });
  counts.files = blobs.length;

  progress("读取设置…");
  const ls = readLocalStorage();
  const cs = await readChromeStorage();
  counts.localStorage = Object.keys(ls).length;
  counts.chromeStorage = Object.keys(cs).length;

  const createdAt = new Date();
  const meta = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    app: "墨川 inkstream",
    version: appVersion(),
    createdAt: createdAt.toISOString(),
    createdAtMs: createdAt.getTime(),
    includeVideos,
    counts,
    files: {
      docs: docFiles,
      localStorage: "local-storage.json",
      chromeStorage: "chrome-storage.json"
    }
  };

  const total =
    blobs.reduce((s, b) => s + (b.blob.size || 0), 0) +
    entries.reduce((s, e) => s + e.data.length * 2, 0);
  if (total > ZIP_LIMIT) {
    throw new Error("数据太大，一个 zip 装不下（上限约 3.6GB）。先不勾「包含视频」，或清掉一些采集再试");
  }

  const readme = [
    "这是墨川 inkstream 的本地数据备份。",
    "",
    "恢复：打开墨川 → 设置 → 备份与恢复 → 从备份恢复，选这个 zip。",
    "同一篇文稿两边都有时，保留修改时间较新的那份；本机已有的设置不会被覆盖。",
    "",
    "请不要解压后改动里面的文件，改过的备份可能导不回去。",
    `备份时间：${createdAt.toLocaleString()}　扩展版本：${meta.version || "未知"}`,
    ""
  ].join("\r\n");

  progress(blobs.length ? `打包 ${blobs.length} 个图片 / 视频文件…` : "打包…");
  const blob = await makeZip([
    { name: "backup.json", data: JSON.stringify(meta, null, 2) },
    { name: "README.txt", data: readme },
    { name: "local-storage.json", data: JSON.stringify(ls, null, 2) },
    { name: "chrome-storage.json", data: JSON.stringify(cs, null, 2) },
    ...entries,
    ...blobs
  ]);

  try {
    localStorage.setItem(
      LAST_BACKUP_KEY,
      JSON.stringify({ at: meta.createdAtMs, counts, includeVideos, bytes: blob.size })
    );
  } catch (e) {
    /* ignore */
  }

  return { blob, filename: `inkstream-backup-${stampName(createdAt)}.zip`, meta };
}

export function lastBackupInfo() {
  try {
    return JSON.parse(localStorage.getItem(LAST_BACKUP_KEY) || "null");
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 读取备份                                                            */
/* ------------------------------------------------------------------ */

/**
 * 打开一个备份 zip，校验格式
 * @returns {Promise<{ zip, meta, fileName: string, size: number }>}
 */
export async function readBackup(file) {
  const buffer = await file.arrayBuffer();
  const zip = await openZip(buffer, {
    invalid: "打不开这个文件，它不是有效的 zip",
    unsupported: "这个 zip 用了不支持的压缩方式，请直接选墨川导出的原文件（别解压后重新压缩）"
  });
  const metaText = await zip.text("backup.json");
  if (!metaText) throw new Error("这个 zip 里没有 backup.json，不是墨川导出的备份");
  let meta;
  try {
    meta = JSON.parse(metaText);
  } catch (e) {
    throw new Error("backup.json 已损坏，读不出来");
  }
  if (!meta || meta.format !== BACKUP_FORMAT) throw new Error("这不是墨川导出的备份文件");
  if (Number(meta.formatVersion) > BACKUP_FORMAT_VERSION) {
    throw new Error("这份备份来自更新版本的墨川，先把墨川更新到最新版再导入");
  }
  return { zip, meta, fileName: file.name || "", size: file.size || 0 };
}

async function decodeValue(value, zip, depth = 0) {
  if (value == null || typeof value !== "object") return value;
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    const out = [];
    for (const v of value) out.push(await decodeValue(v, zip, depth + 1));
    return out;
  }
  if (typeof value[BLOB_TAG] === "string") {
    const bytes = await zip.read(value[BLOB_TAG]);
    if (!bytes) return null;
    const type = value.type || "";
    if (value.name && typeof File !== "undefined") return new File([bytes], value.name, { type });
    return new Blob([bytes], { type });
  }
  if (typeof value[BYTES_TAG] === "string") {
    const bytes = await zip.read(value[BYTES_TAG]);
    if (!bytes) return null;
    const copy = bytes.slice();
    return value.kind === "ArrayBuffer" ? copy.buffer : copy;
  }
  if (typeof value[DATA_URL_TAG] === "string") {
    const bytes = await zip.read(value[DATA_URL_TAG]);
    if (!bytes) return null;
    const blob = new Blob([bytes], { type: value.type || "" });
    return blobToDataUrl(blob);
  }
  if (DATE_TAG in value && Object.keys(value).length === 1) return new Date(Number(value[DATE_TAG]));
  const out = {};
  for (const k of Object.keys(value)) out[k] = await decodeValue(value[k], zip, depth + 1);
  return out;
}

async function readJson(zip, path, fallback) {
  try {
    const text = await zip.text(path);
    return text ? JSON.parse(text) : fallback;
  } catch (e) {
    return fallback;
  }
}

/* ------------------------------------------------------------------ */
/* 恢复：先算计划，再执行                                               */
/* ------------------------------------------------------------------ */

const FAM_LABEL = { articles: "文章", photos: "图文", collect: "采集" };

/**
 * 对照本机数据，算出每一篇是新增 / 更新 / 保留本机
 * @returns {Promise<object>} plan，交给 applyRestore()
 */
export async function planRestore(backup) {
  const { zip, meta } = backup;
  const docFiles =
    meta.files && Array.isArray(meta.files.docs)
      ? meta.files.docs
      : backup.zip.names().filter((n) => /^docs\/.+\.json$/i.test(n));

  const units = new Map();
  const indexes = {};
  const others = [];

  for (const name of docFiles) {
    const row = await readJson(zip, name, null);
    if (!row || typeof row.key !== "string") continue;
    const u = unitOf(row.key);
    if (!u) {
      others.push(row);
      continue;
    }
    if (u.index) {
      indexes[u.index] = Array.isArray(row.value) ? row.value : [];
      continue;
    }
    const id = `${u.fam}\u0000${u.id}`;
    if (!units.has(id)) units.set(id, { fam: u.fam, id: u.id, parts: {} });
    units.get(id).parts[u.part] = row.value;
  }

  // 本机的采集索引：按原文地址认重复（采集同一条帖子会换新 id）
  const localCollectIndex = (await loadDoc(INDEX_KEYS.collect).catch(() => null)) || [];
  const localByUrl = new Map();
  localCollectIndex.forEach((e) => {
    if (e && e.url) localByUrl.set(e.url, e);
  });

  const summary = {
    articles: { total: 0, add: 0, update: 0, keep: 0 },
    photos: { total: 0, add: 0, update: 0, keep: 0 },
    collect: { total: 0, add: 0, update: 0, keep: 0 }
  };
  const list = [];

  for (const unit of units.values()) {
    if (!unit.parts.doc) continue; // 只有图片没有正文的残片，不导
    const s = summary[unit.fam];
    s.total += 1;
    unit.backupStamp = stampOf(unit.parts.doc);
    const local = await loadDoc(PREFIX[unit.fam].doc + unit.id).catch(() => null);
    unit.localStamp = stampOf(local);
    unit.replaceIds = [];

    if (local) {
      unit.action = unit.backupStamp > unit.localStamp ? "update" : "keep";
    } else {
      unit.action = "add";
      if (unit.fam === "collect" && unit.parts.doc.url) {
        const dup = localByUrl.get(unit.parts.doc.url);
        if (dup && dup.id !== unit.id) {
          const dupStamp = Number(dup.collectedAt) || 0;
          if (unit.backupStamp > dupStamp) unit.replaceIds.push(dup.id);
          else unit.action = "keep";
        }
      }
    }
    s[unit.action] += 1;
    list.push(unit);
  }

  const ls = await readJson(zip, (meta.files && meta.files.localStorage) || "local-storage.json", {});
  const cs = await readJson(zip, (meta.files && meta.files.chromeStorage) || "chrome-storage.json", {});

  let settingsAdd = 0;
  let settingsKeep = 0;
  Object.keys(ls || {}).forEach((key) => {
    if (!key.startsWith("inkstream:") || LS_SKIP.has(key)) return;
    if (key === "inkstream:themes:v1") {
      settingsAdd += 1;
      return;
    }
    let has = false;
    try {
      has = localStorage.getItem(key) !== null;
    } catch (e) {
      has = false;
    }
    if (has) settingsKeep += 1;
    else settingsAdd += 1;
  });

  let localCs = {};
  try {
    localCs = (await chrome.storage.local.get(null)) || {};
  } catch (e) {
    localCs = {};
  }
  Object.keys(cs || {}).forEach((key) => {
    if (skipChromeKey(key)) return;
    if (key in localCs) settingsKeep += 1;
    else settingsAdd += 1;
  });

  return {
    meta,
    zip,
    units: list,
    indexes,
    others,
    ls: ls || {},
    cs: cs || {},
    localCs,
    summary: { ...summary, settings: { add: settingsAdd, keep: settingsKeep } }
  };
}

/** 一句话描述计划（确认弹窗里用） */
export function describePlan(plan) {
  const s = plan.summary;
  const bits = ["articles", "photos", "collect"].map((fam) => {
    const item = s[fam];
    const unit = fam === "collect" ? "条" : "篇";
    return `${FAM_LABEL[fam]} ${item.total} ${unit}`;
  });
  return bits.join("、");
}

function mergeThemes(localRaw, backupRaw) {
  let local = [];
  let incoming = [];
  try {
    local = JSON.parse(localRaw || "[]");
  } catch (e) {
    local = [];
  }
  try {
    incoming = JSON.parse(backupRaw || "[]");
  } catch (e) {
    incoming = [];
  }
  if (!Array.isArray(local)) local = [];
  if (!Array.isArray(incoming)) return { value: localRaw, added: 0 };
  const ids = new Set(local.filter((t) => t && t.id).map((t) => t.id));
  let added = 0;
  incoming.forEach((t) => {
    if (!t || !t.id || ids.has(t.id)) return;
    ids.add(t.id);
    local.push(t);
    added += 1;
  });
  return { value: JSON.stringify(local), added };
}

function indexEntryFor(unit) {
  const doc = unit.parts.doc || {};
  if (unit.fam === "collect") {
    return {
      id: unit.id,
      platform: doc.platform,
      kind: doc.kind,
      title: doc.title,
      author: doc.author,
      cover: doc.cover,
      url: doc.url,
      imageCount: doc.imageCount,
      videoCount: doc.videoCount,
      collectedAt: doc.collectedAt
    };
  }
  const title = (doc.title && String(doc.title).trim()) || (unit.fam === "articles" ? "未命名文稿" : "");
  const entry = { id: unit.id, title, updatedAt: doc.updatedAt || Date.now() };
  if (unit.fam === "photos") {
    entry.count = Array.isArray(unit.parts.images) ? unit.parts.images.length : 0;
    entry.cover = null;
  }
  return entry;
}

/**
 * 按计划写回本机
 * @returns {Promise<object>} 汇总：{ articles:{add,update,keep}, photos, collect, settings:{add,keep}, themes, errors, articleIndex }
 */
export async function applyRestore(plan, opts = {}) {
  const progress = typeof opts.onProgress === "function" ? opts.onProgress : () => {};
  const { zip } = plan;
  const result = {
    articles: { add: 0, update: 0, keep: 0 },
    photos: { add: 0, update: 0, keep: 0 },
    collect: { add: 0, update: 0, keep: 0 },
    settings: { add: 0, keep: 0 },
    themes: 0,
    errors: 0,
    updatedArticleIds: [],
    articleIndex: null
  };

  const written = { articles: [], photos: [], collect: [] };
  const removedCollect = new Set();
  const todo = plan.units.filter((u) => u.action !== "keep");
  plan.units.forEach((u) => {
    if (u.action === "keep") result[u.fam].keep += 1;
  });

  let n = 0;
  for (const unit of todo) {
    n += 1;
    if (n === 1 || n % 5 === 0) progress(`写入 ${n} / ${todo.length}…`);
    try {
      const prefix = PREFIX[unit.fam];
      // 先写图片 / 视频，最后写正文：中途失败时不会留下一篇「有正文没图片」的稿子
      if (unit.parts.images !== undefined) {
        await saveDoc(await decodeValue(unit.parts.images, zip), prefix.images + unit.id);
      }
      if (unit.parts.videos !== undefined && prefix.videos) {
        const existing = await loadDoc(prefix.videos + unit.id).catch(() => null);
        const hasLocalVideos =
          Array.isArray(existing) && existing.some((v) => v && isBlob(v.blob));
        // 备份没带视频文件、本机又有视频时，留着本机的
        if (plan.meta.includeVideos || !hasLocalVideos) {
          await saveDoc(await decodeValue(unit.parts.videos, zip), prefix.videos + unit.id);
        }
      }
      await saveDoc(await decodeValue(unit.parts.doc, zip), prefix.doc + unit.id);

      for (const oldId of unit.replaceIds || []) {
        await deleteDoc(PREFIX.collect.doc + oldId).catch(() => {});
        await deleteDoc(PREFIX.collect.images + oldId).catch(() => {});
        await deleteDoc(PREFIX.collect.videos + oldId).catch(() => {});
        removedCollect.add(oldId);
      }

      result[unit.fam][unit.action] += 1;
      written[unit.fam].push(unit);
      if (unit.fam === "articles" && unit.action === "update") result.updatedArticleIds.push(unit.id);
    } catch (e) {
      result.errors += 1;
    }
  }

  // 其他键（旧版 current 等）：本机没有才写；两边都有时比 updatedAt
  for (const row of plan.others) {
    try {
      const local = await loadDoc(row.key).catch(() => null);
      if (local == null || stampOf(row.value) > stampOf(local)) {
        await saveDoc(await decodeValue(row.value, zip), row.key);
      }
    } catch (e) {
      result.errors += 1;
    }
  }

  progress("合并列表…");
  // 索引：写完文稿后再读一次本机最新的索引，合并后写回（read-merge-write）
  for (const fam of ["articles", "photos", "collect"]) {
    if (!written[fam].length && !(fam === "collect" && removedCollect.size)) continue;
    const indexKey = INDEX_KEYS[fam];
    const backupIndex = Array.isArray(plan.indexes[fam]) ? plan.indexes[fam] : [];
    const backupById = new Map(backupIndex.filter((e) => e && e.id).map((e) => [e.id, e]));
    const local = (await loadDoc(indexKey).catch(() => null)) || [];
    const map = new Map();
    local.forEach((e) => {
      if (e && e.id && !(fam === "collect" && removedCollect.has(e.id))) map.set(e.id, e);
    });
    written[fam].forEach((unit) => {
      const fromBackup = backupById.get(unit.id);
      const entry = fromBackup ? { ...indexEntryFor(unit), ...fromBackup } : indexEntryFor(unit);
      map.set(unit.id, { ...(map.get(unit.id) || {}), ...entry });
    });
    const stampKey = fam === "collect" ? "collectedAt" : "updatedAt";
    const merged = [...map.values()].sort((a, b) => (Number(b[stampKey]) || 0) - (Number(a[stampKey]) || 0));
    await saveDoc(merged, indexKey);
    if (fam === "articles") result.articleIndex = merged;
  }

  progress("恢复设置…");
  // localStorage：主题按 id 合并；其他键本机已有的保留本机
  Object.keys(plan.ls).forEach((key) => {
    if (!key.startsWith("inkstream:") || LS_SKIP.has(key)) return;
    const incoming = plan.ls[key];
    if (typeof incoming !== "string") return;
    try {
      const current = localStorage.getItem(key);
      if (key === "inkstream:themes:v1") {
        const merged = mergeThemes(current, incoming);
        if (merged.added) {
          localStorage.setItem(key, merged.value);
          result.themes = merged.added;
          result.settings.add += 1;
        }
        return;
      }
      if (current === null) {
        localStorage.setItem(key, incoming);
        result.settings.add += 1;
      } else {
        result.settings.keep += 1;
      }
    } catch (e) {
      result.errors += 1;
    }
  });

  // chrome.storage.local：本机没有的才补上
  const csAdd = {};
  Object.keys(plan.cs).forEach((key) => {
    if (skipChromeKey(key)) return;
    if (key in plan.localCs) result.settings.keep += 1;
    else {
      csAdd[key] = plan.cs[key];
      result.settings.add += 1;
    }
  });
  if (Object.keys(csAdd).length) {
    try {
      await chrome.storage.local.set(csAdd);
    } catch (e) {
      result.errors += 1;
    }
  }

  notifyOtherPages(result);
  return result;
}

/** 通知其他已打开的墨川页面刷新列表 */
function notifyOtherPages(result) {
  let channel = null;
  try {
    channel = new BroadcastChannel("inkstream:sync");
  } catch (e) {
    return;
  }
  const send = (msg) => {
    try {
      channel.postMessage(msg);
    } catch (e) {
      /* ignore */
    }
  };
  if (result.articleIndex) {
    send({ type: "created", articles: result.articleIndex });
    result.updatedArticleIds.forEach((id) =>
      send({ type: "saved", id, articles: result.articleIndex, updatedAt: Date.now() })
    );
  }
  send({ type: "collect" });
  send({
    type: "restored",
    summary: {
      articles: result.articles,
      photos: result.photos,
      collect: result.collect,
      settings: result.settings
    }
  });
  setTimeout(() => {
    try {
      channel.close();
    } catch (e) {
      /* ignore */
    }
  }, 500);
}

/** 恢复结果的一句话（toast 用） */
export function describeResult(r) {
  const parts = [];
  ["articles", "photos", "collect"].forEach((fam) => {
    const item = r[fam];
    const bits = [];
    if (item.add) bits.push(`新增 ${item.add}`);
    if (item.update) bits.push(`更新 ${item.update}`);
    if (bits.length) parts.push(`${FAM_LABEL[fam]} ${bits.join("、")}`);
  });
  if (r.themes) parts.push(`主题 新增 ${r.themes}`);
  const kept = r.articles.keep + r.photos.keep + r.collect.keep;
  let text = parts.length ? `已导入：${parts.join("；")}` : "没有需要导入的新内容";
  if (kept) text += `。本机较新的 ${kept} 份已保留`;
  if (r.errors) text += `。有 ${r.errors} 项没写进去`;
  return text;
}
