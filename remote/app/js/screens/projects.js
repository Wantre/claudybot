import { api } from "../api.js";
import { $, $$, esc, when, skeleton, glyph, pullToRefresh, toast } from "../ui.js";
import { icon } from "../icons.js";
import { shareProject } from "../sharesheet.js";

export async function render(root, { setBar }) {
  setBar({ title: "Projets", eyebrow: "Dossiers de travail", fab: true });
  root.innerHTML = `<div class="scroll" id="p-scroll"><header class="page-head"><h1 class="display">Projets</h1>
    <p class="lede">Chaque dossier où Claude Code a travaillé sur ce PC.</p></header>
    <ul class="projects" id="plist">${skeleton(4, "card")}</ul></div>`;
  async function load() {
    const ps = await api.projects();
    $("#plist", root).innerHTML = ps.map((p, i) => {
      const name = p.name || (p.cwd || p.id).split(/[\\/]/).filter(Boolean).pop();
      return `<li class="project card k${i % 4}">
        <div class="pj-top">${glyph(p.id, 48)}<div class="pj-id"><h2>${esc(name)}</h2><p class="mono">${esc(p.cwd || "")}</p></div></div>
        <div class="pj-stats"><span><b>${p.sessions}</b> sessions</span><span>actif ${when(p.updated)}</span>${p.read_only ? `<span class="tag lock">${icon("lock")}Lecture seule</span>` : ""}</div>
        <div class="pj-acts"><a class="btn ghost small" href="#/conversations?project=${encodeURIComponent(p.id)}">${icon("chat")}Conversations</a><a class="btn ghost small" href="#/fichiers?project=${encodeURIComponent(p.id)}&name=${encodeURIComponent(name)}">${icon("folder")}Fichiers</a>${p.cwd ? `<a class="btn ghost small" href="#/code?cwd=${encodeURIComponent(p.cwd)}&name=${encodeURIComponent(name)}">${icon("terminal")}Code</a>` : ""}
        ${p.cwd && !p.read_only ? `<button type="button" class="btn ghost small" data-share="${esc(p.cwd)}" data-name="${esc(name)}">${icon("share")}Partager</button>` : ""}
        ${p.read_only ? `<span class="btn small disabled" aria-disabled="true">${icon("lock")}Protégé</span>` : `<a class="btn primary small" href="#/chat/new?cwd=${encodeURIComponent(p.cwd || "")}&project=${encodeURIComponent(name)}">${icon("plus")}Nouvelle conversation</a>`}</div></li>`;
    }).join("") || `<li class="muted">Aucun projet trouvé.</li>`;
    $$("[data-share]", root).forEach((b) => (b.onclick = () => shareProject(b.dataset.share, b.dataset.name)));
  }
  await load().catch((e) => toast(e.message, { kind: "err" }));
  pullToRefresh($("#p-scroll", root), load);
}
