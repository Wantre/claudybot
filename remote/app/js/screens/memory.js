import { api } from "../api.js";
import { $, $$, el, esc, when, skeleton, toast, haptic, sheet, confirmSheet, emptyState } from "../ui.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";
import { previewTag } from "./common.js";
import { rank, drawMap } from "../memmap.js";

const SCOPES = ["Profil", "Règles", "Préférences", "Projets"];
export async function render(root, { setBar }) {
  setBar({ title: "Mémoire", eyebrow: "Ce que Claude retient", fab: false });
  let q = "", scope = "", view = localStorage.getItem("cb.mem.view") === "map" ? "map" : "list";
  root.innerHTML = `<div class="scroll"><header class="page-head"><h1 class="display">Mémoire</h1>${previewTag(api.isPreview("memory"))}
    <p class="lede">Les faits durables que Claude relit à chaque session. Modifiables à tout moment.</p></header>
    <div class="search-wrap" role="search"><label class="search">${icon("search")}<span class="sr-only">Rechercher dans la mémoire</span><input id="mq" type="search" placeholder="Rechercher un souvenir…" autocomplete="off"></label></div>
    <div class="seg small mm-switch" role="radiogroup" aria-label="Présentation">${[["list", "Liste"], ["map", "Carte"]].map(([k, n]) => `<button type="button" role="radio" data-view="${k}" aria-checked="${view === k}" class="${view === k ? "on" : ""}">${n}</button>`).join("")}</div>
    <div class="chips" id="ms"></div><div id="ml">${skeleton(4, "card")}</div></div>
    <button type="button" class="fab show" id="madd">${icon("plus")}<span>Ajouter</span></button>`;
  const chips = () => { $("#ms", root).innerHTML = ["", ...SCOPES].map((s) => `<button type="button" class="chip ${scope === s ? "on" : ""}" aria-pressed="${scope === s}" data-s="${s}">${s || "Tout"}</button>`).join("");
    $$("#ms .chip", root).forEach((c) => c.onclick = () => { scope = c.dataset.s; chips(); load(); }); };
  async function load() {
    const ms = rank((await api.memory()).filter((m) => !scope || m.scope === scope), q);
    if (view === "map" && ms.length) { drawMap($("#ml", root), ms, SCOPES, edit); return; }
    $("#ml", root).innerHTML = ms.length ? `<ul class="mems">${ms.map((m) => `<li class="mem card s-${SCOPES.indexOf(m.scope)}">
      <span class="mem-scope">${esc(m.scope)}</span><p>${esc(m.text)}</p>
      <div class="mem-foot"><time>${when(m.updated)}</time><button type="button" class="icon-btn" data-edit="${m.id}" aria-label="Modifier">${icon("pencil")}</button><button type="button" class="icon-btn" data-del="${m.id}" aria-label="Oublier">${icon("trash")}</button></div></li>`).join("")}</ul>`
      : emptyState({ art: mascotSVG({ size: 60, cls: "sleepy" }), title: "Rien ici", text: "Aucun souvenir ne correspond." });
    $$("[data-edit]", root).forEach((b) => b.onclick = () => edit(ms.find((m) => m.id === b.dataset.edit)));
    $$("[data-del]", root).forEach((b) => b.onclick = async () => { if (await confirmSheet({ title: "Oublier ce souvenir ?", text: "Claude ne le relira plus dans les prochaines sessions.", ok: "Oublier", danger: true })) { await api.deleteMemory(b.dataset.del); toast("Oublié."); load(); } });
  }
  function edit(m = { scope: "Préférences", text: "" }) {
    const b = el(`<form class="form"><label class="lbl" for="mt">Souvenir</label><textarea id="mt" rows="4" required autofocus></textarea>
      <fieldset class="lbl-set"><legend class="lbl">Catégorie</legend><div class="seg">${SCOPES.map((s) => `<label class="seg-opt"><input type="radio" name="sc" value="${s}" ${m.scope === s ? "checked" : ""}><span>${s}</span></label>`).join("")}</div></fieldset>
      <button class="btn primary block" type="submit">${m.id ? "Enregistrer" : "Ajouter à la mémoire"}</button></form>`);
    $("#mt", b).value = m.text;
    const sh = sheet({ title: m.id ? "Modifier le souvenir" : "Nouveau souvenir", body: b });
    b.onsubmit = async (e) => { e.preventDefault(); const text = $("#mt", b).value.trim(); if (!text) return; haptic(10);
      await api.saveMemory({ ...m, text, scope: $("input[name=sc]:checked", b).value }); sh.close(); toast("Mémoire à jour."); load(); };
  }
  $$("[data-view]", root).forEach((b) => (b.onclick = () => { view = b.dataset.view; localStorage.setItem("cb.mem.view", view); haptic(5);
    $$("[data-view]", root).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", x === b); }); load(); }));
  $("#mq", root).oninput = (e) => { q = e.target.value.trim(); load(); };
  $("#madd", root).onclick = () => edit();
  chips(); await load();
}
