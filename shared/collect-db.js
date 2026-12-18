/** 墨川 — 采集数据的本地存储（页面与 service worker 共用） */

import { idbError } from "./idb-error.js";

const DB_NAME = "inkstream";
const DB_VERSION = 1;
const STORE = "docs";

export const INDEX_KEY = "collect-index";
export const recordKey = (id) => "collect:" + id;
export const imagesKey = (id) => "collect-images:" + id;
export const videosKey = (id) => "collect-videos:" + id;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getDoc(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result == null ? null : req.result);
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(idbError(tx.error, "读取本地库被中止"));
  });
}

export async function putDoc(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(idbError(tx.error));
    // 磁盘满时配额错误以 abort 出现：不挂 onabort 采集会一直停在 running（R11）
    tx.onabort = () => reject(idbError(tx.error, "写入被中止"));
  });
}

export async function delDoc(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(idbError(tx.error, "删除失败"));
    tx.onabort = () => reject(idbError(tx.error, "删除被中止"));
  });
}

/**
 * 同一个 readwrite 事务里读出 key、交给 mutate 改、再写回（和 app/store.js 的 updateDoc 同一口径）。
 * collect-index 后台（采集入库）和采集库页面（删除 / 撤销）都会写，读和写之间不能让别人插进来。
 * mutate 必须同步；返回 undefined 表示不写。返回写回去的新值（没写时是原值）。
 */
export async function updateDoc(key, mutate) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    let result = null;
    const req = store.get(key);
    req.onsuccess = () => {
      const current = req.result === undefined ? null : req.result;
      try {
        const next = mutate(current);
        if (next === undefined) {
          result = current;
        } else {
          store.put(next, key);
          result = next;
        }
      } catch (e) {
        try {
          tx.abort();
        } catch (err) {
          /* 已经结束的事务 */
        }
        reject(e);
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(idbError(tx.error));
    tx.onabort = () => reject(idbError(tx.error, "写入被中止"));
  });
}

/** 商店版重新采集只更新同一条记录。只选文字或本次媒体不全时保留之前已保存的媒体。 */
export async function saveSinglePost(source, media, signal) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const docs = tx.objectStore(STORE);
    let saved;
    const cancel = () => {
      try { tx.abort(); } catch { /* 已提交 */ }
    };
    tx.onabort = () => {
      signal?.removeEventListener("abort", cancel);
      reject(signal?.aborted ? new Error("已停止") : idbError(tx.error, "保存素材失败"));
    };
    tx.oncomplete = () => {
      signal?.removeEventListener("abort", cancel);
      resolve(saved);
    };
    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    const getIndex = docs.get(INDEX_KEY);
    getIndex.onsuccess = () => {
      const index = getIndex.result || [];
      const old = index.find((row) => row.url === source.url);
      const id = old?.id || source.id;
      const commit = (images, keepImages) => {
        const keepVideos = old?.videoCount > media.videos.length;
        const videoCount = keepVideos ? old.videoCount : media.videos.length;
        // 网页提供的是纯文本，禁止把字面上的 Markdown 图片变成新的远程请求。
        const plain = source.text.replace(/[\\`*_[\]<>!#~|]/g, "\\$&");
        const markdown = [plain, ...images.map((img) => `![](inkstream-img:${img.id})`)].filter(Boolean).join("\n\n");
        const record = {
          ...source, id, markdown, cover: keepImages ? old.cover : source.cover,
          imageCount: images.length, videoCount, kind: videoCount ? "video" : images.length ? "gallery" : "article"
        };
        if (keepImages || keepVideos) record.notes = [...record.notes, "保留了上次存下的媒体"];
        if (!keepImages) docs.put(images, imagesKey(id));
        if (!keepVideos && videoCount) docs.put(media.videos, videosKey(id));
        docs.put(record, recordKey(id));
        docs.put([indexEntryOf(record), ...index.filter((it) => it.id !== id)], INDEX_KEY);
        saved = { record, updated: !!old };
      };
      if (old?.imageCount > media.images.length) {
        const previous = docs.get(imagesKey(id));
        previous.onsuccess = () => commit(previous.result || [], true);
      } else commit(media.images, false);
    };
  });
}

export async function readCollectIndex() {
  return (await getDoc(INDEX_KEY).catch(() => null)) || [];
}

/** 列出 docs 里某个前缀的 key（回收 / 对账用） */
export async function listDocKeys(prefix = "") {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAllKeys();
    req.onsuccess = () => {
      const keys = (req.result || []).map(String).filter((k) => k.startsWith(prefix));
      resolve(keys);
    };
    req.onerror = () => reject(idbError(req.error, "读取本地库被中止"));
  });
}

/** 索引项的形态（素材库和采集任务共用） */
export function indexEntryOf(record) {
  return {
    id: record.id,
    platform: record.platform,
    kind: record.kind,
    title: record.title,
    author: record.author,
    cover: record.cover,
    url: record.url,
    imageCount: record.imageCount,
    videoCount: record.videoCount,
    collectedAt: record.collectedAt
  };
}

/**
 * 素材索引对账（B）：本地可能有「有正文、没索引项」的孤儿记录，成因有两种，处理方向相反。
 *   · 同链接已经有新记录（采集同一条帖子的替换路径没跑完）→ 孤儿是陈旧残留，连图片一起删掉；
 *   · 链接在索引里找不到 → 索引那条丢了，把记录补回索引，否则界面永远看不到它（还会被清理页多算一条）。
 * 返回 { added, removed }，都是被处理的条数。
 */
export async function reconcileCollectIndex() {
  const keys = await listDocKeys(recordKey(""));
  let index = await readCollectIndex();
  const out = { added: 0, removed: 0, deduped: 0 };

  // 已经在「最近删除」里的记录，正文 / 图片本来就该留在库里（30 天内可恢复），
  // 绝不能被当成「索引丢了」再补回索引——否则删完一刷新素材又回来了。
  // 反过来也要收口：这些 id 不该出现在索引里（老数据可能两边都有），顺手清掉。
  const trashed = new Set((await readCollectTrash()).map((it) => it && it.id).filter(Boolean));
  if (trashed.size) {
    const next = await updateDoc(INDEX_KEY, (current) => {
      const arr = Array.isArray(current) ? current : [];
      const kept = arr.filter((it) => !(it && trashed.has(it.id)));
      return kept.length === arr.length ? undefined : kept;
    });
    index = Array.isArray(next) ? next : index;
  }

  // 同一条帖子在索引里出现多次（导入、替换路径被打断都会留下）：
  // 采集本身是按链接替换的，所以这类重复一定是残留，留下最新的一条。
  const newest = new Map();
  const dupes = [];
  for (const it of index) {
    if (!it || !it.id || !it.url) continue;
    const prev = newest.get(it.url);
    if (!prev) {
      newest.set(it.url, it);
      continue;
    }
    const keep = (it.collectedAt || 0) >= (prev.collectedAt || 0) ? it : prev;
    const drop = keep === it ? prev : it;
    newest.set(it.url, keep);
    dupes.push(drop.id);
  }
  if (dupes.length) {
    const dropIds = new Set(dupes);
    await updateDoc(INDEX_KEY, (current) => {
      const arr = Array.isArray(current) ? current : [];
      const next = arr.filter((it) => !(it && dropIds.has(it.id)));
      return next.length === arr.length ? undefined : next;
    });
    for (const id of dropIds) {
      await delDoc(recordKey(id)).catch(() => {});
      await delDoc(imagesKey(id)).catch(() => {});
      await delDoc(videosKey(id)).catch(() => {});
    }
    out.deduped = dropIds.size;
  }

  const fresh = await readCollectIndex();
  const byUrl = new Map();
  const have = new Set();
  for (const it of fresh) {
    if (!it || !it.id) continue;
    have.add(it.id);
    if (it.url) byUrl.set(it.url, it);
  }
  const add = [];
  for (const key of keys) {
    const id = key.slice(recordKey("").length);
    if (have.has(id)) continue;
    // 在「最近删除」里的记录：正文留着是对的，别删也别补回索引
    if (trashed.has(id)) continue;
    const rec = await getDoc(key).catch(() => null);
    if (!rec) continue;
    if (rec.url && byUrl.has(rec.url)) {
      await delDoc(key).catch(() => {});
      await delDoc(imagesKey(id)).catch(() => {});
      await delDoc(videosKey(id)).catch(() => {});
      out.removed += 1;
      continue;
    }
    add.push(indexEntryOf(rec));
  }
  if (add.length) {
    await updateDoc(INDEX_KEY, (current) => {
      const list = Array.isArray(current) ? current.slice() : [];
      const ids = new Set(list.map((it) => it && it.id));
      const batch = add.filter((it) => it && it.id && !ids.has(it.id));
      if (!batch.length) return undefined;
      return batch.concat(list).sort((a, b) => (b.collectedAt || 0) - (a.collectedAt || 0));
    });
    out.added = add.length;
  }
  return out;
}

export async function loadCollection(id) {
  const [record, images, videos] = await Promise.all([
    getDoc(recordKey(id)).catch(() => null),
    getDoc(imagesKey(id)).catch(() => null),
    getDoc(videosKey(id)).catch(() => null)
  ]);
  if (!record) return null;
  return { record, images: images || [], videos: videos || [] };
}

export async function deleteCollection(id) {
  await delDoc(recordKey(id)).catch(() => {});
  await delDoc(imagesKey(id)).catch(() => {});
  await delDoc(videosKey(id)).catch(() => {});
  // 只删这一条：后台此刻可能正在把新采集写进索引，别拿读到的旧列表整份覆盖
  const next = await updateDoc(INDEX_KEY, (current) => {
    const list = Array.isArray(current) ? current : [];
    if (!list.some((it) => it && it.id === id)) return undefined;
    return list.filter((it) => it && it.id !== id);
  });
  return Array.isArray(next) ? next : [];
}

/* ------------------------------------------------------------------ */
/* 素材的「最近删除」（C）                                             */
/*                                                                     */
/* 以前删素材只给 5 秒撤销，过期就正文和图片一起没了；长文却有 30 天   */
/* 回收站。这里对齐长文：删 = 从索引挪进 collect-trash，正文和图片留在  */
/* 库里，30 天内可以恢复，过期或「彻底删除」才真的清。                  */
/* ------------------------------------------------------------------ */

export const COLLECT_TRASH_KEY = "collect-trash";
export const COLLECT_TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function readCollectTrash() {
  const list = await getDoc(COLLECT_TRASH_KEY).catch(() => null);
  return Array.isArray(list) ? list : [];
}

/** 挪进最近删除：只动索引和回收站列表，正文 / 图片 / 视频原样留着 */
export async function moveCollectionToTrash(id, entry = null) {
  const list = await readCollectIndex();
  const at = list.findIndex((it) => it && it.id === id);
  const row = entry || (at >= 0 ? list[at] : null);
  await updateDoc(INDEX_KEY, (current) => {
    const arr = Array.isArray(current) ? current : [];
    if (!arr.some((it) => it && it.id === id)) return undefined;
    return arr.filter((it) => it && it.id !== id);
  });
  await updateDoc(COLLECT_TRASH_KEY, (current) => {
    const arr = (Array.isArray(current) ? current : []).filter((it) => it && it.id !== id);
    arr.unshift({
      id,
      title: (row && row.title) || "",
      platform: (row && row.platform) || "",
      kind: (row && row.kind) || "",
      collectedAt: (row && row.collectedAt) || 0,
      deletedAt: Date.now(),
      pos: at >= 0 ? at : 0,
      entry: row
    });
    return arr;
  });
  return row;
}

/** 从最近删除恢复：索引项插回原来的位置 */
export async function restoreCollectionFromTrash(id) {
  const list = await readCollectTrash();
  const row = list.find((it) => it && it.id === id);
  if (!row) return null;
  await updateDoc(COLLECT_TRASH_KEY, (current) => {
    const arr = Array.isArray(current) ? current : [];
    return arr.some((it) => it && it.id === id) ? arr.filter((it) => it && it.id !== id) : undefined;
  });
  await updateDoc(INDEX_KEY, (current) => {
    const arr = Array.isArray(current) ? current : [];
    if (arr.some((it) => it && it.id === id)) return undefined;
    const entry = row.entry || { id, title: row.title, platform: row.platform, kind: row.kind, collectedAt: row.collectedAt };
    const next = arr.slice();
    next.splice(Math.min(row.pos || 0, next.length), 0, entry);
    return next;
  });
  return row;
}

/** 彻底删一条（连同正文、图片、视频） */
export async function dropCollectTrashItem(id) {
  await updateDoc(COLLECT_TRASH_KEY, (current) => {
    const arr = Array.isArray(current) ? current : [];
    return arr.some((it) => it && it.id === id) ? arr.filter((it) => it && it.id !== id) : undefined;
  });
  await deleteCollection(id).catch(() => {});
}

/**
 * 清掉过期的（默认 30 天）。force=true 时清空全部。
 * @returns {number} 清掉了几条
 */
export async function purgeCollectTrash({ force = false, now = Date.now() } = {}) {
  const list = await readCollectTrash();
  const expired = list.filter((it) => it && (force || now - (it.deletedAt || 0) > COLLECT_TRASH_DAYS * DAY_MS));
  for (const it of expired) {
    await updateDoc(COLLECT_TRASH_KEY, (current) => {
      const arr = Array.isArray(current) ? current : [];
      return arr.some((x) => x && x.id === it.id) ? arr.filter((x) => x && x.id !== it.id) : undefined;
    });
    await deleteCollection(it.id).catch(() => {});
  }
  return expired.length;
}
