// Épingles, archives, sections, « non lue » et style de réponse des conversations (2.24) : gardés par le PC qui sert l'app,
// pour que le téléphone et les PC voient la même chose. Les anciennes épingles de cet appareil sont reprises une fois.
import { api } from "./api.js";
import { settings, setSetting } from "./ui.js";

let cache = null;

async function migrate() {
  const pinned = settings.pinned || [], archived = settings.archived || [];
  if (!pinned.length && !archived.length) return;
  if (pinned.length) await api.hub.setFlags(pinned.slice(0, 200), { pinned: true });
  if (archived.length) await api.hub.setFlags(archived.slice(0, 200), { archived: true });
  setSetting("pinned", []); setSetting("archived", []);
}

export async function loadFlags() {
  if (api.mode !== "live") {
    cache = { flags: Object.fromEntries([...(settings.pinned || []).map((i) => [i, { pinned: true }]), ...(settings.archived || []).map((i) => [i, { archived: true }])]), sections: [] };
    return cache;
  }
  try { await migrate(); cache = await api.hub.flags(); } catch { cache = cache || { flags: {}, sections: [] }; }
  return cache;
}

export const flagsOf = (id) => (cache && cache.flags[id]) || {};

/** Met à jour la copie en mémoire d'une conversation, sans attendre le PC (réglages propres à la conversation, 2.29). */
export function patchFlags(id, f) {
  cache = cache || { flags: {}, sections: [] };
  cache.flags[id] = { ...(cache.flags[id] || {}), ...f };
}

export async function setFlags(id, f) {
  if (api.mode !== "live") {
    for (const [k, key] of [["pinned", "pinned"], ["archived", "archived"]]) {
      if (!(k in f)) continue;
      const s = new Set(settings[key]); f[k] ? s.add(id) : s.delete(id); setSetting(key, [...s]);
    }
  } else await api.hub.setFlags([id], f);
  await loadFlags();
}
