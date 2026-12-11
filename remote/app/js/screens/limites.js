// Limites : pourcentages et réinitialisations EXACTS du compte Claude (lus par le CLI, comme /usage), jetons des journaux locaux.
// Aucune estimation n'est présentée comme un plafond : sans valeur exacte, l'écran dit pourquoi.
import { locale } from "../i18n.js";
import { api } from "../api.js";
import { $, $$, esc, skeleton, toast, haptic, pullToRefresh, money } from "../ui.js";
import { icon } from "../icons.js";
import { MODEL_META } from "./common.js";
import { editSheet, isOpen, whenText } from "../later.js";

const nf = new Intl.NumberFormat(locale());
export const tok = (n) => (n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(".", ",") + " M" : n >= 1e3 ? Math.round(n / 1e3) + " k" : String(n));
export function dur(s) { s = Math.max(0, Math.round(s)); const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d} j ${h} h` : h ? `${h} h ${String(m).padStart(2, "0")}` : `${m} min`; }
const hhmm = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
const dayTime = (iso) => new Date(iso).toLocaleString(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const level = (p) => (p == null ? "" : p >= 90 ? "hi" : p >= 70 ? "mid" : "lo");
const pct = (p) => (p == null ? "—" : String(p).replace(".", ","));
const tag = (est) => est ? `<span class="tag preview" title="Valeur exacte indisponible">indisponible</span>` : `<span class="tag ok" title="Valeur exacte du compte Claude (comme /usage)">exact</span>`;
const bar = (p) => `<div class="meterbar ${level(p)}" role="img" aria-label="${p == null ? "valeur indisponible" : p + " % utilisé"}"><i data-w="${p == null ? 0 : Math.max(2, Math.min(100, p))}"></i></div>`;
const leftOf = (iso) => iso ? Math.max(0, (new Date(iso) - Date.now()) / 1000) : null;
/** Phrase de prévision de fin de semaine, au rythme actuel. */
export function forecastText(f) {
  if (!f || f.projected == null) return "";
  return f.full_at ? `À ce rythme, la semaine sera épuisée vers ${dayTime(f.full_at)}.` : `À ce rythme, environ ${f.projected} % à la réinitialisation.`;
}

/** Carte compacte (Accueil) : session + semaine. */
export function miniCard(L) {
  const s = L.session, w = L.week;
  return `<a class="lim-mini card" href="#/limites" aria-label="Voir les limites">
    <div class="lm"><span class="lm-t">Session 5 h ${tag(s.pct == null)}</span><b>${s.pct != null ? pct(s.pct) + " %" : "—"}</b>${bar(s.pct)}
      <small>${s.end ? "réinitialisation dans " + dur(leftOf(s.end)) : L.exact_error ? esc(L.exact_error) : "démarre au prochain message"}</small></div>
    <div class="lm"><span class="lm-t">Semaine ${tag(w.pct == null)}</span><b>${w.pct != null ? pct(w.pct) + " %" : "—"}</b>${bar(w.pct)}<small>${w.resets_at ? "jusqu'au " + dayTime(w.resets_at) : tok(w.tokens) + " jetons"}</small></div>${icon("chev")}</a>`;
}
export const paintBars = (root) => $$("[data-w]", root).forEach((e) => { e.style.width = e.dataset.w + "%"; });

export async function render(root, { setBar }) {
  setBar({ title: "Limites", eyebrow: "Claude Code", back: true, tabbar: false });
  root.innerHTML = `<div class="scroll" id="lim-scroll"><header class="page-head dev-head"><div><h1 class="display">Vos <em>limites</em></h1>
    <p class="lede">Valeurs exactes de votre compte Claude, comme /usage.</p></div>
    <div class="dev-acts"><button type="button" class="icon-btn soft" id="lim-refresh" aria-label="Actualiser">${icon("refresh")}</button></div></header>
    <div id="lim">${skeleton(3, "card")}</div></div>`;
  let L = null, timer = 0;
  let accts = null;
  const tick = () => { if (!L || !L.session.end) return; const e = $("#s-left", root); if (e) e.textContent = dur(leftOf(L.session.end)); };
  const winCard = (title, w, extra = "") => `<section class="card lim-card"><div class="lim-top"><h2>${title}</h2>${tag(w.pct == null)}</div>
      <p class="lim-big">${w.pct != null ? `${pct(w.pct)} <small>%</small>` : "—"}</p>${bar(w.pct)}${extra}</section>`;
  const paint = () => {
    const s = L.session, w = L.week, o = L.opus_week, max = Math.max(1, ...L.days.map((d) => d.tokens));
    const hit = L.limit_hit && L.limit_hit.resets_at && new Date(L.limit_hit.resets_at) > new Date();
    const acc = L.account ? `${esc(L.account.label || "")}${L.account.subscription ? " · " + esc(String(L.account.subscription).toUpperCase()) : ""}` : "";
    $("#lim", root).innerHTML = `
      ${hit ? `<div class="turn-err" role="alert">${icon("alert")}<span>Limite atteinte · reprise vers ${hhmm(L.limit_hit.resets_at)}</span></div>` : ""}
      ${L.exact_error ? `<div class="turn-err" role="status">${icon("alert")}<span>Valeurs exactes indisponibles : ${esc(L.exact_error)}. Rien n'est estimé à la place.</span></div>` : ""}
      ${acc ? `<p class="note lim-acc">${icon("agent")}${acc}${L.exact?.read_at ? ` · lu à ${hhmm(L.exact.read_at)}` : ""}</p>` : ""}
      ${winCard("Session de 5 heures", s, `<p class="lim-sub">${s.end ? `Se réinitialise dans <b id="s-left">${dur(leftOf(s.end))}</b> (à ${hhmm(s.end)})` : "Aucune session en cours : elle démarre à votre prochain message."}</p>
        ${s.tokens ? `<dl class="lim-kv"><div><dt>Jetons (ce PC)</dt><dd>${nf.format(s.tokens)}</dd></div><div><dt>Messages</dt><dd>${s.msgs}</dd></div></dl>` : ""}`)}
      ${winCard("Semaine", w, `<p class="lim-sub">${[w.resets_at ? `Se réinitialise le <b>${dayTime(w.resets_at)}</b>` : "", w.tokens != null ? `${tok(w.tokens)} jetons sur 7 jours (ce PC)` : ""].filter(Boolean).join(" · ")}</p>${forecastText(L.forecast) ? `<p class="lim-sub lim-forecast ${L.forecast.full_at ? "warn" : ""}">${forecastText(L.forecast)}</p>` : ""}`)}
      ${o.applies ? winCard(esc(o.label || "Opus · semaine"), o, `<p class="lim-sub">${o.resets_at ? `Se réinitialise le <b>${dayTime(o.resets_at)}</b>` : ""}</p>`) : ""}
      ${L.exact?.extra ? `<section class="card lim-card"><div class="lim-top"><h2>Usage supplémentaire</h2>${tag(false)}</div><p class="lim-sub">${esc(String(L.exact.extra.used_credits ?? 0))} / ${esc(String(L.exact.extra.monthly_limit ?? "∞"))} ${esc(L.exact.extra.currency || "")}</p></section>` : ""}
      <section class="sec" id="lim-resume"></section>
      <a class="card lim-link" href="#/couts">${icon("gauge")}<span><b>Dépenses et derniers tours</b><small>Par projet, par agent, par routine ; mode Auto selon le quota</small></span>${icon("chev")}</a>
      <section class="sec" id="lim-accts"></section>
      <section class="sec"><div class="sec-head"><h2 class="sec-title">Par jour · 14 jours</h2><span class="tag">journaux de ce PC</span></div>
        <div class="card days"><div class="bars14" role="img" aria-label="Jetons par jour">${L.days.map((d, i) => `<span class="bar-col"><span class="bar ${i === L.days.length - 1 ? "now" : ""}" data-h="${Math.max(3, Math.round(100 * d.tokens / max))}"></span><small>${d.date.slice(8)}</small></span>`).join("")}</div>
        <table class="daytab"><thead><tr><th>Jour</th><th>Jetons</th><th>Entrée / sortie</th><th title="Au tarif API public, à titre indicatif">Équiv. API</th></tr></thead><tbody>${[...L.days].reverse().filter((d) => d.msgs).slice(0, 10).map((d) =>
          `<tr><td>${new Date(d.date + "T12:00").toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" })}</td><td>${tok(d.tokens)}</td><td class="mono">${tok(d.input)} / ${tok(d.output)}</td><td>${money(d.cost)}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">Aucune activité récente.</td></tr>`}</tbody></table></div></section>
      <section class="sec"><div class="sec-head"><h2 class="sec-title">Par modèle · 7 jours</h2></div><ul class="legend card lim-models">${L.by_model.map((m) => `<li><span class="sw ${MODEL_META[m.family]?.cls || ""}" aria-hidden="true"></span>${esc(MODEL_META[m.family]?.name || m.family)}<b>${tok(m.tokens)}</b><small>équiv. API ${money(m.cost)}</small></li>`).join("") || `<li class="muted">Aucune donnée.</li>`}</ul></section>
      <details class="adv"><summary>D'où viennent ces chiffres ?</summary><p class="note"><span>${esc(L.note || "")}</span> <span>${nf.format(L.events)} messages locaux analysés.</span></p></details>`;
    paintBars(root); $$("[data-h]", root).forEach((e) => { e.style.height = e.dataset.h + "%"; });
    paintAccts();
    paintResume();
  };
  let queue = [];
  const paintResume = () => {
    const box = $("#lim-resume", root); if (!box) return;
    const waiting = queue.filter(isOpen).slice(0, 20);
    box.innerHTML = waiting.length ? `<div class="sec-head"><h2 class="sec-title">Messages en attente</h2></div><ul class="card set-list">${waiting.map((x) => `<li class="set-item lim-res">
      <a class="set-main" href="${x.session ? `#/chat/${encodeURIComponent(x.session)}` : "#/conversations"}"><b>${esc(x.title || "Conversation")}</b><small>${esc(whenText(x))}</small></a>
      <button type="button" class="btn small ghost" data-edit="${esc(x.id)}">Modifier</button><button type="button" class="btn small ghost" data-now="${esc(x.id)}">Maintenant</button><button type="button" class="icon-btn" data-cancel="${esc(x.id)}" aria-label="Supprimer ce message en attente">${icon("x")}</button></li>`).join("")}</ul>` : "";
    const done = (items) => { if (items) { queue = items; paintResume(); } else api.queue().then((r) => { queue = r.items; paintResume(); }).catch(() => {}); };
    const act = async (id, action) => { haptic(8); try { done((await api.queueAct(id, { action })).items); toast(action === "now" ? "Envoi demandé." : "Message supprimé."); } catch (e) { toast(e.message, { kind: "err" }); done(); } };
    $$("[data-edit]", box).forEach((b) => (b.onclick = () => editSheet(queue.find((x) => x.id === b.dataset.edit), { onChange: done })));
    $$("[data-now]", box).forEach((b) => (b.onclick = () => act(b.dataset.now, "now")));
    $$("[data-cancel]", box).forEach((b) => (b.onclick = () => act(b.dataset.cancel, "cancel")));
  };
  const paintAccts = () => {
    const box = $("#lim-accts", root); if (!box) return;
    if (!accts || accts.length < 2) { box.innerHTML = ""; return; }
    box.innerHTML = `<div class="sec-head"><h2 class="sec-title">Tous les comptes</h2>${tag(false)}</div><ul class="card set-list lim-accts">${accts.map((a) => {
      const f = a.windows?.five_hour, w = a.windows?.seven_day;
      return `<li class="set-item"><span class="set-main"><b>${esc(a.label)}${a.subscription ? ` <small class="tag">${esc(String(a.subscription).toUpperCase())}</small>` : ""}</b>
        ${a.error && !a.windows ? `<small>${esc(a.error)}</small>` : `<small>5 h : ${pct(f?.pct)} %${f?.resets_at ? " · " + hhmm(f.resets_at) : ""} — semaine : ${pct(w?.pct)} %</small>${bar(Math.max(f?.pct ?? 0, w?.pct ?? 0))}`}</span></li>`; }).join("")}</ul>`;
    paintBars(box);
  };
  async function load(refresh) {
    $("#lim-refresh", root).classList.add("spin");
    try { L = await api.limits(refresh); L._t = Date.now(); paint(); api.limitsAccounts(refresh).then((r) => { accts = r.accounts; paintAccts(); }).catch(() => {}); api.queue().then((r) => { queue = r.items; paintResume(); }).catch(() => {}); }
    catch (e) { $("#lim", root).innerHTML = `<div class="turn-err" role="alert">${icon("alert")}<span>${esc(e.message)}</span></div>`; }
    finally { $("#lim-refresh", root).classList.remove("spin"); }
  }
  $("#lim-refresh", root).onclick = () => { haptic(6); load(true); };
  timer = setInterval(tick, 20000);
  await load(); pullToRefresh($("#lim-scroll", root), () => load(true));
  return { leave: () => clearInterval(timer) };
}
