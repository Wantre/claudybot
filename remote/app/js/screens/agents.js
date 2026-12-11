// Accueil « Agents » (profil privé de Monsieur) : agents groupés en sections repliables, avatar, aperçu du dernier
// message et heure, recherche, création d'agent, rangement par section (appui long ou menu ⋯).
import { cfg } from "../api.js";
import { state } from "../state.js";
import { $, $$, el, esc, sheet, toast, haptic, skeleton, pullToRefresh, emptyState } from "../ui.js";
import { icon } from "../icons.js";
import { cb } from "../claudy/api.js";
import { agentAvatar, shortTime, AG_STATE } from "../avatar.js";
import { groupSheet, checkinSheet, stackAvatars, groupHref } from "../team.js";

const FOLD_KEY = "cbr.agents.folded";
const folded = () => { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY)) || []); } catch { return new Set(); } };
const saveFolded = (s) => localStorage.setItem(FOLD_KEY, JSON.stringify([...s]));

export function preview(a) {
  if (!a.last) return `<span class="ag-none">${esc(a.purpose ? a.purpose.split(/[.!?\n]/)[0].slice(0, 90) : "Aucune conversation pour l'instant")}</span>`;
  const sent = a.last.role === "user";
  return `${sent ? `<span class="ag-sent" aria-label="Message envoyé">${icon("send")}</span>` : ""}<span>${esc(a.last.text || a.last.title || "")}</span>`;
}
const LIVE = new Set(["working", "thinking", "waiting"]);
const liveSt = (st) => (st && st.session && LIVE.has(st.state) ? st : null);
export function agentHref(a, st) {   // appui sur un agent = son chat (dernière conversation, sinon une nouvelle) ; ses réglages : appui sur son nom dans le chat
  // 2.30 : un agent qui travaille (ici ou sur un autre PC) : on ouvre le tour en cours, et on passe sur le PC qui le fait tourner
  const q = new URLSearchParams({ agent: a.slug, agentName: a.name }), sid = liveSt(st)?.session || a.last?.session;
  return sid ? `#/chat/${encodeURIComponent(sid)}?${q}` : `#/chat/new?${q}`;
}
/** « Travaille » ; « Travaille · PC-B » quand c'est un autre PC qui le fait. */
export const stText = (st) => `${st.what || AG_STATE[st.state] || ""}${st.pc && st.pc !== (cfg.pc || state.me?.pc) ? ` · ${st.pc}` : ""}`;
export const agentGoto = (st) => (liveSt(st) && st.pc ? ` data-goto-pc="${esc(st.pc)}"` : "");
export const agentProfileHref = (a) => `#/agent/${encodeURIComponent(a.slug)}`;

export async function render(root, { setBar, query }) {
  setBar({ title: "Agents", eyebrow: cfg.pc || state.me?.pc || "ClaudyBot", fab: false });
  root.classList.add("agents-screen");
  root.innerHTML = `<div class="scroll ag-scroll" id="ag-scroll">
      <div class="ag-top">
        <a class="ag-me" href="#/comptes" aria-label="Profil et comptes Claude"><span>${esc((state.me?.login || "M").slice(0, 1).toUpperCase())}</span></a>
        <button type="button" class="ag-plus" id="ag-new" aria-label="Créer un agent">${icon("plus")}</button>
      </div>
      <div id="ag-hero"></div>
      <div id="ag-groups"></div>
      <div id="ag-list">${skeleton(5)}</div>
      <div class="ag-pad" aria-hidden="true"></div>
    </div>
    <div class="ag-dock">
      <button type="button" class="ag-grid" id="ag-sort" aria-label="Ranger les sections">${icon("layers")}</button>
      <label class="ag-search">${icon("search")}<span class="sr-only">Rechercher un agent ou un message</span>
        <input type="search" id="ag-q" placeholder="Rechercher" autocomplete="off" enterkeyhint="search" value="${esc(query?.get("q") || "")}"></label>
    </div>`;
  const list = $("#ag-list", root), heroEl = $("#ag-hero", root), groupsEl = $("#ag-groups", root), q = $("#ag-q", root);
  let data = null, groups = [], status = {}, checkFreq = "off";

  const row = (a) => `<li><a class="ag-row" href="${agentHref(a, status[a.slug])}"${agentGoto(status[a.slug])} data-slug="${esc(a.slug)}">
      ${agentAvatar(a.avatar, 52, { state: status[a.slug]?.state })}
      <span class="ag-main"><span class="ag-l1"><b class="ag-name">${esc(a.name)}</b><time class="ag-time">${esc(shortTime(a.last?.updated))}</time></span>
      <span class="ag-l2">${status[a.slug] ? `<span class="ag-state" data-st="${status[a.slug].state}">${esc(stText(status[a.slug]))}</span>` : preview(a)}</span></span></a>
      <button type="button" class="ag-more" data-slug="${esc(a.slug)}" aria-label="Options de ${esc(a.name)}">${icon("dots")}</button></li>`;

  function paint() {
    if (!data) return;
    const term = q.value.trim().toLowerCase(), fold = folded();
    const match = (a) => !term || `${a.name} ${a.purpose} ${a.last?.text || ""} ${a.section}`.toLowerCase().includes(term);
    const h = data.hero;
    const hs = h && status[h.slug];
    heroEl.innerHTML = h && match(h) ? `<a class="ag-hero" data-slug="${esc(h.slug)}" href="${agentHref(h, hs)}"${agentGoto(hs)}>${agentAvatar(h.avatar, 108, { star: true, state: hs?.state })}
      <span class="ag-hero-name">${esc(h.name)}</span>${hs ? `<span class="ag-hero-last ag-state" data-st="${hs.state}">${esc(stText(hs))}</span>` : h.last ? `<span class="ag-hero-last">${esc(shortTime(h.last.updated))}</span>` : ""}</a>
      <button type="button" class="chip ag-checkin${checkFreq === "off" ? "" : " on"}" id="ag-checkin">${icon("clock")}${{ off: "Point régulier : désactivé", "2x": "Point : matin et soir", "4h": "Point : toutes les 4 h" }[checkFreq]}</button>` : "";
    $("#ag-checkin", heroEl)?.addEventListener("click", () => checkinSheet());
    const gs = groups.filter((g) => !term || `${g.name} ${g.members.map((m) => m.name).join(" ")}`.toLowerCase().includes(term));
    const total = data.sections.reduce((n, s) => n + s.agents.length, h ? 1 : 0);
    groupsEl.innerHTML = total >= 2 && (!term || gs.length) ? `<section class="ag-sec ag-grps"><div class="ag-grps-h"><h2 class="ag-sec-h">Groupes</h2><button type="button" class="btn small ghost" id="ag-newgrp">${icon("plus")}Nouveau groupe</button></div>
      <ul class="ag-ul">${gs.map((g) => `<li><a class="ag-row" href="${groupHref(g)}">${stackAvatars(g.members, 34)}<span class="ag-main"><span class="ag-l1"><b class="ag-name">${esc(g.name)}</b></span>
        <span class="ag-l2"><span>${esc(g.members.map((m) => m.name).join(", "))}</span></span></span></a>
        <button type="button" class="ag-more" data-g="${esc(g.id)}" aria-label="Options du groupe ${esc(g.name)}">${icon("dots")}</button></li>`).join("")}</ul></section>` : "";
    $("#ag-newgrp", groupsEl)?.addEventListener("click", () => groupSheet({ agents: allAgents() }));
    $$("[data-g]", groupsEl).forEach((b) => (b.onclick = () => groupSheet({ group: groups.find((g) => g.id === b.dataset.g), agents: allAgents(), onDone: () => loadGroups() })));
    const secs = data.sections.map((s) => ({ ...s, agents: s.agents.filter(match) })).filter((s) => s.agents.length);
    if (!secs.length && !(h && match(h))) {
      list.innerHTML = term ? `<p class="ag-empty">Aucun agent ne correspond à « ${esc(q.value)} ».</p>`
        : emptyState({ title: "Aucun agent", text: "Créez votre premier agent avec le bouton +, ou importez vos agents Grok Bot (Réglages › Importer)." });
      return;
    }
    list.innerHTML = secs.map((s) => {
      const closed = !term && fold.has(s.name);
      return `<section class="ag-sec${closed ? " closed" : ""}">
        <h2><button type="button" class="ag-sec-h" data-sec="${esc(s.name)}" aria-expanded="${!closed}">${esc(s.name)}${icon("down")}<span class="ag-count">${s.agents.length}</span></button></h2>
        <ul class="ag-ul">${s.agents.map(row).join("")}</ul></section>`;
    }).join("");
    $$(".ag-sec-h", list).forEach((b) => b.onclick = () => {
      haptic(6); const f = folded(); f.has(b.dataset.sec) ? f.delete(b.dataset.sec) : f.add(b.dataset.sec); saveFolded(f); paint();
    });
    $$(".ag-more", list).forEach((b) => b.onclick = () => rowMenu(b.dataset.slug));
    [...$$(".ag-row", list), ...$$(".ag-hero", heroEl)].forEach((r) => {   // appui long = menu (profil, ranger…)
      let t = 0;
      r.addEventListener("touchstart", () => { t = setTimeout(() => { t = -1; haptic(14); rowMenu(r.dataset.slug); }, 520); }, { passive: true });
      r.addEventListener("touchend", (e) => { if (t === -1) e.preventDefault(); clearTimeout(t); });
      r.addEventListener("touchmove", () => clearTimeout(t), { passive: true });
      r.addEventListener("contextmenu", (e) => { e.preventDefault(); rowMenu(r.dataset.slug); });
    });
  }

  const allAgents = () => [...(data?.hero ? [data.hero] : []), ...(data?.sections || []).flatMap((s) => s.agents)];
  const sectionNames = () => [...new Set([...(data?.sections || []).map((s) => s.name), ...(data?.order || [])])];

  function rowMenu(slug) {
    const a = allAgents().find((x) => x.slug === slug); if (!a) return;
    const body = el(`<div class="ag-menu">
      <a class="pick" href="#/chat/new?${new URLSearchParams({ agent: a.slug, agentName: a.name, agentStart: "1" })}">${icon("plus")}<span><b>Nouvelle conversation</b><small>avec ${esc(a.name)}</small></span></a>
      <a class="pick" href="${agentProfileHref(a)}">${icon("agent")}<span><b>Profil et réglages</b><small>Instructions, modèle, skills, mémoire</small></span></a>
      <p class="tool-lab">Ranger dans une section</p>
      <div class="ag-secs">${sectionNames().map((n) => `<button type="button" class="chip${n === a.section ? " on" : ""}" data-s="${esc(n)}">${esc(n)}</button>`).join("")}
        <button type="button" class="chip ghost" data-new="1">${icon("plus")}Nouvelle section</button></div>
      <button type="button" class="btn ghost small" data-hero="1">${icon("pin")}${data.hero?.slug === a.slug ? "Ne plus en faire l'agent principal" : "Choisir comme agent principal"}</button></div>`);
    const sh = sheet({ title: a.name, sub: a.section, body });
    $$("[data-s]", body).forEach((b) => b.onclick = () => move(a, b.dataset.s, sh));
    $("[data-new]", body).onclick = () => {
      const n = prompt("Nom de la nouvelle section"); if (n && n.trim()) move(a, n.trim().slice(0, 40), sh);
    };
    $("[data-hero]", body).onclick = async () => {
      try { await cb.homeHero(data.hero?.slug === a.slug ? "" : a.slug); sh.close(); toast("C'est noté."); load(true); } catch (e) { toast(e.message, { kind: "err" }); }
    };
  }
  async function move(a, section, sh) {
    try { await cb.homeSection(a.slug, section); sh.close(); haptic(8); toast(`${a.name} → ${section}`); load(true); }
    catch (e) { toast(e.message, { kind: "err" }); }
  }

  $("#ag-sort", root).onclick = () => {
    if (!data) return;
    const names = data.sections.map((s) => s.name);
    const body = el(`<div><p class="sheet-note">Ordre d'affichage des sections. Les agents se rangent depuis leur menu ⋯ (ou appui long).</p>
      <ol class="ag-order">${names.map((n, i) => `<li data-n="${esc(n)}"><span>${esc(n)}</span>
        <button type="button" class="icon-btn" data-up="${i}" aria-label="Monter ${esc(n)}" ${i ? "" : "disabled"}>${icon("send")}</button></li>`).join("")}</ol>
      <div class="sheet-acts"><button type="button" class="btn ghost" id="unfold">Tout déplier</button><button type="button" class="btn primary" id="save-order">Enregistrer</button></div></div>`);
    const sh = sheet({ title: "Sections", body });
    const ol = $(".ag-order", body);
    ol.addEventListener("click", (e) => {
      const b = e.target.closest("[data-up]"); if (!b) return;
      const li = b.closest("li"); if (li.previousElementSibling) { li.parentNode.insertBefore(li, li.previousElementSibling); haptic(5); }
      $$("li", ol).forEach((x, i) => { const u = $("[data-up]", x); u.disabled = !i; });
    });
    $("#unfold", body).onclick = () => { saveFolded(new Set()); sh.close(); paint(); };
    $("#save-order", body).onclick = async () => {
      try { await cb.homeOrder($$("li", ol).map((x) => x.dataset.n)); sh.close(); toast("Ordre enregistré."); load(true); } catch (e) { toast(e.message, { kind: "err" }); }
    };
  };

  $("#ag-new", root).onclick = async () => { (await import("../studio.js")).createSheet({ sections: sectionNames() }); };

  q.addEventListener("input", paint);
  pullToRefresh($("#ag-scroll", root), () => load(true));

  async function loadGroups() { try { await cb.stale("/api/groups", (d) => { groups = d.groups || []; paint(); }); } catch { /* ancien serveur */ } }
  async function loadStatus() {
    try { const s = (await cb.agentsStatus()).status || {}; if (JSON.stringify(s) !== JSON.stringify(status)) { status = s; paint(); } } catch { /* ancien serveur */ }
  }
  const onCheckin = (e) => { checkFreq = e.detail; paint(); };
  window.addEventListener("cb-checkin", onCheckin);

  async function load(fresh) {
    try {
      if (fresh) { data = await cb.home(fresh); paint(); }
      else await new Promise((ok, no) => { cb.stale("/api/home", (d) => { data = d; paint(); ok(); }).then(ok, no); });
    }
    catch (e) {
      if (!data) list.innerHTML = e.status === 404
        ? emptyState({ title: "Serveur à mettre à jour", text: "Ce PC n'a pas encore l'accueil Agents (ClaudyBot 2.5)." })
        : `<p class="ag-empty" role="alert">${esc(e.message)}</p>`;
    }
  }
  load();
  loadGroups(); loadStatus();
  cb.checkin().then((c) => { checkFreq = c.freq || "off"; paint(); }).catch(() => {});
  const idle = () => document.visibilityState === "visible" && !document.querySelector(".sheet-wrap");
  const t = setInterval(() => { if (idle()) { load(true); loadGroups(); } }, 20000);
  const ts = setInterval(() => { if (idle()) loadStatus(); }, 4000);
  return { leave: () => { clearInterval(t); clearInterval(ts); window.removeEventListener("cb-checkin", onCheckin); } };
}
