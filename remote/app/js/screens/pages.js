// Pages gardées (2.20) : les artefacts que Monsieur a voulu retrouver, avec leurs versions.
import { api } from "../api.js";
import { $, $$, esc, skeleton, when } from "../ui.js";
import { icon } from "../icons.js";
import { openSaved } from "../artifacts.js";

const KIND = { html: ["Page web", "globe"], svg: ["Dessin", "image"], md: ["Document", "file"] };

export async function render(root, { setBar }) {
  setBar({ title: "Pages", eyebrow: "Artefacts", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll"><header class="page-head"><h1 class="display">Pages gardées</h1>
    <p class="lede">Dans une réponse, touchez « Aperçu » sur un bloc HTML, SVG ou Markdown, puis « Garder ».</p></header><div id="pg">${skeleton(3, "card")}</div></div>`;
  const load = async () => {
    const box = $("#pg", root);
    let list;
    try { list = await api.lab.pages(); } catch (e) { box.innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; return; }
    box.innerHTML = list.length ? `<ul class="set-list">${list.map((p) => `<li><button type="button" class="set-row" data-id="${p.id}"><span class="set-ic">${icon((KIND[p.kind] || KIND.html)[1])}</span>
      <span class="set-main"><b>${esc(p.title)}</b><small>${(KIND[p.kind] || KIND.html)[0]} · ${esc(when(p.updated))}${p.versions.length > 1 ? ` · ${p.versions.length} versions` : ""}</small></span>${icon("chev")}</button></li>`).join("")}</ul>`
      : `<p class="note">Aucune page gardée pour l'instant.</p>`;
    $$("[data-id]", box).forEach((b) => (b.onclick = () => openSaved(b.dataset.id, load)));
  };
  await load();
}
