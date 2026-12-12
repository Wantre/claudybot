// 6 profils (plan, section « Un parcours par profil ») : chacun met son espace au centre de la barre du téléphone
// et en tête de la barre latérale du PC, avec sa forme et sa couleur. Le Tableau reste toujours le premier onglet.
import { $$, el, esc, settings, setSetting, sheet, haptic, toast } from "./ui.js";

export const PROFILES = [
  { id: "discussion", name: "Discussion", tab: ["conversations", "#/conversations", "chat", "Conversations"], color: "var(--terra)", what: "Conversations au centre : poser une question, dicter, reprendre un fil." },
  { id: "code", name: "Code", tab: ["projets", "#/code", "terminal", "Code"], color: "var(--sage)", what: "Espace Code au centre : projets, diff, terminal, git." },
  { id: "documents", name: "Documents", tab: ["stockage", "#/stockage", "archive", "Documents"], color: "var(--ochre)", what: "Fichiers et emplacements au centre : retrouver, prévisualiser, partager." },
  { id: "agents", name: "Agents", tab: ["agents", "#/agents", "agent", "Agents"], color: "var(--plum)", what: "Vos agents au centre : leur parler, les créer, les mentionner avec @." },
  { id: "taches", name: "Tâches", tab: ["taches", "#/taches", "tasks", "Tâches"], color: "var(--indigo)", what: "Tâches et routines au centre : ce qui avance, ce qui tourne tout seul." },
  { id: "appareils", name: "Appareils", tab: ["appareils", "#/appareils", "route", "Appareils"], color: "#3f8f88", what: "Vos PC au centre : état, voyants, réveil, journaux." },
];
// une forme par profil : quart de cercle, carré, rectangles empilés, losange, barres, anneaux
const SHAPE = {
  discussion: `<path d="M5 19V5a14 14 0 0 1 14 14z"/>`,
  code: `<rect x="5" y="5" width="14" height="14" rx="2"/>`,
  documents: `<rect x="4" y="8" width="13" height="11" rx="1.5"/><rect x="7" y="4" width="13" height="11" rx="1.5" opacity=".55"/>`,
  agents: `<path d="M12 3 21 12 12 21 3 12z"/>`,
  taches: `<rect x="4" y="13" width="4" height="7" rx="1"/><rect x="10" y="8" width="4" height="12" rx="1"/><rect x="16" y="4" width="4" height="16" rx="1"/>`,
  appareils: `<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="12" cy="12" r="3.2"/>`,
};
export const shapeSVG = (id, size = 18) => `<svg class="pshape" viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor" aria-hidden="true" focusable="false">${SHAPE[id] || SHAPE.discussion}</svg>`;
export const profile = () => PROFILES.find((p) => p.id === settings.profile) || PROFILES[0];

/** Ordre des onglets : Tableau, l'espace du profil, puis les autres (les 5 premiers sont visibles d'emblée sur téléphone, le reste en faisant glisser la barre). */
export function tabOrder(TABS) {
  const p = profile(), home = TABS[0], lead = [...p.tab, "prof"];
  const pool = ["conversations", "agents", "projets", "taches"].filter((id) => id !== p.tab[0]).map((id) => TABS.find((t) => t[0] === id)).filter(Boolean);
  const mobile = [home, lead, ...pool.slice(0, 3).map((t) => [t[0], t[1], t[2], t[3], ""])];
  const used = new Set(mobile.map((t) => t[0]));
  return [...mobile, ...TABS.filter((t) => !used.has(t[0])).map((t) => [t[0], t[1], t[2], t[3], "desk"])];
}
export function applyProfile() { const p = profile(); document.documentElement.dataset.profile = p.id; document.documentElement.style.setProperty("--prof", p.color); }

export function profileSheet(after) {
  const cur = profile().id;
  const body = el(`<div class="prof-list" role="radiogroup" aria-label="Profil">${PROFILES.map((p) => `<button type="button" role="radio" aria-checked="${p.id === cur}" class="prof-card ${p.id === cur ? "on" : ""}" data-p="${p.id}">
      <span class="prof-shape">${shapeSVG(p.id, 22)}</span><span class="prof-main"><b>${esc(p.name)}</b><small>${esc(p.what)}</small></span></button>`).join("")}
    <p class="note">Le profil choisit l'espace placé au centre de la barre de navigation. Tout reste accessible depuis Ctrl+K.</p></div>`);
  const sh = sheet({ title: "Profil", sub: "Votre espace principal", body, onClose: after });
  $$(".prof-card", body).forEach((b) => (b.onclick = () => {
    haptic(8); setSetting("profile", b.dataset.p); applyProfile(); window.dispatchEvent(new CustomEvent("cb-profile"));
    toast(`Profil « ${profile().name} » : ${profile().tab[3]} au centre.`); sh.close();
  }));
  return sh;
}
