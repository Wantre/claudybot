// Brouillons par conversation : le texte et les pièces jointes restent quand on quitte le fil (ou que l'app est fermée).
// Gardés sur le téléphone (IndexedDB, 7 jours), jamais envoyés au PC tant que Monsieur n'appuie pas sur Envoyer.
const NAME = "cb-drafts", STORE = "d", TTL = 7 * 864e5;
const mem = new Map();   // relecture immédiate, et repli si IndexedDB est indisponible (navigation privée)
let opening = null;
const db = () => (opening ||= new Promise((ok) => {
  try {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
  } catch { ok(null); }
}));
async function run(mode, fn) {
  const d = await db(); if (!d) return undefined;
  return new Promise((ok) => {
    try {
      const t = d.transaction(STORE, mode), r = fn(t.objectStore(STORE));
      t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => ok(undefined);
    } catch { ok(undefined); }
  });
}
export function dropDraft(key) { mem.delete(key); return run("readwrite", (s) => s.delete(key)); }
export function saveDraft(key, { text = "", files = [] }) {
  if (!text.trim() && !files.length) return dropDraft(key);   // clés « outbox:… » : fichiers d'un message parti sans réseau (outbox.js)
  const v = { text, files: files.map(({ name, size, kind, text: t, file }) => ({ name, size, kind, text: t, file })), ts: Date.now() };
  mem.set(key, v);
  return run("readwrite", (s) => s.put(v, key));
}
export async function loadDraft(key) {
  const v = mem.get(key) || (await run("readonly", (s) => s.get(key)));
  if (!v) return null;
  if (Date.now() - v.ts > TTL) { dropDraft(key); return null; }
  return v;
}
