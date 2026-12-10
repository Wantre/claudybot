// Import : Grok Bot, OpenBot ou un dossier. Aperçu d'abord (rien n'est écrit), puis import, avec retour arrière.
import { $, $$, el, esc, toast, haptic, confirmSheet, when } from "../ui.js";
import { icon } from "../icons.js";
import { cb, fmtBytes } from "../claudy/api.js";

const KIND = { agent: "Agents", "claude-agent": "Agents Claude Code", skill: "Skills", memory: "Mémoires", conversation: "Conversations", "conversation-md": "Conversations (copie lisible)", project: "Projets", "project-roots": "Projets repérés", report: "Rapport" };
const FMT = { grokbot: "Grok Bot", openbot: "OpenBot", folder: "Dossier", zip: "Archive zip" };

export function planTable(p) {
  return `<table class="daytab cb-plan-t"><thead><tr><th>Type</th><th>Nouveau</th><th>Mis à jour</th><th>Déjà là</th></tr></thead><tbody>${Object.entries(p.counts || {}).map(([k, v]) =>
    `<tr><td>${esc(KIND[k] || k)}</td><td><b>${v["nouveau"] || 0}</b></td><td>${v["mise à jour"] || 0}</td><td class="muted">${v["identique"] || 0}</td></tr>`).join("")}</tbody></table>
    ${p.skipped ? `<p class="note">${p.skipped} élément(s) ignoré(s) : ${esc((p.skipped_examples || []).slice(0, 4).map((x) => x.why).filter((v, i, a) => a.indexOf(v) === i).join(", "))}.</p>` : ""}`;
}

export async function render(root, { setBar }) {
  setBar({ title: "Importer", eyebrow: "ClaudyBot", back: true, actions: false, tabbar: false });
  let src = [], hist = [], plan = null, busy = false;
  const load = async () => { [src, hist] = await Promise.all([cb.importSources().then((d) => d.sources).catch(() => []), cb.importHistory().then((d) => d.imports).catch(() => [])]); paint(); };
  const paint = () => {
    root.innerHTML = `<div class="scroll cb-page">
      <header class="cb-hero"><div class="cb-geo" aria-hidden="true"><i class="c1"></i><i class="c2"></i><i class="c3"></i></div>
        <p class="eyebrow">Grok Bot · OpenBot · dossier</p><h1 class="display">Tout rapatrier</h1>
        <p class="lede">Agents, skills, mémoires, projets et conversations. Un aperçu d'abord : rien n'est écrit avant votre accord, et chaque import s'annule.</p></header>
      <section class="sec"><div class="sec-head"><h2 class="sec-title">Sources trouvées sur ce PC</h2></div><ul class="set-card">
        ${src.map((s) => `<li><button class="set-row" data-src="${esc(s.path)}"><span class="set-ic">${icon(s.format === "zip" ? "archive" : "folder")}</span><span class="set-main"><b class="mono">${esc(s.path)}</b><small>${esc(FMT[s.format] || s.format)}${s.size ? " · " + fmtBytes(s.size) : ""}</small></span>${icon("chev")}</button></li>`).join("") || `<li class="set-row static"><span class="set-main"><small>Aucune source repérée automatiquement. Indiquez un chemin ci-dessous.</small></span></li>`}</ul>
        <form class="form cb-path" id="cb-path"><label class="lbl">Chemin sur le PC<input class="input mono" name="p" placeholder="W:\\Export-Agents" required></label><button class="btn">Aperçu</button></form></section>
      <section class="sec" id="cb-plan">${plan ? `<div class="card cb-plan-c"><p class="eyebrow">${esc(FMT[plan.format] || plan.format)} · ${plan.total} éléments</p><p class="mono small">${esc(plan.source)}</p>${planTable(plan)}
        <div class="row-btns"><button class="btn primary" id="cb-apply">${icon("check")}<span>Importer</span></button><button class="btn ghost" id="cb-cancel">Annuler</button></div></div>` : ""}</section>
      ${hist.length ? `<section class="sec"><div class="sec-head"><h2 class="sec-title">Imports précédents</h2></div><ul class="set-card">${hist.slice().reverse().map((h) => `<li class="set-row static"><span class="set-ic">${icon("layers")}</span><span class="set-main"><b>${esc(FMT[h.format] || h.format)} · ${h.created} créés${h.replaced ? `, ${h.replaced} remplacés` : ""}</b><small>${esc(when(h.ts))}${h.rolled_back ? " · annulé" : ""}</small></span>${h.rolled_back ? "" : `<button class="btn small ghost" data-rb="${esc(h.id)}">Annuler</button>`}</li>`).join("")}</ul></section>` : ""}
    </div>`;
    const preview = async (path) => {
      if (busy) return; busy = true; $("#cb-plan", root).innerHTML = `<div class="sk sk-card"></div><p class="note" role="status">Analyse de ${esc(path)}…</p>`;
      try { plan = await cb.importPlan(path); } catch (e) { toast(e.message, { kind: "err" }); plan = null; }
      busy = false; paint();
    };
    $$("[data-src]", root).forEach((b) => (b.onclick = () => preview(b.dataset.src)));
    $("#cb-path", root).onsubmit = (e) => { e.preventDefault(); preview(new FormData(e.target).get("p").trim()); };
    if (plan) {
      $("#cb-cancel", root).onclick = () => { plan = null; paint(); };
      $("#cb-apply", root).onclick = async () => {
        const b = $("#cb-apply", root); b.disabled = true; b.textContent = "Import…";
        try { const r = await cb.importApply(plan.id); haptic([10, 40, 10]); toast(`Import terminé : ${r.created} créés, ${r.replaced} remplacés.`); plan = null; await load(); } catch (e) { toast(e.message, { kind: "err" }); b.disabled = false; }
      };
    }
    $$("[data-rb]", root).forEach((b) => (b.onclick = async () => {
      if (!(await confirmSheet({ title: "Annuler cet import ?", text: "Les fichiers créés sont retirés et ceux remplacés sont restaurés.", ok: "Annuler l'import", danger: true }))) return;
      try { const r = await cb.importRollback(b.dataset.rb); toast(`${r.removed} retirés, ${r.restored} restaurés.`); load(); } catch (e) { toast(e.message, { kind: "err" }); }
    }));
  };
  root.innerHTML = `<div class="scroll"><div class="sk sk-card"></div></div>`;
  await load();
}
