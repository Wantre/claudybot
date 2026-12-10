// Position du téléphone, partagée par Monsieur pour un message (trajets, « près de moi »…).
// Dans l'APK : pont natif (l'adresse http du tailnet n'a pas accès à navigator.geolocation). Ailleurs : le navigateur, en https seulement.
const wait = new Map();
window.__cbLoc = (o) => { const f = o && wait.get(o.id); if (f) { wait.delete(o.id); f(o); } };

const native = () => !!(window.CBNative && typeof window.CBNative.location === "function");
export const canLocate = () => native() || (!!navigator.geolocation && window.isSecureContext);

/** Phrases qui appellent la position : le compositeur propose alors de la partager. */
export const WANTS_LOC = /(ma position|o[uù] je suis|\bici\b|pr[eè]s de (moi|chez moi)|autour de moi|depuis chez moi|depuis ma position|depuis ici|[àa] proximit[ée]|le plus proche|la plus proche|les plus proches|dans le coin|\bitin[ée]raire\b|\btrajet\b)/i;

export function locate(timeout = 15000) {
  return new Promise((ok, ko) => {
    if (native()) {
      const id = "l" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const t = setTimeout(() => { wait.delete(id); ko(new Error("Position introuvable : GPS lent ou désactivé.")); }, timeout);
      wait.set(id, (o) => { clearTimeout(t); if (o.error) ko(new Error(o.error)); else ok({ lat: +o.lat, lon: +o.lon, acc: +o.acc || 0 }); });
      try { window.CBNative.location(id); } catch (e) { clearTimeout(t); wait.delete(id); ko(e); }
      return;
    }
    if (!navigator.geolocation || !window.isSecureContext) { ko(new Error("Position indisponible ici : utilisez l'app Android.")); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy || 0 }),
      (e) => ko(new Error(e.code === 1 ? "Accès à la position refusé." : "Position introuvable.")),
      { enableHighAccuracy: true, timeout, maximumAge: 60000 });
  });
}
