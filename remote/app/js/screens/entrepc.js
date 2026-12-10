// Entre vos PC (2.21) : mêmes agents, mémoire et skills, et sauvegardes chiffrées croisées.
import { api } from "../api.js";
import { $, $$, el, esc, skeleton, toast, haptic, when, sheet, confirmSheet } from "../ui.js";
import { icon } from "../icons.js";

const size = (n) => (n > 1048576 ? (n / 1048576).toFixed(1).replace(".", ",") + " Mo" : Math.max(1, Math.round(n / 1024)) + " Ko");
const stamp = (name) => { const m = name.match(/_(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)/); return m ? `${m[3]}/${m[2]} à ${m[4]}:${m[5]}` : name; };
const files = (list) => (list.length ? `<ul class="ep-files">${list.slice(0, 40).map((f) => `<li class="mono">${esc(f)}</li>`).join("")}${list.length > 40 ? `<li>… et ${list.length - 40} autres</li>` : ""}</ul>` : "");

export async function render(root, { setBar }) {
  setBar({ title: "Entre vos PC", eyebrow: "ClaudyBot", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll ep"><header class="page-head"><h1 class="display">Entre vos PC</h1></header>
    <h2 class="group">Mêmes agents, mémoire et skills</h2><div id="sy">${skeleton(1, "card")}</div>
    <h2 class="group">Sauvegardes chiffrées</h2><div id="sb">${skeleton(1, "card")}</div></div>`;
  const failed = (box, e) => { box.innerHTML = `<p class="note" role="alert">${esc(e.status === 404 ? "ClaudyBot pas à jour sur ce PC." : e.message)}</p>`; };

  async function sync(report) {
    const box = $("#sy", root);
    let s;
    try { s = await api.sys.syncStatus(); } catch (e) { return failed(box, e); }
    if (!root.isConnected) return;
    if (!s.peers.length) { box.innerHTML = `<p class="note">Aucun autre PC appairé.</p>`; return; }
    box.innerHTML = `<section class="card ep-card"><p class="note">${s.last ? `Dernière fois ${esc(when(s.last.ts))} avec ${esc(s.last.peer)}.` : "Jamais synchronisé."} Rien n'est supprimé ; un fichier changé des deux côtés vous est demandé.</p>
      ${s.peers.map((p) => `<div class="art-acts"><button type="button" class="btn small ghost" data-plan="${esc(p)}">${icon("search")}Voir avec ${esc(p)}</button><button type="button" class="btn small primary" data-run="${esc(p)}">${icon("refresh")}Synchroniser</button></div>`).join("")}
      <div id="sy-out">${report || ""}</div></section>
      ${s.conflicts.length ? `<section class="card ep-card"><p><b>${s.conflicts.length} fichier${s.conflicts.length > 1 ? "s" : ""} changé${s.conflicts.length > 1 ? "s" : ""} des deux côtés</b></p>
        ${s.conflicts.map((c, i) => `<div class="ep-conflict"><p class="mono">${esc(c.cat)}/${esc(c.rel)}</p><div class="art-acts"><button type="button" class="btn small ghost" data-i="${i}" data-keep="mine">Garder celui d'ici</button><button type="button" class="btn small ghost" data-i="${i}" data-keep="theirs">Prendre celui de ${esc(c.peer)}</button></div></div>`).join("")}</section>` : ""}`;
    const act = async (btn, fn) => { btn.disabled = true; haptic(6); try { await fn(); } catch (e) { toast(e.message, { kind: "err" }); btn.disabled = false; } };
    $$("[data-plan]", box).forEach((b) => (b.onclick = () => act(b, async () => {
      const p = await api.sys.syncPlan(b.dataset.plan);
      $("#sy-out", box).innerHTML = `<p>À recevoir de ${esc(p.peer)} : <b>${p.new.length}</b> nouveau(x), <b>${p.updated.length}</b> mis à jour, <b>${p.conflicts.length}</b> à choisir. ${p.same} identique(s).</p>${files([...p.new, ...p.updated])}`;
      b.disabled = false;
    })));
    $$("[data-run]", box).forEach((b) => (b.onclick = () => act(b, async () => {
      const r = await api.sys.syncRun(b.dataset.run);
      const here = r.here.new.length + r.here.updated.length;
      await sync(`<p role="status">Reçus ici : <b>${here}</b>. ${r.there ? `Reçus là-bas : <b>${r.there.received}</b>.` : "L'autre PC n'a pas répondu : " + esc(r.error || "")}</p>`);
    })));
    $$("[data-keep]", box).forEach((b) => (b.onclick = () => act(b, async () => {
      const c = s.conflicts[+b.dataset.i];
      await api.sys.syncResolve(c.peer, c.cat, c.rel, b.dataset.keep);
      toast("Choix appliqué sur les deux PC."); await sync();
    })));
  }

  const ask = (title, sub, confirmToo) => new Promise((resolve) => {
    const body = el(`<form class="form"><label class="lbl" for="sbp">Mot de secours</label><input id="sbp" class="input" type="password" autocomplete="off" minlength="12" required autofocus>
      ${confirmToo ? `<label class="lbl" for="sbp2">Encore une fois</label><input id="sbp2" class="input" type="password" autocomplete="off" required>
        <p class="note">Notez-le hors de vos PC. Il n'est gardé nulle part : sans lui, aucune sauvegarde ne peut être relue.</p>` : ""}
      <button class="btn primary block" type="submit">Valider</button></form>`);
    let value = null;
    const sh = sheet({ title, sub, body, onClose: () => resolve(value) });
    body.onsubmit = (e) => {
      e.preventDefault();
      const v = $("#sbp", body).value;
      if (confirmToo && v !== $("#sbp2", body).value) return toast("Les deux saisies diffèrent.");
      if (confirmToo && v.length < 12) return toast("12 caractères au moins.");
      value = v; sh.close();
    };
  });

  async function box() {
    const out = $("#sb", root);
    let s;
    try { s = await api.sys.safebox(); } catch (e) { return failed(out, e); }
    if (!root.isConnected) return;
    if (!s.ready) {
      out.innerHTML = `<section class="card ep-card"><p class="note">Agents, mémoire, skills, routines et pages, chiffrés, avec une copie sur l'autre PC. Jamais le PIN ni les comptes. Une fois le mot de secours choisi, une sauvegarde part chaque jour.</p>
        <div class="art-acts"><button type="button" class="btn small primary" data-set>${icon("shield")}Choisir un mot de secours</button></div></section>`;
    } else {
      out.innerHTML = `<section class="card ep-card"><p>${s.last ? `Dernière ${esc(when(s.last.ts))} : ${s.last.files} fichiers, ${size(s.last.bytes)}.` : "Aucune sauvegarde pour l'instant."}</p>
        ${s.last ? `<p class="note">${Object.entries(s.last.sent).map(([p, r]) => `${esc(p)} : ${esc(r)}`).join(" · ") || "Aucun autre PC appairé."}</p>` : ""}
        <div class="art-acts"><button type="button" class="btn small primary" data-now>${icon("archive")}Sauvegarder maintenant</button><button type="button" class="btn small ghost" data-set>Changer le mot</button></div></section>
        ${s.items.length ? `<div class="set-card">${s.items.slice(0, 14).map((it, i) => `<button type="button" class="set-row" data-r="${i}"><span class="set-ic">${icon("archive")}</span><span class="set-main"><b>${esc(stamp(it.name))}</b><small>${it.source ? "Reçue de " + esc(it.source) : "Faite sur ce PC"} · ${size(it.bytes)}</small></span>${icon("chev")}</button>`).join("")}</div>` : ""}`;
    }
    const set = $("[data-set]", out);
    if (set) set.onclick = async () => {
      const v = await ask("Mot de secours", "12 caractères au moins", true);
      if (!v) return;
      try { await api.sys.safeboxAct("secret", { passphrase: v }); toast("Mot de secours enregistré."); } catch (e) { toast(e.message, { kind: "err" }); }
      box();
    };
    const now = $("[data-now]", out);
    if (now) now.onclick = async () => { now.disabled = true; haptic(6); try { await api.sys.safeboxAct("now", {}); toast("Sauvegarde faite."); } catch (e) { toast(e.message, { kind: "err" }); } box(); };
    $$("[data-r]", out).forEach((b) => (b.onclick = async () => {
      const it = s.items[+b.dataset.r];
      const v = await ask("Restaurer cette sauvegarde", "Dans un dossier à part : rien n'est remplacé", false);
      if (!v) return;
      try {
        const r = await api.sys.safeboxAct("restore", { name: it.name, source: it.source, passphrase: v });
        sheet({ title: `${r.files} fichiers restaurés`, sub: "Rien de ce qui est en place n'a changé", body: el(`<div class="form"><p class="mono ep-path">${esc(r.folder)}</p></div>`) });
      } catch (e) { toast(e.message, { kind: "err" }); }
    }));
  }
  sync(); box();
}
