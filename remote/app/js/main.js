// ClaudyBot Remote : démarrage, routeur, coque (barre du haut, onglets, bannières), verrouillage.
import { init as initLang } from "./i18n.js";
import { api, cfg, saveCfg } from "./api.js";
import { watchPcLinks } from "./pcroute.js";
import { state, set, on } from "./state.js";
import { $, $$, el, settings, setSetting, applyPrefs, haptic, toast, closeAllSheets, esc } from "./ui.js";
import { icon } from "./icons.js";
import { modelLabel } from "./screens/common.js";
import { syncModels, followDefault } from "./convprefs.js";
import { mascotSVG, markSVG } from "./mascot.js";
import * as Home from "./screens/home.js";
import * as Projects from "./screens/projects.js";
import * as Convos from "./screens/convos.js";
import * as Chat from "./screens/chat.js";
import * as Tasks from "./screens/tasks.js";
import * as Memory from "./screens/memory.js";
import * as Settings from "./screens/settings.js";
import * as Inbox from "./screens/inbox.js";
import * as Devices from "./screens/devices.js";
import * as Logs from "./screens/logs.js";
import * as Limites from "./screens/limites.js";
import * as Coffre from "./screens/coffre.js";
import * as Comptes from "./screens/comptes.js";
import * as Stockage from "./screens/stockage.js";
import * as Skills from "./screens/skills.js";
import * as Extensions from "./screens/extensions.js";
import * as Absence from "./screens/absence.js";
import * as Navigateur from "./screens/navigateur.js";
import * as Bureau from "./screens/bureau.js";
import * as Voix from "./screens/voix.js";
import * as Recherche from "./screens/recherche.js";
import * as Couts from "./screens/couts.js";
import * as Artefacts from "./screens/artefacts.js";
import * as Cloud from "./screens/cloud.js";
import * as Duel from "./screens/duel.js";
import * as Echanges from "./screens/echanges.js";
import * as Sante from "./screens/sante.js";
import * as Maj from "./screens/maj.js";
import * as Missions from "./screens/missions.js";
import * as Notes from "./screens/notes.js";
import * as Reunions from "./screens/reunions.js";
import * as Publiees from "./screens/publiees.js";
import * as EntrePC from "./screens/entrepc.js";
import "./artifacts.js";
import { flush as flushOutbox, pending as outbox } from "./outbox.js";
import * as Importer from "./screens/importer.js";
import * as Contexte from "./screens/contexte.js";
import * as Assistant from "./screens/assistant.js";
import * as Fichiers from "./screens/fichiers.js";
import * as Code from "./screens/code.js";
import * as Agents from "./screens/agents.js";
import * as Agent from "./screens/agent.js";
import { showLock, maybeAutoLock, markActive } from "./screens/lock.js";
import { showOnboarding } from "./screens/onboarding.js";
import { tabOrder, applyProfile, shapeSVG, profile } from "./profiles.js";
import { openPalette, bindPalette } from "./palette.js";

applyPrefs();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyPrefs);
matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", applyPrefs);

const ROUTES = [
  [/^$/, Home, "home"], [/^tableau$/, Home, "home"], [/^agents$/, Agents, "agents"], [/^agent\/(.+)$/, Agent, "agents"], [/^projets$/, Projects, "projets"], [/^conversations$/, Convos, "conversations"],
  [/^chat\/(.+)$/, Chat, "conversations"], [/^taches$/, Tasks, "taches"], [/^notes$/, Notes, "notes"], [/^reunions(?:\/(.+))?$/, Reunions, "reunions"], [/^memoire$/, Memory, "memoire"],
  [/^coffre$/, Coffre, "coffre"], [/^reglages$/, Settings, "reglages"], [/^notifications$/, Inbox, null], [/^appareils$/, Devices, "appareils"], [/^journaux$/, Logs, "journaux"], [/^limites$/, Limites, "limites"],
  [/^comptes$/, Comptes, "comptes"], [/^stockage$/, Stockage, "stockage"], [/^skills$/, Skills, "reglages"], [/^extensions$/, Extensions, "reglages"], [/^absence$/, Absence, null], [/^voix$/, Voix, "reglages"], [/^missions$/, Missions, "taches"], [/^recherche$/, Recherche, null], [/^couts$/, Couts, "limites"], [/^(?:artefacts|pages)$/, Artefacts, "artefacts"], [/^publiees$/, Publiees, "publiees"], [/^cloud$/, Cloud, "cloud"], [/^duel$/, Duel, null], [/^echanges$/, Echanges, null], [/^sante$/, Sante, "appareils"], [/^maj$/, Maj, "reglages"], [/^entre-pc$/, EntrePC, "appareils"], [/^navigateur$/, Navigateur, null], [/^bureau$/, Bureau, "reglages"], [/^importer$/, Importer, "reglages"], [/^contexte$/, Contexte, "reglages"], [/^assistant$/, Assistant, null], [/^fichiers$/, Fichiers, "projets"], [/^code$/, Code, "projets"],
];
// 2.13 : le Tableau ouvre l'app (aucun écran intermédiaire) ; sur téléphone, les 5 premiers onglets ouvrent la barre flottante, les autres viennent en la faisant glisser (2.33).
const TABS = [["home", "#/", "home", "Tableau"], ["agents", "#/agents", "agent", "Agents"], ["conversations", "#/conversations", "chat", "Conversations"],
  ["projets", "#/projets", "folder", "Projets"], ["taches", "#/taches", "tasks", "Tâches"], ["notes", "#/notes", "bulb", "Notes", "desk"], ["reunions", "#/reunions", "group", "Réunions", "desk"], ["artefacts", "#/artefacts", "layers", "Artefacts", "desk"], ["publiees", "#/publiees", "link", "Publiées", "desk"], ["cloud", "#/cloud", "globe", "Cloud", "desk"], ["memoire", "#/memoire", "brain", "Mémoire", "desk"],
  ["limites", "#/limites", "gauge", "Limites", "desk"], ["comptes", "#/comptes", "key", "Comptes", "desk"], ["stockage", "#/stockage", "archive", "Stockage", "desk"], ["coffre", "#/coffre", "lock", "Coffre", "desk"], ["appareils", "#/appareils", "route", "Appareils", "desk"], ["journaux", "#/journaux", "terminal", "Journaux", "desk"], ["reglages", "#/reglages", "gear", "Réglages", "desk"]];

const app = $("#app"), view = $("#view");
let current = null, lastDepth = 0;

function shell() {
  applyProfile();
  // barre latérale (PC) : marque en tête ; barre flottante (téléphone) : icônes, libellé de l'onglet actif
  $("#tabbar").innerHTML = `<a class="side-brand" href="#/" aria-label="ClaudyBot, Tableau">${markSVG({ size: 30, cls: "idle" })}<span>ClaudyBot</span></a>` +
    `<div class="tabs">` + tabOrder(TABS).map(([id, href, ic, label, extra = ""]) =>   // 2.15 : l'espace du profil en 2e position (centre de la barre du téléphone)
      `<a href="${href}" class="tab ${extra}" data-tab="${id}" aria-label="${label}"><span class="tab-ic">${extra === "prof" ? `<span class="tab-shape">${shapeSVG(profile().id, 9)}</span>` : ""}${icon(ic)}</span><span class="tab-lb">${label}</span></a>`).join("") + `</div>` +
    `<p class="side-foot"><span class="conn-dot" aria-hidden="true"></span><span id="side-pc"></span></p>`;
  const tabs = $(".tabs"); tabs.addEventListener("scroll", tabEdges, { passive: true }); new ResizeObserver(() => { tabEdges(); tabShow(true); }).observe(tabs);
  $("#bell").innerHTML = icon("bell") + `<span class="badge" hidden></span>`;
  $("#me-btn").innerHTML = icon("gear");
  $("#back").innerHTML = icon("back");
  $("#back").onclick = () => { haptic(6); history.length > 1 ? history.back() : (location.hash = "#/"); };
  $("#bell").onclick = () => { location.hash = "#/notifications"; };
  $("#me-btn").onclick = () => { location.hash = "#/reglages"; };
  $("#find").innerHTML = icon("search"); $("#find").onclick = () => openPalette();
  setFab();
}
// Barre du téléphone (2.33) : toutes les sections, en la faisant glisser. Les bords s'estompent là où il en reste ; la section ouverte reste visible.
function tabEdges() { const b = $(".tabs"); b.classList.toggle("more-l", b.scrollLeft > 6); b.classList.toggle("more-r", b.scrollLeft < b.scrollWidth - b.clientWidth - 6); }
/** Largeur d'un onglet fermé, choisie pour qu'il en reste toujours un coupé en deux au bord : on voit qu'il y a une suite. */
function tabWidth(b, a) {
  const rest = b.clientWidth - (a ? 57 + Math.min(120, $(".tab-lb", a).scrollWidth) + 2 : 0), n = Math.max(1, Math.floor(rest / 52 - .5));
  b.style.setProperty("--tw", Math.floor(rest / (n + .5) - 2) + "px");
}
function tabShow(now) {
  const b = $(".tabs"), a = $(".tab.on", b); if (!b.clientWidth) return;
  tabWidth(b, a); if (!a || b.scrollWidth <= b.clientWidth) return;
  const go = (how) => b.scrollTo({ left: a.offsetLeft - (b.clientWidth - a.offsetWidth) / 2, behavior: how });
  go(now ? "instant" : "smooth"); if (!now) setTimeout(() => a.isConnected && go("smooth"), 480);   // le libellé de l'onglet vient de se déplier
}
/** Une seule fois : la barre glisse un peu et revient, pour montrer qu'elle défile. */
function tabHint() {
  const b = $(".tabs"); if (localStorage.getItem("cbr.tabs.vu") || b.scrollWidth <= b.clientWidth || app.classList.contains("no-tabs") || document.documentElement.dataset.motion === "reduce") return;
  localStorage.setItem("cbr.tabs.vu", "1"); const at = b.scrollLeft; let touched = false; b.addEventListener("pointerdown", () => { touched = true; }, { once: true });   // le doigt a toujours raison
  setTimeout(() => { if (touched || Math.abs(b.scrollLeft - at) > 4) return; b.scrollTo({ left: at + 130, behavior: "smooth" }); setTimeout(() => touched || b.scrollTo({ left: at, behavior: "smooth" }), 900); }, 1600);
}
// Bouton flottant : « Nouveau » (conversation) par défaut ; un écran peut passer {label, onClick} (2.14 : « Nouvelle tâche »…).
export function setFab(o = null) {
  const f = $("#fab"); const lab = (o && o.label) || "Nouveau";
  f.innerHTML = icon("plus") + `<span></span>`; f.lastChild.textContent = lab; f.setAttribute("aria-label", lab);
  f.onclick = () => { haptic(10); o && o.onClick ? o.onClick() : (location.hash = "#/chat/new"); };
}

export function setBar({ title = "", eyebrow = "", back = false, actions = true, tabbar = true, fab = false, chip = "", titleHTML = "" } = {}) {
  titleHTML ? ($("#title").innerHTML = titleHTML) : ($("#title").textContent = title);   // titleHTML : construit et échappé par l'écran
  $("#eyebrow").textContent = eyebrow; $("#eyebrow").hidden = !eyebrow;
  $("#back").hidden = !back; $("#bar-actions").hidden = !actions;
  app.classList.toggle("no-tabs", !tabbar); app.classList.toggle("deep", !!back); $("#fab").hidden = !fab; app.classList.toggle("has-fab", !!fab); setFab(fab && typeof fab === "object" ? fab : null);
  $("#bar-chip").innerHTML = chip;
}

// Données revalidées en arrière-plan (cache local) : on redessine l'écran courant sans perdre la position,
// jamais pendant une saisie, une feuille ouverte ou dans une conversation (qui a son propre flux en direct).
let freshT = 0, softRendering = false;
addEventListener("cb:fresh", () => {
  clearTimeout(freshT);
  freshT = setTimeout(async () => {
    const a = document.activeElement;
    if (location.hash.startsWith("#/chat/") || location.hash.startsWith("#/assistant") || document.querySelector(".sheet-wrap, dialog[open], .cb-viewer, .idea, .mt-live, .mt-doc") ||
        (a && (/INPUT|TEXTAREA|SELECT/.test(a.tagName) || a.isContentEditable))) return;
    const sc = view.querySelector(".scroll"); const y = sc ? sc.scrollTop : 0;
    softRendering = true; try { await route(); } finally { softRendering = false; }
    const sc2 = view.querySelector(".scroll"); if (sc2) sc2.scrollTop = y;
  }, 350);
});

let routed = false;
async function route() {
  routed = true;
  // le chemin est décodé ici, les paramètres par URLSearchParams seulement (décoder deux fois coupait un texte au premier « & »)
  const raw = location.hash.replace(/^#\/?/, ""), cut = raw.indexOf("?");
  const path = decodeURIComponent(cut < 0 ? raw : raw.slice(0, cut)), query = cut < 0 ? "" : raw.slice(cut + 1);
  let match = null;
  for (const [re, mod, tab] of ROUTES) { const m = path.match(re); if (m) { match = { mod, tab, params: m.slice(1), query: new URLSearchParams(query) }; break; } }
  if (!match) { location.replace("#/"); return; }
  closeAllSheets();
  if (current && current.leave) try { current.leave(); } catch { /* ignore */ }
  $$(".tab").forEach((t) => { const on = t.dataset.tab === match.tab; t.classList.toggle("on", on); on ? t.setAttribute("aria-current", "page") : t.removeAttribute("aria-current"); });
  if (!softRendering) { tabShow(); tabHint(); }
  const depth = match.mod === Chat || match.mod === Settings || match.mod === Inbox || match.mod === Devices || match.mod === Logs || match.mod === Limites || match.mod === Coffre || [Comptes, Stockage, Importer, Contexte, Assistant, Fichiers, Code, Agent].includes(match.mod) || (match.mod === Reunions && match.params[0]) ? 1 : 0;
  const screen = el(`<div class="screen${softRendering ? " soft" : ""}" data-dir="${softRendering ? "none" : depth > lastDepth ? "fwd" : depth < lastDepth ? "back" : "fade"}"></div>`);
  lastDepth = depth;
  view.replaceChildren(screen);
  current = await match.mod.render(screen, { params: match.params, query: match.query, setBar }) || null;
  view.focus({ preventScroll: true });
}

function renderBanners() {
  const b = $("#banner");
  const waiting = outbox().length;
  if (!state.online) { b.className = "banner off"; b.innerHTML = `${icon("offline")}<span>Hors ligne. ${waiting ? `${waiting} message${waiting > 1 ? "s" : ""} en attente d'envoi.` : "Les conversations en cache restent lisibles."}</span>`; b.hidden = false; }
  else if (state.mode === "demo") { b.className = "banner demo"; b.innerHTML = `<span class="dot"></span><span>Mode démo : données d'exemple, aucun PC contacté.</span><a href="#/reglages">Appairer</a>`; b.hidden = false; }
  else b.hidden = true;
  const badge = $("#bell .badge"); const n = state.pending.length + state.inboxUnread;
  if (badge) { badge.hidden = !n; badge.textContent = n > 9 ? "9+" : String(n); $("#bell").setAttribute("aria-label", n ? `Notifications, ${n} non lues` : "Notifications"); }
  const conn = $("#conn");
  conn.className = "conn " + (!state.online ? "off" : state.mode === "demo" ? "demo" : "ok");
  const sp = $("#side-pc"); if (sp) { sp.textContent = !state.online ? "Hors ligne" : state.mode === "demo" ? "Mode démo" : (cfg.pc || state.me?.pc || "PC") + " · tailnet privé"; sp.parentElement.dataset.st = !state.online ? "off" : state.mode === "demo" ? "demo" : "ok"; }
  conn.setAttribute("aria-label", !state.online ? "Hors ligne" : state.mode === "demo" ? "Mode démo" : `Connecté à ${state.me?.pc || "PC"}`);
}
on(renderBanners);
addEventListener("cb-outbox", renderBanners);

// Surveillance légère des permissions/tours (le serveur n'a pas de flux global) : 20 s, seulement onglet visible.
let watchT = 0;
async function watch() {
  clearTimeout(watchT);
  if (document.visibilityState === "visible" && state.me?.authed) {
    try { const [pending, runs] = await Promise.all([api.permissions(), api.runs()]);
      const fresh = pending.filter((p) => !state.pending.some((q) => q.id === p.id));
      set({ pending, runs });
      fresh.forEach((p) => api.addInbox({ id: "perm-" + p.id, kind: "perm", title: "Permission demandée", body: `${p.tool} · ${String(p.input).slice(0, 70)}`, href: "#/notifications" }));
      if (fresh.length && !location.hash.startsWith("#/chat/")) { haptic([12, 60, 12]); toast(`Permission demandée : ${fresh[0].tool}`, { action: "Voir", onAction: () => (location.hash = "#/notifications") }); }
    } catch { /* silencieux */ }
  }
  watchT = setTimeout(watch, 20000);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { if (!document.querySelector(".call")) maybeAutoLock(); watch(); } else markActive(); });
addEventListener("online", () => set({ online: true })); addEventListener("offline", () => set({ online: false }));
["pointerdown", "keydown"].forEach((t) => addEventListener(t, markActive, { passive: true }));

watchPcLinks();   // 2.30 : un lien qui sait sur quel PC il mène y bascule avant de s'ouvrir

// Copier les blocs de code (délégation)
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]"); if (!b) return;
  const code = b.closest("figure, .tool")?.querySelector("pre")?.innerText || "";
  try { await navigator.clipboard.writeText(code); } catch { const t = el("<textarea></textarea>"); t.value = code; document.body.append(t); t.select(); document.execCommand("copy"); t.remove(); }
  haptic(8); b.classList.add("done"); const s = b.querySelector("span"); if (s) s.textContent = "Copié";
  setTimeout(() => { b.classList.remove("done"); if (s) s.textContent = "Copier"; }, 1600);
});

function refused(reason) {
  $("#view").innerHTML = `<div class="screen refused"><div class="refused-in">${mascotSVG({ size: 96, cls: "sad" })}<h1 class="display">Accès refusé</h1>
    <p>Ouvrez l'app via l'adresse Tailscale de votre PC (http://100.x.y.z:8791), avec Tailscale connecté sur ce téléphone, sur le même compte que le PC.</p><p class="muted mono">${esc(reason || "")}</p></div></div>`;
  setBar({ title: "ClaudyBot", eyebrow: "Accès privé", actions: false, tabbar: false });
}

async function boot() {
  // 2.13 : plus d'écran de lancement. La coque s'affiche tout de suite, le Tableau arrive avec une seule entrée orchestrée.
  await initLang();
  shell(); app.classList.add("launch");
  const r = await api.init();
  set({ mode: api.mode, me: api.me });
  if (r.mode === "refused") return refused(r.reason);
  if (api.mode === "demo" && !cfg.forceDemo && r.why && !new URLSearchParams(location.search).has("mock")) console.info("[ClaudyBot] démo :", r.why);
  addEventListener("hashchange", route);
  bindPalette();
  setTimeout(flushOutbox, 1500);
  addEventListener("cb-profile", () => { shell(); route(); });   // profil changé : barre reconstruite, onglet actif recalculé
  if (!settings.onboarded && !new URLSearchParams(location.search).has("skipintro")) await showOnboarding();
  if (api.mode === "live" && !state.me.authed) await showLock({ initial: true });
  const common = loadCommon();   // depuis le cache local : instantané
  if (!r.early) await common;
  // L'assistant de démarrage n'interrompt plus l'ouverture : le Tableau le propose tant qu'il n'est pas terminé.
  // 2.14 : si l'écran a déjà été ouvert (lien) et qu'une feuille ou une saisie est en cours, on ne la ferme pas en redessinant.
  const busy = document.querySelector(".sheet-wrap") || (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));
  // Un écran qui échoue (PIN expiré) ne doit pas empêcher de demander le PIN juste après.
  if (!(routed && busy)) await route().catch((e) => { unfilled = true; console.warn("[ClaudyBot] écran :", e.message); });
  setTimeout(() => app.classList.remove("launch"), 1600);
  if (r.early) confirmMe(); else watch();
  setInterval(newVersion, 60000);
  newVersion();
  import("./speech.js").then((m) => m.prepareStt()).catch(() => {});
  import("./copilot.js").then((m) => m.listenStarts()).catch(() => {});   // tuile, raccourci ou Ctrl+Alt+C (2.27)
}

let unfilled = false;
/** Ouvert sur ce qui était gardé : le PC confirme (PIN redemandé s'il le faut), ou l'on reste hors ligne en réessayant. */
async function confirmMe() {
  const r = await api.verify();
  if (r.refused !== undefined) return refused(r.refused);
  if (r.offline) { set({ online: false }); setTimeout(confirmMe, 8000); return; }
  const back = !state.online;
  set({ online: true, me: r.me });
  const relocked = !r.me.authed;
  if (relocked) { await showLock({ initial: true }); }
  await loadCommon();
  watch();
  if (back || (relocked && (unfilled || view.querySelector(".sk")))) { unfilled = false; route(); }   // écran resté vide derrière le verrou
}

let served = null;
/** Le PC s'est mis à jour : l'application se recharge toute seule, jamais pendant une saisie ou un tour. */
async function newVersion() {
  if (api.mode !== "live" || document.visibilityState !== "visible") return;
  let v;
  try { v = (await (await fetch("/api/hello", { cache: "no-store" })).json()).v; } catch { return; }
  if (!served) { served = v; return; }
  if (!v || v === served) return;
  const at = document.activeElement;
  if (document.querySelector(".sheet-wrap, .composer.running, .composer.typed, .held-msg") || (at && /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))) return;
  served = v;
  toast(`ClaudyBot ${v} : l'application se recharge.`);
  const reg = navigator.serviceWorker && navigator.serviceWorker.controller ? await navigator.serviceWorker.getRegistration().catch(() => null) : null;
  if (reg) reg.update().catch(() => location.reload()); else setTimeout(() => location.reload(), 1200);
}

async function loadCommon() {
  const [pcs, pcStatus, ag, inbox] = await Promise.allSettled([api.pcs(), api.pcStatus(), api.agents(), api.inbox()]).then((l) => l.map((x) => (x.status === "fulfilled" ? x.value : null)));
  const patch = {};
  if (pcs) patch.pcs = pcs;
  if (pcStatus) patch.pcStatus = pcStatus;
  if (ag) Object.assign(patch, { agents: ag.agents, models: ag.models, catalog: ag.catalog || state.catalog });
  if (inbox) patch.inboxUnread = inbox.filter((n) => n.unread && !settings.readInbox.includes(n.id)).length;
  set(patch);
  freshModels(60000);   // sans attendre : la liste ci-dessus peut venir de la copie gardée sur l'appareil
}
/** Modèles à jour sans rouvrir l'app, et choix 5.5 qui suit la 5.6. */
async function freshModels(maxAge) {
  if (api.mode !== "live" || !state.me?.authed || document.visibilityState !== "visible") return;
  await syncModels(maxAge);
  if (state.catalog && followDefault()) toast(`${modelLabel(settings.model)} remplace la version que vous aviez choisie.`);
}
document.addEventListener("visibilitychange", () => freshModels(10 * 60000));
setInterval(() => freshModels(50 * 60000), 5 * 60000);


import("./richui.js").then((m) => m.startRichUI()).catch(() => {});
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  const had = !!navigator.serviceWorker.controller; let reloaded = false;
  navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((reg) => {
    reg.update().catch(() => {});
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => {});
  // nouvelle version installée : on recharge une seule fois pour afficher tous les nouveaux écrans
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had && !reloaded) { reloaded = true; location.reload(); } });
}
boot().catch((e) => { console.warn(e); toast("Démarrage incomplet : " + e.message, { kind: "err" }); });
export { route, saveCfg };
