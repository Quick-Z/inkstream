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
 * collect-index 后台（采集入库）和素材库页面（删除 / 撤销）都会写，读和写之间不能让别人插进来。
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

export async function readCollectIndex() {
  return (await getDoc(INDEX_KEY).catch(() => null)) || [];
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
