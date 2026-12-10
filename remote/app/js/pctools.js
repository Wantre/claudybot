// Outils du PC (2.14.0) : GitHub CLI (installé tout seul, connexion par code à usage unique) et app PC (fenêtre dédiée).
// Utilisé par Réglages et par l'Espace Code. Le code GitHub s'entre par Monsieur sur github.com/login/device : on ne voit aucun mot de passe.
import { api } from "./api.js";
import { $, el, esc, toast, haptic, sheet } from "./ui.js";
import { icon } from "./icons.js";

export const ghLine = (g) => !g ? "État inconnu"
  : !g.installed ? (g.install === "running" ? "Installation en cours…" : g.install === "error" ? "Installation impossible : " + (g.error || "erreur") : "Pas encore installé")
  : g.auth ? (g.auth.ok ? `Connecté (${g.auth.account}) · gh ${g.version || ""}` : `Installé (gh ${g.version || ""}) · à connecter`) : `Installé · gh ${g.version || ""}`;

export async function ghSheet(onChange) {
  const body = el(`<div class="form gh-sheet"><div class="gh-st" aria-live="polite"><p class="note">Vérification…</p></div><div class="gh-acts"></div>
    <p class="note">GitHub CLI sert à l'état de la CI et à créer les pull requests depuis l'Espace Code. ClaudyBot l'installe tout seul (version officielle vérifiée, dans son dossier, sans droits admin).</p></div>`);
  const sh = sheet({ title: "GitHub", sub: "GitHub CLI sur ce PC", body });
  let poll = 0, alive = true;
  const stop = () => { clearTimeout(poll); };
  const paint = async () => {
    if (!alive || !body.isConnected) return stop();
    let g; try { g = await api.ghStatus(true); } catch (e) { $(".gh-st", body).innerHTML = `<p class="note err">${esc(e.message)}</p>`; return; }
    const lg = g.login || {};
    const st = $(".gh-st", body), acts = $(".gh-acts", body);
    st.innerHTML = `<p class="gh-line ${g.auth && g.auth.ok ? "ok" : ""}">${icon(g.auth && g.auth.ok ? "check" : g.installed ? "key" : "download")}<span>${esc(ghLine(g))}</span></p>` +
      (lg.state === "waiting" && lg.code ? `<div class="gh-code"><p>Sur github.com/login/device, entrez ce code :</p><p class="code mono" aria-label="Code ${esc(lg.code)}">${esc(lg.code)}</p>
        <div class="row-btns"><button type="button" class="btn ghost" data-copy>${icon("copy")}Copier le code</button><a class="btn primary" href="${esc(lg.url || "https://github.com/login/device")}" target="_blank" rel="noopener">${icon("globe")}Ouvrir GitHub</a></div>
        <p class="note">La page attend votre validation. Elle se met à jour toute seule.</p></div>` : "") +
      (lg.state === "error" ? `<p class="note err">${icon("alert")}${esc(lg.error || "Connexion interrompue")}</p>` : "");
    acts.innerHTML = !g.installed ? `<button type="button" class="btn primary block" data-inst ${g.install === "running" ? "disabled" : ""}>${icon("download")}${g.install === "running" ? "Installation…" : "Installer GitHub CLI"}</button>`
      : lg.state === "waiting" || lg.state === "starting" ? `<button type="button" class="btn ghost block" data-cancel>${icon("x")}Annuler la connexion</button>`
      : `<button type="button" class="btn ${g.auth && g.auth.ok ? "ghost" : "primary"} block" data-login>${icon("key")}${g.auth && g.auth.ok ? "Se reconnecter (autre compte)" : "Connecter mon compte GitHub"}</button>`;
    const cp = $("[data-copy]", st); if (cp) cp.onclick = () => { navigator.clipboard?.writeText(lg.code).then(() => toast("Code copié."), () => toast(lg.code)); };
    const ins = $("[data-inst]", acts); if (ins) ins.onclick = async () => { haptic(8); try { await api.ghInstall(); toast("Installation lancée."); } catch (e) { toast(e.message, { kind: "err" }); } paint(); };
    const li = $("[data-login]", acts); if (li) li.onclick = async () => { haptic(8); li.disabled = true; try { await api.ghLogin(); } catch (e) { toast(e.message, { kind: "err" }); } paint(); };
    const ca = $("[data-cancel]", acts); if (ca) ca.onclick = async () => { await api.ghLoginCancel().catch(() => {}); paint(); };
    if (lg.state === "done" && g.auth && g.auth.ok) { toast("GitHub connecté."); onChange && onChange(g); }
    stop();
    if (g.install === "running" || lg.state === "waiting" || lg.state === "starting") poll = setTimeout(paint, 3000);
    else onChange && onChange(g);
  };
  sh.el.addEventListener("transitionend", () => { if (!sh.el.isConnected) { alive = false; stop(); } });
  const mo = new MutationObserver(() => { if (!sh.el.isConnected) { alive = false; stop(); mo.disconnect(); } }); mo.observe(document.body, { childList: true });
  paint();
}

export const pcLine = (p) => !p ? "" : !p.available ? (p.error || "Indisponible sur ce PC")
  : p.menu || p.bureau ? `Raccourci ClaudyBot ${[p.menu && "dans le menu Démarrer", p.bureau && "sur le bureau"].filter(Boolean).join(" et ")}` : "Pas de raccourci pour l'instant";

export function pcappSheet(p, onChange) {
  const body = el(`<div class="form"><p class="note">L'app s'ouvre dans sa propre fenêtre sur le PC, comme un logiciel : sans barre d'adresse, avec son icône dans la barre des tâches. Si le serveur ne répond pas, le raccourci le relance.</p>
    <p class="gh-line ${p.menu || p.bureau ? "ok" : ""}">${icon("pc")}<span class="pc-l">${esc(pcLine(p))}</span></p>
    <button type="button" class="btn primary block" data-open>${icon("play")}Ouvrir la fenêtre sur ce PC</button>
    <button type="button" class="btn ghost block" data-inst>${icon("plus")}${p.menu && p.bureau ? "Recréer les raccourcis" : "Créer les raccourcis (menu Démarrer + bureau)"}</button>
    ${p.menu || p.bureau ? `<button type="button" class="btn ghost block danger-ink" data-rm>${icon("trash")}Retirer les raccourcis</button>` : ""}</div>`);
  const sh = sheet({ title: "App PC", sub: "ClaudyBot dans sa fenêtre", body });
  const act = (a, msg) => async () => { haptic(8); try { const r = await api.pcappAct(a); toast(msg); sh.close(); onChange && onChange(r && r.available !== undefined ? r : p); } catch (e) { toast(e.message, { kind: "err" }); } };
  $("[data-open]", body).onclick = act("open", "La fenêtre s'ouvre sur le PC.");
  $("[data-inst]", body).onclick = act("install", "Raccourcis créés.");
  const rm = $("[data-rm]", body); if (rm) rm.onclick = act("uninstall", "Raccourcis retirés.");
}
