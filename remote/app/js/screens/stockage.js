// Stockage : disques détectés en direct (W: en premier s'il est là), vitesse mesurée, emplacements avec maximum, migration réversible.
import { $, $$, el, esc, toast, haptic, sheet, confirmSheet, when } from "../ui.js";
import { icon } from "../icons.js";
import { cb, fmtBytes } from "../claudy/api.js";

export function diskCard(d, { pick = false, chosen = false } = {}) {
  const used = d.total ? Math.round(100 * (1 - d.free / d.total)) : 0; const b = d.bench;
  return `<li class="cb-disk card ${d.preferred ? "pref" : ""} ${chosen ? "chosen" : ""}" data-root="${esc(d.root)}">
    <div class="cb-disk-top"><span class="cb-drive">${esc(d.letter || "/")}</span><div><b>${esc(d.label || (d.letter ? "Disque " + d.letter : d.root))}</b><small>${esc(d.kind)}${d.preferred ? " · votre choix" : ""}${d.system ? " · système" : ""}</small></div>
      ${pick ? `<span class="cb-radio" aria-hidden="true"></span>` : ""}</div>
    <div class="meterbar cb-meter"><i data-w="${used}"></i></div>
    <p class="cb-disk-meta"><b>${fmtBytes(d.free)}</b> libres sur ${fmtBytes(d.total)}</p>
    <p class="cb-disk-speed">${b ? `${icon("bolt")} ${b.write_mbs} Mo/s en écriture · ${b.small_files_s} petits fichiers/s` : `${icon("bolt")} vitesse non mesurée`}
      ${pick ? "" : `<button class="btn small ghost" data-bench="${esc(d.root)}">${b ? "Remesurer" : "Mesurer"}</button>`}</p></li>`;
}
export const paintMeters = (root) => $$("[data-w]", root).forEach((e) => { e.style.width = e.dataset.w + "%"; });

export async function render(root, { setBar }) {
  setBar({ title: "Stockage", eyebrow: "ClaudyBot", back: true, actions: false, tabbar: false });
  root.innerHTML = `<div class="scroll"><div class="sk sk-card"></div><div class="sk sk-card"></div></div>`;
  let S;
  const load = async (force) => { S = await cb.storage(); if (force) S.disks = (await cb.disks(true)).disks; paint(); };
  const paint = () => {
    const sg = S.suggest || { categories: {} }; const cats = S.categories || {};
    root.innerHTML = `<div class="scroll cb-page">
      <header class="cb-hero"><div class="cb-geo" aria-hidden="true"><i class="c1"></i><i class="c2"></i><i class="c3"></i></div>
        <p class="eyebrow">${esc(S.machine || "")}</p><h1 class="display">Où ranger ClaudyBot</h1>
        <p class="lede">Agents, projets, conversations : tout va dans un dossier <span class="mono">ClaudyBot</span> sur le disque choisi. Rien d'autre n'est touché.</p></header>
      ${sg.preferred_present || !sg.categories?.projects?.note ? "" : `<div class="alert-card card">${icon("alert")}<p>${esc(sg.categories.projects.note)}</p></div>`}
      <section class="sec"><div class="sec-head"><h2 class="sec-title">Disques de ce PC</h2><button class="btn small ghost" id="cb-rescan">${icon("refresh")}<span>Actualiser</span></button></div>
        <ul class="cb-disks">${S.disks.map((d) => diskCard(d)).join("") || `<li class="note">Aucun disque détecté.</li>`}</ul></section>
      <section class="sec"><div class="sec-head"><h2 class="sec-title">Rangement actuel</h2></div><ul class="set-card">
        ${Object.entries(S.paths || {}).map(([k, p]) => `<li class="set-row static"><span class="set-ic">${icon(k === "projects" ? "folder" : k === "agents" ? "agent" : k === "conversations" ? "chat" : k === "memory" ? "brain" : k === "imports" ? "layers" : "archive")}</span>
          <span class="set-main"><b>${esc(cats[k]?.label || k)}</b><small class="mono">${esc(p)}</small>${sg.categories?.[k]?.why ? `<small>${esc(sg.categories[k].why.join(" · "))}</small>` : ""}</span>
          <button class="btn small ghost" data-move="${esc(k)}">Déplacer</button></li>`).join("")}</ul></section>
      <section class="sec"><div class="sec-head"><h2 class="sec-title">Emplacements</h2><button class="btn small" id="cb-addloc">${icon("plus")}<span>Ajouter</span></button></div>
        <ul class="set-card">${(S.locations || []).map((l) => `<li class="set-row static"><span class="set-ic">${icon("archive")}</span><span class="set-main"><b class="mono">${esc(l.path)}</b>
          <small>${l.online ? "en ligne" : "absent"} · ${fmtBytes(l.used)} utilisés${l.max_gb ? ` / ${l.max_gb} Go max (${l.pct ?? 0} %)` : " · sans maximum"}</small></span>
          <button class="btn small ghost" data-delloc="${esc(l.id)}" aria-label="Retirer">${icon("x")}</button></li>`).join("") || `<li class="set-row static"><span class="set-main"><small>Aucun emplacement : ClaudyBot utilise la proposition ci-dessus.</small></span></li>`}</ul>
        <p class="note">Avec un maximum, ClaudyBot remplit l'emplacement préféré puis passe au suivant quand il est plein.</p></section>
      ${(S.migrations || []).length ? `<section class="sec"><div class="sec-head"><h2 class="sec-title">Déplacements</h2></div><ul class="set-card">${S.migrations.slice().reverse().map((m) => `<li class="set-row static"><span class="set-ic">${icon("route")}</span><span class="set-main"><b>${esc(cats[m.category]?.label || m.category)}</b><small>${esc(when(m.ts))} · ${m.files} fichiers · ${fmtBytes(m.bytes)}${m.rolled_back ? " · annulé" : ""}</small></span>${m.rolled_back ? "" : `<button class="btn small ghost" data-rb="${esc(m.id)}">Annuler</button>`}</li>`).join("")}</ul></section>` : ""}
      <section class="sec" id="cb-sync"><div class="sec-head"><h2 class="sec-title">Entre vos PC</h2></div><div class="sk sk-card"></div></section>
      <button class="btn ghost wide" id="cb-arch">${icon("archive")}<span>Archiver toutes les conversations maintenant</span></button>
    </div>`;
    paintMeters(root); paintSync(root);
    $("#cb-rescan", root).onclick = () => load(true).then(() => toast("Disques actualisés."));
    $("#cb-addloc", root).onclick = () => locSheet(S, load);
    $("#cb-arch", root).onclick = async () => { try { const r = await cb.archive(); toast(`${r.copied} conversation(s) archivée(s).`); } catch (e) { toast(e.message, { kind: "err" }); } };
    $$("[data-bench]", root).forEach((b) => (b.onclick = async () => { b.disabled = true; b.textContent = "Mesure…"; try { await cb.bench(b.dataset.bench); await load(); } catch (e) { toast(e.message, { kind: "err" }); b.disabled = false; } }));
    $$("[data-delloc]", root).forEach((b) => (b.onclick = async () => { try { await cb.delLocation(b.dataset.delloc); load(); } catch (e) { toast(e.message, { kind: "err" }); } }));
    $$("[data-rb]", root).forEach((b) => (b.onclick = async () => { await cb.rollbackMig(b.dataset.rb); toast("Retour à l'ancien emplacement (copies conservées)."); load(); }));
    $$("[data-move]", root).forEach((b) => (b.onclick = () => moveSheet(S, b.dataset.move, load)));
  };
  try { await load(); } catch (e) { root.innerHTML = `<div class="scroll"><p class="note err">${esc(e.message)}</p></div>`; }
}

function locSheet(S, reload) {
  const body = el(`<form class="form"><label class="lbl">Disque<select class="input" name="root">${S.disks.map((d) => `<option value="${esc(d.root)}">${esc(d.root)} — ${esc(d.kind)}, ${fmtBytes(d.free)} libres</option>`).join("")}</select></label>
    <label class="lbl">Maximum (Go, vide = sans limite)<input class="input" name="max" type="number" min="1" step="1" inputmode="numeric"></label>
    <p class="note">Le dossier <span class="mono">ClaudyBot</span> sera créé à la racine du disque.</p><button class="btn primary wide">Ajouter</button></form>`);
  const sh = sheet({ title: "Nouvel emplacement", body });
  body.onsubmit = async (e) => { e.preventDefault(); const f = new FormData(body); try { await cb.addLocation(f.get("root"), f.get("max") || null); sh.close(); reload(); } catch (err) { toast(err.message, { kind: "err" }); } };
}

function moveSheet(S, cat, reload) {
  if (!(S.locations || []).length) { toast("Ajoutez d'abord un emplacement."); return; }
  const body = el(`<div class="cb-pick">${S.locations.map((l) => `<button class="set-row" data-l="${esc(l.id)}"><span class="set-main"><b class="mono">${esc(l.path)}</b><small>${l.max_gb ? l.max_gb + " Go max" : "sans maximum"}</small></span>${icon("chev")}</button>`).join("")}</div>`);
  const sh = sheet({ title: "Déplacer : " + (S.categories?.[cat]?.label || cat), body });
  body.querySelectorAll("[data-l]").forEach((b) => (b.onclick = async () => {
    sh.close();
    try {
      const dry = await cb.migrate(cat, b.dataset.l, true);
      if (dry.note && !dry.files) { toast(dry.note); return; }
      if (!dry.fits) { toast(dry.note || "Pas assez de place.", { kind: "err" }); return; }
      if (!(await confirmSheet({ title: "Déplacer ?", text: `${dry.files} fichiers (${fmtBytes(dry.bytes)}) seront copiés et vérifiés. L'ancienne copie reste intacte : vous pourrez annuler.`, ok: "Déplacer" }))) return;
      const r = await cb.migrate(cat, b.dataset.l, false); haptic(10); toast(`${r.copied ?? 0} fichiers déplacés et vérifiés.`); reload();
    } catch (e) { toast(e.message, { kind: "err" }); }
  }));
}

// ---- Entre vos PC : agents + conversations synchronisés (toutes les 5 min) et copie de sauvegarde vers l'autre PC
const SUM = (r) => Object.entries(r || {}).map(([k, v]) => `${v} ${k}`).join(" · ") || "rien à faire";
async function paintSync(root) {
  const box = $("#cb-sync", root); if (!box) return;
  let C = {}, R = {};
  try { [C, R] = await Promise.all([cb.convsync(), cb.replica()]); } catch (e) { box.innerHTML = `<div class="sec-head"><h2 class="sec-title">Entre vos PC</h2></div><p class="note">${esc(e.message)}</p>`; return; }
  C = C || {}; R = R || {};
  const peers = R.peers || [], last = {}; for (const x of C.recent || []) if (x.id) last[x.id] = x.result;
  const div = Object.values(last).filter((r) => r === "divergente");
  const job = R.job && !R.job.done ? R.job : null;
  box.innerHTML = `<div class="sec-head"><h2 class="sec-title">Entre vos PC</h2></div>
    <ul class="set-card">
      <li class="set-row static"><span class="set-ic">${icon("route")}</span><span class="set-main"><b>Agents et conversations</b>
        <small>${C.ts ? `Dernière synchro ${esc(when(C.ts))} · ` + Object.entries(C.report || {}).map(([pc, r]) => `${esc(pc)} : ${esc(SUM(r))}`).join(" ; ") : "Automatique toutes les 5 minutes"}</small></span>
        <button class="btn small" id="cb-sync-now">Synchroniser</button></li>
      ${div.length ? `<li class="set-row static"><span class="set-ic">${icon("alert")}</span><span class="set-main"><b>${div.length} conversation(s) continuée(s) des deux côtés</b><small>Rien n'a été écrasé : chaque PC garde sa version.</small></span></li>` : ""}
      ${peers.map((pc) => `<li class="set-row static"><span class="set-ic">${icon("pc")}</span><span class="set-main"><b>Copie de sauvegarde vers ${esc(pc)}</b>
        <small>${job && job.peer === pc ? "En cours : " + Object.entries(job.progress || {}).map(([c, v]) => `${esc(c)} ${v[0]}/${v[1]}`).join(" · ") : "Agents, mémoire, skills et archive des conversations ; seulement ce qui a changé, vérifié par SHA-256."}</small></span>
        <button class="btn small ghost" data-rep="${esc(pc)}" ${job ? "disabled" : ""}>Copier</button></li>`).join("")}
      ${(R.history || []).slice(-3).reverse().map((h) => `<li class="set-row static"><span class="set-ic">${icon("check")}</span><span class="set-main"><b>${esc(h.peer || h.to || "")}</b><small>${esc(when(h.ts || h.ended || ""))} · ${esc(h.summary || (h.files != null ? h.files + " fichiers" : "copie faite"))}</small></span></li>`).join("")}
    </ul>`;
  $("#cb-sync-now", box).onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = "Synchro…";
    try { const r = await cb.convsyncNow(); toast(Object.entries(r.report || {}).map(([pc, x]) => `${pc} : ${SUM(x)}`).join(" ; ") || "Aucun autre PC."); } catch (err) { toast(err.message, { kind: "err" }); }
    paintSync(root);
  };
  $$("[data-rep]", box).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try {
      const dry = await cb.replicaSend(b.dataset.rep, true);
      const cs = Object.values(dry.categories || {}), n = cs.reduce((a, c) => a + (c.to_send || 0), 0), by = cs.reduce((a, c) => a + (c.bytes_to_send || 0), 0);
      if (!n) { toast(`${b.dataset.rep} a déjà tout : rien à copier.`); b.disabled = false; return; }
      if (!(await confirmSheet({ title: `Copier vers ${b.dataset.rep} ?`, text: `${n} fichier(s) nouveaux ou modifiés (${fmtBytes(by)}). Rien n'est supprimé là-bas ; ce qui serait remplacé est mis de côté.`, ok: "Copier" }))) { b.disabled = false; return; }
      await cb.replicaSend(b.dataset.rep, false); toast("Copie lancée.");
      const t = setInterval(async () => { const st = await cb.replica().catch(() => null); if (!st || !st.job || st.job.done) { clearInterval(t); if (st?.job?.error) toast(st.job.error, { kind: "err" }); else toast("Copie terminée et vérifiée."); } paintSync(root); }, 2500);
    } catch (err) { toast(err.message, { kind: "err" }); b.disabled = false; }
  }));
}
