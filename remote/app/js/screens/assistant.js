// Assistant de démarrage ClaudyBot : comptes, stockage, contexte, import — simple, beau, sur téléphone comme sur PC.
import { $, $$, el, esc, toast, haptic } from "../ui.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";
import { cb, fmtBytes, KIND_LABEL } from "../claudy/api.js";
import { addSheet } from "./comptes.js";
import { diskCard, paintMeters } from "./stockage.js";
import { planTable } from "./importer.js";

const STEPS = [["welcome", "Bienvenue"], ["accounts", "Comptes"], ["storage", "Stockage"], ["context", "Contexte"], ["import", "Import"], ["done", "Prêt"]];

export async function render(root, { setBar, query }) {
  setBar({ title: "Premiers pas", eyebrow: "ClaudyBot", back: true, actions: false, tabbar: false });
  let i = Math.max(0, STEPS.findIndex((s) => s[0] === (query?.get("etape") || "welcome")));
  const st = { acc: null, sto: null, ctx: null, src: null, plan: null, chosen: null, max: "", ctxv: "auto", imported: null, stored: null };
  const go = (n) => { i = Math.max(0, Math.min(STEPS.length - 1, n)); haptic(6); cb.setupStep(STEPS[i][0], i === STEPS.length - 1 ? { done: true } : {}).catch(() => {}); paint(); };
  async function paint() {
    const [id] = STEPS[i];
    root.innerHTML = `<div class="scroll cb-wiz" data-step="${id}">
      <div class="cb-geo big" aria-hidden="true"><i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i></div>
      <nav class="cb-prog" aria-label="Étapes">${STEPS.map(([k, n], j) => `<button class="${j === i ? "on" : j < i ? "past" : ""}" data-j="${j}" aria-label="${n}" ${j > i + 1 ? "disabled" : ""}><span>${j + 1}</span><small>${n}</small></button>`).join("")}</nav>
      <section class="cb-wiz-body" id="wb"><div class="sk sk-card"></div></section>
      <footer class="cb-wiz-foot">${i > 0 && i < STEPS.length - 1 ? `<button class="btn ghost" id="wprev">Retour</button>` : "<span></span>"}
        ${i < STEPS.length - 1 ? `<button class="btn primary" id="wnext">${i === 0 ? "Commencer" : "Continuer"}${icon("chev")}</button>` : `<a class="btn primary" href="#/">Aller au Tableau</a>`}</footer></div>`;
    $$(".cb-prog [data-j]", root).forEach((b) => (b.onclick = () => go(+b.dataset.j)));
    const prev = $("#wprev", root); if (prev) prev.onclick = () => go(i - 1);
    const next = $("#wnext", root); if (next) next.onclick = () => onNext(id).then((ok) => ok !== false && go(i + 1));
    const wb = $("#wb", root);
    try { await steps[id](wb); } catch (e) { wb.innerHTML = `<p class="note err">${esc(e.message)}</p>`; }
  }
  async function onNext(id) {
    if (id === "storage" && st.chosen && !st.stored) {
      const b = $("#wnext", root); b.disabled = true; b.textContent = "Rangement…";
      try { st.stored = await cb.storageSetup(st.chosen, st.max || null); toast("Tout est rangé dans ClaudyBot sur " + st.chosen); }
      catch (e) { toast(e.message, { kind: "err" }); b.disabled = false; return false; }
    }
    if (id === "context") { try { await cb.setContext(null, st.ctxv, "sonnet"); } catch (e) { toast(e.message, { kind: "err" }); return false; } }
    return true;
  }
  const steps = {
    async welcome(wb) {
      wb.innerHTML = `<div class="cb-welcome">${mascotSVG({ size: 120, cls: "idle" })}<h1 class="display">Bienvenue, Monsieur</h1>
        <p class="lede">Quatre réglages, deux minutes. Vous pourrez tout changer ensuite dans les Réglages.</p>
        <ul class="cb-wl">${[["key", "Comptes Claude", "Ajoutez d'autres comptes, sans clé API. Bascule automatique à la limite."], ["archive", "Stockage", "Choisissez le disque : W: par défaut s'il est branché."], ["sliders", "Contexte", "Auto, 200K, 400K ou 1M, comme dans Claude."], ["layers", "Import", "Rapatriez agents, skills et conversations de Grok Bot ou OpenBot."]].map(([ic, t, d]) => `<li>${icon(ic)}<div><b>${t}</b><small>${d}</small></div></li>`).join("")}</ul></div>`;
    },
    async accounts(wb) {
      st.acc = await cb.accounts();
      const a = st.acc.accounts;
      wb.innerHTML = `<h2 class="display small">Vos comptes Claude</h2><p class="lede">ClaudyBot utilise déjà le compte connecté sur ce PC. Ajoutez-en d'autres pour ne jamais être bloqué par une limite.</p>
        <ul class="cb-mini">${a.map((x) => `<li class="card"><span class="cb-acc-ic">${icon(x.system ? "pc" : "globe")}</span><div><b>${esc(x.label)}</b><small>${esc(KIND_LABEL[x.kind])} · ${esc(x.plan_info?.label || "abonnement inconnu")}</small></div><span class="cb-dot s-${esc(x.health?.state || "ok")}"></span></li>`).join("")}</ul>
        <button class="btn ghost wide" id="wadd">${icon("plus")}<span>Ajouter un compte</span></button>
        <button class="set-row card" role="switch" aria-checked="${st.acc.settings.auto_switch}" id="wsw"><span class="set-main"><b>Bascule automatique à la limite</b><small>Le fil continue sur le compte suivant avec tout son contexte</small></span><span class="switch ${st.acc.settings.auto_switch ? "on" : ""}"><i></i></span></button>
        ${a.find((x) => x.system)?.plan_info ? `<p class="note">${icon("gauge")} ${esc(a.find((x) => x.system).plan_info.label)} : ${esc(a.find((x) => x.system).plan_info.note)}</p>` : ""}`;
      $("#wadd", wb).onclick = () => addSheet(() => steps.accounts(wb));
      $("#wsw", wb).onclick = async () => { await cb.accSettings({ auto_switch: !st.acc.settings.auto_switch }); steps.accounts(wb); };
    },
    async storage(wb) {
      st.sto = st.sto || await cb.storage();
      const ds = st.sto.disks; const pref = ds.find((d) => d.preferred);
      if (!st.chosen) st.chosen = pref ? pref.root : (st.sto.suggest?.categories?.projects?.root || ds[0]?.root);
      wb.innerHTML = `<h2 class="display small">Où ranger ClaudyBot ?</h2><p class="lede">Agents, projets, conversations et sauvegardes iront dans <span class="mono">${esc(st.chosen || "")}ClaudyBot</span>.</p>
        ${pref || !st.sto.suggest?.categories?.projects?.note ? "" : `<div class="alert-card card">${icon("alert")}<p>${esc(st.sto.suggest.categories.projects.note)}</p></div>`}
        <ul class="cb-disks pick" role="radiogroup">${ds.map((d) => diskCard(d, { pick: true, chosen: d.root === st.chosen })).join("")}</ul>
        <label class="lbl">Taille maximale pour ClaudyBot sur ce disque (Go, facultatif)<input class="input" id="wmax" type="number" min="1" inputmode="numeric" placeholder="Sans limite"></label>
        <p class="note">${esc((st.sto.suggest?.categories?.projects?.why || []).join(" · "))}</p>`;
      paintMeters(wb); $("#wmax", wb).value = st.max; $("#wmax", wb).oninput = (e) => (st.max = e.target.value);
      $$(".cb-disk", wb).forEach((li) => { li.setAttribute("role", "radio"); li.setAttribute("tabindex", "0"); li.setAttribute("aria-checked", String(li.dataset.root === st.chosen));
        li.onclick = () => { st.chosen = li.dataset.root; st.stored = null; haptic(6); steps.storage(wb); }; });
    },
    async context(wb) {
      st.ctx = st.ctx || await cb.context(null, "sonnet"); st.ctxv = st.ctxv || st.ctx.setting || "auto";
      wb.innerHTML = `<h2 class="display small">Fenêtre de contexte</h2><p class="lede">Combien de conversation Claude garde avant de résumer. Modifiable pour chaque fil.</p>
        <div class="cb-ctx-opts" role="radiogroup">${st.ctx.options.map((o) => `<button type="button" role="radio" class="cb-ctx-o ${String(st.ctxv) === String(o.value) ? "on" : ""}" aria-checked="${String(st.ctxv) === String(o.value)}" data-v="${esc(o.value)}"><b>${esc(o.label)}</b><small>${esc(o.desc || "")}</small></button>`).join("")}</div>
        ${st.ctx.suggestion ? `<p class="note">${icon("wand")} Suggestion : <b>${esc(st.ctx.suggestion.label)}</b> — ${esc(st.ctx.suggestion.why)}</p>` : ""}`;
      $$("[data-v]", wb).forEach((b) => (b.onclick = () => { st.ctxv = b.dataset.v; haptic(6); steps.context(wb); }));
    },
    async import(wb) {
      const src = st.src || (st.src = (await cb.importSources()).sources);
      wb.innerHTML = `<h2 class="display small">Importer l'existant</h2><p class="lede">Grok Bot, OpenBot ou un dossier : un aperçu d'abord, rien n'est écrit sans votre accord.</p>
        <ul class="set-card">${src.map((s) => `<li><button class="set-row" data-src="${esc(s.path)}"><span class="set-ic">${icon(s.format === "zip" ? "archive" : "folder")}</span><span class="set-main"><b class="mono">${esc(s.path)}</b><small>${esc(s.format)}${s.size ? " · " + fmtBytes(s.size) : ""}</small></span>${icon("chev")}</button></li>`).join("") || `<li class="set-row static"><span class="set-main"><small>Aucune source trouvée sur ce PC. Vous pourrez importer plus tard depuis Réglages › Importer.</small></span></li>`}</ul>
        <div id="wplan">${st.plan ? `<div class="card cb-plan-c">${planTable(st.plan)}<div class="row-btns"><button class="btn primary" id="wapply">Importer</button></div></div>` : ""}${st.imported ? `<p class="note ok">${icon("check")} ${st.imported.created} éléments importés.</p>` : ""}</div>`;
      $$("[data-src]", wb).forEach((b) => (b.onclick = async () => { $("#wplan", wb).innerHTML = `<div class="sk sk-card"></div>`; try { st.plan = await cb.importPlan(b.dataset.src); } catch (e) { toast(e.message, { kind: "err" }); } steps.import(wb); }));
      const ap = $("#wapply", wb); if (ap) ap.onclick = async () => { ap.disabled = true; ap.textContent = "Import…"; try { st.imported = await cb.importApply(st.plan.id); st.plan = null; } catch (e) { toast(e.message, { kind: "err" }); } steps.import(wb); };
    },
    async done(wb) {
      wb.innerHTML = `<div class="cb-welcome">${mascotSVG({ size: 110, cls: "happy" })}<h1 class="display">C'est prêt, Monsieur</h1>
        <p class="lede">Vos comptes, votre stockage et votre contexte sont réglés. Tout reste modifiable dans Réglages.</p>
        <div class="cb-done-links"><a class="set-row card" href="#/comptes">${icon("key")}<span class="set-main"><b>Comptes</b></span>${icon("chev")}</a><a class="set-row card" href="#/stockage">${icon("archive")}<span class="set-main"><b>Stockage</b></span>${icon("chev")}</a><a class="set-row card" href="#/importer">${icon("layers")}<span class="set-main"><b>Importer</b></span>${icon("chev")}</a></div></div>`;
    },
  };
  paint();
}
