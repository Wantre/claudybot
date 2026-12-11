// Bouton ✨ du champ de saisie (2.26) : réécrit la demande en mieux. Rien n'est envoyé ; « Annuler » rend le texte d'origine.
import { el, esc, toast, haptic, reduced } from "./ui.js";
import { api } from "./api.js";
import { t } from "./i18n.js";

const STARS = `<svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true">
  <path class="st a" d="M9.5 4l1.7 5 5 1.7-5 1.7-1.7 5-1.7-5-5-1.7 5-1.7z"/>
  <path class="st b" d="M17.5 3l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>
  <path class="st c" d="M18 14l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"/></svg>`;

export function attachPolish({ composer, field, ta, session = () => null, changed = () => {} }) {
  const btn = el(`<button type="button" class="polish" aria-label="Améliorer ma demande" title="Améliorer ma demande" hidden>${STARS}</button>`);
  const undo = el(`<p class="polish-undo" hidden><span>Demande réécrite</span><button type="button">Annuler</button></p>`);
  const live = el(`<span class="sr-only" role="status"></span>`);
  field.append(btn, live);
  composer.prepend(undo);
  let original = null, ticket = 0, busy = false, timer = 0, writing = null;

  const refresh = () => {
    const v = ta.value.trim();
    btn.hidden = !busy && !(v.length >= 8 && !v.startsWith("/"));
    field.classList.toggle("has-polish", !btn.hidden);
    if (!busy && original !== null && !v) { original = null; undo.hidden = true; }
  };
  const idle = () => { busy = false; field.classList.remove("polishing"); ta.readOnly = false; btn.disabled = false; btn.setAttribute("aria-label", "Améliorer ma demande"); refresh(); };
  const sparks = () => {   // quelques étoiles qui s'envolent du bouton
    if (reduced()) return;
    for (let i = 0; i < 7; i++) {
      const s = el(`<i class="spark-p" aria-hidden="true"></i>`);
      s.style.setProperty("--dx", `${(Math.random() - 0.8) * 130}px`);
      s.style.setProperty("--dy", `${-14 - Math.random() * 52}px`);
      s.style.setProperty("--d", `${Math.random() * 140}ms`);
      field.append(s); setTimeout(() => s.remove(), 1000);
    }
  };
  const reveal = (text) => new Promise((done) => {   // le nouveau texte s'écrit, en une demi-seconde au plus
    const set = (s) => { ta.value = s; changed(); ta.scrollTop = ta.scrollHeight; };
    if (reduced() || document.hidden) { set(text); return done(); }
    writing = text;
    const t0 = performance.now(), ms = Math.min(650, 160 + text.length * 2);
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      set(text.slice(0, Math.ceil(text.length * k)));
      if (k < 1) timer = setTimeout(step, 16); else { writing = null; done(); }
    };
    step();
  });

  /** Arrête ce qui est en cours : une écriture commencée est terminée d'un coup, une demande en attente est oubliée. */
  function settle() {
    ticket++; clearTimeout(timer);
    if (writing !== null) { ta.value = writing; writing = null; undo.hidden = false; changed(); }
    field.classList.remove("polished"); idle();
  }
  btn.onclick = async () => {
    if (busy) { settle(); return; }   // second appui : on laisse tomber
    const text = ta.value.trim(); if (!text) return;
    const mine = ++ticket;
    busy = true; undo.hidden = true; ta.readOnly = true; field.classList.add("polishing");
    btn.setAttribute("aria-label", "Arrêter la réécriture");
    live.textContent = t("Réécriture en cours"); haptic(12); sparks();
    let r;
    try { r = await api.enhance(text, session()); } catch (e) { r = { error: e.message }; }
    if (mine !== ticket) return;
    if (!r || r.error || !r.text) { live.textContent = ""; idle(); toast(r?.error || "La réécriture a échoué. Votre texte n'a pas changé.", { kind: "err" }); return; }
    if (r.text.trim() === text) { live.textContent = ""; idle(); toast("Votre demande est déjà claire."); return; }
    original = text;
    field.classList.remove("polishing"); field.classList.add("polished");
    await reveal(r.text);
    if (mine !== ticket) return;
    idle(); sparks(); haptic([8, 30, 8]);
    undo.hidden = false; live.textContent = t("Demande réécrite");
    setTimeout(() => field.classList.remove("polished"), 900);
    ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  };
  undo.querySelector("button").onclick = () => {
    if (original === null) return;
    ta.value = original; original = null; undo.hidden = true; haptic(8); changed(); refresh(); ta.focus();
  };
  ta.addEventListener("input", refresh);
  return {
    refresh,
    settle,
    /** Message parti ou champ vidé : plus rien à annuler, plus rien en attente. */
    reset() { settle(); original = null; undo.hidden = true; },
  };
}
