// Première ouverture : bienvenue, appairage (URL ou QR), notifications.
import { api, cfg, saveCfg } from "../api.js";
import { state } from "../state.js";
import { $, $$, el, esc, setSetting, haptic, toast, reduced } from "../ui.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";
import { enablePush, scanQR } from "./settings.js";

export function showOnboarding() {
  return new Promise((resolve) => {
    let step = 0;
    const O = el(`<div class="onb" role="dialog" aria-modal="true" aria-labelledby="onb-t"><div class="onb-stage"></div>
      <div class="onb-foot"><div class="steps" aria-hidden="true"><i></i><i></i><i></i></div>
      <button type="button" class="btn ghost" data-skip>Passer</button><button type="button" class="btn primary" data-next>Continuer</button></div></div>`);
    document.body.append(O); $("#app").setAttribute("inert", "");
    const stage = $(".onb-stage", O);
    const live = api.mode === "live";
    const S = [
      () => `<div class="onb-art a0" aria-hidden="true"><span class="geo g1"></span><span class="geo g2"></span><span class="geo g3"></span>${mascotSVG({ size: 132, cls: "idle" })}</div>
        <p class="eyebrow">ClaudyBot Remote</p><h1 id="onb-t" class="display">Claude Code,<br><em>dans votre poche.</em></h1>
        <p class="lede">Suivez vos sessions, répondez en streaming, approuvez chaque action sensible. Tout passe par votre tailnet privé.</p>`,
      () => `<div class="onb-art a1" aria-hidden="true">${icon("qr")}</div><p class="eyebrow">Étape 2 sur 3</p><h1 id="onb-t" class="display">Appairer <em>votre PC</em></h1>
        <div class="pair-status ${live ? "ok" : "demo"}"><span class="dot"></span><span>${live ? `Connecté à <b>${esc(state.me?.pc || "")}</b> via ce domaine.` : "Aucun serveur détecté : mode démo."}</span></div>
        <label class="lbl" for="onb-url">Adresse du serveur (tailnet)</label><input id="onb-url" class="input mono" inputmode="url" placeholder="https://tour.tailnet.ts.net" value="${esc(cfg.base || (live ? location.origin : ""))}">
        <div class="row-btns"><button type="button" class="btn ghost" data-qr>${icon("qr")}Scanner le QR</button><button type="button" class="btn ghost" data-test>${icon("refresh")}Tester</button></div>
        <p class="note">Le QR s'affiche sur le PC avec <span class="mono">setup serve</span>. Sans serveur, l'app reste utilisable en démo.</p>`,
      () => `<div class="onb-art a2" aria-hidden="true">${icon("bell")}</div><p class="eyebrow">Étape 3 sur 3</p><h1 id="onb-t" class="display">Rester <em>prévenu</em></h1>
        <p class="lede">Une notification quand un tour se termine ou quand Claude demande une permission. Rien d'autre.</p>
        <button type="button" class="btn primary block" data-push>${icon("bell")}Activer les notifications</button>`,
    ];
    const paint = () => {
      stage.innerHTML = `<div class="onb-step s${step}">${S[step]()}</div>`;
      $$(".steps i", O).forEach((d, i) => d.classList.toggle("on", i <= step));
      $("[data-next]", O).textContent = step === 2 ? "Commencer" : "Continuer";
      $("#onb-t", O)?.focus?.();
      const url = $("#onb-url", O);
      $("[data-qr]", O)?.addEventListener("click", async () => { const v = await scanQR(); if (v) { url.value = v; toast("QR lu."); } });
      $("[data-test]", O)?.addEventListener("click", async () => {
        const v = url.value.trim();
        if (v && !/^https:\/\//.test(v) && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(v)) return toast("Utilisez l'adresse HTTPS du tailnet.");
        if (v && new URL(v).origin !== location.origin) { saveCfg({ base: v }); toast("Adresse enregistrée. Ouvrez-la directement dans le navigateur pour installer l'app depuis ce serveur."); }
        else toast(live ? "Connexion OK." : "Toujours en démo : aucun serveur ici.");
      });
      $("[data-push]", O)?.addEventListener("click", () => enablePush());
    };
    const finish = () => { setSetting("onboarded", true); O.classList.remove("in"); setTimeout(() => { O.remove(); $("#app").removeAttribute("inert"); resolve(); }, reduced() ? 0 : 300); };
    $("[data-next]", O).onclick = () => { haptic(6); if (step < 2) { step++; paint(); } else finish(); };
    $("[data-skip]", O).onclick = finish;
    paint(); requestAnimationFrame(() => O.classList.add("in"));
  });
}
