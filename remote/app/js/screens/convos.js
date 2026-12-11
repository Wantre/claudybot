import { api, cfg, saveCfg } from "../api.js";
import { state } from "../state.js";
import { $, $$, el, esc, skeleton, toast, haptic, swipeRow, pullToRefresh, dayBucket, emptyState, when, sheet } from "../ui.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";
import { convoRow } from "./common.js";
import { loadFlags, setFlags, flagsOf } from "../convflags.js";

export async function render(root, { setBar, query }) {
  setBar({ title: "Conversations", eyebrow: "Sessions Claude Code", fab: true });
  // vue : "" (courantes), "archives" ou "corbeille" ; section : le nom d'une section
  let project = query.get("project") || "", q = "", projects = [], view = query.get("vue") || "", section = "", sections = [];
  root.innerHTML = `<div class="scroll" id="c-scroll">
    <header class="page-head"><h1 class="display">Conversations</h1></header>
    <div class="search-wrap" role="search"><label class="search">${icon("search")}<span class="sr-only">Rechercher dans les conversations</span>
      <input id="q" type="search" placeholder="Rechercher un sujet, un fichier, une phrase…" autocomplete="off" enterkeyhint="search"></label></div>
    <div class="chips" id="chips" role="toolbar" aria-label="Filtrer"></div>
    <div id="list" aria-live="polite">${skeleton(6)}</div></div>`;
  const chip = (on, attr, label) => `<button type="button" class="chip ${on ? "on" : ""}" ${attr} aria-pressed="${on}">${label}</button>`;
  const chips = () => {
    const pname = project ? (projects.find((p) => p.id === project)?.name || project) : "Projet";
    $("#chips", root).innerHTML =
      chip(!view && !section && !project, "data-all", "Toutes") +
      (projects.length > 1 || project ? chip(!!project, "data-proj", icon("folder") + esc(pname)) : "") +
      sections.map((s) => chip(section === s, `data-s="${esc(s)}"`, icon("layers") + esc(s))).join("") +
      chip(view === "archives", `data-v="archives"`, icon("archive") + "Archives") +
      chip(view === "corbeille", `data-v="corbeille"`, icon("trash") + "Corbeille");
    $$("#chips .chip", root).forEach((c) => c.onclick = () => {
      haptic(5);
      if (c.hasAttribute("data-proj")) return pickProject();
      if (c.hasAttribute("data-all")) { view = ""; section = ""; project = ""; }
      else if (c.hasAttribute("data-s")) { section = section === c.dataset.s ? "" : c.dataset.s; view = ""; }
      else { view = view === c.dataset.v ? "" : c.dataset.v; section = ""; }
      chips(); load();
    });
  };
  function pickProject() {
    const body = el(`<ul class="pick-list">${[{ id: "", name: "Tous les projets" }, ...projects].map((p) =>
      `<li><button type="button" class="pick ${p.id === project ? "on" : ""}" data-id="${esc(p.id)}"><span class="pick-main"><b>${esc(p.name || p.id)}</b></span></button></li>`).join("")}</ul>`);
    const sh = sheet({ title: "Projet", body });
    $$(".pick", body).forEach((b) => (b.onclick = () => { project = b.dataset.id; sh.close(); chips(); load(); }));
  }
  let seq = 0;
  async function loadTrash(my) {
    const pcs = state.pcs.length ? state.pcs.map((p) => p.name) : [state.me?.pc];
    const got = await Promise.all(pcs.map((pc) => api.hub.trashed(pc).then((d) => d.sessions.map((s) => ({ ...s, pc }))).catch(() => [])));
    if (my !== seq) return;
    const list = got.flat().sort((a, b) => (b.trashed || "").localeCompare(a.trashed || ""));
    $("#list", root).innerHTML = list.length ? `<ul class="set-list">${list.map((s) => `<li class="set-row static"><span class="set-ic">${icon("trash")}</span>
        <span class="set-main"><b>${esc(s.title)}</b><small>Retirée ${esc(when(s.trashed))}${pcs.length > 1 ? " · " + esc(s.pc) : ""}</small></span>
        <button type="button" class="btn small" data-back="${esc(s.id)}" data-pc="${esc(s.pc)}">Restaurer</button></li>`).join("")}</ul>`
      : emptyState({ art: mascotSVG({ size: 64, cls: "sleepy" }), title: "Corbeille vide", text: "Les conversations retirées restent ici, rien n'est effacé." });
    $$("[data-back]", root).forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { await api.hub.restore(b.dataset.back, b.dataset.pc); haptic(8); toast("Conversation restaurée."); load(); }
      catch (e) { toast(e.message, { kind: "err" }); b.disabled = false; }
    }));
  }
  const empty = (title, text) => emptyState({ art: mascotSVG({ size: 64, cls: "sleepy" }), title, text });
  async function load() {
    const my = ++seq;
    if (view === "corbeille") return loadTrash(my);
    const [ss, F] = await Promise.all([api.sessions({ project, q, limit: 150, all: !project }), loadFlags()]);   // toutes les conversations de tous les PC
    if (my !== seq) return;
    if (F.sections.join("|") !== sections.join("|")) { sections = F.sections; if (section && !sections.includes(section)) section = ""; chips(); }
    const calm = (s) => (s.tags || []).includes("calme");
    const list = ss.filter((s) => {
      const f = flagsOf(s.id);
      if (view === "archives") return f.archived || calm(s);
      if (section) return f.section === section && !f.archived;
      return !f.archived && (!!q || !calm(s));
    });
    if (!list.length) {
      $("#list", root).innerHTML = q ? empty("Rien trouvé", `Aucun résultat pour « ${esc(q)} ».`)
        : view === "archives" ? empty("Aucune archive", "Balayez une conversation vers la gauche pour l'archiver.") : empty("Aucune conversation", "Démarrez-en une avec le bouton Nouveau.");
      return;
    }
    const groups = new Map();
    const pinned = list.filter((s) => flagsOf(s.id).pinned);
    if (pinned.length) groups.set("Épinglées", pinned);
    for (const s of list.filter((s) => !flagsOf(s.id).pinned)) { const k = dayBucket(s.updated); groups.has(k) || groups.set(k, []); groups.get(k).push(s); }
    $("#list", root).innerHTML = [...groups].map(([k, arr]) => `<h2 class="group">${k}</h2><ul class="convos">${arr.map((s) => convoRow(s, { swipe: true, ...flagsOf(s.id), section: section ? "" : flagsOf(s.id).section })).join("")}</ul>`).join("")
      + `<p class="hint">Balayez vers la gauche pour épingler ou archiver.</p>`;
    $$("a.convo[data-pc]", root).forEach((a) => a.addEventListener("click", () => {   // s'ouvre sur le PC qui en a la version la plus récente
      const pc = a.dataset.pc; if (pc && pc !== (cfg.pc || state.me?.pc)) { saveCfg({ pc }); toast(`Sur ${pc}`); }
    }));
    $$(".convo-li.swipe", root).forEach((row) => {
      swipeRow(row, ["pin", "archive"]);
      $$("[data-act]", row).forEach((b) => b.onclick = async () => {
        const id = row.dataset.id; haptic(10);
        try {
          if (b.dataset.act === "pin") { const on = !flagsOf(id).pinned; await setFlags(id, { pinned: on }); toast(on ? "Épinglée." : "Désépinglée."); }
          else {
            const was = !!flagsOf(id).archived; await setFlags(id, { archived: !was });
            toast(was ? "Désarchivée." : "Archivée.", { action: "Annuler", onAction: async () => { await setFlags(id, { archived: was }); load(); } });
          }
        } catch (e) { toast(e.message, { kind: "err" }); }
        load();
      });
    });
  }
  let t = 0;
  $("#q", root).addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); if (view === "corbeille") { view = ""; chips(); } load(); }, 220); });
  projects = await api.projects().catch(() => []);
  chips();
  await load().catch((e) => { $("#list", root).innerHTML = `<p class="err">${esc(e.message)}</p>`; });
  pullToRefresh($("#c-scroll", root), load);
}
