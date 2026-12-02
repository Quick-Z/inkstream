/** 墨川 — 本地文稿存储（IndexedDB） */

import { idbError } from "../shared/idb-error.js";
export { isQuotaError, saveErrorText } from "../shared/idb-error.js";

const DB_NAME = "inkstream";
const DB_VERSION = 1;
const STORE = "docs";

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

export async function loadDoc(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(idbError(tx.error, "读取本地库被中止"));
  });
}

export async function saveDoc(doc, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(doc, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(idbError(tx.error));
    // 配额不足在提交阶段以 abort 出现，只挂 onerror 会让 Promise 永远不结束（R11）
    tx.onabort = () => reject(idbError(tx.error, "写入被中止"));
  });
}

export async function deleteDoc(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(idbError(tx.error, "删除失败"));
    tx.onabort = () => reject(idbError(tx.error, "删除被中止"));
  });
}

/* ------------------------------------------------------------------ */
/* 清理用：遍历 / 批量删除                                             */
/* ------------------------------------------------------------------ */

/** 逐条回调，不在内存里攒整库（采集的视频可能有几十 MB） */
export async function forEachDoc(visit) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(true);
        return;
      }
      try {
        visit(cursor.key, cursor.value);
      } catch (e) {
        // 单条算不出来也不影响继续扫
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(idbError(tx.error, "读取本地库被中止"));
  });
}

export async function deleteDocs(keys) {
  const list = [...new Set(keys || [])];
  if (!list.length) return 0;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    list.forEach((key) => store.delete(key));
    tx.oncomplete = () => resolve(list.length);
    tx.onerror = () => reject(idbError(tx.error, "删除失败"));
    tx.onabort = () => reject(idbError(tx.error, "删除被中止"));
  });
}

export async function clearDocsStore() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(idbError(tx.error, "清理失败"));
    tx.onabort = () => reject(idbError(tx.error, "清理被中止"));
  });
}

/**
 * 分批遍历（备份导出用，R7）：每批一个短事务读 batch 条，回调可以 await；
 * 回调在事务之外跑，处理完一批再开下一批，内存里同时只有这一批的值。
 * @param {(key: IDBValidKey, value: any) => (void|Promise<void>)} visit
 * @param {{ batch?: number }} [opts]
 */
export async function forEachDocBatched(visit, opts = {}) {
  const size = Math.max(1, Math.min(200, Number(opts.batch) || 12));
  const db = await openDb();
  let after = null;
  let first = true;
  for (;;) {
    const range = first ? null : IDBKeyRange.lowerBound(after, true);
    const page = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const store = tx.objectStore(STORE);
      const keysReq = store.getAllKeys(range, size);
      const valuesReq = store.getAll(range, size);
      tx.oncomplete = () => resolve({ keys: keysReq.result || [], values: valuesReq.result || [] });
      tx.onerror = () => reject(idbError(tx.error, "读取本地库失败"));
      tx.onabort = () => reject(idbError(tx.error, "读取本地库被中止"));
    });
    first = false;
    if (!page.keys.length) return true;
    for (let i = 0; i < page.keys.length; i += 1) {
      await visit(page.keys[i], page.values[i]);
      page.values[i] = null;
    }
    after = page.keys[page.keys.length - 1];
    if (page.keys.length < size) return true;
  }
}

/* ------------------------------------------------------------------ */
/* 索引用：同一事务里读-改-写；只取键名                                 */
/* ------------------------------------------------------------------ */

/**
 * 在一个 readwrite 事务里读出 key、交给 mutate 改、再写回，
 * 别的标签页没法在「读」和「写」之间插进来（photo-index 这类多窗口共享的列表用）。
 * mutate 必须是同步函数（事务在微任务空档会自动提交）；返回 undefined 表示不写。
 * @returns {Promise<any>} 写回去的新值（没写时是原值）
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
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("存储事务被中止"));
  });
}

/** 只取键名（按前缀），不读值：扫 photo:* 这种小集合时不用把大 Blob 也读出来 */
export async function listKeys(prefix) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const range = IDBKeyRange.bound(String(prefix), String(prefix) + "\uffff");
    const req = tx.objectStore(STORE).getAllKeys(range);
    req.onsuccess = () => resolve((req.result || []).map((k) => String(k)));
    req.onerror = () => reject(req.error);
  });
}

/* ------------------------------------------------------------------ */
/* 版本历史 / 最近删除（P1-14 / P2-5）                                  */
/* ------------------------------------------------------------------ */

/** 长文的历史版本：article-versions:<id> = [{ at, title, markdown, chars, reason, label?, starred? }]，新的在前 */
export const ARTICLE_VERSIONS_PREFIX = "article-versions:";
/** 长文的「最近删除」：article-trash = [{ id, title, updatedAt, deletedAt, pos? }]，新删的在前 */
export const ARTICLE_TRASH_KEY = "article-trash";
/** 图文的「最近删除」：photo-trash = [{ id, title, updatedAt, deletedAt, pos? }]，新删的在前 */
export const PHOTO_TRASH_KEY = "photo-trash";

/**
 * 多个键在同一个 readwrite 事务里读-改-写：要么全写进去，要么都不写
 * （把一篇从 article-index 挪到 article-trash 时，别的窗口插不进来，也不会出现「两边都有 / 两边都没有」）。
 * mutate(values) 必须同步，返回和 keys 等长的数组；某一项是 undefined 表示这个键不写，整体返回 undefined 表示都不写。
 * @returns {Promise<any[]>} 写完后的各键的值（没写的是原值，不存在的是 null）
 */
export async function updateDocs(keys, mutate) {
  const list = [...(keys || [])];
  if (!list.length) return [];
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const values = new Array(list.length).fill(null);
    let result = null;
    let pending = list.length;
    list.forEach((key, i) => {
      const req = store.get(key);
      req.onsuccess = () => {
        values[i] = req.result === undefined ? null : req.result;
        pending -= 1;
        if (pending) return;
        try {
          const next = mutate(values.slice());
          result = values.slice();
          if (Array.isArray(next)) {
            next.forEach((value, j) => {
              if (value === undefined || j >= list.length) return;
              store.put(value, list[j]);
              result[j] = value;
            });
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
    });
    tx.oncomplete = () => resolve(result || values);
    tx.onerror = () => reject(idbError(tx.error, "写入失败"));
    tx.onabort = () => reject(idbError(tx.error, "写入被中止"));
  });
}
