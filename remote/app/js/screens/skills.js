// Skills : tout ce que Claude et les agents savent faire en plus. « Actif » = chargé dans chaque conversation de ClaudyBot
// (dossier passé en --add-dir). Bibliothèque = installé mais pas chargé (économise le contexte). Installation par lien GitHub,
// audit de sécurité avant activation, quarantaine au lieu d'effacer.
import { $, $$, el, esc, toast, haptic, skeleton, sheet, confirmSheet } from "../ui.js";
import { icon } from "../icons.js";
import { md } from "../md.js";
import { cb } from "../claudy/api.js";
import { api } from "../api.js";

const AUDIT = { ok: ["Rien de suspect", "ok"], low: ["Accès réseau ou code dynamique", "ok"], med: ["À relire", "warn"], high: ["Risque élevé", "err"] };

export async function render(root, { setBar }) {
  setBar({ title: "Skills", eyebrow: "Claude et agents", back: true, fab: false, tabbar: false });
  let where = "", q = "", data = null;
  root.innerHTML = `<div class="scroll"><div class="sk-top">
      <form class="sk-inst card" id="sk-inst" autocomplete="off">
        <div class="sk-inst-head"><span class="sk-inst-ic">${icon("download")}</span><div><b>Ajouter un skill</b><small>Lien d'un dépôt GitHub (ou d'un dossier du dépôt). Chaque skill est audité avant usage.</small></div></div>
        <input id="sk-url" class="input mono" type="url" required placeholder="https://github.com/auteur/depot" spellcheck="false" aria-label="Lien GitHub">
        <div class="sk-inst-foot"><button type="button" class="sk-act-row" id="sk-act" role="switch" aria-checked="true"><span class="switch on"><i></i></span><span><b>Activer après l'audit</b><small>Sauf si le risque est élevé</small></span></button>
        <button class="btn primary" type="submit">Installer</button></div></form>
      <div id="sk-forge"></div>
      <input class="input" id="sk-q" type="search" placeholder="Chercher un skill…" aria-label="Chercher un skill">
      <div class="seg small" role="radiogroup" aria-label="Filtre">${[["", "Tous"], ["active", "Actifs"], ["library", "Bibliothèque"]].map(([v, n]) =>
        `<button type="button" role="radio" data-w="${v}" aria-checked="${v === where}" class="${v === where ? "on" : ""}">${n}</button>`).join("")}</div>
      <p class="note" id="sk-sum"></p></div><ul class="set-list" id="sk-list">${skeleton(6)}</ul></div>`;
  const list = $("#sk-list", root);
  // Forge (2.20) : une demande revenue au moins trois fois peut devenir un skill
  const forge = (items) => {
    const box = $("#sk-forge", root);
    box.innerHTML = items.length ? `<h2 class="group">Demandes qui reviennent</h2>${items.map((p) => `<div class="card sk-forge"><p>${esc(p.sample.slice(0, 160))}</p><small>${p.count} fois en 30 jours</small>
      <div class="row-btns"><button type="button" class="btn small ghost" data-no="${p.id}">Ignorer</button><button type="button" class="btn small primary" data-yes="${p.id}">En faire un skill</button></div></div>`).join("")}` : "";
    $$("[data-no]", box).forEach((b) => (b.onclick = async () => { haptic(6); try { forge((await api.lab.forgeIgnore(b.dataset.no)).proposals); } catch (e) { toast(e.message, { kind: "err" }); } }));
    $$("[data-yes]", box).forEach((b) => (b.onclick = () => {
      const p = items.find((x) => x.id === b.dataset.yes);
      const ask = `Je te fais souvent ces demandes :\n${p.examples.map((x) => "- " + x).join("\n")}\n\nÉcris un skill qui les couvre, dans mon dossier personnel .claude/skills (un dossier au nom court avec son SKILL.md : quand l'utiliser, les étapes, comment vérifier). Montre-le-moi avant de l'écrire.`;
      location.hash = "#/chat/new?" + new URLSearchParams({ text: ask, ...(p.cwd ? { cwd: p.cwd } : {}) });
    }));
  };
  api.lab.forge().then(forge).catch(() => {});
  const paint = () => {
    if (!data) return;
    $("#sk-sum", root).textContent = `${data.total} skill${data.total > 1 ? "s" : ""} · ${data.active} actif${data.active > 1 ? "s" : ""} (chargés dans chaque conversation)`;
    list.innerHTML = data.skills.map((k) => `<li class="set-row sk-it"><button type="button" class="sk-open" data-open="${esc(k.name)}"><span class="set-ic">${icon("bolt")}</span>
        <span class="set-main"><b>${esc(k.name)}</b><small>${esc(k.description.slice(0, 160))}</small></span></button>
        <button type="button" class="switch-btn" role="switch" aria-checked="${k.where === "active"}" aria-label="Activer ${esc(k.name)}" data-tg="${esc(k.name)}"><span class="switch ${k.where === "active" ? "on" : ""}" aria-hidden="true"><i></i></span></button></li>`).join("")
      || `<li class="note">Aucun skill${q ? " pour « " + esc(q) + " »" : ""}.</li>`;
    $$("[data-tg]", list).forEach((b) => (b.onclick = async () => {
      const on = b.getAttribute("aria-checked") !== "true"; b.disabled = true;
      try { await cb.skillToggle(b.dataset.tg, on); haptic(6); toast(on ? "Activé : chargé dès la prochaine réponse." : "Désactivé (reste dans la bibliothèque)."); await load(); }
      catch (e) { toast(e.message, { kind: "err" }); b.disabled = false; }
    }));
    $$("[data-open]", list).forEach((b) => (b.onclick = () => detail(b.dataset.open)));
  };
  const load = async () => { try { data = await cb.skills(q, where); paint(); } catch (e) { list.innerHTML = `<li class="note" role="alert">${esc(e.message)}</li>`; } };
  async function detail(name) {
    let d; try { d = await cb.skillGet(name); } catch (e) { return toast(e.message, { kind: "err" }); }
    const [lbl, cls] = AUDIT[d.audit.level] || ["?", ""];
    const body = el(`<div class="sk-detail"><p class="sk-audit ${cls}">${icon("shield")}Audit : ${esc(lbl)} · ${d.files.length} fichier${d.files.length > 1 ? "s" : ""}</p>
      ${d.audit.findings.slice(0, 6).map((f) => `<p class="note mono">${esc(f.file)}:${f.line} — ${esc(f.why)}</p>`).join("")}
      <div class="md sk-md">${md(d.skill_md.replace(/^---[\s\S]*?---\s*/, ""))}</div>
      <details><summary>Modifier le SKILL.md</summary><textarea class="input mono" rows="14" spellcheck="false"></textarea>
        <button type="button" class="btn block" data-save>${icon("check")}Enregistrer</button></details>
      <button type="button" class="btn block danger" data-q>${icon("archive")}Mettre en quarantaine (retiré, récupérable)</button></div>`);
    $("textarea", body).value = d.skill_md;
    const sh = sheet({ title: name, sub: d.where === "active" ? "Actif" : "Bibliothèque", body });
    $("[data-save]", body).onclick = async () => { try { await cb.skillSave(name, $("textarea", body).value); toast("Skill enregistré."); sh.close(); load(); } catch (e) { toast(e.message, { kind: "err" }); } };
    $("[data-q]", body).onclick = async () => {
      if (!(await confirmSheet({ title: "Quarantaine", text: `« ${name} » ne sera plus proposé ni chargé. Il reste récupérable dans state/quarantine.`, ok: "Mettre en quarantaine", danger: true }))) return;
      try { await cb.skillQuarantine(name); toast("Mis en quarantaine."); sh.close(); load(); } catch (e) { toast(e.message, { kind: "err" }); }
    };
  }
  let t = 0;
  $("#sk-q", root).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); load(); }, 250); };
  $$("[data-w]", root).forEach((b) => (b.onclick = () => { where = b.dataset.w; $$("[data-w]", root).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", String(x === b)); }); load(); }));
  $("#sk-act", root).onclick = (e) => { const b = e.currentTarget, on = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", on); $(".switch", b).classList.toggle("on", on); };
  $("#sk-inst", root).onsubmit = async (e) => {
    e.preventDefault(); const btn = $("#sk-inst button", root); btn.disabled = true; btn.textContent = "Installation…";
    try {
      const r = await cb.skillInstall($("#sk-url", root).value.trim(), $("#sk-act", root).getAttribute("aria-checked") === "true");
      toast(`${r.installed.length} skill${r.installed.length > 1 ? "s" : ""} installé${r.installed.length > 1 ? "s" : ""} : ${r.installed.map((x) => x.name + (x.audit === "high" ? " (risque élevé, non activé)" : "")).join(", ")}`);
      $("#sk-url", root).value = ""; await load();
    } catch (err) { toast(err.message, { kind: "err" }); }
    btn.disabled = false; btn.innerHTML = `${icon("download")}Installer`;
  };
  await load();
}
