// Fichiers d'un projet : vignettes, aperçu plein écran, téléchargement / partage, ajout depuis le téléphone (photo, galerie, fichier).
import { api } from "../api.js";
import { $, $$, el, esc, toast, haptic, skeleton, when } from "../ui.js";
import { icon } from "../icons.js";
import { item, kindOf, KIND_ICON, fmtSize, openViewer } from "../media.js";
import { addInputs, bindAddInputs, openAddMenu } from "../addmenu.js";

export async function render(root, { query, setBar }) {
  const project = query.get("project") || undefined, cwd = query.get("cwd") || undefined; let path = query.get("path") || "";
  const name = query.get("name") || (cwd || project || "").split(/[\\/]/).filter(Boolean).pop() || "Projet";
  setBar({ title: "Fichiers", eyebrow: name, back: true, actions: false });
  root.innerHTML = `<div class="scroll cb-page cb-files">
    <nav class="cb-crumbs" id="crumbs" aria-label="Dossier"></nav>
    <div class="cb-files-acts">
      <button type="button" class="btn small primary" id="up-add" aria-haspopup="dialog">${icon("plus")}<span>Ajouter</span></button>
      ${addInputs("up")}
      <button type="button" class="btn small ghost" id="grid-t" aria-pressed="false">${icon("layers")}<span>Vignettes</span></button>
    </div>
    <ul class="cb-flist" id="fl">${skeleton(6, "row")}</ul></div>`;
  const fl = $("#fl", root); let grid = localStorage.getItem("cb.files.grid") === "1";
  const go = (p) => { path = p; const u = new URLSearchParams(query); p ? u.set("path", p) : u.delete("path"); history.replaceState(null, "", "#/fichiers?" + u.toString()); load(); };
  async function load(fresh) {
    const parts = path ? path.split("/") : [];
    $("#crumbs", root).innerHTML = [`<button type="button" data-p="">${icon("folder")}${esc(name)}</button>`, ...parts.map((s, i) => `<button type="button" data-p="${esc(parts.slice(0, i + 1).join("/"))}">${esc(s)}</button>`)].join(`<span aria-hidden="true">›</span>`);
    $$("#crumbs [data-p]", root).forEach((b) => (b.onclick = () => go(b.dataset.p)));
    let d; try { d = await api.files({ project, cwd, path, fresh }); } catch (e) { fl.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
    const es = d.entries || []; fl.classList.toggle("grid", grid); $("#grid-t", root).setAttribute("aria-pressed", String(grid));
    const files = es.filter((x) => !x.dir).map((x) => item({ name: x.name, project, cwd, file: (path ? path + "/" : "") + x.name, size: x.size }));
    const viewable = files;
    fl.innerHTML = es.length ? es.map((x) => {
      if (x.dir) return `<li><button type="button" class="cb-frow" data-dir="${esc(x.name)}"><span class="cb-fic dir">${icon("folder")}</span><span class="cb-fmain"><b>${esc(x.name)}</b><small>dossier</small></span>${icon("chev")}</button></li>`;
      const it = files.find((f) => f.name === x.name); const k = kindOf(x.name);
      return `<li><button type="button" class="cb-frow" data-file="${esc(x.name)}">${k === "image" ? `<span class="cb-fic img"><img src="${esc(it.url)}" alt="" loading="lazy" decoding="async"></span>` : `<span class="cb-fic k-${k}">${icon(KIND_ICON[k])}</span>`}
        <span class="cb-fmain"><b>${esc(x.name)}</b><small>${esc(fmtSize(x.size))}${x.mtime ? " · " + esc(when(x.mtime)) : ""}</small></span></button></li>`;
    }).join("") : `<li class="cb-empty">${icon("folder")}<p>Dossier vide.</p></li>`;
    $$("[data-dir]", fl).forEach((b) => (b.onclick = () => go((path ? path + "/" : "") + b.dataset.dir)));
    $$("[data-file]", fl).forEach((b) => (b.onclick = () => openViewer(viewable, viewable.findIndex((f) => f.name === b.dataset.file))));
  }
  $("#grid-t", root).onclick = () => { grid = !grid; localStorage.setItem("cb.files.grid", grid ? "1" : "0"); haptic(4); load(); };
  const b64 = (f) => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => ko(r.error); r.readAsDataURL(f); });
  const up = async (fs) => {
    let done = 0; const failed = [];
    for (const [i, f] of fs.entries()) {
      if (f.size > 50 * 1048576) { failed.push(`${f.name} dépasse 50 Mo`); continue; }
      const nm = f.name && f.name !== "image.jpg" ? f.name : `photo-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}${i ? "-" + i : ""}.jpg`;
      if (fs.length > 1) toast(`Envoi ${i + 1} sur ${fs.length}…`, { id: "envoi" });
      try { await api.saveFile({ project, cwd, dir: path, name: nm, data: await b64(f) }); done++; }
      catch (err) { failed.push(`${nm} : ${err.message}`); }
    }
    if (failed.length) toast(`Non ajouté : ${failed.join(", ")}.`, { kind: "err", ms: 6000 });
    else { toast(done > 1 ? `${done} fichiers ajoutés.` : "Fichier ajouté."); haptic([8, 30, 8]); }
    load(true);
  };
  $("#up-add", root).onclick = () => openAddMenu(root, "up", { note: "Le fichier est copié dans le dossier ouvert, 50 Mo au plus." });
  bindAddInputs(root, "up", up);
  load();
}
