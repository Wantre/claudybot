// 2.30 : ouvrir une conversation ou un tour qui vit sur un autre PC bascule tout seul sur ce PC.
// Avant, seule la liste des conversations le faisait : agents, tours en cours, notifications et liens restaient sur le mauvais appareil.
import { api, cfg, saveCfg } from "./api.js";
import { state } from "./state.js";
import { toast } from "./ui.js";

export const activePc = () => cfg.pc || state.me?.pc || "";

/** Passe sur ce PC (s'il existe et n'est pas déjà actif). Rend vrai si on a changé. */
export function switchPc(pc, { quiet = false } = {}) {
  if (!pc || pc === activePc()) return false;
  if (state.pcs.length && !state.pcs.some((p) => p.name === pc)) return false;   // PC inconnu de ce téléphone
  saveCfg({ pc });
  if (!quiet) toast(`Sur ${pc}`);
  return true;
}

/** À partir de la réponse de /api/where : le PC où il faut aller, ou null si l'on est déjà au bon endroit.
 *  On reste où l'on est quand la conversation y est et que rien ne tourne ailleurs ; sinon on va là où elle tourne, puis là où elle est la plus récente. */
export function pickPc(w, cur) {
  const list = (w && w.pcs) || [];
  if (!w || !w.best || list.length < 2) return null;
  const me = list.find((x) => x.pc === cur);
  const elsewhere = list.some((x) => x.running && x.pc !== cur);
  if (me && (me.has || me.running) && !(elsewhere && !me.running)) return null;
  return w.best !== cur ? w.best : null;
}

const seen = new Map();   // conversation -> dernier contrôle (évite de redemander à chaque aller-retour)
/** À appeler à l'ouverture d'une conversation, avant de la lire. Ne bloque jamais : au pire 3 s, et sans erreur.
 *  Marche aussi à froid (lien d'une notification) : la liste des PC n'est pas forcément chargée, le serveur répond lui-même. */
export async function ensurePc(sid) {
  if (!sid || (state.pcs || []).length === 1) return false;
  const hit = seen.get(sid);
  if (hit && Date.now() - hit.at < 20000 && hit.pc === activePc()) return false;
  let w;
  try { w = await api.where(sid); } catch { return false; }
  if (!w || (w.pcs || []).length < 2) return false;
  const to = pickPc(w, activePc());
  seen.set(sid, { at: Date.now(), pc: to || activePc() });
  return to ? switchPc(to) : false;
}

/** Un lien qui sait sur quel PC il mène (data-goto-pc) y fait basculer avant d'ouvrir. */
export function watchPcLinks() {
  document.addEventListener("click", (e) => {
    const a = e.target.closest ? e.target.closest("a[data-goto-pc]") : null;
    if (a) switchPc(a.dataset.gotoPc);
  }, true);
}
