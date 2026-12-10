// Déclencheur « e-mail reçu » (2.22) : la boîte surveillée par ce PC, puis le filtre de la routine.
import { api } from "./api.js";
import { $, esc, toast, haptic } from "./ui.js";
import { icon } from "./icons.js";

export function mailFields(box, tr) {
  box.innerHTML = `<div class="mail-acc"><p class="note">Lecture de la boîte…</p></div>
    <div class="fld-row"><label class="fld"><span>Expéditeur</span><input data-m="from" autocapitalize="off" spellcheck="false" placeholder="facture@exemple.fr ou exemple.fr" value="${esc(tr.from || "")}"></label>
    <label class="fld"><span>Mot dans l'objet</span><input data-m="subject" placeholder="facture" value="${esc(tr.subject || "")}"></label></div>
    <p class="note">La routine reçoit seulement l'expéditeur et l'objet, et rien n'est marqué comme lu. Un expéditeur peut être imité : ne lui faites rien faire d'irréversible sur la seule foi d'un e-mail.</p>`;
  box.querySelectorAll("[data-m]").forEach((i) => (i.oninput = () => { tr[i.dataset.m] = i.value; }));
  const acc = $(".mail-acc", box);
  const ask = () => {
    acc.innerHTML = `<div class="mail-form"><label class="fld"><span>Adresse à surveiller</span><input data-a="user" type="email" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label class="fld"><span>Mot de passe d'application</span><input data-a="password" type="password" autocomplete="off"></label>
      <label class="fld"><span>Serveur IMAP (vide : trouvé d'après l'adresse)</span><input data-a="host" autocapitalize="off" spellcheck="false" placeholder="imap.exemple.fr"></label>
      <button type="button" class="btn small" data-save>${icon("check")}Vérifier et enregistrer</button>
      <p class="note">Créez ce mot de passe dans les réglages de sécurité de votre messagerie. Il est rangé dans le coffre de ce PC.</p><p class="err-line" role="alert" hidden></p></div>`;
    const get = (k) => $(`[data-a=${k}]`, acc);
    $("[data-save]", acc).onclick = async (e) => {
      const btn = e.currentTarget, err = $(".err-line", acc); err.hidden = true; btn.disabled = true; haptic(8);
      try {
        const s = await api.sys.mailSave({ user: get("user").value.trim(), password: get("password").value, host: get("host").value.trim() });
        get("password").value = ""; toast("Boîte enregistrée."); show(s);
      } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; }
    };
  };
  const show = (s) => {
    if (!s.ready) return ask();
    acc.innerHTML = `<div class="mail-ok"><span><b>${esc(s.user)}</b><small>${s.error ? esc(s.error) : "surveillée toutes les 2 minutes"}</small></span><button type="button" class="btn small ghost" data-forget>Oublier</button></div>`;
    $("[data-forget]", acc).onclick = async () => { try { await api.sys.mailForget(); toast("Boîte oubliée."); ask(); } catch (x) { toast(x.message, { kind: "err" }); } };
  };
  api.sys.mail().then(show).catch((e) => { acc.innerHTML = `<p class="note" role="alert">${esc(e.status === 404 ? "ClaudyBot pas à jour sur ce PC." : e.message)}</p>`; });
}
