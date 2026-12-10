// Menu « + » (2.22) : appareil photo, galerie, fichiers. Le même dans la conversation et dans l'écran Fichiers.
import { $, $$, el, sheet, haptic } from "./ui.js";
import { icon } from "./icons.js";

const APK_MANY = "1.11.0";   // avant, l'application Android perdait tout choix de plusieurs éléments
const older = (a, b) => {
  const x = a.split("."), y = b.split(".");
  for (let i = 0; i < 3; i++) { const d = (+x[i] || 0) - (+y[i] || 0); if (d) return d < 0; }
  return false;
};

/** Les trois champs cachés restent dans l'écran appelant (le menu se ferme avant que le choix revienne). */
export const addInputs = (id) => `<input type="file" id="${id}-cam" accept="image/*" capture="environment" hidden>
  <input type="file" id="${id}-img" accept="image/*" multiple hidden><input type="file" id="${id}-doc" multiple hidden>`;

export function bindAddInputs(root, id, onFiles) {
  for (const k of ["cam", "img", "doc"]) {
    $(`#${id}-${k}`, root).onchange = (e) => { const list = [...e.target.files]; e.target.value = ""; if (list.length) onFiles(list); };
  }
}

export function openAddMenu(root, id, { note = "" } = {}) {
  let apk = null;
  try { apk = window.CBNative?.version ? String(window.CBNative.version()) : null; } catch { apk = null; }
  const touch = !!apk || matchMedia("(pointer: coarse)").matches;
  const tiles = [touch && ["cam", "camera", "Appareil photo"], ["img", "image", "Galerie"], ["doc", "file", "Fichiers"]].filter(Boolean);
  const body = el(`<div class="add-menu"><div class="add-grid" style="--n:${tiles.length}">${tiles.map(([k, ic, name]) => `<button type="button" class="add-tile" data-add="${k}">${icon(ic)}<span>${name}</span></button>`).join("")}</div>
    ${note ? `<p class="note">${note}</p>` : ""}
    ${apk && older(apk, APK_MANY) ? `<p class="note add-old" role="alert">Pour choisir plusieurs éléments à la fois, installez l'application Android ${APK_MANY} (la vôtre est la ${apk.replace(/[^\d.]/g, "")}).</p>` : ""}</div>`);
  const sh = sheet({ title: "Ajouter", body, cls: "add-sheet" });
  $$("[data-add]", body).forEach((b) => (b.onclick = () => { haptic(6); sh.close(); $(`#${id}-${b.dataset.add}`, root).click(); }));
}
