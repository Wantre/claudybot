// Tâches et routines (2.14.0) : vrais boutons « Nouvelle tâche » / « Nouvelle routine », éditeurs complets,
// statuts bloquée / à relire, échéances, routines créées par les agents visibles et réversibles.
import { locale } from "../i18n.js";
import { api } from "../api.js";
import { mailFields } from "../mailbox.js";
import { $, $$, el, esc, when, skeleton, toast, haptic, pullToRefresh, sheet, confirmSheet, emptyState } from "../ui.js";
import { icon } from "../icons.js";
import { MODEL_META, previewTag } from "./common.js";

const ST = [["doing", "En cours"], ["blocked", "Bloquées"], ["review", "À relire"], ["todo", "À faire"], ["done", "Fait"]];
const COLS = [["todo", "À faire"], ["doing", "En cours"], ["blocked", "Bloquées"], ["review", "À relire"], ["done", "Fait"]];   // ordre du kanban
const prName = (u) => { const m = String(u || "").match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/); return m ? `${m[1]} · PR ${m[2]}` : "PR"; };
const PR_ST = { OPEN: "Ouverte", MERGED: "Fusionnée", CLOSED: "Fermée", DRAFT: "Brouillon" };
const TRIG = [["none", "Aucun"], ["file", "Fichier ou dossier"], ["webhook", "Webhook"], ["turn", "Fin d'un tour"], ["pc", "PC en ligne"], ["mail", "E-mail reçu"]];
const ST_ONE = { todo: "À faire", doing: "En cours", blocked: "Bloquée", review: "À relire", done: "Faite" };
const noteTxt = (t) => String(t).replace(/^\[(todo|doing|blocked|review|done)\]\s*/, (_, k) => `Statut : ${ST_ONE[k]}, `);
const DAYS = [["1", "lundi"], ["2", "mardi"], ["3", "mercredi"], ["4", "jeudi"], ["5", "vendredi"], ["6", "samedi"], ["0", "dimanche"]];
// PC où la routine tourne : nom d'hôte Windows (core/routines.runs_here), ou « any ».
let PCS = [["any", "N'importe lequel (celui qui est allumé)"]];   // complété par les PC déclarés dans la configuration
const fmtNext = (iso) => new Date(iso).toLocaleString(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const ACT = { "routine-save": "Modifiée", "routine-create": "Créée", "routine-delete": "Supprimée", "routine-restore": "Restaurée", "routine-revert": "Version précédente rétablie", "routine-enable": "Activée", "routine-disable": "Coupée" };

// Horaire cron <-> réglages simples de l'éditeur
function parseSched(s) {
  s = String(s || "").trim();
  let m = s.match(/^@every (\d+)([mh])$/);
  if (m) return { kind: "every", n: +m[1], unit: m[2] };
  m = s.match(/^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/);
  if (m) { const hm = `${m[2].padStart(2, "0")}:${m[1].padStart(2, "0")}`; return m[3] === "*" ? { kind: "daily", hm } : m[3] === "1-5" ? { kind: "weekdays", hm } : { kind: "weekly", hm, day: m[3] }; }
  return { kind: "cron", expr: s || "0 8 * * *" };
}
function buildSched(f) {
  const [h, mi] = (f.hm || "08:00").split(":").map((x) => +x);
  if (f.kind === "every") return `@every ${Math.max(1, +f.n || 30)}${f.unit === "h" ? "h" : "m"}`;
  if (f.kind === "daily") return `${mi} ${h} * * *`;
  if (f.kind === "weekdays") return `${mi} ${h} * * 1-5`;
  if (f.kind === "weekly") return `${mi} ${h} * * ${f.day ?? "1"}`;
  return (f.expr || "").trim();
}

export async function render(root, { setBar, query }) {
  let tab = query.has("routines") ? "routines" : "taches";
  let board = { tasks: [], agents: [] };
  let view = localStorage.getItem("cb.tasks.view") === "board" ? "board" : "list";
  const bar = () => setBar({ title: "Tâches", eyebrow: "Travail et automatisations",
    fab: tab === "taches" ? { label: "Nouvelle tâche", onClick: () => taskSheet() } : { label: "Nouvelle routine", onClick: () => routineSheet() } });
  bar();
  root.innerHTML = `<div class="scroll" id="t-scroll"><header class="page-head"><h1 class="display">Tâches <em>&amp;</em> routines</h1>${previewTag(api.isPreview("tasks"))}</header>
    <div class="seg big" role="tablist" aria-label="Vue">
      <button type="button" role="tab" id="tab-t" aria-controls="tp" data-tab="taches">Tâches</button>
      <button type="button" role="tab" id="tab-r" aria-controls="tp" data-tab="routines">Routines</button></div>
    <div id="tp" role="tabpanel" tabindex="-1">${skeleton(4)}</div></div>`;
  const paintTabs = () => $$("[role=tab]", root).forEach((b) => { const on = b.dataset.tab === tab; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1; });
  const go = (t) => { tab = t; paintTabs(); bar(); load(); };
  $$("[role=tab]", root).forEach((b) => {
    b.onclick = () => { haptic(5); go(b.dataset.tab); };
    b.onkeydown = (e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { go(tab === "taches" ? "routines" : "taches"); $(`[data-tab=${tab}]`, root).focus(); } };
  });
  const tp = $("#tp", root);

  // ------------------------------------------------------------ tâches
  const agentName = (slug) => (board.agents.find((a) => a.slug === slug) || {}).name || slug;
  const taskRow = (t) => `<li class="task ${t.status}${t.overdue ? " late" : ""}">
      <button type="button" class="check ${t.status === "done" ? "on" : ""}" data-id="${esc(t.id)}" role="checkbox" aria-checked="${t.status === "done"}" aria-label="Faite : ${esc(t.title)}">${icon("check")}</button>
      <button type="button" class="task-main" data-open="${esc(t.id)}"><span class="task-t">${esc(t.title)}</span><span class="task-m"><span>${esc(t.project || "")}</span>${t.agent ? `<span>· ${esc(agentName(t.agent))}</span>` : ""}${t.due && t.status !== "done" ? `<span class="due${t.overdue ? " over" : ""}">${icon("clock")}${t.overdue ? "en retard · " : ""}${esc(t.due)}</span>` : ""}${t.desc || (t.notes || []).length ? `<span class="t-more" aria-label="avec des détails">${icon("file")}</span>` : ""}</span></button>
      ${t.status === "doing" ? `<span class="pulse" role="img" aria-label="en cours"></span>` : ""}${t.pr ? `<a class="chip task-pr" href="${esc(t.pr)}" target="_blank" rel="noopener">${icon("branch")}PR</a>` : ""}</li>`;
  const taskLinks = (t) => (t.session || t.pr ? `<p class="kb-links">${t.session ? `<a class="chip" href="#/chat/${encodeURIComponent(t.session)}">${icon("chat")}${t.running ? "Suivre" : "Conversation"}</a>` : ""}${t.pr ? `<a class="chip" href="${esc(t.pr)}" target="_blank" rel="noopener">${icon("branch")}${esc(prName(t.pr))}</a>` : ""}</p>` : "");
  async function loadTasks() {
    board = await api.tasksBoard();
    const ts = board.tasks;
    if (!ts.length) {
      tp.innerHTML = emptyState({ title: "Aucune tâche", text: "Notez ce qui reste à faire, pour vous ou pour un agent. Les agents ajoutent aussi les leurs ici." }) +
        `<button type="button" class="btn primary block" data-new>${icon("plus")}Nouvelle tâche</button>`;
      $("[data-new]", tp).onclick = () => taskSheet();
      return;
    }
    const n = ts.filter((t) => t.status === "done").length, late = ts.filter((t) => t.overdue).length;
    tp.innerHTML = `<div class="progress card"><div><p class="u-label">Avancement${late ? ` · <span class="due over">${late} en retard</span>` : ""}</p><p class="u-big">${n}<small> / ${ts.length}</small></p></div>
      <div class="prog-track" role="progressbar" aria-valuemin="0" aria-valuemax="${ts.length}" aria-valuenow="${n}" aria-label="Tâches faites"><i class="w${Math.round((n / (ts.length || 1)) * 10)}"></i></div></div>
      <div class="seg small kb-switch" role="radiogroup" aria-label="Présentation">${[["list", "Liste"], ["board", "Tableau"]].map(([k, l]) => `<button type="button" role="radio" data-view="${k}" aria-checked="${view === k}" class="${view === k ? "on" : ""}">${l}</button>`).join("")}</div>` +
      (view === "board"
        ? `<div class="kb" tabindex="0" aria-label="Tableau des tâches">${COLS.map(([k, label]) => { const list = ts.filter((t) => t.status === k);
            return `<section class="kb-col"><h2 class="group">${label} <span class="count">${list.length}</span></h2><ul class="kb-cards">${list.map((t) => `<li class="kb-card${t.overdue ? " late" : ""}"><button type="button" class="kb-open" data-open="${esc(t.id)}"><b>${esc(t.title)}</b><small>${esc(t.id)}${t.agent ? " · " + esc(agentName(t.agent)) : ""}${t.due && t.status !== "done" ? " · " + esc(t.due) : ""}</small></button>
              ${taskLinks(t)}</li>`).join("") || `<li class="kb-empty">Rien</li>`}</ul></section>`; }).join("")}</div>`
        : ST.map(([k, label]) => { const list = ts.filter((t) => t.status === k); if (!list.length) return "";
            return `<h2 class="group">${label} <span class="count">${list.length}</span></h2><ul class="tasks">${list.map(taskRow).join("")}</ul>`; }).join(""));
    $$("[data-view]", tp).forEach((b) => (b.onclick = () => { view = b.dataset.view; localStorage.setItem("cb.tasks.view", view); haptic(5); loadTasks(); }));
    $$(".check", tp).forEach((b) => b.onclick = async () => { haptic(10); b.classList.toggle("on"); try { await api.taskOp({ action: "toggle", id: b.dataset.id }); } catch (e) { toast(e.message, { kind: "err" }); } setTimeout(load, 240); });
    $$("[data-open]", tp).forEach((b) => b.onclick = () => taskSheet(ts.find((t) => t.id === b.dataset.open)));
  }

  function taskSheet(t = null) {
    const isNew = !t; t = t || { status: "todo", title: "", project: "", tag: "", agent: "", due_date: "", desc: "", notes: [] };
    const projects = [...new Set(board.tasks.map((x) => x.project).filter(Boolean))];
    const body = el(`<form class="form task-ed" novalidate>
      <label class="fld"><span>Titre</span><input name="title" maxlength="200" required autofocus placeholder="Ex. : Relire le contrat de location"></label>
      <div class="fld"><span id="st-l">Statut</span><div class="seg small wrap" role="radiogroup" aria-labelledby="st-l">${Object.entries(ST_ONE).map(([k, n]) => `<button type="button" role="radio" data-st="${k}" aria-checked="${t.status === k}" class="${t.status === k ? "on" : ""}">${n}</button>`).join("")}</div></div>
      <div class="fld-row"><label class="fld"><span>Projet</span><input name="tag" maxlength="60" list="tk-proj" placeholder="ClaudyBot"><datalist id="tk-proj">${projects.map((p) => `<option value="${esc(p)}">`).join("")}</datalist></label>
        <label class="fld"><span>Échéance</span><input name="due" type="date"></label></div>
      <label class="fld"><span>Confiée à</span><select name="agent" class="input"><option value="">Vous</option>${board.agents.map((a) => `<option value="${esc(a.slug)}">${esc(a.name)}</option>`).join("")}</select></label>
      <label class="fld"><span>Description</span><textarea name="desc" rows="3" maxlength="4000" placeholder="Le contexte, ce qui compte, où sont les fichiers…"></textarea></label>
      ${isNew ? "" : `<div class="fld"><span>Notes</span>${(t.notes || []).length ? `<ul class="tk-notes">${t.notes.slice().reverse().map((x) => { const m = String(x).match(/^(\S+T\S+)\s+([\s\S]*)$/); return `<li>${m ? `<time>${esc(when(m[1]))}</time>` : ""}${esc(noteTxt(m ? m[2] : x))}</li>`; }).join("")}</ul>` : `<p class="note">Aucune note pour l'instant.</p>`}
        <div class="tk-addnote"><input class="input" name="note" maxlength="2000" placeholder="Ajouter une note…" aria-label="Nouvelle note"><button type="button" class="btn ghost small" data-note>${icon("plus")}Ajouter</button></div></div>`}
      ${isNew ? "" : `<label class="fld"><span>Pull request</span><input name="pr" maxlength="300" inputmode="url" placeholder="https://github.com/…/pull/12" value="${esc(t.pr || "")}"></label>
        <p class="note tk-pr" hidden></p>
        ${t.session ? `<a class="btn ghost block" data-conv href="#/chat/${encodeURIComponent(t.session)}">${icon("chat")}${t.running ? "Suivre le travail en cours" : "Voir la conversation"}</a>` : ""}
        ${t.running ? "" : `<button type="button" class="btn ghost block" data-start>${icon("spark")}Confier à Claude</button>`}`}
      <p class="note err-line" role="alert" hidden></p>
      <button type="submit" class="btn primary block">${icon("check")}${isNew ? "Créer la tâche" : "Enregistrer"}</button>
      ${isNew ? "" : `<button type="button" class="btn ghost block danger-ink" data-del>${icon("trash")}Supprimer la tâche</button>`}</form>`);
    const f = body; f.title.value = t.title || ""; f.tag.value = t.tag || ""; f.due.value = t.due_date || ""; f.agent.value = t.agent || ""; f.desc.value = t.desc || "";
    let status = t.status;
    $$("[data-st]", f).forEach((b) => b.onclick = () => { status = b.dataset.st; $$("[data-st]", f).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", x === b); }); });
    const sh = sheet({ title: isNew ? "Nouvelle tâche" : "Tâche " + t.id, sub: isNew ? "Pour vous ou pour un agent" : (t.created ? "créée " + when(t.created) : ""), body: f });
    const err = (m) => { const e = $(".err-line", f); e.textContent = m; e.hidden = !m; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const title = f.title.value.trim(); if (!title) { err("Donnez un titre à la tâche."); f.title.focus(); return; }
      const b = { action: isNew ? "add" : "update", id: t.id, title, status, tag: f.tag.value.trim(), agent: f.agent.value, due: f.due.value, desc: f.desc.value.trim(), ...(isNew ? {} : { pr: f.elements.pr.value.trim() }) };
      try { await api.taskOp(b); haptic(10); toast(isNew ? "Tâche créée." : "Tâche enregistrée."); sh.close(); load(); } catch (x) { err(x.message); }
    };
    const st = $("[data-start]", f);
    if (st) st.onclick = async () => {
      st.disabled = true; haptic(12);
      try {
        await api.taskOp({ action: "update", id: t.id, title: f.elements.title.value.trim() || t.title, desc: f.desc.value.trim(), agent: f.agent.value });
        await api.taskOp({ action: "start", id: t.id, agent: f.agent.value || null });
        toast(`${t.id} confiée à ${f.agent.value ? agentName(f.agent.value) : "Claude"}. Elle passera « À relire ».`); sh.close(); load();
      } catch (x) { err(x.message); st.disabled = false; }
    };
    const cv = $("[data-conv]", f); if (cv) cv.onclick = () => sh.close();
    if (t.pr) api.taskOp({ action: "pr", id: t.id }).then((p) => {
      const e = $(".tk-pr", f); if (!e) return; e.hidden = false;
      e.textContent = p.error || `${PR_ST[p.state] || p.state} · ${p.title}${p.checks ? ` · ${p.failed ? `${p.failed} contrôle(s) en échec` : `${p.checks} contrôle(s) sans échec`}` : ""}`;
    }).catch(() => {});
    const nb = $("[data-note]", f);
    if (nb) nb.onclick = async () => { const v = f.note.value.trim(); if (!v) return; try { const r = await api.taskOp({ action: "note", id: t.id, text: v }); toast("Note ajoutée."); sh.close(); await load(); taskSheet(r.task); } catch (x) { err(x.message); } };
    const del = $("[data-del]", f);
    if (del) del.onclick = async () => {
      try {
        const r = await api.taskOp({ action: "delete", id: t.id }); sh.close(); load();
        toast("Tâche supprimée.", { action: "Annuler", ms: 6000, onAction: async () => { await api.taskOp({ action: "restore", task: r.task }); toast("Tâche restaurée."); load(); } });
      } catch (x) { err(x.message); }
    };
  }

  // ------------------------------------------------------------ routines
  async function loadRoutines() {
    const [rs, machines] = await Promise.all([api.routines(), api.machines().catch(() => [])]);
    PCS = [PCS[0], ...machines];
    if (!rs.length) {
      tp.innerHTML = emptyState({ title: "Aucune routine", text: "Une routine lance Claude ou un agent tout seul, à l'heure dite : point du matin, veille, sauvegarde…" }) +
        `<button type="button" class="btn primary block" data-new>${icon("plus")}Nouvelle routine</button>`;
      $("[data-new]", tp).onclick = () => routineSheet();
      return;
    }
    tp.innerHTML = `<ul class="routines">${rs.map((r) => `<li class="routine card ${r.on ? "" : "paused"}">
      <div class="rt-top"><div class="rt-when">${icon("clock")}<span>${esc(r.when)}</span></div>
      <button type="button" class="switch ${r.on ? "on" : ""}" role="switch" aria-checked="${r.on}" data-id="${esc(r.id)}" aria-label="Activer ${esc(r.title)}"><i></i></button></div>
      <h2 class="rt-title"><button type="button" class="rt-open" data-open="${esc(r.id)}">${esc(r.title)}</button></h2><p class="rt-d">${esc(r.desc)}</p>
      ${r.by_agent ? `<p class="rt-by">${icon("agent")}Créée par l'agent ${esc(r.agent || String(r.by).slice(6))}</p>` : ""}
      <div class="rt-foot"><span class="rt-last ${r.last ? (r.last.ok ? "ok" : "err") : ""}">${r.last ? (r.last.ok ? icon("check") + "Réussie " : icon("alert") + "Échec ") + when(r.last.at) + (r.last.note ? " · " + esc(r.last.note) : "") : "Jamais lancée"}</span>
      <span class="tag ${(MODEL_META[r.model] || MODEL_META.haiku).cls}">${(MODEL_META[r.model] || MODEL_META.haiku).name}</span>
      <button type="button" class="btn small ghost" data-edit="${esc(r.id)}">${icon("pencil")}Modifier</button>
      <button type="button" class="btn small ghost" data-run="${esc(r.id)}">${icon("play")}Lancer</button></div></li>`).join("")}</ul>`;
    $$(".switch", tp).forEach((b) => b.onclick = async () => { const on = !b.classList.contains("on"); haptic(8); b.classList.toggle("on", on); b.setAttribute("aria-checked", on); b.closest(".routine").classList.toggle("paused", !on); try { await api.toggleRoutine(b.dataset.id, on); } catch (e) { toast(e.message, { kind: "err" }); load(); } });
    $$("[data-run]", tp).forEach((b) => b.onclick = async () => { b.disabled = true; b.classList.add("busy"); haptic(10); try { await api.runRoutine(b.dataset.run); toast("Routine lancée."); } catch (e) { toast(e.message, { kind: "err" }); } load(); });
    $$("[data-open],[data-edit]", tp).forEach((b) => b.onclick = () => routineSheet(b.dataset.open || b.dataset.edit));
  }

  async function routineSheet(id = null) {
    let d = null;
    if (id) { try { d = await api.routine(id); } catch (e) { toast(e.message, { kind: "err" }); return; } }
    if (!board.agents.length) { try { board = await api.tasksBoard(); } catch { /* liste d'agents facultative */ } }
    const r = d ? d.routine : { name: "", prompt: "", schedule: "0 8 * * *", enabled: true, model: "haiku", agent: "", machine: "any" };
    let sc = r.schedule === "@trigger" ? { kind: "trigger" } : parseSched(r.schedule), enabled = r.enabled !== false;
    const tr = { type: "none", path: "", agent: "", on: "all", name: "", from: "", subject: "", ...(d?.trigger || {}) };
    let renew = false, peers = null;
    const body = el(`<form class="form rt-ed" novalidate>
      ${d && d.by_agent ? `<p class="rt-by banner">${icon("agent")}Créée par l'${esc(d.by_label)}. Vous pouvez la modifier, la couper ou revenir à sa version d'origine.</p>` : ""}
      <label class="fld"><span>Nom</span><input name="name" maxlength="80" required autofocus placeholder="Ex. : Point du matin"></label>
      <label class="fld"><span>Consigne</span><textarea name="prompt" rows="4" maxlength="8000" required placeholder="Ce que Claude doit faire à chaque passage. Ex. : résume les tours de la nuit ; si rien, réponds RIEN."></textarea></label>
      <div class="fld"><span id="sc-l">Quand</span><div class="seg small wrap" role="radiogroup" aria-labelledby="sc-l">${[["daily", "Chaque jour"], ["weekdays", "En semaine"], ["weekly", "Une fois par semaine"], ["every", "Toutes les…"], ["cron", "Avancé"], ["trigger", "Jamais à l'heure"]].map(([k, n]) => `<button type="button" role="radio" data-sc="${k}">${n}</button>`).join("")}</div>
        <div class="sc-opts"></div></div>
      <div class="rt-prev" aria-live="polite"></div>
      <div class="fld"><span id="tg-l">Aussi quand…</span><div class="seg small wrap" role="radiogroup" aria-labelledby="tg-l">${TRIG.map(([k, n]) => `<button type="button" role="radio" data-tg="${k}">${n}</button>`).join("")}</div><div class="tg-opts"></div></div>
      <div class="fld-row"><label class="fld"><span>Agent</span><select name="agent" class="input"><option value="">Claude (sans agent)</option>${board.agents.map((a) => `<option value="${esc(a.slug)}">${esc(a.name)}</option>`).join("")}</select></label>
        <label class="fld"><span>Modèle</span><select name="model" class="input">${["haiku", "sonnet", "opus"].map((m) => `<option value="${m}">${(MODEL_META[m] || {}).name || m}</option>`).join("")}</select></label></div>
      <label class="fld"><span>PC</span><select name="machine" class="input">${PCS.concat(PCS.some(([v]) => v.toLowerCase() === String(r.machine || "any").toLowerCase()) ? [] : [[r.machine, r.machine]]).map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join("")}</select></label>
      <button type="button" class="set-row" role="switch" data-en><span class="set-main"><b>Active</b><small>Coupée, elle ne se lance plus toute seule</small></span><span class="switch"><i></i></span></button>
      <p class="note err-line" role="alert" hidden></p>
      <button type="button" class="btn ghost block" data-dry>${icon("shield")}Essai à blanc (lecture seule)</button>
      <div class="rt-dry" hidden aria-live="polite"></div>
      <button type="submit" class="btn primary block">${icon("check")}${d ? "Enregistrer" : "Créer la routine"}</button>
      ${d ? `<div class="row-btns"><button type="button" class="btn ghost" data-run>${icon("play")}Lancer</button><button type="button" class="btn ghost danger-ink" data-del>${icon("trash")}Supprimer</button></div>
        ${d.can_revert ? `<button type="button" class="btn ghost block" data-revert>${icon("refresh")}Revenir à la version précédente</button>` : ""}
        <details class="rt-hist"><summary>Historique</summary>
          ${d.runs.length ? `<h3>Passages</h3><ul>${d.runs.map((x) => `<li class="${x.ok ? "ok" : "err"}">${x.ok ? icon("check") : icon("alert")}${esc(when(x.ts))}${x.why ? " · " + esc(x.why) : ""}${x.note ? " · " + esc(x.note) : ""}</li>`).join("")}</ul>` : `<p class="note">Jamais lancée.</p>`}
          ${d.history.length ? `<h3>Modifications</h3><ul>${d.history.map((x) => `<li>${esc(ACT[x.action] || x.action)} · ${esc(x.by || "")} · ${esc(when(x.ts))}</li>`).join("")}</ul>` : ""}</details>` : ""}</form>`);
    const f = body; f.name.value = r.name || ""; f.prompt.value = r.prompt || ""; f.agent.value = r.agent || ""; f.model.value = ["haiku", "sonnet", "opus"].includes(r.model) ? r.model : "haiku"; f.machine.value = (PCS.find(([v]) => v.toLowerCase() === String(r.machine || "any").toLowerCase()) || [r.machine || "any"])[0];
    const en = $("[data-en]", f); const paintEn = () => { en.setAttribute("aria-checked", enabled); $(".switch", en).classList.toggle("on", enabled); };
    en.onclick = () => { enabled = !enabled; haptic(6); paintEn(); }; paintEn();
    const opts = $(".sc-opts", f), prev = $(".rt-prev", f);
    let tmr = 0;
    const preview = () => { clearTimeout(tmr); tmr = setTimeout(async () => {
      if (sc.kind === "trigger") { prev.innerHTML = `<p class="note">Elle ne partira que sur le déclencheur choisi ci-dessous.</p>`; return; }
      const s = buildSched(sc);
      try { const p = await api.routinePreview(s);
        prev.innerHTML = p.ok ? `<p class="rt-when">${icon("clock")}<span>${esc(p.when)}</span></p><p class="note">Prochains passages : ${p.next.map((x) => `<span class="nx">${esc(fmtNext(x))}</span>`).join(", ")}</p>`
          : `<p class="note err">${icon("alert")}${esc(p.error || "Horaire invalide")}</p>`; prev.dataset.ok = p.ok ? "1" : "";
      } catch (e) { prev.innerHTML = `<p class="note err">${esc(e.message)}</p>`; prev.dataset.ok = ""; }
    }, 220); };
    const paintSc = () => {
      $$("[data-sc]", f).forEach((b) => { const on = b.dataset.sc === sc.kind; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
      const hm = `<label class="fld"><span>Heure</span><input type="time" data-k="hm" value="${esc(sc.hm || "08:00")}"></label>`;
      opts.innerHTML = sc.kind === "every" ? `<div class="fld-row"><label class="fld"><span>Toutes les</span><input type="number" min="1" max="999" data-k="n" value="${sc.n || 30}"></label><label class="fld"><span>Unité</span><select class="input" data-k="unit"><option value="m">minutes</option><option value="h">heures</option></select></label></div>`
        : sc.kind === "weekly" ? `<div class="fld-row"><label class="fld"><span>Jour</span><select class="input" data-k="day">${DAYS.map(([v, n]) => `<option value="${v}">${n}</option>`).join("")}</select></label>${hm}</div>`
        : sc.kind === "trigger" ? ""
        : sc.kind === "cron" ? `<label class="fld"><span>Expression cron (minute heure jour mois jour-de-semaine)</span><input data-k="expr" class="mono" value="${esc(sc.expr || "0 8 * * *")}" spellcheck="false" autocapitalize="off"></label>`
        : hm;
      const u = $("[data-k=unit]", opts); if (u) u.value = sc.unit || "m";
      const dd = $("[data-k=day]", opts); if (dd) dd.value = sc.day ?? "1";
      $$("[data-k]", opts).forEach((i) => (i.oninput = i.onchange = () => { sc[i.dataset.k] = i.value; preview(); }));
      preview();
    };
    $$("[data-sc]", f).forEach((b) => b.onclick = () => { const k = b.dataset.sc; const hm = sc.hm || "08:00"; sc = k === "cron" ? { kind: k, expr: buildSched(sc) } : { kind: k, hm, n: sc.n || 30, unit: sc.unit || "m", day: sc.day ?? "1" }; paintSc(); });
    paintSc();
    const tgo = $(".tg-opts", f);
    const paintTg = () => {
      $$("[data-tg]", f).forEach((b) => { const on = b.dataset.tg === tr.type; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
      tgo.innerHTML = tr.type === "file" ? `<label class="fld"><span>Chemin complet sur le PC</span><input data-t="path" class="mono" spellcheck="false" autocapitalize="off" placeholder="C:\\Users\\…\\Documents\\Factures" value="${esc(tr.path || "")}"></label><p class="note">La routine part quand un fichier y est ajouté ou modifié, une fois le calme revenu (5 minutes au moins entre deux départs).</p>`
        : tr.type === "webhook" ? `<p class="note">Une adresse secrète est créée à l'enregistrement : un script ou un autre outil de votre tailnet l'appelle pour lancer la routine.${d?.trigger?.type === "webhook" ? " Une adresse existe déjà." : ""}</p>${d?.trigger?.type === "webhook" ? `<button type="button" class="btn ghost small" data-renew>${icon("refresh")}${renew ? "Nouvelle adresse à l'enregistrement" : "Changer l'adresse"}</button>` : ""}`
        : tr.type === "turn" ? `<div class="fld-row"><label class="fld"><span>Tour de</span><select class="input" data-t="agent"><option value="">Claude ou n'importe quel agent</option>${board.agents.map((a) => `<option value="${esc(a.slug)}">${esc(a.name)}</option>`).join("")}</select></label>
            <label class="fld"><span>Quand il</span><select class="input" data-t="on"><option value="all">se termine</option><option value="fail">échoue</option></select></label></div>`
        : tr.type === "pc" ? (peers === null ? `<p class="note">Recherche des PC…</p>` : peers.length ? `<label class="fld"><span>PC à attendre</span><select class="input" data-t="name">${peers.map((x) => `<option value="${esc(x.name)}">${esc(x.name)}${x.online ? " (en ligne)" : " (éteint)"}</option>`).join("")}</select></label><p class="note">La routine part quand ce PC revient en ligne après une coupure (vérifié chaque minute).</p>`
            : `<p class="note">Aucun autre PC appairé avec celui-ci.</p>`) : "";
      if (tr.type === "mail") mailFields(tgo, tr);
      if (tr.type === "pc" && peers === null) api.pcs().then((x) => { peers = (x.pcs || x || []).filter((m) => !m.self); tr.name = tr.name || peers[0]?.name || ""; paintTg(); }).catch(() => { peers = []; paintTg(); });
      $$("[data-t]", tgo).forEach((i) => { i.value = tr[i.dataset.t] || (i.dataset.t === "on" ? "all" : ""); i.oninput = i.onchange = () => { tr[i.dataset.t] = i.value; }; });
      const rn = $("[data-renew]", tgo); if (rn) rn.onclick = () => { renew = !renew; paintTg(); };
    };
    $$("[data-tg]", f).forEach((b) => (b.onclick = () => { tr.type = b.dataset.tg; paintTg(); }));
    paintTg();
    $("[data-dry]", f).onclick = async (e) => {
      const btn = e.currentTarget, box = $(".rt-dry", f);
      if (!f.prompt.value.trim()) { err("Écrivez la consigne à essayer."); f.prompt.focus(); return; }
      btn.disabled = true; box.hidden = false; box.textContent = "Essai en cours : Claude lit, sans rien modifier…";
      try {
        const res = await api.routineDry({ name: f.name.value.trim() || "brouillon", prompt: f.prompt.value.trim(), agent: f.agent.value || null, model: f.model.value });
        let txt = "";
        const close = api.stream(res.run, (ev) => {
          if (ev.t === "text") { txt += (txt ? "\n\n" : "") + ev.text; box.textContent = txt; }
          if (ev.t === "done") { close && close(); box.textContent = ev.is_error ? (ev.error || "L'essai a échoué.") : txt || ev.result || "Aucune réponse."; btn.disabled = false; }
        });
      } catch (x) { box.textContent = x.message; btn.disabled = false; }
    };
    const sh = sheet({ title: d ? r.name || "Routine" : "Nouvelle routine", sub: d ? "Par " + d.by_label : "Claude ou un agent, tout seul, à l'heure dite", body: f, cls: "tall" });
    const err = (m) => { const e = $(".err-line", f); e.textContent = m; e.hidden = !m; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!f.name.value.trim()) { err("Donnez un nom à la routine."); f.name.focus(); return; }
      if (!f.prompt.value.trim()) { err("Écrivez la consigne : ce que Claude doit faire."); f.prompt.focus(); return; }
      if (sc.kind === "trigger" && tr.type === "none") { err("Choisissez un déclencheur, ou un horaire."); return; }
      const out = { id: d ? r.id : undefined, name: f.name.value.trim(), prompt: f.prompt.value.trim(), schedule: sc.kind === "trigger" ? "@trigger" : buildSched(sc), enabled, model: f.model.value, agent: f.agent.value || null, machine: f.machine.value,
        trigger: tr.type === "none" ? null : { type: tr.type, path: tr.path, agent: tr.agent, on: tr.on, name: tr.name, from: tr.from, subject: tr.subject, renew } };
      try { const res = await api.routineSave(out); haptic(10); toast(d ? "Routine enregistrée." : "Routine créée."); sh.close(); load(); if (res.hook) hookSheet(res.hook); } catch (x) { err(x.message); }
    };
    if (d) {
      $("[data-run]", f).onclick = async () => { try { await api.runRoutine(r.id); toast("Routine lancée."); sh.close(); load(); } catch (x) { err(x.message); } };
      $("[data-del]", f).onclick = async () => {
        if (!(await confirmSheet({ title: "Supprimer la routine ?", text: `« ${r.name} » ne se lancera plus. Une copie est gardée : vous pourrez annuler.`, ok: "Supprimer", danger: true }))) return;
        try { await api.routineAct(r.id, "delete"); sh.close(); load();
          toast("Routine supprimée.", { action: "Annuler", ms: 6000, onAction: async () => { await api.routineAct(r.id, "restore"); toast("Routine restaurée."); load(); } });
        } catch (x) { err(x.message); }
      };
      const rv = $("[data-revert]", f);
      if (rv) rv.onclick = async () => { try { await api.routineAct(r.id, "revert"); toast("Version précédente rétablie."); sh.close(); load(); } catch (x) { err(x.message); } };
    }
  }

  // l'adresse du webhook n'est montrée qu'une fois : le PC n'en garde que l'empreinte
  function hookSheet(path) {
    const url = location.origin + path;
    const body = el(`<div class="form"><p class="note">Copiez cette adresse maintenant : elle ne sera plus affichée. Sur le PC même, remplacez le début par http://127.0.0.1:8791.</p>
      <input class="input mono" readonly aria-label="Adresse du webhook" value="${esc(url)}">
      <p class="note mono hook-cmd">curl -X POST "${esc(url)}"</p>
      <button type="button" class="btn primary block">${icon("copy")}Copier l'adresse</button></div>`);
    sheet({ title: "Adresse du webhook", sub: "À garder pour vous", body });
    $("button", body).onclick = async () => { try { await navigator.clipboard.writeText(url); toast("Adresse copiée."); } catch { $("input", body).select(); toast("Sélectionnée : copiez-la."); } };
  }

  async function load() {
    tp.setAttribute("aria-labelledby", tab === "taches" ? "tab-t" : "tab-r");
    try { tab === "taches" ? await loadTasks() : await loadRoutines(); }
    catch (e) { tp.innerHTML = `<p class="note err">${icon("alert")}${esc(e.message)}</p>`; }
  }
  paintTabs(); await load(); pullToRefresh($("#t-scroll", root), load);
  if (query.has("new")) (tab === "taches" ? taskSheet() : routineSheet());
}
