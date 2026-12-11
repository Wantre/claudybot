// Le copilote partout (2.27) : sortir de ClaudyBot avec la barre d'appel, et le démarrer d'ailleurs
// (tuile ou raccourci Android, Ctrl+Alt+C sous Windows). Les autorisations d'Android se cochent ici.
import { $, el, haptic, sheet } from "./ui.js";
import { icon } from "./icons.js";
import { onHost, hostLeave, hostFront, pcHost } from "./screen.js";
import { api } from "./api.js";
import { state } from "./state.js";

const N = () => window.CBNative || null;
const KEY = "cb.copilot";
const prefs = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch { return {}; } };
const keep = (patch) => { try { localStorage.setItem(KEY, JSON.stringify({ ...prefs(), ...patch })); } catch { /* quota */ } };

/** Montrer l'écran à chaque phrase quand on est dehors (réglable). */
export const showsScreen = () => prefs().screen !== false;
/** Peut-on continuer hors de l'application sur cet appareil ? */
export const canGoOut = () => !!(pcHost() && window.__cbHostVersion >= 227) || typeof N()?.leave === "function";

function read() {
  if (typeof N()?.copilotState === "function") {
    try { return JSON.parse(N().copilotState()); } catch { /* application plus ancienne */ }
  }
  return { pc: true, mic: true, overlay: true, screen: "ready" };
}

const row = (ok, title, sub, act, label) => `<li data-ok="${ok}"><span class="co-mark" aria-hidden="true">${ok ? icon("check") : ""}</span>
  <span class="co-main"><b>${title}</b><small>${sub}</small></span>${ok || !act ? "" : `<button type="button" class="btn small" data-act="${act}">${label}</button>`}</li>`;

function rows(s) {
  return [
    row(s.mic, "Micro", s.mic ? "Autorisé." : "Pour vous entendre.", "mic", "Autoriser"),
    row(s.overlay, "Barre par-dessus les applications", s.overlay ? "Elle vous suit partout." : "Sans elle, il n'y a que la notification.", "overlay", "Autoriser"),
    row(s.screen === "ready", "Voir votre écran", s.screen === "ready" ? "Captures et aide sur ce que vous regardez." : s.screen === "none" ? "Demande Android 11 ou plus récent." : "Activez « ClaudyBot Copilote » dans l'accessibilité.",
      s.screen === "off" ? "screen" : "", "Activer"),
    typeof N()?.addTile === "function" ? row(!!s.tile, "Tuile « Copilote »", s.tile ? "Dans les réglages rapides." : "Pour le démarrer depuis n'importe où.", "tile", "Ajouter") : "",
  ].join("");
}

/** La feuille des autorisations. Rend true si l'on sort, false si elle est refermée. */
export function copilotSheet({ label = "Sortir de ClaudyBot", onOpen, onClose } = {}) {
  return new Promise((done) => {
    const body = el(`<div class="co">
      <ul class="co-list"></ul>
      <label class="co-screen"><input type="checkbox" ${showsScreen() ? "checked" : ""}> <span>Montrer mon écran à chaque phrase</span></label>
      <button type="button" class="btn primary block" data-a="go">${label}</button>
      <p class="note">Si Android affiche « paramètre restreint » : Réglages, Applications, ClaudyBot, menu en haut à droite, « Autoriser les paramètres restreints ».</p></div>`);
    let last = "", gone = false, timer = 0;
    const paint = () => {
      const s = read(), text = JSON.stringify(s);
      if (text === last) return;
      last = text;
      $(".co-list", body).innerHTML = rows(s);
    };
    onOpen?.();
    const sh = sheet({ title: "Copilote partout", sub: "Parlez, notez et capturez depuis un site, un jeu ou un autre projet.", body, cls: "over-call",
      onClose: () => { clearInterval(timer); onClose?.(); done(gone); } });
    $(".note", body).hidden = !!read().pc;
    paint(); timer = setInterval(paint, 800);   // les réglages d'Android se changent ailleurs : on relit
    body.onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      haptic(8);
      const n = N();
      if (b.dataset.act === "mic") n?.askMic?.();
      if (b.dataset.act === "overlay") n?.openOverlaySettings?.();
      if (b.dataset.act === "screen") n?.openAccessibility?.();
      if (b.dataset.act === "tile") n?.addTile?.();
      if (b.dataset.a === "go") { gone = true; keep({ seen: true }); sh.close(); }
    };
    $("input", body).onchange = (e) => keep({ screen: e.target.checked });
  });
}

/** Windows : la question du micro doit être vue avant de réduire la fenêtre. */
async function micReady() {
  if (!pcHost() || !navigator.mediaDevices?.getUserMedia) return;
  try { if ((await navigator.permissions.query({ name: "microphone" })).state === "granted") return; } catch { /* inconnu : on demande */ }
  hostFront();
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((x) => x.stop()); } catch { /* refusé : l'appel le dira */ }
}

/** Sortir : tout droit quand tout est prêt, sinon par la feuille. onGo est appelé juste avant de partir. */
export async function goOut({ onGo, onOpen, onClose } = {}) {
  const s = read();
  const ready = s.pc || (s.mic && s.overlay && prefs().seen);
  if (!ready && !(await copilotSheet({ onOpen, onClose }))) return false;
  await onGo?.();
  await micReady();
  hostLeave();
  return true;
}

// ------------------------------------------------------------------ démarrage depuis l'extérieur
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const locked = () => !!document.querySelector(".lock") || (api.mode === "live" && !state.me?.authed);

export async function startCopilot(mode = "copilot") {
  if (locked()) hostFront();   // le PIN d'abord
  for (let i = 0; i < 240 && locked(); i++) await wait(500);
  if (locked()) return;
  const call = (await import("./call.js")).activeCall();
  if (call) { call.out(mode); return; }
  const here = location.hash.match(/^#\/chat\/([^?]+)/)?.[1];
  let sid = here && here !== "new" ? decodeURIComponent(here) : "";
  if (!sid) { try { sid = localStorage.getItem("cb.last.chat") || ""; } catch { sid = ""; } }
  if (!sid) { try { sid = (await api.sessions({ limit: 1 }))[0]?.id || ""; } catch { sid = ""; } }
  location.hash = `#/chat/${sid ? encodeURIComponent(sid) : "new"}?appel=1&dehors=${mode === "note" ? "note" : "1"}&t=${Date.now()}`;
}

const asked = () => { try { return N()?.takeStart?.() || ""; } catch { return ""; } };
/** À brancher une fois au démarrage de l'application. */
export function listenStarts() {
  onHost((m) => { if (m.t !== "start") return; const mode = asked() || m.mode; if (mode) startCopilot(mode); });
  const first = asked();
  if (first) startCopilot(first);
}
