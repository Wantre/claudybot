// Dépenses (2.19) : où part le quota (projets, agents, routines), prévision de fin de semaine, trace des derniers tours.
// Les montants sont des équivalents au tarif API public, à titre indicatif : l'abonnement n'est pas facturé au jeton.
import { api } from "../api.js";
import { $, $$, esc, skeleton, toast, haptic, money, when } from "../ui.js";
import { icon } from "../icons.js";
import { MODEL_META } from "./common.js";
import { forecastText, tok, dur } from "./limites.js";

export async function render(root, { setBar }) {
  setBar({ title: "Dépenses", eyebrow: "Limites", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll co"><header class="page-head"><h1 class="display">Où part <em>le quota</em></h1>
    <p class="lede">Montants en équivalent API, pour comparer : ce n'est pas une facture.</p></header>
    <div class="seg" role="radiogroup" aria-label="Période"><button type="button" role="radio" data-d="7">7 jours</button><button type="button" role="radio" data-d="30">30 jours</button></div>
    <div id="co">${skeleton(3, "card")}</div></div>`;
  let days = 7;

  const table = (title, rows, value, sub, empty) => {
    const max = Math.max(1e-9, ...rows.map(value));
    return `<h2 class="group">${title}</h2>${rows.length ? `<ul class="co-list card">${rows.map((r) => `<li><span class="co-name"><b>${esc(r.name)}</b><small>${esc(sub(r))}</small></span><span class="co-val">${money(r.cost)}</span>
      <span class="co-bar"><i data-w="${Math.max(2, Math.round((100 * value(r)) / max))}"></i></span></li>`).join("")}</ul>` : `<p class="note">${empty}</p>`}`;
  };

  async function load() {
    $$("[data-d]", root).forEach((b) => { const on = +b.dataset.d === days; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
    const box = $("#co", root);
    let d;
    try { d = await api.costs(days); } catch (e) { box.innerHTML = `<div class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message)}</span></div>`; return; }
    if (!root.isConnected) return;
    const f = d.forecast;
    box.innerHTML = `
      <section class="card co-top"><div><small>Total sur ${d.days} jours (ce PC)</small><b>${money(d.total)}</b></div>
        ${f ? `<p class="${f.full_at ? "warn" : ""}">Semaine à ${String(f.pct).replace(".", ",")} %. ${forecastText(f)}</p>` : `<p>${d.quota_known ? "Pas de fenêtre hebdomadaire sur ce compte." : "Quota du compte pas encore lu : ouvrez Limites."}</p>`}</section>
      <ul class="co-list card"><li class="co-switch"><button type="button" role="switch" aria-checked="${d.auto_quota}" data-auto><span class="co-name"><b>Auto économise quand le quota baisse</b><small>Dès 80 % de la semaine, le modèle automatique descend d'un cran (jamais pour la sécurité ou l'argent)</small></span><span class="switch ${d.auto_quota ? "on" : ""}" aria-hidden="true"><i></i></span></button></li></ul>
      ${table("Par projet", d.projects, (r) => r.cost, (r) => `${tok(r.tokens)} jetons · ${r.sessions} conversation${r.sessions > 1 ? "s" : ""}`, "Aucune activité sur la période.")}
      ${table("Par agent", d.agents, (r) => r.cost, (r) => `${r.turns} tour${r.turns > 1 ? "s" : ""} · ${dur(r.secs)}`, "Aucun tour lancé depuis ClaudyBot sur la période.")}
      ${table("Par routine", d.routines, (r) => r.cost, (r) => `${r.turns} passage${r.turns > 1 ? "s" : ""}${r.failed ? ` · ${r.failed} en échec` : ""}`, "Aucune routine passée sur la période.")}
      <h2 class="group">Derniers tours</h2>${d.turns.length ? `<ul class="co-turns card">${d.turns.map((t) => {
        const m = MODEL_META[t.model] || { name: t.model || "" }, tools = Object.entries(t.tools);
        return `<li><a href="${t.session ? "#/chat/" + encodeURIComponent(t.session) : "#/couts"}"><span class="co-name"><b><span class="mdot ${m.cls || ""}" aria-hidden="true"></span>${esc(t.agent || "Claude")} · ${esc(t.folder)}</b>
          <small>${esc([m.name, when(t.ts), t.secs != null ? t.secs + " s" : "", t.cancelled ? "arrêté" : t.limit ? "limite atteinte" : t.ok ? "" : "en erreur"].filter(Boolean).join(" · "))}</small>
          ${tools.length ? `<small class="co-tools">${tools.map(([n, k]) => `<span>${esc(n.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, ""))}${k > 1 ? " ×" + k : ""}</span>`).join("")}</small>` : ""}
          ${t.auto_note ? `<small>Auto : ${esc(t.auto_note)}</small>` : ""}</span><span class="co-val">${t.cost != null ? money(t.cost) : "—"}</span></a></li>`;
      }).join("")}</ul>` : `<p class="note">Aucun tour lancé depuis ClaudyBot sur la période.</p>`}`;
    $$("[data-w]", box).forEach((e) => e.style.setProperty("width", e.dataset.w + "%"));
    $("[data-auto]", box).onclick = async () => { haptic(6); try { await api.autoQuota(!d.auto_quota); load(); } catch (e) { toast(e.message, { kind: "err" }); } };
  }

  $$("[data-d]", root).forEach((b) => (b.onclick = () => { days = +b.dataset.d; haptic(4); load(); }));
  await load();
}
