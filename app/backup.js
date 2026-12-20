/**
 * 墨川 — 全量备份 / 恢复
 *
 * 本地数据一共三处：
 *   1. IndexedDB「inkstream」库的「docs」表（app/store.js 和 shared/collect-db.js 是同一个库同一张表），
 *      key 按前缀分族：
 *        文章  article-index / article:<id> / article-images:<id>（以及旧版 current / current-images）
 *        图文  photo-index / photo:<id> / photo-images:<id> / photo-trash
 *        采集  collect-index / collect:<id> / collect-images:<id> / collect-videos:<id> / collect-trash
 *      值里可能夹着 Blob（采集的原图、原视频），其余是普通 JSON。
 *   2. localStorage 里白名单内的设置键（主题、默认主题、偏好、各平台短标题……，见 backup-schema.js）。
 *      账号昵称、上次打开哪篇、平台勾选这类本机状态不导出（S7）。
 *   3. chrome.storage.local 里白名单内的键（推送 / 采集的进行中任务永远不备份）。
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
 *
 * 大备份（R7）：导出时分批读 IndexedDB，zip 只拼 Blob 引用不复制字节，打完用同一套读取逻辑校验中央目录；
 * 恢复时直接对 File 按偏移 slice，逐篇解压、写入，不把整包读进内存。
 * 不可信输入（S2 / S10）：键名白名单 + 结构校验（backup-schema.js），解压有单条 / 总量上限，
 * 文件清单去重、同一个 blob 只能被引用一次。
 */

import { forEachDoc, forEachDocBatched, loadDoc, saveDoc, deleteDoc, isQuotaError } from "./store.js";
import { INDEX_KEY as COLLECT_INDEX_KEY, COLLECT_TRASH_KEY } from "../shared/collect-db.js";
import { makeZip } from "../shared/zip.js";
import { openZip } from "../shared/unzip.js";
import { appVersion } from "./version.js";
import { editScope } from "../shared/platform-edits.js";
import { CONTENT_PLAN_KEY, cleanContentPlan, withPlanLock } from "../shared/content-plan.js";
import { COLLECT_LIBRARY_KEY, cleanCollectLibraryRaw, mergeCollectLibraryRaw, replaceLibraryIds } from "./collect-library.js";
import {
  CS_RULES,
  LEGACY_IDB_KEYS,
  docScopedId,
  lsRuleFor,
  cleanLsValue,
  cleanCsValue,
  settingLabel,
  isSafeId,
  isSafeCover,
  isPlainObject,
  clampStamp,
  cleanDoc,
  cleanMediaList,
  cleanIndexEntry,
  cleanMime
} from "./backup-schema.js";
// P1-14 历史版本 / P2-5 最近删除：几类新键登记进白名单（unitOf），默认不导出，勾选才带
import {
  updateDoc,
  updateDocs,
  ARTICLE_TRASH_KEY,
  PHOTO_TRASH_KEY,
  ARTICLE_VERSIONS_PREFIX
} from "./store.js";
import { cleanTrashList } from "./backup-schema.js";
import { cleanVersionList, mergeVersionLists } from "./versions-store.js";

export const BACKUP_FORMAT = "inkstream-backup";
export const BACKUP_FORMAT_VERSION = 1;
/** localStorage：上一次导出备份的时间与数量（只给界面显示用，不进备份） */
export const LAST_BACKUP_KEY = "inkstream:last-backup";

const BLOB_TAG = "__inkstreamBlob__";
const BYTES_TAG = "__inkstreamBytes__";
const DATE_TAG = "__inkstreamDate__";
const DATA_URL_TAG = "__inkstreamDataUrl__";
const MAX_DEPTH = 40;
/**
 * 单个备份的体积上限（R7）。zip 偏移是 uint32，理论到 4GB；
 * 大包在真机上验证之前先保守一点，超过就建议不带视频。
 */
export const ZIP_LIMIT = 1.5 * 1024 * 1024 * 1024;
/** 视频合计超过这个数，界面上提示「备份会很大」 */
export const VIDEO_WARN_BYTES = 600 * 1024 * 1024;
/** 选文件时的体积上限：不支持 zip64 偏移，超过 4GB 的不可能是墨川导出的 */
const READ_LIMIT = 0xffffffff;
/** 解压限额（S10）：单个 JSON 50MB、单个媒体 200MB、一次恢复累计 4GB */
const UNZIP_LIMITS = { text: 50 * 1024 * 1024, entry: 200 * 1024 * 1024, total: 4 * 1024 * 1024 * 1024 };
const UNZIP_MESSAGES = {
  invalid: "打不开这个文件，它不是有效的 zip，或者已经损坏",
  unsupported: "这个 zip 用了不支持的压缩方式，请直接选墨川导出的原文件（别解压后重新压缩）",
  tooLarge: "备份里有内容解压后超出上限，已停止读取（文件可能损坏或被改过）"
};
/** 备份里的文件名形状：docs/000001.json、blobs/000001.jpg */
const DOC_FILE = /^docs\/\d{1,9}\.json$/;
const BLOB_FILE = /^blobs\/\d{1,9}\.[a-z0-9]{1,5}$/i;
const MAX_DOC_FILES = 300000;

const INDEX_KEYS = {
  articles: "article-index",
  photos: "photo-index",
  collect: COLLECT_INDEX_KEY
};
const TRASH_KEYS = { articles: ARTICLE_TRASH_KEY, photos: PHOTO_TRASH_KEY, collect: COLLECT_TRASH_KEY };
const FAMILIES = Object.keys(INDEX_KEYS);

/** 一个 key 属于哪一篇：{ fam, id, part } / { index: fam } / { trash: fam } / null（其他键） */
function unitOf(key) {
  const k = String(key);
  for (const fam of FAMILIES) {
    if (k === INDEX_KEYS[fam]) return { index: fam };
    if (k === TRASH_KEYS[fam]) return { trash: fam };
  }
  const rules = [
    ["article-images:", "articles", "images"],
    [ARTICLE_VERSIONS_PREFIX, "articles", "versions"],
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

/** 在「最近删除」里的 id（已经回到索引的不算） */
async function trashedIdsFor(fam) {
  const trashKey = TRASH_KEYS[fam];
  const [trash, index] = await Promise.all([
    loadDoc(trashKey).catch(() => null),
    loadDoc(INDEX_KEYS[fam]).catch(() => null)
  ]);
  const live = new Set((Array.isArray(index) ? index : []).filter((e) => e && e.id).map((e) => e.id));
  return new Set(
    (Array.isArray(trash) ? trash : []).filter((e) => e && typeof e.id === "string" && !live.has(e.id)).map((e) => e.id)
  );
}

/** 长文、图文和素材各有自己的「最近删除」。 */
async function trashedIdSets() {
  return Object.fromEntries(await Promise.all(FAMILIES.map(async (fam) => [fam, await trashedIdsFor(fam)])));
}

/**
 * 数一遍本地数据：{ articles, photos, collect, videos, videoBytes, bytes }
 * bytes 是不含视频时的大致体积。
 */
export async function backupEstimate() {
  const out = {
    articles: 0,
    photos: 0,
    collect: 0,
    videos: 0,
    videoBytes: 0,
    largestVideo: 0,
    bytes: 0,
    // 默认不导出最近删除的文稿和素材、历史版本。已删除的视频单独统计，两个开关都选中才带。
    trashed: 0,
    trashBytes: 0,
    trashVideos: { videos: 0, videoBytes: 0, largestVideo: 0 },
    versionDocs: 0,
    versionBytes: 0,
    limit: ZIP_LIMIT,
    warnVideoBytes: VIDEO_WARN_BYTES
  };
  const trashed = await trashedIdSets();
  await forEachDoc((key, value) => {
    const u = unitOf(key);
    if (!u && !LEGACY_IDB_KEYS.has(key)) return;
    if (u?.trash) return;
    const deleted = u?.fam && trashed[u.fam].has(u.id);
    if (u?.part === "videos" && Array.isArray(value)) {
      const target = deleted ? out.trashVideos : out;
      value.forEach((v) => {
        if (v && isBlob(v.blob)) {
          target.videos += 1;
          target.videoBytes += v.blob.size;
          target.largestVideo = Math.max(target.largestVideo, v.blob.size);
        }
      });
      return;
    }
    if (deleted) {
      if (u.part === "doc") out.trashed += 1;
      out.trashBytes += roughSize(value);
      return;
    }
    if (u?.part === "versions") {
      out.versionDocs += 1;
      out.versionBytes += roughSize(value);
      return;
    }
    if (u?.part === "doc") out[u.fam] += 1;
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

/**
 * 只导出白名单里的 localStorage 键（S2 / S7），值也按规则清洗一遍。
 * 短标题只带「这次备份里有的文稿」那几篇，删掉的文稿留下的残余不往外带。
 */
function backupIds() {
  return { articles: new Set(), photos: new Set(), collect: new Set() };
}

function hasOwner(key, ids) {
  const scoped = docScopedId(key);
  if (!scoped) return true;
  const edit = editScope(key);
  if (edit) return ids[`${edit.moduleKey}s`].has(scoped);
  return ids.articles.has(scoped) || ids.photos.has(scoped);
}

function backupSetting(key, raw, ids) {
  if (!hasOwner(key, ids)) return null;
  return key === COLLECT_LIBRARY_KEY ? cleanCollectLibraryRaw(raw, ids.collect) : cleanLsValue(key, raw);
}

// 同一篇的多个平台共用一个存储键。补齐缺少的平台，已有的平台稿整份保留。
function mergePlatformSetting(key, current, incoming) {
  if (current == null) return incoming;
  const local = cleanLsValue(key, current);
  if (!local) return current;
  const edits = JSON.parse(local);
  const additions = Object.entries(JSON.parse(incoming)).filter(([id]) => !Object.hasOwn(edits, id));
  return additions.length ? JSON.stringify({ ...edits, ...Object.fromEntries(additions) }) : current;
}

function readLocalStorage(docIds) {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !lsRuleFor(key)) continue;
      const value = backupSetting(key, localStorage.getItem(key), docIds);
      if (value != null) out[key] = value;
    }
  } catch (e) {
    /* 读不到就算了 */
  }
  return out;
}

async function readChromeStorage() {
  try {
    const keys = Object.keys(CS_RULES);
    const all = keys.length ? await chrome.storage.local.get(keys) : {};
    const out = {};
    Object.keys(all || {}).forEach((key) => {
      const value = cleanCsValue(key, all[key]);
      if (value != null) out[key] = value;
    });
    return out;
  } catch (e) {
    return {};
  }
}

function tooBigError(bytes, includeVideos) {
  const gb = (ZIP_LIMIT / 1024 / 1024 / 1024).toFixed(1);
  // 开发者版才能在采集库里把视频单独存到本地，商店版不提这一句
  let VIDEO_DOWN_HINT = "";
  /* @dev-only */ VIDEO_DOWN_HINT = "；视频可以在素材库里单独下载"; /* @end-dev-only */
  const size = `${(bytes / 1024 / 1024 / 1024).toFixed(2)}GB`;
  return new Error(
    includeVideos
      ? `数据约 ${size}，超过单个备份 ${gb}GB 的上限。先不勾「包含视频」再导出` + VIDEO_DOWN_HINT
      : `数据约 ${size}，超过单个备份 ${gb}GB 的上限。先清理一些不用的内容再试`
  );
}

/** 导出完立刻用恢复时的同一套读取逻辑把中央目录和 backup.json 读一遍（R7） */
async function verifyBackupBlob(blob, expectedFiles, lastDoc) {
  const zip = await openZip(blob, UNZIP_MESSAGES, UNZIP_LIMITS);
  if (zip.names().length !== expectedFiles) throw new Error("条目数对不上");
  const meta = JSON.parse((await zip.text("backup.json")) || "null");
  if (!meta || meta.format !== BACKUP_FORMAT) throw new Error("backup.json 读不出来");
  if (lastDoc) {
    const row = JSON.parse((await zip.text(lastDoc)) || "null");
    if (!row || typeof row.key !== "string") throw new Error("文稿条目读不出来");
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
  // P1-14 / P2-5：历史版本、最近删除的长文默认不带（设置页勾选才带）
  const includeVersions = !!opts.includeVersions;
  const includeTrash = !!opts.includeTrash;
  const trashed = await trashedIdSets();
  const progress = typeof opts.onProgress === "function" ? opts.onProgress : () => {};

  const blobs = [];
  let byteTotal = 0;
  const ctx = {
    addBlob(blob) {
      const path = `blobs/${pad(blobs.length + 1)}.${extFor(blob.type)}`;
      blobs.push({ name: path, blob });
      byteTotal += blob.size || 0;
      return path;
    }
  };

  const counts = {
    articles: 0,
    photos: 0,
    collect: 0,
    other: 0,
    skipped: 0,
    files: 0,
    videos: 0,
    videosSkipped: 0,
    localStorage: 0,
    chromeStorage: 0,
    versions: 0,
    versionsSkipped: 0,
    trashed: 0,
    trashSkipped: 0
  };

  // 分批读（R7）：每批一个短事务，处理完一条就把 JSON 收成 Blob，原值随即释放；
  // 图片 / 视频的 Blob 只留引用，打包时才流式读
  const entries = [];
  const docFiles = [];
  const docIds = backupIds();
  progress("读取本地文稿…");
  await forEachDocBatched(async (key, raw) => {
    if (typeof key !== "string") {
      counts.skipped += 1;
      return;
    }
    const u = unitOf(key);
    // 白名单（S2）：三族 + 旧版 current / current-images，其他键不进备份
    if (!u && !LEGACY_IDB_KEYS.has(key)) {
      counts.skipped += 1;
      return;
    }
    let value = raw;
    // 最近删除（P2-5）：默认整篇不带（正文、图片、历史版本、回收站列表都跳过）
    if (u && u.trash) {
      if (!includeTrash) return;
      value = cleanTrashList(raw).filter((e) => trashed[u.trash].has(e.id));
    } else if (u && u.fam && trashed[u.fam].has(u.id)) {
      if (!includeTrash) {
        if (u.part === "doc") counts.trashSkipped += 1;
        return;
      }
      if (u.part === "doc") counts.trashed += 1;
    }
    // 历史版本（P1-14）：默认不带
    if (u && u.part === "versions") {
      if (!includeVersions) {
        counts.versionsSkipped += 1;
        return;
      }
      value = cleanVersionList(raw);
      counts.versions += 1;
    }
    if (u && u.part === "doc") {
      counts[u.fam] += 1;
      docIds[u.fam].add(u.id);
    } else if (!u) counts.other += 1;
    if (u && u.part === "videos") {
      if (!includeVideos) {
        const stripped = stripVideos(value);
        value = stripped.list;
        counts.videosSkipped += stripped.skipped;
      } else if (Array.isArray(value)) {
        counts.videos += value.filter((v) => v && isBlob(v.blob)).length;
      }
    }
    const name = `docs/${pad(docFiles.length + 1)}.json`;
    docFiles.push(name);
    const json = new Blob([JSON.stringify({ key, value: encodeValue(value, ctx) })], { type: "application/json" });
    byteTotal += json.size + 128;
    entries.push({ name, blob: json });
    if (byteTotal > ZIP_LIMIT) throw tooBigError(byteTotal, includeVideos);
    if (docFiles.length % 40 === 0) progress(`读取本地文稿… ${docFiles.length}`);
  });
  counts.files = blobs.length;

  progress("读取设置…");
  const ls = readLocalStorage(docIds);
  const cs = await readChromeStorage();
  counts.localStorage = Object.keys(ls).length;
  counts.chromeStorage = Object.keys(cs).length;

  const createdAt = new Date();
  const meta = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    app: "墨川",
    version: appVersion(),
    createdAt: createdAt.toISOString(),
    createdAtMs: createdAt.getTime(),
    includeVideos,
    includeVersions,
    includeTrash,
    counts,
    files: {
      docs: docFiles,
      localStorage: "local-storage.json",
      chromeStorage: "chrome-storage.json"
    }
  };

  if (byteTotal > ZIP_LIMIT) throw tooBigError(byteTotal, includeVideos);

  const settingNames = [...new Set([
    ...Object.keys(ls).map((k) => settingLabel(k, "ls")),
    ...Object.keys(cs).map((k) => settingLabel(k, "cs"))
  ])];
  const readme = [
    "这是墨川的本地数据备份。",
    "",
    "恢复：打开墨川 → 设置 → 备份与恢复 → 从备份恢复，选这个 zip。",
    "同一篇文稿两边都有时，保留修改时间较新的那份；本机已有的设置不会被覆盖。",
    "",
    `包含的设置：${settingNames.join("、") || "无"}。`,
    "不包含视频编辑器的草稿、账号昵称、登录状态、进行中的推送或采集任务、上次打开哪篇、平台勾选等本机状态。",
    `素材库的视频文件${includeVideos ? "已勾选" : "未勾选"}，备份包含 ${counts.videos} 个视频。`,
    `长文的历史版本${includeVersions ? "已勾选" : "未勾选"}，最近删除的文稿和素材${includeTrash ? "已勾选" : "未勾选"}。`,
    "",
    "请不要解压后改动里面的文件，改过的备份可能导不回去。",
    // UI-51：日期统一写法；README 是留着以后看的文件，不能写「今天」，一律写全年月日
    `备份时间：${createdAt.getFullYear()} 年 ${createdAt.getMonth() + 1} 月 ${createdAt.getDate()} 日 ${String(createdAt.getHours()).padStart(2, "0")}:${String(createdAt.getMinutes()).padStart(2, "0")}　扩展版本：${meta.version || "未知"}`,
    ""
  ].join("\r\n");

  const zipEntries = [
    { name: "backup.json", data: JSON.stringify(meta, null, 2) },
    { name: "README.txt", data: readme },
    { name: "local-storage.json", data: JSON.stringify(ls, null, 2) },
    { name: "chrome-storage.json", data: JSON.stringify(cs, null, 2) },
    ...entries,
    ...blobs
  ];
  progress(blobs.length ? `打包 ${blobs.length} 个图片 / 视频文件…` : "打包…");
  let blob;
  try {
    blob = await makeZip(zipEntries, {
      onProgress: (done, all) => {
        if (done % 100 === 0) progress(`打包 ${done} / ${all}…`);
      }
    });
  } catch (e) {
    if (e && e.code === "ZIP_TOO_LARGE") throw tooBigError(byteTotal, includeVideos);
    throw e;
  }

  progress("校验备份…");
  try {
    await verifyBackupBlob(blob, zipEntries.length, docFiles[docFiles.length - 1]);
  } catch (e) {
    throw new Error(`打好的备份校验没通过（${(e && e.message) || e}），请重试；反复出现的话先不勾「包含视频」`);
  }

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
  const size = Number(file && file.size) || 0;
  // 选文件阶段先看体积（S10）：空文件、超过 4GB 的都不可能是墨川导出的
  if (!size) throw new Error("这个文件是空的");
  if (size > READ_LIMIT) throw new Error("文件超过 4GB，不是墨川导出的备份");
  // 直接把 File 交给 openZip：只按偏移 slice 读用得到的部分，不整包 arrayBuffer（R7）
  const zip = await openZip(file, UNZIP_MESSAGES, UNZIP_LIMITS);
  const metaText = await zip.text("backup.json", { max: 4 * 1024 * 1024 });
  if (!metaText) throw new Error("这个 zip 里没有 backup.json，不是墨川导出的备份");
  let meta;
  try {
    meta = JSON.parse(metaText);
  } catch (e) {
    throw new Error("backup.json 已损坏，读不出来");
  }
  if (!isPlainObject(meta) || meta.format !== BACKUP_FORMAT) throw new Error("这不是墨川导出的备份文件");
  if (Number(meta.formatVersion) > BACKUP_FORMAT_VERSION) {
    throw new Error("这份备份来自更新版本的墨川，先把墨川更新到最新版再导入");
  }
  return { zip, meta, fileName: file.name || "", size };
}

/** 同一个 blob 文件只能被引用一次（S10）；路径形状不对的一律不认 */
function takeBlobPath(ctx, path) {
  if (typeof path !== "string" || !BLOB_FILE.test(path)) return null;
  const key = path.toLowerCase();
  if (ctx.used.has(key)) return null;
  ctx.used.add(key);
  return path;
}

export function newDecodeContext() {
  return { used: new Set() };
}

async function decodeValue(value, zip, ctx, depth = 0) {
  if (value == null || typeof value !== "object") return value;
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    const out = [];
    for (const v of value) out.push(await decodeValue(v, zip, ctx, depth + 1));
    return out;
  }
  if (BLOB_TAG in value) {
    const path = takeBlobPath(ctx, value[BLOB_TAG]);
    if (!path) return null;
    const type = cleanMime(value.type);
    // store 条目直接 slice 原文件，不复制字节；写进 IndexedDB 时浏览器再流式拷贝
    const blob = await zip.readBlob(path, { type });
    if (!blob) return null;
    if (value.name && typeof File !== "undefined") {
      const name = String(value.name).replace(/[\\/\u0000-\u001f]/g, "").slice(0, 200) || "file";
      return new File([blob], name, { type });
    }
    return blob;
  }
  if (BYTES_TAG in value) {
    const path = takeBlobPath(ctx, value[BYTES_TAG]);
    if (!path) return null;
    const bytes = await zip.read(path);
    if (!bytes) return null;
    const copy = bytes.slice();
    return value.kind === "ArrayBuffer" ? copy.buffer : copy;
  }
  if (DATA_URL_TAG in value) {
    const path = takeBlobPath(ctx, value[DATA_URL_TAG]);
    if (!path) return null;
    const blob = await zip.readBlob(path, { type: cleanMime(value.type), max: UNZIP_LIMITS.text });
    if (!blob) return null;
    return blobToDataUrl(blob);
  }
  if (DATE_TAG in value && Object.keys(value).length === 1) {
    const t = Number(value[DATE_TAG]);
    return new Date(Number.isFinite(t) ? t : 0);
  }
  const out = {};
  for (const k of Object.keys(value)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    out[k] = await decodeValue(value[k], zip, ctx, depth + 1);
  }
  return out;
}

async function readJson(zip, path, fallback) {
  try {
    const text = await zip.text(path, { max: UNZIP_LIMITS.text });
    return text ? JSON.parse(text) : fallback;
  } catch (e) {
    // 解压超限是「这个文件有问题」，别当成「这一条没有」悄悄跳过
    if (e && e.code === "ZIP_TOO_LARGE") throw e;
    return fallback;
  }
}

/* ------------------------------------------------------------------ */
/* 恢复：先算计划，再执行                                               */
/* ------------------------------------------------------------------ */

const FAM_LABEL = { articles: "长文", photos: "图文", collect: "素材" };

/**
 * 对照本机数据，算出每一篇是新增 / 更新 / 保留本机
 * @returns {Promise<object>} plan，交给 applyRestore()
 */
export async function planRestore(backup) {
  const { zip, meta } = backup;
  const now = Date.now();
  // 文件清单（S10）：只认 docs/<数字>.json，去重，必须真的在 zip 里
  const listed =
    meta.files && Array.isArray(meta.files.docs) ? meta.files.docs : zip.names();
  const docFiles = [...new Set(listed.filter((n) => typeof n === "string" && DOC_FILE.test(n)))]
    .filter((n) => zip.has(n))
    .slice(0, MAX_DOC_FILES);

  const units = new Map();
  const indexes = {};
  const others = [];
  let skipped = 0;
  // P2-5：备份里带了「最近删除」时，那几篇恢复后仍然放回回收站，不进文稿列表
  const backupTrash = { articles: null, photos: null, collect: null };

  for (const name of docFiles) {
    const row = await readJson(zip, name, null);
    if (!isPlainObject(row) || typeof row.key !== "string") {
      skipped += 1;
      continue;
    }
    const u = unitOf(row.key);
    if (!u) {
      // 其他键（S2）：只认旧版 current / current-images，值留到写入时再读
      if (LEGACY_IDB_KEYS.has(row.key) && !others.some((o) => o.key === row.key)) {
        others.push({ key: row.key, file: name });
      } else {
        skipped += 1;
      }
      continue;
    }
    if (u.trash) {
      if (!backupTrash[u.trash]) backupTrash[u.trash] = cleanTrashList(row.value, now);
      continue;
    }
    if (u.index) {
      if (!indexes[u.index]) {
        indexes[u.index] = Array.isArray(row.value)
          ? row.value.filter((e) => isPlainObject(e) && isSafeId(e.id)).slice(0, MAX_DOC_FILES)
          : [];
      }
      continue;
    }
    if (!isSafeId(u.id)) {
      skipped += 1;
      continue;
    }
    const id = `${u.fam}\u0000${u.id}`;
    if (!units.has(id)) units.set(id, { fam: u.fam, id: u.id, parts: {}, files: {} });
    const unit = units.get(id);
    if (u.part === "doc") {
      // 同一篇出现两次只认第一份；正文必须是普通对象，时间戳截到现在
      if (unit.parts.doc || !isPlainObject(row.value)) {
        skipped += 1;
        continue;
      }
      const doc = { ...row.value };
      ["updatedAt", "collectedAt", "createdAt"].forEach((f) => {
        if (f in doc) doc[f] = clampStamp(doc[f], now);
      });
      unit.parts.doc = doc;
    } else {
      // 图片 / 视频列表只记文件名，写入时再读（R7：不在确认前把所有列表攒在内存里）
      if (unit.files[u.part]) {
        skipped += 1;
        continue;
      }
      unit.files[u.part] = name;
      if (Array.isArray(row.value)) unit.imageCount = u.part === "images" ? row.value.length : unit.imageCount;
    }
  }

  // 本机的采集索引：按原文地址认重复（采集同一条帖子会换新 id）
  const localCollectIndex = (await loadDoc(INDEX_KEYS.collect).catch(() => null)) || [];
  const localByUrl = new Map();
  localCollectIndex.forEach((e) => {
    if (e && e.url) localByUrl.set(e.url, e);
  });

  const summary = {
    articles: { total: 0, add: 0, update: 0, keep: 0, replace: 0 },
    photos: { total: 0, add: 0, update: 0, keep: 0, replace: 0 },
    collect: { total: 0, add: 0, update: 0, keep: 0, replace: 0 }
  };
  const list = [];
  const docIds = backupIds();
  const backupTrashed = {};
  for (const fam of FAMILIES) {
    const live = new Set((indexes[fam] || []).map((e) => e.id));
    backupTrashed[fam] = new Set((backupTrash[fam] || []).map((e) => e.id).filter((id) => !live.has(id)));
  }

  for (const unit of units.values()) {
    if (!unit.parts.doc) continue; // 只有图片没有正文的残片，不导
    if (backupTrashed[unit.fam].has(unit.id)) unit.trashed = true;
    const s = summary[unit.fam];
    s.total += 1;
    docIds[unit.fam].add(unit.id);
    unit.backupStamp = stampOf(unit.parts.doc);
    const local = await loadDoc(PREFIX[unit.fam].doc + unit.id).catch(() => null);
    unit.localStamp = stampOf(local);
    unit.replaceIds = [];

    if (local) {
      unit.action = unit.backupStamp > unit.localStamp ? "update" : "keep";
    } else {
      unit.action = "add";
      const url = typeof unit.parts.doc.url === "string" && /^https?:\/\//i.test(unit.parts.doc.url) ? unit.parts.doc.url : "";
      // 最近删除里的旧素材不应替换同链接的在用素材。
      if (unit.fam === "collect" && !unit.trashed && url) {
        const dup = localByUrl.get(url);
        if (dup && dup.id !== unit.id) {
          const dupStamp = Number(dup.collectedAt) || 0;
          if (unit.backupStamp > dupStamp) unit.replaceIds.push(dup.id);
          else {
            unit.action = "keep";
            unit.keptId = dup.id;
          }
        }
      }
    }
    s[unit.action] += 1;
    // 「新增」里有多少条会顶掉本机同链接的旧采集：单独列给用户看（S2）
    if (unit.replaceIds.length) s.replace += 1;
    list.push(unit);
  }

  const lsFile = "local-storage.json";
  const csFile = "chrome-storage.json";
  const lsRaw = await readJson(zip, lsFile, {});
  const csRaw = await readJson(zip, csFile, {});

  // 设置（S2）：逐键过白名单和校验，算出真正会写进本机的那几项
  const ls = {};
  const cs = {};
  const addLabels = [];
  let settingsAdd = 0;
  let settingsKeep = 0;
  let settingsSkipped = 0;
  const lsKeys = isPlainObject(lsRaw) ? Object.keys(lsRaw).slice(0, 5000) : [];
  for (const key of lsKeys) {
    const rule = lsRuleFor(key);
    const value = rule ? backupSetting(key, lsRaw[key], docIds) : null;
    if (value == null) {
      settingsSkipped += 1;
      continue;
    }
    let current = null;
    try {
      current = localStorage.getItem(key);
    } catch (e) {
      current = null;
    }
    if (rule.merge === "themes") {
      if (mergeThemes(current, value).added) {
        ls[key] = value;
        settingsAdd += 1;
        addLabels.push(rule.label);
      } else {
        settingsKeep += 1;
      }
      continue;
    }
    const merged = rule.merge === "collect" ? mergeCollectLibraryRaw(current, value)
      : editScope(key) ? mergePlatformSetting(key, current, value) : current;
    if (current !== null && merged === current) {
      settingsKeep += 1;
      continue;
    }
    ls[key] = value;
    settingsAdd += 1;
    addLabels.push(rule.label);
  }

  let localCs = {};
  try {
    const keys = Object.keys(CS_RULES);
    localCs = (keys.length ? await chrome.storage.local.get(keys) : {}) || {};
  } catch (e) {
    localCs = {};
  }
  const csKeys = isPlainObject(csRaw) ? Object.keys(csRaw).slice(0, 500) : [];
  for (const key of csKeys) {
    const value = cleanCsValue(key, csRaw[key]);
    if (value == null) {
      settingsSkipped += 1;
      continue;
    }
    if (key in localCs && (key !== CONTENT_PLAN_KEY || !mergePlan(localCs[key], value))) {
      settingsKeep += 1;
      continue;
    }
    cs[key] = value;
    settingsAdd += 1;
    addLabels.push(settingLabel(key, "cs"));
  }

  return {
    meta,
    zip,
    units: list,
    indexes,
    trash: backupTrash,
    others,
    ls,
    cs,
    skipped,
    summary: {
      ...summary,
      settings: {
        add: settingsAdd,
        keep: settingsKeep,
        skipped: settingsSkipped,
        labels: [...new Set(addLabels)]
      },
      skipped
    }
  };
}

/** 一句话描述计划（确认弹窗里用） */
export function describePlan(plan) {
  const s = plan.summary;
  const bits = FAMILIES.map((fam) => {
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

// 合并不同编号的日程和手填复盘。已有编号以本机为准，未知版本不覆盖。
function mergePlan(current, incoming, replacements = new Map(), replacedLocal = new Map()) {
  const merged = current === undefined ? { version: 1, schedules: [], reviews: [] } : cleanContentPlan(current);
  if (!merged) return null;
  let changed = false;
  for (const group of ["schedules", "reviews"]) {
    for (const { source } of merged[group]) {
      if (source?.kind !== "collect" || !replacedLocal.has(source.id)) continue;
      source.id = replacedLocal.get(source.id);
      changed = true;
    }
    const ids = new Set(merged[group].map(row => row.id));
    const linked = new Set(merged[group].map(row => row.scheduleId).filter(Boolean));
    for (const row of incoming?.[group] || []) {
      if (ids.has(row.id) || (row.scheduleId && linked.has(row.scheduleId))) continue;
      if (row.scheduleId) linked.add(row.scheduleId);
      const source = row.source?.kind === "collect" && replacements.has(row.source.id)
        ? { ...row.source, id: replacements.get(row.source.id) } : row.source;
      merged[group].push({ ...row, source });
      changed = true;
    }
  }
  return changed ? merged : null;
}

/** 索引项一律从「写进去的正文」算，备份里索引项的同名字段不能盖过它（S2） */
function indexEntryFor(unit, doc = {}) {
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
    entry.count = Number(unit.imageCount) || 0;
    entry.cover = null;
  }
  return entry;
}

/** 读一个 docs/*.json 的 value 并还原（Blob 引用换回 Blob） */
async function loadPart(zip, file, ctx) {
  if (!file) return undefined;
  const row = await readJson(zip, file, null);
  if (!isPlainObject(row)) return undefined;
  return decodeValue(row.value, zip, ctx);
}

/**
 * 按计划写回本机
 * @returns {Promise<object>} 汇总：{ articles:{add,update,keep}, photos, collect, settings:{add,keep}, themes, errors, articleIndex }
 */
export async function applyRestore(plan, opts = {}) {
  const progress = typeof opts.onProgress === "function" ? opts.onProgress : () => {};
  const { zip } = plan;
  const ctx = newDecodeContext();
  const now = Date.now();
  const result = {
    articles: { add: 0, update: 0, keep: 0, replace: 0 },
    photos: { add: 0, update: 0, keep: 0, replace: 0 },
    collect: { add: 0, update: 0, keep: 0, replace: 0 },
    settings: { add: 0, keep: 0 },
    themes: 0,
    errors: 0,
    quota: false,
    tooLarge: false,
    updatedArticleIds: [],
    articleIndex: null,
    versions: 0,
    trashChanged: false
  };

  const written = { articles: [], photos: [], collect: [] };
  const removedCollect = new Set();
  const todo = plan.units.filter((u) => u.action !== "keep");
  plan.units.forEach((u) => {
    if (u.action === "keep") result[u.fam].keep += 1;
  });

  // 磁盘满 / 解压超限时后面的也写不进去，直接停，别让每一篇都再撞一次
  const fatal = (e) => {
    if (isQuotaError(e)) result.quota = true;
    else if (e && e.code === "ZIP_TOO_LARGE") result.tooLarge = true;
    return result.quota || result.tooLarge;
  };

  // 逐篇：读一篇、解一篇、写一篇（R7）
  let n = 0;
  for (const unit of todo) {
    n += 1;
    if (n === 1 || n % 5 === 0) progress(`写入 ${n} / ${todo.length}…`);
    try {
      const prefix = PREFIX[unit.fam];
      // 先写图片 / 视频，最后写正文：中途失败时不会留下一篇「有正文没图片」的稿子
      if (unit.files.images) {
        const images = cleanMediaList(await loadPart(zip, unit.files.images, ctx));
        await saveDoc(images, prefix.images + unit.id);
        unit.imageCount = images.length;
      }
      if (unit.files.videos && prefix.videos) {
        const existing = await loadDoc(prefix.videos + unit.id).catch(() => null);
        const hasLocalVideos =
          Array.isArray(existing) && existing.some((v) => v && isBlob(v.blob));
        // 备份没带视频文件、本机又有视频时，留着本机的
        if (plan.meta.includeVideos || !hasLocalVideos) {
          const videos = cleanMediaList(await loadPart(zip, unit.files.videos, ctx));
          await saveDoc(videos, prefix.videos + unit.id);
        }
      }
      const doc = cleanDoc(unit.fam, await decodeValue(unit.parts.doc, zip, ctx), now);
      if (!doc) throw new Error("正文格式不对");
      await saveDoc(doc, prefix.doc + unit.id);
      unit.indexEntry = indexEntryFor(unit, doc);
      unit.parts.doc = null; // 写完就放掉

      for (const oldId of unit.replaceIds || []) {
        await deleteDoc(PREFIX.collect.doc + oldId).catch(() => {});
        await deleteDoc(PREFIX.collect.images + oldId).catch(() => {});
        await deleteDoc(PREFIX.collect.videos + oldId).catch(() => {});
        removedCollect.add(oldId);
      }

      result[unit.fam][unit.action] += 1;
      if (unit.replaceIds && unit.replaceIds.length) result[unit.fam].replace += 1;
      written[unit.fam].push(unit);
      if (unit.fam === "articles" && unit.action === "update") result.updatedArticleIds.push(unit.id);
    } catch (e) {
      result.errors += 1;
      if (fatal(e)) break;
    }
  }

  // 历史版本（P1-14）：正文写进去了、或者本机本来就有这篇（保留本机）时，按时间戳和本机的合并，本机的名字 / 星标优先
  const writtenArticles = new Set(written.articles);
  for (const unit of result.quota || result.tooLarge ? [] : plan.units) {
    if (unit.fam !== "articles" || !unit.files.versions) continue;
    if (unit.action !== "keep" && !writtenArticles.has(unit)) continue;
    try {
      const incoming = cleanVersionList(await loadPart(zip, unit.files.versions, ctx), now);
      if (!incoming.length) continue;
      await updateDoc(ARTICLE_VERSIONS_PREFIX + unit.id, (current) => mergeVersionLists(current, incoming));
      result.versions += 1;
    } catch (e) {
      result.errors += 1;
      if (fatal(e)) break;
    }
  }

  // 其他键（只有旧版 current / current-images）：本机没有才写；两边都有时比 updatedAt
  for (const row of result.quota || result.tooLarge ? [] : plan.others) {
    try {
      const raw = await loadPart(zip, row.file, ctx);
      const value = row.key === "current" ? cleanDoc("articles", raw, now) : cleanMediaList(raw);
      if (!value) continue;
      const local = await loadDoc(row.key).catch(() => null);
      if (local == null || stampOf(value) > stampOf(local)) await saveDoc(value, row.key);
    } catch (e) {
      result.errors += 1;
      if (fatal(e)) break;
    }
  }

  progress("合并列表…");
  // P2-5：备份里在「最近删除」的稿子，本机列表里又没有的，恢复后放回回收站而不是文稿列表
  const toTrash = { articles: [], photos: [], collect: [] };
  // 索引：写完文稿后再读一次本机最新的索引，合并后写回（read-merge-write）
  for (const fam of FAMILIES) {
    if (!written[fam].length && !(fam === "collect" && removedCollect.size)) continue;
    const indexKey = INDEX_KEYS[fam];
    const backupIndex = Array.isArray(plan.indexes[fam]) ? plan.indexes[fam] : [];
    const backupById = new Map(backupIndex.filter((e) => e && e.id).map((e) => [e.id, e]));
    const keepLocal = (e) => !!(e && e.id) && !(fam === "collect" && removedCollect.has(e.id));
    const local = (await loadDoc(indexKey).catch(() => null)) || [];
    const localIds = new Set((Array.isArray(local) ? local : []).filter(keepLocal).map((e) => e.id));
    // 先把要写的条目算好（解码要 await），最后在一个事务里和本机最新的索引合并：
    // 恢复期间别的图文页 / 后台采集刚写进索引的条目不会被这里读到的旧列表整份覆盖（R2）
    const patches = [];
    for (const unit of written[fam]) {
      if (unit.trashed && !localIds.has(unit.id)) {
        toTrash[fam].push(unit);
        continue;
      }
      const computed = { ...(unit.indexEntry || indexEntryFor(unit, {})) };
      Object.keys(computed).forEach((k) => computed[k] === undefined && delete computed[k]);
      let fromBackup = null;
      if (backupById.has(unit.id)) {
        try {
          fromBackup = cleanIndexEntry(await decodeValue(backupById.get(unit.id), zip, ctx), now);
        } catch (e) {
          fromBackup = null;
        }
      }
      // 备份里的索引项只补「正文里没有的」字段，算出来的字段说了算
      const entry = { ...(fromBackup || {}), ...computed };
      if (fam === "photos") entry.cover = fromBackup && isSafeCover(fromBackup.cover) ? fromBackup.cover : null;
      patches.push([unit.id, entry]);
    }
    const stampKey = fam === "collect" ? "collectedAt" : "updatedAt";
    let merged = null;
    try {
      merged = await updateDoc(indexKey, (current) => {
        const map = new Map();
        (Array.isArray(current) ? current : []).forEach((e) => {
          if (keepLocal(e)) map.set(e.id, e);
        });
        patches.forEach(([id, entry]) => map.set(id, { ...(map.get(id) || {}), ...entry }));
        return [...map.values()].sort((a, b) => (Number(b[stampKey]) || 0) - (Number(a[stampKey]) || 0));
      });
    } catch (e) {
      result.errors += 1;
      fatal(e);
      continue;
    }
    if (fam === "articles") result.articleIndex = merged;
  }

  // 最近删除（P2-5）：备份里在回收站的放回本机回收站；这次作为正常文稿导回来的，从本机回收站拿掉
  for (const fam of FAMILIES) {
    const trashedUnits = toTrash[fam];
    const liveRestored = new Set(written[fam].filter((u) => !trashedUnits.includes(u)).map((u) => u.id));
    if (result.quota || (!trashedUnits.length && !liveRestored.size)) continue;
    const trashKey = TRASH_KEYS[fam];
    const backupTrashById = new Map(((plan.trash && plan.trash[fam]) || []).map((e) => [e.id, e]));
    try {
      await updateDocs([INDEX_KEYS[fam], trashKey], ([idx, tr]) => {
        const live = new Set((Array.isArray(idx) ? idx : []).filter((e) => e && e.id).map((e) => e.id));
        const before = Array.isArray(tr) ? tr : [];
        const list = before.filter((e) => e && typeof e.id === "string" && !liveRestored.has(e.id));
        let changed = list.length !== before.length;
        const have = new Set(list.map((e) => e.id));
        trashedUnits.forEach((unit) => {
          if (live.has(unit.id) || have.has(unit.id)) return;
          const fromBackup = backupTrashById.get(unit.id) || {};
          const entry = unit.indexEntry || indexEntryFor(unit, {});
          list.push({
            ...entry,
            // shared/collect-db.js 按 entry 和 pos 恢复素材，索引内容以清洗过的正文为准。
            ...(fam === "collect" ? { entry, pos: fromBackup.pos || 0 } : {}),
            id: unit.id,
            deletedAt: clampStamp(fromBackup.deletedAt, now) || now
          });
          have.add(unit.id);
          changed = true;
        });
        if (!changed) return undefined;
        list.sort((a, b) => (Number(b.deletedAt) || 0) - (Number(a.deletedAt) || 0));
        return [undefined, list];
      });
      result.trashChanged = true;
    } catch (e) {
      result.errors += 1;
      fatal(e);
    }
  }

  progress("恢复设置…");
  // 只关联成功恢复或本机已有的文稿。按网址合并素材时，新旧两边都可能更换编号。
  const restored = backupIds();
  const replacements = new Map();
  for (const unit of plan.units) {
    if (unit.action !== "keep") continue;
    restored[unit.fam].add(unit.id);
    if (unit.keptId) replacements.set(unit.id, unit.keptId);
  }
  const replacedLocal = new Map();
  for (const fam of FAMILIES) {
    for (const unit of written[fam]) {
      restored[fam].add(unit.id);
      for (const old of unit.replaceIds) replacedLocal.set(old, unit.id);
    }
  }
  if (replacedLocal.size) {
    try { replaceLibraryIds(replacedLocal); } catch { result.errors += 1; }
  }
  Object.keys(plan.ls).forEach((key) => {
    if (!lsRuleFor(key) || !hasOwner(key, restored)) return;
    const incoming = plan.ls[key];
    if (typeof incoming !== "string") return;
    try {
      const current = localStorage.getItem(key);
      if (key === COLLECT_LIBRARY_KEY) {
        const merged = mergeCollectLibraryRaw(current, incoming, restored.collect, replacements);
        if (merged && merged !== current) {
          localStorage.setItem(key, merged);
          result.settings.add += 1;
        } else result.settings.keep += 1;
        return;
      }
      if (lsRuleFor(key).merge === "themes") {
        const merged = mergeThemes(current, incoming);
        if (merged.added) {
          localStorage.setItem(key, merged.value);
          result.themes = merged.added;
          result.settings.add += 1;
        }
        return;
      }
      const merged = editScope(key) ? mergePlatformSetting(key, current, incoming) : current ?? incoming;
      if (merged !== current) {
        localStorage.setItem(key, merged);
        result.settings.add += 1;
      } else {
        result.settings.keep += 1;
      }
    } catch (e) {
      result.errors += 1;
    }
  });

  // 与首页共用同一把写锁，避免覆盖恢复期间新增的日程或复盘。
  if (plan.cs[CONTENT_PLAN_KEY] || replacedLocal.size) {
    try {
      await withPlanLock(async () => {
        const current = await chrome.storage.local.get(CONTENT_PLAN_KEY);
        const incoming = cleanCsValue(CONTENT_PLAN_KEY, plan.cs[CONTENT_PLAN_KEY]);
        const merged = mergePlan(current[CONTENT_PLAN_KEY], incoming, replacements, replacedLocal);
        if (merged) {
          await chrome.storage.local.set({ [CONTENT_PLAN_KEY]: merged });
          if (incoming) result.settings.add += 1;
        } else if (incoming) result.settings.keep += 1;
      });
    } catch { result.errors += 1; }
  }
  // 确认时再查一次，避免用备份覆盖预览后在其他标签页改过的开关。
  const csKeys = Object.keys(plan.cs).filter(key => key !== CONTENT_PLAN_KEY);
  if (csKeys.length) {
    try {
      const current = await chrome.storage.local.get(csKeys);
      const csAdd = {};
      for (const key of csKeys) {
        const value = cleanCsValue(key, plan.cs[key]);
        if (value == null) continue;
        if (key in current) result.settings.keep += 1;
        else csAdd[key] = value;
      }
      const count = Object.keys(csAdd).length;
      if (count) {
        await chrome.storage.local.set(csAdd);
        result.settings.add += count;
      }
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
  // 「最近删除」的数量变了（trash.js 的入口按这个刷新）
  if (result.trashChanged) send({ type: "trash" });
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
  FAMILIES.forEach((fam) => {
    const item = r[fam];
    const bits = [];
    if (item.add) bits.push(`新增 ${item.add}`);
    if (item.update) bits.push(`更新 ${item.update}`);
    if (item.replace) bits.push(`替换同链接 ${item.replace}`);
    if (bits.length) parts.push(`${FAM_LABEL[fam]} ${bits.join("、")}`);
  });
  if (r.themes) parts.push(`主题 新增 ${r.themes}`);
  const addedSettings = (r.settings?.add || 0) - (r.themes ? 1 : 0);
  if (addedSettings > 0) parts.push(`设置 新增 ${addedSettings} 项`);
  const kept = r.articles.keep + r.photos.keep + r.collect.keep;
  let text = parts.length ? `已导入：${parts.join("；")}` : r.quota || r.tooLarge ? "没能导入" : "没有需要导入的新内容";
  if (kept) text += `。本机较新的 ${kept} 份已保留`;
  if (r.quota) text += "。磁盘空间不足，后面的没写进去，清理一些空间后再导一次（已导入的不会重复）";
  else if (r.tooLarge) text += "。备份里有内容解压后超出上限，已停止导入（文件可能损坏或被改过）";
  else if (r.errors) text += `。有 ${r.errors} 项没写进去`;
  return text;
}
