// Pages publiées (2.33) : tout ce qui est visible sur Internet depuis ClaudyBot. Ouvrir, copier, partager, mettre à jour, retirer.
import { $, $$, el, esc, haptic, skeleton, toast } from "../ui.js";
import { icon } from "../icons.js";
import { cb } from "../claudy/api.js";
import { t } from "../i18n.js";
import { ago, copyLink, shareLink, size, until, withdraw } from "../publier.js";

const MODES = [["ask", "Me demander", "Claude propose, vous acceptez sur le téléphone."], ["auto", "Sans demander", "Claude publie directement. S'il repère une donnée personnelle, il demande quand même."], ["off", "Jamais", "Aucune page ne part sur Internet."]];

export async function render(root, { setBar }) {
  setBar({ title: "Pages publiées", eyebrow: "Visibles sur Internet" });
  root.innerHTML = `<div class="scroll"><header class="page-head"><h1 class="display">Pages publiées</h1>
      <p class="lede">Les pages que Claude a mises en ligne pour vous. Toute personne qui a l'adresse peut les voir.</p></header>
    <div id="pb-list">${skeleton(2, "card")}</div><div id="pb-set"></div></div>`;
  let d = null, timer = 0;
  const row = (p) => {
    const st = p.state === "on" ? (p.online === false ? "GitHub la prépare…" : p.expires ? `En ligne jusqu'au ${until(p.expires)}` : "En ligne") : p.state === "expired" ? "Expirée" : "Retirée";
    const li = el(`<li class="pb-page" data-st="${p.state}"><div class="pb-h"><b data-nt></b><span class="tag">${esc(st)}</span></div>
      ${p.state === "on" ? `<a class="pb-link mono" target="_blank" rel="noopener noreferrer" data-nt></a>` : ""}<small></small>
      <div class="pb-acts">${p.state === "on" ? `<button type="button" class="btn small" data-x="copy">${icon("copy")}Copier</button><button type="button" class="btn small" data-x="share">${icon("share")}Partager</button>
        <button type="button" class="btn small" data-x="update">${icon("refresh")}Mettre à jour</button><button type="button" class="btn small ghost danger" data-x="withdraw">${icon("trash")}Retirer</button>`
      : `${p.artifact ? `<button type="button" class="btn small" data-x="again">${icon("globe")}Publier de nouveau</button>` : ""}<button type="button" class="btn small ghost" data-x="forget">Enlever de la liste</button>`}</div></li>`);
    $("b", li).textContent = p.title; const a = $(".pb-link", li); if (a) { a.href = p.url; a.textContent = p.url.replace(/^https?:\/\//, ""); }
    $("small", li).textContent = [p.hostName, d.pcs.length > 1 ? p.pc : "", size(p.bytes), ago(p)].filter(Boolean).join(" · ");
    $$("[data-x]", li).forEach((b) => (b.onclick = async () => {
      haptic(8); const x = b.dataset.x;
      if (x === "copy") return copyLink(p.url); if (x === "share") return shareLink(p); if (x === "withdraw") return withdraw(p, load);
      b.disabled = true;
      try {
        if (x === "forget") await cb.publicAct(p.id, "forget", {}, p.pc);
        else if (x === "again") { const { publishSheet } = await import("../publier.js"); publishSheet({ id: p.artifact, title: p.title, pc: p.pc }, load); b.disabled = false; return; }
        else { toast("Mise en ligne…"); await cb.publicAct(p.id, "update", {}, p.pc); toast("Page à jour, à la même adresse."); }
        load();
      } catch (e) { toast(e.message, { kind: "err", ms: 7000 }); b.disabled = false; }
    }));
    return li;
  };
  const paint = () => {
    const box = $("#pb-list", root), on = d.pages.filter((p) => p.state === "on"), off = d.pages.filter((p) => p.state !== "on"); box.innerHTML = "";
    if (!d.pages.length) box.append(el(`<p class="note nt-none">Aucune page publique. Ouvrez un artefact puis « Rendre publique », ou demandez à Claude : « mets cette page en ligne ».</p>`), el(`<a class="btn" href="#/artefacts">${icon("layers")}Voir les artefacts</a>`));
    if (on.length) { const ul = el(`<ul class="pb-list"></ul>`); on.forEach((p) => ul.append(row(p))); box.append(ul); }
    if (off.length) { const ul = el(`<ul class="pb-list"></ul>`); off.forEach((p) => ul.append(row(p))); box.append(el(`<h2 class="group">Plus en ligne</h2>`), ul); }
    const gh = d.hosts.find((h) => h.id === "github"), s = $("#pb-set", root);
    s.innerHTML = `<h2 class="group">Réglages</h2><fieldset class="pb-hosts"><legend>Quand Claude veut publier une page</legend>${MODES.map(([k, n, w]) => `<label class="pb-host"><input type="radio" name="pbm" value="${k}" ${d.mode === k ? "checked" : ""}><span><b>${n}</b><small>${w}</small></span></label>`).join("")}</fieldset>
      <p class="note">${gh.why ? `GitHub Pages : ${esc(t(gh.why))} <a href="#/comptes">Comptes</a>` : `GitHub Pages : connecté (<span data-nt>${esc(gh.account || "")}</span>).`} Une clé ou un mot de passe trouvé dans une page arrête toujours la publication.</p>`;
    $$("[name=pbm]", s).forEach((x) => (x.onchange = async () => { haptic(8); try { await Promise.all(d.pcs.map((pc) => cb.publicSettings({ mode: x.value }, pc))); d.mode = x.value; toast("Réglage enregistré."); } catch (e) { toast(e.message, { kind: "err" }); load(); } }));
  };
  const load = async () => {
    clearTimeout(timer);
    try { d = await cb.publicList(); if (!root.isConnected) return; paint(); } catch (e) { if (!d) $("#pb-list", root).innerHTML = `<p class="note" role="alert">${esc(e.message)}</p>`; return; }
    if (d.pages.some((p) => p.state === "on" && p.online === false)) timer = setTimeout(() => root.isConnected && load(), 6000);
  };
  await load();
  return { leave() { clearTimeout(timer); } };
}
