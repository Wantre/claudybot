// Tableaux (2.33) : sur un petit écran, aucun mot n'est coupé. Le tableau défile sur le côté (première colonne fixe, bord estompé tant qu'il
// reste à lire), s'ouvre en plein écran avec zoom, ou se lit en fiches : une carte par ligne. Le choix « fiches » est retenu.
import { $, el, haptic } from "./ui.js";
import { icon } from "./icons.js";

const KEY = "cbr.tables";
const cards = () => localStorage.getItem(KEY) === "cards";
export function applyTables() { document.documentElement.dataset.tables = cards() ? "cards" : "grid"; }
applyTables();

const plain = (h) => String(h).replace(/<[^>]*>/g, "").replace(/&[a-z#0-9]+;/gi, "x");
/** Habille un tableau déjà échappé : head et rows sont des listes de HTML sûr. */
export function tableHTML(head, rows, cls = "") {
  const wide = head.reduce((a, h, i) => a + Math.min(26, Math.max(plain(h).length, ...rows.map((r) => plain(r[i] || "").length))) + 3, 0) > 40;   // ne tient pas dans la largeur d'un téléphone
  const word = Math.min(26, Math.max(0, ...[head, ...rows].map((r) => Math.max(0, ...plain(r[0] || "").split(/[\s/-]+/).map((x) => x.length)))));   // le plus long mot de la colonne fixe : elle s'élargit pour ne pas le couper
  const label = (i) => plain(head[i] || "").replace(/"/g, "&quot;");
  return `<div class="tbl-x${wide ? " wide" : ""}" data-cols="${head.length}"><div class="table-wrap" tabindex="0"><table${cls ? ` class="${cls}"` : ""}${word > 12 ? ` data-w="${word > 21 ? 3 : word > 16 ? 2 : 1}"` : ""}><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead>`
    + `<tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td data-l="${label(i)}"><div>${c}</div></td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    + (wide ? `<div class="tbl-acts"><button type="button" data-tbl="full">${icon("expand")}<span>Plein écran</span></button><button type="button" data-tbl="cards">${icon("layers")}<span class="t-c">Voir en fiches</span><span class="t-g">Voir en tableau</span></button></div>` : "") + `</div>`;
}

function fullscreen(src) {
  const last = document.activeElement;
  const v = el(`<div class="tblv" role="dialog" aria-modal="true" aria-label="Tableau en plein écran"><header><button type="button" class="icon-btn" data-x aria-label="Fermer">${icon("back")}</button><b>Tableau</b>
    <button type="button" class="icon-btn" data-z="-1" aria-label="Réduire le texte">A−</button><button type="button" class="icon-btn" data-z="1" aria-label="Agrandir le texte">A+</button></header><div class="tblv-b md" tabindex="0"></div></div>`);
  const body = $(".tblv-b", v); body.append(src.cloneNode(true));
  let z = 1; const zoom = (n) => { z = Math.min(2.4, Math.max(0.55, n)); body.style.setProperty("--tz", z.toFixed(3)); };
  const close = () => { if (!v.isConnected) return; v.remove(); removeEventListener("hashchange", close); removeEventListener("keydown", key, true); last && last.focus && last.focus({ preventScroll: true }); };
  const key = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  $("[data-x]", v).onclick = () => { haptic(6); close(); };
  v.querySelectorAll("[data-z]").forEach((b) => (b.onclick = () => { haptic(4); zoom(z * (b.dataset.z > 0 ? 1.18 : 1 / 1.18)); }));
  let d0 = 0, z0 = 1; const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);   // deux doigts : zoom
  body.addEventListener("touchstart", (e) => { if (e.touches.length === 2) { d0 = dist(e.touches); z0 = z; } }, { passive: true });
  body.addEventListener("touchmove", (e) => { if (e.touches.length === 2 && d0) { e.preventDefault(); zoom(z0 * dist(e.touches) / d0); } }, { passive: false });
  body.addEventListener("touchend", (e) => { if (e.touches.length < 2) d0 = 0; }, { passive: true });
  addEventListener("hashchange", close); addEventListener("keydown", key, true);
  document.body.append(v); $("[data-x]", v).focus();
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-tbl]"); if (!b) return;
  haptic(6);
  if (b.dataset.tbl === "full") return fullscreen(b.closest(".tbl-x").querySelector("table"));
  const top = b.getBoundingClientRect().top;
  localStorage.setItem(KEY, cards() ? "grid" : "cards"); applyTables();
  const sc = b.closest(".chat-scroll") || document.scrollingElement; if (sc) sc.scrollTop += b.getBoundingClientRect().top - top;   // le bouton touché reste sous le doigt
});
