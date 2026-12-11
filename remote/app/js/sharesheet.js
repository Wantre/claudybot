// 2.28 : « Partager » un projet — envoyer le lien, ou inviter des comptes GitHub précis (confirmé par le PIN).
import { api } from "./api.js";
import { $, $$, el, esc, sheet, toast, haptic, skeleton } from "./ui.js";
import { icon } from "./icons.js";

const PREPARE = "Prépare ce dossier pour GitHub : initialise git si besoin, écris un .gitignore qui écarte les secrets, les clés et les fichiers lourds, montre-moi la liste des fichiers qui partiraient, puis attends mon accord avant de créer un dépôt privé et de pousser.";

function askPin(title, text, ok) {
  return new Promise((res) => {
    let done = false;
    const f = el(`<form class="form" autocomplete="off"><p class="note"><span></span></p><label class="lbl" for="sh-pin">Code PIN</label>
      <input id="sh-pin" class="input mono" type="password" inputmode="numeric" autocomplete="off" required autofocus>
      <button type="submit" class="btn primary block"></button></form>`);
    $(".note span", f).textContent = text; $("button", f).textContent = ok;
    const sh = sheet({ title, body: f, onClose: () => { if (!done) res(null); } });
    f.onsubmit = (e) => { e.preventDefault(); const v = $("#sh-pin", f).value; done = true; sh.close(); res(v); };
  });
}

export function shareProject(cwd, name) {
  const body = el(`<div class="share">${skeleton(2, "card")}</div>`);
  const sh = sheet({ title: "Partager", sub: name, body });

  async function load() {
    let d;
    try { d = await api.share(cwd); }
    catch (e) { body.innerHTML = `<p class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message)}</span></p>`; return; }
    if (!d.repo) {
      body.innerHTML = `<p class="note"><span>Ce dossier n'est pas encore sur GitHub.</span></p>
        <button type="button" class="btn primary block" data-a="prepare">${icon("chat")}Demander à Claude de le préparer</button>`;
      $("[data-a=prepare]", body).onclick = () => { sh.close(); location.hash = `#/chat/new?cwd=${encodeURIComponent(cwd)}&project=${encodeURIComponent(name)}&text=${encodeURIComponent(PREPARE)}`; };
      return;
    }
    const people = [...(d.people || []).map((login) => ({ login })), ...(d.invitations || []).map((x) => ({ login: x.login, invitation: x.id }))];
    body.innerHTML = `
      <div class="share-repo"><b>${esc(d.repo)}</b>${d.private === undefined ? "" : `<span class="tag">${d.private ? "Privé" : "Public"}</span>`}</div>
      <div class="share-link"><button type="button" class="btn ghost" data-a="copy">${icon("copy")}Copier le lien</button>
        <button type="button" class="btn ghost" data-a="send">${icon("share")}Envoyer le lien</button></div>
      ${d.private ? `<p class="note"><span>Dépôt privé : seules les personnes invitées pourront ouvrir ce lien.</span></p>` : ""}
      ${d.error ? `<p class="turn-err" role="alert">${icon("alert")}<span>${esc(d.error)}</span></p>` : ""}
      ${d.admin ? `<form class="form share-form" autocomplete="off"><label class="lbl" for="sh-user">Inviter un compte GitHub</label>
          <div class="share-line"><input id="sh-user" class="input" maxlength="40" placeholder="nom du compte" autocomplete="off" autocapitalize="off" spellcheck="false" required>
          <button type="submit" class="btn primary">Inviter</button></div></form>
        ${people.length ? `<ul class="safe-list">${people.map((p, i) => `<li class="share-row"><span class="set-main"><b>${esc(p.login)}</b><small>${p.invitation ? "Invitation en attente" : "A accès"}</small></span>
          <button type="button" class="btn small ghost" data-rm="${i}">Retirer</button></li>`).join("")}</ul>` : `<p class="note"><span>Personne d'autre n'a accès pour l'instant.</span></p>`}`
        : d.error ? "" : `<p class="note"><span>Seul un administrateur du dépôt peut inviter.</span></p>`}`;
    $("[data-a=copy]", body).onclick = async () => { try { await navigator.clipboard.writeText(d.url); haptic(8); toast("Lien copié."); } catch { toast(d.url); } };
    $("[data-a=send]", body).onclick = async () => {
      if (navigator.share) { try { await navigator.share({ title: name, url: d.url }); return; } catch (e) { if (e.name === "AbortError") return; } }
      try { await navigator.clipboard.writeText(d.url); toast("Lien copié."); } catch { toast(d.url); }
    };
    const form = $(".share-form", body);
    if (form) form.onsubmit = async (e) => {
      e.preventDefault();
      const user = $("#sh-user", body).value.trim().replace(/^@/, "");
      if (!user) return;
      const rights = d.organization ? "avec les droits prévus par l'organisation" : "et pourra lire et modifier le dépôt";
      const pin = await askPin(`Inviter ${user} ?`, `${user} recevra une invitation de GitHub pour ${d.repo}, ${rights}.`, "Inviter");
      if (!pin) return;
      try { const r = await api.shareInvite(cwd, user, pin); haptic(12); toast(r.invited ? `Invitation envoyée à ${r.login}.` : `${r.login} avait déjà accès.`); load(); }
      catch (er) { toast(er.message, { kind: "err" }); }
    };
    $$("[data-rm]", body).forEach((b) => (b.onclick = async () => {
      const p = people[Number(b.dataset.rm)];
      const pin = await askPin(`Retirer ${p.login} ?`, p.invitation ? "L'invitation est annulée." : `${p.login} n'aura plus accès à ${d.repo}.`, "Retirer");
      if (!pin) return;
      try { await api.shareRemove(cwd, p.login, p.invitation, pin); toast("Accès retiré."); load(); } catch (er) { toast(er.message, { kind: "err" }); }
    }));
  }
  load();
}
