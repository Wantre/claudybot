// Cache local des données (IndexedDB + miroir mémoire) : stale-while-revalidate.
// L'app affiche tout de suite ce qu'elle a déjà, puis revalide en arrière-plan (ETag → 304 si rien n'a changé).
// Rien de secret ici : seulement les réponses d'API déjà affichées (fils, messages, projets, agents, appareils, limites, modèles).
const DB = "cbr-cache", ST = "kv", MAX = 400;
const mem = new Map(); let dbp = null, warmed = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((ok) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(ST);
      r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); r.onblocked = () => ok(null);
    } catch { ok(null); }
  });
  return dbp;
}
const tx = async (mode, fn) => { const d = await db(); if (!d) return null; return new Promise((ok) => { try { const t = d.transaction(ST, mode); const r = fn(t.objectStore(ST)); t.oncomplete = () => ok(r && r.result); t.onerror = () => ok(null); } catch { ok(null); } }); };
/** Charge tout le cache en mémoire une fois (lecture instantanée ensuite). */
export function warm() {
  if (warmed) return warmed;
  warmed = (async () => {
    const d = await db(); if (!d) return;
    await new Promise((ok) => { try { const t = d.transaction(ST, "readonly"); const c = t.objectStore(ST).openCursor();
      c.onsuccess = () => { const cur = c.result; if (cur) { if (!mem.has(cur.key)) mem.set(cur.key, cur.value); cur.continue(); } };
      t.oncomplete = ok; t.onerror = ok; } catch { ok(); } });
  })();
  return warmed;
}
export async function get(key) { if (mem.has(key)) return mem.get(key); await warm(); return mem.get(key) || null; }
export function put(key, data, etag) {
  const v = { data, etag: etag || null, t: Date.now() }; mem.set(key, v);
  tx("readwrite", (s) => s.put(v, key));
  if (mem.size > MAX) prune();
  return v;
}
export function touch(key) { const v = mem.get(key); if (v) { v.t = Date.now(); tx("readwrite", (s) => s.put(v, key)); } }
function prune() {
  const old = [...mem.entries()].sort((a, b) => a[1].t - b[1].t).slice(0, mem.size - MAX + 50);
  for (const [k] of old) { mem.delete(k); tx("readwrite", (s) => s.delete(k)); }
}
export async function clear() { mem.clear(); await tx("readwrite", (s) => s.clear()); }
export const size = () => mem.size;

// Indicateur discret de rafraîchissement (fine barre sous la barre du haut)
let busy = 0;
export function syncing(d) { busy = Math.max(0, busy + d); document.documentElement.toggleAttribute("data-sync", busy > 0); }
