// Réglages propres à chaque conversation (2.29) : modèle ou Auto, mode renforcé, effort de réflexion.
// Le PC les garde avec les autres drapeaux de la conversation (le téléphone et les PC voient la même chose) ;
// une copie reste sur l'appareil pour l'affichage immédiat et le hors-ligne.
// Réglages › Modèle et effort ne règle plus que le point de départ : une conversation neuve, ou sans réglage retenu.
import { api } from "./api.js";
import { settings, setSetting } from "./ui.js";
import { state, set } from "./state.js";
import { flagsOf, patchFlags } from "./convflags.js";

const LKEY = "cbr.convprefs";
const EFFORTS = ["", "low", "medium", "high", "xhigh", "max"], BOOSTS = ["", "ultracode", "profond"];
const MAX_LOCAL = 400;

/** Valeurs connues seulement. */
export function clean(p) {
  const o = {};
  if (p && typeof p.model === "string" && /^(auto|[a-z][\w.-]{1,59}(\[\w{1,12}\])?)$/.test(p.model)) o.model = p.model;
  if (p && EFFORTS.includes(p.effort)) o.effort = p.effort;
  if (p && BOOSTS.includes(p.boost)) o.boost = p.boost;
  if (p && Number.isFinite(p.at) && p.at > 0) o.at = Math.floor(p.at);
  return o;
}

/** Une version précise choisie AVANT la sortie de sa remplaçante suit la nouvelle (comme Claude Code) ; choisie après, elle reste. */
export function follow(model, at = 0) {
  const moves = state.catalog?.moves || {};
  for (let i = 0; i < 6 && moves[model] && at < moves[model].at; i++) model = moves[model].to;
  return model;
}
const MOVED = "cbr.modelmoves";
/** Même règle pour le point de départ (Réglages), une seule fois par remplacement : y revenir ensuite est un choix. Rend l'ancien identifiant s'il a changé. */
export function followDefault() {
  let seen = {}; try { seen = JSON.parse(localStorage.getItem(MOVED)) || {}; } catch { /* rien */ }
  const was = settings.model, moves = state.catalog?.moves || {}; let now = was;
  for (let i = 0; i < 6 && moves[now] && !(seen[now] >= moves[now].at); i++) now = moves[now].to;
  for (const k in moves) seen[k] = moves[k].at;
  try { localStorage.setItem(MOVED, JSON.stringify(seen)); } catch { /* quota */ }
  if (now === was) return null;
  setSetting("model", now); return was;
}

let syncAt = 0, syncing = null;
/** Relit la liste des modèles sur le PC (2.33.3) : à l'ouverture du sélecteur, au retour dans l'app et toutes les heures.
 *  Avant, l'app restait sur la copie gardée jusqu'à l'ouverture suivante. maxAge : ne rien faire si elle vient d'être lue. Rend vrai si elle a changé. */
export function syncModels(maxAge = 0) {
  if (syncing) return syncing;
  if (Date.now() - syncAt < maxAge) return Promise.resolve(false);
  syncing = api.catalog().then((c) => {
    syncAt = Date.now();
    if (!c?.models || JSON.stringify(c) === JSON.stringify(state.catalog)) return false;
    set({ catalog: c }); return true;
  }).catch(() => false).finally(() => { syncing = null; });   // hors ligne : la dernière liste connue reste
  return syncing;
}

/** Point de départ : ce qui est réglé dans Réglages › Modèle et effort. */
export const defaults = () => ({ model: settings.model || "auto", effort: settings.effort || "", boost: settings.boost || "" });

const local = () => { try { return JSON.parse(localStorage.getItem(LKEY)) || {}; } catch { return {}; } };
const keepLocal = (sid, p) => {
  try {
    const all = local(); delete all[sid]; all[sid] = p;   // le plus récemment réglé en dernier
    for (const k of Object.keys(all).slice(0, Math.max(0, Object.keys(all).length - MAX_LOCAL))) delete all[k];
    localStorage.setItem(LKEY, JSON.stringify(all));
  } catch { /* quota : tant pis, le PC l'a */ }
};

/** Réglages retenus pour cette conversation (complets, avec le point de départ pour ce qui manque), ou null si elle n'en a pas. */
export function saved(sid) {
  if (!sid) return null;
  const p = clean(flagsOf(sid).prefs), q = clean(local()[sid]);
  const got = !Object.keys(p).length ? q : !Object.keys(q).length ? p : (q.at || 0) > (p.at || 0) ? q : p;   // le plus récent des deux
  if (!Object.keys(got).length) return null;
  const { at, ...rest } = { ...defaults(), ...got };
  if (got.model) rest.model = follow(got.model, got.at || 0);
  return rest;
}

export const same = (a, b) => ["model", "effort", "boost"].every((k) => (a?.[k] || "") === (b?.[k] || ""));

/** Retient les réglages de cette conversation (rien n'est écrit s'ils n'ont pas changé). */
export function remember(sid, prefs) {
  if (!sid) return;
  const p = { model: prefs.model || "auto", effort: prefs.effort || "", boost: prefs.boost || "" };
  const cur = saved(sid);
  if (cur && same(cur, p)) return;
  p.at = Date.now();
  keepLocal(sid, p); patchFlags(sid, { prefs: p });
  api.hub.setFlags([sid], { prefs: p }).catch(() => { /* démo ou hors ligne : la copie de l'appareil suffit */ });
}
