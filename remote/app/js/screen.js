// L'écran de l'appareil (2.26) : une capture, ou un partage pendant l'appel, selon l'appareil.
// Logiciel Windows (capture native), application Android (service d'accessibilité), navigateur d'ordinateur (partage d'écran).
// C'est aussi le fil entre l'appel et la barre flottante hors de l'application.
import { el, toast } from "./ui.js";

const N = () => window.CBNative || null;
export const pcHost = () => (window.__cbHostVersion >= 226 && window.chrome?.webview) || null;

const waiting = new Map(), listeners = new Set();
let seq = 0;
export function onHost(fn) { listeners.add(fn); return () => listeners.delete(fn); }
// appelé par le logiciel Windows et l'application Android : réponse à une capture, ou bouton de la barre flottante
window.__cbHost = (m) => {
  if (!m) return;
  if (m.t === "shot") { const w = waiting.get(m.id); waiting.delete(m.id); w?.(m); return; }
  listeners.forEach((f) => f(m));
};
const blobOf = (b64, mime) => { const bin = atob(b64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: mime }); };
const ask = (send) => new Promise((ok, ko) => {
  const id = `s${++seq}-${Date.now()}`;
  const to = setTimeout(() => { waiting.delete(id); ko(new Error("La capture n'a pas répondu.")); }, 12000);
  waiting.set(id, (m) => {
    clearTimeout(to);
    if (m.skip) { ok(null); return; }   // rien à montrer (ClaudyBot est à l'écran)
    if (!m.data) { ko(new Error(m.error || "Capture impossible.")); return; }
    if (m.masked) toast("Une fenêtre sensible a été noircie sur la capture.");
    ok(blobOf(m.data, m.mime || "image/png"));
  });
  try { send(id); } catch (e) { clearTimeout(to); waiting.delete(id); ko(e); }
});

/** Ce que cet appareil permet : pc, android, android-off (à activer), web, old (application à mettre à jour), none. */
export function screenState() {
  if (pcHost()) return "pc";
  const n = N();
  if (n) {
    if (typeof n.screenState !== "function") return "old";
    const s = n.screenState();
    return s === "ready" ? "android" : s === "off" ? "android-off" : "none";
  }
  if (navigator.mediaDevices?.getDisplayMedia && !/Android|iPhone|iPad/i.test(navigator.userAgent)) return "web";
  return "none";
}

/** Ouvre un partage : { kind, frame() → Blob, stop() }. onStop : le partage a été arrêté hors de l'application. */
export async function shareScreen(onStop) {
  const k = screenState();
  if (k === "pc") return { kind: k, frame: (explicit) => ask((id) => { if (explicit) pcHost().postMessage("mark"); pcHost().postMessage("shot:" + id); }), stop() {} };   // explicit : on retient d'où l'on vient
  if (k === "android") return { kind: k, frame: (explicit) => ask((id) => N().screenshot(id, !!explicit)), stop() {} };   // explicit : on peut quitter ClaudyBot le temps de la photo
  if (k === "web") {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
    const video = document.createElement("video"); video.muted = true; video.playsInline = true; video.srcObject = stream;
    await video.play();
    stream.getVideoTracks()[0].addEventListener("ended", () => onStop?.());
    const frame = async () => {
      for (let i = 0; i < 40 && !video.videoWidth; i++) await new Promise((r) => setTimeout(r, 50));
      const f = Math.min(1, 2000 / Math.max(video.videoWidth, video.videoHeight)), c = document.createElement("canvas");
      c.width = Math.round(video.videoWidth * f); c.height = Math.round(video.videoHeight * f);
      c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
      return new Promise((ok, ko) => c.toBlob((b) => (b ? ok(b) : ko(new Error("Capture impossible."))), "image/jpeg", 0.85));
    };
    return { kind: k, frame, stop() { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; } };
  }
  if (k === "android-off") throw Object.assign(new Error("Activez « ClaudyBot Copilote » dans les réglages d'accessibilité d'Android."), { settings: true });
  if (k === "old") throw new Error("Mettez à jour l'application Android (1.13.0) pour partager l'écran.");
  throw new Error("Cet appareil ne permet pas de partager l'écran.");
}

/** Une seule capture (par le partage en cours s'il y en a un). */
export async function grabOnce(current) {
  if (current) return current.frame(true);
  const s = await shareScreen();
  try {
    if (s.kind === "web") await new Promise((r) => setTimeout(r, 350));   // la fenêtre de choix se referme
    return await s.frame(true);
  } finally { s.stop(); }
}

/** Sans capture possible : choisir une image déjà faite. */
export function pickImage() {
  return new Promise((ok) => {
    const i = el(`<input type="file" accept="image/*" hidden>`);
    document.body.append(i);
    const done = (f) => { i.remove(); ok(f || null); };
    i.onchange = () => done(i.files[0]);
    i.addEventListener("cancel", () => done(null));
    i.click();
  });
}

/** L'état de l'appel, pour la barre flottante (Windows et Android). { on:false } la ferme. */
export function hostBar(state) {
  const text = JSON.stringify(state);
  try { pcHost()?.postMessage("call:" + text); } catch { /* logiciel plus ancien */ }
  try { N()?.callBar?.(text); } catch { /* application plus ancienne */ }
}

let lastLevel = 0;
/** Le niveau du micro, pour l'animation de la barre Windows (8 fois par seconde au plus). */
export function hostLevel(v) {
  const h = pcHost(), now = performance.now();
  if (h && now - lastLevel > 120) { lastLevel = now; h.postMessage("lvl:" + (+v || 0).toFixed(2)); }
}
/** Ramène ClaudyBot devant : l'éditeur de capture s'y ouvre. */
export function hostFront() {
  try { pcHost()?.postMessage("front"); } catch { /* logiciel plus ancien */ }
  try { N()?.toFront?.(); } catch { /* application plus ancienne */ }
}
/** Quitte ClaudyBot en laissant la barre : Android passe derrière, la fenêtre Windows se réduit (2.27). */
export function hostLeave() {
  try { pcHost()?.postMessage("leave"); } catch { /* logiciel plus ancien */ }
  try { N()?.leave?.(); } catch { /* application plus ancienne */ }
}
/** Après l'éditeur : retourne au site, au jeu ou au programme d'où venait la capture. */
export function hostReturn() {
  try { pcHost()?.postMessage("back"); } catch { /* logiciel plus ancien */ }
  try { N()?.goBack?.(); } catch { /* application plus ancienne */ }
}
