// File d'envoi hors ligne (2.20) : un message écrit sans réseau part tout seul au retour. Chaque envoi porte un identifiant :
// le PC ne lance jamais deux fois le même, même si seule sa réponse s'était perdue.
import { api } from "./api.js";
import { toast } from "./ui.js";

const KEY = "cbr.outbox";
export const newCid = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
export const pending = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
const store = (l) => { localStorage.setItem(KEY, JSON.stringify(l.slice(-20))); dispatchEvent(new CustomEvent("cb-outbox")); arm(); };
export function queueSend(body, pc, label) { store([...pending().filter((x) => x.body.cid !== body.cid), { body, pc, label, at: Date.now() }]); }
export function unqueue(cid) { store(pending().filter((x) => x.body.cid !== cid)); }

let busy = false, timer = 0;
export async function flush() {
  if (busy || !pending().length || api.mode !== "live" || !navigator.onLine) return arm();
  busy = true;
  for (const it of pending()) {
    try {
      const r = await api.chat(it.body, it.pc);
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
