// Rendre une page publique (2.33) : ce qui part, chez qui, pour combien de temps, et ce qui a été repéré dedans. Rien ne part avant l'appui sur « Publier ».
import { $, $$, el, esc, haptic, sheet, toast, confirmSheet, when } from "./ui.js";
import { icon } from "./icons.js";
import { cb } from "./claudy/api.js";
import { locale, t } from "./i18n.js";

export const size = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1).replace(".", ",")}\u00a0Mo` : `${Math.max(1, Math.round(n / 1024))}\u00a0Ko`);
export const until = (iso) => new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "long" });

export async function copyLink(url) {
  try { await navigator.clipboard.writeText(url); } catch { const x = el("<textarea></textarea>"); x.value = url; document.body.append(x); x.select(); document.execCommand("copy"); x.remove(); }
  haptic(8); toast("Adresse copiée.");
}
export function shareLink(p) {
  if (window.CBNative?.share) return window.CBNative.share(p.title, p.url);
  if (navigator.share) return navigator.share({ title: p.title, url: p.url }).catch(() => {});
  return copyLink(p.url);
}

/** Feuille de publication d'un artefact. after(page) : une page vient d'être publiée, mise à jour ou retirée. */
export function publishSheet(a, after) {
  const body = el(`<div class="pb"><p class="note">Contrôle de la page…</p></div>`), sh = sheet({ title: "Rendre publique", sub: a.title, body });
  const fail = (e) => { body.innerHTML = `<p class="note" role="alert"></p>`; $("p", body).textContent = t(e.message); };
  const done = (p) => {
    const gh = p.host === "github" && !p.online;
    body.innerHTML = `<p class="pb-ok">${icon("check")}<span>${gh ? "Publiée. GitHub l'affichera dans une minute ou deux." : "En ligne."}</span></p><p class="pb-url mono" data-nt></p>
      <div class="pb-acts"><button type="button" class="btn primary" data-x="copy">${icon("copy")}Copier l'adresse</button><button type="button" class="btn" data-x="share">${icon("share")}Partager</button></div>
      <p class="note">Retirez-la quand vous voulez dans <a href="#/publiees">Pages publiées</a>.</p>`;
    $(".pb-url", body).textContent = p.url; $("[data-x=copy]", body).onclick = () => copyLink(p.url); $("[data-x=share]", body).onclick = () => shareLink(p);
  };
  const ask = (c) => {
    if (c.mode === "off") { body.innerHTML = `<p class="note">La publication de pages est coupée. Réglez-la dans <a href="#/publiees">Pages publiées</a>.</p>`; return; }
    const list = (rows) => rows.map((r) => `<li><span>${esc(t(r.what))}</span> <small class="mono" data-nt>${esc(r.file)}</small></li>`).join("");
    const ok = c.hosts.filter((h) => !h.why), cur = c.current && ok.some((h) => h.id === c.current.host) ? c.current.host : c.pref && ok.some((h) => h.id === c.pref) ? c.pref : ok[0]?.id;
    const what = { github: (h) => `Durable. L'adresse et le dépôt public montrent votre compte${h.account ? ` <b data-nt>${esc(h.account)}</b>` : ""}.`, brewpage: () => "Sans compte. Elle s'efface seule au bout de 30 jours. Un petit badge BrewPage s'ajoute à la page." };
    body.innerHTML = `${c.blocked.length ? `<div class="pb-warn no"><b>${icon("alert")}Publication impossible</b><ul>${list(c.blocked)}</ul><p>Demandez à Claude de le retirer, puis réessayez.</p></div>` : ""}
      ${!c.blocked.length && (c.doubt.length || c.warn.length) ? `<div class="pb-warn"><b>${icon("alert")}À vérifier avant de publier</b><ul>${list([...c.doubt, ...c.warn])}</ul></div>` : ""}
      ${c.blocked.length ? "" : `<fieldset class="pb-hosts"><legend class="sr-only">Hébergeur</legend>${c.hosts.map((h) => `<label class="pb-host${h.why ? " off" : ""}"><input type="radio" name="pbh" value="${h.id}" ${h.id === cur ? "checked" : ""} ${h.why ? "disabled" : ""}><span><b>${h.name}</b><small>${h.why ? esc(t(h.why)) : what[h.id](h)}</small></span></label>`).join("")}</fieldset>
      <p class="note">Toute personne qui a l'adresse pourra voir la page. ${c.files > 1 ? `${c.files}\u00a0fichiers` : "1\u00a0fichier"}, ${size(c.bytes)}.</p>
      ${c.doubt.length || c.warn.length ? `<label class="pb-sure"><input type="checkbox"><span>J'ai vérifié, publier quand même</span></label>` : ""}
      <button type="button" class="btn primary block" data-go ${ok.length ? "" : "disabled"}>${icon("globe")}<span>${c.current ? "Mettre à jour la page" : "Publier"}</span></button>`}`;
    const go = $("[data-go]", body), sure = $(".pb-sure input", body); if (!go) return;
    const name = () => { const h = $("[name=pbh]:checked", body)?.value; $("span", go).textContent = t(c.current && h === c.current.host ? "Mettre à jour la page" : "Publier"); go.disabled = !h || (sure && !sure.checked); };
    $$("input", body).forEach((x) => (x.onchange = name)); name();
    go.onclick = async () => {
      haptic(10); const h = $("[name=pbh]:checked", body).value; go.disabled = true; $("span", go).textContent = t("Mise en ligne…");
      try { const p = await cb.publicPublish({ artifact: a.id, host: h, confirm: !!sure?.checked }, a.pc); haptic([8, 40, 8]); done(p); after?.(p); }
      catch (e) { toast(e.message, { kind: "err", ms: 7000 }); name(); }
    };
  };
  cb.publicCheck({ artifact: a.id }, a.pc).then((c) => body.isConnected && ask(c), fail);
  return sh;
}

/** Retirer une page : elle disparaît d'Internet, l'artefact reste. */
export async function withdraw(p, after) {
  if (!(await confirmSheet({ title: "Retirer cette page d'Internet ?", text: "Son adresse ne répondra plus. Votre artefact reste dans ClaudyBot.", ok: "Retirer", danger: true }))) return;
  try { const r = await cb.publicAct(p.id, "withdraw", {}, p.pc); toast("Page retirée."); after?.(r); } catch (e) { toast(e.message, { kind: "err" }); }
}
export const ago = (p) => when(p.updated);
