// Artefacts (2.24) : tout ce que Claude et ClaudyBot ont publié, sur tous les PC, en une galerie comme celle de claude.ai.
// Les vignettes montrent la vraie page, sans ses scripts ; l'ouvrir la fait tourner, isolée.
import { api } from "../api.js";
import { $, $$, el, esc, skeleton, when, toast, haptic, sheet } from "../ui.js";
import { icon } from "../icons.js";
import { openArtefact, artefactURL, SOURCE } from "../artifacts.js";

const FILTERS = [["", "Tous"], ["claude", "Claude"], ["claudybot", "ClaudyBot"], ["autres", "Ajoutés"]];

export async function render(root, { setBar }) {
  setBar({ title: "Artefacts", eyebrow: "Pages et documents de Claude", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll"><header class="page-head"><h1 class="display">Artefacts</h1></header>
    <div class="search-wrap" role="search"><label class="search">${icon("search")}<span class="sr-only">Chercher un artefact</span><input id="aq" type="search" placeholder="Titre, projet…" autocomplete="off"></label></div>
    <div class="chips" role="toolbar" aria-label="Filtrer">${FILTERS.map(([k, n]) => `<button type="button" class="chip ${k ? "" : "on"}" data-f="${k}" aria-pressed="${!k}">${n}</button>`).join("")}
      <button type="button" class="chip" data-add>${icon("plus")}Ajouter</button>
      <a class="chip" href="#/publiees">${icon("link")}Pages publiées</a>
      <a class="chip" href="https://claude.ai/code/artifacts" target="_blank" rel="noopener">${icon("globe")}claude.ai</a></div>
    <div id="pg">${skeleton(3, "card")}</div></div>`;
  let list = [], only = "", q = "", many = false;
  const paint = () => {
    const box = $("#pg", root);
    const shown = list.filter((a) => (!only || (only === "autres" ? ["import", "page"].includes(a.source) : a.source === only))
      && (!q || `${a.title} ${a.project || ""} ${a.description || ""}`.toLowerCase().includes(q)));
    if (!shown.length) {
      box.innerHTML = `<p class="note">${list.length ? "Aucun artefact ne correspond." : "Aucun artefact pour l'instant. Demandez à Claude : « fais-en un artefact »."}</p>`;
      return;
    }
    box.innerHTML = `<ul class="art-grid">${shown.map((a, i) => `<li><button type="button" class="art-tile" data-id="${esc(a.id)}" data-i="${i}">
      <span class="art-thumb" aria-hidden="true">${a.image ? `<img src="${esc(a.image)}" alt="">` : a.viewable ? `<iframe sandbox="" tabindex="-1" loading="lazy" referrerpolicy="no-referrer" src="${esc(artefactURL(a))}"></iframe>` : icon("layers")}</span>
      <b>${esc(a.title)}</b><small>${esc([SOURCE[a.source], many ? a.pc : "", when(a.updated)].filter(Boolean).join(" · "))}</small></button></li>`).join("")}</ul>`;
    $$("[data-i]", box).forEach((b) => (b.onclick = () => { haptic(6); openArtefact(shown[+b.dataset.i], load); }));
  };
  const load = async () => {
    try {
      const d = await api.hub.artifacts(); list = d.artifacts; many = (d.pcs || []).length > 1; paint();
    } catch (e) { $("#pg", root).innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; }
  };
  function addSheet() {
    const body = el(`<form class="form"><p class="note">Une page téléchargée depuis claude.ai (ou la vôtre) : HTML, Markdown ou SVG.</p>
      <label class="fld"><span>Fichier</span><input type="file" accept=".html,.htm,.md,.svg,text/html" required></label>
      <label class="fld"><span>Titre (facultatif)</span><input name="title" maxlength="120"></label>
      <label class="fld"><span>Lien claude.ai (facultatif)</span><input name="url" type="url" placeholder="https://claude.ai/artifact/…"></label>
      <button class="btn primary block" type="submit">${icon("check")}Ajouter</button></form>`);
    const sh = sheet({ title: "Ajouter un artefact", body });
    body.onsubmit = async (e) => {
      e.preventDefault();
      const f = $("input[type=file]", body).files[0]; if (!f) return;
      if (f.size > 15_000_000) return toast("Page trop grosse (15 Mo au plus).", { kind: "err" });
      const kind = /\.md$/i.test(f.name) ? "md" : /\.svg$/i.test(f.name) ? "svg" : "html";
      const btn = $("button[type=submit]", body); btn.disabled = true;
      try {
        await api.hub.artifactAdd({ title: body.elements.title.value.trim() || f.name.replace(/\.\w+$/, ""), content: await f.text(), kind, url: body.elements.url.value.trim() || undefined });
        sh.close(); haptic(10); toast("Artefact ajouté."); load();
      } catch (err) { toast(err.message, { kind: "err" }); btn.disabled = false; }
    };
  }
  $$("[data-f]", root).forEach((c) => (c.onclick = () => {
    only = c.dataset.f; haptic(5);
    $$("[data-f]", root).forEach((x) => { x.classList.toggle("on", x === c); x.setAttribute("aria-pressed", x === c); });
    paint();
  }));
  $("[data-add]", root).onclick = addSheet;
  $("#aq", root).oninput = (e) => { q = e.target.value.trim().toLowerCase(); paint(); };
  await load();
}
