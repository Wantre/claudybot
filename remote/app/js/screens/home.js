// Tableau (2.13) : premier écran de l'app. En-tête « crépuscule » (salutation, phrase d'état, demande directe à un agent),
// puis ce qui demande Monsieur (autorisations, configuration), ce qui tourne, ce qu'il peut reprendre, son forfait et ses PC.
import { locale, current } from "../i18n.js";
import { awayCard } from "./absence.js";
import { openArtefact, artefactURL } from "../artifacts.js";
import { api, cfg, saveCfg } from "../api.js";
import { state, set, on } from "../state.js";
import { $, $$, esc, when, toast, haptic, pullToRefresh, confirmSheet, skeleton } from "../ui.js";
import { icon } from "../icons.js";
import { markSVG } from "../mascot.js";
import { convoRow } from "./common.js";
import { usageBlock } from "./contexte.js";
import { agentAvatar } from "../avatar.js";
import { cb } from "../claudy/api.js";
import { canLocate, WANTS_LOC } from "../geo.js";
import { live as msnLive, row as msnRow } from "../mission.js";

const PICK_KEY = "cbr.tableau.agent";
const hm = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }).replace(":", current() === "fr" ? " h " : ":");
const plural = (n, one, many) => (n === 1 ? one : many.replace("%n", n));

export async function render(root, { setBar }) {
  setBar({ title: "", eyebrow: "", fab: false });
  root.classList.add("tb-screen");
  const d = new Date(), hr = d.getHours();
  const hello = hr < 5 ? "Bonne nuit" : hr < 18 ? "Bonjour" : "Bonsoir";
  const day = d.toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" });
  root.innerHTML = `<div class="scroll tb" id="home-scroll">
    <section class="tb-hero" aria-labelledby="tb-greet">
      <span class="tb-orbit" aria-hidden="true">${markSVG({ size: 220, cls: "idle" })}</span>
      <p class="tb-date">${day.charAt(0).toUpperCase() + day.slice(1)}</p>
      <h1 class="tb-greet" id="tb-greet">${hello}, Monsieur.</h1>
      <p class="tb-sum" id="tb-sum" aria-live="polite">&nbsp;</p>
      <form class="tb-ask" id="tb-ask" autocomplete="off">
        <label class="sr-only" for="tb-q">Votre demande</label>
        <input id="tb-q" class="tb-q" placeholder="Demandez à Claude…" enterkeyhint="send" maxlength="4000">
        <button type="button" class="tb-loc" id="tb-loc" aria-pressed="false" aria-label="Joindre ma position à la demande" hidden>${icon("locate")}</button>
        <a class="tb-mic" id="tb-mic" href="#/chat/new?dictee=1" aria-label="Dicter une demande">${icon("mic")}</a>
        <button class="tb-go" type="submit" aria-label="Envoyer">${icon("send")}</button>
      </form>
      <div class="tb-who" id="tb-who" role="radiogroup" aria-label="À qui demander"></div>
    </section>
    <div class="tb-alerts" id="tb-alerts"></div>
    <div id="tb-away"></div>
    <div class="tb-grid"><div class="tb-col">
      <section class="tb-sec tb-msn" id="tb-msn-sec" hidden><div class="tb-h"><h2>Missions autonomes</h2><a class="link" href="#/missions">Tout voir</a></div><ul class="set-list" id="msn-list"></ul></section>
      <section class="tb-sec tb-runs" id="tb-runs-sec" hidden><div class="tb-h"><h2>En cours</h2></div><ul class="runs" id="runs"></ul></section>
      <section class="tb-sec tb-recent"><div class="tb-h"><h2>Reprendre</h2><a class="link" href="#/conversations">Tout voir</a></div><ul class="convos" id="recent">${skeleton(3)}</ul></section>
      <section class="tb-sec tb-arts" id="tb-arts" hidden><div class="tb-h"><h2>Artefacts</h2><a class="link" href="#/artefacts">Tout voir</a></div><ul class="art-strip"></ul></section>
    </div><div class="tb-col">
      <section class="tb-sec tb-plan"><div class="tb-h"><h2>Forfait</h2><a class="link" href="#/limites">Détails</a></div><div class="card tb-card" id="tb-plan">${skeleton(1, "card")}</div></section>
      <section class="tb-sec tb-pcs"><div class="tb-h"><h2>Vos PC</h2><a class="link" href="#/appareils">Appareils</a></div><div class="pcs" id="pcs"></div></section>
      <section class="tb-sec tb-quick"><div class="tb-h"><h2>Raccourcis</h2></div><div class="tb-chips">
        <a class="chip" href="#/chat/new">${icon("plus")}Nouvelle conversation</a>
        <a class="chip" href="#/chat/new?eph=1">${icon("clock")}Question éphémère</a>
        <a class="chip" href="#/missions">${icon("bolt")}Missions</a>
        <a class="chip" href="#/artefacts">${icon("layers")}Artefacts</a>
        <a class="chip" href="#/cloud">${icon("globe")}Cloud</a>
        <a class="chip" href="#/taches?routines">${icon("tasks")}Routines</a>
        <a class="chip" href="#/coffre">${icon("lock")}Coffre</a>
        <a class="chip" href="#/memoire">${icon("brain")}Mémoire</a>
        <a class="chip" href="#/projets">${icon("folder")}Projets</a></div></section>
    </div></div>
    <p class="colophon">${markSVG({ size: 18 })}<span>Tailnet privé, PIN, aucune donnée hors de vos PC</span></p>
  </div>`;

  let L = null, home = null, setup = null;
  let pick = localStorage.getItem(PICK_KEY);   // slug de l'agent choisi ; "" = Claude sans agent
  const agentsList = () => {
    const all = [...(home?.hero ? [home.hero] : []), ...(home?.sections || []).flatMap((s) => s.agents)];
    const seen = new Set(); return all.filter((a) => !seen.has(a.slug) && seen.add(a.slug));
  };
  const current = () => { const list = agentsList(); if (pick === "") return null; return list.find((a) => a.slug === pick) || home?.hero || list[0] || null; };

  const summary = () => {
    const runs = (state.runs || []).length, pend = (state.pending || []).length, parts = [];
    parts.push(runs ? plural(runs, "Un tour en cours.", "%n tours en cours.") : "Rien ne tourne.");
    if (pend) parts.push(plural(pend, "Une autorisation vous attend.", "%n autorisations vous attendent."));
    if (L) {
      const s = L.session || {}, w = L.week || {}, five = s.pct != null, p = five ? s.pct : w.pct;
      if (p != null) parts.push(`Forfait ${five ? "5 h" : "de la semaine"} à ${Math.round(p)} %${five && s.end ? `, réinitialisé à ${hm(s.end)}` : ""}.`);
    }
    $("#tb-sum", root).textContent = parts.join(" ");
  };

  const paintWho = () => {
    const list = agentsList().slice(0, 8), cur = current();
    const q = $("#tb-q", root); q.placeholder = `Demandez à ${cur ? cur.name : "Claude"}…`;
    $("#tb-who", root).innerHTML = list.map((a) => `<button type="button" class="tb-ag" role="radio" aria-checked="${cur?.slug === a.slug}" data-slug="${esc(a.slug)}">${agentAvatar(a.avatar || {}, 26)}<span>${esc(a.name)}</span></button>`).join("")
      + `<button type="button" class="tb-ag tb-claude" role="radio" aria-checked="${!cur}" data-slug="">${markSVG({ size: 22 })}<span>Claude</span></button>`
      + `<a class="tb-ag tb-all" href="#/agents">${icon("agent")}<span>Agents</span></a>`;
    $$(".tb-ag[data-slug]", root).forEach((b) => (b.onclick = () => { haptic(6); pick = b.dataset.slug; localStorage.setItem(PICK_KEY, pick); paintWho(); $("#tb-q", root).focus({ preventScroll: true }); }));
    // la rangée défile : un fondu à droite montre qu'il y a la suite (pas une pastille coupée net)
    const row = $("#tb-who", root), fade = () => row.classList.toggle("more", row.scrollWidth - row.clientWidth - row.scrollLeft > 4);
    row.onscroll = fade; requestAnimationFrame(fade);
  };

  const paintAlerts = () => {
    const pend = state.pending || [], out = [];
    if (pend.length) out.push(`<a class="tb-alert hot" href="#/notifications"><span class="tb-al-ic">${icon("shield")}</span><span><b>${plural(pend.length, "Une autorisation en attente", "%n autorisations en attente")}</b><small>${esc(pend[0].agent ? pend[0].agent + " : " : "")}${esc(pend[0].tool)}. Touchez pour décider.</small></span>${icon("chev")}</a>`);
    if (setup && !setup.done) out.push(`<a class="tb-alert" href="#/assistant"><span class="tb-al-ic">${icon("wand")}</span><span><b>Terminer la configuration</b><small>Comptes, stockage, contexte et import, en deux minutes.</small></span>${icon("chev")}</a>`);
    const s = L?.session || {}, w = L?.week || {};
    if ((s.pct ?? 0) >= 90 || (w.pct ?? 0) >= 90) out.push(`<a class="tb-alert warn" href="#/limites"><span class="tb-al-ic">${icon("gauge")}</span><span><b>Forfait presque épuisé</b><small>${(s.pct ?? 0) >= 90 ? `Session 5 h à ${Math.round(s.pct)} %` : `Semaine à ${Math.round(w.pct)} %`}. La bascule automatique de compte prend le relais si elle est réglée.</small></span>${icon("chev")}</a>`);
    $("#tb-alerts", root).innerHTML = out.join("");
  };

  const paintRuns = () => {
    const runs = state.runs || [];
    $("#tb-runs-sec", root).hidden = !runs.length;
    const many = new Set(runs.map((r) => r.pc).filter(Boolean)).size > 1 || runs.some((r) => r.pc && r.pc !== (cfg.pc || state.me?.pc));   // 2.30 : on dit sur quel PC tourne chaque tour dès qu'il y en a plusieurs
    $("#runs", root).innerHTML = runs.map((r) => `<li class="run"><span class="run-orbit" aria-hidden="true">${markSVG({ size: 26, cls: "busy" })}</span>
      <a class="run-main" href="#/chat/${encodeURIComponent(r.session_id || "")}?run=${r.id}"${r.pc ? ` data-goto-pc="${esc(r.pc)}"` : ""}><b>${esc(r.title || (r.cwd || "").split(/[\\/]/).pop())}</b><small>${esc((r.cwd || "").split(/[\\/]/).filter(Boolean).pop() || "")}${r.since ? ", depuis " + when(r.since).replace("il y a ", "") : ""}${many && r.pc ? ` · ${esc(r.pc)}` : ""}</small></a>
      <button type="button" class="btn small ghost stop" data-run="${r.id}" data-pc="${esc(r.pc || "")}" aria-label="Arrêter ce tour">${icon("stop")}Arrêter</button></li>`).join("");
    $$("#runs .stop", root).forEach((b) => (b.onclick = async () => {
      if (!(await confirmSheet({ title: "Arrêter le tour ?", text: "Claude s'arrête immédiatement. Le travail déjà fait reste dans la conversation.", ok: "Arrêter", danger: true }))) return;
      const r = await api.cancel(b.dataset.run, b.dataset.pc || undefined).catch(() => ({ ok: false }));
      toast(r.ok ? "Tour arrêté." : "Ce tour était déjà terminé.");
      set({ runs: state.runs.filter((x) => x.id !== b.dataset.run) });
    }));
  };

  const paintPCs = () => {
    const pcs = state.pcs.length ? state.pcs : [{ name: state.me?.pc || "Ce PC", self: true }];
    const sel = cfg.pc || state.me?.pc;
    $("#pcs", root).innerHTML = pcs.map((p) => {
      const st = state.pcStatus[p.name] || { online: true, unknown: true }; const active = p.name === sel;
      return `<button type="button" class="pc ${st.online ? "on" : "off"} ${active ? "active" : ""}" data-pc="${esc(p.name)}" aria-pressed="${active}">
        <span class="pc-top">${icon("pc")}<span class="pc-dot" aria-hidden="true"></span><span class="sr-only">${st.online ? "en ligne" : "hors ligne"}</span></span>
        <span class="pc-name">${esc(p.name)}</span>
        <span class="pc-meta">${st.unknown ? (p.self ? "Ce serveur" : "Relayé, état inconnu") : st.online ? `${st.latency ?? "—"} ms, ${plural(st.runs || 0, "1 tour", "%n tours").replace("0 tours", "aucun tour")}` : `Vu ${when(st.seen) || "—"}`}</span>
        ${active ? `<span class="pc-active">Actif</span>` : ""}</button>`;
    }).join("");
    $$("#pcs .pc", root).forEach((b) => (b.onclick = () => {
      if (b.classList.contains("off")) return toast("Ce PC est hors ligne.");
      haptic(8); saveCfg({ pc: b.dataset.pc }); toast(`PC actif : ${b.dataset.pc}`); paintPCs();
    }));
  };

  const paintMissions = async () => {
    if (api.mode !== "live") return;
    try {
      const all = ((await cb.missions()).missions || []).slice().reverse();
      const show = all.filter((m) => msnLive(m) || Date.now() - Date.parse(m.ended || m.created) < 2 * 86400e3).slice(0, 4);
      if (!root.isConnected) return;
      $("#tb-msn-sec", root).hidden = !show.length;
      const ul = $("#msn-list", root); ul.textContent = ""; show.forEach((m) => ul.append(msnRow(m, { onChange: paintMissions })));
    } catch { /* hors ligne : rien à montrer */ }
  };
  const paint = () => { summary(); paintAlerts(); paintRuns(); paintPCs(); };
  paintMissions(); const msnTimer = setInterval(() => { if (!root.isConnected) return clearInterval(msnTimer); if (document.visibilityState === "visible") paintMissions(); }, 15000);
  if (api.mode === "live") cb.away().then((d) => { const c = awayCard(d); if (c && root.isConnected) $("#tb-away", root)?.replaceChildren(c); }).catch(() => {});
  const off = on(paint);
  paint();

  // demande directe : la conversation s'ouvre et part tout de suite (avec Claude seul, le choix du projet s'ouvre d'abord)
  const loc = $("#tb-loc", root), q = $("#tb-q", root);
  q.addEventListener("input", () => {
    const want = canLocate() && WANTS_LOC.test(q.value);
    if (want === !loc.hidden) return;
    loc.hidden = !want; if (!want) loc.setAttribute("aria-pressed", "false");
  });
  loc.onclick = () => { haptic(6); loc.setAttribute("aria-pressed", String(loc.getAttribute("aria-pressed") !== "true")); };
  $("#tb-ask", root).onsubmit = (e) => {
    e.preventDefault();
    const text = q.value.trim(); const a = current();
    if (!text) { q.focus(); return; }
    haptic(10);
    const p = new URLSearchParams(a ? { agent: a.slug, agentName: a.name } : {});
    p.set("text", text); p.set("send", "1"); if (!loc.hidden && loc.getAttribute("aria-pressed") === "true") p.set("loc", "1");
    location.hash = `#/chat/new?${p}`;
  };

  async function load() {
    // les conversations gardées s'affichent même si le PC ne répond pas : les tours et les demandes n'attendent pas plus d'une seconde
    const soon = (p, fallback) => Promise.race([p.catch(() => fallback), new Promise((ok) => setTimeout(() => ok(fallback), 900))]);
    const [sessions, runs, pending] = await Promise.all([api.sessions({ limit: 4 }).catch(() => []), soon(api.runs(), state.runs), soon(api.permissions(), state.pending)]);
    set({ runs, pending });
    $("#recent", root).innerHTML = sessions.slice(0, 4).map((s) => convoRow(s)).join("") || `<li class="tb-empty">Aucune conversation pour l'instant. Écrivez votre première demande juste au-dessus.</li>`;
  }
  api.limits().then((x) => { L = x; $("#tb-plan", root).innerHTML = usageBlock(L).replace(/<a class="link use-more"[^>]*>[^<]*<\/a>/, ""); $$("[data-w]", root).forEach((e) => { e.style.width = e.dataset.w + "%"; }); paint(); })
    .catch((e) => { $("#tb-plan", root).innerHTML = `<p class="note">Forfait indisponible : ${esc(e.message)}</p>`; });
  try { home = JSON.parse(localStorage.getItem("cbr.tableau.home") || "null"); } catch { home = null; }   // affichage immédiat, puis la version du PC
  cb.home().then((h) => { home = h; paintWho(); try { localStorage.setItem("cbr.tableau.home", JSON.stringify({ hero: h.hero || null, sections: (h.sections || []).map((x) => ({ agents: x.agents.map((g) => ({ slug: g.slug, name: g.name, avatar: g.avatar })) })) })); } catch { /* quota */ } }).catch(() => paintWho());
  if (api.mode === "live") cb.setup().then((s) => { setup = s; paintAlerts(); }).catch(() => {});
  paintWho();
  api.hub.artifacts().then((d) => {   // les derniers artefacts, à un toucher
    const last = d.artifacts.filter((a) => a.viewable).slice(0, 4), sec = $("#tb-arts", root);
    if (!sec || !last.length) return;
    sec.hidden = false;
    const ul = $("ul", sec);
    ul.innerHTML = last.map((a, i) => `<li><button type="button" class="art-tile" data-i="${i}"><span class="art-thumb" aria-hidden="true">${a.image ? `<img src="${esc(a.image)}" alt="">` : `<iframe sandbox="" tabindex="-1" loading="lazy" referrerpolicy="no-referrer" src="${esc(artefactURL(a))}"></iframe>`}</span><b>${esc(a.title)}</b></button></li>`).join("");
    $$("[data-i]", ul).forEach((b) => (b.onclick = () => { haptic(6); openArtefact(last[+b.dataset.i]); }));
  }).catch(() => {});
  await load().catch((e) => toast(e.message, { kind: "err" }));
  pullToRefresh($("#home-scroll", root), async () => { await load(); api.limits(true).then((x) => { L = x; paint(); }).catch(() => {}); toast("À jour."); });
  return { leave: off };
}
