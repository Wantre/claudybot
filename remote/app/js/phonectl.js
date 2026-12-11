// Contrôle du téléphone pendant l'appel (2.26) : on ouvre le prêt avec le PIN, l'application vient chercher chaque
// geste demandé par Claude, le fait exécuter par Android et rend le résultat. Raccrocher rend toujours le téléphone.
import { $, $$, el, haptic, toast, sheet } from "./ui.js";
import { icon } from "./icons.js";
import { cb } from "./claudy/api.js";

const N = () => window.CBNative || null;
const waiting = new Map();
// réponse d'Android à un geste
window.__cbPhone = (m) => { const w = m && waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } };

/** L'application Android sait-elle agir ? "ready", "off" (service à activer) ou "" (autre appareil). */
export function phoneState() {
  const n = N();
  const s = n && typeof n.phoneDo === "function" ? n.screenState() : "";
  return s === "ready" || s === "off" ? s : "";
}

const execute = (cmd) => new Promise((ok) => {
  const to = setTimeout(() => { waiting.delete(cmd.id); ok({ error: "Android n'a pas répondu." }); }, 25000);
  waiting.set(cmd.id, (m) => { clearTimeout(to); const { id, ...rest } = m; ok(rest); });
  try { N().phoneDo(JSON.stringify(cmd)); } catch { clearTimeout(to); waiting.delete(cmd.id); ok({ error: "Geste impossible sur ce téléphone." }); }
});

/** Le prêt de ce téléphone. onChange(actif) suit l'état. */
export function createPhoneControl(onChange) {
  let token = "", loop = 0;
  const set = (t) => { token = t; try { N()?.phoneArmed?.(!!t); } catch { /* facultatif */ } onChange?.(!!t); };

  async function serve(mine, turn) {
    let failures = 0;
    while (token === mine && loop === turn) {
      try {
        const r = await cb.phoneAct("next", { token: mine });
        failures = 0;
        if (token !== mine) return;
        if (r.over) { set(""); toast("Contrôle du téléphone terminé."); return; }
        if (r.cmd) await cb.phoneAct("result", { token: mine, id: r.cmd.id, result: await execute(r.cmd) });
        else await new Promise((ok) => setTimeout(ok, 150));   // l'attente longue est faite par le serveur
      } catch {
        if (++failures > 8) { set(""); toast("Contrôle du téléphone perdu : réseau injoignable.", { kind: "err" }); return; }
        await new Promise((ok) => setTimeout(ok, 1500));
      }
    }
  }

  async function stop(why) {
    if (!token) return;
    set(""); loop++;
    try { await cb.phoneAct("stop", {}); if (why) toast(why); } catch { /* le prêt expire seul */ }
  }

  function open(onClose) {
    let minutes = 10, mode = "demander";
    const body = el(`<div class="bd call-desk call-phone"></div>`);
    const sh = sheet({ title: "Contrôle du téléphone", sub: "Pendant cet appel seulement.", body, cls: "over-call", onClose });
    const paint = () => {
      if (token) {
        body.innerHTML = `<p class="bd-state" role="status">Claude peut agir sur ce téléphone. ${mode === "libre" ? "Sans question." : "Chaque geste est demandé."}</p>
          <p class="note">Demandez-le à voix haute, par exemple : « Ouvre l'horloge et mets une alarme à 7 h. »</p>
          <button type="button" class="btn danger bd-stop" data-stop>${icon("stop")}Arrêter maintenant</button>`;
        $("[data-stop]", body).onclick = async () => { haptic(20); await stop("Contrôle arrêté."); paint(); };
        return;
      }
      if (phoneState() === "off") {
        body.innerHTML = `<p class="note">Android demande d'abord d'activer « ClaudyBot Copilote » dans les réglages d'accessibilité. Vous pouvez le couper à tout moment au même endroit.</p>
          <p class="note">Si Android affiche « paramètre restreint » : Réglages, Applications, ClaudyBot, menu en haut à droite, « Autoriser les paramètres restreints ».</p>
          <button type="button" class="btn primary" data-access>${icon("lock")}Ouvrir les réglages d'Android</button>`;
        $("[data-access]", body).onclick = () => { try { N().openAccessibility(); } catch { /* rien */ } sh.close(); };
        return;
      }
      body.innerHTML = `<form class="card bd-card">
          <fieldset><legend>Durée</legend><div class="seg" role="radiogroup">${[5, 10, 30].map((m) => `<button type="button" role="radio" aria-checked="${m === minutes}" class="${m === minutes ? "on" : ""}" data-min="${m}">${m} min</button>`).join("")}</div></fieldset>
          <fieldset><legend>Autorisations</legend>
            <label class="bd-mode"><input type="radio" name="mode" value="demander" ${mode === "demander" ? "checked" : ""}><span><b>Me demander chaque geste</b><small>La question s'affiche dans la barre d'appel.</small></span></label>
            <label class="bd-mode"><input type="radio" name="mode" value="libre" ${mode === "libre" ? "checked" : ""}><span><b>Le laisser faire</b><small>Sans question pendant la durée choisie.</small></span></label></fieldset>
          <label class="bd-pin"><span>Votre PIN</span><input name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12" required></label>
          <button class="btn primary">${icon("lock")}Prêter le téléphone</button>
        </form>
        <p class="note">Jamais : champs de mot de passe, banques, gestionnaires de mots de passe, réglages d'Android, ClaudyBot.</p>`;
      $$("[data-min]", body).forEach((b) => (b.onclick = () => { minutes = +b.dataset.min; haptic(4); $$("[data-min]", body).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", x === b); }); }));
      $$("[name=mode]", body).forEach((r) => (r.onchange = () => { mode = r.value; }));
      $("form", body).onsubmit = async (e) => {
        e.preventDefault();
        const pin = e.target.elements.pin, go = $("button.btn.primary", e.target); go.disabled = true;
        try {
          const r = await cb.phoneAct("start", { pin: pin.value, minutes, mode, device: "Téléphone Android" });
          const turn = ++loop; set(r.token); haptic(12); serve(r.token, turn); paint();
        } catch (err) { toast(err.message, { kind: "err", id: "phone" }); pin.value = ""; go.disabled = false; }
      };
    };
    paint();
  }

  return { open, stop, get active() { return !!token; } };
}
