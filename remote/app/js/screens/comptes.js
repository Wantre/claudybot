// Comptes Claude : plusieurs comptes, connexion sans clé API (lien + code), bascule automatique, réservation Opus.
import { locale } from "../i18n.js";
import { $, $$, el, esc, toast, haptic, sheet, confirmSheet, when } from "../ui.js";
import { icon } from "../icons.js";
import { cb, fmtTok, KIND_LABEL, STATE_LABEL } from "../claudy/api.js";
import { api } from "../api.js";
import { paintBars } from "./limites.js";

const sw = (on) => `<span class="switch ${on ? "on" : ""}" aria-hidden="true"><i></i></span>`;
const dot = (s) => `<span class="cb-dot s-${esc(s || "ok")}" aria-hidden="true"></span>`;

const hm = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
const lvl = (p) => (p >= 90 ? "hi" : p >= 70 ? "mid" : "lo");
/** Usage exact du compte (CLI, comme /usage) : une ligne par fenêtre. */
function exactRows(x) {
  if (!x) return `<p class="cb-acc-meta cb-ex-wait">Lecture de l'usage exact…</p>`;
  if (!x.windows || !Object.keys(x.windows).length) return x.error ? `<p class="cb-acc-meta">${esc(x.error)}</p>` : "";
  return `<div class="cb-ex">${Object.values(x.windows).map((w) => `<div class="cb-ex-row"><span>${esc(w.label)}</span><b>${String(w.pct).replace(".", ",")} %</b>
    <div class="meterbar ${lvl(w.pct)}"><i data-w="${Math.max(2, Math.min(100, w.pct))}"></i></div><small>${w.resets_at ? "réinit. " + (new Date(w.resets_at) - Date.now() < 864e5 ? hm(w.resets_at) : new Date(w.resets_at).toLocaleDateString(locale(), { weekday: "short", day: "numeric" })) : ""}</small></div>`).join("")}</div>`;
}
function accCard(a, u, i, n, settings, ex) {
  const h = a.health || {}; const lim = h.state === "limite";
  const plan = a.plan_info ? `<span class="tag cb-plan p-${esc(a.plan)}">${esc(a.plan_info.label)}</span>` : "";
  const opus = settings.opus_account === a.id ? `<span class="tag cb-opus">Opus réservé</span>` : "";
  const exp = h.days_left != null ? (h.days_left < 7 ? `<b class="cb-warn">expire dans ${Math.max(0, Math.round(h.days_left))} j</b>` : `connexion valable ${Math.round(h.days_left)} j`) : "";
  return `<li class="cb-acc card ${a.enabled ? "" : "off"}" data-id="${esc(a.id)}">
    <div class="cb-acc-top"><span class="cb-acc-ic">${icon(a.system ? "pc" : a.kind === "apikey" ? "bolt" : a.kind === "token" ? "lock" : "globe")}</span>
      <div class="cb-acc-main"><b>${esc(a.label)}</b><small>${esc(KIND_LABEL[a.kind] || a.kind)}${a.status?.email_hint ? " · " + esc(a.status.email_hint) : ""}</small></div>
      <span class="cb-state">${dot(h.state)}${esc(STATE_LABEL[h.state] || h.state || "")}</span></div>
    <div class="cb-acc-tags">${plan}${opus}${a.pending ? `<span class="tag">En attente de connexion</span>` : ""}</div>
    ${lim ? `<p class="cb-lim">${icon("clock")} Reprise ${esc(when(h.limited_until))} — ${esc(h.limited_reason || "limite")}</p>` : ""}
    ${a.kind === "apikey" ? "" : exactRows(ex)}
    <p class="cb-acc-meta">${u ? `${u.turns} tours · ${fmtTok(u.tokens)} jetons · ${u.switches || 0} bascule(s) sur 7 j` : "Pas encore utilisé depuis ClaudyBot"}${exp ? " · " + exp : ""}</p>
    <div class="cb-acc-acts">
      <button class="btn small ghost" data-a="up" ${i === 0 ? "disabled" : ""} aria-label="Monter la priorité">${icon("down")}</button>
      <button class="btn small ghost" data-a="down" ${i === n - 1 ? "disabled" : ""} aria-label="Baisser la priorité">${icon("down")}</button>
      <span class="cb-prio">Priorité ${i + 1}</span>
      ${a.pending && a.kind === "login" ? `<button class="btn small" data-a="relogin">Se connecter</button>` : ""}
      ${lim ? `<button class="btn small ghost" data-a="clear">Lever</button>` : ""}
      <button class="btn small ghost" data-a="more" aria-label="Options du compte">${icon("dots")}</button></div></li>`;
}

export async function render(root, { setBar }) {
  setBar({ title: "Comptes Claude", eyebrow: "ClaudyBot", back: true, actions: false, tabbar: false });
  root.innerHTML = `<div class="scroll"><div class="sk sk-card"></div></div>`;
  let D, U, EX = null;
  const load = async () => { [D, U] = await Promise.all([cb.accounts(), cb.usage().catch(() => ({ usage: {} }))]); paint();
    api.limitsAccounts().then((r) => { EX = Object.fromEntries((r.accounts || []).map((x) => [x.id, x])); paint(); }).catch(() => { EX = {}; paint(); }); };
  const paint = () => {
    const s = D.settings; const accs = D.accounts;
    const label = (id) => (accs.find((a) => a.id === id) || {}).label || id;
    root.innerHTML = `<div class="scroll cb-page">
      <header class="cb-hero"><div class="cb-geo" aria-hidden="true"><i class="c1"></i><i class="c2"></i><i class="c3"></i></div>
        <p class="eyebrow">Plusieurs comptes, un seul fil</p><h1 class="display">Vos comptes Claude</h1>
        <p class="lede">Un fil continue avec tout son contexte, quel que soit le compte. Votre compte du PC n'est jamais déconnecté.</p></header>
      <section class="sec"><div class="sec-head"><h2 class="sec-title">Comptes · ordre de priorité</h2><button class="btn small primary" id="cb-add">${icon("plus")}<span>Ajouter</span></button></div>
        <ul class="cb-accs">${accs.map((a, i) => accCard(a, U.usage?.[a.id], i, accs.length, s, EX ? (EX[a.id] || { error: "usage indisponible" }) : null)).join("")}</ul></section>
      <h2 class="group">Bascule</h2><div class="set-card">
        <button class="set-row" role="switch" aria-checked="${s.auto_switch}" data-t="auto_switch"><span class="set-ic">${icon("route")}</span><span class="set-main"><b>Bascule automatique</b><small>Quand un compte atteint sa limite, la demande continue sur le suivant, avec tout le contexte</small></span>${sw(s.auto_switch)}</button>
        <button class="set-row" role="switch" aria-checked="${s.notify_switch}" data-t="notify_switch"><span class="set-ic">${icon("bell")}</span><span class="set-main"><b>Me prévenir à chaque bascule</b><small>Notification sur le téléphone</small></span>${sw(s.notify_switch)}</button>
        <button class="set-row" data-a="active"><span class="set-ic">${icon("agent")}</span><span class="set-main"><b>Compte utilisé</b><small>${s.active === "auto" ? "Automatique (ordre de priorité)" : "Fixé : " + esc((accs.find((a) => a.id === s.active) || {}).label || s.active)}</small></span>${icon("chev")}</button>
        <button class="set-row" data-a="opus"><span class="set-ic">${icon("spark")}</span><span class="set-main"><b>Réserver Opus à un compte</b><small>${s.opus_account ? esc((accs.find((a) => a.id === s.opus_account) || {}).label || "") : "Aucun : Opus sur le compte choisi"}</small></span>${icon("chev")}</button>
      </div>
      ${(U.switches || []).length ? `<h2 class="group">Dernières bascules</h2><ul class="set-card cb-sw">${U.switches.slice(-5).reverse().map((x) => `<li class="set-row static"><span class="set-ic">${icon("route")}</span><span class="set-main"><b>${esc(label(x.from))} → ${esc(x.to ? label(x.to) : "aucun compte libre")}</b><small>${esc(when(x.ts))}</small></span></li>`).join("")}</ul>` : ""}
      <details class="adv"><summary>Comment ça marche</summary><p class="note">Chaque compte supplémentaire a son propre dossier Claude Code (CLAUDE_CONFIG_DIR), avec vos agents, skills et réglages partagés.
        Les secrets restent dans le Gestionnaire d'identification Windows (jeton, clé) ou chiffrés par DPAPI (connexion par lien) : l'app ne les voit jamais.
        ClaudyBot garde l'historique : avant chaque tour, le fil est copié vers le compte choisi, puis recopié vers le PC. Changer de compte dans l'app Claude officielle ne fait rien perdre.</p></details>
    </div>`;
    paintBars(root);
    $("#cb-add", root).onclick = () => addSheet(load);
    $$("[data-t]", root).forEach((b) => (b.onclick = async () => { haptic(8); const k = b.dataset.t; D.settings = (await cb.accSettings({ [k]: !s[k] })).settings; paint(); }));
    $("[data-a=active]", root).onclick = () => pick("Compte utilisé", [["auto", "Automatique (priorité + bascule)"], ...accs.map((a) => [a.id, a.label])], s.active, async (v) => { D.settings = (await cb.accSettings({ active: v })).settings; paint(); });
    $("[data-a=opus]", root).onclick = () => pick("Opus réservé à", [["", "Aucun"], ...accs.map((a) => [a.id, a.label])], s.opus_account || "", async (v) => { D.settings = (await cb.accSettings({ opus_account: v || null })).settings; paint(); });
    $$(".cb-acc", root).forEach((li) => {
      const id = li.dataset.id; const a = accs.find((x) => x.id === id); const i = accs.indexOf(a);
      li.querySelectorAll("[data-a]").forEach((b) => (b.onclick = async () => {
        const act = b.dataset.a; haptic(6);
        try {
          if (act === "up" || act === "down") { const ids = accs.map((x) => x.id); const j = act === "up" ? i - 1 : i + 1; [ids[i], ids[j]] = [ids[j], ids[i]]; await cb.order(ids); return load(); }
          if (act === "clear") { await cb.clearLimit(id); toast("Limite levée."); return load(); }
          if (act === "relogin") { const r = await cb.relogin(id); return loginSheet(a, r.flow, load); }
          if (act === "more") return moreSheet(a, load);
        } catch (e) { toast(e.message, { kind: "err" }); }
      }));
    });
  };
  try { await load(); } catch (e) { root.innerHTML = `<div class="scroll"><p class="note err">${esc(e.message)}</p></div>`; }
}

function pick(title, opts, cur, onPick) {
  const body = el(`<div class="cb-pick">${opts.map(([v, n]) => `<button class="set-row" data-v="${esc(v)}"><span class="set-main"><b>${esc(n)}</b></span>${String(v) === String(cur) ? icon("check") : ""}</button>`).join("")}</div>`);
  const sh = sheet({ title, body });
  body.querySelectorAll("[data-v]").forEach((b) => (b.onclick = async () => { sh.close(); try { await onPick(b.dataset.v); } catch (e) { toast(e.message, { kind: "err" }); } }));
}

function moreSheet(a, reload) {
  const body = el(`<div class="cb-pick">
    <button class="set-row" data-m="rename"><span class="set-ic">${icon("pencil")}</span><span class="set-main"><b>Renommer</b></span></button>
    <button class="set-row" data-m="toggle"><span class="set-ic">${icon("eye")}</span><span class="set-main"><b>${a.enabled ? "Mettre en pause" : "Réactiver"}</b><small>Un compte en pause n'est jamais choisi</small></span></button>
    <button class="set-row" data-m="plan"><span class="set-ic">${icon("gauge")}</span><span class="set-main"><b>Abonnement</b><small>${esc(a.plan_info?.label || "inconnu")} — corriger si besoin</small></span></button>
    <button class="set-row" data-m="refresh"><span class="set-ic">${icon("refresh")}</span><span class="set-main"><b>Vérifier la connexion</b></span></button>
    <button class="set-row" data-m="sim"><span class="set-ic">${icon("alert")}</span><span class="set-main"><b>Simuler une limite atteinte</b><small>Pour tester la bascule</small></span></button>
    ${a.system ? "" : `<button class="set-row danger" data-m="del"><span class="set-ic">${icon("trash")}</span><span class="set-main"><b>Retirer ce compte</b><small>Les conversations restent</small></span></button>`}</div>`);
  const sh = sheet({ title: a.label, sub: KIND_LABEL[a.kind], body });
  body.querySelectorAll("[data-m]").forEach((b) => (b.onclick = async () => {
    const m = b.dataset.m; sh.close();
    try {
      if (m === "rename") return renameSheet(a, reload);
      if (m === "toggle") await cb.updateAccount(a.id, { enabled: !a.enabled });
      if (m === "plan") return pick("Abonnement de ce compte", [["", "Détection automatique"], ["pro", "Pro"], ["max", "Max (ex-Max 5x)"], ["ultra", "Ultra (ex-Max 20x)"], ["team", "Team"], ["enterprise", "Enterprise"], ["api", "API"]], a.plan_override || "", async (v) => { await cb.updateAccount(a.id, { plan_override: v || null }); reload(); });
      if (m === "refresh") { await cb.refreshAccount(a.id); toast("Connexion vérifiée."); }
      if (m === "sim") { await cb.simulateLimit(a.id); toast("Limite simulée : le prochain tour basculera."); }
      if (m === "del") { if (!(await confirmSheet({ title: "Retirer ce compte ?", text: "Ses secrets sont effacés du coffre. Les conversations restent dans ClaudyBot.", ok: "Retirer", danger: true }))) return; await cb.deleteAccount(a.id); toast("Compte retiré."); }
      reload();
    } catch (e) { toast(e.message, { kind: "err" }); }
  }));
}

function renameSheet(a, reload) {
  const body = el(`<form class="form"><label class="lbl">Nom du compte<input class="input" name="label" maxlength="40" required></label><button class="btn primary wide" type="submit">Enregistrer</button></form>`);
  $("input", body).value = a.label;
  const sh = sheet({ title: "Renommer", body });
  body.onsubmit = async (e) => { e.preventDefault(); try { await cb.updateAccount(a.id, { label: new FormData(body).get("label") }); sh.close(); reload(); } catch (err) { toast(err.message, { kind: "err" }); } };
}

export function addSheet(reload) {
  const body = el(`<div class="cb-add">
    <p class="note">Trois façons de connecter un autre compte Claude. La première ne demande aucune clé API.</p>
    <button class="cb-way" data-w="login"><span class="cb-way-n">1</span><span><b>Connexion à l'abonnement</b><small>Pro, Max ou Ultra. Un lien claude.ai s'ouvre, vous vous connectez, vous collez le code ici.</small></span><span class="tag ok">Recommandé</span></button>
    <button class="cb-way" data-w="token"><span class="cb-way-n">2</span><span><b>Jeton longue durée</b><small>Lancez <span class="mono">claude setup-token</span> sur n'importe quel PC, collez le jeton (valable 1 an).</small></span></button>
    <button class="cb-way" data-w="apikey"><span class="cb-way-n">3</span><span><b>Clé API Console</b><small>Facturée à l'usage, sans limite 5 h ni hebdo.</small></span></button></div>`);
  const sh = sheet({ title: "Ajouter un compte", body, cls: "cb-sheet" });
  body.querySelectorAll("[data-w]").forEach((b) => (b.onclick = () => { sh.close(); formSheet(b.dataset.w, reload); }));
}

function formSheet(kind, reload) {
  const secret = kind === "token" ? `<label class="lbl">Jeton<input class="input mono" name="secret" type="password" autocomplete="off" placeholder="sk-ant-oat01-…" required></label>`
    : kind === "apikey" ? `<label class="lbl">Clé API<input class="input mono" name="secret" type="password" autocomplete="off" placeholder="sk-ant-api03-…" required></label>` : "";
  const body = el(`<form class="form cb-form"><label class="lbl">Nom du compte<input class="input" name="label" maxlength="40" placeholder="Ex. Compte perso 2" required></label>
    ${kind === "login" ? `<label class="lbl">E-mail du compte (facultatif, pré-remplit la page)<input class="input" name="email" type="email" autocomplete="off"></label>` : ""}
    ${secret}${secret ? `<p class="note">${icon("shield")} Rangé dans le coffre Windows du PC. Il ne sera plus jamais affiché.</p>` : ""}
    <button class="btn primary wide" type="submit">${kind === "login" ? "Obtenir le lien de connexion" : "Ajouter"}</button></form>`);
  const sh = sheet({ title: kind === "login" ? "Connexion à l'abonnement" : kind === "token" ? "Jeton longue durée" : "Clé API", body });
  body.onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(body); const btn = $("button[type=submit]", body); btn.disabled = true; btn.textContent = "Un instant…";
    try {
      if (kind === "login") { const r = await cb.addLogin(f.get("label"), f.get("email") || undefined); sh.close(); loginSheet(r.account, r.flow, reload); }
      else { kind === "token" ? await cb.addToken(f.get("label"), f.get("secret")) : await cb.addKey(f.get("label"), f.get("secret")); body.reset(); sh.close(); toast("Compte ajouté, Monsieur."); reload(); }
    } catch (err) { toast(err.message, { kind: "err" }); btn.disabled = false; btn.textContent = "Réessayer"; }
  };
}

export function loginSheet(acct, flow, reload) {
  const body = el(`<div class="cb-login">
    <ol class="cb-steps"><li class="on"><b>Ouvrir le lien</b><small>Connectez-vous avec le compte « ${esc(acct.label)} »</small></li><li><b>Copier le code</b><small>Claude affiche un code après la connexion</small></li><li><b>Le coller ici</b><small>ClaudyBot termine la connexion sur le PC</small></li></ol>
    <a class="btn primary wide" id="cb-open" target="_blank" rel="noopener noreferrer">${icon("globe")}<span>Ouvrir claude.ai</span></a>
    <button class="btn ghost wide" id="cb-copy">${icon("copy")}<span>Copier le lien</span></button>
    <form class="form" id="cb-code-f"><label class="lbl">Code de connexion<input class="input mono" name="code" autocomplete="one-time-code" placeholder="Collez le code ici" required></label><button class="btn primary wide" type="submit">Terminer la connexion</button></form>
    <p class="note" id="cb-st" role="status"></p></div>`);
  let f = flow; let timer = 0;
  const sh = sheet({ title: "Connecter « " + acct.label + " »", body, onClose: () => clearTimeout(timer) });
  const show = () => {
    const a = $("#cb-open", body);
    if (f.url) { a.href = f.url; a.removeAttribute("aria-disabled"); } else a.setAttribute("aria-disabled", "true");
    $("#cb-st", body).textContent = f.state === "waiting_code" ? `Lien valable encore ${Math.round(f.expires_in / 60)} min.` : f.state === "done" ? "Connecté." : f.error || f.state;
    if (f.state === "done") { haptic([10, 40, 10]); toast("Compte connecté, Monsieur."); sh.close(); reload && reload(); }
  };
  $("#cb-copy", body).onclick = async () => { try { await navigator.clipboard.writeText(f.url || ""); toast("Lien copié."); } catch { toast("Copie impossible : ouvrez le lien."); } };
  $("#cb-open", body).addEventListener("click", () => body.querySelectorAll(".cb-steps li").forEach((li, i) => li.classList.toggle("on", i <= 1)));
  $("#cb-code-f", body).onsubmit = async (e) => {
    e.preventDefault(); const code = new FormData(e.target).get("code").trim(); $("#cb-st", body).textContent = "Vérification…";
    try { f = await cb.loginCode(f.flow, code); show(); } catch (err) { $("#cb-st", body).textContent = err.message; }
  };
  const poll = async () => { try { if (f.flow && f.state !== "done") { f = await cb.loginStatus(f.flow); show(); } } catch { /* expiré */ } timer = setTimeout(poll, 4000); };
  show(); timer = setTimeout(poll, 4000);
}
