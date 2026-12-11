import { api, cfg, saveCfg } from "../api.js";
import { ghSheet, ghLine, pcappSheet, pcLine } from "../pctools.js";
import { state, set } from "../state.js";
import { $, $$, el, esc, settings, setSetting, toast, haptic, sheet, confirmSheet } from "../ui.js";
import { profile, profileSheet } from "../profiles.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";
import { MODEL_META, effortName } from "./common.js";
import { modelSheet, agentSheet, pcSheet } from "./composer.js";
import { showLock } from "./lock.js";
import { bioState, bioId, bioEnable, bioDisable } from "../bio.js";
import { showOnboarding } from "./onboarding.js";

export const VERSION = "2.22.0";   // version de l'interface (= cache du service worker)
const b64u = (s) => { const p = "=".repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };

async function pushSub() { try { const reg = await navigator.serviceWorker?.getRegistration(); return await reg?.pushManager?.getSubscription(); } catch { return null; } }
export async function enablePush() {
  if (!("Notification" in window) || !("serviceWorker" in navigator)) { toast("Notifications non prises en charge ici."); return false; }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") { toast("Notifications refusées dans le navigateur."); return false; }
  if (api.mode === "demo") { toast("Notifications activées (démo)."); return true; }
  if (!state.me?.vapid) { toast("Clés VAPID absentes sur le PC : lancez setup vapid."); return false; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(state.me.vapid) });
    await api.pushSubscribe(s.toJSON()); haptic(10); toast("Notifications activées."); return true;
  } catch (e) { toast("Abonnement impossible : " + e.message); return false; }
}
async function disablePush() { const s = await pushSub(); if (s) { await api.pushUnsubscribe(s.toJSON()).catch(() => {}); await s.unsubscribe(); } toast("Notifications coupées."); }

export async function scanQR() {
  if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) { toast("Scanner indisponible sur ce navigateur : collez l'adresse."); return null; }
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); } catch { toast("Caméra refusée."); return null; }
  return new Promise((res) => {
    const body = el(`<div class="qr"><video playsinline muted autoplay aria-label="Aperçu caméra"></video><div class="qr-frame" aria-hidden="true"></div><p class="note">Visez le QR affiché sur le PC.</p></div>`);
    const v = $("video", body); v.srcObject = stream;
    let done = false; const det = new BarcodeDetector({ formats: ["qr_code"] });
    const stop = () => { done = true; stream.getTracks().forEach((t) => t.stop()); };
    const sh = sheet({ title: "Scanner le QR", body, onClose: () => { if (!done) { stop(); res(null); } } });
    const tick = async () => { if (done) return; try { const c = await det.detect(v); if (c[0]) { stop(); haptic(14); sh.close(); return res(c[0].rawValue); } } catch { /* frame */ } requestAnimationFrame(tick); };
    v.onloadeddata = tick;
  });
}

const row = (ic, title, sub, right = icon("chev"), attrs = "") => `<button type="button" class="set-row" ${attrs}><span class="set-ic">${icon(ic)}</span><span class="set-main"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span>${right}</button>`;
const sw = (on) => `<span class="switch ${on ? "on" : ""}" aria-hidden="true"><i></i></span>`;
const toggleRow = (ic, title, sub, key, on) => `<button type="button" class="set-row" role="switch" aria-checked="${on}" data-toggle="${key}"><span class="set-ic">${icon(ic)}</span><span class="set-main"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span>${sw(on)}</button>`;
const segRow = (ic, title, key, opts) => `<div class="set-row static"><span class="set-ic">${icon(ic)}</span><span class="set-main"><b id="lb-${key}">${title}</b>
  <span class="seg small" role="radiogroup" aria-labelledby="lb-${key}">${opts.map(([v, n]) => `<button type="button" role="radio" aria-checked="${String(settings[key]) === String(v)}" class="${String(settings[key]) === String(v) ? "on" : ""}" data-seg="${key}" data-v="${v}">${n}</button>`).join("")}</span></span></div>`;

export async function render(root, { setBar }) {
  setBar({ title: "Réglages", eyebrow: "ClaudyBot Remote", back: true, actions: false, tabbar: false });
  const pushOn = !!(await pushSub()) || (api.mode === "demo" && "Notification" in window && Notification.permission === "granted");
  const nat = window.CBNative && typeof window.CBNative.setWatch === "function" ? window.CBNative : null;   // APK 1.4+
  let ns = await api.notifyGet().catch(() => null), as = await api.autostartGet().catch(() => null);
  let perm = await api.permSettings().catch(() => null);
  let gh = await api.ghStatus(false).catch(() => null), pc = await api.pcapp().catch(() => null);   // 2.14.0
  const permCard = () => {
    if (!perm) return "";
    const n = perm.rules.length;
    return `<h2 class="group">Autorisations</h2><div class="set-card">
      ${toggleRow("shield", "Tout autoriser sans demander", perm.auto_all ? "Activé, y compris les commandes sur vos PC et les envois par vos connecteurs. Restent demandés : liste rouge, achats et suppressions dans le navigateur, skills pris sur internet." : "Claude et les agents agissent sans vous demander, y compris sur vos PC. Restent demandés : redémarrage, arrêt de programmes protégés, push, droits admin, dossiers protégés, achats et suppressions dans le navigateur, skills pris sur internet.", "permAuto", !!perm.auto_all)}
      ${row("check", "Toujours autorisé", n ? `${n} règle${n > 1 ? "s" : ""} · touchez pour voir ou retirer` : "Aucune règle : touchez « Toujours » sur une demande", icon("chev"), "data-a=permrules")}</div>`;
  };
  const rulesSheet = () => {
    const body = el(`<div class="form perm-rules">${perm.rules.length ? `<ul class="set-list">${perm.rules.map((r) => `<li class="set-row static"><span class="set-ic">${icon("check")}</span><span class="set-main"><b>${esc(r.label)}</b><small>${r.ts ? "depuis le " + new Date(r.ts).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : ""}</small></span><button type="button" class="btn small ghost" data-rm="${esc(r.id)}">Retirer</button></li>`).join("")}</ul>
      <button type="button" class="btn ghost block" data-clear>${icon("trash")}Tout retirer</button>` : `<p class="note">Aucune règle. Sur une demande d'autorisation, « Toujours » crée une règle précise : une commande (git status), un site (amazon.fr), les fichiers d'un projet ou un outil.</p>`}
      <p class="note">${esc(perm.note || "")}</p></div>`);
    const sh = sheet({ title: "Toujours autorisé", sub: "Règles créées par « Toujours »", body });
    $$("[data-rm]", body).forEach((b) => (b.onclick = async () => { try { perm = await api.setPermSettings({ remove: b.dataset.rm }); haptic(8); toast("Règle retirée."); sh.close(); paint(); rulesSheet(); } catch (e) { toast(e.message, { kind: "err" }); } }));
    const cl = $("[data-clear]", body);
    if (cl) cl.onclick = async () => { if (!(await confirmSheet({ title: "Retirer toutes les règles ?", text: "Chaque action sera de nouveau demandée.", ok: "Tout retirer", danger: true }))) return; try { perm = await api.setPermSettings({ clear: true }); toast("Règles retirées."); sh.close(); paint(); } catch (e) { toast(e.message, { kind: "err" }); } };
  };
  const kindIc = { done: "check", perm: "shield", ask: "lock", limit: "gauge", agent: "agent", routine: "clock", test: "send" };
  const notifCard = () => {
    const kinds = ns ? Object.keys(ns.labels).filter((k) => k !== "test").map((k) => toggleRow(kindIc[k] || "bell", esc(ns.labels[k]), "", "nk:" + k, ns.kinds[k])).join("") : "";
    const phone = nat
      ? toggleRow("bell", "Notifications sur ce téléphone", nat.notifAllowed() ? "Veille en arrière-plan : prévenu même app fermée, pour tous vos PC" : "Autorisez les notifications quand Android le demande", "watch", nat.getWatch())
      : toggleRow("bell", "Notifications push", "Web Push via le serveur", "push", pushOn);
    return `${phone}${ns ? toggleRow("pc", "Notifications Windows", "Sur ce PC (" + esc(state.me?.pc || "PC") + ")", "nwin", ns.windows) : ""}${kinds}
      ${row("send", "Envoyer une notification de test", "", icon("chev"), "data-a=test")}`;
  };
  const bootCard = () => {
    const rows = [];
    if (nat) rows.push(toggleRow("refresh", "Ouvrir ClaudyBot au démarrage du téléphone", nat.getAutostart() && !nat.canOverlay() ? "À finir : autorisez « Afficher par-dessus les autres applis »" : "Android demande l'autorisation « par-dessus les autres applis »", "boot", nat.getAutostart()));
    if (as) rows.push(toggleRow("pc", "Ouvrir l'app à l'ouverture de session Windows", as.server ? "Le serveur démarre déjà seul sur " + esc(state.me?.pc || "ce PC") : "", "pcapp", as.open_app));
    return rows.length ? `<h2 class="group">Démarrage</h2><div class="set-card">${rows.join("")}</div>` : "";
  };
  const pcCard = () => (gh || pc ? `<h2 class="group">Sur ce PC</h2><div class="set-card">
      ${gh ? row("share", "GitHub", esc(ghLine(gh)), icon("chev"), "data-a=gh") : ""}
      ${pc && pc.available ? row("pc", "App PC", esc(pcLine(pc)), icon("chev"), "data-a=pcapp") : ""}</div>` : "");
  const paint = () => {
    const live = api.mode === "live"; const m = MODEL_META[settings.model || "auto"]; const ag = state.agents.find((a) => a.slug === settings.agent);
    root.innerHTML = `<div class="scroll">
    <section class="profile card"><div class="pf-art" aria-hidden="true">${mascotSVG({ size: 60, cls: "idle" })}</div>
      <div><p class="display small">Monsieur</p><p class="mono">${esc(state.me?.login || "")}</p>
      <p class="pf-st ${live ? "ok" : "demo"}"><span class="dot" aria-hidden="true"></span>${live ? `Connecté · ${esc(state.me?.pc || "")}` : "Mode démo"}</p></div></section>

    <h2 class="group">ClaudyBot</h2><div class="set-card">
      ${row("wand", "Assistant de démarrage", "Comptes, stockage, contexte, import en 2 minutes", icon("chev"), "data-a=cbwiz")}
      ${row("file", "Pages", "Les aperçus que vous avez gardés", icon("chev"), "data-a=cbpg")}
      ${row("layers", "Duel de modèles", "La même question à deux modèles", icon("chev"), "data-a=cbdu")}
      ${row("route", "Échanges entre agents", "Qui a demandé quoi à qui, arrêt et pause", icon("chev"), "data-a=cbex")}
      ${row("eye", "Contrôle du bureau", "Prêter une fenêtre du PC à Claude, la suivre, l'arrêter", icon("chev"), "data-a=cbbd")}
      ${row("pc", "Santé des PC", "Disque, erreurs, nouveautés de Claude Code", icon("chev"), "data-a=cbhl")}
      ${row("download", "Mises à jour", "Vos PC et l'application, depuis GitHub, avec retour arrière", icon("chev"), "data-a=cbmaj")}
      ${row("refresh", "Entre vos PC", "Mêmes agents et mémoire, sauvegardes chiffrées", icon("chev"), "data-a=cbepc")}
      ${row("bolt", "Skills", "Installer (lien GitHub), activer, configurer, pour Claude et les agents", icon("chev"), "data-a=cbsk")}
      ${row("plug", "Connecteurs et plugins", "Vos connecteurs Claude, le catalogue officiel, les plugins", icon("chev"), "data-a=cbext")}
      ${row("mic", "Voix", "Écoute, parole, langue, modèles gratuits à télécharger", icon("chev"), "data-a=cbvox")}
      ${row("globe", "Navigateur des agents", "Voir la page en direct, prendre la main, se connecter", icon("chev"), "data-a=cbnav")}
      ${row("clock", "Pendant ton absence", "Routines, échanges entre agents, tours finis", icon("chev"), "data-a=cbabs")}
      ${row("key", "Comptes Claude", "Plusieurs comptes, bascule automatique à la limite", icon("chev"), "data-a=cbacc")}
      ${row("archive", "Stockage", "Disque W: ou autre, vitesse, emplacements, maximum", icon("chev"), "data-a=cbsto")}
      ${row("sliders", "Fenêtre de contexte", "Auto, 200K, 400K, 1M…", icon("chev"), "data-a=cbctx")}
      ${row("layers", "Importer", "Grok Bot, OpenBot ou un dossier", icon("chev"), "data-a=cbimp")}</div>

    <h2 class="group">Connexion</h2><div class="set-card">
      ${row("globe", "Serveur", esc(cfg.base || location.origin), icon("chev"), "data-a=server")}
      ${row("pc", "PC actif", esc(cfg.pc || state.me?.pc || "—") + " · relais multi-PC", icon("chev"), "data-a=pc")}
      ${row("gauge", "Limites d'usage", "Session 5 h, semaine, jetons et coût par jour", icon("chev"), "data-a=limits")}
      ${row("route", "Appareils Tailscale", "Détection automatique des PC et serveurs", icon("chev"), "data-a=devices")}
      ${row("terminal", "Journaux", "Erreurs et alertes du serveur et de l'app", icon("chev"), "data-a=logs")}
      ${row("qr", "Appairer de nouveau", "Adresse ou QR du tailnet", icon("chev"), "data-a=pair")}
      ${toggleRow("eye", "Mode démo", "Données d'exemple, aucun PC contacté", "forceDemo", !!cfg.forceDemo)}</div>

    <h2 class="group">Sécurité</h2><div class="set-card">
      ${row("lock", "Coffre", "Clés, identifiants et mots de passe pour vos agents, jamais montrés à l'IA", icon("chev"), "data-a=vault")}
      ${row("lock", "Code PIN", state.me?.pin_set === false ? "Non défini : toucher pour le créer" : "Défini · toucher pour le changer", "", "data-a=pin")}
      ${bioState() === "unsupported" ? "" : toggleRow("shield", "Déverrouiller par empreinte", bioState() === "none" ? "Enregistrez d'abord une empreinte dans les réglages d'Android" : "La clé reste dans votre téléphone. Le PIN fonctionne toujours.", "bio", !!bioId())}
      ${segRow("clock", "Verrouillage automatique", "autoLock", [[0, "Jamais"], [1, "1 min"], [5, "5 min"], [15, "15 min"]])}
      ${row("shield", "Verrouiller maintenant", "", icon("chev"), "data-a=lock")}
      ${row("logout", "Se déconnecter", "Ferme la session sur ce téléphone", icon("chev"), "data-a=logout")}</div>

    ${permCard()}

    <h2 class="group">Notifications</h2><div class="set-card">${notifCard()}</div>
    ${bootCard()}${pcCard()}

    <h2 class="group">Par défaut</h2><div class="set-card">
      ${row("sliders", "Modèle et effort", `${m.name}${m.exact ? " · " + esc(m.exact) : ""}${settings.effort ? " · " + effortName(settings.effort) : " · effort auto"}`, icon("chev"), "data-a=model")}
      ${row("agent", "Agent", esc(ag ? ag.name : "Claude (par défaut)"), icon("chev"), "data-a=agent")}
      ${row("clock", "Conversations éphémères", "Effacées après un temps sans activité", icon("chev"), "data-a=eph")}</div>

    <h2 class="group">Apparence</h2><div class="set-card">
      ${row("layers", "Profil", esc(profile().name) + " · " + esc(profile().tab[3]) + " au centre de la barre", icon("chev"), "data-a=profile")}
      ${segRow("sun", "Thème", "theme", [["system", "Système"], ["light", "Clair"], ["dark", "Sombre"]])}
      ${segRow("spark", "Animations", "motion", [["system", "Système"], ["reduce", "Réduites"], ["full", "Complètes"]])}
      ${segRow("layers", "Taille du texte", "textSize", [[0.92, "A−"], [1, "A"], [1.1, "A+"], [1.2, "A++"]])}
      ${toggleRow("layers", "Affichage minimaliste", "Réflexion, commandes et fichiers sur une ligne repliable, comme l'app Claude", "minimal", settings.minimal !== false)}
      ${toggleRow("wave", "Vibrations", "Retour haptique discret", "haptics", settings.haptics)}</div>

    <h2 class="group">Données</h2><div class="set-card">
      ${row("refresh", "Recharger l'app", "Vide le cache et télécharge la dernière version depuis le PC", icon("chev"), "data-a=cache")}
      ${row("trash", "Réinitialiser l'app", "Réglages, épingles et appairage de ce téléphone", icon("chev"), "data-a=reset")}</div>

    <p class="colophon">${mascotSVG({ size: 22 })}<span>App ${VERSION} · serveur <span id="set-srv-v">…</span>${window.CBNative && CBNative.version ? " · APK " + esc(CBNative.version()) : ""}</span></p></div>`;
    fetch("/api/hello", { headers: { "X-CBR": "1" }, cache: "no-store" }).then((r) => r.json()).then((d) => { const x = $("#set-srv-v", root); if (x) { x.textContent = d.v || "?"; if (d.v && d.v !== VERSION) x.textContent += " (rechargez l'app)"; } }).catch(() => {});
    bind();
  };
  const bind = () => {
    $$("[data-toggle]", root).forEach((b) => b.onclick = async () => {
      const k = b.dataset.toggle; haptic(6);
      if (k === "forceDemo") { saveCfg({ forceDemo: !cfg.forceDemo }); toast(cfg.forceDemo ? "Mode démo activé." : "Mode live : reconnexion…"); setTimeout(() => location.reload(), 600); return; }
      if (k === "push") { const on = b.getAttribute("aria-checked") === "true"; on ? await disablePush() : await enablePush(); return render(root, { setBar }); }
      const was = b.getAttribute("aria-checked") === "true";
      if (k.startsWith("nk:")) { ns = await api.notifySet({ kinds: { [k.slice(3)]: !was } }).catch((e) => (toast(e.message), ns)); return paint(); }
      if (k === "bio") {
        if (was) { await bioDisable(); toast("Empreinte retirée."); return paint(); }
        if (bioState() !== "ready") return toast("Aucune empreinte enregistrée dans Android.");
        const body = el(`<form class="form"><p class="note">Confirmez avec le PIN : ensuite votre empreinte suffira sur ce téléphone.</p>
          <label class="lbl" for="bp">Code PIN</label><input id="bp" class="input mono" type="password" inputmode="numeric" autocomplete="current-password" required autofocus>
          <button class="btn primary block" type="submit">Activer l'empreinte</button></form>`);
        const sh = sheet({ title: "Déverrouiller par empreinte", body });
        body.onsubmit = async (e) => { e.preventDefault();
          try { await bioEnable($("#bp", body).value); sh.close(); haptic(12); toast("Empreinte activée."); paint(); } catch (err) { toast(err.message, { kind: "err" }); } };
        return;
      }
      if (k === "nwin") { ns = await api.notifySet({ windows: !was }).catch((e) => (toast(e.message), ns)); return paint(); }
      if (k === "watch") { nat.setWatch(!was); toast(was ? "Notifications du téléphone coupées." : "Veille activée : vous serez prévenu même app fermée."); return setTimeout(paint, 400); }
      if (k === "boot") {
        nat.setAutostart(!was);
        if (!was && !nat.canOverlay()) { toast("Autorisez « Afficher par-dessus les autres applis » pour ClaudyBot."); nat.openOverlaySettings(); }
        if (!was && !nat.getWatch()) nat.setWatch(true);   // la veille relance aussi les notifications au démarrage
        return paint();
      }
      if (k === "permAuto") {
        if (!was && !(await confirmSheet({ title: "Tout autoriser sans demander ?", text: "Claude et vos agents pourront modifier des fichiers, lancer des commandes et utiliser leurs outils et vos connecteurs (envois compris) sans vous demander. La liste rouge (redémarrage, arrêt de programmes protégés, push, droits admin, dossiers protégés) restera toujours demandée. Tout est journalisé.", ok: "Tout autoriser" }))) return;
        try { perm = await api.setPermSettings({ auto_all: !was }); toast(was ? "Chaque action vous sera de nouveau demandée." : "Tout est autorisé sans demander (sauf la liste rouge)."); } catch (e) { toast(e.message, { kind: "err" }); }
        return paint();
      }
      if (k === "pcapp") { try { as = await api.autostartSet(!was); toast(was ? "L'app ne s'ouvrira plus à la connexion." : "L'app s'ouvrira à chaque ouverture de session."); } catch (e) { toast(e.message); } return paint(); }
      setSetting(k, !settings[k]); paint();
    });
    $$("[data-seg]", root).forEach((b) => b.onclick = () => { haptic(4); const k = b.dataset.seg; setSetting(k, isNaN(+b.dataset.v) ? b.dataset.v : +b.dataset.v); paint(); });
    $$("[data-a]", root).forEach((b) => b.onclick = async () => {
      const a = b.dataset.a; haptic(6);
      if (a === "devices") { location.hash = "#/appareils"; return; }
      if (a === "limits") { location.hash = "#/limites"; return; }
      const cbr = { cbwiz: "#/assistant", cbacc: "#/comptes", cbsto: "#/stockage", cbctx: "#/contexte", cbimp: "#/importer", cbsk: "#/skills", cbext: "#/extensions", cbnav: "#/navigateur", cbvox: "#/voix", cbabs: "#/absence", cbpg: "#/pages", cbdu: "#/duel", cbex: "#/echanges", cbhl: "#/sante", cbmaj: "#/maj", cbepc: "#/entre-pc", cbbd: "#/bureau" }[a];
      if (cbr) { location.hash = cbr; return; }
      if (a === "logs") { location.hash = "#/journaux"; return; }
      if (a === "permrules") return rulesSheet();
      if (a === "gh") return ghSheet((g) => { gh = g; paint(); });
      if (a === "pcapp") return pcappSheet(pc, async () => { pc = await api.pcapp().catch(() => pc); paint(); });
      if (a === "pc") return pcSheet(paint);
      if (a === "model") return modelSheet("", paint);
      if (a === "agent") return agentSheet(paint);
      if (a === "profile") return profileSheet(() => render(root, { setBar }));
      if (a === "lock") return showLock({});
      if (a === "vault") return vaultSheet();
      if (a === "eph") {
        const cur = (await api.ephGet().catch(() => ({ minutes: 30 }))).minutes;
        const opts = [[10, "10 min"], [30, "30 min"], [60, "1 h"], [240, "4 h"], [1440, "24 h"]];
        const body = el(`<div class="form"><p class="note">Une conversation éphémère s'efface avec son dossier temporaire après ce délai sans activité. Le bouton « Garder » dans la conversation l'en retire.</p>
          <div class="seg" role="radiogroup" aria-label="Délai">${opts.map(([v, n]) => `<button type="button" role="radio" aria-checked="${v === cur}" class="${v === cur ? "on" : ""}" data-m="${v}">${n}</button>`).join("")}</div></div>`);
        const sh = sheet({ title: "Conversations éphémères", sub: "Délai avant effacement", body });
        $$("[data-m]", body).forEach((b) => (b.onclick = async () => { try { await api.ephSet(+b.dataset.m); haptic(6); toast("Délai enregistré."); sh.close(); } catch (e) { toast(e.message, { kind: "err" }); } }));
        return;
      }
      if (a === "pair") { await showOnboarding(); return paint(); }
      if (a === "pin") {
        if (state.me?.pin_set === false) { await showLock({}); return paint(); }
        const body = el(`<form class="form"><label class="lbl" for="po">PIN actuel</label><input id="po" class="input mono" type="password" inputmode="numeric" autocomplete="current-password" required autofocus>
          <label class="lbl" for="pn">Nouveau PIN (6 chiffres ou plus)</label><input id="pn" class="input mono" type="password" inputmode="numeric" autocomplete="new-password" pattern="[0-9]{6,}" required>
          <label class="lbl" for="pc2">Confirmer</label><input id="pc2" class="input mono" type="password" inputmode="numeric" autocomplete="new-password" required>
          <button class="btn primary block" type="submit">Changer le PIN</button></form>`);
        const sh = sheet({ title: "Changer le PIN", body });
        body.onsubmit = async (e) => { e.preventDefault();
          const o = $("#po", body).value, n = $("#pn", body).value;
          if (!/^\d{6,}$/.test(n)) return toast("6 chiffres minimum.");
          if (n !== $("#pc2", body).value) return toast("Les deux PIN ne correspondent pas.");
          try { await api.changePin(o, n); sh.close(); haptic(12); toast("PIN changé sur " + (state.me?.pc || "ce PC") + "."); }
          catch (err) { toast(err.message, { kind: "err" }); } };
        return;
      }
      if (a === "test") { const r = await api.pushTest().catch((e) => ({ err: e.message })); return toast(r.err || (r.sent ? "Notification envoyée." : "Aucun abonnement actif.")); }
      if (a === "server") {
        const body = el(`<form class="form"><label class="lbl" for="su">Adresse HTTPS du serveur</label><input id="su" class="input mono" inputmode="url" autofocus>
          <p class="note">Laissez vide pour utiliser le domaine qui sert l'app (recommandé). Une autre adresse s'ouvre dans le navigateur : la politique de sécurité n'autorise que l'origine d'où vient l'app.</p>
          <button class="btn primary block" type="submit">Enregistrer</button></form>`);
        $("#su", body).value = cfg.base || "";
        const sh = sheet({ title: "Serveur", body });
        body.onsubmit = (e) => { e.preventDefault(); const v = $("#su", body).value.trim().replace(/\/$/, "");
          if (v && !/^https:\/\//.test(v)) return toast("Adresse HTTPS requise.");
          saveCfg({ base: v && v !== location.origin ? v : "" }); sh.close();
          if (v && v !== location.origin) { toast("Ouverture du serveur…"); setTimeout(() => (location.href = v), 500); } else paint(); };
        return;
      }
      if (a === "logout") { if (!(await confirmSheet({ title: "Se déconnecter ?", text: "Le PIN sera redemandé à la prochaine ouverture.", ok: "Se déconnecter", danger: true }))) return;
        await api.logout().catch(() => {}); set({ me: { ...state.me, authed: false } }); await showLock({}); return paint(); }
      if (a === "cache") {
        try { for (const r of (await navigator.serviceWorker?.getRegistrations?.()) || []) await r.unregister(); } catch { /* ignore */ }
        if ("caches" in window) for (const k of await caches.keys()) await caches.delete(k);
        try { (await import("../cache.js")).clear(); } catch { /* ignore */ }
        toast("Cache vidé : rechargement…"); setTimeout(() => location.reload(), 500); return; }
      if (a === "reset") { if (!(await confirmSheet({ title: "Réinitialiser ?", text: "Réglages, épingles, archives et appairage de ce téléphone seront effacés. Rien n'est supprimé sur vos PC.", ok: "Réinitialiser", danger: true }))) return;
        localStorage.clear(); location.replace(location.pathname); }
    });
  };
  paint();
}

// ---- Coffre : seulement les noms ; les valeurs vont au Gestionnaire d'identification de Windows et ne reviennent jamais
function vaultSheet() {
  const body = el(`<div class="vault">
    <p class="note">Les agents reçoivent ces valeurs comme variables d'environnement <code>CBR_SECRET_NOM</code>. Ni l'IA ni l'app ne peuvent les relire.</p>
    <ul class="vault-list" id="v-list"><li class="note">Chargement…</li></ul>
    <h3 class="mini-title">Ajouter ou remplacer</h3>
    <form class="form" id="v-form" autocomplete="off">
      <label class="lbl" for="v-name">Nom (MAJUSCULES, chiffres, _)</label><input id="v-name" class="input mono" required pattern="[A-Za-z][A-Za-z0-9_]{1,47}" placeholder="GITHUB_TOKEN" autocapitalize="characters" spellcheck="false">
      <label class="lbl" for="v-label">Description</label><input id="v-label" class="input" maxlength="120" placeholder="Jeton GitHub pour l'agent Dev">
      <label class="lbl" for="v-val">Valeur</label><input id="v-val" class="input mono" type="password" required maxlength="8000" autocomplete="new-password" spellcheck="false">
      <button class="btn primary block" type="submit">${icon("lock")}Ranger au coffre</button></form></div>`);
  const list = $("#v-list", body);
  const load = async () => {
    try {
      const xs = await api.vaultList();
      list.innerHTML = xs.length ? xs.map((x) => `<li class="vault-it"><span class="perm-ic">${icon("lock")}</span><div><b class="mono">${esc(x.name)}</b>
        <small>${esc(x.label || "")}${x.by ? " · par " + esc(x.by) : ""}${x.present ? "" : " · valeur absente de ce PC"}</small></div>
        <button type="button" class="icon-btn soft" data-del="${esc(x.name)}" aria-label="Supprimer ${esc(x.name)}">${icon("trash")}</button></li>`).join("")
        : `<li class="note">Coffre vide. Les agents peuvent aussi vous demander un secret : un formulaire apparaît alors ici, sur le téléphone.</li>`;
      $$("[data-del]", list).forEach((b) => (b.onclick = async () => {
        const ok = await confirmSheet({ title: `Supprimer ${b.dataset.del} ?`, text: "La valeur est effacée du coffre de Windows. Les agents qui l'utilisent ne l'auront plus.", ok: "Supprimer", danger: true });
        if (!ok) return;
        try { await api.vaultDel(b.dataset.del); toast("Supprimé du coffre."); load(); } catch (e) { toast(e.message, { kind: "err" }); }
      }));
    } catch (e) { list.innerHTML = `<li class="note err">${esc(e.message)}</li>`; }
  };
  $("#v-form", body).onsubmit = async (e) => {
    e.preventDefault(); const n = $("#v-name", body).value.trim().toUpperCase(), v = $("#v-val", body), l = $("#v-label", body).value.trim();
    try { await api.vaultSet(n, v.value, l || undefined); v.value = ""; $("#v-name", body).value = ""; $("#v-label", body).value = ""; haptic(12); toast(`${n} rangé au coffre.`); load(); }
    catch (er) { toast(er.message, { kind: "err" }); }
  };
  load();
  sheet({ title: "Coffre", sub: "Secrets de vos agents", body });
}
