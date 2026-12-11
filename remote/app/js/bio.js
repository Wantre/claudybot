// Déverrouillage par empreinte (application Android 1.10 et plus). La clé privée ne quitte jamais le téléphone.
import { api } from "./api.js";

const N = () => window.CBNative || null;
const KEY = "cbr.bio";   // identifiant de la clé enregistrée sur le PC
export const bioState = () => { try { return N()?.bioState ? N().bioState() : "unsupported"; } catch { return "unsupported"; } };
export const bioId = () => localStorage.getItem(KEY);
export const bioOn = () => bioState() === "ready" && !!bioId();

const waiting = new Map();
window.__cbBio = (r) => {
  const w = waiting.get(r.id);
  if (!w) return;
  waiting.delete(r.id); clearTimeout(w.timer);
  r.error ? w.reject(new Error(r.error)) : w.resolve(r.signature);
};
const sign = (challenge) => new Promise((resolve, reject) => {
  const id = Math.random().toString(36).slice(2, 10);
  waiting.set(id, { resolve, reject, timer: setTimeout(() => { waiting.delete(id); reject(new Error("empreinte non confirmée")); }, 55000) });
  N().bioSign(id, challenge);
});

export async function bioEnable(pin) {
  const key = N().bioCreate();
  if (!key) throw new Error("Le téléphone a refusé de créer la clé : une empreinte doit être enregistrée dans Android.");
  const rec = await api.sys.bioEnroll(key, "Téléphone", pin);
  localStorage.setItem(KEY, rec.id);
  return rec;
}

// 2.28 : preuve par empreinte à envoyer avec une demande (ouvrir une entrée du coffre), sans rouvrir de session
export async function bioProof() {
  const { challenge } = await api.sys.bioChallenge(bioId());
  return { id: bioId(), challenge, signature: await sign(challenge) };
}

export async function bioUnlock() {
  let challenge;
  try { ({ challenge } = await api.sys.bioChallenge(bioId())); }
  catch (e) { if (e.status === 404) localStorage.removeItem(KEY); throw e; }   // retirée ailleurs (PIN changé)
  await api.sys.bioUnlock(bioId(), challenge, await sign(challenge));
}

export async function bioDisable() {
  if (bioId()) await api.sys.bioRevoke(bioId()).catch(() => {});
  localStorage.removeItem(KEY);
  try { N().bioForget(); } catch { /* ancienne application */ }
}
