import { state, compactTrack } from './state.js';

const DB_NAME = 'Hait1MusicOfflineDB';
const DB_VERSION = 1;
const STORE_AUDIO = 'audio_blobs';
const STORE_META = 'track_meta';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_AUDIO)) db.createObjectStore(STORE_AUDIO);
      if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export const OfflineCache = {
  objectUrls: new Map(),

  async refreshIndex() {
    try {
      const db = await openDb();
      const tx = db.transaction(STORE_META, 'readonly');
      const keys = await new Promise((res, rej) => {
        const r = tx.objectStore(STORE_META).getAllKeys();
        r.onsuccess = () => res(r.result || []);
        r.onerror = () => rej(r.error);
      });
      state.offlineIds = new Set(keys);
    } catch (_) {
      state.offlineIds = new Set();
    }
  },

  has(trackId) {
    return state.offlineIds.has(trackId);
  },

  async listTracks() {
    try {
      const db = await openDb();
      const tx = db.transaction(STORE_META, 'readonly');
      return await new Promise((res, rej) => {
        const r = tx.objectStore(STORE_META).getAll();
        r.onsuccess = () => res(r.result || []);
        r.onerror = () => rej(r.error);
      });
    } catch (_) {
      return [];
    }
  },

  async getBlobUrl(trackId) {
    if (this.objectUrls.has(trackId)) return this.objectUrls.get(trackId);
    try {
      const db = await openDb();
      const tx = db.transaction(STORE_AUDIO, 'readonly');
      const blob = await new Promise((res, rej) => {
        const r = tx.objectStore(STORE_AUDIO).get(trackId);
        r.onsuccess = () => res(r.result || null);
        r.onerror = () => rej(r.error);
      });
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      this.objectUrls.set(trackId, url);
      return url;
    } catch (_) {
      return null;
    }
  },

  async saveTrack(track, streamUrl) {
    if (!track || !streamUrl) throw new Error('Нет потока для сохранения');
    const res = await fetch(streamUrl);
    if (!res.ok) throw new Error('Ошибка загрузки ' + res.status);
    const blob = await res.blob();

    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_AUDIO, STORE_META], 'readwrite');
      tx.objectStore(STORE_AUDIO).put(blob, track.id);
      tx.objectStore(STORE_META).put({ ...compactTrack(track), cachedAt: Date.now(), size: blob.size });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    state.offlineIds.add(track.id);
    return blob.size;
  },

  async removeTrack(trackId) {
    const oldUrl = this.objectUrls.get(trackId);
    if (oldUrl) {
      URL.revokeObjectURL(oldUrl);
      this.objectUrls.delete(trackId);
    }
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_AUDIO, STORE_META], 'readwrite');
      tx.objectStore(STORE_AUDIO).delete(trackId);
      tx.objectStore(STORE_META).delete(trackId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    state.offlineIds.delete(trackId);
  },

  async clearAll() {
    for (const u of this.objectUrls.values()) URL.revokeObjectURL(u);
    this.objectUrls.clear();
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_AUDIO, STORE_META], 'readwrite');
      tx.objectStore(STORE_AUDIO).clear();
      tx.objectStore(STORE_META).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    state.offlineIds.clear();
  }
};
