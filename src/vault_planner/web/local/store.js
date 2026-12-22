// IndexedDB: processed previews and the last chosen folder. Falls back to memory when storage is blocked.
const memory = new Map();
const open = new Promise((resolve) => {
  try {
    const r = indexedDB.open('vault-planner', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
  } catch { resolve(null); }
});

async function run(mode, fn) {
  const db = await open;
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('kv', mode), r = fn(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(r.result);
      tx.onerror = tx.onabort = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}
export async function get(key) { return memory.has(key) ? memory.get(key) : run('readonly', (s) => s.get(key)); }
export async function put(key, value) {
  const ok = await run('readwrite', (s) => s.put(value, key));
  if (ok === undefined) memory.set(key, value);          // quota or private window: keep it for this visit
}
export async function del(key) { memory.delete(key); await run('readwrite', (s) => s.delete(key)); }
