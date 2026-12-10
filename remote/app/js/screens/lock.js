// Écran de verrouillage PIN (POST /api/login). Verrouillage auto après inactivité en arrière-plan.
import { api } from "../api.js";
import { state, set } from "../state.js";
import { $, $$, el, settings, haptic, reduced } from "../ui.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";
import { bioOn, bioUnlock } from "../bio.js";

let lastActive = Date.now(), locked = false;
export const markActive = () => { lastActive = Date.now(); };
export function maybeAutoLock() {
  const mins = +settings.autoLock || 0;
  if (!locked && mins > 0 && Date.now() - lastActive > mins * 60000 && state.me?.pin_set !== false) showLock({});
  lastActive = Date.now();
}

export function showLock({ initial = false } = {}) {
  if (locked) return Promise.resolve();
  locked = true;
  return new Promise((resolve) => {
    let pin = "", busy = false, first = null;
    const create = api.mode === "live" && state.me?.pin_set === false;   // aucun PIN sur ce serveur : on le crée ici (une seule fois)
    const L = el(`<div class="lock" role="dialog" aria-modal="true" aria-labelledby="lock-t">
      <div class="lock-art" aria-hidden="true"><span class="geo g1"></span><span class="geo g2"></span>${mascotSVG({ size: 92, cls: "idle" })}</div>
      <h1 id="lock-t" class="display">${create ? "Créez votre <em>PIN.</em>" : initial ? "Bonjour, <em>Monsieur.</em>" : "Verrouillé"}</h1>
      <p class="lock-sub">${create ? "Choisissez 6 chiffres ou plus. Il protège l'accès à vos conversations depuis ce téléphone." : "Saisissez votre code PIN"}</p>
      <div class="pin-dots" aria-hidden="true"></div>
      <p class="sr-only" id="pin-live" aria-live="polite"></p>
      <p class="lock-err" role="alert"></p>
      <div class="keypad" role="group" aria-label="Clavier numérique">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" class="key" data-k="${n}">${n}</button>`).join("")}
        <button type="button" class="key fn" data-k="del" aria-label="Effacer">${icon("back")}</button>
        <button type="button" class="key" data-k="0">0</button>
        <button type="button" class="key fn ok" data-k="ok" aria-label="Valider" disabled>${icon("check")}</button>
      </div>
      ${!create && api.mode === "live" && bioOn() ? `<button type="button" class="btn ghost lock-bio" data-bio>${icon("shield")}Empreinte</button>` : ""}
      <p class="lock-foot">${icon("shield")}<span>Accès réservé à votre tailnet · ${api.mode === "demo" ? "démo : 6 chiffres quelconques" : "6 chiffres ou plus"}${create ? " · une seule fois" : ""}</span></p></div>`);
    document.body.append(L); $("#app").setAttribute("inert", "");
    requestAnimationFrame(() => L.classList.add("in"));
    const dots = $(".pin-dots", L), err = $(".lock-err", L), ok = $("[data-k=ok]", L);
    const draw = () => {
      dots.innerHTML = Array.from({ length: Math.max(6, pin.length) }, (_, i) => `<i class="${i < pin.length ? "f" : ""}"></i>`).join("");
      ok.disabled = pin.length < 6; $("#pin-live", L).textContent = `${pin.length} chiffre${pin.length > 1 ? "s" : ""} saisi${pin.length > 1 ? "s" : ""}`;
    };
    const opened = async () => {
      haptic(14);
      if (api.mode === "live") { try { const me = await api.a.me_(); set({ me }); } catch { /* ignore */ } }
      else set({ me: { ...state.me, authed: true } });
      L.classList.add("ok"); setTimeout(() => { L.classList.remove("in"); setTimeout(() => { L.remove(); $("#app").removeAttribute("inert"); locked = false; resolve(); }, reduced() ? 0 : 320); }, 260);
    };
    const finger = async () => {
      if (busy) return;
      busy = true; err.textContent = "";
      try { await bioUnlock(); await opened(); }
      catch (e) { err.textContent = /annul|cancel/i.test(e.message) ? "" : e.message; }
      finally { busy = false; }
    };
    const submit = async () => {
      if (busy || pin.length < 6) return;
      if (create && first === null) { first = pin; pin = ""; $(".lock-sub", L).textContent = "Confirmez votre PIN."; $("#lock-t", L).innerHTML = "Confirmez <em>le PIN.</em>"; haptic(8); draw(); return; }
      if (create && pin !== first) { first = null; pin = ""; err.textContent = "Les deux PIN diffèrent, recommencez."; $(".lock-sub", L).textContent = "Choisissez 6 chiffres ou plus."; $("#lock-t", L).innerHTML = "Créez votre <em>PIN.</em>"; haptic([30, 50, 30]); draw(); return; }
      busy = true; L.classList.add("busy");
      try {
        if (create) await api.setupPin(pin); else await api.login(pin);
        await opened();
      } catch (e) {
        haptic([30, 50, 30]); err.textContent = e.message || "PIN incorrect"; pin = ""; draw();
        L.classList.remove("shake"); void L.offsetWidth; L.classList.add("shake");
      } finally { busy = false; L.classList.remove("busy"); }
    };
    const press = (k) => {
      if (k === "del") pin = pin.slice(0, -1); else if (k === "ok") return submit(); else if (pin.length < 12) { pin += k; err.textContent = ""; }
      haptic(4); draw();
    };
    $$(".key", L).forEach((b) => b.onclick = () => press(b.dataset.k));
    L.addEventListener("keydown", (e) => { if (/^\d$/.test(e.key)) press(e.key); else if (e.key === "Backspace") press("del"); else if (e.key === "Enter") submit(); });
    draw(); setTimeout(() => $("[data-k='1']", L).focus({ preventScroll: true }), 80);
    const bio = $("[data-bio]", L);
    if (bio) { bio.onclick = finger; setTimeout(finger, 350); }   // proposée d'emblée, le PIN reste possible
  });
}
