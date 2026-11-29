/** 墨川 inkstream — 采集数据的本地存储（页面与 service worker 共用） */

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
  });
}

export async function putDoc(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function delDoc(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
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
  const index = (await readCollectIndex()).filter((it) => it.id !== id);
  await putDoc(INDEX_KEY, index);
  return index;
}
