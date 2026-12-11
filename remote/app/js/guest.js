// Invité en lecture seule (2.22) : un lien vers UNE conversation, à durée limitée, coupable à tout moment.
import { locale } from "./i18n.js";
import { api } from "./api.js";
import { $, $$, el, esc, toast, haptic, sheet } from "./ui.js";
import { icon } from "./icons.js";

const copy = async (text) => {
  try { if (window.CBNative?.copy) window.CBNative.copy(text); else await navigator.clipboard.writeText(text); toast("Lien copié."); }
  catch { toast("Copie impossible : sélectionnez le lien."); }
};

const until = (s) => new Date(s * 1000).toLocaleString(locale(), { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

export async function guestSheet(session) {
  const body = el(`<div class="form guest"><p class="note">La personne ne voit que les messages de cette conversation, sans les outils ni les fichiers. Elle doit être sur votre réseau Tailscale (ou ce PC partagé avec son compte).</p>
    <div class="seg" role="radiogroup" aria-label="Durée">${[[1, "1 h"], [24, "24 h"], [72, "3 jours"]].map(([h, n]) => `<button type="button" role="radio" aria-checked="${h === 24}" class="${h === 24 ? "on" : ""}" data-h="${h}">${n}</button>`).join("")}</div>
    <button type="button" class="btn primary block" data-make>${icon("eye")}Créer le lien</button><div class="g-new"></div><div class="g-list"></div></div>`);
  sheet({ title: "Inviter en lecture seule", body });
  let hours = 24;
  $$("[data-h]", body).forEach((b) => (b.onclick = () => {
    hours = +b.dataset.h; haptic(4);
    $$("[data-h]", body).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", x === b); });
  }));
  const list = async () => {
    const box = $(".g-list", body);
    let links = [];
    try { links = (await api.sys.guests(session)).links; }
    catch (e) { box.innerHTML = `<p class="note" role="alert">${esc(e.status === 404 ? "ClaudyBot pas à jour sur ce PC." : e.message)}</p>`; return; }
    box.innerHTML = links.map((l) => `<div class="g-row"><span><b>Lien ouvert</b><small>jusqu'au ${esc(until(l.expires))}, ${l.views ? `ouvert ${l.views} fois` : "pas encore ouvert"}</small></span><button type="button" class="btn small ghost" data-cut="${l.id}">Couper</button></div>`).join("");
    $$("[data-cut]", box).forEach((b) => (b.onclick = async () => {
      try { await api.sys.guestRevoke(b.dataset.cut); toast("Lien coupé."); $(".g-new", body).innerHTML = ""; list(); } catch (e) { toast(e.message, { kind: "err" }); }
    }));
  };
  $("[data-make]", body).onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true; haptic(8);
    try {
      const r = await api.sys.guestCreate(session, hours);
      const url = r.url || new URL(r.path, location.origin).href;
      $(".g-new", body).innerHTML = `<p class="mono ep-path">${esc(url)}</p><button type="button" class="btn small" data-copy>${icon("copy")}Copier le lien</button><p class="note">Le lien n'est montré qu'une fois.</p>`;
      $("[data-copy]", body).onclick = () => copy(url);
      list();
    } catch (err) { toast(err.message, { kind: "err" }); }
    btn.disabled = false;
  };
  list();
}
