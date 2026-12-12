// Palette Ctrl+K (⌘K sur Mac, bouton loupe sur téléphone) : aller n'importe où, ouvrir une conversation, parler à un agent,
// lancer une action, changer de profil. Recherche sans accents, mots dans le désordre ; flèches + Entrée, Échap pour fermer.
import { api } from "./api.js";
import { state } from "./state.js";
import { $, $$, el, esc, haptic, settings } from "./ui.js";
import { icon } from "./icons.js";
import { PROFILES, shapeSVG, profileSheet, applyProfile } from "./profiles.js";
import { cb } from "./claudy/api.js";
import { groupSheet, groupHref } from "./team.js";

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const SCREENS = [["Tableau", "#/", "home"], ["Conversations", "#/conversations", "chat"], ["Agents", "#/agents", "agent"], ["Projets", "#/projets", "folder"],
  ["Espace Code", "#/code", "terminal"], ["Fichiers", "#/fichiers", "file"], ["Tâches", "#/taches", "tasks"], ["Notes", "#/notes", "bulb"], ["Réunions", "#/reunions", "group"], ["Pages publiées", "#/publiees", "link"], ["Routines", "#/taches?routines", "clock"],
  ["Mémoire", "#/memoire", "brain"], ["Limites", "#/limites", "gauge"], ["Comptes", "#/comptes", "key"], ["Stockage", "#/stockage", "archive"], ["Coffre", "#/coffre", "lock"],
  ["Appareils", "#/appareils", "route"], ["Journaux", "#/journaux", "terminal"], ["Notifications", "#/notifications", "bell"], ["Réglages", "#/reglages", "gear"],
  ["Skills", "#/skills", "puzzle"], ["Pendant ton absence", "#/absence", "clock"], ["Navigateur des agents", "#/navigateur", "globe"], ["Connecteurs", "#/extensions?tab=mcp", "plug"], ["Extensions et plugins", "#/extensions?tab=plugins", "puzzle"], ["Contexte", "#/contexte", "layers"], ["Voix", "#/voix", "mic"], ["Dépenses et derniers tours", "#/couts", "gauge"], ["Artefacts", "#/artefacts", "layers"], ["Cloud Claude", "#/cloud", "globe"], ["Duel de modèles", "#/duel", "layers"], ["Échanges entre agents", "#/echanges", "route"], ["Santé des PC", "#/sante", "pc"], ["Mises à jour", "#/maj", "download"], ["Entre vos PC : synchro et sauvegardes", "#/entre-pc", "refresh"]];
const ACTIONS = [["Nouvelle conversation", "#/chat/new", "plus", "nouveau chat message"], ["Nouvelle tâche", "#/taches?new", "tasks", "ajouter todo"],
  ["Nouvelle routine", "#/taches?routines&new", "clock", "planifier cron"], ["Dicter un message", "#/chat/new?dictee=1", "mic", "voix parler"], ["Dicter mes idées", "#/notes?dicter=1", "bulb", "note idee voix"], ["Écouter une réunion", "#/reunions", "group", "enregistrer compte rendu"]];

let open = null, recent = null, recentAt = 0, groups = [];
async function loadRecent() {
  await cb.groups().then((d) => { groups = d.groups || []; }).catch(() => {});
  if (recent && Date.now() - recentAt < 60000) return recent;
  try { const r = await api.sessions({ limit: 60 }); recent = (r.sessions || r || []).slice(0, 60); recentAt = Date.now(); } catch { recent = recent || []; }
  return recent;
}

function items(q) {
  const out = [], words = norm(q).split(/\s+/).filter(Boolean);
  const ok = (...txt) => { const t = norm(txt.join(" ")); return words.every((w) => t.includes(w)); };
  const add = (sec, label, sub, ic, run, extra = "") => { if (ok(label, sub, extra, sec)) out.push({ sec, label, sub, ic, run }); };
  ACTIONS.forEach(([l, h, ic, k]) => add("Actions", l, "", icon(ic), () => (location.hash = h), k));
  add("Actions", "Nouveau groupe d'agents", "", icon("agent"), () => groupSheet(), "equipe plusieurs");
  groups.forEach((g) => add("Groupes", g.name, g.members.map((m) => m.name).join(", "), icon("agent"), () => (location.hash = groupHref(g)), "groupe equipe"));
  (state.agents || []).forEach((a) => add("Agents", `Appeler ${a.name}`, "Conversation à voix haute", icon("wave"), () => (location.hash = `#/chat/new?agent=${encodeURIComponent(a.slug)}&agentName=${encodeURIComponent(a.name)}&appel=1`), "voix telephone " + a.slug));
  (state.agents || []).forEach((a) => add("Agents", `Parler à ${a.name}`, a.purpose || a.role || "", "", () => (location.hash = `#/chat/new?agent=${encodeURIComponent(a.slug)}&agentName=${encodeURIComponent(a.name)}`), a.slug + " @" + a.name));
  (recent || []).forEach((s) => add("Conversations", s.title || "(sans titre)", (s.cwd || "").split(/[\\/]/).filter(Boolean).pop() || "", icon("chat"), () => (location.hash = "#/chat/" + encodeURIComponent(s.id)), s.last?.text || ""));
  SCREENS.forEach(([l, h, ic]) => add("Aller à", l, "", icon(ic), () => (location.hash = h)));
  PROFILES.forEach((p) => add("Profil", `Profil ${p.name}`, settings.profile === p.id || (!settings.profile && p.id === "discussion") ? "actuel" : p.what, `<span class="pshape-wrap" data-p="${p.id}">${shapeSVG(p.id, 18)}</span>`,
    () => { import("./ui.js").then(({ setSetting }) => { setSetting("profile", p.id); applyProfile(); window.dispatchEvent(new CustomEvent("cb-profile")); }); }, "espace"));
  add("Profil", "Choisir un profil…", "6 espaces", icon("layers"), () => profileSheet());
  // chercher dans tout le PC (messages, fichiers, mémoire, skills, journaux)
  const all = { sec: "Partout", label: q.trim().length > 1 ? `Chercher « ${q.trim()} » partout` : "Recherche globale", sub: "Messages, fichiers, mémoire, skills, journaux", ic: icon("search"),
    run: () => (location.hash = "#/recherche" + (q.trim() ? "?q=" + encodeURIComponent(q.trim()) : "")) };
  // sans recherche : peu de conversations, pour garder la palette courte
  if (!words.length) { let n = 0; return [all, ...out.filter((x) => x.sec !== "Conversations" || n++ < 5).filter((x) => x.sec !== "Profil" || x.label.startsWith("Choisir"))]; }
  return [...out.slice(0, 40), all];
}

export function openPalette() {
  if (open) { $("input", open.el).focus(); return; }
  haptic(6);
  const lastFocus = document.activeElement;
  const w = el(`<div class="cmdk-wrap" role="presentation"><div class="scrim" data-close></div>
    <div class="cmdk" role="dialog" aria-modal="true" aria-label="Palette de commandes">
      <div class="cmdk-in">${icon("search")}<input type="search" placeholder="Aller à, conversation, agent, action…" aria-label="Rechercher" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="cmdk-list"><kbd>Échap</kbd></div>
      <div class="cmdk-list" id="cmdk-list" role="listbox"></div>
      <p class="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> choisir</span><span><kbd>Entrée</kbd> ouvrir</span><span><kbd>Ctrl</kbd><kbd>K</kbd> palette</span></p></div></div>`);
  document.body.append(w); requestAnimationFrame(() => w.classList.add("open"));
  const inp = $("input", w), list = $(".cmdk-list", w);
  let idx = 0, cur = [];
  const paint = () => {
    cur = items(inp.value); idx = Math.min(idx, Math.max(0, cur.length - 1));
    // il reste toujours « chercher partout » : on dit quand c'est la seule piste
    const none = cur.length === 1 && cur[0].sec === "Partout" && inp.value.trim();
    let sec = "";
    list.innerHTML = (none ? `<p class="cmdk-empty">Rien pour « ${esc(inp.value.trim())} » parmi les écrans, agents et conversations.</p>` : "") + cur.map((x, i) => `${x.sec !== sec ? `<p class="cmdk-sec">${esc((sec = x.sec))}</p>` : ""}<button type="button" role="option" id="ck-${i}" class="cmdk-it ${i === idx ? "on" : ""}" aria-selected="${i === idx}" data-i="${i}">
      <span class="cmdk-ic">${x.ic || icon("agent")}</span><span class="cmdk-main"><b>${esc(x.label)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ""}</span></button>`).join("");
    inp.setAttribute("aria-activedescendant", "ck-" + idx);
    $$(".cmdk-it", list).forEach((b) => (b.onclick = () => go(+b.dataset.i)));
    $(".cmdk-it.on", list)?.scrollIntoView({ block: "nearest" });
  };
  const close = () => { if (!open) return; open = null; w.classList.remove("open"); setTimeout(() => w.remove(), 140); removeEventListener("hashchange", close); lastFocus && lastFocus.focus?.({ preventScroll: true }); };
  const go = (i) => { const x = cur[i]; if (!x) return; haptic(8); close(); setTimeout(() => x.run(), 10); };
  inp.addEventListener("input", () => { idx = 0; paint(); });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); idx = (idx + 1) % Math.max(1, cur.length); paint(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); idx = (idx - 1 + cur.length) % Math.max(1, cur.length); paint(); }
    else if (e.key === "Enter") { e.preventDefault(); go(idx); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  $("[data-close]", w).onclick = close;
  // un écran qui se charge derrière (focus automatique du champ de message) ne doit pas voler la saisie
  inp.addEventListener("blur", () => setTimeout(() => { if (open && !w.contains(document.activeElement)) inp.focus({ preventScroll: true }); }, 0));
  addEventListener("hashchange", close);
  open = { el: w, close };
  paint(); inp.focus({ preventScroll: true });
  loadRecent().then(() => open && paint());
}
export const closePalette = () => open && open.close();

export function bindPalette() {
  addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); open ? open.close() : openPalette(); }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "g") { e.preventDefault(); closePalette(); groupSheet(); }
  });
}
