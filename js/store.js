// Browser storage (IndexedDB): recordings, audio blobs, settings, fingerprints of saved pendant blocks.
// Nothing here leaves this browser.
let dbp;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('suprasuta-omi', 2);
    r.onupgradeneeded = () => { const d = r.result;
      for (const [n, o] of [['recs', { keyPath: 'id' }], ['blobs'], ['kv'], ['seen'], ['pending']]) if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, o); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(store, mode); const out = fn(t.objectStore(store)); t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out); t.onerror = () => rej(t.error); }); }
export const put = (store, v, k) => tx(store, 'readwrite', s => s.put(v, k));
export const get = (store, k) => tx(store, 'readonly', s => s.get(k));
export const del = (store, k) => tx(store, 'readwrite', s => s.delete(k));
export const all = store => tx(store, 'readonly', s => s.getAll());
export const keys = store => tx(store, 'readonly', s => s.getAllKeys());
export async function setting(k, v) { if (v === undefined) return get('kv', 'set:' + k); return put('kv', v, 'set:' + k); }
export async function removeRecording(r) { for (const k of Object.values(r.blobs || {})) await del('blobs', k); await del('recs', r.id); }
export async function usage() { try { const e = await navigator.storage.estimate(); return e; } catch { return null; } }
export async function persist() { try { return await navigator.storage.persist(); } catch { return false; } }
