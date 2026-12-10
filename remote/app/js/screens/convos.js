import { api, cfg, saveCfg } from "../api.js";
import { state } from "../state.js";
import { $, $$, esc, skeleton, settings, setSetting, toast, haptic, swipeRow, pullToRefresh, dayBucket, emptyState } from "../ui.js";
import { icon } from "../icons.js";
import { mascotSVG } from "../mascot.js";
import { convoRow } from "./common.js";

export async function render(root, { setBar, query }) {
  setBar({ title: "Conversations", eyebrow: "Sessions Claude Code", fab: true });
  let project = query.get("project") || "", q = "", projects = [], showArch = false;
  root.innerHTML = `<div class="scroll" id="c-scroll">
    <header class="page-head"><h1 class="display">Conversations</h1></header>
    <div class="search-wrap" role="search"><label class="search">${icon("search")}<span class="sr-only">Rechercher dans les conversations</span>
      <input id="q" type="search" placeholder="Rechercher un sujet, un fichier, une phrase…" autocomplete="off" enterkeyhint="search"></label></div>
    <div class="chips" id="chips" role="toolbar" aria-label="Filtrer par projet"></div>
    <div id="list" aria-live="polite">${skeleton(6)}</div>
    <p class="hint">Astuce : balayez une conversation vers la gauche pour l'épingler ou l'archiver.</p></div>`;
  const chips = () => {
    $("#chips", root).innerHTML = [["", "Toutes"], ...projects.map((p) => [p.id, p.name || p.id])].map(([id, n]) =>
      `<button type="button" class="chip ${project === id ? "on" : ""}" data-p="${esc(id)}" aria-pressed="${project === id}">${esc(n)}</button>`).join("") +
      `<button type="button" class="chip ${showArch ? "on" : ""}" data-arch aria-pressed="${showArch}">${icon("archive")}Archivées</button>`;
    $$("#chips .chip", root).forEach((c) => c.onclick = () => { haptic(5); if (c.hasAttribute("data-arch")) showArch = !showArch; else project = c.dataset.p; chips(); load(); });
  };
  let seq = 0;
  async function load() {
    const my = ++seq;
    const ss = await api.sessions({ project, q, limit: 150, all: !project });   // toutes les conversations de tous les PC
    if (my !== seq) return;
    const arch = new Set(settings.archived), pins = new Set(settings.pinned);
    const list = ss.filter((s) => showArch ? arch.has(s.id) || (s.tags || []).includes("calme") : !arch.has(s.id) && (!!q || !(s.tags || []).includes("calme")));
    if (!list.length) { $("#list", root).innerHTML = emptyState({ art: mascotSVG({ size: 64, cls: "sleepy" }), title: q ? "Rien trouvé" : "Aucune conversation", text: q ? `Aucun résultat pour « ${esc(q)} ».` : "Démarrez-en une avec le bouton Nouveau." }); return; }
    const groups = new Map();
    const pinned = list.filter((s) => pins.has(s.id));
    if (pinned.length) groups.set("Épinglées", pinned);
    for (const s of list.filter((s) => !pins.has(s.id))) { const k = dayBucket(s.updated); groups.has(k) || groups.set(k, []); groups.get(k).push(s); }
    $("#list", root).innerHTML = [...groups].map(([k, arr]) => `<h2 class="group">${k}</h2><ul class="convos">${arr.map((s) => convoRow(s, { swipe: true, pinned: pins.has(s.id) })).join("")}</ul>`).join("");
    $$("a.convo[data-pc]", root).forEach((a) => a.addEventListener("click", () => {   // s'ouvre sur le PC qui en a la version la plus récente
      const pc = a.dataset.pc; if (pc && pc !== (cfg.pc || state.me?.pc)) { saveCfg({ pc }); toast(`Sur ${pc}`); }
    }));
    $$(".convo-li.swipe", root).forEach((row) => {
      swipeRow(row, ["pin", "archive"]);
      $$("[data-act]", row).forEach((b) => b.onclick = () => {
        const id = row.dataset.id; haptic(10);
        if (b.dataset.act === "pin") { const p = new Set(settings.pinned); p.has(id) ? p.delete(id) : p.add(id); setSetting("pinned", [...p]); toast(p.has(id) ? "Épinglée." : "Désépinglée."); }
        else { const a = new Set(settings.archived); const was = a.has(id); was ? a.delete(id) : a.add(id); setSetting("archived", [...a]);
          toast(was ? "Désarchivée." : "Archivée.", { action: "Annuler", onAction: () => { const x = new Set(settings.archived); was ? x.add(id) : x.delete(id); setSetting("archived", [...x]); load(); } }); }
        load();
      });
    });
  }
  let t = 0;
  $("#q", root).addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); load(); }, 220); });
  projects = await api.projects().catch(() => []);
  chips();
  await load().catch((e) => { $("#list", root).innerHTML = `<p class="err">${esc(e.message)}</p>`; });
  pullToRefresh($("#c-scroll", root), load);
}
