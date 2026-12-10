// Espace Code d'un projet : changements (diff ligne par ligne, indexer, valider, annuler avec sauvegarde), historique,
// branches, worktrees, terminal de commandes (flux en direct, entrée, arrêt, notification), PR préparée puis créée sur OK.
import { api } from "../api.js";
import { $, $$, el, esc, toast, haptic, skeleton, sheet, confirmSheet, when } from "../ui.js";
import { ghSheet } from "../pctools.js";
import { icon } from "../icons.js";
import { cb } from "../claudy/api.js";
import { pathHTML, diffSheet } from "../diffview.js";

const ST = { M: "modifié", A: "ajouté", D: "supprimé", R: "renommé", C: "copié", "?": "nouveau", U: "conflit", T: "type changé" };
const letter = (f) => (f.conflict ? "U" : f.untracked ? "?" : f.staged && f.index !== "." ? f.index : f.work !== "." ? f.work : f.index);
const SUGG = ["git status", "git log --oneline -10", "npm test", "python -m pytest -q", "dir"];

export async function render(root, { query, setBar }) {
  const cwd = query.get("cwd") || "";
  if (!cwd) return chooseProject(root, setBar);   // 2.15 : onglet « Code » du profil : on choisit d'abord le projet
  const name = query.get("name") || cwd.split(/[\\/]/).filter(Boolean).pop() || "Projet";
  let tab = query.get("tab") || "changes", info = null, st = null, poll = null, openJob = query.get("job") || null;
  setBar({ title: name, eyebrow: "Code", back: true, actions: false });
  root.innerHTML = `<div class="scroll cb-page cd">
    <div class="cd-head" id="cd-head"></div>
    <div class="seg cd-tabs" role="tablist" aria-label="Espace code">
      <button type="button" role="tab" data-t="changes">Changements</button><button type="button" role="tab" data-t="log">Historique</button>
      <button type="button" role="tab" data-t="term">Terminal</button><button type="button" role="tab" data-t="wt">Worktrees</button></div>
    <section id="cd-body" class="cd-body">${skeleton(5, "row")}</section></div>`;
  const body = $("#cd-body", root), head = $("#cd-head", root);
  const err = (e) => toast(e.message || String(e), { kind: "err" });
  const comment = (msg) => { location.hash = `#/chat/new?cwd=${encodeURIComponent(cwd)}&project=${encodeURIComponent(name)}&text=${encodeURIComponent(msg)}`; };
  const stopPoll = () => { clearTimeout(poll); poll = null; };
  const setTab = (t) => {
    tab = t; stopPoll();
    $$(".cd-tabs [data-t]", root).forEach((b) => { b.classList.toggle("on", b.dataset.t === t); b.setAttribute("aria-selected", String(b.dataset.t === t)); });
    const u = new URLSearchParams(query); u.set("tab", t); if (t !== "term") u.delete("job"); history.replaceState(null, "", "#/code?" + u.toString());
    paint();
  };
  $$(".cd-tabs [data-t]", root).forEach((b) => (b.onclick = () => { haptic(4); setTab(b.dataset.t); }));

  async function loadStatus() { st = info.repo ? await cb.codeStatus(cwd) : null; paintHead(); }
  function paintHead() {
    if (!info.repo) { head.innerHTML = `<p class="cd-path mono">${esc(cwd)}</p>`; return; }
    const sync = st.upstream ? (st.ahead || st.behind ? `${st.ahead ? `↑${st.ahead}` : ""}${st.behind ? ` ↓${st.behind}` : ""}` : "à jour") : "locale";
    head.innerHTML = `<button type="button" class="cd-branch" id="cd-br" aria-label="Branche ${esc(st.branch || "")} : changer de branche">${icon("route")}<b>${esc(st.branch || "?")}</b><small>${sync}</small>${icon("down")}</button>
      <div class="cd-head-acts">${info.read_only ? `<span class="tag lock">${icon("lock")}Lecture seule</span>` : `<button type="button" class="btn small ghost" id="cd-pr">${icon("share")}PR</button>`}
      <button type="button" class="icon-btn" id="cd-more" aria-label="Plus d'actions">${icon("dots")}</button></div>`;
    $("#cd-br", head).onclick = branchesSheet;
    if ($("#cd-pr", head)) $("#cd-pr", head).onclick = prSheet;
    $("#cd-more", head).onclick = moreSheet;
  }
  async function paint() {
    if (!info.repo && tab !== "term") {
      body.innerHTML = `<div class="cd-empty">${icon("folder")}<b>Ce dossier n'est pas un dépôt git</b><p>Le terminal fonctionne quand même. Initialiser git permet de suivre chaque changement de Claude et de l'annuler.</p>
        ${info.read_only ? "" : `<button type="button" class="btn primary" id="cd-init">${icon("plus")}Initialiser git ici</button>`}</div>`;
      if ($("#cd-init", body)) $("#cd-init", body).onclick = async () => { try { await cb.codeInit(cwd); info.repo = true; await loadStatus(); toast("Dépôt git créé."); paint(); } catch (e) { err(e); } };
      return;
    }
    try { await ({ changes: paintChanges, log: paintLog, term: paintTerm, wt: paintWt })[tab](); } catch (e) { body.innerHTML = `<p class="note err">${esc(e.message)}</p>`; }
  }

  // ------------------------------------------------------------ changements
  const row = (f, staged) => `<li class="cd-f${f.conflict ? " conflict" : ""}"><button type="button" class="cd-f-main" data-diff="${esc(f.path)}" data-staged="${staged ? 1 : 0}">
      <span class="cd-st st-${esc(letter(f) === "?" ? "N" : letter(f))}" title="${esc(ST[letter(f)] || "")}">${esc(letter(f) === "?" ? "N" : letter(f))}</span>${pathHTML(f.path)}</button>
      ${info.read_only ? "" : `<button type="button" class="cd-f-tg" data-stage="${esc(f.path)}" data-on="${staged ? 0 : 1}" aria-label="${staged ? "Retirer de la validation" : "Ajouter à la validation"} : ${esc(f.path)}">${icon(staged ? "check" : "plus")}</button>`}</li>`;
  async function paintChanges() {
    await loadStatus();
    const fs = st.files || [], staged = fs.filter((f) => f.staged), work = fs.filter((f) => f.unstaged && !f.untracked), fresh = fs.filter((f) => f.untracked);
    const group = (title, list, isStaged, all) => (list.length ? `<div class="cd-g"><div class="cd-gh"><h3>${title} <span class="ag-count">${list.length}</span></h3>${all && !info.read_only ? `<button type="button" class="linkish" data-all="${isStaged ? 0 : 1}">${isStaged ? "Tout retirer" : "Tout ajouter"}</button>` : ""}</div><ul class="cd-list">${list.map((f) => row(f, isStaged)).join("")}</ul></div>` : "");
    body.innerHTML = fs.length ? `${group("Prêts à valider", staged, true, true)}${group("Modifiés", work, false, true)}${group("Nouveaux fichiers", fresh, false, !work.length)}
      ${staged.length && !info.read_only ? `<form class="cd-commit" id="cd-commit"><textarea class="input" rows="2" maxlength="5000" placeholder="Message de validation (ce qui change et pourquoi)" required></textarea>
        <button class="btn primary block" type="submit">${icon("check")}Valider ${staged.length} fichier${staged.length > 1 ? "s" : ""}</button></form>` : fs.length && !info.read_only ? `<p class="note">Ajoutez des fichiers à la validation avec ${icon("plus")} pour pouvoir valider.</p>` : ""}`
      : `<div class="cd-empty">${icon("check")}<b>Rien à valider</b><p>L'arbre de travail est propre sur <b>${esc(st.branch || "")}</b>.</p></div>`;
    $$("[data-diff]", body).forEach((b) => (b.onclick = () => openDiff(b.dataset.diff, b.dataset.staged === "1")));
    $$("[data-stage]", body).forEach((b) => (b.onclick = async () => { haptic(5); try { await cb.codeStage(cwd, [b.dataset.stage], b.dataset.on === "1"); paintChanges(); } catch (e) { err(e); } }));
    $$("[data-all]", body).forEach((b) => (b.onclick = async () => {
      const on = b.dataset.all === "1", list = on ? [...work, ...fresh] : staged; haptic(6);
      try { await cb.codeStage(cwd, list.map((f) => f.path), on); paintChanges(); } catch (e) { err(e); }
    }));
    const fm = $("#cd-commit", body);
    if (fm) fm.onsubmit = async (e) => {
      e.preventDefault(); const msg = $("textarea", fm).value.trim(); if (!msg) return;
      const btn = $("button", fm); btn.disabled = true;
      try { const r = await cb.codeCommit(cwd, msg); haptic([8, 40, 8]); toast(`Validé : ${r.commit.slice(0, 7)}`); paintChanges(); } catch (e2) { err(e2); btn.disabled = false; }
    };
  }
  async function openDiff(path, staged) {
    let d; try { d = await cb.codeDiff(cwd, path, staged); } catch (e) { err(e); return; }
    const f = (st.files || []).find((x) => x.path === path) || {};
    const files = d.files.length ? d.files.map((x) => ({ ...x, new: !!f.untracked })) : [{ file: path, add: 0, del: 0, hunks: [], new: !!f.untracked }];
    diffSheet({
      title: path.split("/").pop(), sub: staged ? "Prêt à valider" : f.untracked ? "Nouveau fichier" : "Modifié, pas encore ajouté", files, onComment: comment,
      fileActions: () => (info.read_only ? "" : `<button type="button" class="btn small ghost" data-a="stage">${icon(staged ? "x" : "plus")}${staged ? "Retirer de la validation" : "Ajouter à la validation"}</button>
        <button type="button" class="btn small ghost danger-t" data-a="discard">${icon("refresh")}Annuler les modifications</button>`),
      onReady: (b, sh) => {
        const go = (a) => $$(`[data-a=${a}]`, b);
        go("stage").forEach((x) => (x.onclick = async () => { try { await cb.codeStage(cwd, [path], !staged); sh.close(); paintChanges(); } catch (e) { err(e); } }));
        go("discard").forEach((x) => (x.onclick = async () => {
          if (!(await confirmSheet({ title: "Annuler les modifications ?", text: `${path} revient à la dernière version validée${f.untracked ? " (le nouveau fichier est retiré)" : ""}. Une sauvegarde est faite d'abord : vous pourrez la rétablir.`, ok: "Annuler les modifications", danger: true }))) return;
          try { const r = await cb.codeDiscard(cwd, [path]); sh.close(); paintChanges(); undoToast(r.backup, "Modifications annulées."); } catch (e) { err(e); }
        }));
      },
    });
  }
  const undoToast = (bid, text) => toast(text, { action: "Rétablir", ms: 7000, onAction: async () => { try { await cb.codeRestore(bid); toast("Rétabli."); paint(); } catch (e) { err(e); } } });

  // ------------------------------------------------------------ historique
  async function paintLog() {
    await loadStatus();
    const { commits } = await cb.codeLog(cwd, 80);
    body.innerHTML = `<section class="cd-ci" id="cd-ci"><div class="cd-gh"><h3>Vérifications GitHub (CI)</h3></div><p class="note">Chargement…</p></section>` + (commits.length ? `<ul class="cd-log">${commits.map((c) => `<li><button type="button" class="cd-c" data-c="${esc(c.hash)}"><span class="cd-c-dot" aria-hidden="true"></span>
      <span class="cd-c-m"><b>${esc(c.subject)}</b><small><code>${esc(c.short)}</code> · ${esc(c.author)} · ${esc(when(c.date))}</small></span></button></li>`).join("")}</ul>`
      : `<div class="cd-empty">${icon("clock")}<b>Aucune validation</b><p>Le premier commit apparaîtra ici.</p></div>`);
    ciBox();
    $$("[data-c]", body).forEach((b) => (b.onclick = async () => {
      const c = commits.find((x) => x.hash === b.dataset.c);
      try { const d = await cb.codeShow(cwd, c.hash); diffSheet({ title: c.subject, sub: `${c.short} · ${c.author} · ${when(c.date)}`, files: d.files, onComment: comment }); } catch (e) { err(e); }
    }));
  }

  const CI = { success: ["ok", "réussie"], failure: ["ko", "en échec"], cancelled: ["", "annulée"], skipped: ["", "ignorée"], timed_out: ["ko", "délai dépassé"], action_required: ["run", "action requise"] };
  async function ciBox() {
    const box = $("#cd-ci", body); if (!box) return;
    let d; try { d = await cb.codeCi(cwd); } catch (e) { d = { available: false, reason: e.message }; }
    if (!box.isConnected) return;
    if (!d.available) { box.querySelector(".note").textContent = d.reason;
      if (/gh|GitHub CLI|auth/i.test(d.reason || "")) { const bt = el(`<button type="button" class="btn ghost small">${icon("key")}Installer ou connecter GitHub</button>`); bt.onclick = () => ghSheet(() => ciBox()); box.append(bt); }
      return; }
    box.innerHTML = `<div class="cd-gh"><h3>Vérifications GitHub (CI) · ${esc(d.branch || "")}</h3><button type="button" class="linkish" id="cd-ci-r">Actualiser</button></div>` + (d.runs.length ? `<ul class="cd-jobs">${d.runs.map((r) => {
      const [cls, lab] = r.status === "completed" ? (CI[r.conclusion] || ["", r.conclusion || "terminée"]) : ["run", r.status === "queued" ? "en attente" : "en cours"];
      return `<li><a class="cd-job" href="${esc(r.url)}" target="_blank" rel="noopener"><span class="cd-jst ${cls}" aria-hidden="true"></span><code>${esc(r.workflowName || "")} · ${esc(r.displayTitle || "")}</code><small>${lab} · ${esc(r.event || "")} · ${esc(when(r.createdAt))}</small></a></li>`; }).join("")}</ul>` : `<p class="note">Aucune exécution de CI pour cette branche.</p>`);
    $("#cd-ci-r", box).onclick = () => { box.innerHTML = `<p class="note">Chargement…</p>`; ciBox(); };
  }

  // ------------------------------------------------------------ terminal
  async function paintTerm() {
    if (info.repo) loadStatus().catch(() => {});
    body.innerHTML = `<section class="cd-pty">${info.pty && !info.read_only ? `<div class="cd-pty-m"><span class="cd-pty-ic">${icon("terminal")}</span><span><b>Terminal interactif</b><small>PowerShell en direct : couleurs, Ctrl+C, flèches, programmes plein écran</small></span>
        <button type="button" class="btn primary small" id="cd-pty-open">${icon("play")}Ouvrir</button></div><ul class="cd-ptys" id="cd-ptys"></ul>`
        : `<p class="note">${icon("lock")} ${info.read_only ? "Projet en lecture seule : pas de terminal interactif." : "Terminal interactif indisponible sur ce PC (Windows 10 1809 ou plus récent requis)."}</p>`}</section>
      ${info.read_only ? `<p class="note">${icon("lock")} Projet en lecture seule : les commandes qui écrivent sont refusées.</p>` : ""}
      <div class="cd-gh"><h3>Commande en arrière-plan</h3></div>
      <form class="cd-run" id="cd-run"><span class="cd-prompt" aria-hidden="true">›</span><input class="mono" id="cd-cmd" placeholder="Commande PowerShell dans ${esc(name)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Commande">
        <button class="btn primary small" type="submit">${icon("play")}Lancer</button></form>
      <div class="cd-sugg">${SUGG.map((c) => `<button type="button" class="chip mono" data-s="${esc(c)}">${esc(c)}</button>`).join("")}</div>
      <div class="cd-out" id="cd-out" hidden></div>
      <div class="cd-gh"><h3>Commandes</h3></div><ul class="cd-jobs" id="cd-jobs"></ul>
      <p class="note">Les commandes tournent sur le PC en arrière-plan : vous pouvez quitter l'app, une notification arrive à la fin de celles de plus de 10 s. Liste rouge : redémarrage, arrêt des programmes protégés, push, droits administrateur.</p>`;
    const inp = $("#cd-cmd", body);
    $$("[data-s]", body).forEach((b) => (b.onclick = () => { inp.value = b.dataset.s; inp.focus(); }));
    $("#cd-run", body).onsubmit = async (e) => {
      e.preventDefault(); const c = inp.value.trim(); if (!c) return;
      try { const r = await cb.codeRun(cwd, c); haptic(6); inp.value = ""; showJob(r.id); jobsList(); } catch (e2) { err(e2); }
    };
    jobsList();
    if (openJob) showJob(openJob);
    if ($("#cd-pty-open", body)) { $("#cd-pty-open", body).onclick = () => startPty(); ptyList(); }
  }
  async function startPty(id = null) {
    const { openTerminal } = await import("../term.js");
    await openTerminal({ cwd, name, id, onClose: () => { if (tab === "term") ptyList(); } });
  }
  async function ptyList() {
    const ul = $("#cd-ptys", body); if (!ul) return;
    let ps = []; try { ps = (await cb.ptyList(cwd)).ptys.filter((p) => !p.done); } catch { /* ancien serveur */ }
    ul.innerHTML = ps.map((p) => `<li><button type="button" class="cd-job" data-pty="${esc(p.id)}"><span class="cd-jst run" aria-hidden="true"></span><code>PowerShell · ${p.cols}×${p.rows}</code><small>ouvert ${esc(when(new Date(p.started * 1000).toISOString()))} · appuyer pour le rejoindre</small></button></li>`).join("");
    $$("[data-pty]", ul).forEach((b) => (b.onclick = () => startPty(b.dataset.pty)));
  }
  async function jobsList() {
    const ul = $("#cd-jobs", body); if (!ul) return;
    let js = []; try { js = (await cb.codeJobs(cwd)).jobs; } catch { /* hors ligne */ }
    js.sort((a, b) => b.started - a.started);
    ul.innerHTML = js.length ? js.slice(0, 20).map((j) => `<li><button type="button" class="cd-job" data-j="${esc(j.id)}"><span class="cd-jst ${j.stopped ? "" : j.done ? (j.rc === 0 ? "ok" : "ko") : "run"}" aria-hidden="true"></span>
      <code>${esc(j.cmd)}</code><small>${j.stopped ? "arrêtée" : j.done ? (j.rc === 0 ? "terminée" : `code ${j.rc}`) : "en cours"} · ${esc(when(new Date(j.started * 1000).toISOString()))}</small></button></li>`).join("") : `<li class="note">Aucune commande pour l'instant.</li>`;
    $$("[data-j]", ul).forEach((b) => (b.onclick = () => showJob(b.dataset.j)));
  }
  function showJob(id) {
    stopPoll(); openJob = id;
    const box = $("#cd-out", body); if (!box) return;
    box.hidden = false;
    box.innerHTML = `<div class="cd-out-h"><code id="cd-oc"></code><span class="cd-rc" id="cd-rc">…</span><button type="button" class="btn small ghost" id="cd-stop">${icon("stop")}Arrêter</button></div>
      <pre class="cd-pre" id="cd-pre" tabindex="0" aria-label="Sortie de la commande" aria-live="polite"></pre>
      <form class="cd-in" id="cd-in"><input class="mono" placeholder="Répondre à la commande (entrée)…" aria-label="Entrée de la commande" autocomplete="off"><button class="btn small" type="submit">${icon("send")}</button></form>`;
    const pre = $("#cd-pre", box); let since = 0, first = true;
    $("#cd-stop", box).onclick = async () => { try { await cb.codeJobStop(cwd, id); haptic(8); } catch (e) { err(e); } };
    $("#cd-in", box).onsubmit = async (e) => { e.preventDefault(); const i = $("input", e.target); try { await cb.codeJobInput(cwd, id, i.value); i.value = ""; } catch (e2) { err(e2); } };
    const tick = async () => {
      if (!box.isConnected || openJob !== id) return;
      let j; try { j = await cb.codeJob(cwd, id, since); } catch (e) { $("#cd-rc", box).textContent = e.status === 404 ? "introuvable" : "hors ligne"; return; }
      $("#cd-oc", box).textContent = j.cmd;
      if (j.lines.length) { const atEnd = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40; pre.append(document.createTextNode((first && !pre.textContent ? "" : "\n") + j.lines.join("\n"))); first = false; if (atEnd) pre.scrollTop = pre.scrollHeight; }
      since = j.next;
      const rc = $("#cd-rc", box); rc.textContent = j.stopped ? "arrêtée" : j.done ? (j.rc === 0 ? "terminée" : `code ${j.rc}`) : "en cours…"; rc.className = "cd-rc " + (j.done ? (j.rc === 0 ? "ok" : "ko") : "run");
      $("#cd-stop", box).hidden = j.done; $("#cd-in", box).hidden = j.done;
      if (!j.done) poll = setTimeout(tick, 700); else { if (!pre.textContent) pre.textContent = "(aucune sortie)"; jobsList(); }
    };
    tick();
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  // ------------------------------------------------------------ worktrees
  async function paintWt() {
    await loadStatus();
    const ws = st.worktrees || [];
    body.innerHTML = `<p class="note">Un worktree est une copie de travail sur sa propre branche : Claude ou un agent peut y avancer une tâche sans toucher à votre dossier principal.</p>
      <ul class="cd-wts">${ws.map((w, i) => `<li class="cd-wt"><div class="cd-wt-m"><b>${icon("route")}${esc(w.branch || (w.detached ? "détaché" : "?"))}</b>${i === 0 ? `<span class="tag">principal</span>` : w.claudybot ? `<span class="tag">ClaudyBot</span>` : ""}<small class="mono">${esc(w.path)}</small></div>
        <div class="cd-wt-a"><a class="btn small ghost" href="#/chat/new?cwd=${encodeURIComponent(w.path)}&project=${encodeURIComponent(name + " · " + (w.branch || ""))}">${icon("chat")}Conversation</a>
        ${i ? `<a class="btn small ghost" href="#/code?cwd=${encodeURIComponent(w.path)}&name=${encodeURIComponent(name + " · " + (w.branch || ""))}">${icon("terminal")}Code</a>` : ""}
        ${w.claudybot && !info.read_only ? `<button type="button" class="btn small ghost danger-t" data-rm="${esc(w.path)}">${icon("trash")}Retirer</button>` : ""}</div></li>`).join("")}</ul>
      ${info.read_only ? "" : `<form class="form cd-wtnew" id="cd-wtnew"><h3>Nouveau worktree</h3><label class="fld"><span>Nom de la tâche</span><input name="name" required pattern="[a-z0-9][a-z0-9-]{0,39}" placeholder="ex. correction-connexion" autocapitalize="off" spellcheck="false"></label>
        <label class="fld"><span>Depuis (facultatif)</span><input name="base" placeholder="${esc(st.branch || "main")}" autocapitalize="off" spellcheck="false"></label>
        <button class="btn primary block" type="submit">${icon("plus")}Créer la branche claudybot/…</button></form>`}`;
    $$("[data-rm]", body).forEach((b) => (b.onclick = async () => {
      if (!(await confirmSheet({ title: "Retirer ce worktree ?", text: `Le dossier ${b.dataset.rm} est retiré. Les fichiers non validés sont sauvegardés d'abord, et la branche est conservée.`, ok: "Retirer", danger: true }))) return;
      try { const r = await cb.codeWorktreeRemove(cwd, b.dataset.rm); toast(`Retiré. Branche ${r.branch_kept} conservée.`); paintWt(); } catch (e) { err(e); }
    }));
    const f = $("#cd-wtnew", body);
    if (f) f.onsubmit = async (e) => {
      e.preventDefault(); const fd = new FormData(f), btn = $("button", f); btn.disabled = true;
      try { const r = await cb.codeWorktreeAdd(cwd, String(fd.get("name")).trim(), String(fd.get("base") || "").trim() || undefined); haptic([8, 40, 8]); toast(`Worktree prêt sur ${r.branch}.`); paintWt(); } catch (e2) { err(e2); btn.disabled = false; }
    };
  }

  // ------------------------------------------------------------ branches, PR, plus
  async function branchesSheet() {
    let bs; try { bs = (await cb.codeBranches(cwd)).branches; } catch (e) { err(e); return; }
    const b = el(`<div><ul class="cd-brs">${bs.map((x) => `<li><button type="button" class="cd-brrow" data-b="${esc(x.name)}" ${x.current ? "aria-current=\"true\"" : ""}>${icon(x.current ? "check" : "route")}<b>${esc(x.name)}</b><small>${x.upstream ? esc(x.upstream) : "locale"}${x.date ? " · " + esc(when(x.date)) : ""}</small></button></li>`).join("")}</ul>
      ${info.read_only ? "" : `<form class="form" id="cd-nb"><label class="fld"><span>Nouvelle branche</span><input required placeholder="ex. nouvelle-fonction" autocapitalize="off" spellcheck="false"></label><button class="btn primary block" type="submit">${icon("plus")}Créer et basculer</button></form>`}</div>`);
    const sh = sheet({ title: "Branches", sub: name, body: b });
    const sw = async (n, create) => { try { await cb.codeBranch(cwd, n, create); haptic(8); sh.close(); toast(`Sur la branche ${n}.`); paint(); } catch (e) { err(e); } };
    $$("[data-b]", b).forEach((x) => (x.onclick = () => (x.hasAttribute("aria-current") || info.read_only ? null : sw(x.dataset.b, false))));
    const nb = $("#cd-nb", b); if (nb) nb.onsubmit = (e) => { e.preventDefault(); sw($("input", nb).value.trim(), true); };
  }
  async function prSheet() {
    let bs = []; try { bs = (await cb.codeBranches(cwd)).branches.map((x) => x.name); } catch { /* */ }
    const base = bs.includes("main") ? "main" : bs.includes("master") ? "master" : bs[0] || "main";
    let d; try { d = await cb.codePrDraft(cwd, base); } catch (e) { err(e); return; }
    const b = el(`<form class="form"><p class="note">${d.commits} validation${d.commits > 1 ? "s" : ""} de <b>${esc(d.branch || "")}</b> vers la base.</p>
      <label class="fld"><span>Base</span><input name="base" value="${esc(base)}" autocapitalize="off" spellcheck="false"></label>
      <label class="fld"><span>Titre</span><input name="title" required maxlength="200"></label>
      <label class="fld"><span>Description</span><textarea name="body" rows="8" class="mono"></textarea></label>
      <button type="submit" class="btn primary block" ${info.gh ? "" : "disabled"}>${icon("share")}Créer la PR sur GitHub…</button>
      ${info.gh ? "" : `<p class="note">GitHub CLI n'est pas encore prêt sur ce PC. ClaudyBot l'installe tout seul ; connectez ensuite votre compte.</p><button type="button" class="btn ghost block" data-gh>${icon("key")}Installer ou connecter GitHub</button>`}
      <button type="button" class="btn ghost block" data-copy>${icon("copy")}Copier la commande gh</button></form>`);
    $("[name=title]", b).value = d.title; $("[name=body]", b).value = d.body;
    const sh = sheet({ title: "Pull request", sub: "Rien n'est envoyé sans votre accord", body: b });
    const ghb = $("[data-gh]", b); if (ghb) ghb.onclick = () => { sh.close(); ghSheet(); };
    $("[data-copy]", b).onclick = async () => { try { await navigator.clipboard.writeText(d.command); toast("Commande copiée."); } catch { toast(d.command, { ms: 8000 }); } };
    b.onsubmit = async (e) => {
      e.preventDefault(); const fd = new FormData(b);
      if (!(await confirmSheet({ title: "Créer la pull request ?", text: `La branche ${d.branch} sera poussée sur GitHub (origin), puis la PR créée vers ${fd.get("base")}. C'est visible par les personnes qui ont accès au dépôt.`, ok: "Pousser et créer la PR" }))) return;
      try { const r = await cb.codePr(cwd, { base: String(fd.get("base")), title: String(fd.get("title")), body: String(fd.get("body")) }); sh.close(); toast("PR créée.", { action: "Ouvrir", ms: 9000, onAction: () => window.open(r.url, "_blank", "noopener") }); } catch (e2) { err(e2); }
    };
  }
  async function moreSheet() {
    const b = el(`<ul class="set-list">
      <li><a class="set-row" href="#/chat/new?cwd=${encodeURIComponent(cwd)}&project=${encodeURIComponent(name)}"><span class="set-ic">${icon("chat")}</span><span class="set-main"><b>Nouvelle conversation ici</b></span></a></li>
      <li><a class="set-row" href="#/fichiers?cwd=${encodeURIComponent(cwd)}&name=${encodeURIComponent(name)}"><span class="set-ic">${icon("folder")}</span><span class="set-main"><b>Fichiers du projet</b></span></a></li>
      <li><button type="button" class="set-row" data-bk><span class="set-ic">${icon("archive")}</span><span class="set-main"><b>Sauvegardes</b><small>Annulations faites ici ou par un tour, à rétablir</small></span></button></li></ul>`);
    const sh = sheet({ title: name, sub: cwd, body: b });
    $("[data-bk]", b).onclick = async () => {
      sh.close(); let bk; try { bk = (await cb.codeBackups(cwd)).backups; } catch (e) { err(e); return; }
      const c = el(`<ul class="cd-bks">${bk.length ? bk.map((x) => `<li><div><b>${esc(x.why)}</b><small>${esc(when(x.ts))} · ${x.files.length} fichier${x.files.length > 1 ? "s" : ""}</small><small class="mono">${esc(x.files.slice(0, 4).join(", "))}${x.files.length > 4 ? "…" : ""}</small></div>
        <button type="button" class="btn small ghost" data-r="${esc(x.id)}">${icon("refresh")}Rétablir</button></li>`).join("") : `<li class="note">Aucune sauvegarde.</li>`}</ul>`);
      const s2 = sheet({ title: "Sauvegardes", sub: name, body: c });
      $$("[data-r]", c).forEach((x) => (x.onclick = async () => {
        if (!(await confirmSheet({ title: "Rétablir cette sauvegarde ?", text: "Les fichiers sauvegardés remplacent les versions actuelles.", ok: "Rétablir" }))) return;
        try { await cb.codeRestore(x.dataset.r); s2.close(); toast("Fichiers rétablis."); paint(); } catch (e) { err(e); }
      }));
    };
  }

  try { info = await cb.codeInfo(cwd); } catch (e) { body.innerHTML = `<p class="note err">${esc(e.message)}</p>`; return; }
  setTab(tab);
  const onVis = () => { if (document.visibilityState === "visible" && tab === "changes") paintChanges().catch(() => {}); };
  document.addEventListener("visibilitychange", onVis);
  return { leave: () => { stopPoll(); openJob = null; document.removeEventListener("visibilitychange", onVis); } };
}

/** Espace Code sans projet : liste des projets (les plus récents d'abord), un toucher ouvre son espace Code. */
async function chooseProject(root, setBar) {
  setBar({ title: "Code", eyebrow: "Choisir un projet", fab: { label: "Nouvelle conversation", onClick: () => (location.hash = "#/chat/new") } });
  root.innerHTML = `<div class="scroll cb-page cd"><section class="cd-pick">${skeleton(5, "row")}</section></div>`;
  const box = $(".cd-pick", root);
  try {
    const ps = (await api.projects()) || [];
    if (!ps.length) { box.innerHTML = `<p class="note">Aucun projet sur ce PC pour l'instant. Lancez une conversation dans un dossier : il apparaîtra ici.</p>`; return; }
    box.innerHTML = `<ul class="cd-plist">${ps.slice(0, 40).map((p) => `<li><a class="set-row" href="#/code?cwd=${encodeURIComponent(p.cwd || "")}&name=${encodeURIComponent(p.name || "")}">
      <span class="set-ic">${icon("terminal")}</span><span class="set-main"><b>${esc(p.name || (p.cwd || "").split(/[\\/]/).pop())}</b><small class="mono">${esc(p.cwd || "")}</small></span>${icon("chev")}</a></li>`).join("")}</ul>`;
  } catch (e) { box.innerHTML = `<p class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message || String(e))}</span></p>`; }
}
