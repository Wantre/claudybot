// File d'envoi hors ligne (2.20) : un message écrit sans réseau part tout seul au retour. Chaque envoi porte un identifiant :
// le PC ne lance jamais deux fois le même, même si seule sa réponse s'était perdue.
import { api } from "./api.js";
import { toast } from "./ui.js";
import { saveDraft, loadDraft, dropDraft } from "./drafts.js";

const KEY = "cbr.outbox";
export const newCid = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
export const pending = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
const store = (l) => { localStorage.setItem(KEY, JSON.stringify(l.slice(-20))); dispatchEvent(new CustomEvent("cb-outbox")); arm(); };
const boxKey = (cid) => "outbox:" + cid;   // 2.31 : les pièces jointes attendent aussi, sur le téléphone (IndexedDB)
const b64 = (f) => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => ko(r.error); r.readAsDataURL(f); });
export function queueSend(body, pc, label, files = []) {
  if (files.length) saveDraft(boxKey(body.cid), { text: " ", files });
  store([...pending().filter((x) => x.body.cid !== body.cid), { body, pc, label, files: files.length, at: Date.now() }]);
}
export function unqueue(cid) { if (pending().some((x) => x.body.cid === cid && x.files)) dropDraft(boxKey(cid)); store(pending().filter((x) => x.body.cid !== cid)); }
/** Envoie d'abord les fichiers gardés sur le téléphone, puis rend le message prêt à partir. */
async function withFiles(it) {
  if (!it.files) return it.body;
  const d = await loadDraft(boxKey(it.body.cid));
  if (!d || d.files.length < it.files) throw new Error("les pièces jointes ne sont plus sur le téléphone");
  const ids = [];
  for (const f of d.files) { const r = await api.upload(f.name, await b64(f.file), it.pc); if (!r?.id) throw new Error(`${f.name} : refusé par le serveur`); ids.push(r.id); }
  return { ...it.body, attachments: [...(it.body.attachments || []), ...ids] };
}

let busy = false, timer = 0;
export async function flush() {
  if (busy || !pending().length || api.mode !== "live" || !navigator.onLine) return arm();
  busy = true;
  for (const it of pending()) {
    try {
      const r = await api.chat(await withFiles(it), it.pc);
      unqueue(it.body.cid);
      dispatchEvent(new CustomEvent("cb-outbox-sent", { detail: { cid: it.body.cid, run: r.run, queued: !!r.queued } }));
      toast(r.queued ? `Quota atteint, message gardé par le PC : ${it.label}` : `Message envoyé : ${it.label}`);
    } catch (e) {
      if (e.status === 0 || e.status === 401) break;   // toujours hors ligne, ou PIN à saisir : on garde
      unqueue(it.body.cid);
      toast(`Message non envoyé (${e.message}) : ${it.label}`, { kind: "err", ms: 9000 });
    }
  }
  busy = false; arm();
}
function arm() { clearTimeout(timer); if (pending().length) timer = setTimeout(flush, 15000); }
addEventListener("online", () => setTimeout(flush, 1200));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") flush(); });
